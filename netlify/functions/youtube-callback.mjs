// Google OAuth callback for the EchoShifters YouTube integration.
//
// Registered redirect URI:
//   https://echoshifters.com/.netlify/functions/youtube-callback
//
// This endpoint exchanges the authorization code on the server and stores the
// refresh token in Netlify Blobs. It never returns a token to the browser and
// never logs OAuth codes or token values.

import {
  consumeOAuthState,
  exchangeAuthorizationCode,
  markYouTubeNeedsReconnect,
  saveYouTubeConnection,
} from './_shared/youtube-auth.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function redirectToResult(params) {
  // The site is a hash-routed SPA; send the browser to the existing admin
  // page. Keeping the result marker after the hash avoids a 404 static path.
  return new Response(null, {
    status: 302,
    headers: {
      location: `https://echoshifters.com/#page/admin/youtube?${params.toString()}`,
      'cache-control': 'no-store',
    },
  })
}

export default async (request) => {
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 })

  const url = new URL(request.url)
  const providerError = url.searchParams.get('error')
  if (providerError) {
    const safeMessage = providerError === 'access_denied' ? 'YouTube connection was cancelled.' : 'YouTube authorization failed.'
    return json({ ok: false, error: safeMessage, provider_error: providerError }, 400)
  }

  const code = url.searchParams.get('code') || ''
  const state = url.searchParams.get('state') || ''
  if (!code || !state) return json({ ok: false, error: 'Missing OAuth code or state.' }, 400)

  const stateValid = await consumeOAuthState(state).catch(() => false)
  if (!stateValid) return json({ ok: false, error: 'OAuth state is invalid, expired, or has already been used.' }, 400)

  try {
    const tokenData = await exchangeAuthorizationCode(code)
    await saveYouTubeConnection(tokenData, { connected_at: new Date().toISOString() })
    return redirectToResult(new URLSearchParams({ youtube: 'connected' }))
  } catch (error) {
    if (error?.revoked || error?.providerError === 'invalid_grant') await markYouTubeNeedsReconnect(error).catch(() => { })
    return json({ ok: false, error: String(error?.message || 'YouTube authorization failed.') }, error?.status || 500)
  }
}
