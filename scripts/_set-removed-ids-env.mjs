// One-off: stores the media ids of the removed hand-published articles as the
// Netlify environment variable IG_REMOVED_MEDIA_IDS (used by the mirror reset).
import { readFileSync } from 'node:fs'

const netlifyToken = readFileSync('.netlify-token', 'utf8').trim()
const siteId = '1a06a770-7710-4808-ad2a-1d3e6a3612a7'
const accountId = '6aaff5cf2d703b72c9f78648'
const removedIds = JSON.parse(readFileSync('scripts/_removed-instagram-media-ids.json', 'utf8'))
  .map((r) => String(r.media_id)).filter(Boolean).join(',')
const headers = { Authorization: `Bearer ${netlifyToken}`, 'Content-Type': 'application/json' }

const list = await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env?site_id=${siteId}`, { headers })
const vars = await list.json()
if (!Array.isArray(vars)) {
  console.error('Could not list env vars:', JSON.stringify(vars).slice(0, 300))
  process.exit(1)
}

const existing = vars.find((v) => v.key === 'IG_REMOVED_MEDIA_IDS')
const body = { key: 'IG_REMOVED_MEDIA_IDS', values: [{ value: removedIds, context: 'all' }] }

const response = existing
  ? await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env/IG_REMOVED_MEDIA_IDS?site_id=${siteId}`, { method: 'PUT', headers, body: JSON.stringify(body) })
  : await fetch(`https://api.netlify.com/api/v1/accounts/${accountId}/env?site_id=${siteId}`, { method: 'POST', headers, body: JSON.stringify([body]) })

const text = await response.text()
console.log(response.ok ? `IG_REMOVED_MEDIA_IDS ${existing ? 'updated' : 'created'} (${removedIds.split(',').length} ids)` : `failed ${response.status}: ${text.slice(0, 400)}`)
if (!response.ok) process.exitCode = 1
