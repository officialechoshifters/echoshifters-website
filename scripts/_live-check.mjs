// Confirms the live homepage bundle is the build in dist/ and reports what the
// journal contains right now (mirror + authored articles).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const localHtml = readFileSync(join(process.cwd(), 'dist', 'index.html'), 'utf8')
const distAsset = (localHtml.match(/assets\/index-[^"]+\.js/) || [])[0]
const localJs = readFileSync(join(process.cwd(), 'dist', distAsset), 'utf8')
console.log('dist bundle:', distAsset)
console.log('  paused-reels code:', localJs.includes('cover-play-badge') && localJs.includes('data-reel'))

for (let i = 0; i < 20; i++) {
  const html = await (await fetch('https://echoshifters.com/')).text()
  const liveAsset = (html.match(/assets\/index-[^"]+\.js/) || [])[0]
  if (liveAsset === distAsset) {
    console.log('live bundle:', liveAsset, '· matches dist: true')
    break
  }
  if (i === 0) console.log('live still on', liveAsset, '— waiting for deploy…')
  await new Promise((r) => setTimeout(r, 8000))
}

const feed = await fetch('https://echoshifters.com/content/media/index.json')
console.log('signed-out feed:', feed.status)
