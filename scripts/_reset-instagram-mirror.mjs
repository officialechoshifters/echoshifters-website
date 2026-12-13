// Resets the live Instagram mirror (Netlify Blobs) so exactly the posts that
// are on the account RIGHT NOW are imported again from scratch.
//
// 1. mirrors the local removal of hand-published article posts into the
//    tombstones, so the sync never re-publishes articles that were removed;
// 2. wipes the mirror index and its downloaded media (via the admin endpoint);
// 3. runs the sync repeatedly until every current post is imported.
//
// Requires a valid Instagram token on the server. If the token is expired the
// script stops after the reset and says so.
import { readFileSync } from 'node:fs'

const syncToken = readFileSync('.ig-sync-token', 'utf8').trim()
const site = process.env.ECHO_SITE || 'https://echoshifters.com'
const endpoint = `${site}/.netlify/functions/ig-sync-manual`
const removed = JSON.parse(readFileSync('scripts/_removed-instagram-media-ids.json', 'utf8'))
const removedMediaIds = removed.map((r) => String(r.media_id)).filter(Boolean)

const call = async (query) => {
  const response = await fetch(`${endpoint}?${query}&token=${encodeURIComponent(syncToken)}`)
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) }
  } catch {
    return { status: response.status, body: text }
  }
}

console.log('1. Tombstoning the removed article posts…', removedMediaIds.length)
const prune = await call(`prune_ids=${removedMediaIds.join(',')}`)
console.log('   ', prune.status, JSON.stringify(prune.body).slice(0, 200))

console.log('2. Wiping the Instagram mirror…')
const reset = await call('reset=1')
console.log('   ', reset.status, JSON.stringify(reset.body).slice(0, 300))

console.log('3. Importing current posts…')
for (let round = 1; round <= 12; round++) {
  const result = await call('')
  if (result.status !== 200) {
    console.log('    sync failed:', result.status, JSON.stringify(result.body).slice(0, 400))
    break
  }
  const { synced, total, added, pruned, failed } = result.body
  console.log(`    round ${round}: added ${synced}, now ${total}${pruned?.length ? `, pruned ${pruned.length}` : ''}${failed?.length ? `, failed ${failed.length}` : ''}`)
  if (failed?.length) console.log('    failures:', JSON.stringify(failed).slice(0, 1500))
  if (!synced && !pruned?.length) break
}

const dump = await call('dump=1')
const index = Array.isArray(dump.body?.index) ? dump.body.index : []
console.log(`4. Mirror now holds ${index.length} post(s):`)
for (const entry of index) {
  const types = (entry.slides || []).map((s) => s.kind).join(',')
  console.log(`    ${entry.id}  ${entry.timestamp}  slides=${(entry.slides || []).length} [${types}]  ${entry.permalink}`)
}
