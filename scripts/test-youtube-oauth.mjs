// Offline test harness for the YouTube OAuth callback and token helpers.
// Mocks @netlify/blobs and Google's OAuth endpoints. Run:
//   node scripts/test-youtube-oauth.mjs

import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockDir = await mkdtemp(join(tmpdir(), 'youtube-oauth-test-'))
const mockPath = join(mockDir, 'blobs.mjs')
await writeFile(
  mockPath,
  `const mem = new Map()
export function getStore() {
  return {
    get: async (k, o) => {
      const v = mem.get(k)
      return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v
    },
    setJSON: async (k, v) => { mem.set(k, JSON.stringify(v)) },
    delete: async (k) => { mem.delete(k) },
  }
}
export default {}
`
)
const loaderPath = join(mockDir, 'loader.mjs')
await writeFile(
  loaderPath,
  `const mockUrl = ${JSON.stringify(pathToFileURL(mockPath).href)}
export async function resolve(specifier, context, next) {
  if (specifier === '@netlify/blobs') return { url: mockUrl, shortCircuit: true }
  return next(specifier, context)
}
`
)
register(pathToFileURL(loaderPath))

process.env.YOUTUBE_CLIENT_ID = 'test-client-id'
process.env.YOUTUBE_CLIENT_SECRET = 'test-client-secret'
process.env.YOUTUBE_REDIRECT_URI = 'https://echoshifters.com/.netlify/functions/youtube-callback'
delete process.env.YOUTUBE_REFRESH_TOKEN

const auth = await import('../netlify/functions/_shared/youtube-auth.mjs')
const { default: callback } = await import('../netlify/functions/youtube-callback.mjs')
const { default: connect } = await import('../netlify/functions/youtube-connect.mjs')

const results = []
const check = (name, ok) => {
  results.push([name, Boolean(ok)])
  console.log(ok ? 'PASS' : 'FAIL', '-', name)
}

const originalFetch = globalThis.fetch
let tokenRequestCount = 0
let lastTokenBody = null
let nextTokenResponse = null
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  if (url === 'https://oauth2.googleapis.com/token') {
    tokenRequestCount++
    lastTokenBody = init.body
    return nextTokenResponse || new Response(JSON.stringify({ error: 'unexpected' }), { status: 500, headers: { 'content-type': 'application/json' } })
  }
  return originalFetch(input, init)
}

try {
  const start = auth.buildAuthorizationUrl({ state: 'abc123' })
  const startUrl = new URL(start.url)
  check('authorization URL uses Google endpoint', startUrl.origin === 'https://accounts.google.com' && startUrl.pathname === '/o/oauth2/v2/auth')
  check('authorization URL uses exact registered redirect URI', startUrl.searchParams.get('redirect_uri') === 'https://echoshifters.com/.netlify/functions/youtube-callback')
  check('authorization URL requests upload and delete scopes', startUrl.searchParams.get('scope') === auth.YOUTUBE_OAUTH_SCOPES && startUrl.searchParams.get('scope').includes(auth.YOUTUBE_UPLOAD_SCOPE) && startUrl.searchParams.get('scope').includes(auth.YOUTUBE_DELETE_SCOPE))
  check('authorization URL requests offline access', startUrl.searchParams.get('access_type') === 'offline')

  // The connect function requires an authenticated caller; use Clerk's unauthenticated behavior
  // to prove it does not redirect anonymous visitors.
  const anonymous = await connect(new Request('https://echoshifters.com/.netlify/functions/youtube-connect'))
  check('unauthenticated connect is rejected', anonymous.status === 401 && !anonymous.headers.get('location'))

  const state = await auth.createOAuthState()
  const firstState = await auth.consumeOAuthState(state)
  const replayedState = await auth.consumeOAuthState(state)
  check('OAuth state is single-use', firstState === true && replayedState === false)

  const missingState = await callback(new Request('https://echoshifters.com/.netlify/functions/youtube-callback?code=abc'))
  check('callback rejects missing state', missingState.status === 400)

  const invalidState = await callback(new Request('https://echoshifters.com/.netlify/functions/youtube-callback?code=abc&state=not-valid'))
  check('callback rejects invalid state', invalidState.status === 400)

  nextTokenResponse = new Response(JSON.stringify({
    access_token: 'test-access-token',
    refresh_token: 'test-refresh-token',
    expires_in: 3599,
    token_type: 'Bearer',
    scope: auth.YOUTUBE_UPLOAD_SCOPE,
  }), { status: 200, headers: { 'content-type': 'application/json' } })
  const validState = await auth.createOAuthState()
  const validCallback = await callback(new Request(`https://echoshifters.com/.netlify/functions/youtube-callback?code=test-code&state=${validState}`))
  const callbackLocation = validCallback.headers.get('location') || ''
  check('valid callback redirects without exposing tokens', validCallback.status === 302 && callbackLocation === 'https://echoshifters.com/#page/admin/youtube?youtube=connected' && !callbackLocation.includes('access') && !callbackLocation.includes('refresh'))

  const stored = await auth.getYouTubeConnection()
  check('refresh token is stored server-side', stored?.refresh_token === 'test-refresh-token' && stored?.source === 'blob')
  const tokenBodyText = lastTokenBody ? String(lastTokenBody) : ''
  const tokenBodyParams = new URLSearchParams(tokenBodyText)
  check('exchange sent authorization_code grant', tokenRequestCount === 1 && tokenBodyParams.get('grant_type') === 'authorization_code' && tokenBodyParams.get('redirect_uri') === 'https://echoshifters.com/.netlify/functions/youtube-callback')

  const redacted = auth.publicConnectionStatus(stored)
  check('public status omits tokens and secret values', !JSON.stringify(redacted).includes('test-access-token') && !JSON.stringify(redacted).includes('test-refresh-token'))
  check('public status reports connected', redacted.connected === true && redacted.needs_reconnect === false)

  // Simulate an expired stored access token and successful refresh.
  await auth.youtubeStore().setJSON('config/youtube-connection', {
    ...stored,
    access_token: 'old-token',
    expires_in: 1,
    obtained_at: '2020-01-01T00:00:00.000Z',
  })
  nextTokenResponse = new Response(JSON.stringify({ access_token: 'refreshed-token', expires_in: 3600, token_type: 'Bearer' }), { status: 200, headers: { 'content-type': 'application/json' } })
  const refreshed = await auth.getValidYouTubeAccessToken()
  check('expired access token is refreshed server-side', refreshed.accessToken === 'refreshed-token' && tokenRequestCount === 2)
  check('refresh request uses stored refresh token', String(lastTokenBody).includes('grant_type=refresh_token') && String(lastTokenBody).includes('refresh_token=test-refresh-token'))

  // Simulate revoked authorization.
  nextTokenResponse = new Response(JSON.stringify({ error: 'invalid_grant' }), { status: 400, headers: { 'content-type': 'application/json' } })
  let revoked = false
  try {
    await auth.refreshYouTubeAccessToken({ refresh_token: 'test-refresh-token', scope: auth.YOUTUBE_UPLOAD_SCOPE })
  } catch (error) {
    revoked = error?.revoked === true && error?.status === 401
  }
  check('revoked authorization is classified for reconnection', revoked)

  nextTokenResponse = new Response(JSON.stringify({ error: 'access_denied' }), { status: 400, headers: { 'content-type': 'application/json' } })
  const denied = await callback(new Request('https://echoshifters.com/.netlify/functions/youtube-callback?error=access_denied'))
  check('provider denial is handled without token exchange', denied.status === 400)
} finally {
  globalThis.fetch = originalFetch
}

const failed = results.filter(([, ok]) => !ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exit(1)
