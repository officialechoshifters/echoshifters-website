// Tests for the sync-side YouTube queue filter: only reels that are ON THE
// WEBSITE, and only reels newer than when automatic publishing was switched on.
import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockDir = await mkdtemp(join(tmpdir(), 'yt-filter-test-'))
const mockPath = join(mockDir, 'blobs.mjs')
await writeFile(mockPath, `const mem = new Map()
export function getStore() {
  return {
    get: async (k, o) => { const v = mem.get(k); if (v === undefined) return null; return o?.type === 'json' ? JSON.parse(v.text ?? v) : (o?.type === 'arrayBuffer' ? (v.buf ?? null) : (v.text ?? v)) },
    setJSON: async (k, v) => { mem.set(k, { text: JSON.stringify(v) }) },
    set: async (k, v) => { mem.set(k, typeof v === 'string' ? { text: v } : { text: '', buf: v }) },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (k) => { mem.delete(k) },
  }
}
export default {}`)
const loaderPath = join(mockDir, 'loader.mjs')
await writeFile(loaderPath, `const mockUrl = ${JSON.stringify(pathToFileURL(mockPath).href)}
export async function resolve(specifier, context, next) {
  if (specifier === '@netlify/blobs') return { url: mockUrl, shortCircuit: true }
  return next(specifier, context)
}`)
register(pathToFileURL(loaderPath))

// Fake Graph API: a media list with 3 reels (2 on the website, 1 not).
const IG = 'https://graph.instagram.com/'
const mediaList = [
  { id: 'ig-on-site-old', caption: 'Old site reel. More.', media_type: 'VIDEO', media_product_type: 'REELS', media_url: 'https://cdn.test/a.mp4', timestamp: '2026-11-01T10:00:00+0000', permalink: 'https://instagram.com/reel/a' },
  { id: 'ig-on-site-new', caption: 'New site reel. More.', media_type: 'VIDEO', media_product_type: 'REELS', media_url: 'https://cdn.test/b.mp4', timestamp: '2026-12-26T10:00:00+0000', permalink: 'https://instagram.com/reel/b' },
  { id: 'ig-not-on-site', caption: 'Not on site reel. More.', media_type: 'VIDEO', media_product_type: 'REELS', media_url: 'https://cdn.test/c.mp4', timestamp: '2026-12-27T10:00:00+0000', permalink: 'https://instagram.com/reel/c' },
]
globalThis.fetch = async (input, init = {}) => {
  const url = String(input)
  if (url.startsWith(IG + 'me')) return new Response(JSON.stringify({ id: 'ig-acct', media_count: 3 }), { status: 200 })
  if (url.includes('/media?')) return new Response(JSON.stringify({ data: mediaList, paging: {} }), { status: 200 })
  if (url.startsWith(IG) && url.includes('/children')) return new Response(JSON.stringify({ data: [] }), { status: 200 })
  if (url.startsWith(IG)) {
    const id = url.slice(IG.length).split('?')[0]
    // The off-site reel cannot be fetched (e.g. hidden from social), so it
    // never lands in the website mirror.
    if (id === 'ig-not-on-site') return new Response(JSON.stringify({ error: { message: 'not available' } }), { status: 404 })
    const it = mediaList.find((m) => m.id === id)
    const detail = it ? { ...it, thumbnail_url: 'https://cdn.test/t.jpg' } : { error: { message: 'not found' } }
    return new Response(JSON.stringify(detail), { status: 200 })
  }
  if (url.startsWith('https://cdn.test/')) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { 'content-type': 'video/mp4' } })
  return new Response('nope', { status: 404 })
}
process.env.IG_ACCESS_TOKEN = 'ig-tok'
process.env.IG_USER_ID = 'ig-acct'

const utils = await import('../netlify/functions/_shared/ig-utils.mjs')
const publish = await import('../netlify/functions/_shared/youtube-publish.mjs')
const { runSync } = await import('../netlify/functions/_shared/ig-sync-core.mjs')

let ok = 0, fail = 0
const check = (name, cond) => { if (cond) { ok++; console.log('PASS', name) } else { fail++; console.log('FAIL', name) } }

// The mirror (website) index: only the two "on-site" reels (already ingested).
await utils.store().setJSON('index.json', {
  carousels: mediaList.filter((m) => m.id !== 'ig-not-on-site').map((m) => ({
    id: m.id, media_type: 'VIDEO', caption_text: m.caption, timestamp: m.timestamp,
    directory: `/media/carousels/article_IG_${m.id}`,
    slides: [{ id: 'title_text', kind: 'video', file: `/media/carousels/article_IG_${m.id}/slide_1.jpg`, source: 'instagram' }],
    video_sources: [{ slide: 'title_text', url: m.media_url }],
  })),
})
// Auto publishing ON since 2026-12-20 → only reels newer than that AND on the site.
const now = Date.now()
await publish.saveYouTubeSettings({ autoPublish: true, autoPublishSince: '2026-12-20T00:00:00Z' })
// (saveYouTubeSettings stamps on transition; force the value we want)
const st = await utils.store().get('youtube/settings', { type: 'json' })
st.autoPublishSince = '2026-12-20T00:00:00Z'
await utils.store().setJSON('youtube/settings', st)

const result = await runSync({ maxMs: 20000, youtubePublish: true })
const yt = result.body.youtube
check('sync ok', result.ok === true)
check('only the newer on-site reel was queued (not the old one, not the off-site one)', JSON.stringify(yt.queued) === JSON.stringify(['ig-on-site-new']))
console.log('queued:', JSON.stringify(yt.queued), 'skipped:', JSON.stringify((yt.skipped || []).map((s) => s.id + ':' + s.reason)))
console.log(`${ok}/${ok + fail} checks passed`)
process.exit(fail ? 1 : 0)
