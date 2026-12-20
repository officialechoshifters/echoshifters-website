// Headless QA for the reel player.
//
// Serves dist/ over HTTP, drives Edge over the DevTools protocol, opens a fresh
// tab, and runs the harness in scripts/_qa-boot.src.js: it stubs the gated
// endpoints with one reel and one image post, injects a signed-in user, then
// plays, unmutes, seeks and pauses the reel while reporting what happened.
// Screenshots land in _qa-story.png and _qa-feed.png.
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import { join, extname } from 'node:path'
import { spawn } from 'node:child_process'

const root = join(process.cwd(), 'dist')
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.mp4': 'video/mp4', '.json': 'application/json' }

const srv = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  // Virtual pages: built from the real index.html + the QA boot source.
  if (path === '/__qa.html') {
    // The boot script is listed BEFORE the module bundle so it runs first.
    const html = readFileSync(join(root, 'index.html'), 'utf8').replace('<script type="module" crossorigin', '<script src="/__qa-boot.js"></script>\n    <script type="module" crossorigin')
    res.writeHead(200, { 'content-type': 'text/html' }); res.end(html); return
  }
  if (path === '/__qa-boot.js') {
    res.writeHead(200, { 'content-type': 'text/javascript' }); res.end(readFileSync(join(process.cwd(), 'scripts', '_qa-boot.src.js'))); return
  }
  if (path.startsWith('/media/')) {
    // A <video>/<img> element fetches directly (it does not go through
    // window.fetch), so the stubbed media has to be served here.
    const file = join(process.cwd(), 'scripts', '.qa-media', path.endsWith('.mp4') ? 'reel.mp4' : 'still.svg')
    if (!existsSync(file)) { res.writeHead(404); res.end('missing capture'); return }
    const buf = readFileSync(file)
    const headers = { 'content-type': path.endsWith('.mp4') ? 'video/mp4' : 'image/svg+xml', 'accept-ranges': 'bytes' }
    const range = req.headers.range
    if (range && path.endsWith('.mp4')) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      const start = m[1] ? Number(m[1]) : 0
      const end = m[2] ? Number(m[2]) : buf.length - 1
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': String(end - start + 1) })
      res.end(buf.subarray(start, end + 1)); return
    }
    res.writeHead(200, { ...headers, 'content-length': String(buf.length) }); res.end(buf); return
  }
  if (path === '/__qa-media/reel.mp4') {
    // Real reel bytes, with Range support like the live endpoint.
    const file = join(process.cwd(), 'scripts', '.qa-media', 'reel.mp4')
    if (!existsSync(file)) { res.writeHead(404); res.end('capture the reel first'); return }
    const buf = readFileSync(file)
    const range = req.headers.range
    const headers = { 'content-type': 'video/mp4', 'accept-ranges': 'bytes' }
    if (range) {
      const m = /bytes=(\d*)-(\d*)/.exec(range)
      const start = m[1] ? Number(m[1]) : 0
      const end = m[2] ? Number(m[2]) : buf.length - 1
      res.writeHead(206, { ...headers, 'content-range': `bytes ${start}-${end}/${buf.length}`, 'content-length': String(end - start + 1) })
      res.end(buf.subarray(start, end + 1)); return
    }
    res.writeHead(200, { ...headers, 'content-length': String(buf.length) }); res.end(buf); return
  }
  const file = join(root, path === '/' ? 'index.html' : path)
  if (!existsSync(file)) { res.writeHead(404); res.end('not found'); return }
  res.writeHead(200, { 'content-type': types[extname(file)] || 'application/octet-stream' })
  res.end(await readFile(file))
})
await new Promise((r) => srv.listen(8765, r))

const edge = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
const browser = spawn(edge, [
  '--headless=new', '--remote-debugging-port=9333',
  `--user-data-dir=${join(process.cwd(), 'scripts', '.qa-profile')}`,
  '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-sync',
  '--autoplay-policy=no-user-gesture-required', '--mute-audio', '--window-size=1360,900',
  'about:blank',
], { stdio: 'ignore' })
await new Promise((r) => setTimeout(r, 4000))

const targets = await (await fetch('http://127.0.0.1:9333/json/list')).json()
const firstPage = targets.find((t) => t.type === 'page')

