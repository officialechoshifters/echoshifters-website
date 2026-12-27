// Shared helpers for the Instagram -> Netlify Blobs pipeline.
// netlify/functions/_shared/ files are bundled into the functions that import them.

import { getStore } from '@netlify/blobs'

export const CAROUSEL_STORE = 'echoshifters-carousels'
export const BLOB_PREFIX = '/media/'

// Largest file /media/ can reliably return through a Netlify Function.
export const MAX_MEDIA_BYTES = 4_500_000

export function store() {
  return getStore(CAROUSEL_STORE)
}

// The access token lives in a blob so the scheduled refresh function can renew
// it. Falls back to the IG_ACCESS_TOKEN environment variable on first run.
//
// A token is only valid for the account that issued it. To survive an account
// switch, the blob entry records which account it belongs to and is only used
// for that account — otherwise the sync would keep failing with "missing
// permissions" on every post. Entries with no account (written before tagging
// existed) are trusted only when no env token is configured, since the env var
// is then the deliberate source of truth.
//
// An operator who sets IG_ACCESS_TOKEN in Netlify expects the site to use it.
// So when both exist, the stored token is only preferred while it is newer than
// the env var — i.e. it came from a successful daily refresh after the env var
// was set. Anything else is a leftover from an older token.
const ENV_SET_EPOCH_MS = Date.parse(process.env.IG_ACCESS_TOKEN_SET_AT || '')

export async function getIgToken() {
  const s = store()
  const entry = await s.get('config/ig-token', { type: 'json' }).catch(() => null)
  if (entry && entry.token) {
    const currentAccount = env('IG_USER_ID')
    const envToken = process.env.IG_ACCESS_TOKEN || ''
    const storedAt = Date.parse(entry.refreshedAt || '') || 0
    // A stored token that predates the env token (IG_ACCESS_TOKEN_SET_AT is the
    // timestamp written by the renewal script) is stale: use the env token.
    if (envToken && storedAt && Number.isFinite(ENV_SET_EPOCH_MS) && storedAt < ENV_SET_EPOCH_MS) return envToken
    if (!currentAccount) return entry.token
    if (!entry.account) return envToken || entry.token
    if (String(entry.account) === String(currentAccount)) return entry.token
  }
  return process.env.IG_ACCESS_TOKEN || ''
}

export async function setIgToken(token) {
  await store().setJSON('config/ig-token', { token, account: env('IG_USER_ID'), refreshedAt: new Date().toISOString() })
}

export function env(key) {
  return process.env[key] || ''
}

// The index blob lists every carousel pulled from Instagram, newest first.
export async function readIndex() {
  const raw = await store().get('index.json', { type: 'json' }).catch(() => null)
  return raw && Array.isArray(raw.carousels) ? raw.carousels : []
}

export async function writeIndex(carousels) {
  await store().setJSON('index.json', { generated_from: 'instagram-graph-api', carousels })
}

// Tombstones: media ids that were once synced and later deleted on Instagram.
// The /content/* function uses them to hide static copies of deleted posts
// (static entries carry `post.media_id` but cannot be edited by the sync).
// Each record keeps a short id, the time it was recorded, and why — the sync
// uses `at` to spot tombstones recorded off a faulty media listing.
const TOMBSTONES_KEY = 'config/deleted-media-ids'
const TOMBSTONES_CAP = 1000

// Instagram has used two timestamp shapes over time; both parse to ms.
export function asTimestamp(value) {
  const t = Date.parse(String(value || ''))
  return Number.isFinite(t) ? t : 0
}

export async function readDeletedMediaIds() {
  const raw = await store().get(TOMBSTONES_KEY, { type: 'json' }).catch(() => null)
  if (!raw || !Array.isArray(raw.ids)) return []
  // Records are { id, at, reason }; ids written before that shape are strings.
  return raw.ids
    .map((entry) => (typeof entry === 'object' && entry !== null ? { id: String(entry.id), at: Number(entry.at) || 0, reason: entry.reason || '' } : { id: String(entry), at: 0, reason: '' }))
    .filter((entry) => entry.id && entry.id !== 'undefined' && entry.id !== 'null')
}

