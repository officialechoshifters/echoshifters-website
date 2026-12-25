// Starts the server-side YouTube OAuth connection flow.
//
// The access token and refresh token are only ever handled by Netlify
// functions. The browser receives a redirect to Google and then lands back on
// /youtube-connected; no credential is placed in a response body or URL.

import { verifyClerkSession } from './_shared/clerk-verify.mjs'
import { buildAuthorizationUrl, createOAuthState, env, youtubeOAuthConfig } from './_shared/youtube-auth.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function authorized(request, url) {
  const configuredToken = env('IG_SYNC_TOKEN')
  const provided = url.searchParams.get('token') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  if (configuredToken && provided && provided === configuredToken) return Promise.resolve({ ok: true, source: 'operator-token' })
  return verifyClerkSession(request).then((result) => (result.ok ? { ...result, source: 'clerk' } : result))
}

export default async (request) => {
  if (request.method !== 'GET' && request.method !== 'POST') return new Response('Method not allowed', { status: 405 })
  const url = new URL(request.url)
  const auth = await authorized(request, url)
  if (!auth.ok) return json({ error: 'unauthorized' }, 401)

  const config = youtubeOAuthConfig()
  if (!config.clientId || !config.clientSecret || !config.redirectUri) {
    return json({ error: 'YouTube OAuth is not configured. Set YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and YOUTUBE_REDIRECT_URI.' }, 500)
  }

  try {
    const state = await createOAuthState()
    const { url: target } = buildAuthorizationUrl({ state })
    return new Response(null, { status: 302, headers: { location: target, 'cache-control': 'no-store' } })
  } catch (error) {
    return json({ error: String(error?.message || 'Could not start YouTube OAuth.') }, 500)
  }
}
