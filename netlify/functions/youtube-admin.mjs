// Protected YouTube admin API.
//
// Authorization: the operator IG_SYNC_TOKEN, or an admin-password session token
// obtained from { action: 'admin-login', password } (ADMIN_PASSWORD env var).
// A plain Clerk member session is NOT enough — anyone can create a free member
// account, so the admin page has its own password. Responses never include
// OAuth tokens or client secrets.

import { authorizeAdmin, checkAdminPassword, issueAdminToken, isAdminConfigured } from './_shared/admin-auth.mjs'
import { env, getYouTubeConnection, publicConnectionStatus, youtubeStore } from './_shared/youtube-auth.mjs'
import {
  clearPendingYouTubeRecords,
  clearStaleYouTubeLocks,
  deleteAllUploadedYouTubeVideos,
  publicYouTubeRecord,
  readYouTubeRecords,
  readYouTubeSettings,
  resetFailedYouTubeRecords,
  retryYouTubeUpload,
  saveYouTubeSettings,
  youtubeRecordsSummary,
} from './_shared/youtube-publish.mjs'

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

// Brute-force protection for the admin password: a few attempts per IP per
// window, with a short lockout. Keeps guessing impractical without needing
// any external storage.
const loginAttempts = new Map()
const LOGIN_WINDOW_MS = 10 * 60 * 1000
const LOGIN_MAX_ATTEMPTS = 8
function loginRateLimited(ip) {
  const now = Date.now()
  const hits = (loginAttempts.get(ip) || []).filter((t) => now - t < LOGIN_WINDOW_MS)
  hits.push(now)
  loginAttempts.set(ip, hits)
  if (loginAttempts.size > 500) loginAttempts.clear()
  return hits.length > LOGIN_MAX_ATTEMPTS
}

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

// The admin password gate: an operator secret (IG_SYNC_TOKEN) or a valid
// admin-password session token. A plain Clerk member session is not enough.
async function authorized(request, url) {
  return authorizeAdmin(request, url)
}

function normalizeRecord(record) {
  const publicRecord = publicYouTubeRecord(record)
  return {
    ...publicRecord,
    instagram_permalink: record.instagram_permalink || '',
  }
}

async function readLockSummary() {
  try {
    const listed = await youtubeStore().list({ prefix: 'youtube/locks/' })
    const keys = (listed?.blobs || []).map((blob) => blob.key).filter(Boolean)
    const now = Date.now()
    let active = 0
    let expired = 0
    const samples = []
    for (const key of keys) {
      const lock = await youtubeStore().get(key, { type: 'json' }).catch(() => null)
      const until = Number(lock?.locked_until) || 0
      if (until > now) active++
      else expired++
      if (samples.length < 3) samples.push({ key, until, active: until > now })
    }
    return { total: keys.length, active, expired, samples }
  } catch (error) {
    return { error: String(error?.message || error) }
  }
}

async function triggerPublishingWorker(request) {
  const base = new URL(request.url).origin || 'https://echoshifters.com'
  const secret = env('IG_SYNC_TOKEN') || ''
  if (!secret) return { triggered: false, error: 'IG_SYNC_TOKEN is not configured.' }
  try {
    const response = await fetch(`${base}/.netlify/functions/youtube-publish-background`, {
      method: 'POST',
      headers: { 'x-youtube-worker-trigger': secret },
    })
    return { triggered: response.status >= 200 && response.status < 300, status: response.status }
  } catch (error) {
    return { triggered: false, error: String((error && error.message) || error) }
  }
}

