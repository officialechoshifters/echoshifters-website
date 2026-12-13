// Instagram webhook callback.
//
// Instagram sends a notification shortly after a post is published, so the
// website can pick it up immediately instead of waiting for the 5-minute poll.
// The scheduled sync still runs as a safety net (a webhook can be missed), and
// both share the same idempotent sync core.
//
// Setup (Meta app dashboard → Webhooks → Instagram):
//   - Callback URL: https://echoshifters.com/.netlify/functions/ig-webhook
//   - Verify token: the value of the IG_WEBHOOK_VERIFY_TOKEN environment
//     variable (set it in Netlify; the same value goes into the dashboard).
//   - Subscribe to the `media` field.
// Optional: set IG_APP_SECRET to have payload signatures verified.
//
// Without IG_WEBHOOK_VERIFY_TOKEN the endpoint answers 403 and the scheduled
// poll keeps the site up to date — nothing breaks, it is only slower.

import { env } from './_shared/ig-utils.mjs'
import { runSync } from './_shared/ig-sync-core.mjs'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

// Meta signs the raw body with HMAC-SHA256 (X-Hub-Signature-256: sha256=…).
// Verified only when IG_APP_SECRET is configured, so a missing secret never
// turns into "everything is rejected".
async function signatureValid(rawBody, header) {
  const secret = env('IG_APP_SECRET')
  if (!secret) return true
  if (!header || !header.startsWith('sha256=')) return false
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)))
  const expected = [...digest].map((b) => b.toString(16).padStart(2, '0')).join('')
  const provided = header.slice(7).toLowerCase()
  if (provided.length !== expected.length) return false
  // Constant-time compare so the endpoint does not leak the expected digest.
  let diff = 0
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ provided.charCodeAt(i)
  return diff === 0
}

export default async (req) => {
  const url = new URL(req.url)
  const verifyToken = env('IG_WEBHOOK_VERIFY_TOKEN')

  // 1. Subscription handshake from Meta.
  if (req.method === 'GET') {
    const mode = url.searchParams.get('hub.mode')
    const token = url.searchParams.get('hub.verify_token')
    const challenge = url.searchParams.get('hub.challenge') || ''
    if (!verifyToken) return new Response('Webhooks are not configured (IG_WEBHOOK_VERIFY_TOKEN is empty).', { status: 403 })
    if (mode === 'subscribe' && token === verifyToken) return new Response(challenge, { status: 200, headers: { 'content-type': 'text/plain' } })
    return new Response('Forbidden', { status: 403 })
  }

  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  const rawBody = await req.text()
  if (!(await signatureValid(rawBody, req.headers.get('x-hub-signature-256')))) {
    return json({ error: 'bad signature' }, 401)
  }

  let payload = {}
  try {
    payload = JSON.parse(rawBody || '{}')
  } catch {
    return json({ error: 'bad json' }, 400)
  }

  // Only media events need a sync; other fields (comments, mentions) acknowledge
  // and do nothing.
  const fields = (payload.entry || []).flatMap((entry) => (entry.changes || []).map((change) => change.field))
  if (!fields.length || fields.some((field) => field === 'media')) {
    // Webhook functions are short-lived; import what fits and let the scheduled
    // run finish anything left over.
    const result = await runSync({ maxMs: 20000 })
    return json({ ok: result.ok, ...result.body }, result.status)
  }
  return json({ ok: true, ignored: fields })
}
