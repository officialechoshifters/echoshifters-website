// Imports every current Instagram post by calling the manual sync repeatedly
// (each call has a ~7s server budget) until nothing new is added, then prints
// exactly what the journal now holds.
import { readFileSync } from 'node:fs'

const syncToken = readFileSync('.ig-sync-token', 'utf8').trim()
const endpoint = 'https://echoshifters.com/.netlify/functions/ig-sync-manual'
const call = async (query = '') => {
  const response = await fetch(`${endpoint}?${query}&token=${encodeURIComponent(syncToken)}`)
  const text = await response.text()
  let body
  try { body = JSON.parse(text) } catch { body = text }
  return { status: response.status, body }
}

for (let round = 1; round <= 40; round++) {
  const { status, body } = await call('')
  if (status !== 200) {
    console.log(`round ${round}: FAILED ${status}`, JSON.stringify(body).slice(0, 600))
    break
  }
  console.log(`round ${round}: added ${body.synced} · total ${body.total} · scanned ${body.media_scanned} · instagram ${body.instagram_media_count} · skipped reels ${body.skipped_videos}`)
  if (body.failed?.length) console.log('  failures:', JSON.stringify(body.failed).slice(0, 800))
  if (body.warning) console.log('  warning:', body.warning)
  if (!body.synced) break
}

const dump = await call('dump=1')
const index = Array.isArray(dump.body?.index) ? dump.body.index : []
console.log(`\nJournal now holds ${index.length} article(s):`)
for (const entry of index) {
  const title = (entry.slides?.[0]?.text || entry.caption_text || '').split('\n')[0].slice(0, 64)
  console.log(`  ${entry.timestamp?.slice(0, 10)}  ${entry.media_type.padEnd(14)} slides=${(entry.slides || []).length}  ${title}`)
}
const videos = index.filter((e) => e.media_type === 'VIDEO')
console.log(`\nvideo entries in mirror: ${videos.length}`)
