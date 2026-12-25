// Offline authorization and admin API tests for YouTube admin controls.
// Run: node scripts/test-youtube-admin.mjs

import { register } from 'node:module'
import { pathToFileURL } from 'node:url'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mockDir = await mkdtemp(join(tmpdir(), 'youtube-admin-test-'))
const mockPath = join(mockDir, 'blobs.mjs')
await writeFile(
  mockPath,
  `const mem = new Map()
export function getStore() {
  return {
    get: async (k, o) => { const v = mem.get(k); return v === undefined ? null : o?.type === 'json' ? JSON.parse(v) : v },
    setJSON: async (k, v) => { mem.set(k, JSON.stringify(v)) },
    list: async ({ prefix = '' } = {}) => ({ blobs: [...mem.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }),
    delete: async (k) => { mem.delete(k) },
  }
}
export default {}
`
)
const loaderPath = join(mockDir, 'loader.mjs')
await writeFile(loaderPath, `const mockUrl = ${JSON.stringify(pathToFileURL(mockPath).href)}
export async function resolve(specifier, context, next) {
  if (specifier === '@netlify/blobs') return { url: mockUrl, shortCircuit: true }
  return next(specifier, context)
}
`)
register(pathToFileURL(loaderPath))
process.env.IG_SYNC_TOKEN = 'test-admin-token'

const { default: admin } = await import('../netlify/functions/youtube-admin.mjs')

const results = []
const check = (name, ok) => { results.push([name, Boolean(ok)]); console.log(ok ? 'PASS' : 'FAIL', '-', name) }
const request = (method, body, token = 'test-admin-token') => new Request('https://echoshifters.com/.netlify/functions/youtube-admin', {
  method,
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
})

const anonymous = await admin(request('GET', null, ''))
check('admin API rejects unauthenticated requests', anonymous.status === 401)
const wrongToken = await admin(request('GET', null, 'wrong-token'))
check('admin API rejects wrong operator token', wrongToken.status === 401)

const initial = await admin(request('GET'))
const initialBody = await initial.json()
check('admin status reports disconnected and disabled', initial.status === 200 && initialBody.ok === true && initialBody.connection.connected === false && initialBody.publishing_enabled === false)

const enabled = await admin(request('POST', { action: 'set-auto-publish', enabled: true }))
const enabledBody = await enabled.json()
check('admin can enable automatic publishing', enabled.status === 200 && enabledBody.publishing_enabled === true)
const status = await admin(request('GET'))
const statusBody = await status.json()
check('admin status reflects enabled publishing', statusBody.publishing_enabled === true)
const disabled = await admin(request('POST', { action: 'set-auto-publish', enabled: false }))
const disabledBody = await disabled.json()
check('admin can disable automatic publishing', disabled.status === 200 && disabledBody.publishing_enabled === false)
const missing = await admin(request('POST', { action: 'retry' }))
check('retry requires a media id', missing.status === 400)

const failed = results.filter(([, ok]) => !ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
if (failed.length) process.exit(1)
