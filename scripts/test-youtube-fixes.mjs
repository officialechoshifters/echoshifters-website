// Offline tests for the YouTube publishing fixes:
//  - oldest reel first ordering
//  - thumbnail set to the reel's first frame (poster)
//  - targetId (manual post-now) bypasses spacing and picks that reel
//  - reconcileUploadedYouTubeRecords removes records whose video is gone
//  - settings: autoPublishSince is stamped when auto publishing turns on
// Never touches a real Google account. Run: node scripts/test-youtube-fixes.mjs

import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockDir = await mkdtemp(join(tmpdir(), 'youtube-fixes-test-'))
const mockPath = join(mockDir, 'blobs.mjs')
await writeFile(
  mockPath,
  `const mem = new Map()
export function getStore() {
  return {
    get: async (k, o) => {
      const v = mem.get(k)
      if (v === undefined) return null
      if (o?.type === 'json') return JSON.parse(v.text ?? v)
      if (o?.type === 'arrayBuffer') return v.buf ?? Buffer.from(v.text ?? '')
      return v.text ?? v
    },
    setJSON: async (k, v) => { mem.set(k, { text: JSON.stringify(v) }) },
    set: async (k, v) => { mem.set(k, typeof v === 'string' ? { text: v } : { text: '', buf: v }) },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (k) => { mem.delete(k) },
  }
}
export default {}`
)
const loaderPath = join(mockDir, 'loader.mjs')
await writeFile(
  loaderPath,
  `const mockUrl = ${JSON.stringify(pathToFileURL(mockPath).href)}
export async function resolve(specifier, context, next) {
  if (specifier === '@netlify/blobs') return { url: mockUrl, shortCircuit: true }
  return next(specifier, context)
}`
)
register(pathToFileURL(loaderPath))

process.env.YOUTUBE_CLIENT_ID = 'test-client-id'
process.env.YOUTUBE_CLIENT_SECRET = 'test-client-secret'
process.env.IG_ACCESS_TOKEN = 'test-ig-token'

const publish = await import('../netlify/functions/_shared/youtube-publish.mjs')
const { store: igStore } = await import('../netlify/functions/_shared/ig-utils.mjs')

const results = []
const check = (name, ok) => {
  results.push([name, Boolean(ok)])
  console.log(ok ? 'PASS' : 'FAIL', '-', name)
}

const originalFetch = globalThis.fetch
let uploads = []
let thumbnails = []
let mediaByUrl = new Map()
let liveVideos = new Set()

function memoryStore() {
  const mem = new Map()
  return {
    mem,
    get: async (k, o) => {
      const v = mem.get(k)
      if (v === undefined) return null
      if (o?.type === 'json') return JSON.parse(v.text ?? v)
      if (o?.type === 'arrayBuffer') return v.buf ?? null
      return v.text ?? v
    },
    setJSON: async (k, v) => { mem.set(k, { text: JSON.stringify(v) }) },
    set: async (k, v) => { mem.set(k, typeof v === 'string' ? { text: v } : { text: '', buf: v }) },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (k) => { mem.delete(k) },
  }
}

globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/videos')) {
    const videoId = `yt-${uploads.length + 1}-${JSON.parse(String(init.body || '{}')).snippet.title.replace(/\W+/g, '').slice(0, 12)}`
    uploads.push({ url, body: JSON.parse(String(init.body || '{}')), videoId })
    return new Response(null, { status: 200, headers: { location: `https://upload.test/${videoId}` } })
  }
  if (url.startsWith('https://upload.test/')) {
    const videoId = url.split('/').pop()
    return new Response(JSON.stringify({ id: videoId, status: { privacyStatus: 'public' } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.startsWith('https://www.googleapis.com/upload/youtube/v3/thumbnails/set')) {
    thumbnails.push({ url, ct: init.headers['content-type'], len: init.body?.byteLength, bytes: init.body })
    return new Response(JSON.stringify({ items: [{ default: { url: 'x' } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.startsWith('https://www.googleapis.com/youtube/v3/videos?')) {
    const ids = decodeURIComponent((url.match(/id=([^&]+)/) || [])[1] || '').split(',').filter(Boolean)
    return new Response(JSON.stringify({ items: ids.filter((id) => liveVideos.has(id)).map((id) => ({ id })) }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  if (url.startsWith('https://graph.instagram.com/')) {
    const id = url.match(/graph\.instagram\.com\/([^?/]+)/)?.[1] || ''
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

publish.youtubePublishTestHooks.getAccessToken = async () => 'test-youtube-access-token'
publish.youtubePublishTestHooks.openYouTubeLocks = true
let now = Date.parse('2026-12-26T00:00:00Z')
publish.youtubePublishTestHooks.now = () => now

try {
  // --- 1. Oldest reel first ordering ---
  let st = memoryStore()
  publish.youtubePublishTestHooks.store = st
  igStore().setJSON('index.json', { carousels: [] })
  const reels = [
    { id: 'r-newest', caption: 'Newest reel sentence. Rest.', media_type: 'VIDEO', media_url: 'https://cdn.test/newest.mp4', thumbnail_url: 'https://cdn.test/newest.jpg', timestamp: '2026-12-20T10:00:00+0000' },
    { id: 'r-oldest', caption: 'Oldest reel sentence. Rest.', media_type: 'VIDEO', media_url: 'https://cdn.test/oldest.mp4', thumbnail_url: 'https://cdn.test/oldest.jpg', timestamp: '2026-12-01T10:00:00+0000' },
    { id: 'r-mid', caption: 'Middle reel sentence. Rest.', media_type: 'VIDEO', media_url: 'https://cdn.test/mid.mp4', thumbnail_url: 'https://cdn.test/mid.jpg', timestamp: '2026-12-10T10:00:00+0000' },
  ]
  for (const r of reels) {
    mediaByUrl.set(r.media_url, { bytes: new Uint8Array([1, 2, 3]) })
    mediaByUrl.set(r.thumbnail_url, { bytes: new Uint8Array([7, 8, 9]), contentType: 'image/jpeg' })
    mediaByUrl.set(`graph:${r.id}`, r)
  }
  // The mirror index: r-oldest has a stored poster (the first frame) — from the
  // media blob store; the other two fall back to Instagram's thumbnail_url.
  await igStore().setJSON('index.json', {
    carousels: [
      { id: 'r-oldest', media_type: 'VIDEO', slides: [{ id: 'title_text', kind: 'video', file: '/media/carousels/article_IG_r-oldest/slide_1.mp4', poster: '/media/carousels/article_IG_r-oldest/slide_1.jpg' }] },
      { id: 'r-mid', media_type: 'VIDEO', slides: [{ id: 'title_text', kind: 'video', file: '/media/carousels/article_IG_r-mid/slide_1.mp4' }] },
      { id: 'r-newest', media_type: 'VIDEO', slides: [{ id: 'title_text', kind: 'video', file: '/media/carousels/article_IG_r-newest/slide_1.mp4' }] },
    ],
  })
  await st.set('carousels/article_IG_r-oldest/slide_1.jpg', new Uint8Array([4, 5, 6, 7]))
  await publish.queueReelsFromItems(reels)
  uploads = []; thumbnails = []
  // Only one per 30-minute window; step time forward to upload all three.
  const order = []
  for (let i = 0; i < 3; i++) {
    now += 31 * 60 * 1000
    const res = await publish.processYouTubeQueue({ force: true, maxMs: 10000 })
    if (res.processed?.[0]) order.push(res.processed[0].media_id)
  }
  check('uploads happen oldest first', JSON.stringify(order) === JSON.stringify(['r-oldest', 'r-mid', 'r-newest']))

  // --- 2. Thumbnail = poster (first frame) ---
  check('thumbnail (first frame) is set for each uploaded reel', thumbnails.length === 3 && thumbnails.every((t) => /image\//.test(t.ct)))
  check('stored poster blob is preferred for the thumbnail', thumbnails.some((t) => t.len === 4) && thumbnails.some((t) => t.len === 3))
  const rec = await st.get('youtube/records/r-oldest', { type: 'json' })
  check('record marks thumbnail_set', rec.thumbnail_set === true)

  // --- 3. targetId (manual post-now) picks that reel and ignores spacing ---
  st = memoryStore(); publish.youtubePublishTestHooks.store = st
  uploads = []; thumbnails = []
  await publish.queueReelsFromItems([reels[0], reels[1], reels[2]])
  // A fresh pass just uploaded the oldest and closed the 30-min window:
  now += 31 * 60 * 1000
  await publish.processYouTubeQueue({ force: true, maxMs: 10000 })
  uploads = []
  // Manual target: the newest reel, right now (no 30 minutes wait)
  const targeted = await publish.processYouTubeQueue({ force: true, maxMs: 10000, targetId: 'r-newest' })
  check('targetId uploads exactly the requested reel despite the spacing window', targeted.processed.length === 1 && targeted.processed[0].media_id === 'r-newest')

  // --- 3b. manual target also works when automatic publishing is OFF ---
  st = memoryStore(); publish.youtubePublishTestHooks.store = st
  uploads = []; thumbnails = []
  await publish.saveYouTubeSettings({ autoPublish: false })
  await publish.queueReelsFromItems([reels[0]])
  const manualOff = await publish.processYouTubeQueue({ maxMs: 10000, targetId: 'r-newest' })
  check('manual post (targetId) runs even with auto publishing off', manualOff.processed.length === 1 && manualOff.processed[0].media_id === 'r-newest')
  // ...while a plain pass (no target) stays skipped while auto publishing is off
  const skippedOff = await publish.processYouTubeQueue({ maxMs: 10000 })
  check('plain pass is skipped when auto publishing is off', skippedOff.skipped === 'automatic-publishing-disabled')

  // --- 4. reconcile removes records whose video was deleted on YouTube ---
  st = memoryStore(); publish.youtubePublishTestHooks.store = st
  await st.setJSON('youtube/records/a', { instagram_media_id: 'a', status: 'uploaded', youtube_video_id: 'live-1' })
  await st.setJSON('youtube/records/b', { instagram_media_id: 'b', status: 'uploaded', youtube_video_id: 'gone-1' })
  liveVideos = new Set(['live-1'])
  const rec1 = await publish.reconcileUploadedYouTubeRecords({ accessToken: 'test' })
  check('reconcile keeps live videos and removes deleted ones', rec1.kept.includes('a') && rec1.removed.some((r) => r.instagram_media_id === 'b') && (await st.get('youtube/records/b', { type: 'json' })) === null && (await st.get('youtube/records/a', { type: 'json' })) !== null)

  // --- 5. autoPublishSince stamped when auto publishing is turned on ---
  st = memoryStore(); publish.youtubePublishTestHooks.store = st
  const before = await publish.readYouTubeSettings()
  check('auto publishing off by default without env', before.autoPublish === false && before.autoPublishSince === null)
  const on = await publish.saveYouTubeSettings({ autoPublish: true })
  check('autoPublishSince is stamped when switching on', Boolean(on.autoPublishSince) && Date.parse(on.autoPublishSince) === now)
  const off = await publish.saveYouTubeSettings({ autoPublish: false })
  check('autoPublishSince is cleared when switching off', off.autoPublishSince === null)
  now += 60000
  const on2 = await publish.saveYouTubeSettings({ autoPublish: true })
  check('autoPublishSince re-stamped on next activation', Date.parse(on2.autoPublishSince) === now)
  // Saving without enabling keeps the stamp
  const kept = await publish.saveYouTubeSettings({ autoPublish: true, last_upload_at: new Date(now).toISOString() })
  check('autoPublishSince is kept while already on', kept.autoPublishSince === on2.autoPublishSince)
} catch (error) {
  console.error('TEST ERROR', error)
  results.push(['no unexpected error', false])
}

const failed = results.filter(([, ok]) => !ok)
console.log(`${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length ? 1 : 0)
