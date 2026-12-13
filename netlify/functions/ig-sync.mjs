// Runs the Instagram -> Blobs sync on a schedule.
//
// Instagram webhooks are wired too (see ig-webhook.mjs), but they can be
// delayed or missed, so polling every 5 minutes stays as the safety net. New
// posts appear on the site within 5 minutes even if no webhook arrives. The
// function log shows every problem (expired token, failed imports, a media
// list that is shorter than the account's real post count).
//
// Can be triggered manually from the Netlify UI (Functions page -> "Run now"),
// or call the separate ig-sync-manual endpoint for token-authenticated runs.

import { runSync } from './_shared/ig-sync-core.mjs'

export const config = { schedule: '*/5 * * * *' }

export default async (req) => {
  // Scheduled invocations POST a JSON body containing `next_run`.
  try {
    const body = await req.json()
    if (!body || typeof body.next_run !== 'string') return new Response('This function only runs on its schedule.', { status: 403 })
  } catch {
    return new Response('This function only runs on its schedule.', { status: 403 })
  }

  // Scheduled functions are killed at 30s; leave headroom for the index write.
  const result = await runSync({ maxMs: 25000 })
  // The function log is where a broken integration shows up. Never fail silently.
  if (!result.ok) {
    console.error(`[ig-sync] FAILED: ${JSON.stringify(result.body)}`)
  } else {
    const body = result.body
    console.log(`[ig-sync] added=${body.synced} total=${body.total} scanned=${body.media_scanned} instagram=${body.instagram_media_count} pruned=${body.pruned.length}`)
    if (body.failed.length) console.error(`[ig-sync] ${body.failed.length} post(s) failed to import: ${JSON.stringify(body.failed)}`)
    if (body.refused_tombstones.length) console.warn(`[ig-sync] tombstones hiding live posts: ${JSON.stringify(body.refused_tombstones)} — run ig-sync-manual?force=1`)
    if (body.warning) console.warn(`[ig-sync] ${body.warning}`)
  }
  return new Response(JSON.stringify(result.body), { status: result.status, headers: { 'content-type': 'application/json' } })
}
