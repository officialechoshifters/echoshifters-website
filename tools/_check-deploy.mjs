const h = await (await fetch('https://echoshifters.com/')).text()
const ref = (h.match(/assets\/index[^"]+\.js/) || [])[0]
const t = await (await fetch('https://echoshifters.com/' + ref)).text()
console.log('bundle:', ref, 'len', t.length)
// The guard regex in source: /instagram\.com\/(reel|reels|p|tv)\/[^/]+\/media\/?($|\?)/i
for (const needle of ['reels|p|tv', 'reel|reels', 'reel|p', 'instagram.com', 'media\\/?']) {
    const i = t.indexOf(needle)
    console.log(JSON.stringify(needle), '->', i >= 0 ? 'FOUND @' + i : 'no')
    if (i >= 0 && needle.includes('reel')) console.log('   ', t.slice(Math.max(0, i - 80), i + 100))
}