export default async (request) => {
  const url = new URL(request.url)

  // Password login for the admin page. This is the ONLY endpoint that does not
  // need an existing admin session — it trades ADMIN_PASSWORD for a token.
  if ((request.method || 'GET') === 'POST') {
    let loginBody = null
    try { loginBody = await request.clone().json() } catch { /* not a login request */ }
    if (loginBody && loginBody.action === 'admin-login') {
      if (!isAdminConfigured()) return json({ ok: false, error: 'admin_password_not_configured' }, 503)
      const ip = request.headers.get('x-nf-client-connection-ip') || 'unknown'
      if (loginRateLimited(ip)) return json({ ok: false, error: 'rate_limited' }, 429)
      if (!checkAdminPassword(String(loginBody.password || ''))) return json({ ok: false, error: 'wrong_password' }, 401)
      return json({ ok: true, token: issueAdminToken() })
    }
  }

  const auth = await authorized(request, url)
  if (!auth.ok) return json({ error: auth.reason || 'unauthorized' }, 401)

  const method = request.method || 'GET'
  if (method === 'GET') {
    const [connection, settings, records, worker] = await Promise.all([
      getYouTubeConnection().catch(() => null),
      readYouTubeSettings().catch(() => ({ autoPublish: false, updated_at: null })),
      readYouTubeRecords().catch(() => []),
      youtubeStore().get('youtube/worker-last-run', { type: 'json' }).catch(() => null),
    ])
    const publicRecords = records.map(normalizeRecord)
    const lastAttemptMs = Date.parse(settings.last_attempt_at || settings.last_upload_at || '') || 0
    const nextUploadAt = lastAttemptMs ? new Date(lastAttemptMs + 30 * 60 * 1000).toISOString() : null
    return json({
      ok: true,
      connection: publicConnectionStatus(connection),
      publishing_enabled: settings.autoPublish === true,
      last_upload_at: settings.last_upload_at || null,
      last_attempt_at: settings.last_attempt_at || null,
      next_upload_at: nextUploadAt,
      upload_interval_minutes: 30,
      worker_last_run: worker || null,
      locks: await readLockSummary(),
      summary: youtubeRecordsSummary(records),
      records: publicRecords,
      uploaded: publicRecords.filter((record) => record.status === 'uploaded'),
      failed: publicRecords.filter((record) => record.status === 'failed'),
      queued: publicRecords.filter((record) => record.status === 'queued' || record.status === 'uploading'),
    })
  }

  if (method !== 'POST') return json({ error: 'method-not-allowed' }, 405)

  let body = {}
  try {
    body = await request.json()
  } catch {
    return json({ error: 'invalid-json' }, 400)
  }
  const action = String(body.action || url.searchParams.get('action') || '').trim()

  if (action === 'set-auto-publish') {
    const settings = await saveYouTubeSettings({ autoPublish: body.enabled === true })
    // Enabling publishing is a good moment to kick the queue: the manual
    // admin request is short-lived, so the actual upload runs in the
    // background worker (up to 15 minutes on Netlify).
    if (settings.autoPublish) await triggerPublishingWorker(request)
    return json({ ok: true, publishing_enabled: settings.autoPublish, settings })
  }

  if (action === 'retry') {
    const mediaId = String(body.media_id || body.instagram_media_id || '').trim()
    if (!mediaId) return json({ error: 'missing-media-id' }, 400)
    const result = await retryYouTubeUpload(mediaId)
    if (result.ok) return json({ ok: true, record: normalizeRecord(result.record) })
    return json({ ok: false, error: result.error || 'Retry failed.', record: result.record ? normalizeRecord(result.record) : null }, result.status || 502)
  }

  if (action === 'reset-failed') {
    // Re-queue every failed record that has no YouTube video ID (e.g. after a
    // code fix), clearing retry limits, then kick the background worker.
    const reset = await resetFailedYouTubeRecords().catch(() => 0)
    const locks = await clearStaleYouTubeLocks({ includeActive: true }).catch(() => null)
    const triggered = await triggerPublishingWorker(request)
    return json({ ok: true, reset, locks, triggered })
  }

  if (action === 'publish-now') {
    // A stale lock left by an interrupted upload would make the worker skip
    // every record. Clear stale locks before triggering the worker.
    const locks = await clearStaleYouTubeLocks().catch(() => null)
    const triggered = await triggerPublishingWorker(request)
    return json({ ok: true, triggered, locks })
  }

  if (action === 'clear-locks') {
    const locks = await clearStaleYouTubeLocks({ includeActive: body.include_active === true }).catch(() => null)
    return json({ ok: true, locks })
  }

  if (action === 'clear-queue') {
    // Stop everything pending: remove queued/failed/uploading records so the
    // scheduled worker has nothing to pick up. Uploaded records are untouched.
    const removed = await clearPendingYouTubeRecords().catch(() => 0)
    const locks = await clearStaleYouTubeLocks({ includeActive: true }).catch(() => null)
    return json({ ok: true, removed, locks })
  }

  if (action === 'delete-uploaded') {
    // Delete every uploaded YouTube video and its record. Requires a delete-
    // capable OAuth scope; if the stored token is upload-only the API explains.
    try {
      const result = await deleteAllUploadedYouTubeVideos()
      return json({ ok: result.failed.length === 0, ...result })
    } catch (error) {
      return json({ ok: false, error: String(error?.message || error) }, 502)
    }
  }

  if (action === 'refresh') {
    // Explicit status refresh is useful for the admin UI; all reads are safe
    // and never trigger YouTube uploads.
    const [connection, settings, records] = await Promise.all([
      getYouTubeConnection().catch(() => null),
      readYouTubeSettings().catch(() => ({ autoPublish: false, updated_at: null })),
      readYouTubeRecords().catch(() => []),
    ])
    const publicRecords = records.map(normalizeRecord)
    return json({
      ok: true,
      connection: publicConnectionStatus(connection),
      publishing_enabled: settings.autoPublish === true,
      summary: youtubeRecordsSummary(records),
      records: publicRecords,
      uploaded: publicRecords.filter((record) => record.status === 'uploaded'),
      failed: publicRecords.filter((record) => record.status === 'failed'),
      queued: publicRecords.filter((record) => record.status === 'queued' || record.status === 'uploading'),
    })
  }

  return json({ error: 'unknown-action' }, 400)
}
