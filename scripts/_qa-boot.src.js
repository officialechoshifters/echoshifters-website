// Test seam: runs before the app bundle. Stubs the gated endpoints with one
// reel + one image carousel, fakes a signed-in Clerk user, and exposes a
// scripted check that drives the player and reports what it did.
//
// A plain <script> runs before the module bundle (modules are deferred), so
// window.fetch is already replaced when the app starts fetching.
;(function () {
const REEL_ID = '18157205521541899'
const reel = {
  id: '18157205521541899',
  caption_text: 'AUTOMATION & AI:\nRobots learn to fold laundry',
  topic: 'AI',
  media_type: 'VIDEO',
  timestamp: '2026-12-01T10:00:00+0000',
  slides: [{ id: 'title_text', kind: 'video', file: '/media/carousels/article_IG_18157205521541899/slide_1.mp4', text: 'Robots learn to fold laundry' }],
  video_sources: [],
  tags: ['automation'],
}
const imagePost = {
  id: '999',
  caption_text: 'BUSINESS:\nA quiet shift in pricing',
  topic: 'Business',
  media_type: 'CAROUSEL_ALBUM',
  timestamp: '2026-11-30T10:00:00+0000',
  slides: [
    { id: 'title_text', kind: 'image', file: '/media/carousels/article_IG_999/slide_1.jpg', text: 'A quiet shift in pricing' },
    { id: 'slide_2', kind: 'image', file: '/media/carousels/article_IG_999/slide_2.jpg', text: '' },
  ],
  tags: [],
}
// A Culture post: its topic page is gone, but the story stays in the journal.
const culturePost = { ...imagePost, id: '998', topic: 'Culture', caption_text: 'CULTURE:\nA gallery reopens', slides: [{ ...imagePost.slides[0], file: '/media/carousels/article_IG_998/slide_1.jpg', text: 'A gallery reopens' }] }
// A second reel so the "only one plays at a time" rule can be checked.
const reel2 = { ...reel, id: '18157205521541900', caption_text: 'AUTOMATION & AI:\nSecond reel', slides: [{ ...reel.slides[0], file: '/media/carousels/article_IG_18157205521541900/slide_1.mp4' }] }
const realFetch = window.fetch.bind(window)
window.__qaVideoBytes = null
const json = (body) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
window.fetch = async (input, init) => {
  const url = String(input)
  if (url.includes('/content/media/index.json') || url.includes('/content/carousels/index.json')) return json({ carousels: [reel, reel2, imagePost, culturePost] })
  if (url.includes('/content/slides/')) return json({ slides: [] })
  if (url.includes('/content/caption/')) return new Response('Caption text', { headers: { 'content-type': 'text/plain' } })
  if (url.endsWith('.mp4')) return new Response('', { status: 204 })
  if (url.includes('/media/')) return new Response('', { status: 204 })
  return new Response('', { status: 404 })
}
// Clerk is loaded from a CDN inside the app; give it a signed-in user instead.
const qaUser = { id: 'qa', primaryEmailAddress: { emailAddress: 'qa@example.com' }, username: 'qa' }
const qaClerk = { user: qaUser, load: async () => {}, addListener() {}, mountUserButton() {},
  client: { signUp: { attemptComplete: () => {} } }, session: { getToken: async () => '' }, isSignedIn: true }
window.__echoshiftersClerk = qaClerk
window.__echoshiftersTestClerk = qaClerk
window.__qaErrors = []
window.addEventListener('error', (e) => window.__qaErrors.push(String(e.message)))

const wait = (ms) => new Promise((r) => setTimeout(r, ms))

window.__qa = {
  async articles() {
    // Open the articles page and check that no video starts on its own.
    location.hash = '#page/articles'
    await wait(2500)
    const covers = [...document.querySelectorAll('.article-cover')]
    const videos = covers.map((c) => c.querySelector('video')).filter(Boolean)
    const initial = {
      cards: covers.length,
      videos: videos.length,
      allPaused: videos.every((v) => v.paused),
      badges: covers.filter((c) => c.querySelector('.cover-play-badge')).length,
      playButtons: covers.filter((c) => c.querySelector('.reel-play')).length,
      playLabels: covers.map((c) => c.querySelector('.reel-play')?.getAttribute('aria-label')).filter(Boolean),
    }
    // Click the video itself: must open the story page, not toggle playback.
    const firstVideo = covers[0].querySelector('video')
    const beforeHash = location.hash
    covers[0].querySelector('.cover-slide video')?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    await new Promise((r) => setTimeout(r, 400))
    const clickOnVideoOpenedStory = location.hash.startsWith('#article/')
    // Navigate back to the feed to check the rest of the behaviour.
    location.hash = '#page/articles'
    await new Promise((r) => setTimeout(r, 1200))
    const covers2 = [...document.querySelectorAll('.article-cover')]
    const videos2 = covers2.map((c) => c.querySelector('video')).filter(Boolean)
    // Play the first reel: only that one should play.
    covers2[0].querySelector('.reel-play')?.click()
    await new Promise((r) => setTimeout(r, 600))
    const afterFirst = { states: videos2.map((v) => (v.paused ? 'paused' : 'playing')) }
    // Play the second reel: the first must pause.
    covers2[1].querySelector('.reel-play')?.click()
    await new Promise((r) => setTimeout(r, 600))
    const afterSecond = { states: videos2.map((v) => (v.paused ? 'paused' : 'playing')), stillOnFeed: location.hash.startsWith('#page/articles') }
    // Pause the second via its button.
    covers2[1].querySelector('.reel-play')?.click()
    await new Promise((r) => setTimeout(r, 400))
    const afterPause = { states: videos2.map((v) => (v.paused ? 'paused' : 'playing')) }
    // Double-click must not seek the video or navigate.
    const v2 = videos2[0]
    const tBefore = v2?.currentTime || 0
    v2?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await new Promise((r) => setTimeout(r, 300))
    const dblclick = { stayed: location.hash.startsWith('#page/articles'), timeUnchanged: Math.abs((v2?.currentTime || 0) - tBefore) < 1.5 }
    return { initial, clickOnVideoOpenedStory, afterFirst, afterSecond, afterPause, dblclick }
  },
  async topics() {
    location.hash = '#page/topics'
    await wait(1800)
    const rows = [...document.querySelectorAll('.topic-row')].map((r) => r.querySelector('b')?.textContent?.trim())
    location.hash = '#page/topic/culture'
    await wait(1200)
    const culturePage = { heading: document.querySelector('main h1')?.innerText?.replace(/\s+/g, ' '), back: document.querySelector('main .back-link')?.getAttribute('href') }
    location.hash = '#page/articles'
    await wait(1800)
    const ids = [...document.querySelectorAll('.article-card')].map((c) => c.dataset.articleId)
    return { topicRows: rows, culturePage, journalCount: ids.length, journalHasCulture: ids.includes('998') }
  },
  async story() {
    location.hash = '#article/18157205521541899'
    await wait(3500)
    const video = document.querySelector('.reel-player video')
    const button = document.querySelector('.reel-player .reel-play')
    const initial = { paused: video?.paused, label: button?.getAttribute('aria-label'), muted: video?.muted }
    button?.click()
    await wait(800)
    const playing = { paused: video?.paused, label: button?.getAttribute('aria-label'), muted: video?.muted }
    button?.click()
    await wait(300)
    const stopped = { paused: video?.paused, label: button?.getAttribute('aria-label') }
    window.scrollTo(0, 0)
    return { initial, playing, stopped }
  },
  async run() {
    location.hash = '#page/articles'
    await wait(2000)
    location.hash = '#article/18157205521541899'
    await wait(3500)
    const video = document.querySelector('.reel-player video')
    const controls = document.querySelector('.reel-player .reel-controls')
    const report = {
      story: {
        hash: location.hash,
        mainText: (document.querySelector('main')?.innerText || '').slice(0, 60),
        hasLockedPage: Boolean(document.querySelector('.locked')),
        hasVideo: Boolean(video),
        hasControls: Boolean(controls),
        startMuted: video?.muted,
        duration: Number(video?.duration?.toFixed?.(2)) || null,
        timeText: controls?.querySelector('.reel-time')?.textContent,
        frame: (() => { const r = video?.getBoundingClientRect(); return r ? `${Math.round(r.width)}x${Math.round(r.height)} ratio ${(r.width / r.height).toFixed(3)} fit ${getComputedStyle(video).objectFit}` : null })(),
        videoDiagnostics: video ? { src: video.currentSrc || video.src, readyState: video.readyState, networkState: video.networkState, error: video.error ? `${video.error.code}: ${video.error.message}` : null, videoWidth: video.videoWidth, videoHeight: video.videoHeight } : null,
      },
    }
    // Sound button → audio on.
    controls?.querySelector('.reel-mute')?.click()
    await wait(800)
    // Drag the scrub bar to ~60%.
    const scrub = controls?.querySelector('.reel-scrub')
    const rect = scrub?.getBoundingClientRect()
    if (rect) {
      scrub.dispatchEvent(new PointerEvent('pointerdown', { clientX: rect.left + rect.width * 0.6, bubbles: true, pointerId: 1 }))
      scrub.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerId: 1 }))
    }
    await wait(1200)
    report.afterSeek = {
      muted: video?.muted,
      currentTime: Number(video?.currentTime?.toFixed?.(2)),
      expectedAround: Number(((video?.duration || 0) * 0.6).toFixed(2)),
      timeText: controls?.querySelector('.reel-time')?.textContent,
      progressBar: controls?.querySelector('.reel-progress')?.style.width,
      playLabel: controls?.querySelector('.reel-play')?.getAttribute('aria-label'),
    }
    // Pause via the button.
    controls?.querySelector('.reel-play')?.click()
    await wait(400)
    report.paused = video?.paused
    // Jump back 10 s with a double click.
    const before = video?.currentTime
    video?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
    await wait(300)
    report.doubleClickJump = { before: Number(before?.toFixed?.(2)), after: Number(video?.currentTime?.toFixed?.(2)) }
    return report
  },
  async feed() {
    location.hash = '#page/articles'
    await wait(2200)
    const covers = [...document.querySelectorAll('.article-cover')]
    const sized = covers.map((c) => { const r = c.getBoundingClientRect(); const v = c.querySelector('video') || c.querySelector('img'); const vr = v?.getBoundingClientRect(); return { kind: c.dataset.kinds?.includes('video') ? 'video' : 'image', cover: `${Math.round(r.width)}x${Math.round(r.height)}`, media: vr ? `${Math.round(vr.width)}x${Math.round(vr.height)}` : '', fit: v ? getComputedStyle(v).objectFit : '' } })
    const cover = document.querySelector('.article-cover')
    const bar = cover?.querySelector('.reel-cover-controls .reel-time')
    cover?.querySelector('.reel-controls .reel-play')?.click()
    await wait(500)
    return { coverHasBar: Boolean(bar), coverTime: bar?.textContent || '', stillOnFeed: location.hash.startsWith('#page/articles'), cards: document.querySelectorAll('.article-card, .article-row').length, locked: Boolean(document.querySelector('.locked')), sized }
  },
}
window.__qaReady = true
})()
