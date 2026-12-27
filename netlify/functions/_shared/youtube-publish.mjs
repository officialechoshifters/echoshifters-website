// YouTube Reels publishing pipeline.
//
// Keeps the Instagram mirror completely separate from YouTube state: Instagram
// continues to own index.json and /media; this module owns only records under
// youtube/* in the existing Netlify Blobs store.

import { getStore } from '@netlify/blobs'
import { asTimestamp, fetchIgMedia, getIgToken, readDeletedMediaIds, readIndex } from './ig-utils.mjs'
import {
  env,
  getValidYouTubeAccessToken,
  markYouTubeNeedsReconnect,
} from './youtube-auth.mjs'

const STORE_NAME = 'echoshifters-carousels'
const SETTINGS_KEY = 'youtube/settings'
const LOCK_PREFIX = 'youtube/locks/'
const TITLE_MAX_LENGTH = 100
const DESCRIPTION_MAX_LENGTH = 5000
const LOCK_TTL_MS = 15 * 60 * 1000
const UPLOAD_SPACING_MS = 30 * 60 * 1000

// Reels are uploaded as public videos. The queue spaces uploads so YouTube's
// daily quota is consumed steadily instead of all at once.
export const YOUTUBE_PRIVACY_STATUS = 'public'
export const REEL_MEDIA_TYPES = new Set(['VIDEO', 'REELS'])
export const REEL_PRODUCT_TYPES = new Set(['REELS', 'REEL'])

// Small test hooks. They are never populated by production code paths; tests
// set them to outlive a single function invocation.
export const youtubePublishTestHooks = {
  store: null,
  getAccessToken: null,
  openYouTubeLocks: true,
  now: () => Date.now(),
}

function store() {
  return youtubePublishTestHooks.store || getStore(STORE_NAME)
}

function nowMs() {
  return youtubePublishTestHooks.now()
}

function keyFor(mediaId) {
  return `youtube/records/${encodeURIComponent(String(mediaId))}`
}

function lockKeyFor(mediaId) {
  return `${LOCK_PREFIX}${encodeURIComponent(String(mediaId))}`
}



export function isReelMedia(item) {
  const mediaType = String(item?.media_type || '').toUpperCase()
  const productType = String(item?.media_product_type || item?.media_product_type_name || '').toUpperCase()
  if (mediaType === 'IMAGE' || mediaType === 'CAROUSEL_ALBUM' || mediaType === 'CAROUSEL') return false
  if (productType === 'REELS' || productType === 'REEL') return true
  return REEL_MEDIA_TYPES.has(mediaType)
}

// Caption headings, calls to action, source credits, hashtags, and links are
// boilerplate rather than the story. They are removed before the first
// meaningful sentence is selected.
const BOILERPLATE_LINE_PATTERNS = [
  /^\s*[A-Z][A-Z0-9 &'\/-]{2,60}:\s*$/,
  /^\s*follow\s+@[\w.]+\b/i,
  /^\s*sources?\s*:/i,
  /^\s*(visuals|images?|illustrations?|graphics?)\s+(are|is)\s+ai[^\n]*$/i,
  /^\s*(credits?|photo|image)\s*:/i,
]

function isBoilerplateLine(line) {
  return BOILERPLATE_LINE_PATTERNS.some((pattern) => pattern.test(line))
}

function meaningfulCaptionText(caption) {
  const lines = String(caption || '')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !isBoilerplateLine(line))
  return lines.join(' ').replace(/\s+/g, ' ').trim()
}

