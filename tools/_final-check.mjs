import fs from 'node:fs'
import { config } from 'dotenv'
config({ path: '.env.local', quiet: true })
const site = 'https://echoshifters.com'
const token = fs.readFileSync('.ig-sync-token', 'utf8').trim()
const dump = await (await fetch(`${site}/.netlify/functions/ig-sync-manual?token=${token}&dump=1`)).json()
const info = await (await fetch(`${site}/.netlify/functions/ig-sync-manual?token=${token}&ig_debug=1`)).json()
const igTok = process.env.IG_ACCESS_TOKEN
const listed = []
let after = ''
for (; ;) {
  const params = new URLSearchParams({ fields: 'id,timestamp,media_type', limit: '50', access_token: igTok })
  if (after) params.set('after', after)
  const page = await (await fetch(`https://graph.instagram.com/${info.userId}/media?${params}`)).json()
  if (page.error) { console.log('listing error', page.error); break }
  listed.push(...(page.data || []))
  after = page.paging?.cursors?.after || ''
  if (!after || page.data.length < 50) break
}
const j = JSON.parse(fs.readFileSync('public/carousels/index.json', 'utf8').replace(/^\uFEFF/, ''))
const siteIds = j.carousels.map((c) => String(c.post?.media_id || c.id))
const mirrorIds = dump.index.map((c) => String(c.id))
const listedIds = listed.map((x) => String(x.id))
const lines = []
lines.push(`instagram media_count: ${info.me?.media_count} | media list returns: ${listedIds.length}`)
lines.push(`mirror: ${mirrorIds.length} | site: ${siteIds.length}`)
lines.push(`mirror - listed: ${mirrorIds.filter((i) => !listedIds.includes(i)).join(', ')}`)
lines.push(`listed - mirror: ${listedIds.filter((i) => !mirrorIds.includes(i)).join(', ')}`)
lines.push(`site - mirror: ${siteIds.filter((i) => !mirrorIds.includes(i)).join(', ')}`)
lines.push(`mirror - site: ${mirrorIds.filter((i) => !siteIds.includes(i)).join(', ')}`)
const notOnIg = []
for (const id of mirrorIds) {
  if (listedIds.includes(id)) continue
  const r = await (await fetch(`https://graph.instagram.com/${id}?fields=id,timestamp&access_token=${igTok}`)).json()
  notOnIg.push(`${id} -> ${r.error ? 'GONE: ' + r.error.message.slice(0, 60) : 'exists ' + r.timestamp}`)
}
lines.push(`mirror ids not in listing, checked one by one:\n  ${notOnIg.join('\n  ')}`)
fs.writeFileSync(process.env.TEMP + '/final-check.txt', lines.join('\n'))
console.log('written')
