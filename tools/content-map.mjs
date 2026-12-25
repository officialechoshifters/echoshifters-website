#!/usr/bin/env node
// Admin tool: makes the website's journal match what is on Instagram.
//
//   node tools/content-map.mjs            -> report only (no changes)
//   node tools/content-map.mjs --apply    -> write the changes locally
//
// It reconciles public/carousels/index.json (the authored content the site
// ships with, served by the gated /content/* function) against the live
// Instagram mirror (Netlify Blobs, maintained by ig-sync):
//
//   1. Articles of posts that are no longer on Instagram (deleted, or gone
//      from the mirror) are removed from the index.
//   2. Every Instagram post without an article on the site is added, built
//      from the caption and the permalink (Instagram's own image/video link
//      keeps working for posts older than what the Graph API lists).
//
// Nothing is downloaded and no secrets are printed.
// Credentials: IG_SYNC_TOKEN from .ig-sync-token (or the environment).

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { topicsFromCaption, reelTopicFromCaption } from '../netlify/functions/_shared/ig-utils.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const site = (process.env.SITE_URL || 'https://echoshifters.com').replace(/\/+$/, '')
const token = process.env.IG_SYNC_TOKEN || fs.readFileSync(path.join(ROOT, '.ig-sync-token'), 'utf8').trim()
const apply = process.argv.includes('--apply')
const STATIC_INDEX = path.join(ROOT, 'public', 'carousels', 'index.json')

const ts = (value) => {
  const t = Date.parse(String(value || ''))
  return Number.isFinite(t) ? t : 0
}

// Instagram's permalink with /media/ appended serves the post's still image —
// that works for photo posts, but a reel returns 404 there. Only ever use the
// permalink for an IMAGE cover; a video needs the mirror's real media URL and
// poster frame (the sync stores those).
const permalinkMedia = (permalink) => {
  const clean = String(permalink || '').split('?')[0].replace(/\/+$/, '')
  return clean ? `${clean}/media/` : ''
}

const emptyCaptionLine = (caption) => String(caption || '').split(/\r?\n/).map((line) => line.trim()).find((line) => line && !/^[A-Z][A-Z0-9 &+'\/-]{2,40}:$/.test(line)) || ''

function buildArticle(entry) {
  const id = String(entry.id)
  const caption = String(entry.caption_text || '')
  const isReel = String(entry.media_type || '').toUpperCase() === 'VIDEO'
  const topics = isReel ? [reelTopicFromCaption(caption)] : topicsFromCaption(caption).topics
  // A reel: the mirror already stores the poster (slides[0].file) and the
  // live video URL (video_sources). Use those; a permalink 404s for video.
  const mirrorSlide = Array.isArray(entry.slides) ? entry.slides[0] : null
  const mirrorVideo = (entry.video_sources || [])[0]?.url || ''
  const cover = isReel ? (mirrorSlide?.file || '') : (permalinkMedia(entry.permalink) || entry.media_url || entry.thumbnail_url || '')
  return {
    id,
    created_at: entry.timestamp || new Date().toISOString(),
    directory: 'https://www.instagram.com',
    caption: entry.permalink || '',
    caption_text: caption,
    topic: topics.join(' & '),
    tags: topicsFromCaption(caption).tags,
    slides: [{ id: 'title_text', kind: isReel ? 'video' : 'image', file: cover, text: emptyCaptionLine(caption).slice(0, 120) }],
    ...(isReel && mirrorVideo ? { video_sources: [{ slide: 'title_text', url: mirrorVideo }] } : {}),
    post: { media_id: id, ...(entry.permalink ? { permalink: entry.permalink } : {}) },
  }
}

async function manual(params = {}) {
  const url = new URL(`${site}/.netlify/functions/ig-sync-manual`)
  url.searchParams.set('token', token)
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v)
  const res = await fetch(url)
  const text = await res.text()
  if (!res.ok) throw new Error(`ig-sync-manual ${res.status}: ${text.slice(0, 300)}`)
  return JSON.parse(text)
}

const dump = await manual({ dump: '1' })
const live = Array.isArray(dump.index) ? dump.index : []
const tombstones = new Map((dump.tombstones || []).map((t) => [String(t.id), t]))
const index = JSON.parse(fs.readFileSync(STATIC_INDEX, 'utf8').replace(/^\uFEFF/, ''))
const carousels = Array.isArray(index.carousels) ? index.carousels : []

const liveById = new Map(live.map((c) => [String(c.id), c]))
const byMedia = new Map()
for (const c of carousels) if (c.post?.media_id) byMedia.set(String(c.post.media_id), c)

// 1. Posts that left Instagram: gone from the mirror (and not newer than the
//    tombstone that recorded the deletion).
const gone = []
for (const c of carousels) {
  const mid = c.post?.media_id ? String(c.post.media_id) : null
  if (!mid || liveById.has(mid)) continue
  const tomb = tombstones.get(mid)
  const postedAt = ts(c.post?.posted_at || c.created_at)
  if (!tomb || !(postedAt > Number(tomb.at || 0))) gone.push({ c, mid })
}
const goneIds = new Set(gone.map((r) => String(r.c.id)))

// 2. Posts on Instagram that have no article on the site.
const missing = live.filter((entry) => {
  const id = String(entry.id)
  return !goneIds.has(id) && !byMedia.has(id) && !carousels.some((c) => String(c.id) === id)
})

console.log(`Live mirror: ${live.length} | site articles: ${carousels.length}`)
console.log(`\nDeleted on Instagram — articles to remove: ${gone.length}`)
for (const r of gone) console.log(`  - ${r.c.id}  (media ${r.mid})`)
console.log(`\nOn Instagram — articles to add: ${missing.length}`)
for (const e of missing) console.log(`  + ${e.id}  ${e.timestamp}  ${e.media_type}  ${emptyCaptionLine(e.caption_text).slice(0, 60)}`)
console.log(`\nTotal after changes: ${carousels.length - gone.length + missing.length}`)

if (!apply) {
  console.log('\nDRY RUN — nothing changed. Run with --apply to apply.')
  process.exit(0)
}

const next = carousels.filter((c) => !goneIds.has(String(c.id)))
for (const entry of missing) next.push(buildArticle(entry))
next.sort((a, b) => ts(b.created_at) - ts(a.created_at))
index.carousels = next
fs.writeFileSync(STATIC_INDEX, JSON.stringify(index, null, 2) + '\n')
console.log(`\nWrote public/carousels/index.json: ${next.length} articles`)
console.log('Next: node scripts/generate-static-content.mjs && npm run deploy')