export function extractFirstMeaningfulSentence(caption, fallback = 'EchoShifters Reel') {
  const text = meaningfulCaptionText(caption)
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b[\w-]+\.(?:com|ai|org|net)\S*/gi, ' ')
    .replace(/#[\w-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (!text) return fallback
  const match = text.match(/.+?[.!?](?=\s|$)/)
  const sentence = (match ? match[0] : text).trim()
  const cleaned = sentence.replace(/^[\s"'“”‘’()\[\]-]+|[\s"'“”‘’()\[\]-]+$/g, '')
  return cleaned || fallback
}

export function youtubeTitleFromCaption(caption, fallback = 'EchoShifters Reel') {
  const sentence = extractFirstMeaningfulSentence(caption, fallback)
  const title = sentence.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX_LENGTH).trim()
  return title || fallback.slice(0, TITLE_MAX_LENGTH)
}

export function youtubeDescriptionFromCaption(caption, fallbackTitle = 'EchoShifters Reel') {
  const text = String(caption || '').replace(/\r\n?/g, '\n').trim()
  if (!text) return fallbackTitle
  return text.slice(0, DESCRIPTION_MAX_LENGTH)
}

export async function readYouTubeSettings() {
  const stored = await store().get(SETTINGS_KEY, { type: 'json' }).catch(() => null)
  return {
    autoPublish: stored ? stored.autoPublish === true : env('YOUTUBE_AUTO_PUBLISH') === '1' || env('YOUTUBE_AUTO_PUBLISH') === 'true',
    // When automatic publishing was switched on. Automatic publishing only
    // queues reels published AFTER this moment; older reels are uploaded by
    // hand from the admin page.
    autoPublishSince: stored?.autoPublishSince || null,
    last_upload_at: stored?.last_upload_at || null,
    last_attempt_at: stored?.last_attempt_at || null,
    updated_at: stored?.updated_at || null,
  }
}

export async function saveYouTubeSettings(settings) {
  const existing = await store().get(SETTINGS_KEY, { type: 'json' }).catch(() => null)
  const enabled = settings.autoPublish === true
  const wasEnabled = existing ? existing.autoPublish === true : (env('YOUTUBE_AUTO_PUBLISH') === '1' || env('YOUTUBE_AUTO_PUBLISH') === 'true')
  // Stamp the activation moment the first time automatic publishing is turned
  // on (and again after it was off), so only newer reels are auto-posted.
  let autoPublishSince = settings.autoPublishSince ?? existing?.autoPublishSince ?? null
  if (enabled && !wasEnabled) autoPublishSince = new Date(nowMs()).toISOString()
  if (!enabled) autoPublishSince = null
  const next = {
    autoPublish: enabled,
    autoPublishSince,
    last_upload_at: settings.last_upload_at ?? existing?.last_upload_at ?? null,
    last_attempt_at: settings.last_attempt_at ?? existing?.last_attempt_at ?? null,
    updated_at: new Date(nowMs()).toISOString(),
  }
  await store().setJSON(SETTINGS_KEY, next)
  return next
}

async function readRecord(mediaId) {
  return store().get(keyFor(mediaId), { type: 'json' }).catch(() => null)
}

async function writeRecord(record) {
  const next = { ...record, updated_at: new Date(nowMs()).toISOString() }
  await store().setJSON(keyFor(next.instagram_media_id), next)
  return next
}

export async function readYouTubeRecords() {
  const keys = []
  let cursor
  do {
    const listed = await store().list({ prefix: 'youtube/records/', cursor }).catch(() => null)
    for (const blob of listed?.blobs || []) if (blob?.key) keys.push(blob.key)
    cursor = listed?.cursor
  } while (cursor)
  const records = []
  for (const key of keys) {
    const record = await store().get(key, { type: 'json' }).catch(() => null)
    if (record?.instagram_media_id) records.push(record)
  }
  records.sort((a, b) => asTimestamp(b.instagram_timestamp || b.created_at) - asTimestamp(a.instagram_timestamp || a.created_at))
  return records
}

export async function queueReelForYouTube(item, options = {}) {
  if (!isReelMedia(item)) return { queued: false, reason: 'not-a-reel' }
  const mediaId = String(item.id || '').trim()
  if (!mediaId) return { queued: false, reason: 'missing-id' }

  const deletedIds = options.deletedIds || (await readDeletedMediaIds().catch(() => []))
  if (deletedIds.some((record) => String(record.id) === mediaId)) return { queued: false, reason: 'tombstoned' }

  const existing = await readRecord(mediaId)
  if (existing?.youtube_video_id) return { queued: false, reason: 'already-uploaded', record: existing }
  if (existing?.status === 'uploaded') return { queued: false, reason: 'already-uploaded', record: existing }
  if (existing?.status === 'queued' || existing?.status === 'uploading') return { queued: false, reason: 'already-queued', record: existing }
  // Failed records are owned by the retry/backoff pipeline; do not reset
  // their failure state on every sync pass.
  if (existing?.status === 'failed') return { queued: false, reason: 'already-failed', record: existing }

  const caption = String(item.caption || '')
  const fallback = `EchoShifters Reel ${mediaId}`
  const title = youtubeTitleFromCaption(caption, fallback)
  const description = youtubeDescriptionFromCaption(caption, title)
  const createdAt = new Date(nowMs()).toISOString()
  const record = {
    instagram_media_id: mediaId,
    youtube_video_id: existing?.youtube_video_id || '',
    caption,
    title,
    description,
    status: 'queued',
    privacy_status: YOUTUBE_PRIVACY_STATUS,
    instagram_timestamp: item.timestamp || item.posted_at || '',
    instagram_permalink: item.permalink || '',
    instagram_media_url: item.media_url || item.video_url || '',
    created_at: existing?.created_at || createdAt,
    queued_at: createdAt,
    uploaded_at: existing?.uploaded_at || '',
    last_error: '',
    retry_count: Number(existing?.retry_count) || 0,
    attempts: Number(existing?.attempts) || 0,
    permanent_failure: false,
  }
  await writeRecord(record)
  return { queued: true, record }
}

export async function queueReelsFromItems(items, options = {}) {
  const result = { queued: [], skipped: [], errors: [] }
  for (const item of items || []) {
    try {
      const queued = await queueReelForYouTube(item, options)
      if (queued.queued) result.queued.push(queued.record.instagram_media_id)
      else if (queued.reason !== 'not-a-reel' && queued.reason !== 'missing-id') result.skipped.push({ id: String(item?.id || ''), reason: queued.reason })
    } catch (error) {
      result.errors.push({ id: String(item?.id || ''), error: String(error?.message || error) })
    }
  }
  return result
}

// Netlify Blobs is eventually consistent and has no compare-and-swap. A
// write-then-read lock check can therefore read back a stale value and reject
// the lock while leaving the lock record behind for its whole TTL (this is
// what stalled the queue once). We therefore treat the lock as a best-effort
// marker and rely on the persistent upload record itself as the duplicate
// guard: a record already `uploaded` is never uploaded again, and a record
// already `uploading` is only re-claimed after its lock/claim is stale.
async function acquireUploadLock(mediaId) {
  if (!youtubePublishTestHooks.openYouTubeLocks) return { acquired: false, reason: 'locked' }
  const key = lockKeyFor(mediaId)
  const existing = await store().get(key, { type: 'json' }).catch(() => null)
  const current = nowMs()
  if (existing?.locked_until && Number(existing.locked_until) > current) return { acquired: false, reason: 'locked' }
  const lock = { locked_by: `${current}-${Math.random().toString(36).slice(2)}`, locked_at: current, locked_until: current + LOCK_TTL_MS }
  await store().setJSON(key, lock)
  return { acquired: true, key }
}

async function releaseUploadLock(key) {
  if (key) await store().delete(key).catch(() => { })
}

async function findLiveInstagramReel(mediaId, token, cachedItem) {
  const candidateIds = new Set([String(mediaId)])
  if (cachedItem?.id) candidateIds.add(String(cachedItem.id))
  if (cachedItem?.youtube_instagram_media_id) candidateIds.add(String(cachedItem.youtube_instagram_media_id))
  const candidates = [...candidateIds]
  let lastError = null
  for (const id of candidates) {
    try {
      const details = await fetchIgMedia(id, token)
      if (details && !details.error && isReelMedia(details) && (details.media_url || details.video_url)) return details
    } catch (error) {
      lastError = error
    }
  }
  if (lastError) throw lastError
  return null
}

export async function downloadInstagramVideo(url, options = {}) {
  if (!url) throw new Error('Instagram Reel video URL is missing or expired.')
  const timeoutMs = options.timeoutMs || 25000
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
    if (!response.ok) {
      const error = new Error(`Instagram video download failed (${response.status}).`)
      error.status = response.status
      error.retryable = response.status === 429 || response.status >= 500
      throw error
    }
    const contentType = String(response.headers.get('content-type') || '').toLowerCase()
    if (contentType && contentType.startsWith('image/')) throw new Error('Instagram returned an image instead of a Reel video.')
    const bytes = new Uint8Array(await response.arrayBuffer())
    if (!bytes.byteLength) throw new Error('Instagram returned an empty video.')
    return { bytes, contentType: contentType || 'video/mp4' }
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeout = new Error('Instagram video download timed out.')
      timeout.retryable = true
      throw timeout
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}

async function getAccessTokenForUpload() {
  if (youtubePublishTestHooks.getAccessToken) return youtubePublishTestHooks.getAccessToken()
  const result = await getValidYouTubeAccessToken()
  return result.accessToken
}

export async function uploadPrivateVideoToYouTube({ bytes, title, description, contentType = 'video/mp4', accessToken, expectedPrivacyStatus = YOUTUBE_PRIVACY_STATUS }) {
  if (!bytes?.byteLength) throw new Error('No video bytes to upload.')
  const token = accessToken || await getAccessTokenForUpload()
  const metadata = {
    snippet: {
      title: String(title || 'EchoShifters Reel').slice(0, TITLE_MAX_LENGTH),
      description: String(description || '').slice(0, DESCRIPTION_MAX_LENGTH),
    },
    status: {
      privacyStatus: YOUTUBE_PRIVACY_STATUS,
      selfDeclaredMadeForKids: false,
    },
  }
  // YouTube resumable uploads go to the /upload host path, not the data API
  // host: https://www.googleapis.com/upload/youtube/v3/videos
  const startResponse = await fetch('https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json; charset=utf-8',
      'x-upload-content-type': contentType,
      'x-upload-content-length': String(bytes.byteLength),
    },
    body: JSON.stringify(metadata),
  })
  if (!startResponse.ok) {
    const errorBody = await startResponse.json().catch(() => ({}))
    const error = new Error(`YouTube upload initialization failed (${startResponse.status})${errorBody?.error?.message ? `: ${errorBody.error.message}` : ''}.`)
    error.status = startResponse.status
    const reason = String(errorBody?.error?.message || '')
    error.quotaExceeded = /quota|exceeded the number of videos|dailyLimitExceeded/i.test(reason) || errorBody?.error?.errors?.some((e) => /quota|uploadLimitExceeded|dailyLimitExceeded/i.test(String(e?.reason || '')))
    error.retryable = error.quotaExceeded || startResponse.status === 429 || startResponse.status >= 500
    error.revoked = startResponse.status === 401 && /invalid|revoke|expired/i.test(reason)
    throw error
  }
  const uploadUrl = startResponse.headers.get('location')
  if (!uploadUrl) throw new Error('YouTube did not return a resumable upload URL.')

  const uploadResponse = await fetch(uploadUrl, {
    method: 'PUT',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': contentType,
      'content-length': String(bytes.byteLength),
    },
    body: bytes,
  })
  const result = await uploadResponse.json().catch(() => ({}))
  if (!uploadResponse.ok || !result.id) {
    const error = new Error(`YouTube upload failed (${uploadResponse.status})${result?.error?.message ? `: ${result.error.message}` : ''}.`)
    error.status = uploadResponse.status
    const reason = String(result?.error?.message || '')
    error.quotaExceeded = /quota|exceeded the number of videos|dailyLimitExceeded/i.test(reason) || result?.error?.errors?.some((e) => /quota|uploadLimitExceeded|dailyLimitExceeded/i.test(String(e?.reason || '')))
    error.retryable = error.quotaExceeded || uploadResponse.status === 429 || uploadResponse.status >= 500
    error.revoked = uploadResponse.status === 401 && /invalid|revoke|expired/i.test(reason)
    throw error
  }
  return {
    videoId: String(result.id),
    privacyStatus: String(result.status?.privacyStatus || expectedPrivacyStatus),
  }
}

