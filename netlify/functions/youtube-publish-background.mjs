// Background YouTube upload worker.
//
// Scheduled functions are limited to ~30 seconds on Netlify, which is not
// enough to download an Instagram Reel and upload it to YouTube. This function
// runs in background mode (up to 15 minutes) and processes the persistent
// queue. It is triggered by the scheduled safety net or the admin API with the
// shared worker secret, never directly from the browser.

import { env } from './_shared/youtube-auth.mjs'
import { processYouTubeQueue } from './_shared/youtube-publish.mjs'

export const config = { background: true }

function authorized(request) {
  const secret = env('IG_SYNC_TOKEN')
  if (!secret) return false
  const header = request.headers.get('x-youtube-worker-trigger') || ''
  const auth = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '')
  return header === secret || auth === secret
}

export default async (request) => {
  if (!authorized(request)) return new Response('Unauthorized', { status: 401 })
  const result = await processYouTubeQueue({ maxMs: 13 * 60 * 1000 })
  console.log(`[youtube-publish-background] processed=${result.processed?.length || 0} failed=${result.failed?.length || 0} remaining=${result.remaining || 0}${result.skipped ? ` skipped=${result.skipped}` : ''}`)
  return new Response(JSON.stringify(result), { status: 200, headers: { 'content-type': 'application/json' } })
}
