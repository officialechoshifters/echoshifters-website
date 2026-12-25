// Scheduled trigger for the YouTube Reels queue.
//
// Netlify scheduled functions are killed after ~30s, which is too short to
// download a Reel and upload it to YouTube. This function therefore only
// triggers the background worker, which gets up to 15 minutes.

import { readYouTubeSettings } from './_shared/youtube-publish.mjs'

// Every 5 minutes so a due upload lands close to its 30-minute slot; the
// worker itself enforces the 30-minute spacing.
export const config = { schedule: '*/5 * * * *' }

async function triggerWorker() {
  const base = process.env.URL || 'https://echoshifters.com'
  const response = await fetch(`${base}/.netlify/functions/youtube-publish-background`, {
    method: 'POST',
    headers: { 'x-youtube-worker-trigger': process.env.IG_SYNC_TOKEN || '' },
  })
  return response.status
}

export default async (req) => {
  try {
    const body = await req.json()
    if (!body || typeof body.next_run !== 'string') return new Response('This function only runs on its schedule.', { status: 403 })
  } catch {
    return new Response('This function only runs on its schedule.', { status: 403 })
  }

  const settings = await readYouTubeSettings().catch(() => ({ autoPublish: false }))
  if (!settings.autoPublish) {
    return new Response(JSON.stringify({ ok: true, skipped: 'automatic-publishing-disabled' }), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  }

  // Fire the background worker. Background functions acknowledge immediately
  // and continue running past the scheduled function's timeout.
  let workerStatus = 0
  try {
    workerStatus = await triggerWorker()
  } catch (error) {
    console.error(`[youtube-publish-scheduled] failed to trigger worker: ${String((error && error.message) || error)}`)
  }
  return new Response(JSON.stringify({ ok: workerStatus >= 200 && workerStatus < 300, triggered: workerStatus }), {
    status: 200,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}