// Sets the video's custom thumbnail to the given JPEG/PNG bytes.
// Uses the thumbnails.set endpoint, which the upload OAuth scope covers.
async function setYouTubeThumbnail(videoId, bytes, contentType = 'image/jpeg', accessToken) {
  const token = accessToken || await getAccessTokenForUpload()
  const url = `https://www.googleapis.com/upload/youtube/v3/thumbnails/set?videoId=${encodeURIComponent(videoId)}&uploadType=media`
  const response = await fetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': contentType },
    body: bytes,
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const error = new Error(`YouTube thumbnail upload failed (${response.status})${body?.error?.message ? `: ${body.error.message}` : ''}.`)
    error.status = response.status
    throw error
  }
  return true
}

// Finds the poster image (the first frame) for a reel: the poster the sync
// saved in the mirror, or Instagram's own thumbnail. Returns null when neither
// is available (the upload then keeps YouTube's default frame).
async function findReelPosterBytes(mediaId, details) {
  const entry = (await readIndex().catch(() => [])).find((e) => String(e.id) === String(mediaId) || String(e.post?.media_id || '') === String(mediaId))
  const slide = entry?.slides?.[0] || null
  const posterUrl = slide?.poster || (/\.jpe?g$/i.test(String(slide?.file || '')) ? slide.file : '')
  const candidates = []
  if (posterUrl) candidates.push(posterUrl)
  if (details?.thumbnail_url) candidates.push(details.thumbnail_url)
  for (const url of candidates) {
    try {
      if (String(url).startsWith('/media/')) {
        const buf = await store().get(String(url).slice('/media/'.length), { type: 'arrayBuffer' })
        if (buf && buf.byteLength) return { bytes: new Uint8Array(buf), contentType: 'image/jpeg' }
      } else if (/^https?:\/\//i.test(url)) {
        const response = await fetch(url, { signal: AbortSignal.timeout(15000) })
        if (!response.ok) continue
        const buf = await response.arrayBuffer()
        if (buf.byteLength) return { bytes: new Uint8Array(buf), contentType: response.headers.get('content-type') || 'image/jpeg' }
      }
    } catch { /* try the next candidate */ }
  }
  return null
}

