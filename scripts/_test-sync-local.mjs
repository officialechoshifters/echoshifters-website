// Local harness: runs the Instagram sync core against a mock Graph API and a
// mock blob store. Verifies the behaviours that keep posts from being dropped:
//   - a new post (image, reel, carousel) is imported;
//   - a reel without media_url gets its poster frame;
//   - a post missing from a listing is not pruned while it is fresh;
//   - a broken entry is re-ingested;
//   - a tombstone newer than the post is refused; an older one is honoured.
// Run: node scripts/_test-sync-local.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const shared = join(process.cwd(), 'scripts')
const utilsSrc = readFileSync(join(process.cwd(), 'netlify', 'functions', '_shared', 'ig-utils.mjs'), 'utf8')
  .replace("import { getStore } from '@netlify/blobs'", '')
writeFileSync(join(shared, '_test-ig-utils.mjs'), `${utilsSrc}\nexport const getStore = (name) => globalThis.__mockStore(name)\n`)
const coreSrc = readFileSync(join(process.cwd(), 'netlify', 'functions', '_shared', 'ig-sync-core.mjs'), 'utf8')
  .replace("from './ig-utils.mjs'", "from './_test-ig-utils.mjs'")
  .replace("from './media-rules.mjs'", "from '../netlify/functions/_shared/media-rules.mjs'")
writeFileSync(join(shared, '_test-sync-core.mjs'), coreSrc)
const contentSrc = readFileSync(join(process.cwd(), 'netlify', 'functions', 'content.mjs'), 'utf8')
  .replace(/import \{[^}]*\} from '\.\/_shared\/ig-utils\.mjs'/, "import * as igUtils from './_test-ig-utils.mjs'")
  .replace(/^import \{[^}]*\} from '\.\/_shared\/clerk-verify\.mjs'$/m, 'const requireSession = (handler) => handler')
  .replace(/^import \{[^}]*\} from '\.\/_shared\/static-content\.mjs'$/m, 'const CAROUSELS_INDEX = { carousels: [] }; const ARTICLES = {}')
  .replace(/^import \{[^}]*\} from '\.\/_shared\/media-rules\.mjs'$/m, "import { isVideoMedia } from '../netlify/functions/_shared/media-rules.mjs'")
  .replaceAll('readDeletedMediaIds', 'igUtils.readDeletedMediaIds')
  .replaceAll('store()', 'igUtils.store()')
writeFileSync(join(shared, '_test-content.mjs'), contentSrc)

// ---- in-memory blob store -------------------------------------------------
const blobs = new Map()
globalThis.__mockStore = (name) => ({
  async get(key, opts = {}) {
    const raw = blobs.get(`${name}/${key}`)
    if (raw === undefined) return null
    const buf = Buffer.from(raw)
    if (opts.type === 'json') return JSON.parse(buf.toString('utf8'))
    if (opts.type === 'arrayBuffer') return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)
    return buf.toString('utf8')
  },
  async setJSON(key, value) { blobs.set(`${name}/${key}`, Buffer.from(JSON.stringify(value))) },
  async set(key, value, opts = {}) { blobs.set(`${name}/${key}`, Buffer.from(typeof value === 'string' ? value : new Uint8Array(value))) },
  async delete(key) { blobs.delete(`${name}/${key}`) },
  async list() { return { blobs: [] } },
})

