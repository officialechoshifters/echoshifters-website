// Checks whether the token in .env.local can read the account id in IG_USER_ID,
// which is the account the sync queries. The token's own account id is also
// printed so a mismatch is obvious.
import { readFileSync } from 'node:fs'

const env = {}
for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
  if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim()
}
const token = env.IG_ACCESS_TOKEN
const userId = env.IG_USER_ID
const q = async (path) => {
  const r = await fetch(`https://graph.instagram.com/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`)
  return { status: r.status, data: await r.json().catch(() => ({})) }
}

const me = await q('me?fields=id,user_id,username,media_count')
console.log('token account:', JSON.stringify(me.data))

for (const id of [...new Set([String(me.data.user_id || ''), String(me.data.id), String(userId)])].filter(Boolean)) {
  const media = await q(`${id}/media?fields=id,media_type,timestamp&limit=3`)
  console.log(`\nIG_USER_ID candidate ${id}: HTTP ${media.status}`, media.data.error ? JSON.stringify(media.data.error).slice(0, 240) : `first posts: ${JSON.stringify(media.data.data)}`)
}