// Failed uploads are retried on the same 30-minute cadence as successful ones.
function retryDelayMs() {
  return UPLOAD_SPACING_MS
}

async function processOneRecord(record, options = {}) {
  const mediaId = String(record.instagram_media_id)
  const current = record
  if (current.status === 'uploaded' && current.youtube_video_id) return { status: 'uploaded', skipped: 'already-uploaded' }
  if (current.status === 'failed' && current.next_retry_at && asTimestamp(current.next_retry_at) > nowMs() && !options.force) {
    return { status: 'failed', skipped: 'retry-backoff' }
  }
  // Failed uploads keep retrying on the 30-minute cadence; they are not
  // permanently stranded by a retry limit. The pacing window still ensures at
  // most one attempt per 30 minutes.
  const lock = await acquireUploadLock(mediaId)
  if (!lock.acquired) return { status: current.status || 'queued', skipped: lock.reason || 'locked' }

  let working = current
  try {
    // Re-read after acquiring the lock so a completed concurrent upload is
    // never overwritten or uploaded a second time.
    const latest = await readRecord(mediaId)
    if (latest?.status === 'uploaded' && latest.youtube_video_id) return { status: 'uploaded', skipped: 'already-uploaded' }
    working = latest || current
    working = await writeRecord({
      ...working,
      status: 'uploading',
      attempts: (Number(working.attempts) || 0) + 1,
      last_error: '',
      last_attempt_at: new Date(nowMs()).toISOString(),
      started_at: new Date(nowMs()).toISOString(),
    })

    const token = await getIgToken()
    if (!token) throw new Error('IG_ACCESS_TOKEN is not configured.')
    let details = options.instagramItem && isReelMedia(options.instagramItem) && (options.instagramItem.media_url || options.instagramItem.video_url)
      ? options.instagramItem
      : await findLiveInstagramReel(mediaId, token, working)
    if (!details && working.instagram_media_url) {
      details = {
        id: working.youtube_instagram_media_id || mediaId,
        caption: working.caption,
        media_type: 'VIDEO',
        media_url: working.instagram_media_url,
        timestamp: working.instagram_timestamp,
        permalink: working.instagram_permalink,
      }
    }
    if (!details) {
      const missing = new Error('Instagram Reel is no longer available or its media URL has expired.')
      missing.retryable = false
      throw missing
    }
    const caption = String(details.caption || working.caption || '')
    const fallbackTitle = `EchoShifters Reel ${mediaId}`
    const title = youtubeTitleFromCaption(caption, fallbackTitle)
    const description = youtubeDescriptionFromCaption(caption, title)
    working = await writeRecord({
      ...working,
      caption,
      title,
      description,
      instagram_permalink: details.permalink || working.instagram_permalink || '',
      instagram_media_url: details.media_url || details.video_url || '',
    })

    let download
    const urls = [...new Set([details.media_url, details.video_url, working.instagram_media_url].filter(Boolean))]
    let lastDownloadError = null
    for (const url of urls) {
      try {
        download = await downloadInstagramVideo(url, { timeoutMs: options.downloadTimeoutMs || 25000 })
        break
      } catch (error) {
        lastDownloadError = error
        if (options.onDownloadError) options.onDownloadError(error)
      }
    }
    if (!download) {
      const refreshed = await findLiveInstagramReel(mediaId, token, working).catch(() => null)
      const freshUrl = refreshed?.media_url || refreshed?.video_url || ''
      if (freshUrl && !urls.includes(freshUrl)) {
        working = await writeRecord({ ...working, instagram_media_url: freshUrl })
        try {
          download = await downloadInstagramVideo(freshUrl, { timeoutMs: options.downloadTimeoutMs || 25000 })
        } catch (error) {
          lastDownloadError = error
        }
      }
    }
    if (!download) throw lastDownloadError || new Error('Instagram Reel video download failed.')

    const uploaded = await uploadPrivateVideoToYouTube({
      bytes: download.bytes,
      title,
      description,
      contentType: download.contentType,
      accessToken: options.accessToken,
      expectedPrivacyStatus: YOUTUBE_PRIVACY_STATUS,
    })
    if (uploaded.privacyStatus !== YOUTUBE_PRIVACY_STATUS) {
      const privacyError = new Error(`YouTube returned privacy status "${uploaded.privacyStatus}" instead of ${YOUTUBE_PRIVACY_STATUS}. Upload not recorded as successful.`)
      privacyError.retryable = false
      throw privacyError
    }
    // Custom thumbnail = the first frame of the reel (the poster the sync saved,
    // or Instagram's cover). Without it YouTube picks an arbitrary frame.
    let thumbnailSet = false
    try {
      const poster = await findReelPosterBytes(mediaId, details)
      if (poster) {
        await setYouTubeThumbnail(uploaded.videoId, poster.bytes, poster.contentType, options.accessToken)
        thumbnailSet = true
      }
    } catch (error) {
      // The video itself uploaded fine; a thumbnail failure must not mark the
      // upload as failed (YouTube would still have the video). Remember it.
      working = await writeRecord({ ...working, thumbnail_error: String((error && error.message) || error).slice(0, 300) })
    }
    const done = await writeRecord({
      ...working,
      youtube_video_id: uploaded.videoId,
      status: 'uploaded',
      privacy_status: uploaded.privacyStatus || YOUTUBE_PRIVACY_STATUS,
      uploaded_at: new Date(nowMs()).toISOString(),
      thumbnail_set: thumbnailSet,
      last_error: '',
      next_retry_at: '',
      permanent_failure: false,
    })
    return { status: 'uploaded', record: done }
  } catch (error) {
    // A quota exhaustion is not a real failure: the Reel simply waits for the
    // daily quota to reset. Keep it queued with a waiting note and do not burn
    // retry attempts, so it is picked up automatically instead of failing out.
    if (error?.quotaExceeded) {
      const waiting = await writeRecord({
        ...working,
        status: 'queued',
        last_error: String(error?.message || 'YouTube daily upload quota reached; waiting for reset.').slice(0, 500),
        next_retry_at: '',
        quota_waiting: true,
      })
      return { status: 'queued', skipped: 'quota-exceeded', error: waiting.last_error, record: waiting }
    }
    const retryable = error?.retryable !== false
    const retryCount = (Number(working.retry_count) || 0) + 1
    const delay = retryDelayMs()
    const failed = await writeRecord({
      ...working,
      status: 'failed',
      retry_count: retryCount,
      permanent_failure: !retryable,
      last_error: String(error?.message || error || 'YouTube upload failed.').slice(0, 500),
      // Every failure is retried at the next 30-minute slot (non-retryable
      // errors simply keep failing and are visible in the admin list).
      next_retry_at: new Date(nowMs() + delay).toISOString(),
    })
    if (error?.revoked || error?.status === 401) await markYouTubeNeedsReconnect(error).catch(() => {})
    return { status: 'failed', error: failed.last_error, record: failed }
  } finally {
    await releaseUploadLock(lock.key)
  }
}

