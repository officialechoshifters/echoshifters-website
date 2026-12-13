// Validates the Instagram token and lists what the sync can see right now.
// Run after renewing the token (locally in .env.local) or any time posts seem
// to be missing. Prints no token, only the account and the media it returns.
import { readFileSync, existsSync } from 'node:fs'

function loadEnv(file) {
  const env = {}
  if (!existsSync(file)) return env
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '')
  }
  return env
}

async function main() {
  const env = loadEnv('.env.local')
  const userId = env.IG_USER_ID
  const token = env.IG_ACCESS_TOKEN
  if (!token || !userId) {
    console.error('IG_ACCESS_TOKEN / IG_USER_ID missing from .env.local')
    return 1
  }

  const get = async (path) => {
    const r = await fetch(`https://graph.instagram.com/${path}${path.includes('?') ? '&' : '?'}access_token=${encodeURIComponent(token)}`)
    return { status: r.status, data: await r.json().catch(() => ({})) }
  }

  const me = await get('me?fields=id,user_id,username,media_count')
  if (me.data.error) {
    console.error('Token is NOT valid:', me.data.error.message)
    console.error('Renew it: Meta dashboard → Instagram → API setup with Instagram business login → Generate token,')
    console.error('exchange it for a long-lived token, then update IG_ACCESS_TOKEN in Netlify (and .env.local).')
    return 2
  }

  console.log(`Token OK · @${me.data.username} · app id ${me.data.id} · user_id ${me.data.user_id || '(not returned)'} · media_count ${me.data.media_count}`)
  if (me.data.user_id && String(me.data.user_id) !== String(userId)) {
    console.log(`NOTE: IG_USER_ID is ${userId} but the account reports user_id ${me.data.user_id}.`)
  }
  if (me.data.id && String(me.data.id) !== String(userId)) {
    console.log(`NOTE: IG_USER_ID is ${userId} but /me returns id ${me.data.id}. If the sync queries the wrong id, posts are missed.`)
  }

  const media = await get(`${userId}/media?fields=id,timestamp,media_type,caption&limit=50`)
  if (media.data.error) {
    console.error('Media list error:', media.data.error.message)
    return 3
  }

  const list = media.data.data || []
  console.log(`\nMedia list returns ${list.length} post(s) (account reports ${me.data.media_count}):`)
  for (const item of list) {
    const firstLine = String(item.caption || '').split('\n')[0].slice(0, 60)
    console.log(`  ${item.timestamp}  ${String(item.media_type).padEnd(14)} ${item.id}  ${firstLine}`)
  }
  if (Number(me.data.media_count) > list.length) {
    console.log(`\n${Number(me.data.media_count) - list.length} post(s) are not exposed by the media list — the API cannot import those.`)
  }
  return 0
}

process.exitCode = await main()
