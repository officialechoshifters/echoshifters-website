// Live check after a deploy: mirror state, homepage, and the deployed bundle.
import { readFileSync } from 'node:fs'

const syncToken = readFileSync('.ig-sync-token', 'utf8').trim()
const call = async (q) => (await fetch(`https://echoshifters.com/.netlify/functions/ig-sync-manual?${q}&token=${encodeURIComponent(syncToken)}`)).json()

const dump = await call('dump=1')
console.log('mirror entries:', (dump.index || []).length, '· tombstones:', (dump.tombstones || []).length)

const home = await fetch('https://echoshifters.com/')
const html = await home.text()
console.log('homepage:', home.status, `${html.length} bytes`)
const asset = (html.match(/assets\/index-[^"]+\.js/) || [])[0]
if (asset) {
  const bundle = await fetch(`https://echoshifters.com/${asset}`)
  const code = await bundle.text()
  console.log('bundle:', asset, bundle.status, '· static index shipped:', code.includes('"carousels":[]'))
}