// Create our own tab: the browser's initial tab can be an internal page.
const browserWs = new WebSocket(firstPage.webSocketDebuggerUrl)
await new Promise((r) => browserWs.addEventListener('open', r, { once: true }))
const created = await new Promise((resolve) => {
  browserWs.addEventListener('message', (e) => { const m = JSON.parse(e.data); if (m.id === 1) resolve(m) })
  browserWs.send(JSON.stringify({ id: 1, method: 'Target.createTarget', params: { url: 'about:blank' } }))
})
browserWs.close()
const freshTargets = await (await fetch('http://127.0.0.1:9333/json/list')).json()
const page = freshTargets.find((t) => t.id === created.result?.targetId) || freshTargets.find((t) => t.type === 'page')

const ws = new WebSocket(page.webSocketDebuggerUrl)
await new Promise((r) => ws.addEventListener('open', r, { once: true }))
let id = 0
const pending = new Map()
ws.addEventListener('message', (e) => {
  const msg = JSON.parse(e.data)
  if (msg.id && pending.has(msg.id)) { pending.get(msg.id)(msg); pending.delete(msg.id) }
})
const send = (method, params = {}) => new Promise((resolve) => { const mid = ++id; pending.set(mid, resolve); ws.send(JSON.stringify({ id: mid, method, params })) })

await send('Page.enable')
await send('Runtime.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 1360, height: 900, deviceScaleFactor: 1, mobile: false })
await send('Page.navigate', { url: 'http://127.0.0.1:8765/__qa.html' })

let qaType = 'undefined'
for (let i = 0; i < 80; i++) {
  const probe = await send('Runtime.evaluate', { expression: 'typeof window.__qa', returnByValue: true })
  qaType = probe.result?.result?.value
  if (qaType === 'object') break
  await new Promise((r) => setTimeout(r, 300))
}
console.log('harness loaded:', qaType === 'object')
await new Promise((r) => setTimeout(r, 1500))

const topicsQa = await send('Runtime.evaluate', { expression: 'window.__qa.topics()', awaitPromise: true, returnByValue: true })
console.log('TOPICS:', JSON.stringify(topicsQa.result?.result?.value ?? topicsQa, null, 2))

const articles = await send('Runtime.evaluate', { expression: 'window.__qa.articles()', awaitPromise: true, returnByValue: true })
console.log('ARTICLES:', JSON.stringify(articles.result?.result?.value ?? articles, null, 2))
if (articles.exceptionDetails) console.log('ARTICLES EXCEPTION:', JSON.stringify(articles.exceptionDetails).slice(0, 600))

const storyQa = await send('Runtime.evaluate', { expression: 'window.__qa.story()', awaitPromise: true, returnByValue: true })
console.log('STORY_QA:', JSON.stringify(storyQa.result?.result?.value ?? storyQa, null, 2))

const story = await send('Runtime.evaluate', { expression: 'window.__qa.run()', awaitPromise: true, returnByValue: true })
console.log('STORY:', JSON.stringify(story.result?.result?.value ?? story, null, 2))
if (story.exceptionDetails) console.log('STORY EXCEPTION:', JSON.stringify(story.exceptionDetails).slice(0, 600))

let shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('_qa-story.png', Buffer.from(shot.result.data, 'base64'))
await send('Runtime.evaluate', { expression: "document.querySelector('.reel-player').scrollIntoView({ block: 'center' })" })
await new Promise((r) => setTimeout(r, 600))
shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('_qa-story-player.png', Buffer.from(shot.result.data, 'base64'))

const feed = await send('Runtime.evaluate', { expression: 'window.__qa.feed()', awaitPromise: true, returnByValue: true })
console.log('FEED:', JSON.stringify(feed.result?.result?.value ?? feed, null, 2))
if (feed.exceptionDetails) console.log('FEED EXCEPTION:', JSON.stringify(feed.exceptionDetails).slice(0, 600))
shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('_qa-feed.png', Buffer.from(shot.result.data, 'base64'))
await send('Runtime.evaluate', { expression: "document.querySelector('.article-cover')?.scrollIntoView({ block: 'center' })" })
await new Promise((r) => setTimeout(r, 600))
shot = await send('Page.captureScreenshot', { format: 'png' })
writeFileSync('_qa-feed-cover.png', Buffer.from(shot.result.data, 'base64'))

const errors = await send('Runtime.evaluate', { expression: 'JSON.stringify(window.__qaErrors || [])', returnByValue: true })
console.log('page errors:', errors.result?.result?.value)

ws.close()
browser.kill()
srv.close()
process.exit(0)
