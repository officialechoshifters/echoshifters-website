// Background YouTube upload worker.
//
// Scheduled functions are limited to ~30 seconds on Netlify, which is not
// enough to download an Instagram Reel and upload it to YouTube. This function
// runs in background mode (up to 15 minutes) and processes the persistent
// queue. It is triggered by the scheduled safety net or the admin API with the
// shared worker secret, never directly from the browser.

import { env, youtubeStore } from './_shared/youtube-auth.mjs'
import { processYouTubeQueue } from './_shared/youtube-publish.mjs'

const LAST_RUN_KEY = 'youtube/worker-last-run'
async function recordRun(entry) {
  try { await youtubeStore().setJSON(LAST_RUN_KEY, { ...entry, at: new Date().toISOString() }) } catch (error) { console.error(`[youtube-publish-background] could not record run: ${String(error?.message || error)}`) }
}

export const config = { background: true }

function authorized(request) {
  const secret = env('IG_SYNC_TOKEN')
  if (!secret) return false
  const header = request.headers.get('x-youtube-worker-trigger') || ''
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  return header === secret || auth === secret
}

export default async (request) => {
  const authOk = authorized(request)
  await recordRun({ stage: 'start', auth: authOk, method: request.method })
  if (!authOk) return new Response('Unauthorized', { status: 401 })
  // A manual "post this reel now" request names the reel to upload; it is
  // processed immediately (no 30-minute spacing) instead of the queue head.
  const targetId = String(request.headers.get('x-youtube-target') || '').trim()
  try {
    const result = await processYouTubeQueue({ maxMs: 13 * 60 * 1000, ...(targetId ? { targetId } : {}) })
    await recordRun({ stage: 'done', auth: true, target: targetId || '', processed: result.processed?.length || 0, failed: result.failed?.length || 0, remaining: result.remaining || 0, skipped: result.skipped || '' })
    console.log(`[youtube-publish-background] processed=${result.processed?.length || 0} failed=${result.failed?.length || 0} remaining=${result.remaining || 0}${result.skipped ? ` skipped=${result.skipped}` : ''}`)
    return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
  } catch (error) {
    const message = String((error && error.message) || error)
    await recordRun({ stage: 'error', auth: true, error: message })
    console.error(`[youtube-publish-background] ERROR: ${message}`)
    return new Response('Background worker error', { status: 500 })
  }
}
