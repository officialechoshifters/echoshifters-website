// Manual trigger for an immediate sync. Handy for the initial backfill and for
// testing without waiting for the 5-minute schedule:
//
//   curl -X POST "https://<your-site>.netlify.app/.netlify/functions/ig-sync-manual?token=<IG_SYNC_TOKEN>"

import { env, getIgToken, readIndex, writeIndex, deleteCarouselBlobs, addDeletedMediaIds, readDeletedMediaIds, writeDeletedMediaIds, store, fetchIgMedia } from './_shared/ig-utils.mjs'
import { runSync, importMediaEntryPublic } from './_shared/ig-sync-core.mjs'

export default async (req) => {
  const url = new URL(req.url)
  const syncToken = env('IG_SYNC_TOKEN')
  const provided = url.searchParams.get('token') || req.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!syncToken || provided !== syncToken) {
    return new Response('Unauthorized. Add ?token=<IG_SYNC_TOKEN>.', { status: 401 })
  }

  // Admin capability: ?ig_debug=1 reports which Instagram account/token the
  // sync uses and what the API actually returns for it_ the fastest way to see
  // a stalled sync (e.g. an empty or switched account) without reading logs.
  // Add ?ids=<media_id,...> to check whether specific posts are still reachable.
  if (url.searchParams.get('ig_debug') === '1') {
    const token = await getIgToken()
    const userId = env('IG_USER_ID')
    // Which source won, without printing the token itself.
    const stored = await store().get('config/ig-token', { type: 'json' }).catch(() => null)
    const source = stored && stored.token === token ? `blobs (refreshed ${stored.refreshedAt || 'n/a'})` : 'IG_ACCESS_TOKEN env var'
    const out = { userId, tokenConfigured: Boolean(token), tokenSource: source }
    const q = (path) => fetch(`https://graph.instagram.com/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`).then((r) => r.json())
    try {
      out.me = await q('me?fields=id,username,media_count')
      // user_id is the professional account id the sync queries; the bare id
      // is the app-scoped id. They are usually equal but not guaranteed.
      out.accountQuery = await q('me?fields=user_id')
      const media = await q(`${userId}/media?fields=id,timestamp,media_type&limit=5`)
      out.media = media.error ? media.error : { count: media.data?.length, newest: media.data?.[0] }
      const checkIds = (url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean)
      if (checkIds.length) {
        out.ids = []
        for (const id of checkIds) {
          const r = await q(`${id}?fields=id,timestamp,media_type`)
          out.ids.push({ id, status: r.error ? r.error.message : 'ok', timestamp: r.timestamp, media_type: r.media_type })
        }
      }
    } catch (error) {
      out.error = String(error && error.message ? error.message : error)
    }
    return new Response(JSON.stringify(out), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // Admin capability: ?dump=1 returns the live index and tombstone list so
  // operators can audit what the mirror currently serves.
  if (url.searchParams.get('dump') === '1') {
    const [index, tombstones] = await Promise.all([readIndex(), readDeletedMediaIds()])
    return new Response(JSON.stringify({ index, tombstones }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }

  // Admin capability: ?untombstone=<id1,id2> removes media ids from the
  // tombstone list without touching the mirror. Needed after an account switch:
  // the sync prunes the old account's posts and records them as deleted, which
  // also hides the static copies of those same articles on the site.
  const unTombIds = (url.searchParams.get('untombstone') || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  if (unTombIds.length) {
    const existing = await readDeletedMediaIds()
    const remove = new Set(unTombIds.map(String))
    const kept = existing.filter((id) => !remove.has(String(id)))
    await store().setJSON('config/deleted-media-ids', { ids: kept })
    return new Response(JSON.stringify({ before: existing.length, after: kept.length, restored: unTombIds }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }

  // Admin capability: ?set_topics=<mediaId>:<Topic>|<mediaId>:<Topic>
  // Sets the topic of specific mirror entries (reels or carousels) precisely.
  // The topic must be a known topic (the six reel topics plus Wellness and
  // Lifestyle, or a catalog carousel topic). Entries not listed are untouched.
  const setTopicsRaw = url.searchParams.get('set_topics') || ''
  if (setTopicsRaw) {
    const existing = await readIndex()
    const allowed = new Set(['AI', 'Politics', 'Business', 'Finance', 'Technology', 'Science', 'Wellness', 'Lifestyle', 'Culture', 'Health', 'Sports', 'Environment'])
    const changes = []
    const skipped = []
    for (const pair of setTopicsRaw.split('|').map((s) => s.trim()).filter(Boolean)) {
      const at = pair.lastIndexOf(':')
      const id = pair.slice(0, at).trim()
      const topic = pair.slice(at + 1).trim()
      if (at < 0 || !id) { skipped.push({ pair, reason: 'bad-format' }); continue }
      if (!allowed.has(topic)) { skipped.push({ id, topic, reason: 'unknown-topic' }); continue }
      const entry = existing.find((e) => String(e.id) === id || String(e.post?.media_id || '') === id)
      if (!entry) { skipped.push({ id, reason: 'not-found' }); continue }
      if ((entry.topic || '') !== topic) {
        changes.push({ id: entry.id, from: entry.topic || '', to: topic })
        entry.topic = topic
      }
    }
    if (changes.length) await writeIndex(existing)
    return new Response(JSON.stringify({ changed: changes, skipped }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // Admin capability: ?retopic_reels=1 rewrites the topic of every reel in the
  // mirror to one of the allowed reel topics (AI, Politics, Business, Finance,
  // Technology, Science, Wellness, Lifestyle). A reel that already carries one
  // of them keeps it; any other label (Environment, Culture, Health, Sports,
  // empty) is derived from its caption. Carousels are not touched.
  if (url.searchParams.get('retopic_reels') === '1') {
    const existing = await readIndex()
    const [{ reelTopicFromCaption, isReelTopicAllowed }] = await Promise.all([import('./_shared/ig-utils.mjs')])
    const changed = []
    for (const entry of existing) {
      const isReel = entry.media_type === 'VIDEO'
      if (!isReel) continue
      const current = String(entry.topic || '').split(',').map((s) => s.trim()).filter(Boolean)
      const keep = current.find((t) => isReelTopicAllowed(t))
      const next = keep || reelTopicFromCaption(entry.caption_text || '')
      if ((entry.topic || '') !== next) {
        changed.push({ id: entry.id, from: entry.topic || '', to: next })
        entry.topic = next
      }
    }
    if (changed.length) await writeIndex(existing)
    return new Response(JSON.stringify({ reels: existing.filter((e) => e.media_type === 'VIDEO').length, changed }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }

  // Admin capability: ?import_media=1 backfills the posts Instagram's media
  // list no longer exposes (only the newest ~31 are listed; older ones return
  // "not found" and cannot be downloaded). Instead of downloading, it builds
  // the mirror entry from a direct media lookup: id, caption, permalink,
  // timestamp and media_type are still served for every post the account
  // owns. The cover is Instagram's own permalink and the listing's media URL
  // is kept for reels. `ids=<id1,id2>` names the posts to import; repeat until
  // `remaining` is empty.
  if (url.searchParams.get('import_media') === '1') {
    const token = await getIgToken()
    const userId = env('IG_USER_ID')
    if (!token || !userId) return new Response(JSON.stringify({ error: 'Instagram token/account not configured.' }), { status: 500, headers: { 'content-type': 'application/json' } })
    const maxMs = Number(url.searchParams.get('maxMs')) || 6000
    const startedAt = Date.now()
    const existing = await readIndex()
    const have = new Set(existing.map((e) => String(e.id)))
    const candidates = [...new Set((url.searchParams.get('ids') || '').split(',').map((s) => s.trim()).filter(Boolean))]
    const added = []
    const failed = []
    const remaining = []
    for (const id of candidates) {
      if (Date.now() - startedAt > maxMs) { remaining.push(id); continue }
      if (have.has(id)) continue
      try {
        const details = await fetchIgMedia(id, token)
        if (!details || details.error || !String(details.id || '') || String(details.id) !== id) { failed.push({ id, error: 'not reachable' }); continue }
        details.caption = details.caption || ''
        const entry = await importMediaEntryPublic(details, userId)
        existing.push(entry)
        have.add(id)
        added.push(id)
      } catch (error) {
        failed.push({ id, error: String((error && error.message) || error) })
      }
    }
    if (added.length) {
      existing.sort((a, b) => (Date.parse(b.timestamp || '') || 0) - (Date.parse(a.timestamp || '') || 0))
      await writeIndex(existing)
    }
    return new Response(JSON.stringify({ added, failed, remaining, total: existing.length }), { status: 200, headers: { 'content-type': 'application/json' } })
  }

  // Admin capability: ?prune_ids=<id1,id2> tombstones specific media ids and
  // removes their mirror entries/blobs. For posts that predate the mirror or
  // that must come down without deleting them on Instagram.
  const pruneIds = (url.searchParams.get('prune_ids') || '')
    .split(',').map((s) => s.trim()).filter(Boolean)
  if (pruneIds.length) {
    const existing = await readIndex()
    const removed = []
    const keep = []
    for (const entry of existing) {
      if (pruneIds.includes(String(entry.id))) {
        try { await deleteCarouselBlobs(entry) } catch { /* orphan blob is harmless */ }
        removed.push(entry.id)
      } else keep.push(entry)
    }
    if (removed.length) await writeIndex(keep)
    await addDeletedMediaIds(pruneIds, 'removed by operator')
    return new Response(JSON.stringify({ removed_from_index: removed, tombstoned: pruneIds }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }

  // Admin capability: ?reset=1 wipes the mirror (index + downloaded media) so
  // the next sync re-imports exactly what is on Instagram right now. Tombstones
  // for posts that are STILL on Instagram are dropped too — a leftover one
  // would keep a live post off the site. `ids=<media_id,...>` (or the
  // IG_REMOVED_MEDIA_IDS environment variable) additionally tombstones those
  // posts first. `token=reset` drops a stale stored access token (one left over
  // from an older token) so IG_ACCESS_TOKEN is used again.
  if (url.searchParams.get('reset') === '1') {
    if (url.searchParams.get('token_reset') === '1') {
      await store().delete('config/ig-token').catch(() => {})
    }
    const pruneIds = [...(url.searchParams.get('ids') || '').split(','), ...env('IG_REMOVED_MEDIA_IDS').split(',')]
      .map((s) => s.trim()).filter(Boolean)
    if (pruneIds.length) await addDeletedMediaIds(pruneIds, 'article removed')

    // Keep only tombstones that still refer to live Instagram media and were
    // recorded after that post was published.
    const tombstones = await readDeletedMediaIds()
    const kept = []
    for (const record of tombstones) {
      if (pruneIds.includes(record.id)) { kept.push(record); continue }
    }
    const token = await getIgToken()
    const userId = env('IG_USER_ID')
    const fresh = []
    if (token && userId && kept.length) {
      const pages = []
      let after = ''
      for (;;) {
        const params = new URLSearchParams({ fields: 'id,timestamp', limit: '50', access_token: token })
        if (after) params.set('after', after)
        const page = await fetch(`https://graph.instagram.com/${userId}/media?${params}`).then((r) => r.json()).catch(() => ({}))
        if (page.error || !Array.isArray(page.data)) break
        pages.push(...page.data)
        after = page.paging?.cursors?.after || ''
        if (!after || page.data.length < 50) break
      }
      const live = new Map(pages.map((item) => [String(item.id), Date.parse(item.timestamp) || 0]))
      for (const record of kept) {
        const postedAt = live.get(record.id)
        // Drop tombstones for posts that are gone from Instagram (nothing to
        // re-import) and tombstones older than the post they claim to delete.
        if (postedAt === undefined) continue
        if (record.at && postedAt && postedAt > record.at) continue
        fresh.push(record)
      }
    }
    await writeDeletedMediaIds(fresh)

    const index = await readIndex()
    for (const entry of index) {
      try { await deleteCarouselBlobs(entry) } catch { /* orphan blobs are harmless */ }
    }
    await writeIndex([])
    return new Response(JSON.stringify({ reset: true, removed_entries: index.length, tombstones_kept: fresh.length, tombstones: fresh.map((r) => r.id) }), {
      status: 200, headers: { 'content-type': 'application/json' },
    })
  }

  // URL-invoked (synchronous) functions are killed after ~10s, so give the
  // manual trigger a tight budget — each call imports a few posts, and the
  // 5-minute schedule finishes the rest. Call it repeatedly to backfill fast.
  const result = await runSync({ maxMs: 7000, force: url.searchParams.get('force') === '1' })
  return new Response(JSON.stringify(result.body), { status: result.status, headers: { 'content-type': 'application/json' } })
}