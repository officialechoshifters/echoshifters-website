// Verifies the live deployment serves the reel-capable bundle.
const home = await fetch('https://echoshifters.com/')
const html = await home.text()
const match = html.match(/assets\/index-[^"]+\.js/)
console.log('homepage:', home.status)
if (match) {
  const js = await (await fetch(`https://echoshifters.com/${match[0]}`)).text()
  console.log('bundle:', match[0])
  console.log('video renderer present:', js.includes('data-insta'))
  console.log('reel label present:', js.includes('1 reel'))
}
const feed = await fetch('https://echoshifters.com/content/media/index.json')
console.log('signed-out feed:', feed.status)
