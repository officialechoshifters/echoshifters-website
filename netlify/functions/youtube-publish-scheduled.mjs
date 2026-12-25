// Scheduled safety net for the YouTube Reels queue.
//
// The existing Instagram sync queues eligible Reels using the media listing it
// already fetched. This separate pass retries queued/failed records after
// transient failures without adding another Instagram listing call.

import { processYouTubeQueue } from './_shared/youtube-publish.mjs'

export const config = { schedule: '*/15 * * * *' }

export default async (req) => {
  try {
    const body = await req.json()
    if (!body || typeof body.next_run !== 'string') return new Response('This function only runs on its schedule.', { status: 403 })
  } catch {
    return new Response('This function only runs on its schedule.', { status: 403 })
  }

  const result = await processYouTubeQueue({ maxMs: 20000 })
  return new Response(JSON.stringify(result), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}
