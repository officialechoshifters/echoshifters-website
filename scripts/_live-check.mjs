// Confirms the bundle the live site serves is the one in dist/ and contains the
// reel player code.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const localHtml = readFileSync(join(process.cwd(), 'dist', 'index.html'), 'utf8')
const localAsset = (localHtml.match(/assets\/index-[^"]+\.js/) || [])[0]
const localJs = readFileSync(join(process.cwd(), 'dist', localAsset), 'utf8')
console.log('dist bundle:', localAsset)
console.log('dist has reel player:', localJs.includes('reel-controls'), '| audio helper:', localJs.includes('data-reel'))

for (let i = 0; i < 20; i++) {
  const html = await (await fetch('https://echoshifters.com/')).text()
  const liveAsset = (html.match(/assets\/index-[^"]+\.js/) || [])[0]
  if (liveAsset === localAsset) {
    console.log('live bundle:', liveAsset, '· matches dist: true')
    process.exit(0)
  }
  if (i === 0) console.log('live still on', liveAsset, '— waiting for deploy…')
  await new Promise((r) => setTimeout(r, 8000))
}
console.log('live bundle did not switch to the dist build in time')