export async function processYouTubeQueue(options = {}) {
  const startedAt = nowMs()
  const maxMs = typeof options.maxMs === 'number' && options.maxMs >= 0 ? options.maxMs : 20000
  const settings = await readYouTubeSettings()
  if (!settings.autoPublish && !options.force && !options.targetId) return { ok: true, skipped: 'automatic-publishing-disabled', processed: [], failed: [] }
  const itemById = new Map((options.items || []).map((item) => [String(item.id), item]))
  const records = await readYouTubeRecords()
  // Order: OLDEST REEL FIRST (by when it was posted to Instagram), so the
  // channel fills chronologically from the first reel to the newest.
  // Records without a timestamp sink to the end.
  const pending = records
    .filter((record) => record.status === 'queued' || record.status === 'failed' || record.status === 'uploading')
    .filter((record) => !options.targetId || String(record.instagram_media_id) === String(options.targetId))
    .sort((a, b) => {
      const at = asTimestamp(a.instagram_timestamp || a.created_at || '')
      const bt = asTimestamp(b.instagram_timestamp || b.created_at || '')
      if (!at && bt) return 1
      if (at && !bt) return -1
      return at - bt
    })
  const processed = []
  const failed = []

  // Pace uploads: at most one attempt every 30 minutes, whether it succeeds or
  // fails. The slot time is persisted in settings so restarts/scheduled runs
  // respect the same window. Failed and quota-waiting records are retried on
  // the next 30-minute slot without any manual reset. A manual post (targetId)
  // skips the spacing: the operator asked for this reel right now.
  const lastAttemptMs = asTimestamp(settings.last_attempt_at || settings.last_upload_at || '')
  const spacing = options.ignoreSpacing || options.targetId ? 0 : UPLOAD_SPACING_MS
  const windowOpen = !lastAttemptMs || nowMs() - lastAttemptMs >= spacing
  if (!windowOpen) {
    const nextAt = new Date(lastAttemptMs + spacing).toISOString()
    return { ok: true, skipped: 'upload-spacing', next_upload_at: nextAt, processed: [], failed: [], remaining: pending.length, settings }
  }

  for (const record of pending) {
    if (nowMs() - startedAt >= maxMs) break
    const outcome = await processOneRecord(record, { ...options, instagramItem: itemById.get(String(record.instagram_media_id)) || null })
    if (outcome.status === 'uploaded' && !outcome.skipped) {
      processed.push({ media_id: record.instagram_media_id, youtube_video_id: outcome.record?.youtube_video_id || '' })
      // One attempt per 30-minute window: stop after the first success.
      await saveYouTubeSettings({ autoPublish: settings.autoPublish, last_upload_at: new Date(nowMs()).toISOString(), last_attempt_at: new Date(nowMs()).toISOString() })
      break
    } else if (outcome.status === 'failed' && !outcome.skipped) {
      failed.push({ media_id: record.instagram_media_id, error: outcome.error || '' })
      // A real failure also closes the 30-minute window so we retry at most once
      // per 30 minutes instead of retrying every scheduled run.
      await saveYouTubeSettings({ autoPublish: settings.autoPublish, last_attempt_at: new Date(nowMs()).toISOString() })
      break
    } else if (outcome.skipped === 'quota-exceeded') {
      // YouTube's daily upload quota is spent: stop the whole pass instead of
      // hammering the API with every remaining Reel. The record stays queued
      // and is retried automatically on the next 30-minute slot.
      await saveYouTubeSettings({ autoPublish: settings.autoPublish, last_attempt_at: new Date(nowMs()).toISOString() })
      break
    }
  }
  return { ok: true, processed, failed, remaining: Math.max(0, pending.length - processed.length - failed.length), settings }
}

