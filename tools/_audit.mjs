import fs from 'node:fs'
import { config } from 'dotenv'
config({ path: '.env.local', quiet: true })
const site = 'https://echoshifters.com'
const sync = fs.readFileSync('.ig-sync-token', 'utf8').trim()
const dump = await (await fetch(`${site}/.netlify/functions/ig-sync-manual?token=${sync}&dump=1`)).json()
const userId = process.env.IG_USER_ID
const token = process.env.IG_ACCESS_TOKEN
const listed = []
let after = ''
for (; ;) {
  const p = new URLSearchParams({ fields: 'id,caption,media_type,timestamp,permalink', limit: '50', access_token: token })
  if (after) p.set('after', after)
  const page = await (await fetch(`https://graph.instagram.com/${userId}/media?${p}`)).json()
  if (page.error) throw new Error(JSON.stringify(page.error))
  listed.push(...(page.data || []))
  after = page.paging?.cursors?.after || ''
  if (!after || page.data.length < 50) break
}
const idx = JSON.parse(fs.readFileSync('public/carousels/index.json', 'utf8').replace(/^\uFEFF/, ''))
const mirror = new Map(dump.index.map((x) => [String(x.id), x]))
const staticByMedia = new Map(idx.carousels.filter((x) => x.post?.media_id).map((x) => [String(x.post.media_id), x]))
const igIds = new Set(listed.map((x) => String(x.id)))
const sitePosts = new Map()
for (const x of idx.carousels) {
  const id = String(x.post?.media_id || (String(x.id).length > 10 ? x.id : ''))
  if (id) sitePosts.set(id, x)
}
console.log('Instagram account', userId, 'listed', listed.length, 'reported media count', dump.index.length ? 'see graph' : 'n/a')
console.log('mirror entries', dump.index.length, 'static articles', idx.carousels.length)
console.log('static-local ids:', idx.carousels.filter(x => !x.post?.media_id).map(x => x.id))
console.log('mirror but not listed (archived/current beyond list):', [...mirror.keys()].filter(id => !igIds.has(id)))
console.log('listed posts missing from mirror:', listed.filter(x => !mirror.has(String(x.id))).map(x => `${x.id} ${x.timestamp} ${x.media_type} ${x.caption?.split('\n')[0]?.slice(0, 60)}`))
console.log('listed posts missing from site:', listed.filter(x => !sitePosts.has(String(x.id))).map(x => `${x.id} ${x.timestamp} ${x.media_type} ${x.caption?.split('\n')[0]?.slice(0, 60)}`))
console.log('static IG entries no longer listed:', [...sitePosts.keys()].filter(id => !igIds.has(id)).map(id => `${id} article=${sitePosts.get(id).id} mirror=${mirror.has(id)}`))
console.log('246192 present:', idx.carousels.some(x => String(x.id) === '246192'))
