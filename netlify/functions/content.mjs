// Members-only content endpoint: /content/*
//
// Serves the journal's text content (carousel index, captions, slide scripts)
// ONLY to visitors with a verified Clerk session. This is the server-side half
// of the members-only gate — the client-side gate alone never protected the
// underlying JSON, which anyone could fetch directly.
//
// Routes:
//   /content/carousels/index.json  → merged static + Instagram carousel index
//   /content/media/index.json      → Instagram-synced carousel index (live)
//   /content/caption/<article-id>  → caption text for one article
//   /content/slides/<article-id>   → slide text (the "script") for one article
//
// Images/videos stay public under /carousels/... and /media/... on purpose:
// a slide image without its text reveals nothing and keeps CDN caching simple.
//
// Note on what "index" means here: the static index ships with the site and
// is served from the generated module, so the live Netlify Blobs index (used
// by /media/*) is the only part that needs reading at request time.

import { store, readDeletedMediaIds, addDeletedMediaIds } from './_shared/ig-utils.mjs'
import { requireSession } from './_shared/clerk-verify.mjs'
import { CAROUSELS_INDEX, ARTICLES } from './_shared/static-content.mjs'

// A post that left Instagram is only hidden when the deletion was recorded
// after the post was published. Older records come from a faulty media listing
// (see the sync) and must not hide a live post forever.
function isHidingTombstone(record, publishedAt) {
  const recordedAt = Number(record?.at) || 0
  const postedAt = Date.parse(String(publishedAt || '')) || 0
  if (recordedAt && postedAt) return postedAt <= recordedAt
  return true
}

export const config = { path: '/content/*' }

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

// Merged view of static + Instagram carousels, matching what the client's old
// two-fetch merge produced (IG first, deduped by id).
//
// Deletion-aware: static entries that were posted to Instagram carry
// `post.media_id`. The IG index (Blobs) is a mirror of what is currently on
// Instagram — the sync prunes deleted posts — so a static entry whose
// media_id is missing from it was deleted on Instagram and is hidden here.
// Entries never posted to Instagram are unaffected.
function mergedCarousels(igCarousels, deletedMediaIds) {
  const staticCarousels = Array.isArray(CAROUSELS_INDEX.carousels) ? CAROUSELS_INDEX.carousels : []
  // An empty IG index (fresh store, sync not run yet) proves nothing about
  // deletions — skip the filter so the feed can never wipe itself out.
  const liveIds = igCarousels.length ? new Set(igCarousels.map((c) => String(c.id))) : null
  const tombstones = new Map(deletedMediaIds.map((record) => [String(record.id), record]))
  const isDeleted = (mediaId) => {
    const record = tombstones.get(mediaId)
    if (!record) return false
    const entry = staticCarousels.find((c) => String(c.post?.media_id || '') === mediaId)
    return isHidingTombstone(record, entry?.post?.posted_at || entry?.created_at)
  }
  // A static copy linked to an Instagram post (post.media_id) is hidden when:
  //   - the post was deleted on Instagram (recorded as a tombstone), or
  //   - the sync's own mirror entry exists — it is the canonical copy and
  //     showing both would duplicate the article.
  // Otherwise the static copy shows: that covers posts live on Instagram that
  // have not synced yet (e.g. a download failed) and mirror-empty guard state.
  const visibleStatic = staticCarousels.filter((c) => {
    const mediaId = c.post?.media_id ? String(c.post.media_id) : null
    if (!mediaId) return true
    return !isDeleted(mediaId) && !(liveIds && liveIds.has(mediaId))
  })
  // The sync's mirror copy carries only what Instagram returns (slides + raw
  // caption), while the static copy additionally has the authored title and the
  // full slide script. When a mirror entry is the Instagram post of a static
  // article, show the static copy — otherwise the new article reads as a bare
  // "POLITICS & SPORTS:" caption line.
  //
  // But the static copy is a snapshot taken at publish time. A carousel that
  // was imported as a single cover image (its album was not read in full, or
  // it gained slides) has fewer slides than the live mirror. The mirror is the
  // authoritative list of what Instagram holds, so in that case show the
  // mirror's slides (keeping the static copy's authored text on the slides it
  // still has), never a truncated album.
  //
  // Video links expire every few days and the sync refreshes them in the mirror
  // on every run — the static copy is a snapshot, so take the mirror's current
  // video_sources (and the mirror's poster when the static cover is a link)
  // so a video article never plays a stale/404 URL.
  const staticByMediaId = new Map()
  for (const c of staticCarousels) {
    if (c.post?.media_id) staticByMediaId.set(String(c.post.media_id), c)
  }
  const igEntries = igCarousels.map((c) => {
    const staticCopy = staticByMediaId.get(String(c.id))
    if (!staticCopy) return c
    const liveSources = Array.isArray(c.video_sources) ? c.video_sources.filter((s) => s && s.url) : []
    const mergedSources = liveSources.length ? liveSources : staticCopy.video_sources
    const mirrorSlides = Array.isArray(c.slides) ? c.slides : []
    const staticSlides = Array.isArray(staticCopy.slides) ? staticCopy.slides : []
    // The static copy is only a faithful copy when it holds at least as many
    // slides as the live post. Otherwise the album is partial — take the
    // mirror's slides, carrying over any text the static copy authored.
    // Either way the entry keeps the static copy's id so existing links to the
    // article keep working.
    const staticIsCurrent = staticSlides.length >= mirrorSlides.length && mirrorSlides.every((slide, i) => isVideoSlideOf(slide) === isVideoSlideOf(staticSlides[i]))
    const fromMirror = { ...c, id: staticCopy.id, post: staticCopy.post, directory: staticCopy.directory, slides: mergeStaticSlideText(mirrorSlides, staticSlides) }
    if (!mergedSources || !mergedSources.length) {
      return staticIsCurrent ? staticCopy : fromMirror
    }
    // Keep the static slides (authored title/script), but pair each with the
    // mirror's refreshed video source for the same slide id.
    if (staticIsCurrent) return { ...staticCopy, video_sources: mergedSources }
    return { ...fromMirror, video_sources: mergedSources }
  })
  const seen = new Set()
  return [...igEntries, ...visibleStatic]
    .filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true)))
    .sort((a, b) => (Date.parse(b.timestamp || b.created_at || '') || 0) - (Date.parse(a.timestamp || a.created_at || '') || 0))
}