export async function retryYouTubeUpload(mediaId, options = {}) {
  const record = await readRecord(mediaId)
  if (!record) return { ok: false, status: 404, error: 'YouTube upload record not found.' }
  if (record.status === 'uploaded' && record.youtube_video_id) return { ok: false, status: 409, error: 'This Reel is already uploaded.' }
  await writeRecord({ ...record, status: 'queued', retry_count: 0, next_retry_at: '', permanent_failure: false, last_error: '' })
  const outcome = await processOneRecord({ ...record, status: 'queued', retry_count: 0, next_retry_at: '', permanent_failure: false }, { ...options, force: true })
  if (outcome.status === 'uploaded') return { ok: true, status: 200, record: outcome.record }
  return { ok: false, status: 502, error: outcome.error || outcome.skipped || 'Retry failed.', record: outcome.record || null }
}

// Manual "post this reel now" — step 1: finds the reel on the website (mirror
// index), creates a queued record if none exists (or resets a failed one), and
// returns it. The actual upload runs in the background worker with
// targetId = the reel id (see processYouTubeQueue), so it never races the
// synchronous function's time limit.
export async function prepareReelForUpload(mediaId) {
  const id = String(mediaId || '').trim()
  if (!id) return { ok: false, status: 400, error: 'Missing reel id.' }
  const entry = (await readIndex().catch(() => [])).find((e) => String(e.id) === id || String(e.post?.media_id || '') === id)
  if (!entry) return { ok: false, status: 404, error: 'Reel not found on the website.' }
  const isReel = String(entry.media_type || '').toUpperCase() === 'VIDEO' || (entry.slides || []).some((s) => s && s.kind === 'video')
  if (!isReel) return { ok: false, status: 400, error: 'That post is not a reel.' }
  const existing = await readRecord(entry.id)
  if (existing?.status === 'uploaded' && existing.youtube_video_id) return { ok: false, status: 409, error: 'This Reel is already uploaded.', record: existing }
  if (existing?.status === 'queued' || existing?.status === 'uploading') return { ok: true, status: 200, record: existing }
  if (existing) await store().delete(keyFor(entry.id)).catch(() => {})
  const videoSource = (entry.video_sources || [])[0]
  const item = {
    id: entry.id,
    caption: entry.caption_text || '',
    media_type: 'VIDEO',
    media_url: entry.media_url || videoSource?.url || '',
    timestamp: entry.timestamp || '',
    permalink: entry.permalink || '',
  }
  const queued = await queueReelForYouTube(item, { deletedIds: [] })
  if (!queued.queued) return { ok: false, status: 409, error: `Could not queue the reel (${queued.reason}).`, record: queued.record || null }
  return { ok: true, status: 200, record: queued.record }
}