export async function addDeletedMediaIds(ids, reason = 'deleted') {
  if (!ids.length) return
  const s = store()
  const existing = await readDeletedMediaIds()
  const byId = new Map(existing.map((entry) => [entry.id, entry]))
  const now = Date.now()
  for (const id of ids.map(String)) {
    if (!id || id === 'undefined' || id === 'null') continue
    if (!byId.has(id)) byId.set(id, { id, at: now, reason })
  }
  // Newest deletions matter most; cap the list so it cannot grow forever.
  await s.setJSON(TOMBSTONES_KEY, { ids: [...byId.values()].slice(-TOMBSTONES_CAP) })
}

// Replaces the tombstone list wholesale (used by the mirror reset).
export async function writeDeletedMediaIds(records) {
  const byId = new Map()
  for (const record of records) {
    const id = String(record.id)
    if (!id || id === 'undefined' || id === 'null') continue
    byId.set(id, { id, at: Number(record.at) || Date.now(), reason: record.reason || 'removed' })
  }
  await store().setJSON(TOMBSTONES_KEY, { ids: [...byId.values()].slice(-TOMBSTONES_CAP) })
}

// Topics a reel can carry. Reels are hand-made and filed by hand: the topics
// below are the only ones allowed, and a caption that matches none gets the
// default. (Mirrors REEL_TOPICS in the site.)
export const REEL_TOPICS = ['AI', 'Politics', 'Business', 'Finance', 'Technology', 'Science', 'Wellness', 'Lifestyle']
export const REEL_DEFAULT_TOPIC = 'Technology'

// Keyword hints used when a caption does not name one of the topics directly.
// Ordered: the first topic with a matching keyword wins.
const REEL_TOPIC_HINTS = [
  ['AI', ['artificial intelligence', 'chatbot', 'machine learning', 'neural', 'robot', 'algorithm', 'software sent']],
  ['Politics', ['election', 'vote', 'voters', 'government', 'policy', 'president', 'parliament', 'senate', 'political', 'minister', 'lawmakers']],
  ['Finance', ['stock', 'stocks', 'markets', 'market', 'inflation', 'interest rate', 'bond', 'invest', 'investor', 'price', 'prices', 'bank', 'economy', 'gdp', 'dollar', 'euro', 'tariff', 'trade']],
  ['Business', ['company', 'companies', 'ceo', 'startup', 'corporate', 'earnings', 'retail', 'brand', 'factory', 'business', 'firm', 'merger', 'acquisition']],
  ['Wellness', ['wellness', 'wellbeing', 'well-being', 'mental health', 'meditation', 'mindfulness', 'workout', 'exercise', 'fitness', 'nutrition', 'diet', 'yoga', 'therapy', 'stress', 'burnout', 'hydration', 'supplement', 'longevity', 'immunity']],
  ['Lifestyle', ['lifestyle', 'travel', 'fashion', 'interior', 'home decor', 'cooking', 'recipe', 'fashion trend', 'minimalism', 'slow living', 'work-life', 'workation', 'digital nomad', 'hobby', 'vacation', 'holiday', 'weekend']],
  ['Science', ['study', 'studies', 'research', 'researcher', 'researchers', 'scientist', 'scientists', 'experiment', 'brain', 'sleep', 'memory', 'tree', 'trees', 'species', 'dna', 'gene', 'genes', 'climate', 'lake', 'lakes', 'cell', 'cells', 'university', 'laboratory', 'lab', 'physics', 'biology', 'chemistry', 'space', 'planet', 'methane', 'ecosystem', 'protein', 'virus', 'vaccine', 'disease', 'health']],
  ['Technology', ['chip', 'chips', 'phone', 'software', 'internet', 'computer', 'app', 'digital', 'cyber', 'data center', 'device', 'gadget', 'tech']],
]

