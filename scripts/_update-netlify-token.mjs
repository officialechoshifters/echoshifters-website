// Updates IG_ACCESS_TOKEN in Netlify with the token from .env.local, then checks
// it against Instagram. Never prints the token itself.
import { readFileSync, existsSync } from 'node:fs'

const netlifyToken = readFileSync('.netlify-token', 'utf8').trim()
const siteId = '1a06a770-7710-4808-ad2a-1d3e6a3612a7'
const accountId = '6aaff5cf2d703b72c9f78648'
const headers = { Authorization: `Bearer ${netlifyToken}`, 'Content-Type': 'application/json' }

const env = {}
if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim()
  }
}
const igToken = env.IG_ACCESS_TOKEN
if (!igToken) {
  console.error('IG_ACCESS_TOKEN missing from .env.local')
  process.exit(1)
}

const list = await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env?site_id=${siteId}`, { headers })
const vars = await list.json()
if (!Array.isArray(vars)) {
  console.error('Could not list env vars:', JSON.stringify(vars).slice(0, 300))
  process.exit(1)
}

const updates = [{ key: 'IG_ACCESS_TOKEN', values: [{ value: igToken, context: 'all' }] }]
// Stamp when the env token was set so the functions can tell a freshly renewed
// env token apart from an older token still stored in Blobs.
updates.push({ key: 'IG_ACCESS_TOKEN_SET_AT', values: [{ value: new Date().toISOString(), context: 'all' }] })
for (const key of ['IG_USER_ID', 'IG_SYNC_TOKEN']) {
  const existing = vars.find((v) => v.key === key)
  const value = env[key] || existing?.values?.[0]?.value
  if (value && (!existing || existing.values?.[0]?.value !== value)) updates.push({ key, values: [{ value, context: 'all' }] })
}

for (const update of updates) {
  const exists = vars.some((v) => v.key === update.key)
  const response = exists
    ? await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env/${update.key}?site_id=${siteId}`, { method: 'PUT', headers, body: JSON.stringify(update) })
    : await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env?site_id=${siteId}`, { method: 'POST', headers, body: JSON.stringify([update]) })
  console.log(`${update.key}: ${response.ok ? (exists ? 'updated' : 'created') : `FAILED ${response.status}`}`)
  if (!response.ok) process.exitCode = 1
}

// Does the token actually work?
const me = await fetch(`https://graph.instagram.com/me?fields=id,user_id,username,media_count&access_token=${encodeURIComponent(igToken)}`).then((r) => r.json())
if (me.error) {
  console.error('Token check failed:', me.error.message)
  process.exitCode = 2
} else {
  console.log(`Token valid · @${me.username} · media_count ${me.media_count} · user_id ${me.user_id || me.id}`)
}
