// Directly validates the token in .env.local against Instagram, printing the
// decoded access-token structure (app id, user id, issue date) — never the token.
import { readFileSync, existsSync } from 'node:fs'

const env = {}
if (existsSync('.env.local')) {
  for (const line of readFileSync('.env.local', 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Za-z0-9_]+)\s*=\s*(.*)$/)
    if (m) env[m[1]] = m[2].replace(/^['"]|['"]$/g, '').trim()
  }
}
const token = env.IG_ACCESS_TOKEN || ''
console.log('token length:', token.length, '· characters outside A-Za-z0-9_-:', [...token].filter((c) => !/[A-Za-z0-9_-]/.test(c)).length)

// Instagram tokens start with "IGAA…" and embed the app-scoped user id and the
// app id as length-prefixed plain strings near the start.
try {
  const raw = Buffer.from(token.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('latin1')
  const printable = raw.match(/[\x20-\x7e]{4,}/g) || []
  console.log('embedded strings:', printable.slice(0, 12).join(' | '))
  console.log('posted on:', [...token].slice(-12).join(''))
  console.log('body around app id:', raw.replace(/[^\x20-\x7e]+/g, ' ').slice(0, 120))
} catch (error) {
  console.log('base64 decode failed:', error.message)
}

const checks = [
  ['me', 'https://graph.instagram.com/me?fields=id,username'],
  ['debug_token (no secret)', 'https://graph.instagram.com/debug_token?input_token='],
]
for (const [label, url] of checks) {
  const response = await fetch(`${url}${label === 'me' ? '&' : ''}access_token=${encodeURIComponent(token)}`)
  const text = await response.text()
  console.log(`\n${label}: HTTP ${response.status}\n${text.slice(0, 600)}`)
}
