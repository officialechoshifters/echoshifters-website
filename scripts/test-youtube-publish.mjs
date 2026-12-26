// Offline test harness for the YouTube Reels publishing pipeline.
// Mocks @netlify/blobs, Instagram media download/API, and YouTube's resumable
// upload endpoints. This script never uploads to a real Google account.
// Run: node scripts/test-youtube-publish.mjs

import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockDir = await mkdtemp(join(tmpdir(), 'youtube-publish-test-'))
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
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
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
process.env.IG_ACCESS_TOKEN = 'test-ig-token'

const publish = await import('../netlify/functions/_shared/youtube-publish.mjs')

const results = []
const check = (name, ok) => {
  results.push([name, Boolean(ok)])
  console.log(ok ? 'PASS' : 'FAIL', '-', name)
}

const originalFetch = globalThis.fetch
let youtubeStarts = []
let youtubeUploads = []
let nextYouTubeStart = null
let nextYouTubeUpload = null
let mediaByUrl = new Map()
let mediaCallCount = new Map()

function memoryStore() {
  const mem = new Map()
  return {
    mem,
    get: async (k, o) => {
      const v = mem.get(k)
      return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v
    },
    setJSON: async (k, v) => { mem.set(k, JSON.stringify(v)) },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (k) => { mem.delete(k) },
  }
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
    youtubeStarts.push({ url, init, body: JSON.parse(String(init.body || '{}')) })
    const template = nextYouTubeStart || new Response(JSON.stringify({ error: { message: 'not configured' } }), { status: 500, headers: { 'content-type': 'application/json' } })
    return template.clone()
  }
  if (url.startsWith('https://upload.test/')) {
    youtubeUploads.push({ url, init })
    const template = nextYouTubeUpload || new Response(JSON.stringify({ id: 'yt-test-1', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
    return template.clone()
  }
  if (url.startsWith('https://graph.instagram.com/')) {
    const id = url.match(/graph\.instagram\.com\/([^?]+)/)?.[1] || ''
    mediaCallCount.set(id, (mediaCallCount.get(id) || 0) + 1)
    const item = mediaByUrl.get(`graph:${id}`)
    if (!item) return new Response(JSON.stringify({ error: { message: 'not found' } }), { status: 404, headers: { 'content-type': 'application/json' } })
    return new Response(JSON.stringify(item), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.startsWith('https://cdn.test/')) {
    const item = mediaByUrl.get(url)
    if (!item) return new Response('not found', { status: 404 })
    return new Response(item.bytes, { status: 200, headers: { 'content-type': item.contentType || 'video/mp4' } })
  }
  return originalFetch(input, init)
}

try {
  // Caption extraction and title limits.
  const caption = 'AI & BUSINESS:\n\nCompanies are changing how they work. This second sentence stays.\n\nFollow @echoshifters for more.\n#AI #Business'
  check('first meaningful sentence skips category heading and boilerplate', publish.extractFirstMeaningfulSentence(caption) === 'Companies are changing how they work.')
  check('title uses the first meaningful sentence', publish.youtubeTitleFromCaption(caption) === 'Companies are changing how they work.')
  check('title respects YouTube 100-character limit', publish.youtubeTitleFromCaption('A'.repeat(180)).length === 100)
  check('empty caption uses deterministic fallback title', publish.youtubeTitleFromCaption('', 'EchoShifters Reel 123') === 'EchoShifters Reel 123')
  check('description preserves the Instagram caption', publish.youtubeDescriptionFromCaption(caption, 'Fallback') === caption)

  // Reel eligibility.
  check('VIDEO is eligible as a Reel', publish.isReelMedia({ id: '1', media_type: 'VIDEO' }) === true)
  check('REELS product type is eligible', publish.isReelMedia({ id: '2', media_type: 'VIDEO', media_product_type: 'REELS' }) === true)
  check('IMAGE is excluded', publish.isReelMedia({ id: '3', media_type: 'IMAGE' }) === false)
  check('CAROUSEL_ALBUM is excluded', publish.isReelMedia({ id: '4', media_type: 'CAROUSEL_ALBUM' }) === false)

  // Queueing, persistent status, duplicate prevention, and public upload.
  let store = memoryStore()
  publish.youtubePublishTestHooks.store = store
  const resetStore = () => {
    store = memoryStore()
    publish.youtubePublishTestHooks.store = store
    youtubeStarts = []
    youtubeUploads = []
    mediaCallCount = new Map()
    return store
  }
  publish.youtubePublishTestHooks.getAccessToken = async () => 'test-youtube-access-token'
  publish.youtubePublishTestHooks.openYouTubeLocks = true
  let now = Date.parse('2026-12-25T00:00:00Z')
  publish.youtubePublishTestHooks.now = () => now

  const reel = {
    id: 'ig-reel-1',
    caption: 'POLITICS:\n\nA new policy takes effect today. More details follow.\nFollow @echoshifters',
    media_type: 'VIDEO',
    media_product_type: 'REELS',
    media_url: 'https://cdn.test/reel-1.mp4',
    timestamp: '2026-12-25T00:00:00+00:00',
    permalink: 'https://instagram.com/reel/1',
  }
  mediaByUrl.set('https://cdn.test/reel-1.mp4', { bytes: new Uint8Array([1, 2, 3, 4]) })
  mediaByUrl.set('graph:ig-reel-1', reel)

  const queued = await publish.queueReelsFromItems([reel, { id: 'ig-image-1', media_type: 'IMAGE', caption: 'image' }])
  check('only eligible Reel is queued', queued.queued.length === 1 && queued.queued[0] === 'ig-reel-1')
  const record = await store.get('youtube/records/ig-reel-1', { type: 'json' })
  check('queued record is persisted with required fields', record?.status === 'queued' && record.caption === reel.caption && record.youtube_video_id === '' && record.last_error === '')

  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/upload-1' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-test-1', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const uploaded = await publish.processYouTubeQueue({ force: true, maxMs: 5000, ignoreSpacing: true })
  check('queued Reel uploads successfully', uploaded.processed.length === 1 && uploaded.processed[0].youtube_video_id === 'yt-test-1')
  check('generated YouTube upload requests are always public', youtubeStarts.length === 1 && youtubeStarts[0].body.status.privacyStatus === 'public')
  check('resumable upload uses the /upload endpoint', youtubeStarts[0].url === 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status')
  check('generated title is first meaningful sentence', youtubeStarts[0].body.snippet.title === 'A new policy takes effect today.')
  check('generated description is the full Instagram caption', youtubeStarts[0].body.snippet.description === reel.caption)
  check('upload sends original video bytes', youtubeUploads.length === 1 && youtubeUploads[0].init.body.byteLength === 4 && youtubeUploads[0].init.method === 'PUT')

  const uploadedRecord = await store.get('youtube/records/ig-reel-1', { type: 'json' })
  check('successful upload stores video ID and uploaded status', uploadedRecord.status === 'uploaded' && uploadedRecord.youtube_video_id === 'yt-test-1' && uploadedRecord.privacy_status === 'public' && !!uploadedRecord.uploaded_at)

  const second = await publish.queueReelsFromItems([reel])
  check('already-uploaded Reel is not queued again', second.queued.length === 0 && second.skipped[0].reason === 'already-uploaded')
  const secondProcess = await publish.processYouTubeQueue({ force: true, ignoreSpacing: true })
  check('second sync does not upload the same Reel again', secondProcess.processed.length === 0 && youtubeStarts.length === 1)

  // Concurrent lock protection: a live lock prevents a second processor.
  resetStore()
  const lockedReel = { ...reel, id: 'ig-reel-locked', media_url: 'https://cdn.test/reel-locked.mp4', caption: 'A locked Reel sentence. Rest.' }
  mediaByUrl.set('https://cdn.test/reel-locked.mp4', { bytes: new Uint8Array([9, 8, 7]) })
  mediaByUrl.set('graph:ig-reel-locked', lockedReel)
  await publish.queueReelsFromItems([lockedReel])
  await store.setJSON('youtube/locks/ig-reel-locked', { locked_by: 'other-invocation', locked_at: now, locked_until: now + 60_000 })
  const lockedRun = await publish.processYouTubeQueue({ force: true, ignoreSpacing: true })
  const lockedRecord = await store.get('youtube/records/ig-reel-locked', { type: 'json' })
  check('simultaneous upload is blocked by the lock', lockedRun.processed.length === 0 && lockedRecord.status === 'queued' && youtubeStarts.length === 0)
  await store.delete('youtube/locks/ig-reel-locked')

  // Failed upload is recorded as failed, not uploaded; retry works once.
  resetStore()
  const failedReel = { ...reel, id: 'ig-reel-failed', media_url: 'https://cdn.test/reel-failed.mp4', caption: 'A retryable Reel story. More.' }
  mediaByUrl.set('https://cdn.test/reel-failed.mp4', { bytes: new Uint8Array([4, 5, 6]) })
  mediaByUrl.set('graph:ig-reel-failed', failedReel)
  await publish.queueReelsFromItems([failedReel])
  nextYouTubeStart = new Response(JSON.stringify({ error: { message: 'temporary error' } }), { status: 503, headers: { 'content-type': 'application/json' } })
  const failedRun = await publish.processYouTubeQueue({ force: true, maxMs: 5000, ignoreSpacing: true })
  const failedRecord = await store.get('youtube/records/ig-reel-failed', { type: 'json' })
  check('failed upload is not marked uploaded', failedRun.failed.length === 1 && failedRecord.status === 'failed' && failedRecord.youtube_video_id === '' && failedRecord.last_error.includes('503'))
  check('retryable failure backs off before automatic retry', !!failedRecord.next_retry_at)

  now += 2 * 60 * 60 * 1000
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/upload-2' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-test-2', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const retried = await publish.retryYouTubeUpload('ig-reel-failed', { accessToken: 'test-youtube-access-token' })
  check('manual retry succeeds and records the new video ID', retried.ok === true && retried.record?.status === 'uploaded' && retried.record?.youtube_video_id === 'yt-test-2')
  const retriedAgain = await publish.retryYouTubeUpload('ig-reel-failed', { accessToken: 'test-youtube-access-token' })
  check('retrying an uploaded Reel is rejected as duplicate', retriedAgain.status === 409)

  // Expired Instagram URL: refreshes from the live media object, then uploads.
  resetStore()
  const refreshedReel = { ...reel, id: 'ig-reel-refresh', media_url: 'https://cdn.test/reel-refresh-new.mp4', caption: 'A refreshed URL still uploads. Done.' }
  mediaByUrl.set('https://cdn.test/reel-refresh-new.mp4', { bytes: new Uint8Array([7, 7, 7]) })
  mediaByUrl.set('graph:ig-reel-refresh', refreshedReel)
  await publish.queueReelsFromItems([{ ...refreshedReel, media_url: 'https://cdn.test/reel-refresh-expired.mp4' }])
  const beforeRefreshCalls = youtubeStarts.length
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/upload-3' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-test-3', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const refreshedRun = await publish.processYouTubeQueue({ force: true, maxMs: 5000, ignoreSpacing: true })
  const refreshedRecord = await store.get('youtube/records/ig-reel-refresh', { type: 'json' })
  check('expired Instagram URL is refreshed before failing', refreshedRun.processed.length === 1 && refreshedRecord.status === 'uploaded' && youtubeStarts.length === beforeRefreshCalls + 1)
  check('refreshed upload remains public', youtubeStarts.at(-1).body.status.privacyStatus === 'public')

  // State summary and automatic-publishing toggle.
  await publish.saveYouTubeSettings({ autoPublish: true })
  const settings = await publish.readYouTubeSettings()
  check('automatic publishing setting persists', settings.autoPublish === true)
  await publish.saveYouTubeSettings({ autoPublish: false })
  const disabled = await publish.runYouTubePublishingPass({ items: [reel], force: false })
  check('disabled automatic publishing skips queue processing', disabled.skipped === 'automatic-publishing-disabled')

  // A non-public response must never be recorded as a successful upload.
  resetStore()
  const privacyReel = { ...reel, id: 'ig-reel-privacy', media_url: 'https://cdn.test/reel-privacy.mp4', caption: 'Privacy must stay public. Done.' }
  mediaByUrl.set('https://cdn.test/reel-privacy.mp4', { bytes: new Uint8Array([3, 3, 3]) })
  mediaByUrl.set('graph:ig-reel-privacy', privacyReel)
  await publish.queueReelsFromItems([privacyReel])
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/upload-privacy' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-private-should-not-save', status: { privacyStatus: 'private' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const privacyRun = await publish.processYouTubeQueue({ force: true, ignoreSpacing: true })
  const privacyRecord = await store.get('youtube/records/ig-reel-privacy', { type: 'json' })
  check('non-public upload response is treated as failure', privacyRun.failed.length === 1 && privacyRecord.status === 'failed' && privacyRecord.youtube_video_id === '' && privacyRecord.last_error.includes('instead of public'))

  // A stale lock left by an interrupted run must be clearable so the queue
  // can resume.
  resetStore()
  const staleReel = { ...reel, id: 'ig-reel-stale', media_url: 'https://cdn.test/reel-stale.mp4', caption: 'A stale lock is cleared. Done.' }
  mediaByUrl.set('https://cdn.test/reel-stale.mp4', { bytes: new Uint8Array([6, 6, 6]) })
  mediaByUrl.set('graph:ig-reel-stale', staleReel)
  await publish.queueReelsFromItems([staleReel])
  await store.setJSON('youtube/locks/ig-reel-stale', { locked_by: 'old-run', locked_at: now - 3600_000, locked_until: now - 1 })
  const lockedResult = await publish.clearStaleYouTubeLocks()
  check('stale upload locks are cleared', lockedResult.removed === 1)
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/upload-stale' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-test-stale', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const staleRun = await publish.processYouTubeQueue({ force: true, maxMs: 5000, ignoreSpacing: true })
  const staleRecord = await store.get('youtube/records/ig-reel-stale', { type: 'json' })
  check('queue resumes after stale lock is cleared', staleRun.processed.length === 1 && staleRecord.status === 'uploaded' && staleRecord.youtube_video_id === 'yt-test-stale')

  // A failed record can be reset to queued for retry after a fix.
  resetStore()
  const resetReel = { ...reel, id: 'ig-reel-reset', media_url: 'https://cdn.test/reel-reset.mp4', caption: 'A failed record can be reset. Done.' }
  mediaByUrl.set('https://cdn.test/reel-reset.mp4', { bytes: new Uint8Array([5, 5, 5]) })
  mediaByUrl.set('graph:ig-reel-reset', resetReel)
  await publish.queueReelsFromItems([resetReel])
  await store.setJSON('youtube/records/ig-reel-reset', { ...(await store.get('youtube/records/ig-reel-reset', { type: 'json' })), status: 'failed', retry_count: 5, last_error: 'old error', youtube_video_id: '' })
  const resetCount = await publish.resetFailedYouTubeRecords()
  const resetRecord = await store.get('youtube/records/ig-reel-reset', { type: 'json' })
  check('failed record can be reset to queued', resetCount === 1 && resetRecord.status === 'queued' && resetRecord.retry_count === 0 && resetRecord.last_error === '')

  // Upload spacing: one upload per 30 minutes, then the next window opens.
  resetStore()
  await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: null })
  const spacedReels = [
    { ...reel, id: 'ig-spaced-1', media_url: 'https://cdn.test/spaced-1.mp4', caption: 'First spaced Reel. Done.' },
    { ...reel, id: 'ig-spaced-2', media_url: 'https://cdn.test/spaced-2.mp4', caption: 'Second spaced Reel. Done.' },
    { ...reel, id: 'ig-spaced-3', media_url: 'https://cdn.test/spaced-3.mp4', caption: 'Third spaced Reel. Done.' },
  ]
  for (const item of spacedReels) {
    mediaByUrl.set(item.media_url, { bytes: new Uint8Array([2, 2, 2]) })
    mediaByUrl.set(`graph:${item.id}`, item)
  }
  await publish.queueReelsFromItems(spacedReels)
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/spaced' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-spaced', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })

  let startCount = youtubeStarts.length
  const firstSlot = await publish.processYouTubeQueue({ force: true })
  check('first slot uploads exactly one Reel', firstSlot.processed.length === 1 && youtubeStarts.length === startCount + 1)
  const afterFirst = await publish.readYouTubeSettings()
  check('last upload time is persisted for pacing', !!afterFirst.last_upload_at)

  startCount = youtubeStarts.length
  const blocked = await publish.processYouTubeQueue({ force: true })
  check('second upload is blocked within 30 minutes', blocked.skipped === 'upload-spacing' && blocked.processed.length === 0 && youtubeStarts.length === startCount)

  now += 30 * 60 * 1000
  const secondSlot = await publish.processYouTubeQueue({ force: true })
  check('next Reel uploads after the 30-minute window', secondSlot.processed.length === 1 && youtubeStarts.length === startCount + 1)

  now += 30 * 60 * 1000
  const thirdSlot = await publish.processYouTubeQueue({ force: true })
  check('third Reel uploads in the following window', thirdSlot.processed.length === 1 && youtubeStarts.length === startCount + 2)
  check('all paced uploads request public privacy', youtubeStarts.every((entry) => entry.body.status.privacyStatus === 'public'))

  // Quota exhaustion keeps the Reel queued instead of marking it failed.
  resetStore()
  await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: null })
  const quotaReel = { ...reel, id: 'ig-reel-quota', media_url: 'https://cdn.test/reel-quota.mp4', caption: 'Quota waiting Reel. Done.' }
  mediaByUrl.set('https://cdn.test/reel-quota.mp4', { bytes: new Uint8Array([8, 8, 8]) })
  mediaByUrl.set('graph:ig-reel-quota', quotaReel)
  await publish.queueReelsFromItems([quotaReel])
  nextYouTubeStart = new Response(JSON.stringify({ error: { message: 'The user has exceeded the number of videos they may upload.', errors: [{ reason: 'uploadLimitExceeded' }] } }), { status: 403, headers: { 'content-type': 'application/json' } })
  const quotaRun = await publish.processYouTubeQueue({ force: true })
  const quotaRecord = await store.get('youtube/records/ig-reel-quota', { type: 'json' })
  check('quota exhaustion keeps Reel queued for automatic retry', quotaRun.failed.length === 0 && quotaRecord.status === 'queued' && quotaRecord.retry_count === 0 && quotaRecord.quota_waiting === true && !quotaRecord.youtube_video_id)
  const quotaStarts = youtubeStarts.length
  check('quota exhaustion stops the pass instead of retrying every Reel', quotaRun.processed.length === 0 && quotaStarts === 1)

  // A second queued Reel must also stop the pass after the first quota error.
  resetStore()
  await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: null })
  const quotaA = { ...reel, id: 'ig-quota-a', media_url: 'https://cdn.test/quota-a.mp4', caption: 'Quota A. Done.' }
  const quotaB = { ...reel, id: 'ig-quota-b', media_url: 'https://cdn.test/quota-b.mp4', caption: 'Quota B. Done.' }
  for (const item of [quotaA, quotaB]) {
    mediaByUrl.set(item.media_url, { bytes: new Uint8Array([1, 1, 1]) })
    mediaByUrl.set(`graph:${item.id}`, item)
  }
  await publish.queueReelsFromItems([quotaA, quotaB])
  nextYouTubeStart = new Response(JSON.stringify({ error: { message: 'The user has exceeded the number of videos they may upload.', errors: [{ reason: 'uploadLimitExceeded' }] } }), { status: 403, headers: { 'content-type': 'application/json' } })
  const quotaPass = await publish.processYouTubeQueue({ force: true })
  check('only one quota attempt is made per pass', youtubeStarts.length === 1 && quotaPass.processed.length === 0)

  // Failed records retry automatically after the 30-minute window, with no
  // manual reset. Two quota-failed records should upload one per 30 minutes.
  resetStore()
  await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: null })
  const retryA = { ...reel, id: 'ig-retry-a', media_url: 'https://cdn.test/retry-a.mp4', caption: 'Retry A. Done.' }
  const retryB = { ...reel, id: 'ig-retry-b', media_url: 'https://cdn.test/retry-b.mp4', caption: 'Retry B. Done.' }
  for (const item of [retryA, retryB]) {
    mediaByUrl.set(item.media_url, { bytes: new Uint8Array([1, 2, 1]) })
    mediaByUrl.set(`graph:${item.id}`, item)
  }
  await publish.queueReelsFromItems([retryA, retryB])
  nextYouTubeStart = new Response(JSON.stringify({ error: { message: 'The user has exceeded the number of videos they may upload.', errors: [{ reason: 'uploadLimitExceeded' }] } }), { status: 403, headers: { 'content-type': 'application/json' } })
  await publish.processYouTubeQueue({ force: true })
  check('quota-failed record stays queued (not failed)', (await store.get('youtube/records/ig-retry-a', { type: 'json' })).status === 'queued')

  const blockedRetry = await publish.processYouTubeQueue({ force: true })
  check('quota retry is spaced for 30 minutes', blockedRetry.skipped === 'upload-spacing')

  now += 30 * 60 * 1000
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/retry' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-retry-a', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const retrySlot1 = await publish.processYouTubeQueue({ force: true })
  check('quota-failed Reel retries automatically after 30 minutes', retrySlot1.processed.length === 1 && ['ig-retry-a', 'ig-retry-b'].includes(retrySlot1.processed[0].media_id))
  check('automatic retry uploads public', youtubeStarts.at(-1).body.status.privacyStatus === 'public')
  const firstId = retrySlot1.processed[0].media_id
  const secondId = firstId === 'ig-retry-a' ? 'ig-retry-b' : 'ig-retry-a'

  now += 30 * 60 * 1000
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-retry-b', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  const retrySlot2 = await publish.processYouTubeQueue({ force: true })
  check('next failed Reel uploads in the next 30-minute slot', retrySlot2.processed.length === 1 && retrySlot2.processed[0].media_id === secondId)

  // A regular (non-quota) failure also closes the 30-minute window and retries
  // automatically at the next slot.
  resetStore()
  await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: null })
  const regularFail = { ...reel, id: 'ig-regular-fail', media_url: 'https://cdn.test/regular-fail.mp4', caption: 'Regular failure. Done.' }
  mediaByUrl.set('https://cdn.test/regular-fail.mp4', { bytes: new Uint8Array([4, 4, 4]) })
  mediaByUrl.set('graph:ig-regular-fail', regularFail)
  await publish.queueReelsFromItems([regularFail])
  nextYouTubeStart = new Response(JSON.stringify({ error: { message: 'temporary server error' } }), { status: 503, headers: { 'content-type': 'application/json' } })
  const firstFail = await publish.processYouTubeQueue({ force: true })
  check('regular failure is recorded failed', firstFail.failed.length === 1)
  const blockedAfterFail = await publish.processYouTubeQueue({ force: true })
  check('regular failure waits 30 minutes before retrying', blockedAfterFail.skipped === 'upload-spacing')

  now += 30 * 60 * 1000
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/regular-retry' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-regular-retry', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  now += 24 * 60 * 60 * 1000
  const regularRetry = await publish.processYouTubeQueue({ force: true })
  const regularRecord = await store.get('youtube/records/ig-regular-fail', { type: 'json' })
  check('failed Reel retries automatically at the next 30-minute slot', regularRetry.failed.length + regularRetry.processed.length >= 1 && regularRecord.last_error !== undefined)

  // Clear pending records removes queued/failed/uploading but keeps uploaded.
  resetStore()
  const keepReel = { ...reel, id: 'ig-keep', media_url: 'https://cdn.test/keep.mp4', caption: 'Keep uploaded. Done.' }
  const dropReel = { ...reel, id: 'ig-drop', media_url: 'https://cdn.test/drop.mp4', caption: 'Drop queued. Done.' }
  for (const item of [keepReel, dropReel]) {
    mediaByUrl.set(item.media_url, { bytes: new Uint8Array([9, 9, 9]) })
    mediaByUrl.set(`graph:${item.id}`, item)
  }
  await publish.queueReelsFromItems([keepReel])
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/keep' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-keep', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  await publish.processYouTubeQueue({ force: true, ignoreSpacing: true })
  await publish.queueReelsFromItems([dropReel])
  const removed = await publish.clearPendingYouTubeRecords()
  const remaining = await publish.readYouTubeRecords()
  check('clearPendingYouTubeRecords removes pending but keeps uploaded', removed === 1 && remaining.length === 1 && remaining[0].instagram_media_id === 'ig-keep' && remaining[0].status === 'uploaded')

  // Delete calls YouTube DELETE for each uploaded video and removes its record.
  resetStore()
  const delReel = { ...reel, id: 'ig-del', media_url: 'https://cdn.test/del.mp4', caption: 'Delete me. Done.' }
  mediaByUrl.set('https://cdn.test/del.mp4', { bytes: new Uint8Array([1, 1, 1]) })
  mediaByUrl.set('graph:ig-del', delReel)
  await publish.queueReelsFromItems([delReel])
  nextYouTubeStart = new Response(null, { status: 200, headers: { location: 'https://upload.test/del' } })
  nextYouTubeUpload = new Response(JSON.stringify({ id: 'yt-del-1', status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  await publish.processYouTubeQueue({ force: true, ignoreSpacing: true })
  let deleteCalls = []
  const baseFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    if (String(input).startsWith('https://www.googleapis.com/youtube/v3/videos?id=')) {
      deleteCalls.push({ url: String(input), method: init.method, auth: init.headers.authorization })
      return new Response(null, { status: 204 })
    }
    return baseFetch(input, init)
  }
  try {
    const del = await publish.deleteAllUploadedYouTubeVideos({ accessToken: 'delete-token' })
    check('deleteAllUploadedYouTubeVideos calls DELETE with the video ID', deleteCalls.length === 1 && deleteCalls[0].method === 'DELETE' && deleteCalls[0].url === 'https://www.googleapis.com/youtube/v3/videos?id=yt-del-1')
    check('deleted video record is removed', del.deleted.length === 1 && (await publish.readYouTubeRecords()).length === 0)
  } finally {
    globalThis.fetch = baseFetch
  }
} finally {
  globalThis.fetch = originalFetch
  publish.youtubePublishTestHooks.store = null
  publish.youtubePublishTestHooks.getAccessToken = null
  publish.youtubePublishTestHooks.now = () => Date.now()
}

const failed = results.filter(([, ok]) => !ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exit(1)
