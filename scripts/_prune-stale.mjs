// Removes mirror entries that do NOT belong to the configured account's live
// media list. Used once to clean up an account switch (see tombstone note).
import { readFileSync } from 'node:fs'
const token = readFileSync('.ig-sync-token', 'utf8').trim()
const site = 'https://echoshifters.com'
const IG_USER_ID = '17841425408433992'
const IG_TOKEN = process.env.NEW_IG_TOKEN

const live = new Set()
let after = ''
for (; ;) {
  const params = new URLSearchParams({ fields: 'id', limit: '50', access_token: IG_TOKEN })
  if (after) params.set('after', after)
  const page = await (await fetch(`https://graph.instagram.com/${IG_USER_ID}/media?${params}`)).json()
  if (page.error) { console.error(page.error.message); process.exit(1) }
  for (const item of page.data || []) live.add(String(item.id))
  after = page.paging?.cursors?.after || ''
  if (!after) break
}
console.log('live posts on new account:', [...live])

const dump = await (await fetch(`${site}/.netlify/functions/ig-sync-manual?dump=1&token=${token}`)).json()
const stale = dump.index.map((c) => String(c.id)).filter((id) => !live.has(id))
console.log('stale entries to remove:', stale.length)

if (stale.length) {
  const r = await fetch(`${site}/.netlify/functions/ig-sync-manual?prune_ids=${stale.join(',')}&token=${token}`)
  console.log('prune:', (await r.text()).slice(0, 300))
}

const sync = await (await fetch(`${site}/.netlify/functions/ig-sync-manual?token=${token}`)).json()
console.log('sync:', JSON.stringify({ total: sync.total, synced: sync.synced, failed: sync.failed }))