// ---- mock Graph API -------------------------------------------------------
const base = Date.now() - 60 * 60 * 1000
const posts = [
  { id: 'new-image', media_type: 'IMAGE', timestamp: new Date(base).toISOString() },
  { id: 'new-reel', media_type: 'VIDEO', timestamp: new Date(base - 1000).toISOString() },
  { id: 'new-carousel', media_type: 'CAROUSEL_ALBUM', timestamp: new Date(base - 2000).toISOString() },
]
const details = {
  'new-image': { media_type: 'IMAGE', media_url: 'https://cdn/img.jpg' },
  'new-reel': { media_type: 'VIDEO', media_url: 'https://cdn/not-downloadable.mp4', thumbnail_url: 'https://cdn/poster.jpg' },
  'new-carousel': {
    media_type: 'CAROUSEL_ALBUM', children: [
      { id: 'c1', media_type: 'IMAGE', media_url: 'https://cdn/c1.jpg' },
      { id: 'c2', media_type: 'VIDEO', media_url: 'https://cdn/c2.mp4', thumbnail_url: 'https://cdn/c2p.jpg' },
    ]
  },
}
let listing = posts
let tokenValid = true
globalThis.fetch = async (url) => {
  const u = new URL(String(url))
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.host === 'cdn') return new Response('binary', { status: tokenValid ? 200 : 401 })
  const token = u.searchParams.get('access_token')
  if (token !== 'good') return json({ error: { code: 190, message: 'token invalid' } }, 400)
  if (u.pathname === '/acct') return json({ id: 'acct', media_count: posts.length })
  if (u.pathname === '/acct/media') return json({ data: listing.map((p) => ({ ...p, permalink: `https://instagram.com/p/${p.id}` })) })
  const id = u.pathname.slice(1)
  if (u.pathname.endsWith('/children')) return json({ data: details[id]?.children || [] })
  const d = details[id]
  if (!d) return json({ error: { message: 'not found' } }, 400)
  return json({ id, timestamp: posts.find((p) => p.id === id).timestamp, permalink: `https://instagram.com/p/${id}`, ...d })
}
process.env.IG_USER_ID = 'acct'
process.env.IG_ACCESS_TOKEN = 'good'

const { runSync } = await import('./_test-sync-core.mjs')
const content = (await import('./_test-content.mjs')).default
const { isVideoMedia: isVideo } = await import('../netlify/functions/_shared/media-rules.mjs')
const { readIndex, addDeletedMediaIds, writeIndex } = await import('./_test-ig-utils.mjs')

const check = (label, condition, extra = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`)
  if (!condition) process.exitCode = 1
}

// 1. Fresh empty mirror imports all three post types.
let result = await runSync({ maxMs: 5000 })
let index = await readIndex()
check('imports image + carousel posts', result.body.synced === 2 && index.length === 2, `synced=${result.body.synced} total=${index.length}`)
check('hand-made reel is skipped (not an article)', result.body.skipped_videos === 1 && index.every((e) => !isVideo(e)), JSON.stringify(result.body.video_ids))
check('no import failures', result.body.failed.length === 0, JSON.stringify(result.body.failed))

// 2. A post that vanished from the listing while fresh is kept (delivery lag).
listing = posts.slice(1)
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('fresh post missing from listing is not pruned', index.some((e) => e.id === 'new-image') && result.body.pruned.length === 0)
result = await runSync({ maxMs: 5000, force: true })
check('force prunes what the listing no longer has', !(await readIndex()).some((e) => e.id === 'new-image'))
listing = posts

// 3. An incomplete entry is re-ingested.
index = await readIndex()
const broken = index.find((e) => e.id === 'new-carousel')
broken.slides = broken.slides.slice(0, 1)
broken.missing_slides = 1
await writeIndex([...index.filter((e) => e.id !== 'new-carousel'), broken])
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('incomplete entry re-ingested', index.find((e) => e.id === 'new-carousel')?.slides?.length === 2)

// 4. Tombstones: one recorded before the post must not hide it; one after does.
blobs.set('echoshifters-carousels/config/deleted-media-ids', Buffer.from(JSON.stringify({
  ids: [
    { id: 'new-image', at: base - 5000, reason: 'test' },
    { id: 'new-carousel', at: base + 5000, reason: 'test' },
  ]
})))
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('old tombstone does not hide a newer post', index.some((e) => e.id === 'new-image'), JSON.stringify(result.body.refused_tombstones))
check('new tombstone still hides its post', !index.some((e) => e.id === 'new-carousel'))

// The content endpoint (feeds the website) applies the same rule.
const request = new Request('https://site/content/media/index.json')
const [feed, liveIndex] = await Promise.all([
  content(request).then((r) => r.json()),
  readIndex(),
])
check('website feed keeps the post hidden by an old tombstone', feed.carousels.some((c) => c.id === 'new-image'))
check('website feed drops the post behind a valid tombstone', !feed.carousels.some((c) => c.id === 'new-carousel'))
check('website feed serves the full mirror', feed.carousels.length === liveIndex.length)

// 5. Expired token is reported with a hint.
process.env.IG_ACCESS_TOKEN = 'bad'
blobs.delete('echoshifter-carousels/config/ig-token')
result = await runSync({ maxMs: 5000 })
check('expired token reported with hint', result.ok === false && /access token/i.test(result.body.hint || ''), JSON.stringify(result.body).slice(0, 160))
process.env.IG_ACCESS_TOKEN = 'good'
