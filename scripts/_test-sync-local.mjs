// Local harness: runs the Instagram sync core against a mock Graph API and a
// mock blob store. Verifies the behaviours that keep posts from being dropped:
//   - a new post (image, reel, carousel) is imported, in the same format;
//   - a reel whose video is too large keeps its poster + Instagram's URL;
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
  .replaceAll(' na,', ' na,')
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
  { id: 'new-big-reel', media_type: 'VIDEO', timestamp: new Date(base - 1500).toISOString() },
  { id: 'new-carousel', media_type: 'CAROUSEL_ALBUM', timestamp: new Date(base - 2000).toISOString() },
]
const details = {
  'new-image': { media_type: 'IMAGE', media_url: 'https://cdn/img.jpg' },
  'new-reel': { media_type: 'VIDEO', media_url: 'https://cdn/not-downloadable.mp4', thumbnail_url: 'https://cdn/poster.jpg' },
  'new-big-reel': { media_type: 'VIDEO', media_url: 'https://cdn/huge.mp4', thumbnail_url: 'https://cdn/big-poster.jpg' },
  'new-carousel': {
    media_type: 'CAROUSEL_ALBUM', children: [
      { id: 'c1', media_type: 'IMAGE', media_url: 'https://cdn/c1.jpg' },
      { id: 'c2', media_type: 'VIDEO', media_url: 'https://cdn/c2.mp4', thumbnail_url: 'https://cdn/c2p.jpg' },
    ]
  },
}
let listing = posts
let tokenValid = true
let hiddenFromApi = new Set()
const BINARY = new Uint8Array(1024)
globalThis.fetch = async (url) => {
  const u = new URL(String(url))
  const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } })
  if (u.host === 'cdn') {
    if (!tokenValid) return new Response('binary', { status: 401 })
    // A reel bigger than the per-file cap: it must not be copied, only used as
    // a player source.
    return new Response(u.pathname === '/huge.mp4' ? new Uint8Array(5_000_000) : BINARY, { status: 200 })
  }
  const token = u.searchParams.get('access_token')
  if (token !== 'good') return json({ error: { code: 190, message: 'token invalid' } }, 400)
  if (u.pathname === '/acct') return json({ id: 'acct', media_count: posts.length })
  if (u.pathname === '/acct/media') return json({ data: listing.map((p) => ({ ...p, media_url: details[p.id]?.media_url, permalink: `https://instagram.com/p/${p.id}` })) })
  const id = u.pathname.slice(1)
  if (u.pathname.endsWith('/children')) return json({ data: details[id]?.children || [] })
  // Simulated rate limit: a non-deletion error for the per-post check.
  if (globalThis.__rateLimit?.() && u.pathname === '/rl-post') return json({ error: { code: 17, message: 'User request limit reached' } }, 400)
  const d = details[id]
  // A post removed on Instagram answers "does not exist" (code 100) even when
  // it is still in the listing (list lag). Tests can also hide a media item
  // from the listing to ensure that absence is not treated as deletion.
  if (hiddenFromApi.has(id)) return json({ error: { code: 100, message: 'Unsupported get request. Object does not exist' } }, 400)
  if (!d) return json({ error: { code: 100, message: `Unsupported get request. Object with ID '${id}' does not exist` } }, 400)
  return json({ id, timestamp: posts.find((p) => p.id === id).timestamp, permalink: `https://instagram.com/p/${id}`, ...d })
}
process.env.IG_USER_ID = 'acct'
process.env.IG_ACCESS_TOKEN = 'good'

const { runSync } = await import('./_test-sync-core.mjs')
const content = (await import('./_test-content.mjs')).default
const { readIndex, writeIndex } = await import('./_test-ig-utils.mjs')

const check = (label, condition, extra = '') => {
  console.log(`${condition ? 'PASS' : 'FAIL'}  ${label}${extra ? ` — ${extra}` : ''}`)
  if (!condition) process.exitCode = 1
}

// 1. Fresh empty mirror imports every post type, reels included.
let result = await runSync({ maxMs: 5000 })
let index = await readIndex()
check('imports image + reel + carousel posts', result.body.synced === 4 && index.length === 4, `synced=${result.body.synced} total=${index.length}`)
const reel = index.find((e) => e.id === 'new-reel')
check('reel imported with a playable slide', reel?.slides?.length === 1 && reel.slides[0].kind === 'video')
check('reel video link kept when the copy is unplayable', reel?.video_sources?.[0]?.url === 'https://cdn/not-downloadable.mp4', JSON.stringify(reel?.slides))
const bigReel = index.find((e) => e.id === 'new-big-reel')
check('video too large is not copied (poster + IG link instead)', bigReel?.slides?.[0]?.too_large === true && /\.jpe?g$/.test(bigReel?.slides?.[0]?.file || '') && bigReel?.video_sources?.length === 1, JSON.stringify(bigReel?.slides))
check('no import failures', result.body.failed.length === 0, JSON.stringify(result.body.failed))