// Manual "post this reel now": finds the reel on the website (mirror index),
// creates a queued record if none exists, then uploads it immediately (no
// 30-minute spacing, no retry backoff). Used by the admin page's per-reel
// "Post to YouTube" button. Returns { ok, record } or { ok:false, error }.
export async function postReelNow(mediaId, options = {}) {
  const id = String(mediaId || '').trim()
  if (!id) return { ok: false, status: 400, error: 'Missing reel id.' }
  const entry = (await readIndex().catch(() => [])).find((e) => String(e.id) === id || String(e.post?.media_id || '') === id)
  if (!entry) return { ok: false, status: 404, error: 'Reel not found on the website.' }
  const isReel = String(entry.media_type || '').toUpperCase() === 'VIDEO' || (entry.slides || []).some((s) => s && s.kind === 'video')
  if (!isReel) return { ok: false, status: 400, error: 'That post is not a reel.' }
  const existing = await readRecord(entry.id)
  if (existing?.status === 'uploaded' && existing.youtube_video_id) return { ok: false, status: 409, error: 'This Reel is already uploaded.', record: existing }
  const videoSource = (entry.video_sources || [])[0]
  const item = {
    id: entry.id,
    caption: entry.caption_text || '',
    media_type: 'VIDEO',
    media_url: entry.media_url || videoSource?.url || '',
    timestamp: entry.timestamp || '',
    permalink: entry.permalink || '',
  }
  let record = existing
  if (!record || record.status === 'failed' || record.status === 'uploaded') {
    if (record) await store().delete(keyFor(entry.id)).catch(() => {})
    const queued = await queueReelForYouTube(item, { deletedIds: [] })
    if (!queued.queued && queued.reason !== 'already-queued') return { ok: false, status: 409, error: `Could not queue the reel (${queued.reason}).`, record: queued.record || null }
    record = queued.record || (await readRecord(entry.id))
  }
  if (!record) return { ok: false, status: 500, error: 'Could not create the upload record.' }
  const outcome = await processOneRecord(record, { ...options, force: true, instagramItem: item })
  if (outcome.status === 'uploaded') return { ok: true, status: 200, record: outcome.record }
  return { ok: false, status: 502, error: outcome.error || outcome.skipped || 'Upload failed.', record: outcome.record || null }
}

