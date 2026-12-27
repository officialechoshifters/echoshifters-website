// The actual Instagram -> Blobs sync. Shared by the scheduled function
// (ig-sync) and the manual trigger (ig-sync-manual) so the logic lives once.
//
// Runs are *incremental and time-budgeted*: Netlify kills synchronous
// functions after ~10s and scheduled functions after 30s, and downloading a
// backfill of many posts can exceed that. Each invocation therefore processes
// posts until `options.maxMs` elapses, writing the index to blobs after every
// successfully ingested post, so the next scheduled run (every 5 minutes)
// resumes exactly where the previous one stopped. Nothing is ever lost to a
// timeout.
//
// Every pass re-verifies each indexed entry against Instagram's current media
// list: an entry whose post disappeared (deleted, or the account was switched)
// is dropped, and an entry whose slides are missing is downloaded again. That
// makes the mirror self-healing instead of a one-way append.
//
// Posts are imported from every media type: image posts, carousel albums, and
// reels/videos (a reel becomes a one-slide story with an inline player). When a
// reel's video is too large to copy, its poster frame is stored and the entry
// keeps Instagram's own video link so the article still opens.
// A missing post is reported in the run result (`failed`,
// `missing_from_instagram_list`) instead of disappearing quietly.

import { env, store, readIndex, writeIndex, getIgToken, fetchIgMedia, ingestFile, deleteCarouselBlobs, readDeletedMediaIds, addDeletedMediaIds, mediaKey, topicsFromCaption, reelTopicFromCaption, asTimestamp, mediaEntryIsComplete, fetchAccountMediaCount, MAX_MEDIA_BYTES } from './ig-utils.mjs'

// A token rejected by Instagram (expired, invalidated, revoked) is the single
// most common reason posts stop arriving. Every run reports it explicitly so
// it shows up in the function log instead of failing silently.
function tokenProblem(errorBody) {
  const error = errorBody?.error || {}
  if (error.code === 190) return 'The Instagram access token is expired or was revoked. Generate a new token (see README · “Renewing the Instagram token”) and update IG_ACCESS_TOKEN. If a new token was just set, clear an older stored one with ?reset=1&token_reset=1.'
  if (error.code === 4 || error.code === 17 || error.code === 32) return 'The Instagram API rate limit was hit; the next scheduled run retries automatically.'
  return 'The Instagram API returned an error (see detail).'
}