function captionHasWord(text, word) {
  const escaped = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i').test(text)
}

// Picks the reel topic from the caption: a topic named directly in the caption
// wins, then a keyword hint, then the default. Never returns a topic outside
// REEL_TOPICS.
//
// The caption is cleaned first. Every reel ends with a boilerplate footer
// ("Follow @echoshifters for politics, tech & business, explained…") and may
// carry a line like "Visuals are AI-generated illustrations" or a link such as
// "sunday.ai/blog". None of those name the reel's topic — strip them.
export function reelTopicFromCaption(caption) {
  const text = String(caption || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/\b[\w-]+\.ai\b/gi, ' ')
    .replace(/\bai[\s-]*generated\b/gi, ' ')
    .replace(/^\s*follow\s+@[\w.]+.*$/gim, ' ')
    .replace(/^\s*(visuals|images?|illustrations?|graphics?)\s+(are|is)\s+ai[^\n]*$/gim, ' ')
    .replace(/^\s*sources?:.*$/gim, ' ')
  for (const topic of REEL_TOPICS) {
    if (topic === 'AI' ? /(^|[^a-z0-9])ai([^a-z0-9]|$)/i.test(text) : captionHasWord(text, topic)) return topic
  }
  for (const [topic, words] of REEL_TOPIC_HINTS) {
    if (words.some((word) => captionHasWord(text, word))) return topic
  }
  return REEL_DEFAULT_TOPIC
}

export function isReelTopicAllowed(topic) {
  return REEL_TOPICS.includes(String(topic || '').trim())
}

const TOPIC_CATALOG = ['AI', 'Business', 'Culture', 'Finance', 'Health', 'Lifestyle', 'Politics', 'Science', 'Sports', 'Technology', 'Wellness', 'Environment']

// Pre-merge labels still seen on older captions resolve to the topic that
// absorbed them (ARTS -> CULTURE, ECONOMY -> BUSINESS, MARKETS -> FINANCE).
const TOPIC_ALIASES = { arts: 'Culture', economy: 'Business', markets: 'Finance', wellbeing: 'Wellness', 'well-being': 'Wellness' }