// Removes "uploaded" records whose YouTube video no longer exists (e.g. the
// operator deleted the videos in YouTube Studio). Records whose video is still
// live are kept. Returns { checked, removed, kept, error? }.
export async function reconcileUploadedYouTubeRecords(options = {}) {
  const { getValidYouTubeAccessToken } = await import('./youtube-auth.mjs')
  let accessToken = options.accessToken
  if (!accessToken) {
    try { accessToken = (await getValidYouTubeAccessToken()).accessToken } catch (error) { return { checked: 0, removed: [], kept: [], error: String((error && error.message) || error) } }
  }
  const records = await readYouTubeRecords()
  const uploaded = records.filter((record) => record.status === 'uploaded' && record.youtube_video_id)
  const removed = []
  const kept = []
  // YouTube's videos.list accepts up to 50 ids per call.
  for (let i = 0; i < uploaded.length; i += 50) {
    const chunk = uploaded.slice(i, i + 50)
    const ids = chunk.map((r) => r.youtube_video_id).join(',')
    const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?part=id&id=${encodeURIComponent(ids)}`, { headers: { authorization: `Bearer ${accessToken}` } })
    if (!response.ok) {
      const body = await response.json().catch(() => ({}))
      const insufficient = response.status === 403 && /insufficient|scope|permission/i.test(JSON.stringify(body || {}))
      return { checked: i, removed, kept, error: insufficient ? 'The YouTube connection only has the upload permission; click “Reconnect YouTube” once to also allow checking the channel, or use “Clear uploaded records”.' : `YouTube API error ${response.status}${body?.error?.message ? `: ${body.error.message}` : ''}` }
    }
    const body = await response.json().catch(() => ({}))
    const live = new Set((body.items || []).map((it) => String(it.id)))
    for (const record of chunk) {
      if (live.has(String(record.youtube_video_id))) { kept.push(record.instagram_media_id); continue }
      await store().delete(keyFor(record.instagram_media_id)).catch(() => {})
      removed.push({ instagram_media_id: record.instagram_media_id, youtube_video_id: record.youtube_video_id })
    }
  }
  return { checked: uploaded.length, removed, kept }
}

export async function runYouTubePublishingPass(options = {}) {
  const settings = await readYouTubeSettings()
  if (!settings.autoPublish && !options.force && !options.targetId) return { ok: true, skipped: 'automatic-publishing-disabled', processed: [], failed: [] }
  const items = options.items || []
  if (items.length) await queueReelsFromItems(items, options)
  return processYouTubeQueue(options)
}

export function publicYouTubeRecord(record) {
  if (!record) return null
  return {
    instagram_media_id: record.instagram_media_id,
    youtube_video_id: record.youtube_video_id || '',
    caption: record.caption || '',
    title: record.title || '',
    status: record.status || 'queued',
    privacy_status: record.privacy_status || YOUTUBE_PRIVACY_STATUS,
    uploaded_at: record.uploaded_at || '',
    created_at: record.created_at || record.queued_at || '',
    queued_at: record.queued_at || '',
    last_error: record.last_error || '',
    retry_count: Number(record.retry_count) || 0,
    attempts: Number(record.attempts) || 0,
    next_retry_at: record.next_retry_at || '',
    thumbnail_set: record.thumbnail_set === true,
    instagram_timestamp: record.instagram_timestamp || '',
  }
}

export function youtubeRecordsSummary(records = []) {
  return {
    queued: records.filter((r) => r.status === 'queued').length,
    uploading: records.filter((r) => r.status === 'uploading').length,
    uploaded: records.filter((r) => r.status === 'uploaded').length,
    failed: records.filter((r) => r.status === 'failed').length,
  }
}

// Release upload locks left behind by an interrupted run. Only removes locks
// that are missing an expiry or whose expiry has already passed unless
// `includeActive` is set by an authenticated admin action.
export async function clearStaleYouTubeLocks({ includeActive = false } = {}) {
  const listed = await store().list({ prefix: LOCK_PREFIX }).catch(() => null)
  const keys = (listed?.blobs || []).map((blob) => blob.key).filter(Boolean)
  const now = nowMs()
  let removed = 0
  for (const key of keys) {
    const lock = await store().get(key, { type: 'json' }).catch(() => null)
    const until = Number(lock?.locked_until) || 0
    if (includeActive || !until || until <= now) {
      await store().delete(key).catch(() => {})
      removed++
    }
  }
  return { total: keys.length, removed }
}

// Re-queue failed records that never produced a YouTube video ID. Used by an
// authenticated admin action after a code/config fix so the retry limit does
// not strand a Reel forever.
export async function resetFailedYouTubeRecords() {
  const records = await readYouTubeRecords()
  let reset = 0
  for (const record of records) {
    if (record.status !== 'failed' || record.youtube_video_id) continue
    await writeRecord({
      ...record,
      status: 'queued',
      retry_count: 0,
      next_retry_at: '',
      permanent_failure: false,
      last_error: '',
    })
    reset++
  }
  return reset
}

// Remove all pending (queued/failed/uploading) records so nothing is picked up
// by the scheduled worker. Uploaded records are left untouched for deletion.
export async function clearPendingYouTubeRecords() {
  const records = await readYouTubeRecords()
  let removed = 0
  for (const record of records) {
    if (record.status === 'uploaded') continue
    await store().delete(keyFor(record.instagram_media_id)).catch(() => {})
    removed++
  }
  return removed
}

// Delete a video from the connected YouTube channel. Requires an OAuth token
// with a delete-capable scope (youtube / youtube.force-ssl), not upload-only.
export async function deleteYouTubeVideo(videoId, accessToken) {
  const id = String(videoId || '').trim()
  if (!id) throw new Error('Missing YouTube video ID.')
  const token = accessToken || await getAccessTokenForUpload()
  const response = await fetch(`https://www.googleapis.com/youtube/v3/videos?id=${encodeURIComponent(id)}`, {
    method: 'DELETE',
    headers: { authorization: `Bearer ${token}` },
  })
  if (response.status === 404) return { videoId: id, deleted: true, alreadyGone: true }
  if (!response.ok) {
    const body = await response.json().catch(() => ({}))
    const error = new Error(`YouTube delete failed (${response.status})${body?.error?.message ? `: ${body.error.message}` : ''}.`)
    error.status = response.status
    error.insufficientScope = response.status === 403 && /insufficient|scope|permission/i.test(JSON.stringify(body || {}))
    throw error
  }
  return { videoId: id, deleted: true }
}

// Delete every uploaded YouTube video recorded in Blobs and remove its record.
export async function deleteAllUploadedYouTubeVideos(options = {}) {
  const { getValidYouTubeAccessToken } = await import('./youtube-auth.mjs')
  const accessToken = options.accessToken || (await getValidYouTubeAccessToken()).accessToken
  const records = await readYouTubeRecords()
  const uploaded = records.filter((record) => record.status === 'uploaded' && record.youtube_video_id)
  const deleted = []
  const failed = []
  for (const record of uploaded) {
    try {
      await deleteYouTubeVideo(record.youtube_video_id, accessToken)
      deleted.push({ instagram_media_id: record.instagram_media_id, youtube_video_id: record.youtube_video_id })
      await store().delete(keyFor(record.instagram_media_id)).catch(() => {})
    } catch (error) {
      failed.push({ instagram_media_id: record.instagram_media_id, youtube_video_id: record.youtube_video_id, error: String(error?.message || error), insufficientScope: Boolean(error?.insufficientScope) })
    }
  }
  return { deleted, failed, total: uploaded.length }
}
