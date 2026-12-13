// Keeps the Instagram long-lived access token alive.
//
// Instagram long-lived tokens expire after 60 days. Calling the refresh
// endpoint daily (grant_type=ig_refresh_token needs only the token, not an
// app secret) rolls it forward, so the sync keeps working without manual
// attention. The refreshed token is stored in the same blob store the sync
// function reads from.
//
// It also verifies the token, because a token can be invalidated at any time
// (password change, security reset, revoked permissions) and then every post
// silently stops arriving. When that happens the failure is logged loudly with
// the fix instead of being buried in a scheduled run.

import { env, getIgToken, setIgToken } from './_shared/ig-utils.mjs'

export const config = { schedule: '@daily' }

async function checkToken(token) {
  const response = await fetch(`https://graph.instagram.com/me?fields=id,username,media_count&access_token=${encodeURIComponent(token)}`)
  const data = await response.json().catch(() => ({}))
  return { ok: response.ok && !data.error, data }
}

export default async (req) => {
  try {
    const body = await req.json()
    const isCron = body && typeof body.next_run === 'string'
    if (!isCron) {
      return new Response('This function only runs on its schedule.', { status: 403 })
    }
  } catch {
    return new Response('This function only runs on its schedule.', { status: 403 })
  }

  const token = await getIgToken()
  if (!token) {
    console.error('[ig-token-refresh] IG_ACCESS_TOKEN is not configured (or the token blob is empty).')
    return new Response('IG_ACCESS_TOKEN is not configured (or the token blob is empty).', { status: 500 })
  }

  const status = await checkToken(token)
  if (!status.ok) {
    console.error(
      '[ig-token-refresh] The Instagram token is no longer valid, so no new posts can be imported.\n' +
        JSON.stringify(status.data.error || status.data) +
        '\nFix: Meta app dashboard → Instagram → API setup with Instagram business login → Generate token, ' +
        'exchange it for a long-lived token, then update IG_ACCESS_TOKEN in Netlify and redeploy.'
    )
    return new Response(`Token invalid: ${JSON.stringify(status.data.error || status.data)}`, { status: 502 })
  }

  const params = new URLSearchParams({ grant_type: 'ig_refresh_token', access_token: token })
  const response = await fetch(`https://graph.instagram.com/refresh_access_token?${params}`)
  const data = await response.json()
  if (!response.ok || data.error || !data.access_token) {
    console.error(`[ig-token-refresh] Token refresh failed: ${JSON.stringify(data.error || data)}`)
    return new Response(`Token refresh failed: ${JSON.stringify(data.error || data)}`, { status: 502 })
  }

  await setIgToken(data.access_token)
  console.log(`[ig-token-refresh] Token refreshed for @${status.data.username || env('IG_USER_ID')} (expires in ${data.expires_in || '?'}s).`)
  return new Response(`Token refreshed for @${status.data.username || ''}.`, { status: 200 })
}
