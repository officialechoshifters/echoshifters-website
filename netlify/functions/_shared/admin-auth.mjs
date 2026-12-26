// Password gate for the YouTube admin page.
//
// The admin page and the endpoints behind it used to accept ANY signed-in
// Clerk member, so anyone who knew the URL (or guessed it) could control
// publishing. Now an operator must enter ADMIN_PASSWORD first:
//
//   POST /youtube-admin { action: 'admin-login', password }  →  { ok, token }
//
// The token is an HMAC-signed, short-lived session token (8 hours). The browser
// keeps it in sessionStorage and sends it with every admin call as the
// `x-admin-token` header (or `?admin_token=` for the YouTube-connect redirect).
//
// `IG_SYNC_TOKEN` keeps working as the operator/automation secret so scripts
// and the scheduled functions are unaffected.

import { createHmac, timingSafeEqual, createHash } from 'node:crypto'

const SESSION_TTL_MS = 8 * 60 * 60 * 1000

export function env(key) {
  return process.env[key] || ''
}

export function adminPassword() {
  return env('ADMIN_PASSWORD')
}

export function isAdminConfigured() {
  return Boolean(adminPassword())
}

// The signing key is derived from ADMIN_PASSWORD (plus an optional dedicated
// ADMIN_SESSION_SECRET). Changing the password invalidates every session.
function signingKey() {
  const secret = env('ADMIN_SESSION_SECRET') || adminPassword()
  return createHash('sha256').update(`echoshifters-admin:${secret}`).digest()
}

function sign(payload) {
  return createHmac('sha256', signingKey()).update(payload).digest('base64url')
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a))
  const bb = Buffer.from(String(b))
  return ab.length === bb.length && timingSafeEqual(ab, bb)
}

// Constant-time password check.
export function checkAdminPassword(candidate) {
  const expected = adminPassword()
  if (!expected) return false
  return safeEqual(candidate, expected)
}

export function issueAdminToken(now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ exp: now + SESSION_TTL_MS, iat: now })).toString('base64url')
  return `${payload}.${sign(payload)}`
}

export function verifyAdminToken(token) {
  const value = String(token || '')
  const dot = value.lastIndexOf('.')
  if (dot <= 0) return { ok: false, reason: 'malformed-admin-token' }
  const payload = value.slice(0, dot)
  const signature = value.slice(dot + 1)
  if (!safeEqual(signature, sign(payload))) return { ok: false, reason: 'bad-admin-token' }
  let data
  try {
    data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed-admin-token' }
  }
  if (!data || typeof data.exp !== 'number' || data.exp < Date.now()) return { ok: false, reason: 'admin-session-expired' }
  return { ok: true, source: 'admin-password' }
}

// Extracts the admin token from a request (header first, then query string).
export function adminTokenFromRequest(request, url) {
  const header = request.headers.get('x-admin-token') || ''
  if (header) return header.trim()
  const auth = request.headers.get('authorization') || ''
  if (auth.toLowerCase().startsWith('bearer ')) return auth.slice(7).trim()
  return url?.searchParams?.get('admin_token') || ''
}

// True when the request carries the operator/automation secret.
export function hasOperatorToken(request, url) {
  const configured = env('IG_SYNC_TOKEN')
  const provided = url?.searchParams?.get('token') || (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  return Boolean(configured && provided && provided === configured)
}

// The single authorization rule for every admin endpoint: the operator secret
// or a valid admin-password session. A plain Clerk member session is NOT
// enough any more.
export function authorizeAdmin(request, url) {
  if (hasOperatorToken(request, url)) return { ok: true, source: 'operator-token' }
  const token = adminTokenFromRequest(request, url)
  if (token) return verifyAdminToken(token)
  return { ok: false, reason: 'admin-password-required' }
}