// 2. A post missing from the recent-media listing is not automatically deleted.
// Even `force` must respect the per-media lookup: the post still exists.
listing = posts.slice(1)
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('fresh post missing from listing is not pruned', index.some((e) => e.id === 'new-image') && result.body.pruned.length === 0)
result = await runSync({ maxMs: 5000, force: true })
check('force preserves a post that still exists on Instagram', (await readIndex()).some((e) => e.id === 'new-image'))
listing = posts
// Only an authoritative object lookup confirming deletion may remove a post
// missing from the list.
hiddenFromApi = new Set(['new-image'])
result = await runSync({ maxMs: 5000, force: true })
check('deleted post missing from the list is pruned after direct lookup', !(await readIndex()).some((e) => e.id === 'new-image') && result.body.pruned.includes('new-image'))
hiddenFromApi = new Set()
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
// A poster-only reel is complete: it must not be re-downloaded every run.
const rerun = await runSync({ maxMs: 5000 })
check('poster-only reel is not re-ingested', !rerun.body.added.includes('new-big-reel'))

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
check('website feed includes the reel', feed.carousels.some((c) => c.id === 'new-reel'))

// 10. An expiring Instagram video link is refreshed on every sync from the
// listing's media_url (the stored one is replaced; requires no re-ingest).
{
  const now = await readIndex()
  const reelEntry = now.find((e) => e.id === 'new-reel')
  if (reelEntry) {
    reelEntry.video_sources = [{ slide: reelEntry.slides[0].id, url: 'https://cdn/expired-old-link.mp4' }]
    await writeIndex(now)
    details['new-reel'].media_url = 'https://cdn/fresh-link.mp4'
    listing = posts.map((p) => ({ ...p }))
    const before = (await readIndex()).find((e) => e.id === 'new-reel')
    const beforeSources = JSON.stringify(before?.video_sources)
    result = await runSync({ maxMs: 5000 })
    const after = (await readIndex()).find((e) => e.id === 'new-reel')
    check('expired Instagram link refreshed from the listing', after?.video_sources?.[0]?.url === 'https://cdn/fresh-link.mp4' && result.body.relinked.includes('new-reel'), `before=${beforeSources} after=${JSON.stringify(after?.video_sources)}`)
  } else {
    check('reel entry available for relink test', false)
  }
}

// 5. Expired token is reported with a hint.
process.env.IG_ACCESS_TOKEN = 'bad'
blobs.delete('echoshifter-carousels/config/ig-token')
result = await runSync({ maxMs: 5000 })
check('expired token reported with hint', result.ok === false && /access token/i.test(result.body.hint || ''), JSON.stringify(result.body).slice(0, 160))
process.env.IG_ACCESS_TOKEN = 'good'

// 6. A post deleted on Instagram is removed from the mirror (and tombstoned).
// It is still in the listing here (list lag) — the per-post check catches it.
// The post must be older than the freshness window (6 h), because a brand-new
// post missing from IG is treated as delivery lag, not a deletion. Stamps are
// cleared to simulate ten minutes passing between syncs.
blobs.delete('echoshifters-carousels/config/deleted-media-ids')
const oldTimestamp = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
{ const current = await readIndex(); const idx2 = current.findIndex((e) => e.id === 'new-reel'); current[idx2] = { ...current[idx2], timestamp: oldTimestamp, verified_at: undefined }; await writeIndex(current) }
posts.find((p) => p.id === 'new-reel').timestamp = oldTimestamp
hiddenFromApi = new Set(['new-reel'])
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('deleted post removed from the mirror', !index.some((e) => e.id === 'new-reel'), `pruned=${JSON.stringify(result.body.pruned)}`)
check('deleted post tombstoned', (await (await import('./_test-ig-utils.mjs')).readDeletedMediaIds()).some((t) => t.id === 'new-reel'))
check('deleted post counted in pruned', result.body.pruned.includes('new-reel'))
check('deleted post not re-imported from the listing', !(await readIndex()).some((e) => e.id === 'new-reel'))
const remaining = await readIndex()
check('other posts untouched', remaining.length === 3, `remaining=${remaining.length}`)

// 7. Per-post verification only re-checks entries whose stamp is old.
result = await runSync({ maxMs: 5000 })
check('freshly verified entries are not re-checked', result.body.verified === 0, `verified=${result.body.verified}`)

// 8. A brand-new post (inside the freshness window) that IG's per-post check
// already says is gone is kept unless the operator explicitly forces removal.
for (const e of await readIndex()) delete e.verified_at
await writeIndex(await readIndex())
hiddenFromApi = new Set(['new-image'])
result = await runSync({ maxMs: 5000 })
index = await readIndex()
check('fresh post is not removed on a per-post miss', index.some((e) => e.id === 'new-image') && !result.body.pruned.includes('new-image'), `pruned=${JSON.stringify(result.body.pruned)}`)
// `force` allows deletion only when that lookup says it is gone.
for (const e of await readIndex()) delete e.verified_at
await writeIndex(await readIndex())
result = await runSync({ maxMs: 5000, force: true })
check('forced sync removes a post confirmed gone', !(await readIndex()).some((e) => e.id === 'new-image'), `pruned=${JSON.stringify(result.body.pruned)}`)

// 9. A non-deletion error (rate limit) never removes a post.
hiddenFromApi = new Set()
blobs.delete('echoshifters-carousels/config/deleted-media-ids')
{ const current = await readIndex(); const idx3 = current.findIndex((e) => e.id === 'new-carousel'); current[idx3] = { ...current[idx3], verified_at: undefined, timestamp: oldTimestamp }; await writeIndex(current) }
posts.find((p) => p.id === 'new-carousel').timestamp = oldTimestamp
// 9a. Rate-limit (code 17) on the per-post check keeps the post.
globalThis.__rateLimit = () => true
result = await runSync({ maxMs: 5000 })
check('post kept when the check was rate-limited', (await readIndex()).some((e) => e.id === 'new-carousel'), JSON.stringify(result.body.pruned))
globalThis.__rateLimit = null