export async function runSync(options = {}) {
  const maxMs = typeof options.maxMs === 'number' && options.maxMs >= 0 ? options.maxMs : 25000
  const startedAt = Date.now()
  const force = options.force === true

  const token = await getIgToken()
  if (!token) return { ok: false, status: 500, body: { error: 'IG_ACCESS_TOKEN is not configured.' } }
  const userId = env('IG_USER_ID')
  if (!userId) return { ok: false, status: 500, body: { error: 'IG_USER_ID is not configured.' } }

  // Fetch the full current media list (paginated). This does double duty:
  // it feeds the "add new posts" loop below AND lets us prune posts that
  // were deleted on Instagram. Hard-capped so a pathological account can
  // never make the sync run forever.
  //
  // A transient failure (network blip, 5xx, 429) on any page is retried a few
  // times with backoff before the run gives up — a single dropped request used
  // to abort the whole sync and leave new posts waiting for the next cycle.
  const PAGE_SIZE = 50
  const MAX_MEDIA_SCANNED = 2000
  const allItems = []
  let after = ''
  const seenCursors = new Set()
  for (;;) {
    const params = new URLSearchParams({
      // media_product_type lets the YouTube publisher distinguish Reels from
      // ordinary VIDEO media without changing the existing mirror shape.
      // The nested children{id} expansion returns every slide of a carousel
      // album in order, so the sync can tell when an album is only partially
      // imported (or gained a slide) and repair it. Instagram has no
      // children_count field on this edge; the expansion is what works.
      fields: 'id,caption,media_type,media_product_type,media_url,timestamp,permalink,children{id,media_type}',
      limit: String(PAGE_SIZE),
      access_token: token,
    })
    if (after) params.set('after', after)
    const page = await fetchPageWithRetry(`https://graph.instagram.com/${userId}/media?${params}`, { maxAttempts: 3, maxWaitMs: maxMs })
    if (!page.ok) {
      const error = page.error || {}
      return { ok: false, status: 502, body: { error: `Instagram API error: ${JSON.stringify(error)}`, error_code: error.code ?? null, hint: tokenProblem({ error }) } }
    }
    const data = page.data
    if (Array.isArray(data.data)) allItems.push(...data.data)
    if (allItems.length >= MAX_MEDIA_SCANNED) break
    after = data.paging?.cursors?.after || ''
    // A page smaller than the limit (or without a next cursor, or a cursor we
    // already followed) means we have the complete list — only then is
    // deletion-pruning safe below.
    if (!after || seenCursors.has(after) || (Array.isArray(data.data) && data.data.length < PAGE_SIZE)) break
    seenCursors.add(after)
  }
  // A full page fetched just under the cap means the list is provably
  // incomplete and pruning would be unsafe. An empty list is equally
  // untrustworthy (an API glitch must never wipe the whole mirror), so it
  // also disables pruning until at least one post is visible.
  const listIsComplete = allItems.length > 0 && allItems.length < MAX_MEDIA_SCANNED

  // Instagram returns newest first. `existing` holds what we already synced
  // (also newest first), so we only need to ingest the items at the head.
  const items = allItems
  let existing = await readIndex()

  // Record which account each entry came from. Posts synced before this field
  // existed have no `account`; they are assumed to be the current account so a
  // first run on a switched account does not read as "all posts deleted".
  const account = String(userId)
  for (const entry of existing) if (!entry.account) entry.account = account

  // Account switch guard: the mirror is a snapshot of ONE account's grid. When
  // IG_USER_ID is pointed at a different account, keeping the previous
  // account's entries would mix two accounts' stories forever (their posts are
  // not in this account's media list, so pruning would keep re-adding and
  // removing them). Drop entries from other accounts up front instead.
  const foreign = existing.filter((entry) => String(entry.account) !== account)
  if (foreign.length) {
    // Re-check a few of them on the current account first: if at least one is
    // visible here, IG_USER_ID only changed shape (e.g. app-scoped id) and the
    // mirror is NOT another account's grid — dropping all of it would wipe and
    // re-download every post for no reason.
    let confirmedForeign = false
    for (const entry of foreign.slice(0, 3)) {
      try {
        const details = await fetchIgMedia(entry.id, token)
        if (details && !details.error && !details.message) { confirmedForeign = false; break }
        confirmedForeign = true
      } catch {
        confirmedForeign = true
      }
    }
    if (confirmedForeign) {
      for (const entry of foreign) {
        try {
          await deleteCarouselBlobs(entry)
        } catch {
          /* index removal still happens; an orphaned blob is harmless */
        }
      }
      existing = existing.filter((entry) => String(entry.account) === account)
      await writeIndex(existing)
    } else {
      // Same account, different id spelling: re-stamp so the account tag stays
      // consistent and no later run treats these posts as foreign again.
      for (const entry of existing) if (String(entry.account) !== account) entry.account = account
      await writeIndex(existing)
    }
  }

  // Tombstones are authoritative deletions: a media id recorded here (because
  // it was deleted on Instagram, or wiped from the site on purpose) must never
  // be re-imported by the sync. This is checked outside the listIsComplete
  // guard — tombstones are explicit, not inferred from the media list.
  const tombstoned = new Map((await readDeletedMediaIds()).map((record) => [String(record.id), record]))
  const staleTombstones = []
  if (tombstoned.size) {
    const kept = []
    for (const entry of existing) {
      const record = tombstoned.get(String(entry.id))
      if (record) {
        // A tombstone only describes a deletion that happened after the post
        // was published. When the post is newer than the record, the tombstone
        // came from a faulty listing — keep the post and report it.
        const recordedAt = Number(record.at) || 0
        const postedAt = asTimestamp(entry.timestamp)
        if (recordedAt && postedAt && postedAt > recordedAt) {
          staleTombstones.push(entry.id)
          kept.push(entry)
          continue
        }
        try {
          await deleteCarouselBlobs(entry)
        } catch {
          /* index removal still happens; an orphaned blob is harmless */
        }
        continue
      }
      kept.push(entry)
    }
    if (kept.length !== existing.length) {
      existing = kept
      await writeIndex(existing)
    }
  }
  let existingIds = new Set(existing.map((c) => c.id))

  // The media edge is a RECENT-MEDIA listing, not an account-wide archive.
  // Older posts can fall out of the edge while still existing on Instagram.
  // Only prune after an authoritative per-media lookup says the post is gone;
  // absence from this listing alone is never proof of deletion.
  const FRESH_MS = 6 * 60 * 60 * 1000
  const pruned = []
  const notListed = []
  const listedIds = new Set(items.map((item) => String(item.id)))
  for (const entry of existing) if (!listedIds.has(String(entry.id))) notListed.push(entry)
  let verifiedCount = 0
  const pruneEntry = async (entry) => {
    try {
      await deleteCarouselBlobs(entry)
    } catch {
      /* index removal still happens; an orphaned blob is harmless */
    }
    const at = existing.indexOf(entry)
    if (at >= 0) existing.splice(at, 1)
    pruned.push(entry.id)
    // Checkpoint after each prune: a timeout mid-cleanup keeps everything
    // already pruned, and the next run continues from there.
    await writeIndex(existing)
    await addDeletedMediaIds([entry.id], 'deleted on Instagram')
  }


  // Deletion check: the media list is the site's only source of truth, and it
  // can briefly lag behind Instagram (a just-deleted post stays listed for a
  // while). So when the time budget allows, ask Instagram directly about the
  // oldest entries that still look present — a deleted post answers "does not
  // exist". This is what catches a deletion the list still shows, and it also
  // keeps the check cheap: posts verified on the previous run are not re-asked
  // until their stamp is old (see VERIFY_EVERY_MS below).
  const VERIFY_EVERY_MS = 10 * 60 * 1000
  if (listIsComplete && Date.now() - startedAt < maxMs - 1500) {
    const oldestFirst = [...new Map([...notListed, ...existing]
      .map((entry) => [String(entry.id), entry])).values()]
      .filter((entry) => (force ? true : !entry.verified_at || Date.now() - Date.parse(entry.verified_at) > VERIFY_EVERY_MS))
      .sort((a, b) => asTimestamp(a.timestamp) - asTimestamp(b.timestamp))
    let verified = 0
    let touched = false
    for (const entry of oldestFirst) {
      if (Date.now() - startedAt > maxMs - 500) break
      let gone = false
      try {
        await fetchIgMedia(entry.id, token)
      } catch (error) {
        // "Does not exist" (code 100 / 803 / message with "does not exist" /
        // "not found") is a deletion; anything else (rate limit, network) is
        // retried on a later run and never treated as a deletion.
        const text = String((error && error.message) || error)
        const isGone = /"code":\s*(100|803)\b/.test(text) || /does not exist|not found|unsupported get request/i.test(text)
        if (isGone) gone = true
      }
      if (gone) {
        const postedAt = asTimestamp(entry.timestamp)
        const isFresh = postedAt > 0 && Date.now() - postedAt < FRESH_MS
        // Recent posts can briefly be unavailable during Instagram delivery;
        // older entries require positive evidence that the Graph object is gone.
        if (!isFresh || force) {
          await pruneEntry(entry)
          touched = true
        }
      } else {
        entry.verified_at = new Date().toISOString()
        verified++
        touched = true
      }
    }
    if (touched) await writeIndex(existing)
    verifiedCount = verified
  }

  // A video/reel that an earlier run imported as a broken, slide-less entry is
  // re-ingested below like any other incomplete post; nothing is purged here.
  existingIds = new Set(existing.map((c) => c.id))

  const added = []
  const refused = []
  const failed = []
  const relinked = []
  const upgraded = []
  // Existing posts whose caption/encoding was refreshed from Instagram this run.
  const synced = []
  // Copied reels that received their Instagram cover as a poster this run.
  const postered = []

  let ingestedCount = 0

  for (const item of items) {
    const itemId = String(item.id)
    const record = tombstoned.get(itemId)
    if (record) {
      // A tombstone is a real deletion only if it was recorded after the post
      // was published. A record older than the post came from a faulty media
      // listing, so the post is imported and the contradiction is reported.
      const recordedAt = Number(record.at) || 0
      const postedAt = asTimestamp(item.timestamp)
      if (!recordedAt || !postedAt || postedAt <= recordedAt) continue
      refused.push(itemId)
    }
    const current = existing.find((entry) => String(entry.id) === itemId)
    // What Instagram says the post holds right now: the listing's nested
    // children expansion is authoritative for carousels. When the listing
    // carries no children (older payload), expectedSlides stays 0 and the check
    // is skipped (no needless re-ingest). A mirror entry whose slide count
    // differs (album partially imported, or a child added later) is re-ingested
    // so the site always shows the same media as Instagram.
    const listedChildren = item.children?.data ?? item.children
    const expectedSlides = item.media_type === 'CAROUSEL_ALBUM' ? (Array.isArray(listedChildren) ? listedChildren.length : 0) : 1
    if (current && mediaEntryIsComplete(current, expectedSlides)) {
      // Caption edits made on Instagram (and captions that were stored with
      // broken encoding) are carried over on every run: the listing already
      // carries the current caption, so this costs no extra API call.
      if (typeof item.caption === 'string' && (item.caption.trim() || !String(current.caption_text || '').trim())) {
        const captionText = item.caption
        // The stored caption may be double-encoded (should be UTF-8, shows as
        // "S\u00c3\u00a3o"); repair it against the live caption so a bad write heals.
        let captionTouched = false
        if (current.caption_text !== captionText) {
          current.caption_text = captionText
          captionTouched = true
          // The first slide's text is the reader-facing title (posts: the
          // overlay on the first slide; reels: the text on the first frame,
          // which the caption's first sentence carries).
          const firstSlide = (current.slides || [])[0]
          if (firstSlide) firstSlide.text = titleFromCaption(captionText, itemId)
        } else if (repairMojibake(current.caption_text) !== current.caption_text) {
          current.caption_text = repairMojibake(current.caption_text)
          captionTouched = true
        }
        // Older syncs stored a bare 120-character slice of the caption as the
        // title; upgrade it to the complete first sentence once.
        const oldTitle = String((current.slides || [])[0]?.text || '')
        if (oldTitle.length >= 100 && /[A-Za-z]$/.test(oldTitle)) {
          (current.slides || [])[0].text = titleFromCaption(captionText, itemId)
          captionTouched = true
        }
        if (captionTouched) {
          try {
            await store().set(`${String(current.directory || `carousels/article_IG_${itemId}`).replace(/^\/media\//, '')}/caption.txt`, captionText, { contentType: 'text/plain; charset=utf-8' })
          } catch { /* the inline caption_text is what the site renders */ }
          synced.push(itemId)
        }
      }
      // A post backfilled from Instagram's own permalink (import_media) has no
      // copied slides; swap that temporary cover for the account's live media
      // URL as soon as the listing carries one.
      if (current.imported_from_instagram && item.media_url) {
        const slide = (current.slides || [])[0]
        if (slide && slide.kind !== 'video') {
          slide.file = item.media_url
          delete current.imported_from_instagram
          upgraded.push(itemId)
          await writeIndex(existing)
        } else if (slide && slide.kind === 'video' && String(item.media_type).toUpperCase() === 'VIDEO') {
          current.video_sources = [{ slide: slide.id, url: item.media_url }]
          delete current.imported_from_instagram
          upgraded.push(itemId)
          await writeIndex(existing)
        }
      }
      // Instagram hands out video links that EXPIRED after a few days. The
      // listing carries the current link for every media item, so refresh the
      // stored one on each run — a reel that could not be copied plays from
      // this link, and a copied one needs it as a fallback.
      if (String(item.media_type).toUpperCase() === 'VIDEO' && item.media_url) {
        const slide = (current.slides || [])[0]
        if (slide && slide.kind === 'video' && current.video_sources?.[0]?.url !== item.media_url) {
          current.video_sources = [{ slide: slide.id, url: item.media_url }]
          relinked.push(itemId)
        }
      }
      // Copied reels saved before posters existed get their Instagram cover as
      // a poster now: some reels start with black frames and a paused <video>
      // without a poster looks black on phones. One extra API call per reel,
      // only until the poster is stored.
      const firstSlide = (current.slides || [])[0]
      if (String(item.media_type).toUpperCase() === 'VIDEO' && firstSlide && /\/.mp4$/i.test(String(firstSlide.file || '')) && !firstSlide.poster && Date.now() - startedAt < maxMs - 1500) {
        try {
          const details = await fetchIgMedia(item.id, token)
          const thumbUrl = details && !details.error ? details.thumbnail_url : ''
          if (thumbUrl) {
            const posterFile = await ingestFile(thumbUrl, mediaKey(itemId, 1, 'IMAGE', 'IMAGE'), 'image/jpeg')
            firstSlide.poster = posterFile
            postered.push(itemId)
          }
        } catch { /* next run tries again */ }
      }
      continue
    }
    // Time budget is only checked between items: an ingest already in flight
    // either finishes (and is checkpointed) or the function is killed by
    // Netlify — either way, previously ingested posts are already saved.
    if (Date.now() - startedAt > maxMs) {
      break
    }
    try {
      const carousel = await ingestMedia(item, token, account, options)
      ingestedCount++
      carousel.verified_at = new Date().toISOString()
      if (current) {
        // Re-ingest: replace the incomplete entry in place.
        existing = existing.filter((entry) => String(entry.id) !== itemId)
      } else {
        added.push(itemId)
      }
      existing.push(carousel)
      existingIds.add(itemId)
      // Checkpoint after every post: a timeout mid-backfill keeps everything
      // ingested so far, and the next run picks up where this one stopped.
      existing = sortNewestFirst(existing)
      await writeIndex(existing)
    } catch (error) {
      failed.push({ id: itemId, type: item.media_type, error: String((error && error.message) || error) })
    }
  }

  // Instagram's media list is the only source we have. When the account holds
  // more media than the list exposes (for example a hand-made reel the API
  // does not return), say so instead of pretending everything was imported.
  if (relinked.length || synced.length || postered.length) await writeIndex(existing)
  const mediaCount = await fetchAccountMediaCount(userId, token)
  const missingFromList = mediaCount !== null && listIsComplete && mediaCount > allItems.length ? mediaCount - allItems.length : 0

  const responseBody = {
    synced: added.length,
    total: existing.length,
    added,
    ingested: ingestedCount,
    upgraded,
    // Reels whose Instagram video link was refreshed this run.
    relinked,
    // Existing posts whose caption/title changed on Instagram (or was repaired).
    synced_captions: synced,
    // Copied reels that got an Instagram cover poster (black-first-frame fix).
    postered,
    pruned,
    failed,
    // Posts a tombstone is hiding although they are not provably deleted.
    refused_tombstones: [...new Set([...refused, ...staleTombstones])],
    // Entries re-checked against Instagram this run (deleted ones pruned).
    verified: verifiedCount,
    media_scanned: allItems.length,
    instagram_media_count: mediaCount,
    missing_from_instagram_list: missingFromList,
    ...(missingFromList ? { warning: 'Instagram lists fewer media than the account reports; some posts (often hand-made reels) are not exposed by the API.' } : {}),
    ...(failed.some((f) => /access token/i.test(f.error)) ? { hint: tokenProblem({ error: { code: 190 } }) } : {}),
  }

  // Reuse this exact in-memory Instagram listing to QUEUE eligible Reels.
  // Uploads themselves run in the background worker: scheduled functions are
  // capped at ~30s, but downloading a Reel and uploading it to YouTube takes
  // longer, so doing it inline here would be killed mid-upload.
  if (options.youtubePublish !== false) {
    try {
      const { queueReelsFromItems, readYouTubeSettings } = await import('./youtube-publish.mjs')
      const settings = await readYouTubeSettings()
      if (settings.autoPublish) {
        // Only reels that are actually ON THE WEBSITE (present in the mirror
        // index) are considered — a reel the site does not show is never posted
        // to YouTube. And automatic publishing only picks up reels published
        // AFTER it was switched on; older reels are published by hand from the
        // admin page.
        const websiteReelIds = new Set((existing || []).filter((e) => String(e.media_type || '').toUpperCase() === 'VIDEO').map((e) => String(e.id)))
        const sinceMs = asTimestamp(settings.autoPublishSince || '')
        const websiteReels = items.filter((item) => {
          if (!websiteReelIds.has(String(item.id))) return false
          if (sinceMs && asTimestamp(item.timestamp) && asTimestamp(item.timestamp) < sinceMs - 60_000) return false
          return true
        })
        const queued = await queueReelsFromItems(websiteReels, { deletedIds: await readDeletedMediaIds() })
        responseBody.youtube = { queued: queued.queued || [], skipped: queued.skipped || [], errors: queued.errors || [], auto_publish_since: settings.autoPublishSince || null }
      } else {
        responseBody.youtube = { skipped: 'automatic-publishing-disabled', queued: [], errors: [] }
      }
    } catch (error) {
      responseBody.youtube = { error: String((error && error.message) || error), queued: [], errors: [] }
    }
  }

  return { ok: true, status: 200, body: responseBody }
}