// Pulls topics from Instagram hashtags (e.g. "#AI #Markets") and the
// category heading used by our posts (e.g. "AI & BUSINESS:").
export function topicsFromCaption(caption) {
  const text = String(caption || '')
  const hashtags = text.match(/#[\w-]+/g) || []
  const tags = hashtags.map((t) => t.slice(1).toLowerCase())
  const heading = text.split(/\r?\n/, 1)[0].match(/^\s*([^:]+):\s*$/)?.[1] || ''
  const headingTopics = heading.split(/[&,/]+/).map((name) => name.trim().toLowerCase()).filter(Boolean)
  const topics = []
  for (const candidate of [...headingTopics, ...tags]) {
    const match = TOPIC_CATALOG.find((name) => name.toLowerCase() === candidate)
    const merged = match || TOPIC_ALIASES[candidate]
    if (merged && !topics.includes(merged)) topics.push(merged)
  }
  return { topics, tags }
}

const EXT_BY_MEDIA_TYPE = { IMAGE: 'jpg', VIDEO: 'mp4' }

// `kind` overrides the media type so a reel's poster (an image) never lands on
// the same key as the video it represents.
export function mediaKey(mediaId, slideIndex, mediaType, kind) {
  const type = kind || mediaType
  return `carousels/article_IG_${mediaId}/slide_${slideIndex}.${EXT_BY_MEDIA_TYPE[type] || 'bin'}`
}

export function mediaUrlFor(key) {
  return `${BLOB_PREFIX}${key}`
}

// An index entry is only usable when every slide of the post was copied and
// has a file. Entries that failed halfway (a video with no cover, a carousel
// missing frames) are re-ingested by the next sync instead of sitting broken
// on the site forever.
//
// Video slides are the exception: when the file is the Instagram poster rather
// than a copied video (`source: 'instagram'`), the entry is complete as long as
// the poster landed — re-downloading the video on every run would never succeed.
//
// `expectedSlides` (optional) is the number of media items Instagram currently
// reports for the post. A carousel that was imported before its full album was
// read (or whose album grew) then reads as incomplete and is re-ingested, so
// the number of slides on the site always matches Instagram.
export function mediaEntryIsComplete(entry, expectedSlides) {
  const slides = Array.isArray(entry?.slides) ? entry.slides : []
  if (!slides.length) return false
  if (Number(entry?.missing_slides) > 0) return false
  if (Number(expectedSlides) > 0 && slides.length !== Number(expectedSlides)) return false
  if (!slides.every((slide) => slide && slide.file)) return false
  return true
}

// Deletes every blob belonging to one synced carousel (slides + caption).
// Keys are derived from the index entry itself; the entry's directory prefix
// is also swept so no stray file can keep the post half-alive. Individual
// delete failures are swallowed — a leftover orphan is harmless (nothing in
// the index references it), while a thrown error would abort a whole sync.
export async function deleteCarouselBlobs(entry) {
  const s = store()
  const keys = new Set()
  for (const slide of entry.slides || []) {
    if (slide.file && slide.file.startsWith(BLOB_PREFIX)) keys.add(slide.file.slice(BLOB_PREFIX.length))
  }
  if (entry.caption && entry.caption.startsWith(BLOB_PREFIX)) keys.add(entry.caption.slice(BLOB_PREFIX.length))
  if (entry.directory && entry.directory.startsWith(BLOB_PREFIX)) {
    const prefix = entry.directory.slice(BLOB_PREFIX.length) + '/'
    try {
      let cursor
      do {
        const page = await s.list({ prefix, cursor })
        for (const blob of page.blobs || []) keys.add(blob.key)
        cursor = page.cursor
      } while (cursor)
    } catch {
      /* listing is best-effort cleanup; explicit keys above already cover the entry */
    }
  }
  for (const key of keys) {
    await s.delete(key).catch(() => {})
  }
  return keys.size
}

// One download attempt. The timeout covers the whole transfer, including
// reading the body — the old code only timed out the response headers, so a
// CDN that sent headers then stalled mid-body hung instead of failing.
async function downloadOnce(url, timeoutMs) {
  const controller = new AbortController()
  const timer = timeoutMs ? setTimeout(() => controller.abort(), timeoutMs) : null
  try {
    const response = await fetch(url, { signal: controller.signal })
    if (!response.ok) throw new Error(`Download failed (${response.status})`)
    return await response.arrayBuffer()
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function ingestFile(url, key, contentType, options = {}) {
  let buffer
  try {
    buffer = await downloadOnce(url, 8000)
  } catch (firstError) {
    try {
      buffer = await downloadOnce(url, 0)
    } catch (secondError) {
      throw new Error(`Download failed for ${url}: ${(secondError && secondError.message) || secondError}`)
    }
  }
  // Netlify Functions cap a response at ~6 MB, and /media/ streams blobs
  // through a function, so a file larger than this could never be served
  // reliably. Refusing it here lets the caller fall back to Instagram's own URL
  // instead of publishing an unplayable video.
  if (options.maxBytes && buffer.byteLength > options.maxBytes) {
    const error = new Error(`File too large (${buffer.byteLength} bytes > ${options.maxBytes}) for ${url}`)
    error.code = 'TOO_LARGE'
    error.size = buffer.byteLength
    throw error
  }
  await store().set(key, buffer, { contentType })
  return mediaUrlFor(key)
}

// Reads every page of an Instagram edge (`{data, paging}`). The media list and
// the children edge are cursor-paginated: a single request returns at most
// `limit` items and silently drops the rest, so a carousel album with more
// children than one page holds (or an account with more posts than one media
// page) would otherwise be imported partially. Stops on a missing/unchanged
// cursor so a looping API can never hang the sync.
//
// Returns `{ data, complete }` — `complete` is false when the loop hit `maxItems`
// (the list is then known to be truncated and must not be used for deletions).
export async function fetchAllPages(firstUrl, maxItems = 2000) {
  const all = []
  let url = firstUrl
  let complete = true
  const seenCursors = new Set()
  for (;;) {
    const response = await fetch(url)
    const data = await response.json()
    if (!response.ok || data.error) {
      throw new Error(`Graph API error: ${JSON.stringify(data.error || data)}`)
    }
    if (Array.isArray(data.data)) all.push(...data.data)
    if (all.length >= maxItems) { complete = false; break }
    const next = data.paging?.next
    const cursor = data.paging?.cursors?.after || ''
    // A page without a next URL, without a cursor, or repeating a cursor we
    // already followed is the last page (or a broken loop — stop either way).
    if (!next || !cursor || seenCursors.has(cursor)) break
    seenCursors.add(cursor)
    url = next
  }
  return { data: all, complete }
}

// Fetches one media object (with children for carousel albums) from the
// Instagram Graph API.
//
// `children` is requested as a nested field: a CAROUSEL_ALBUM has no media_url
// of its own, so the album's slides only come back through this expansion. The
// separate /children edge is still called as a fallback, but it IS paginated
// on the Graph API (default page size ~25), so every page is read here — a
// single call would silently truncate a long album.
export async function fetchIgMedia(mediaId, token) {
  const fields = ['id', 'caption', 'media_type', 'media_url', 'timestamp', 'permalink', 'thumbnail_url']
  const params = new URLSearchParams({ fields: fields.join(','), access_token: token })
  const response = await fetch(`https://graph.instagram.com/${mediaId}?${params}`)
  const data = await response.json()
  if (!response.ok || data.error) {
    throw new Error(`Graph API error for ${mediaId}: ${JSON.stringify(data.error || data)}`)
  }
  if (data.media_type === 'CAROUSEL_ALBUM') {
    const childrenParams = new URLSearchParams({ fields: 'media_type,media_url,thumbnail_url,id', limit: '50', access_token: token })
    try {
      const childrenUrl = `https://graph.instagram.com/${mediaId}/children?${childrenParams}`
      const { data: children } = await fetchAllPages(childrenUrl, 200)
      // Instagram's children edge returns children in album order; keep only
      // entries that actually carry media (a child can come back without a
      // media_url when its link has expired).
      const withMedia = children.filter((child) => child.media_url || child.thumbnail_url)
      if (withMedia.length) data.children = withMedia
    } catch {
      /* fall through to the nested expansion below */
    }
    if (!Array.isArray(data.children) || !data.children.length) {
      // Fallback: nested expansion, in case the children edge is unavailable.
      const nestedParams = new URLSearchParams({
        fields: 'id,media_type,children{media_type,media_url,thumbnail_url}',
        access_token: token,
      })
      const nested = await fetch(`https://graph.instagram.com/${mediaId}?${nestedParams}`).then((r) => r.json())
      const list = Array.isArray(nested.children) ? nested.children : nested.children?.data
      if (Array.isArray(list)) data.children = list.filter((child) => child.media_url || child.thumbnail_url)
    }
  }
  return data
}

// How many posts the account actually holds. The media list can expose fewer
// than this (that is how a sync gap becomes visible instead of silent).
export async function fetchAccountMediaCount(userId, token) {
  const params = new URLSearchParams({ fields: 'media_count', access_token: token })
  const response = await fetch(`https://graph.instagram.com/${userId}?${params}`)
  const data = await response.json().catch(() => ({}))
  const count = Number(data?.media_count)
  return response.ok && !data.error && Number.isFinite(count) ? count : null
}