async function readIgIndex() {
  const raw = await store().get('index.json', { type: 'json' }).catch(() => null)
  return raw && Array.isArray(raw.carousels) ? raw.carousels : []
}

// A slide's media kind, independent of whichever copy it came from.
function isVideoSlideOf(slide) {
  return slide?.kind === 'video' || /\.mp4$/i.test(String(slide?.file || ''))
}

// The live mirror's slides are the source of truth for what is on the post;
// carry over the authored headline text the static copy holds for the same
// slot, and everything else (files, order) comes from the mirror.
function mergeStaticSlideText(mirrorSlides, staticSlides) {
  return mirrorSlides.map((slide, i) => {
    const authored = staticSlides[i]
    if (!authored || !authored.text) return slide
    return { ...slide, text: authored.text }
  })
}

function articleEntry(id, igCarousels, deletedMediaIds = []) {
  const indexEntry = (Array.isArray(CAROUSELS_INDEX.carousels) ? CAROUSELS_INDEX.carousels : [])
    .find((c) => String(c.id) === String(id))
  // Same visibility rule as the merged feed (see mergedCarousels): hide the
  // static copy when the post is tombstoned as deleted; otherwise a mirror
  // entry is the canonical copy of the post when one exists (it carries every
  // slide Instagram holds, the static snapshot may be partial).
  const mediaId = indexEntry?.post?.media_id ? String(indexEntry.post.media_id) : null
  let mirrorEntry = null
  if (mediaId) {
    const record = deletedMediaIds.find((r) => String(r.id) === mediaId)
    if (record && isHidingTombstone(record, indexEntry?.post?.posted_at || indexEntry?.created_at)) return null
    mirrorEntry = igCarousels.find((c) => String(c.id) === mediaId) || null
  }
  // Article ids in the index are bare ids (e.g. "50809" or an IG id); the
  // generated ARTICLES map is keyed the same way (dir minus "article_" prefix).
  const generated = ARTICLES[id]
  if (mirrorEntry) {
    // Mirror slides win; keep authored slide text from the static copy if we
    // have it (and the generated caption if one exists).
    const staticSlides = generated?.slides || indexEntry?.slides || []
    const slides = mergeStaticSlideText(Array.isArray(mirrorEntry.slides) ? mirrorEntry.slides : [], staticSlides)
    const caption = generated?.caption || mirrorEntry.caption_text || indexEntry?.caption_text || ''
    return { caption, slides }
  }
  if (generated) return generated
  // IG entries store the whole blob in the index already, so captions may not
  // exist in the generated map — synthesize from the index entry.
  if (indexEntry?.caption_text) return { caption: indexEntry.caption_text, slides: indexEntry.slides || [] }
  return null
}

export default requireSession(async (req) => {
  const url = new URL(req.url)
  const path = decodeURIComponent(url.pathname).replace(/\/+$/, '')

  if (path === '/content/carousels/index.json') {
    const igCarousels = await readIgIndex()
    return json({ carousels: mergedCarousels(igCarousels, await readDeletedMediaIds()) })
  }

  if (path === '/content/media/index.json') {
    const igCarousels = await readIgIndex()
    return json({ carousels: igCarousels })
  }

  const deletedMediaIds = await readDeletedMediaIds()
  const captionMatch = path.match(/^\/content\/caption\/(.+)$/)
  if (captionMatch) {
    const entry = articleEntry(captionMatch[1], await readIgIndex(), deletedMediaIds)
    if (!entry?.caption) return new Response('Not found', { status: 404 })
    return new Response(entry.caption, { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } })
  }

  const slidesMatch = path.match(/^\/content\/slides\/(.+)$/)
  if (slidesMatch) {
    const entry = articleEntry(slidesMatch[1], await readIgIndex(), deletedMediaIds)
    if (!entry?.slides) return json({ slides: [] })
    return json({ slides: entry.slides })
  }

  return new Response('Not found', { status: 404 })
})