// Fetches one Graph API page, retrying transient failures (network errors,
// HTTP 5xx/429) with a short backoff. A definitive API error (expired token,
// invalid id, permission) is returned immediately — retrying it cannot help.
async function fetchPageWithRetry(url, { maxAttempts = 3, maxWaitMs = 25000 } = {}) {
  let lastError = null
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await fetch(url)
      const data = await response.json().catch(() => ({}))
      if (response.ok && !data.error) return { ok: true, data }
      const error = data.error || { code: response.status, message: `HTTP ${response.status}` }
      const retryable = response.status === 429 || response.status >= 500 || [1, 2, 4, 17, 32].includes(Number(error.code))
      if (!retryable) return { ok: false, error, data }
      lastError = error
    } catch (error) {
      lastError = { message: String((error && error.message) || error) }
    }
    if (attempt < maxAttempts) await new Promise((resolve) => setTimeout(resolve, Math.min(1200 * attempt, Math.max(0, maxWaitMs > 4000 ? 2000 : 400))))
  }
  return { ok: false, error: lastError || { message: 'request failed' }, data: {} }
}

// The reader-facing title of a synced post (the text shown as the headline):
// the first caption sentence — for a reel this is the big text on the first
// frame, for an image post the headline — skipping the category heading
// ("SCIENCE:") and boilerplate ("Follow @…"). Mirrors bestTitle() on the site.
function titleFromCaption(caption, fallbackId) {
  const lines = String(caption || '').replace(/\r\n?/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean)
  const line = lines.find((l) => !/^[A-Z][A-Z0-9 &+'\/\-]{2,40}:$/.test(l) && !/^follow\b/i.test(l))
  if (!line) return `Instagram post · ${fallbackId}`
  const match = line.match(/^.+?[.!?](?=\s|$)/)
  return (match ? match[0] : line).trim() || `Instagram post · ${fallbackId}`
}

// Repairs the characters Instagram captions use (emoji, accented names) when a
// stored caption was decoded as latin-1 and UTF-8 was encoded on top of it
// ("S\u00c3\u00a3o" instead of "S\u00e3o", "\u00f0\u0178\u0152\u00b3" instead of an emoji).
// Running the reverse conversion is only safe when it yields valid UTF-8 text,
// so real captions are never altered.
export function repairMojibake(text) {
  let value = String(text ?? '')
  // A caption may have been mis-decoded once or (as happened in the Blobs
  // index) twice. Each pass reverses one round and only counts when it yields
  // valid UTF-8, so a clean caption is never touched; a double-encoded one is
  // repaired over two passes.
  for (let pass = 0; pass < 2; pass++) {
    if (!/[\u00c2-\u00f4]/.test(value) || !/(?:\u00c3.|\u00e2\u0080.|\u00c2.)/.test(value)) break
    const bytes = Uint8Array.from(value, (ch) => ch.charCodeAt(0) & 0xff)
    let decoded
    try {
      decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
      break
    }
    if (decoded === value) break
    value = decoded
  }
  return value
}

// Newest first. Entries without a usable timestamp sink to the end so they
// never hide fresh posts.
export function sortNewestFirst(carousels) {
  return carousels
    .map((c) => ({ c, t: c.timestamp ? Date.parse(c.timestamp) : -1 }))
    .sort((a, b) => b.t - a.t)
    .map(({ c }) => c)
}

async function ingestMedia(item, token, account, options = {}) {
  // import_media mode: posts older than what Instagram's media list exposes
  // carry download links that expired long ago, so nothing can be fetched.
  // Build the entry from the listing instead (caption, permalink cover, and
  // the account's media URL when it still carries one).
  if (options.importMedia === true) return importMediaEntry(item, account)
  const details = await fetchIgMedia(item.id, token)
  if (!details || details.error) throw new Error(`Instagram details unavailable for ${item.id}: ${JSON.stringify(details?.error || details)}`)
  // Some media objects come back without a permalink/timestamp even though the
  // list had them; fall back to the list item so the entry stays complete.
  details.timestamp ||= item.timestamp
  details.permalink ||= item.permalink || ''
  details.media_type ||= item.media_type || 'IMAGE'
  const { topics, tags } = topicsFromCaption(details.caption || '')
  // Reels are filed by hand and only the six allowed topics count: the caption
  // decides between them (AI, Politics, Business, Finance, Technology, Science).
  // Carousels keep the topics taken from their caption heading/hashtags.
  const isReel = details.media_type === 'VIDEO'
  const reelTopic = isReel ? reelTopicFromCaption(details.caption || '') : null
  const finalTopics = isReel ? [reelTopic] : topics
  const media = details.media_type === 'CAROUSEL_ALBUM' && Array.isArray(details.children) && details.children.length ? details.children : [{ media_type: details.media_type, media_url: details.media_url, thumbnail_url: details.thumbnail_url }]

  // Download slides in parallel: a carousel album can hold 10 images and
  // serial downloads are what blows past Netlify's function time limits.
  const downloads = await Promise.allSettled(
    media.map((child, index) => {
      const slideIndex = index + 1
      const isVideo = child.media_type === 'VIDEO'
      const contentType = isVideo ? 'video/mp4' : 'image/jpeg'
      const key = mediaKey(details.id, slideIndex, child.media_type)
      // A reel has a poster frame (thumbnail_url) next to its video; it is the
      // still cover and also the fallback when the video cannot be copied.
      const posterUrl = child.thumbnail_url || ''
      const url = child.media_url || posterUrl
      if (!url) return Promise.resolve(null)
      const id = slideIndex === 1 ? 'title_text' : `slide_${slideIndex}`
      const text = ''
      if (!isVideo) return ingestFile(url, key, contentType).then((file) => ({ id, kind: 'image', file, text }))

      // Video: copy it only if it can be served back through /media/ (a Netlify
      // function response is capped at ~6 MB). A larger reel keeps Instagram's
      // own video URL and uses the copied poster as its cover.
      //
      // Instagram's thumbnail_url is also saved as a POSTER for copied videos:
      // some reels begin with black frames, so a paused <video> without a
      // poster shows a black preview (especially on phones, where the video
      // does not autoplay). The poster gives every reel a real still cover.
      const withPoster = (slide, posterFile) => (posterFile ? { ...slide, poster: posterFile } : slide)
      const posterPromise = posterUrl
        ? ingestFile(posterUrl, mediaKey(details.id, slideIndex, 'IMAGE', 'IMAGE'), 'image/jpeg').catch(() => '')
        : Promise.resolve('')
      return ingestFile(child.media_url, key, contentType, { maxBytes: MAX_MEDIA_BYTES })
        .then(async (file) => {
          const posterFile = await posterPromise
          return withPoster({ id, kind: 'video', file, text, source: 'copy' }, posterFile)
        })
        .catch(async (error) => {
          const posterFile = await posterPromise
          if (!posterFile) throw error
          return {
            id,
            kind: 'video',
            file: posterFile,
            text,
            source: 'instagram',
            ...(error.code === 'TOO_LARGE' ? { too_large: true } : {}),
          }
        })
    })
  )

  const slides = []
  const videoSources = []
  for (const [index, result] of downloads.entries()) {
    if (result.status !== 'fulfilled' || !result.value) continue
    const slide = result.value
    slides.push(slide)
    const child = media[index]
    if (child.media_type === 'VIDEO' && child.media_url) {
      // Instagram hands out per-post video links. They are kept for every reel:
      // the player uses them when the copied file is a poster (too large) and
      // tries them if a copied video fails to play.
      videoSources.push({ slide: slide.id, url: child.media_url })
    }
    // Rejected children are skipped; slides that did download are kept.
  }
  if (!slides.length) {
    const reasons = media.map((child, index) => (downloads[index].status === 'rejected' ? String(downloads[index].reason && downloads[index].reason.message || downloads[index].reason) : '')).filter(Boolean).join('; ')
    throw new Error(`No downloadable media for ${details.id} (${details.media_type})${reasons ? `: ${reasons}` : ''}`)
  }
  // A partially downloaded carousel would publish a story with missing frames
  // and no way to notice. Keep the slides that landed, but report the gap in
  // the run result so it is visible instead of silent.
  const missing = media.filter((child) => child.media_url || child.thumbnail_url).length - slides.length

  // Title = first caption line that reads as a headline, as on the site.
  slides[0].text = titleFromCaption(details.caption || '', details.id)

  const base = `carousels/article_IG_${details.id}`
  const captionText = repairMojibake(details.caption || '')
  await store().set(`${base}/caption.txt`, captionText, { contentType: 'text/plain; charset=utf-8' })

  return {
    id: details.id,
    account: String(account),
    media_type: details.media_type || 'IMAGE',
    directory: `/media/${base}`,
    caption: `/media/${base}/caption.txt`,
    caption_text: captionText,
    topic: finalTopics.join(','),
    tags,
    timestamp: details.timestamp,
    permalink: details.permalink || '',
    slides,
    // Non-zero means some frames of this carousel failed to download.
    ...(missing > 0 ? { missing_slides: missing } : {}),
    ...(videoSources.length ? { video_sources: videoSources } : {}),
  }
}

// An index entry for one media-listing item, built without downloading its
// media. Used for posts that predate what the media list exposes (their
// download links expired): the cover points at Instagram's permalink, which
// the browser follows, and a reel keeps the account's media URL when the
// listing still carries one. Marked `imported_from_instagram` so the normal
// sync can swap in the live media link later.
async function importMediaEntry(item, account) {
  const id = String(item.id)
  const captionText = String(item.caption || '')
  const isReel = String(item.media_type || '').toUpperCase() === 'VIDEO'
  const { topics, tags } = topicsFromCaption(captionText)
  const finalTopics = isReel ? [reelTopicFromCaption(captionText)] : topics
  const lines = captionText.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)
  // The first line is the category heading ("SCIENCE:") on authored posts, not
  // a reader-facing title — take the first real sentence instead.
  const firstLine = (lines.find((line) => !/^[A-Z][A-Z0-9 &+'\/-]{2,40}:$/.test(line)) || `Instagram post · ${id}`).slice(0, 120)
  const permalink = String(item.permalink || '').split('?')[0].replace(/\/+$/, '')
  const cover = permalink ? `${permalink}/media/` : item.media_url || item.thumbnail_url || ''
  if (!cover) throw new Error(`No cover for ${id} (no permalink and no media_url)`)
  const base = `carousels/article_IG_${id}`
  await store().set(`${base}/caption.txt`, captionText, { contentType: 'text/plain; charset=utf-8' })
  return {
    id,
    account: String(account),
    media_type: item.media_type || 'IMAGE',
    directory: `/media/${base}`,
    caption: `/media/${base}/caption.txt`,
    caption_text: captionText,
    topic: finalTopics.join(','),
    tags,
    timestamp: item.timestamp,
    permalink: item.permalink || '',
    slides: [{ id: 'title_text', kind: isReel ? 'video' : 'image', file: cover, text: firstLine, ...(isReel ? { source: 'instagram' } : {}) }],
    ...(isReel && item.media_url ? { video_sources: [{ slide: 'title_text', url: item.media_url }] } : {}),
    imported_from_instagram: true,
  }
}

// Public wrapper for the manual admin endpoint (backfill one post at a time).
export async function importMediaEntryPublic(item, account) {
  return importMediaEntry(item, account)
}
