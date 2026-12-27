import { Clerk } from '@clerk/clerk-js'
import './style.css'
import heroArt from './assets/hero.png'
import logoArt from './assets/logo.png'

const app = document.querySelector('#app')
const publishableKey = import.meta.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY || import.meta.env.VITE_CLERK_PUBLISHABLE_KEY
const gaMeasurementId = import.meta.env.VITE_GA_MEASUREMENT_ID

function trackEvent(name, parameters = {}) {
  if (typeof window.gtag === 'function' && gaMeasurementId) window.gtag('event', name, parameters)
}

function showFatal(message) {
  app.innerHTML = `<p style="padding:2rem;color:#f2f3ed;font-family:system-ui;max-width:640px">${message}</p>`
}

if (!publishableKey) {
  console.warn('Clerk is disabled: VITE_CLERK_PUBLISHABLE_KEY is not configured.')
}

let clerk = null
// True once Clerk has finished loading (or failed) — before that, a missing
// user only means "not known yet", and gated routes must not show the locked
// screen yet (otherwise a phone that lands back from the Clerk sign-in
// redirect sees "members only" until a manual refresh).
let clerkReady = false

async function loadClerk() {
  // Test seam: an automated harness can inject a stub before the bundle runs,
  // so the members-only pages can be exercised without a real Clerk session.
  // Nothing sets this flag in production.
  if (window.__echoshiftersTestClerk) {
    clerk = window.__echoshiftersTestClerk
    return clerk
  }
  if (clerk || !publishableKey) return clerk
  let clerkDomain
  try {
    clerkDomain = atob(publishableKey.split('_')[2]).slice(0, -1)
    if (!clerkDomain) throw new Error('Invalid publishable key')
  } catch {
    console.warn('Invalid Clerk publishable key; authentication is disabled.')
    return null
  }
  try {
    await new Promise((resolve, reject) => {
      const script = document.createElement('script')
      script.src = `https://${clerkDomain}/npm/@clerk/ui@1/dist/ui.browser.js`
      script.async = true
      script.crossOrigin = 'anonymous'
      script.onload = resolve
      script.onerror = () => reject(new Error('Failed to load @clerk/ui bundle'))
      document.head.appendChild(script)
    })
    if (!window.__internal_ClerkUICtor) throw new Error('Clerk UI bundle did not register')
    clerk = new Clerk(publishableKey)
    await clerk.load({ ui: { ClerkUI: window.__internal_ClerkUICtor }, standardBrowser: true, touchSession: true })
    window.__echoshiftersClerk = clerk
    return clerk
  } catch (error) {
    console.warn('Clerk unavailable; authentication is disabled.', error)
    clerk = null
    return null
  }
}

document.querySelector('#app').innerHTML = `
  <header class="topbar"><a class="logo" href="#home" aria-label="ECHOSHIFTERS home"><img src="${logoArt}" alt="" width="990" height="160" decoding="async"></a><button class="menu" aria-label="Toggle navigation" aria-expanded="false">☰</button><nav class="nav"><a href="#page/about" data-page="page/about">About Us</a><a href="#page/articles" data-page="page/articles">Articles</a><a href="#page/topics" data-page="page/topics">Topics</a><a href="#page/contact" class="touch" data-page="page/contact">Get in Touch</a><a href="#page/newsletter" data-page="page/newsletter">Newsletter</a><span id="auth-controls"></span></nav></header>
  <main>
    <section id="home" class="hero"><div><div class="eyebrow">Independent curated platform</div><h1 class="hero-title">Neural accuracy,<br>pristine <em>facts.</em></h1><p>ECHOSHIFTERS is a quiet place for sharp ideas, thoughtful stories, and the people who keep looking closer.</p><div class="actions"><a class="primary" href="#page/articles">Explore the journal ↗</a><a class="secondary" href="#page/about">About ECHOSHIFTERS</a></div></div><div class="hero-art"><img class="hero-photo" src="${heroArt}" alt="Aerial night view of a glowing city intersection with crowds and a large public news screen" width="1216" height="832" fetchpriority="high" decoding="async"></div></section>
    <div class="ticker"><span><b>✦</b> NEW PERSPECTIVES, BIWEEKLY</span><span>DESIGNED FOR THE CURIOUS</span><span><b>✦</b> ECHOSHIFTERS / EST. 2026</span></div>
    <section id="about" class="section"><div class="about"><h2>A publication for<br><em>the in-between.</em></h2><div class="about-copy"><p>News moves fast, but accuracy shouldn't be compromised. We track breaking coverage across trusted global publishers, cross-verifying facts as stories unfold.</p></div></div></section>
    <section id="articles" class="section"><div class="section-head"><h2>Top<br><em>news.</em></h2><p class="section-intro">The latest stories from the journal.</p></div><div id="carousel-feed" class="carousel-feed" data-feed="home"><div class="empty"><div class="empty-mark">✦</div><h3>Loading the journal…</h3></div></div><div class="empty" id="article-empty" hidden><div class="empty-mark">✦</div><h3>No articles yet.</h3><p>Our first stories are on their way. Sign in to access the journal when it launches.</p><button class="primary" id="article-auth">Sign in to the journal →</button></div></section>
    <section id="topics" class="section"><div class="section-head"><h2>Follow your<br><em>curiosity.</em></h2><p class="section-intro">Explore the subjects that keep us looking closer.</p></div><div class="topics-grid">${['AI','Business','Finance','Lifestyle','Politics','Science','Technology','Wellness'].map((topic, index) => `<a class="topic-card" href="#page/topic/${topicToSlug(topic)}"><span class="topic-number">${index + 1}</span><span>${topic}</span><span class="topic-arrow">↗</span></a>`).join('')}</div></section>
    <section id="contact" class="section"><div class="subhero"><div class="eyebrow">Get in touch</div><h2 class="home-subheading">Let’s make<br><em>contact.</em></h2><p>Questions, pitches, partnerships, sponsorships — the ECHOSHIFTERS desk reads everything. Write to us and we will get back within two working days.</p><p class="contact-email-line">Email us at <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>${copyEmailButtonHTML()}, or <a href="#page/contact">use the contact form ↗</a>.</p></div></section>
    <section id="newsletter" class="section"><div class="newsletter"><div><div class="eyebrow">The biweekly dispatch — coming soon</div><h2>A little light for your inbox, soon.</h2><p>One thoughtful note every two weeks. No noise, no rush, just the good stuff. Signups open when the first issue lands.</p></div><a class="newsletter-cta" id="newsletter-action" href="#page/newsletter">See what's coming →</a></div></section>
  </main>
  <footer class="footer"><div class="footer-top"><a class="logo" href="#home">ECHO<span>S</span>HIFTERS</a><div class="footer-links"><a href="#page/about" data-page="page/about">About Us</a><a href="#page/articles" data-page="page/articles">Articles</a><a href="#page/topics" data-page="page/topics">Topics</a><a href="#page/newsletter" data-page="page/newsletter">Newsletter</a><a href="#page/contact" data-page="page/contact">Get in Touch</a><a href="#page/legal" data-page="page/legal">Legal</a><a href="#home" id="cookie-settings">Cookie settings</a></div></div><div class="copyright">© 2026 ECHOSHIFTERS. Made for the curious.</div></footer>
  <div id="auth-modal" class="modal-back"><div class="modal" role="dialog" aria-modal="true" aria-labelledby="auth-title"><div class="modal-head"><div><div class="eyebrow">Members area</div><h3 id="auth-title">Create your account</h3></div><button class="close" id="close-auth" aria-label="Close">×</button></div><div class="auth-tabs"><button type="button" class="auth-tab" data-mode="signUp">Sign up</button><button type="button" class="auth-tab" data-mode="signIn">Log in</button></div><div class="modal-body"><div id="clerk-auth"></div></div></div></div>
  <div id="toast" class="toast" hidden></div>
  <div id="search-overlay" class="search-overlay" hidden>
    <div class="search-modal" role="dialog" aria-modal="true" aria-label="Search the journal">
      <div class="search-input-wrap">
        <input id="search-input" class="search-input" type="search" placeholder="Search stories, topics, captions…" autocomplete="off" aria-label="Search">
        <kbd>ESC</kbd>
      </div>
      <div id="search-results" class="search-results"></div>
      <div id="search-count" class="search-count" hidden></div>
    </div>
  </div>
`

const authControls = document.querySelector('#auth-controls')
const modal = document.querySelector('#auth-modal')
const clerkAuthHost = document.querySelector('#clerk-auth')
const authTitle = document.querySelector('#auth-title')
const authTabs = document.querySelectorAll('.auth-tab')
const toast = document.querySelector('#toast')
let savedHomeHTML = document.querySelector('main').innerHTML
let feedView = localStorage.getItem('echoshifters-feed-view') === 'list' ? 'list' : 'grid'

function feedToggleHTML() {
  return `<div class="feed-toggle" role="group" aria-label="Article view"><button type="button" data-view="grid" class="${feedView === 'grid' ? 'active' : ''}">Grid</button><button type="button" data-view="list" class="${feedView === 'list' ? 'active' : ''}">List</button></div>`
}

function bindFeedToggle() {
  document.querySelectorAll('.feed-toggle button').forEach((btn) => {
    btn.onclick = () => {
      feedView = btn.dataset.view === 'list' ? 'list' : 'grid'
      localStorage.setItem('echoshifters-feed-view', feedView)
      handleRoute()
    }
  })
}

// All journal content (articles, topics, stories, search) is members-only.
function hasAccount() { return Boolean(clerk?.user) }

// Shared members-only screen shown anywhere signed-out visitors hit gated content.
function membersOnlyHTML(reason = 'Journal') {
  return `<section class="page-view"><div class="locked"><div class="empty-mark">✦</div><h1>For members<br><em>only.</em></h1><p class="page-lead">${safeText(reason)} is part of the ECHOSHIFTERS members area. Create a free account to read the full journal, follow topics, and search every story.</p><div class="actions"><button class="primary" data-auth-trigger>Create a free account →</button><a class="secondary" href="#home">Back to home</a></div></div></section>`
}

function renderLockedPage(reason) {
  document.querySelector('main').innerHTML = membersOnlyHTML(reason)
  document.querySelector('[data-auth-trigger]')?.addEventListener('click', () => openAuth())
  window.scrollTo({ top: 0, behavior: 'smooth' })
}

function bindHomeButtons() {
  const articleAuth = document.querySelector('#article-auth')
  if (articleAuth) articleAuth.onclick = () => openAuth()
}

function renderHome() {
  document.querySelector('main').innerHTML = savedHomeHTML
  bindHomeButtons()
  loadCarouselFeed()
  bindSearchShortcut()
}

function renderAboutPage() {
  document.querySelector('main').innerHTML = `<section class="page-view"><a class="back-link" href="#home">← Back to home</a><div class="eyebrow">About</div><h1>A publication for<br><em>the in-between.</em></h1><p class="page-lead">ECHOSHIFTERS brings together writing, thinking, and visual culture for people who find energy in the hours others overlook.</p><div class="value-list"><div class="value-item"><h3>Independent</h3><p>Our own desk selects every story and verifies it against trusted global publishers, with no outside agenda shaping what you read.</p></div><div class="value-item"><h3>Curious</h3><p>We chase the questions behind the headlines, following breaking coverage until the facts hold up.</p></div><div class="value-item"><h3>Visual</h3><p>Every story is told as a visual carousel or video, pairing sharp imagery with verified context you can absorb in seconds.</p></div></div></section>`
}

// Topics offered on the Topics page. Every story still carries its own topic
// label so it shows on the cards and is searchable, but only these topics have
// an index page.
const TOPIC_CATALOG = [['AI','Automation, models, and what intelligence means next.'],['Business','How companies and economies work, and how they break.'],['Finance','Markets, capital flows, and the decisions that move them.'],['Lifestyle','How we live, work, and spend our time.'],['Politics','Power, policy, and the people in between.'],['Science','Discovery, evidence, and the long view.'],['Technology','The tools rewriting our routines.'],['Wellness','Health, habits, and the body-mind long game.']]

// The only topics a reel may carry (mirrors REEL_TOPICS in the sync).
const REEL_TOPIC_NAMES = ['AI', 'Politics', 'Business', 'Finance', 'Technology', 'Science', 'Wellness', 'Lifestyle']
const REEL_DEFAULT_TOPIC = 'Technology'

function topicToSlug(name) {
  return encodeURIComponent(String(name).toLowerCase().replace(/\s+/g, '-'))
}

// Overlay topics were merged (ARTS -> CULTURE, ECONOMY -> BUSINESS, MARKETS ->
// FINANCE), so legacy labels and slugs on pre-merge stories map to their successor.
// ART stays a label but its index page is gone with the other removed topics
// (see TOPIC_CATALOG), so the slug falls through to the "topic not listed" page.
const TOPIC_LEGACY = { arts: 'Culture', economy: 'Business', markets: 'Finance' }

function displayTopic(topic) {
  const display = { ai: 'AI', crypto: 'Crypto', geopolitics: 'Geopolitics', ...TOPIC_LEGACY }
  const t = String(topic).trim()
  return display[t] || t.charAt(0).toUpperCase() + t.slice(1)
}

function canonicalTopics(carousel) {
  const topicText = String(carousel?.topic || '')
  // Older Instagram entries only stored the caption; their topic labels are
  // the leading category heading (for example, "AI & BUSINESS:").
  const heading = String(carousel?.caption_text || '').split(/\r?\n/, 1)[0]
    .match(/^\s*([A-Z][A-Z0-9 &+'\/-]{2,40})\s*:\s*$/)?.[1] || ''
  const topics = [...new Set(`${topicText},${heading}`.toLowerCase().replaceAll('/', ',').split(/[,&\s]+/).map((s) => s.trim()).filter(Boolean).map(displayTopic))]
  // Reels only count under the allowed reel topics (see REEL_TOPICS in the
  // sync) — an older reel with any other topic label is filed under the reel
  // default, matching the server-side rule.
  if (isReelCarousel(carousel)) {
    const allowed = topics.filter((t) => REEL_TOPIC_NAMES.includes(t))
    return allowed.length ? [allowed[0]] : [REEL_DEFAULT_TOPIC]
  }
  // A carousel still carries ANY topic so it shows its label on the cards and
  // is searchable. Only the topics in TOPIC_CATALOG get an index page — see
  // buildTopicsData().
  return topics
}

function isReelCarousel(carousel) {
  if (carousel?.media_type === 'VIDEO') return true
  const slides = Array.isArray(carousel?.slides) ? carousel.slides : []
  return slides.length > 0 && slides.every((slide) => isVideoSlide(slide))
}

function buildTopicsData() {
  const counts = new Map()
  ;(window.__echoshiftersCarousels || []).forEach((carousel) => canonicalTopics(carousel).forEach((t) => counts.set(t, (counts.get(t) || 0) + 1)))
  // The topic list is fixed: only catalog topics are surfaced, so stray categories
  // (e.g. crypto, geopolitics, nature) never appear on the topics page.
  return TOPIC_CATALOG.map(([name, desc]) => ({ name, desc, count: counts.get(name) || 0 }))
}

function renderTopicsPage() {
  if (!hasAccount()) return renderLockedPage('The topic index')
  const topics = buildTopicsData()
  document.querySelector('main').innerHTML = `<section class="page-view"><a class="back-link" href="#home">← Back to home</a><div class="eyebrow">Topics</div><h1>Follow your<br><em>curiosity.</em></h1><p class="page-lead">Every story is filed under a subject. Choose one to open its index of articles.</p><div class="topic-list">${topics.map(({ name, desc, count }, index) => `<a class="topic-row" href="#page/topic/${topicToSlug(name)}"><span class="num">${index + 1}</span><span><b>${name}</b><p class="topic-desc">${desc}${count ? ` · ${count} ${count === 1 ? 'story' : 'stories'}` : ''}</p></span><span class="arr">↗</span></a>`).join('')}</div></section>`
}

function renderNewsletterPage() {
  // Newsletter is coming soon: purely informational page, no signup form, no
  // data collection. The double opt-in endpoint stays ready for launch.
  const soonBadge = '<p style="font:11px var(--mono);color:var(--accent-soft);text-transform:uppercase;letter-spacing:.1em;margin-top:26px">✦ Coming soon — not accepting signups yet</p>'
  document.querySelector('main').innerHTML =
    '<section class="page-view"><a class="back-link" href="#home">← Back to home</a><div class="eyebrow">The biweekly dispatch</div><h1>Something good<br>for your <em>inbox,</em><br>coming <em>soon.</em></h1><p class="page-lead">The biweekly ECHOSHIFTERS dispatch is on its way: one thoughtful note every two weeks, no noise, no rush. Signups open when the first issue is ready.</p>' +
    soonBadge +
    '</section>'
}
function renderContactPage() {
  const startedAt = Date.now()
  document.querySelector('main').innerHTML = `<section class="page-view contact-page"><a class="back-link" href="#home">← Back to home</a><div class="eyebrow">Get in touch</div><h1>Let's make<br><em>contact.</em></h1><p class="page-lead">Questions, pitches, partnerships, sponsorships — the ECHOSHIFTERS desk reads everything. Write to us and we will get back within two working days.</p>
    <p class="contact-email-line">Email us at <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>${copyEmailButtonHTML()}</p>
    <form class="contact-form" id="contact-form" novalidate>
      <div class="contact-field"><label for="contact-name">Name</label><input id="contact-name" name="name" type="text" autocomplete="name" maxlength="120" required placeholder="Your name"><span class="contact-field-error" data-error-for="name" hidden></span></div>
      <div class="contact-field"><label for="contact-email">Email</label><input id="contact-email" name="email" type="email" autocomplete="email" maxlength="254" required placeholder="you@example.com"><span class="contact-field-error" data-error-for="email" hidden></span></div>
      <div class="contact-field"><label for="contact-message">Message</label><textarea id="contact-message" name="message" rows="7" maxlength="5000" required placeholder="Write your message…"></textarea><span class="contact-field-error" data-error-for="message" hidden></span></div>
      <div class="contact-hp" aria-hidden="true"><label for="contact-website">Leave this field empty</label><input id="contact-website" name="website" type="text" tabindex="-1" autocomplete="off"></div>
      <div class="contact-form-actions"><button class="primary" type="submit" id="contact-submit">Send message →</button><span class="contact-form-status" id="contact-status" role="status" aria-live="polite"></span></div>
    </form></section>`
  bindContactForm(startedAt)
}

const CONTACT_EMAIL = 'contact@echoshifters.com'

// Small copy-to-clipboard icon button shown next to the contact email address.
function copyEmailButtonHTML() {
  return `<button type="button" class="copy-email" data-copy-email="${CONTACT_EMAIL}" aria-label="Copy email address" title="Copy email address"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"></rect><path d="M5 15V5a2 2 0 0 1 2-2h10"></path></svg></button>`
}

async function copyEmailAddress(button) {
  const value = button.dataset.copyEmail || CONTACT_EMAIL
  let copied = false
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(value)
      copied = true
    }
  } catch { /* fall back below */ }
  if (!copied) {
    // Fallback for browsers/contexts without the async clipboard API.
    const area = document.createElement('textarea')
    area.value = value
    area.setAttribute('readonly', '')
    area.style.position = 'fixed'
    area.style.opacity = '0'
    document.body.appendChild(area)
    area.select()
    try { copied = document.execCommand('copy') } catch { copied = false }
    area.remove()
  }
  button.classList.toggle('copied', copied)
  button.setAttribute('aria-label', copied ? 'Email address copied' : 'Copy email address')
  button.title = copied ? 'Copied!' : 'Copy email address'
  clearTimeout(button._copyTimer)
  button._copyTimer = setTimeout(() => {
    button.classList.remove('copied')
    button.setAttribute('aria-label', 'Copy email address')
    button.title = 'Copy email address'
  }, 1800)
  if (copied) showToast('Email address copied')
  else showToast('Could not copy — the address is ' + value)
}

document.addEventListener('click', (event) => {
  const button = event.target.closest?.('.copy-email')
  if (!button) return
  event.preventDefault()
  copyEmailAddress(button)
})

function bindContactForm(startedAt) {
  const form = document.querySelector('#contact-form')
  if (!form) return
  const status = form.querySelector('#contact-status')
  const submit = form.querySelector('#contact-submit')
  const fields = ['name', 'email', 'message']
  const showFieldError = (field, message) => {
    const el = form.querySelector(`[data-error-for="${field}"]`)
    if (el) {
      el.textContent = message || ''
      el.hidden = !message
    }
    const input = form.elements[field]
    if (input) input.setAttribute('aria-invalid', message ? 'true' : 'false')
  }
  const setStatus = (text, kind = '') => {
    if (!status) return
    status.textContent = text
    status.className = `contact-form-status${kind ? ` ${kind}` : ''}`
  }
  // Clear a field's error as soon as the visitor edits it again, and keep a
  // session draft so typed text survives any re-render or reload of the page.
  const DRAFT_KEY = 'echoshifters-contact-draft'
  const saveDraft = () => {
    try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ name: form.elements.name.value, email: form.elements.email.value, message: form.elements.message.value })) } catch { /* storage unavailable */ }
  }
  try {
    const draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null')
    if (draft && typeof draft === 'object') {
      for (const field of fields) if (typeof draft[field] === 'string' && form.elements[field]) form.elements[field].value = draft[field]
    }
  } catch { /* ignore malformed drafts */ }
  fields.forEach((field) => {
    form.elements[field]?.addEventListener('input', () => { showFieldError(field, ''); saveDraft() })
  })
  let sending = false
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    if (sending) return // prevent accidental double submits
    const name = form.elements.name.value.trim()
    const email = form.elements.email.value.trim()
    const message = form.elements.message.value.trim()
    const errors = {}
    if (!name) errors.name = 'Please enter your name.'
    if (!email) errors.email = 'Please enter your email address.'
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) errors.email = 'Please enter a valid email address.'
    if (!message) errors.message = 'Please write a message.'
    fields.forEach((field) => showFieldError(field, errors[field] || ''))
    if (Object.keys(errors).length) {
      setStatus('Please fix the highlighted fields.', 'error')
      form.elements[Object.keys(errors)[0]]?.focus()
      return
    }
    sending = true
    submit.disabled = true
    submit.textContent = 'Sending…'
    setStatus('', '')
    try {
      const response = await fetch('/contact', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ name, email, message, website: form.elements.website.value, elapsed: Date.now() - startedAt }),
      })
      const data = await response.json().catch(() => ({}))
      if (response.ok && data.ok) {
        form.reset()
        try { sessionStorage.removeItem(DRAFT_KEY) } catch { /* ignore */ }
        setStatus('Thank you — your message has been sent. We will get back to you within two working days.', 'success')
      } else if (data.error === 'invalid_fields' && data.fields) {
        fields.forEach((field) => showFieldError(field, data.fields[field] || ''))
        setStatus('Please fix the highlighted fields.', 'error')
      } else if (data.error === 'rate_limited') {
        setStatus('Too many messages in a short time. Please wait a few minutes and try again.', 'error')
      } else if (data.error === 'email_not_configured') {
        setStatus('The contact form is not available right now. Please email us directly at contact@echoshifters.com.', 'error')
      } else {
        setStatus('Sorry, your message could not be sent. Please try again, or email us directly at contact@echoshifters.com.', 'error')
      }
    } catch {
      setStatus('Sorry, your message could not be sent. Please check your connection and try again, or email us directly at contact@echoshifters.com.', 'error')
    } finally {
      sending = false
      submit.disabled = false
      submit.textContent = 'Send message →'
    }
  })
}

const LEGAL_PAGES = {
  terms: {
    title: 'Part A · <em>Terms of use</em>',
    lead: 'The ground rules for using ECHOSHIFTERS. Clear terms, no fine print tricks.',
    updated: 'Last updated: September 20, 2026',
    body: `
      <h2>1. Acceptance of terms</h2>
      <p>By accessing or using ECHOSHIFTERS at <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a> (the "Service"), you agree to be bound by these Terms of Use and our <a href="#page/privacy">Privacy Policy</a>. If you do not agree, please do not access the site or use our services.</p>

      <h2>2. The service</h2>
      <p>ECHOSHIFTERS is an independent, curated publication. We track breaking coverage across trusted global publishers, cross-verifying facts as stories unfold, and present verified journalism in visual carousel form.</p>

      <h2>3. Accounts</h2>
      <p>Reading the full journal requires a free account. You are responsible for keeping your credentials secure and for all activity under your account. You must provide accurate information when signing up. We may suspend or terminate accounts that violate these terms.</p>

      <h2>4. Acceptable use</h2>
      <p>You agree not to:</p>
      <ul>
        <li>Use the Service for any unlawful purpose</li>
        <li>Attempt to gain unauthorized access to the Service, other accounts, or our systems</li>
        <li>Scrape, harvest, or systematically extract content or data without written permission</li>
        <li>Interfere with the operation of the Service, including introducing malware or overloading infrastructure</li>
        <li>Impersonate any person or misrepresent your affiliation</li>
      </ul>

      <h2>5. Intellectual property</h2>
      <p>All original content on ECHOSHIFTERS, including text, design, imagery, and branding, is owned by ECHOSHIFTERS or its licensors and is protected by copyright and other laws. You may not reproduce, distribute, or create derivative works from our content without permission. Stories reference reporting from third-party publishers; those remain the property of their respective owners.</p>

      <h2>6. Disclaimers</h2>
      <p>The Service is provided "as is" and "as available" without warranties of any kind, express or implied. We work hard to verify facts before publishing, but we do not warrant that content is complete, accurate, or uninterrupted. Nothing on ECHOSHIFTERS constitutes professional advice.</p>

      <h2>7. Limitation of liability</h2>
      <p>To the fullest extent permitted by law, ECHOSHIFTERS shall not be liable for any indirect, incidental, special, consequential, or punitive damages, or any loss of data, profits, or goodwill, arising from your use of or inability to use the Service.</p>

      <h2>8. Changes to the service or terms</h2>
      <p>We may modify or discontinue the Service at any time. We may update these terms from time to time; the "Last updated" date above shows the current version. Continued use of the Service after changes are posted constitutes acceptance of the revised terms.</p>

      <h2>9. Contact</h2>
      <p>Questions about these terms? Email <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>.</p>
    `,
  },
  privacy: {
    title: 'Part B · <em>Privacy policy</em>',
    lead: 'How ECHOSHIFTERS collects, uses, and safeguards your information.',
    updated: 'Last updated: September 22, 2026',
    body: `
      <h2>1. Introduction</h2>
      <p>ECHOSHIFTERS ("we", "us", or "our") operates <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a> (the "Service"). This Privacy Policy explains how we collect, use, disclose, and safeguard your information when you visit our website or use our services.</p>
      <p>Please read this privacy policy carefully. If you do not agree with the terms of this privacy policy, please do not access the site or use our services.</p>

      <h2>2. Controller</h2>
      <p>The data controller for personal data processed through the Service is ECHOSHIFTERS, an independent publication. For any privacy matter — including the rights described in section 7 — contact <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>.</p>

      <h2>3. Information we collect and why</h2>
      <p>We only collect what the Service actually uses:</p>
      <ul>
        <li><strong>Account data (via Clerk):</strong> your email address, your name if you choose to provide one, and a Clerk-generated user identifier. <em>Why:</em> to create your account and let you sign in. <em>Legal basis:</em> performance of a contract (Art. 6(1)(b) GDPR) — the member journal is only available with an account.</li>
        <li><strong>Newsletter subscriptions (coming soon):</strong> the newsletter is announced on the site but signups are not open yet, so no email addresses are collected for it at the moment. When signups open, we will collect your email address with your consent (Art. 6(1)(a) GDPR), confirmed via double opt-in, and update this policy before the first dispatch is sent.</li>
        <li><strong>Analytics data (only with your consent):</strong> pseudonymized usage data such as pages viewed, approximate region, and device/browser type, collected by Google Analytics 4. No analytics cookies are set and no analytics data reaches Google unless you enable analytics in the cookie banner or cookie settings. <em>Legal basis:</em> your consent (Art. 6(1)(a) GDPR).</li>
        <li><strong>Local preference and session storage:</strong> your cookie choice, interface preferences (e.g. feed view), and short-lived session identifiers stored in your browser via localStorage/sessionStorage. These are strictly necessary to deliver the service you requested and to remember your choices.</li>
        <li><strong>Server and security logs:</strong> our hosting provider (Netlify) processes request logs, including IP addresses, to deliver the site, protect against abuse (e.g. rate-limiting form submissions), and ensure availability. <em>Legal basis:</em> legitimate interest (Art. 6(1)(f) GDPR) in operating a secure, reliable service.</li>
      </ul>
      <p>We do not collect phone numbers, postal addresses, or payment details, and we do not sell personal data. If we introduce payments via PayPal in the future, payment processing will be handled by PayPal as an independent controller under its own privacy policy, and we will update this policy before that happens.</p>

      <h2>4. Third-party services and international transfers</h2>
      <p>We rely on the following providers:</p>
      <ul>
        <li><strong>Clerk</strong> — account creation, authentication, and secure sign-in. Clerk is based in the United States and is certified under the EU–US Data Privacy Framework.</li>
        <li><strong>Netlify</strong> — hosting, content delivery, serverless functions, and storage of service data such as newsletter subscriptions. Netlify is based in the United States and is certified under the EU–US Data Privacy Framework.</li>
        <li><strong>Google</strong> — Google Analytics 4 for traffic analysis, loaded only after cookie consent. Google is based in the United States.</li>
        <li><strong>Cloudflare</strong> — content delivery and security, where enabled. Cloudflare is based in the United States.</li>
      </ul>
      <p>Transfers of personal data to these providers rely on the EU–US Data Privacy Framework and/or the European Commission's Standard Contractual Clauses, as applicable to each provider. Each provider has its own privacy policy governing the processing it performs, and where required each is bound to us by data processing terms. We do not transfer your data to any other recipients or countries.</p>

      <h2>5. Cookies and similar technologies</h2>
      <p>The Service uses only two categories of cookies and browser storage:</p>
      <ul>
        <li><strong>Strictly necessary (no consent needed):</strong> your cookie preference (localStorage), your Clerk sign-in session cookie, and short-lived interface preferences. These cannot be switched off without breaking core features.</li>
        <li><strong>Analytics (consent required):</strong> Google Analytics 4 cookies (e.g. _ga) are set only if you enable analytics. If you refuse, no analytics cookies are set, no data reaches Google, and any pre-existing analytics cookies are deleted.</li>
      </ul>
      <p><strong>Your choices.</strong> When the cookie banner appears you can choose between three equally prominent options:</p>
      <ul>
        <li><strong>Accept all</strong> — permits analytics cookies;</li>
        <li><strong>Reject all</strong> — no analytics cookies are set and none of your data is used for analytics;</li>
        <li><strong>Settings</strong> — opens the cookie settings modal, where you can enable or disable analytics individually and save your per-category selection.</li>
      </ul>
      <p><strong>No consent is implied by continued browsing.</strong> Using the Service, scrolling, or closing the settings modal without a selection does not grant consent. If you have not made a choice, the banner reappears on your next visit and no analytics cookies are set in the meantime. Consent is voluntary: every part of the Service that does not require analytics works identically whether you accept or reject.</p>
      <p>We currently use no marketing or advertising cookies. You can change or withdraw your choice at any time with the same effect via the "Cookie settings" link in the footer, or clear cookies through your browser settings.</p>

      <h2>6. Data retention</h2>
      <ul>
        <li><strong>Account data:</strong> kept while your account exists; deleted within 30 days of an erasure request (see section 7).</li>          <li><strong>Newsletter subscriptions (coming soon):</strong> no addresses are collected while signups are closed. Once the newsletter launches, addresses are kept until they unsubscribe or request erasure, and removed within 30 days of either.</li>
        <li><strong>Analytics data:</strong> retained by Google Analytics for up to 14 months.</li>
        <li><strong>Server logs:</strong> kept by our host for a limited period (typically up to 30 days) for security and availability.</li>
        <li><strong>Cookie consent record:</strong> kept to evidence your choice, for as long as the Service operates.</li>
      </ul>
      <p>Where a longer retention period is required or permitted by law, we retain data only for that period.</p>

      <h2>7. Your rights</h2>
      <h3>Rights under GDPR (EU/EEA residents)</h3>
      <p>If you are a resident of the European Union or European Economic Area, you have the following rights:</p>
      <ul>
        <li><strong>Right to Access:</strong> Request access to your personal data</li>
        <li><strong>Right to Rectification:</strong> Request correction of inaccurate data</li>
        <li><strong>Right to Erasure:</strong> Request deletion of your personal data ("right to be forgotten")</li>
        <li><strong>Right to Data Portability:</strong> Receive your data in a portable format</li>
        <li><strong>Right to Object:</strong> Object to processing of your data</li>
        <li><strong>Right to Restrict Processing:</strong> Request restriction of processing</li>
        <li><strong>Right to Withdraw Consent:</strong> Withdraw consent at any time</li>
      </ul>
      <p>You also have the right to lodge a complaint with a data protection supervisory authority, in particular in the EU member state of your habitual residence or place of work. We do not make decisions about you based solely on automated processing.</p>

      <h3>Rights under CCPA (California residents)</h3>
      <p>If you are a California resident, you have the following rights under the California Consumer Privacy Act:</p>
      <ul>
        <li><strong>Right to Know:</strong> Know what personal information is collected and how it is used</li>
        <li><strong>Right to Delete:</strong> Request deletion of your personal information</li>
        <li><strong>Right to Opt-Out:</strong> Opt-out of the sale of your personal information</li>
        <li><strong>Right to Non-Discrimination:</strong> Not be discriminated against for exercising your rights</li>
      </ul>

      <h3>Rights under CPRA (California residents, enhanced rights)</h3>
      <p>If you are a California resident, you have the following enhanced rights under the California Privacy Rights Act (effective January 2023):</p>
      <ul>
        <li><strong>Right to Know:</strong> Know what personal information is collected, used, shared or sold</li>
        <li><strong>Right to Delete:</strong> Request deletion of your personal information</li>
        <li><strong>Right to Correct:</strong> Request correction of inaccurate personal information</li>
        <li><strong>Right to Opt-Out of Sale/Sharing:</strong> Opt-out of the sale or sharing of your personal information</li>
        <li><strong>Right to Limit Use of Sensitive Personal Information:</strong> Limit the use and disclosure of sensitive personal information</li>
        <li><strong>Right to Non-Discrimination:</strong> Not be discriminated against for exercising your privacy rights</li>
        <li><strong>Right to Data Portability:</strong> Obtain a copy of your personal information in a portable format</li>
      </ul>
      <p><strong>Sensitive Personal Information:</strong> Under CPRA, sensitive personal information includes Social Security numbers, driver's license numbers, account credentials, precise geolocation, racial/ethnic origin, religious beliefs, genetic data, health information, sex life or sexual orientation, and contents of mail/email/text messages.</p>

      <h3>Rights under LGPD (Brazil residents)</h3>
      <p>If you are a resident of Brazil, you have the following rights under LGPD:</p>
      <ul>
        <li><strong>Right to Confirmation and Access:</strong> Confirm and access your personal data</li>
        <li><strong>Right to Correction:</strong> Request correction of incomplete or inaccurate data</li>
        <li><strong>Right to Anonymization/Deletion:</strong> Request anonymization or deletion of unnecessary data</li>
        <li><strong>Right to Data Portability:</strong> Transfer your data to another service provider</li>
        <li><strong>Right to Information:</strong> Be informed about data sharing with third parties</li>
      </ul>

      <h2>Contact us</h2>
      <p>If you have any questions about this Privacy Policy, please contact us:</p>
      <ul>
        <li>Email: <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a></li>
        <li>Website: <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a></li>
      </ul>

      <h2>Changes to this privacy policy</h2>
      <p>We may update our Privacy Policy from time to time. We will notify you of any changes by posting the new Privacy Policy on this page and updating the "Last updated" date at the top of this policy.</p>
      <p>You are advised to review this Privacy Policy periodically for any changes. Changes to this Privacy Policy are effective when they are posted on this page.</p>
    `,
  },
}

const LEGAL_PAGES_IT = {
  terms: {
    title: 'Parte A · <em>Termini di utilizzo</em>',
    lead: 'Le regole d’uso di ECHOSHIFTERS. Termini chiari, nessun trucco nelle clausole.',
    updated: 'Ultimo aggiornamento: 20 settembre 2026',
    body: `
      <h2>1. Accettazione dei termini</h2>
      <p>Accedendo o utilizzando ECHOSHIFTERS su <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a> (il "Servizio"), accetti di essere vincolato dai presenti Termini di utilizzo e dalla nostra <a href="#page/privacy">Informativa sulla privacy</a>. Se non sei d'accordo, ti preghiamo di non accedere al sito né di utilizzare i nostri servizi.</p>

      <h2>2. Il servizio</h2>
      <p>ECHOSHIFTERS è una pubblicazione curata e indipendente. Seguiamo le notizie di attualità dei principali editori globali, verificando i fatti mentre la storia si evolve, e presentiamo giornalismo verificato sotto forma di carousel visivi.</p>

      <h2>3. Account</h2>
      <p>Per leggere l'intero giornale è necessario un account gratuito. Sei responsabile di mantenere sicure le tue credenziali e di ogni attività svolta con il tuo account. Devi fornire informazioni accurate al momento della registrazione. Possiamo sospendere o chiudere gli account che violano questi termini.</p>

      <h2>4. Uso consentito</h2>
      <p>Accetti di non:</p>
      <ul>
        <li>Utilizzare il Servizio per qualsiasi scopo illecito</li>
        <li>Tentare di ottenere un accesso non autorizzato al Servizio, ad altri account o ai nostri sistemi</li>
        <li>Effettuare scraping, harvesting o estrazione sistematica di contenuti o dati senza autorizzazione scritta</li>
        <li>Interferire con il funzionamento del Servizio, anche introducendo malware o sovraccaricando l'infrastruttura</li>
        <li>Impersonare altre persone o misrepresentare la propria affiliazione</li>
      </ul>

      <h2>5. Proprietà intellettuale</h2>
      <p>Tutti i contenuti originali di ECHOSHIFTERS, inclusi testi, design, immagini e marchi, sono di proprietà di ECHOSHIFTERS o dei suoi licenzianti e sono protetti da copyright e altre leggi. Non puoi riprodurre, distribuire o creare opere derivate dai nostri contenuti senza autorizzazione. Le storie fanno riferimento a reporting di editori terzi, che resta di proprietà dei rispettivi titolari.</p>

      <h2>6. Esclusione di garanzie</h2>
      <p>Il Servizio è fornito "così com'è" e "come disponibile", senza garanzie di alcun tipo, esplicite o implicite. Ci impegniamo a verificare i fatti prima della pubblicazione, ma non garantiamo che i contenuti siano completi, accurati o ininterrotti. Nulla di quanto pubblicato su ECHOSHIFTERS costituisce consulenza professionale.</p>

      <h2>7. Limitazione di responsabilità</h2>
      <p>Nella misura massima consentita dalla legge, ECHOSHIFTERS non sarà responsabile per danni indiretti, incidentali, speciali, consequenziali o punitivi, né per perdita di dati, profitti o avviamento, derivanti dall'uso o dall'impossibilità di usare il Servizio.</p>

      <h2>8. Modifiche al servizio o ai termini</h2>
      <p>Possiamo modificare o interrompere il Servizio in qualsiasi momento. Possiamo aggiornare i presente termini di tanto in tanto; la data di "Ultimo aggiornamento" indica la versione corrente. L'uso continuato del Servizio dopo la pubblicazione delle modifiche costituisce accettazione dei termini rivisti.</p>

      <h2>9. Contatti</h2>
      <p>Domande su questi termini? Scrivici a <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>.</p>
    `,
  },
  privacy: {
    title: 'Parte B · <em>Informativa sulla privacy</em>',
    lead: 'Come ECHOSHIFTERS raccoglie, utilizza e protegge le sue informazioni.',
    updated: 'Ultimo aggiornamento: 22 settembre 2026',
    body: `
      <h2>1. Introduzione</h2>
      <p>ECHOSHIFTERS ("noi") gestisce <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a> (il "Servizio"). La presente Informativa sulla privacy spiega come raccogliamo, utilizziamo, comunichiamo e proteggiamo le tue informazioni quando visiti il nostro sito o utilizzi i nostri servizi.</p>
      <p>Ti invitiamo a leggere attentamente questa informativa. Se non sei d'accordo con quanto indicato, ti preghiamo di non accedere al sito né di utilizzare i nostri servizi.</p>

      <h2>2. Titolare del trattamento</h2>
      <p>Il titolare del trattamento dei dati personali trattati tramite il Servizio è ECHOSHIFTERS, una pubblicazione indipendente. Per qualsiasi questione relativa alla privacy — inclusi i diritti descritti nella sezione 7 — scrivi a <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a>.</p>

      <h2>3. Informazioni che raccogliamo e perché</h2>
      <p>Raccogliamo solo ciò che il Servizio utilizza effettivamente:</p>
      <ul>
        <li><strong>Dati dell'account (tramite Clerk):</strong> il tuo indirizzo email, il tuo nome se scegli di fornirlo e un identificativo utente generato da Clerk. <em>Perché:</em> per creare il tuo account e permetterti di accedere. <em>Base giuridica:</em> esecuzione di un contratto (Art. 6(1)(b) GDPR) — il giornale per membri è disponibile solo con un account.</li>
        <li><strong>Iscrizioni alla newsletter (in arrivo):</strong> la newsletter è annunciata sul sito ma le iscrizioni non sono ancora aperte, quindi al momento non vengono raccolti indirizzi email. All'apertura delle iscrizioni raccoglieremo il tuo indirizzo email con il tuo consenso (Art. 6(1)(a) GDPR), confermato con doppio opt-in, e aggiorneremo questa informativa prima del primo invio.</li>
        <li><strong>Dati analitici (solo con il tuo consenso):</strong> dati di utilizzo pseudonimizzati come pagine viste, area geografica approssimativa e tipo di dispositivo/browser, raccolti da Google Analytics 4. Nessun cookie analitico viene impostato e nessun dato raggiunge Google se non abiliti le statistiche nel banner cookie o nelle impostazioni cookie. <em>Base giuridica:</em> il tuo consenso (Art. 6(1)(a) GDPR).</li>
        <li><strong>Preferenze locali e archiviazione di sessione:</strong> la tua scelta cookie, le preferenze dell'interfaccia (es. vista del feed) e identificativi di sessione a breve termine memorizzati nel tuo browser tramite localStorage/sessionStorage. Sono strettamente necessari per fornire il servizio richiesto e ricordare le tue scelte.</li>
        <li><strong>Log del server e di sicurezza:</strong> il nostro provider di hosting (Netlify) elabora i log delle richieste, inclusi gli indirizzi IP, per fornire il sito, proteggere dagli abusi (es. limitazione dei invii dei moduli) e garantire la disponibilità. <em>Base giuridica:</em> legittimo interesse (Art. 6(1)(f) GDPR) alla gestione di un servizio sicuro e affidabile.</li>
      </ul>
      <p>Non raccogliamo numeri di telefono, indirizzi postali o dati di pagamento e non vendiamo dati personali. Se in futuro introdurremo pagamenti tramite PayPal, il trattamento sarà gestito da PayPal come titolare indipendente secondo la propria informativa e aggiorneremo questa informativa prima che ciò avvenga.</p>

      <h2>4. Fornitori terzi e trasferimenti internazionali</h2>
      <p>Ci avvaliamo dei seguenti fornitori:</p>
      <ul>
        <li><strong>Clerk</strong> — creazione dell'account, autenticazione e accesso sicuro. Clerk ha sede negli Stati Uniti ed è certificata ai sensi dell'EU–US Data Privacy Framework.</li>
        <li><strong>Netlify</strong> — hosting, distribuzione dei contenuti, funzioni serverless e archiviazione di dati del servizio come le iscrizioni alla newsletter. Netlify ha sede negli Stati Uniti ed è certificata ai sensi dell'EU–US Data Privacy Framework.</li>
        <li><strong>Google</strong> — Google Analytics 4 per l'analisi del traffico, caricato solo dopo il consenso ai cookie. Google ha sede negli Stati Uniti.</li>
        <li><strong>Cloudflare</strong> — distribuzione dei contenuti e sicurezza, ove abilitata. Cloudflare ha sede negli Stati Uniti.</li>
      </ul>
      <p>I trasferimenti di dati personali a questi fornitori si basano sull'EU–US Data Privacy Framework e/o sulle Clausole Contrattuali Standard della Commissione europea, a seconda del fornitore. Ciascun fornitore ha la propria informativa sulla privacy che disciplina il trattamento effettuato e, ove richiesto, è vincolato a noi da termini di trattamento dei dati. Non trasferiamo i tuoi dati ad altri destinatari o paesi.</p>

      <h2>5. Cookie e tecnologie simili</h2>
      <p>Il Servizio utilizza solo due categorie di cookie e archiviazione del browser:</p>
      <ul>
        <li><strong>Strettamente necessari (nessun consenso richiesto):</strong> la tua preferenza cookie (localStorage), il cookie di sessione di accesso Clerk e preferenze dell'interfaccia a breve termine. Non possono essere disattivati senza compromettere funzionalità essenziali.</li>
        <li><strong>Analitici (consenso richiesto):</strong> i cookie di Google Analytics 4 (es. _ga) vengono impostati solo se abiliti le statistiche. Se rifiuti, nessun cookie analitico viene impostato, nessun dato raggiunge Google e gli eventuali cookie analitici preesistenti vengono eliminati.</li>
      </ul>
      <p><strong>Le tue scelte.</strong> Quando appare il banner cookie puoi scegliere tra tre opzioni ugualmente evidenti:</p>
      <ul>
        <li><strong>Accetta tutti</strong> — consente i cookie analitici;</li>
        <li><strong>Rifiuta tutti</strong> — nessun cookie analitico viene impostato e nessuno dei tuoi dati è usato per le statistiche;</li>
        <li><strong>Impostazioni</strong> — apre la finestra delle impostazioni cookie, dove puoi abilitare o disabilitare le statistiche individualmente e salvare la tua selezione per categoria.</li>
      </ul>
      <p><strong>Nessun consenso è implicito nella navigazione continuata.</strong> Usare il Servizio, scorrere o chiudere la finestra delle impostazioni senza una scelta non costituisce consenso. Se non hai fatto una scelta, il banner ricompare alla visita successiva e nel frattempo non viene impostato alcun cookie analitico. Il consenso è volontario: ogni parte del Servizio che non richiede statistiche funziona allo stesso modo sia che accetti sia che rifiuti.</p>
      <p>Attualmente non utilizziamo cookie di marketing o pubblicitari. Puoi modificare o revocare la tua scelta in qualsiasi momento, con lo stesso effetto, tramite il link "Impostazioni cookie" nel footer o eliminando i cookie dalle impostazioni del browser.</p>

      <h2>6. Conservazione dei dati</h2>
      <ul>
        <li><strong>Dati dell'account:</strong> conservati finché il tuo account esiste; eliminati entro 30 giorni da una richiesta di cancellazione (vedi sezione 7).</li>
        <li><strong>Iscrizioni alla newsletter (in arrivo):</strong> nessun indirizzo raccolto finché le iscrizioni sono chiuse. Alla partenza della newsletter, gli indirizzi sono conservati fino alla disiscrizione o alla richiesta di cancellazione e rimossi entro 30 giorni.</li>
        <li><strong>Dati analitici:</strong> conservati da Google Analytics per un massimo di 14 mesi.</li>
        <li><strong>Log del server:</strong> conservati dal nostro host per un periodo limitato (di norma fino a 30 giorni) per sicurezza e disponibilità.</li>
        <li><strong>Registro del consenso cookie:</strong> conservato come prova della tua scelta, per tutta la durata del Servizio.</li>
      </ul>
      <p>Se la legge richiede o consente un periodo di conservazione più lungo, conserviamo i dati solo per quel periodo.</p>

      <h2>7. I tuoi diritti</h2>
      <h3>Diritti ai sensi del GDPR (residenti UE/SEE)</h3>
      <p>Se risiedi nell'Unione europea o nello Spazio economico europeo, hai i seguenti diritti:</p>
      <ul>
        <li><strong>Diritto di accesso:</strong> richiedere l'accesso ai tuoi dati personali</li>
        <li><strong>Diritto di rettifica:</strong> richiedere la correzione di dati inesatti</li>
        <li><strong>Diritto alla cancellazione:</strong> richiedere la cancellazione dei tuoi dati personali ("diritto all'oblio")</li>
        <li><strong>Diritto alla portabilità:</strong> ricevere i tuoi dati in un formato portabile</li>
        <li><strong>Diritto di opposizione:</strong> opporti al trattamento dei tuoi dati</li>
        <li><strong>Diritto alla limitazione del trattamento:</strong> richiedere la limitazione del trattamento</li>
        <li><strong>Diritto di revoca del consenso:</strong> revocare il consenso in qualsiasi momento</li>
      </ul>
      <p>Hai inoltre il diritto di proporre reclamo a un'autorità di controllo, in particolare nello Stato membro UE di residenza abituale o di lavoro. Non prendiamo decisioni che ti riguardano basate esclusivamente sul trattamento automatizzato.</p>

      <h3>Diritti ai sensi del CCPA (residenti in California)</h3>
      <p>Se risiedi in California, hai i seguenti diritti ai sensi del California Consumer Privacy Act:</p>
      <ul>
        <li><strong>Diritto di conoscere:</strong> sapere quali informazioni personali sono raccolte e come vengono usate</li>
        <li><strong>Diritto di cancellazione:</strong> richiedere la cancellazione delle tue informazioni personali</li>
        <li><strong>Diritto di opt-out:</strong> opporti alla vendita delle tue informazioni personali</li>
        <li><strong>Diritto alla non discriminazione:</strong> non essere discriminato per aver esercitato i tuoi diritti</li>
      </ul>

      <h3>Diritti ai sensi del CPRA (residenti in California, diritti rafforzati)</h3>
      <p>Se risiedi in California, hai i seguenti diritti rafforzati ai sensi del California Privacy Rights Act (in vigore da gennaio 2023):</p>
      <ul>
        <li><strong>Diritto di conoscere:</strong> sapere quali informazioni personali sono raccolte, usate, condivise o vendute</li>
        <li><strong>Diritto di cancellazione:</strong> richiedere la cancellazione delle tue informazioni personali</li>
        <li><strong>Diritto di correzione:</strong> richiedere la correzione di informazioni personali inesatte</li>
        <li><strong>Diritto di opt-out di vendita/condivisione:</strong> opporti alla vendita o alla condivisione delle tue informazioni personali</li>
        <li><strong>Diritto di limitare l'uso di informazioni sensibili:</strong> limitare l'uso e la comunicazione delle informazioni personali sensibili</li>
        <li><strong>Diritto alla non discriminazione:</strong> non essere discriminato per aver esercitato i tuoi diritti alla privacy</li>
        <li><strong>Diritto alla portabilità:</strong> ottenere una copia delle tue informazioni personali in un formato portabile</li>
      </ul>
      <p><strong>Informazioni personali sensibili:</strong> ai sensi del CPRA, includono numeri di previdenza sociale, numeri di patente, credenziali di accesso, geolocalizzazione precisa, origine razziale/etnica, convinzioni religiose, dati genetici, informazioni sanitarie, vita sessuale o orientamento sessuale e il contenuto di messaggi mail/email/testo.</p>

      <h3>Diritti ai sensi della LGPD (residenti in Brasile)</h3>
      <p>Se risiedi in Brasile, hai i seguenti diritti ai sensi della LGPD:</p>
      <ul>
        <li><strong>Diritto di conferma e accesso:</strong> confermare e accedere ai tuoi dati personali</li>
        <li><strong>Diritto di correzione:</strong> richiedere la correzione di dati incompleti o inesatti</li>
        <li><strong>Diritto di anonimizzazione/cancellazione:</strong> richiedere l'anonimizzazione o la cancellazione di dati non necessari</li>
        <li><strong>Diritto alla portabilità:</strong> trasferire i tuoi dati a un altro fornitore di servizi</li>
        <li><strong>Diritto all'informazione:</strong> essere informato sulla condivisione di dati con terze parti</li>
      </ul>

      <h2>Contattaci</h2>
      <p>Per domande su questa Informativa sulla privacy, contattaci:</p>
      <ul>
        <li>Email: <a href="mailto:contact@echoshifters.com">contact@echoshifters.com</a></li>
        <li>Sito web: <a href="https://echoshifters.com" target="_blank" rel="noopener noreferrer">https://echoshifters.com</a></li>
      </ul>

      <h2>Modifiche a questa informativa</h2>
      <p>Possiamo aggiornare la presente Informativa di tanto in tanto. Ti informeremo di eventuali modifiche pubblicando la nuova Informativa su questa pagina e aggiornando la data di "Ultimo aggiornamento" in cima.</p>
      <p>Ti consigliamo di rivedere periodicamente questa Informativa. Le modifiche sono efficaci dal momento della pubblicazione su questa pagina.</p>
    `,
  },
}

const LEGAL_I18N = {
  en: {
    pages: LEGAL_PAGES,
    back: '← Back to home', eyebrow: 'ECHOSHIFTERS / Legal', title: 'Terms &<br><em>privacy.</em>',
    lead: 'Everything legal, in one place. Part A is the terms of use, Part B is the privacy policy. Each part carries its own last-updated date.',
  },
  it: {
    pages: LEGAL_PAGES_IT,
    back: '← Torna alla home', eyebrow: 'ECHOSHIFTERS / Note legali', title: 'Termini &<br><em>privacy.</em>',
    lead: 'Tutto ciò che è legale, in un unico posto. La Parte A contiene i termini di utilizzo, la Parte B l\'informativa sulla privacy. Ogni parte riporta la propria data di ultimo aggiornamento.',
  },
}
let legalLang = localStorage.getItem('echoshifters-legal-lang') === 'it' ? 'it' : 'en'

function renderLegalPage(focusPart) {
  const i18n = LEGAL_I18N[legalLang] || LEGAL_I18N.en
  document.documentElement.lang = legalLang === 'it' ? 'it' : 'en'
  const parts = Object.entries(i18n.pages).map(([key, page]) => `<div class="legal-part" id="part-${key}"><h2 class="legal-part-title">${page.title.replace('<br>', ' ')}</h2><p class="legal-updated">${page.updated}</p>${page.body}</div>`).join('')
  const langButton = legalLang === 'it'
    ? '<button type="button" class="lang-toggle" data-legal-lang="en" aria-label="Switch to English">English</button>'
    : '<button type="button" class="lang-toggle" data-legal-lang="it" aria-label="Passa all\'italiano">Italiano</button>'
  document.querySelector('main').innerHTML = `<section class="page-view legal-page"><div class="legal-top"><a class="back-link" href="#home">${i18n.back}</a>${langButton}</div><div class="eyebrow">${i18n.eyebrow}</div><h1>${i18n.title}</h1><p class="page-lead">${i18n.lead}</p><div class="legal">${parts}</div></section>`
  // The language toggle sits in the top-right corner of the legal page and
  // switches the whole page between English and Italian.
  document.querySelector('.legal-page .lang-toggle')?.addEventListener('click', (event) => {
    legalLang = event.currentTarget.dataset.legalLang === 'en' ? 'en' : 'it'
    localStorage.setItem('echoshifters-legal-lang', legalLang)
    renderLegalPage()
  })
  window.scrollTo({ top: 0, behavior: 'smooth' })
  const target = focusPart && document.getElementById(`part-${focusPart}`)
  if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'start' }), 80)
}

function renderArticlesPage() {
  if (!hasAccount()) return renderLockedPage('The journal')
  document.querySelector('main').innerHTML = `<section class="page-view"><a class="back-link" href="#home">← Back to home</a><div class="eyebrow">The journal</div><h1>Top<br><em>news.</em></h1><p class="page-lead">The latest stories from the journal, featuring a mix of videos and image carousels, each accompanied by its full caption.</p>${pageSearchHTML()}${feedToggleHTML()}<div id="viewable-feed" class="carousel-feed" data-feed="view"><div class="empty"><div class="empty-mark">✦</div><h3>Loading the journal…</h3></div></div><div class="empty" id="article-empty" hidden><div class="empty-mark">✦</div><h3>No articles yet.</h3><p>Our first stories are on their way.</p><button class="primary" id="article-auth">Sign in to the journal →</button></div></section>`
  bindHomeButtons()
  bindFeedToggle()
  bindPageSearch()
  loadCarouselFeed()
}

function markActiveNav(hash) {
  const key = hash.replace(/^#/, '')
  document.querySelectorAll('.nav a[data-page], .footer-links a[data-page]').forEach((link) => {
    const page = link.dataset.page
    // Topic pages belong to the Topics index.
    const matches = key === page || (page === 'page/topics' && key.startsWith('page/topic/'))
    link.classList.toggle('active', matches)
    if (matches) link.setAttribute('aria-current', 'page')
    else link.removeAttribute('aria-current')
  })
}

const LEGACY_PAGE_ROUTES = { contact: 'contact', about: 'about', articles: 'articles', topics: 'topics', newsletter: 'newsletter', legal: 'legal' }

// ---- Per-route SEO ---------------------------------------------------------
// The app is a hash-router SPA: every view lives at the canonical homepage URL
// (https://echoshifters.com/), so each view gets a unique title and meta
// description (no duplicate titles across views) and the canonical stays on
// the homepage. Titles/descriptions only reflect content that actually exists
// in the app — no invented copy.
const SEO_SITE = 'ECHOSHIFTERS'
const SEO_TITLE_SUFFIX = ` — ${SEO_SITE}`
function setPageMeta(title, description) {
  document.title = title
  let meta = document.querySelector('meta[name="description"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.setAttribute('name', 'description')
    document.head.appendChild(meta)
  }
  if (description && meta.getAttribute('content') !== description) meta.setAttribute('content', description)
}

function handleRoute() {
  const hash = location.hash || '#home'
  markActiveNav(hash)
  // The legal page is the only page with a language toggle; everywhere else
  // the document stays in English.
  if (!hash.startsWith('#page/legal') && !hash.startsWith('#page/terms') && !hash.startsWith('#page/privacy')) document.documentElement.lang = 'en'
  if (hash === '#home' || hash === '#') {
    setPageMeta(`ECHOSHIFTERS — Ideas After Dark | Independent Curated Journal`, 'ECHOSHIFTERS is an independent curated journal of sharp ideas, thoughtful stories, and visual culture — covering AI, business, finance, lifestyle, politics, science, technology, and wellness.')
    renderHome()
    return
  }
  // The admin page has its own password gate (ADMIN_PASSWORD on the server),
  // so it does not depend on a member account. Any visitor who opens the link
  // without a valid admin session only sees the password prompt.
  if (hash === '#page/admin/youtube' || hash.startsWith('#page/admin/youtube?')) {
    setPageMeta(`YouTube Publishing${SEO_TITLE_SUFFIX}`, 'Connect YouTube, control automatic Reel publishing, and review uploads.')
    return renderYouTubeAdminPage()
  }
  // Everything below this line requires an account: articles, topics, stories.
  if (!hasAccount()) {
    if (!clerkReady) {
      // Clerk has not finished loading yet (slow phone, or just back from the
      // sign-in redirect). Show the loading state instead of "members only";
      // loadClerk() re-routes as soon as the session is known.
      setPageMeta(`Members Area${SEO_TITLE_SUFFIX}`, 'For members of ECHOSHIFTERS: sign in or create a free account to read the full journal, follow topics, and search every story.')
      const m = document.querySelector('main')
      if (m && !m.querySelector('.loading-members')) m.innerHTML = '<section class="page-view loading-members"><div class="empty"><div class="empty-mark">✦</div><h3>Checking your membership…</h3></div></section>'
      return
    }
    setPageMeta(`Members Area${SEO_TITLE_SUFFIX}`, 'For members of ECHOSHIFTERS: sign in or create a free account to read the full journal, follow topics, and search every story.')
    if (hash.startsWith('#article/')) return renderLockedPage('That story')
    if (hash === '#page/articles') return renderLockedPage('The journal')
    if (hash === '#page/topics') return renderLockedPage('The topic index')
    if (hash.startsWith('#page/topic/')) return renderLockedPage('That topic')
  }
  if (hash.startsWith('#article/')) {
    if (window.__echoshiftersCarousels) openArticle(hash.slice(9))
    return
  }
  const key = hash.slice(1)
  if (key === 'page/about') { setPageMeta(`About${SEO_TITLE_SUFFIX}`, 'Learn about ECHOSHIFTERS: an independent publication that tracks breaking coverage across trusted global publishers, cross-verifying facts as stories unfold.'); return renderAboutPage() }
  if (key === 'page/topics') { setPageMeta(`Topics${SEO_TITLE_SUFFIX}`, 'Browse every ECHOSHIFTERS topic, from AI and Business to Finance, Lifestyle, Politics, Science, Technology, and Wellness, and open its index of articles.'); return renderTopicsPage() }
  if (key.startsWith('page/topic/')) {
    const slug = decodeURIComponent(key.slice('page/topic/'.length) || '')
    const name = buildTopicsData().find((t) => topicToSlug(t.name) === slug)?.name || TOPIC_LEGACY[slug]
    setPageMeta(`${name || 'Topic'} stories${SEO_TITLE_SUFFIX}`, name ? `Stories filed under ${name} in the ECHOSHIFTERS journal — sharp ideas, thoughtful stories, and visual culture.` : 'That subject does not have its own index page — browse every story in the ECHOSHIFTERS journal instead.')
    return renderTopicPage(key.slice('page/topic/'.length))
  }
  if (key === 'page/newsletter') { setPageMeta(`The Biweekly Dispatch${SEO_TITLE_SUFFIX}`, 'The biweekly ECHOSHIFTERS dispatch is on its way: one thoughtful note every two weeks, no noise, no rush. Signups open when the first issue is ready.'); return renderNewsletterPage() }
  if (key === 'page/contact') { setPageMeta(`Contact${SEO_TITLE_SUFFIX}`, 'Get in touch with the ECHOSHIFTERS desk — questions, pitches, partnerships, and sponsorships. Write to contact@echoshifters.com.'); return renderContactPage() }
  if (key === 'page/legal') { setPageMeta(`Legal, Terms & Privacy${SEO_TITLE_SUFFIX}`, 'Everything legal, in one place: the ECHOSHIFTERS terms of use and privacy policy, each with its own last-updated date.'); return renderLegalPage() }
  if (key === 'page/terms') { setPageMeta(`Terms of Use${SEO_TITLE_SUFFIX}`, 'The terms of use for ECHOSHIFTERS.'); return renderLegalPage('terms') }
  if (key === 'page/privacy') { setPageMeta(`Privacy Policy${SEO_TITLE_SUFFIX}`, 'How ECHOSHIFTERS collects, uses, and safeguards your information.'); return renderLegalPage('privacy') }
  if (key === 'page/articles') { setPageMeta(`The Journal${SEO_TITLE_SUFFIX}`, 'The latest stories from the journal, featuring a mix of videos and image carousels, each accompanied by its full caption.'); return renderArticlesPage() }
  // A bare fragment (#contact, #about) — legacy links, shared URLs, or a
  // hand-typed hash. Send it to the real page instead of dumping the visitor
  // on the homepage with no explanation.
  if (LEGACY_PAGE_ROUTES[key]) {
    location.replace(`#page/${LEGACY_PAGE_ROUTES[key]}`)
    return
  }
  setPageMeta(`ECHOSHIFTERS — Ideas After Dark | Independent Curated Journal`, 'ECHOSHIFTERS is an independent curated journal of sharp ideas, thoughtful stories, and visual culture — covering AI, business, finance, lifestyle, politics, science, technology, and wellness.')
  renderHome()
}

function readTime(carousel) {
  // The merged index embeds caption_text inline, so this stays synchronous.
  const caption = String(carousel?.caption_text || '')
  const slides = Array.isArray(carousel?.slides) ? carousel.slides : []
  const text = [
    slides.map((s) => s?.text).filter(Boolean),
    caption,
  ].flat().join(' ')
  const words = text.trim().split(/\s+/).filter(Boolean).length
  const perMinute = 200
  const minutes = Math.max(1, Math.round((words || 1) / perMinute))
  return `${minutes} min read`
}

function safeText(value) {
  const el = document.createElement('span')
  el.textContent = value ?? ''
  return el.innerHTML
}

function mediaUrl(file) {
  if (!file) return ''
  const normalized = String(file).replaceAll('\\\\', '/').replace(/^\.\//, '')
  // Absolute URLs (blob stores, CDNs) pass through untouched.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(normalized)) return normalized
  return normalized.startsWith('/') ? normalized : `/${normalized}`
}

function articleTitle(carousel) {
  return displayText(carousel.slides?.find((slide) => slide.id === 'title_text')?.text)?.trim() || `The late story · ${carousel.id}`
}

// Category prefixes like "AUTOMOTIVE STORIES:", "TECH & MEDIA:" or "RISKY
// BUSINESS TECHNOLOGY:" are posting-pipeline metadata, not reader-facing copy.
// Stripped everywhere text is displayed; the raw data keeps them untouched.
const CATEGORY_PREFIX_RE = /^\s*[A-Z][A-Z0-9 &+'\/\-]{2,40}\s*:\s*/
function displayText(value) {
  return String(value ?? '').replace(CATEGORY_PREFIX_RE, '')
}

// Titles should stay short enough to fit on one or two lines (about 52
// characters). A long title is cut at a natural break — the end of its first
// sentence, or a clause boundary — so it reads as a complete phrase and never
// ends on a dangling word like "from", "of" or "while".
const TITLE_MAX_LENGTH = 60
// Words a sentence cannot end on (the title would dangle): articles,
// prepositions, conjunctions, auxiliaries.
const TITLE_WEAK_END = new Set(['a', 'an', 'the', 'of', 'in', 'on', 'to', 'for', 'with', 'by', 'from', 'at', 'as', 'and', 'or', 'but', 'that', 'than', 'into', 'over', 'after', 'before', 'while', 'when', 'where', 'which', 'who', 'whose', 'what', 'if', 'about', 'against', 'between', 'through', 'during', 'without', 'within', 'upon', 'toward', 'towards', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'its', 'their', 'his', 'her', 'our', 'your', 'this', 'these', 'those', 'not', 'no', 'more', 'most', 'will', 'would', 'can', 'could', 'should', 'may', 'might', 'despite', 'amid', 'unlike', 'every', 'all', 'some', 'any'])
// Function words inside a phrase: a clause ("South Korea rolled out AI for
// All") has several of these, a bare label ("Same order") has none.
const TITLE_CLAUSE_GLUE_RE = /\b(?:of|to|in|on|for|with|by|from|at|that|which|who|as|is|are|was|were|has|have|had|will|would|can|could|might|not|its|their|his|her|our|your|into|over|after|before|between|through|than)\b/i
// A verb somewhere in a phrase, to tell a clause ("Dark Energy Survey finds
// flaws") from a noun phrase ("... in human spaceflight").
const TITLE_HAS_VERB_RE = /\b(?:is|are|was|were|has|have|had|can|could|will|would|aims|aimed|seems|seemed|found|find|finds|shows|show|showed|says|said|made|make|makes|took|take|takes|keeps|kept|lost|lose|loses|gets|got|became|become|becomes|built|holds|hold|means|known|calls|called|leads|led|saw|seen|sees|grows|grew|links|linked|rolled|rolls|cuts|drops|dropped|rises|rose|falls|fell|wants|wanted|uses|used|helps|helped|turns|turned|adds|added|warns|warned|reveals|revealed|plans|planned|launches|launched|faces|faced|claims|claimed|tracks|tracked|captures|captured|brings|brought|sets|puts|runs|ran|fails|failed|works|worked|creates|created|changes|changed|stays|stayed|asks|asked|tells|told|tries|tried|needs|needed|offers|offered|opens|opened|closes|closed|starts|started|ends|ended|wins|won|lives|lived|dies|died|comes|came|goes|went|looks|looked|feels|felt|believes|thinks|thought|knows|knew|reports|reported|stands|stood|sits|sat|lies|carries|carried|draws|drew|sends|sent|buys|bought|sells|sold|pays|paid|costs|hit|hits|beats|beat|breaks|broke|spends|spent|writes|wrote|reads|read|speaks|spoke|walks|walked|moves|moved|stops|stopped|begins|began|continues|continued|remains|remained|appears|appeared|includes|included|requires|required|allows|allowed|prevents|prevented|reduces|reduced|increases|increased|protects|protected|threatens|threatened|kills|killed|saves|saved|plan|plans|found|finds|launched|unveiled|rolled|proposed|called|dismantled|requires|needs)\b/i
// Punctuation that ends a list item or a heading, not a clause.
const TITLE_LIST_END_RE = /(?:\band|or|,)$|\.{3}$/i

function shortenTitle(raw) {
  const clean = (s) => s.replace(/[\s,;:\-–—]+$/, '').trim()
  const wordsOf = (s) => s.split(/\s+/).filter(Boolean)
  const lastWord = (s) => { const w = wordsOf(s).pop() || ''; return w.toLowerCase().replace(/[^a-z]/g, '') }
  const text = String(raw || '').replace(/\s+/g, ' ').trim()
  if (text.length <= TITLE_MAX_LENGTH) return clean(text)
  // Titles cut from a long sentence are capped shorter than a whole sentence
  // that already fits, so a full headline is kept intact and only long ones
  // get trimmed.
  const CUT_MAX = Math.min(TITLE_MAX_LENGTH, 48)
  // Index of the end of the first sentence (its period), if any.
  const sentenceEnd = (from = 0) => {
    for (let i = from; i < text.length; i++) {
      if (!'!?'.includes(text[i]) && text[i] !== '.') continue
      // A period is a full stop only at the end or before a space and a
      // capital/quote — "U.S." and "1.5" are not sentence ends.
      const next = text.slice(i + 1, i + 3)
      if (i === text.length - 1 || /^\s/.test(next)) {
        if (text[i] === '.' && /\d/.test(text[i - 1] || '')) continue
        return i + 1
      }
    }
    return -1
  }
  // Candidate cut points: the end of a sentence, a punctuation boundary
  // (", ", "; ", ": ", " — "), or the start of a new clause after a
  // clause keyword. Each candidate is the text before that point.
  const candidates = []
  const add = (end, priority, limit = CUT_MAX) => {
    const piece = clean(text.slice(0, end))
    if (!piece || piece.length > limit) return
    if (wordsOf(piece).length < 3) return
    if (TITLE_WEAK_END.has(lastWord(piece))) return
    if ((piece.match(/\(/g) || []).length > (piece.match(/\)/g) || []).length) return
    candidates.push({ piece, end, priority })
  }
  // 1. Sentences: a first sentence that stands on its own is the best title.
  let cursor = 0
  while (cursor < text.length) {
    const end = sentenceEnd(cursor)
    if (end === -1) break
    const piece = text.slice(cursor, end).trim()
    // A short label or fragment sentence ("Same order: agree.") is not a
    // title: it only counts when it is a full statement with glue words.
    if (piece.length >= 26 && TITLE_CLAUSE_GLUE_RE.test(piece) && !TITLE_LIST_END_RE.test(piece)) add(end, 3, TITLE_MAX_LENGTH)
    cursor = end
  }
  // 2. Punctuation boundaries and clause keywords ("... aims / to overhaul
  //    ...", "... exposed / to a potential ..."). A punctuation break must
  //    come after a real clause (glue words); a keyword break is allowed
  //    after a subject + verb ("Dark Energy Survey finds flaws / in ...") but
  //    not inside a noun phrase that has no verb yet ("... in human").
  const boundaryRe = /[,;:]\s|\s[–—]\s|\s(?:while|when|where|as|but|that|which|because|to|for|with|from|in|on|at|by|into|over|despite|after|before|if|inside|amid|unlike|without)\s/g
  let m
  while ((m = boundaryRe.exec(text))) {
    const before = text.slice(0, m.index)
    const isPunct = /^[,;:\s–—]/.test(text[m.index]) || /^\s[–—]\s/.test(text.slice(m.index, m.index + 3))
    // A list item ("Anthropic, OpenAI, and Meta") is not a clause end.
    if (TITLE_LIST_END_RE.test(before.trim())) continue
    // Inside a list — before its "and" / "or" item ("Anthropic, OpenAI, and
    // Meta dismantled ...") — there is no clause to cut at.
    if (/\s(?:and|or)\s*$/.test(before)) continue
    if (/,\s*(?:and|or)\s+\S+\s*$/.test(before)) continue
    // A colon is a heading break ("South Korea rolled out AI for All: ...")
    // only when the part before it is a full statement — and it wins, as the
    // heading is the story in one line.
    if (text[m.index] === ':') {
      if (TITLE_CLAUSE_GLUE_RE.test(before)) add(m.index, 4)
      continue
    }
    // A keyword break needs a verb before it (not just a noun phrase).
    if (!isPunct && !TITLE_HAS_VERB_RE.test(before)) continue
    add(m.index, isPunct ? 2 : 1)
  }
  // Prefer a complete statement (sentence/heading), then the latest boundary;
  // if none, a word cut.
  candidates.sort((a, b) => (b.priority - a.priority) || (b.end - a.end))
  if (candidates.length) return candidates[0].piece
  const words = wordsOf(text.slice(0, CUT_MAX + 1))
  words.pop() // the last word may have been cut in half
  while (words.length > 1 && TITLE_WEAK_END.has(words[words.length - 1].toLowerCase().replace(/[^a-z]/g, ''))) words.pop()
  return clean(words.join(' '))
}

function isFragmentTitle(text) {
  return /[A-Za-z]$/.test(text) && text.length >= 100
}

// The title of a story is the big text the reader sees first:
//   - posts (carousels): the overlay text on the FIRST slide (`slides[0].text`),
//   - videos (reels): the first big text on the first frame (stored as the
//     first caption line by the sync).
// It is shown in full — no artificial cutting — so the title matches what is
// written on the first slide/frame. Only when the stored first-slide text is a
// cut-off fragment (legacy 120-character caption slices) does it fall back to
// the caption's first sentence.
function firstCaptionSentence(captionText) {
  const text = String(captionText || '')
    .split('\n')
    .map((line) => displayText(line).trim())
    .find((line) => line && !/^Follow\b/i.test(line))
  if (!text) return ''
  const match = text.match(/^.+?[.!?](?=\s|$)/)
  return (match ? match[0] : text).trim()
}

function bestTitle(carousel) {
  const slides = Array.isArray(carousel.slides) ? carousel.slides : []
  const first = displayText(slides[0]?.text).trim()
  // A real first-slide text (the overlay) is used exactly as authored.
  if (first && !isFragmentTitle(first)) return first
  // A legacy fragment / empty first-slide text: use the caption's first sentence.
  const sentence = firstCaptionSentence(carousel.caption_text)
  if (sentence && !isFragmentTitle(sentence)) return sentence
  return first || sentence || ''
}

// A post's permalink with /media/ appended serves the still image for photo
// posts, but a reel returns 404 there — it is never a video source.
function isPlayableVideoUrl(url) {
  const u = String(url || '')
  if (!/^https?:\/\//i.test(u)) return true
  return !/instagram\.com\/(reel|reels|p|tv)\/[^/]+\/media\/?($|\?)/i.test(u)
}

function articleImage(slide) {
  const file = mediaUrl(slide?.file)
  if (!file) return ''
  if (isVideoSlide(slide)) {
    // A reel has two possible sources: the Instagram video link (`fallback`, from
    // the sync's video_sources) and the file copied into /media/ when it was small
    // enough (the .mp4) or its poster (the .jpg). Instagram links expire after a
    // few days, so the copied file is the reliable one; the link is only used for
    // reels whose video was too large to copy, or as a fallback when a copy fails.
    const rawFallback = mediaUrl(slide?.fallback || '')
    const fallback = isPlayableVideoUrl(rawFallback) ? rawFallback : ''
    // `poster` (an image) is either the slide's own file (too-large reel kept as
    // poster) or the separate poster image the sync saved for a copied video.
    const posterFile = /\.jpe?g$/i.test(file) ? file : mediaUrl(slide?.poster || '')
    const poster = /\.jpe?g$/i.test(posterFile) ? ` poster="${safeText(posterFile)}"` : ''
    const copied = /\.mp4$/i.test(file)
    const link = fallback && fallback !== file ? fallback : copied ? '' : fallback
    if (copied && link) {
      // Both exist: play the copy, fall back to the live link only if it fails.
      return `<video src="${safeText(file)}"${poster} loop playsinline preload="metadata" data-reel="1" data-fallback="${safeText(link)}"></video>`
    }
    if (link) {
      // No copy: play Instagram's link directly. The poster shows while it loads
      // and stays on screen if the link has expired (the sync refreshes it).
      return `<video src="${safeText(link)}"${poster} loop playsinline preload="metadata" data-reel="1"></video>`
    }
    // No playable source and no copy: show the cover (an image, not a dead
    // <video> element) so the card still renders instead of an empty player.
    if (!copied) {
      return `<img src="${safeText(file)}" alt="${safeText(displayText(slide?.text) || 'Article slide')}">`
    }
    return `<video src="${safeText(file)}"${poster} loop playsinline preload="metadata" data-reel="1"></video>`
  }
  return `<img src="${safeText(file)}" alt="${safeText(displayText(slide?.text) || 'Article slide')}">`
}

// Some copied reels begin with black frames, so a paused <video> without a
// poster image shows a black preview until the visitor presses play. Once the
// metadata is in, step a fraction of a second in so a real frame is displayed.
function revealFirstFrame(video) {
  if (!video || video.dataset.frameRevealed === '1' || video.getAttribute('poster')) return
  const stamp = () => {
    if (video.dataset.frameRevealed === '1') return
    video.dataset.frameRevealed = '1'
    try {
      if (!video.currentTime && Number.isFinite(video.duration) && video.duration > 0.6) video.currentTime = 0.25
    } catch { /* seeking is best-effort */ }
  }
  if (video.readyState >= 1) stamp()
  else video.addEventListener('loadedmetadata', stamp, { once: true })
}

// Only one reel plays at a time: starting one pauses every other player on the
// page, so the journal never becomes a wall of simultaneous videos.
function pauseOtherReels(except) {
  document.querySelectorAll('video[data-reel]').forEach((video) => {
    if (video !== except && !video.paused) video.pause()
  })
}

// Wires one reel: starts paused, plays only when the visitor asks, and pauses
// when scrolled out of view (and never lets the card's link swallow the click).
function autoplayReel(root = document) {
  for (const video of root.querySelectorAll('video[data-reel]')) {
    if (video.dataset.reelWired === '1') continue
    video.dataset.reelWired = '1'
    revealFirstFrame(video)
    video.addEventListener('play', () => pauseOtherReels(video))
    // Remember where the visitor was reading if they scroll away mid-reel.
    if ('IntersectionObserver' in window) {
      const observer = new IntersectionObserver((entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting && !video.paused) video.pause()
        }
      }, { threshold: 0.25 })
      observer.observe(video)
    }
  }
}

// YouTube-style control bar under every reel: play/pause, a draggable seek
// bar with buffered track, elapsed/duration, and a sound toggle.
function reelControlsHTML() {
  return `<div class="reel-controls"><button type="button" class="reel-play" aria-label="Play">▶</button><div class="reel-scrub" role="slider" aria-label="Seek" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0" tabindex="0"><span class="reel-buffer"></span><span class="reel-progress"></span><span class="reel-knob"></span></div><span class="reel-time">0:00 / 0:00</span><button type="button" class="reel-mute" aria-label="Turn sound on">🔇</button></div>`
}

function formatTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00'
  const total = Math.floor(seconds)
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}

// Wires the control bar to the <video> next to it inside `container`.
function bindReelPlayer(container) {
  if (!container) return
  const video = container.querySelector('video')
  const controls = container.querySelector('.reel-controls')
  if (!video || !controls) return
  const playBtn = controls.querySelector('.reel-play')
  const scrub = controls.querySelector('.reel-scrub')
  const progress = controls.querySelector('.reel-progress')
  const buffer = controls.querySelector('.reel-buffer')
  const knob = controls.querySelector('.reel-knob')
  const time = controls.querySelector('.reel-time')
  const muteBtn = controls.querySelector('.reel-mute')

  const paint = () => {
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    const ratio = duration ? Math.min(1, video.currentTime / duration) : 0
    progress.style.width = `${ratio * 100}%`
    knob.style.left = `${ratio * 100}%`
    if (video.buffered.length) {
      const end = video.buffered.end(video.buffered.length - 1)
      buffer.style.width = `${duration ? Math.min(100, (end / duration) * 100) : 0}%`
    }
    time.textContent = `${formatTime(video.currentTime)} / ${formatTime(duration)}`
    scrub.setAttribute('aria-valuenow', String(Math.round(ratio * 100)))
    playBtn.textContent = video.paused ? '▶' : '❚❚'
    playBtn.setAttribute('aria-label', video.paused ? 'Play' : 'Pause')
    const isMuted = video.muted || video.volume === 0
    muteBtn.textContent = isMuted ? '🔇' : '🔊'
    muteBtn.setAttribute('aria-label', isMuted ? 'Turn sound on' : 'Mute')
  }

  playBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    if (video.paused) {
      // Starting a reel is a gesture: give it sound, and stop the others.
      pauseOtherReels(video)
      video.muted = false
      video.play().catch(() => {})
    } else {
      video.pause()
    }
  })
  // Clicking the video does NOT toggle playback: it opens the story page, like
  // every other post. Only the control bar underneath plays/pauses the reel.
  // (The card click handler in bindFeed handles opening the story.)

  muteBtn.addEventListener('click', (event) => {
    event.preventDefault()
    event.stopPropagation()
    video.muted = !video.muted
    if (!video.muted && video.volume === 0) video.volume = 1
    // Unmuting is a user gesture, so playback-with-sound is allowed from here.
    if (!video.muted && video.paused) video.play().catch(() => {})
    paint()
  })

  // Click or drag anywhere on the track to jump back and forth.
  const seekTo = (clientX) => {
    const duration = Number.isFinite(video.duration) ? video.duration : 0
    if (!duration) return
    const rect = scrub.getBoundingClientRect()
    const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width))
    video.currentTime = ratio * duration
    paint()
  }
  let dragging = false
  scrub.addEventListener('pointerdown', (event) => {
    event.preventDefault()
    dragging = true
    scrub.setPointerCapture?.(event.pointerId)
    seekTo(event.clientX)
  })
  scrub.addEventListener('pointermove', (event) => { if (dragging) seekTo(event.clientX) })
  scrub.addEventListener('pointerup', () => { dragging = false })
  scrub.addEventListener('pointercancel', () => { dragging = false })
  scrub.addEventListener('keydown', (event) => {
    const step = event.shiftKey ? 10 : 5
    if (event.key === 'ArrowRight') { video.currentTime = Math.min(video.duration || 0, video.currentTime + step); event.preventDefault() }
    if (event.key === 'ArrowLeft') { video.currentTime = Math.max(0, video.currentTime - step); event.preventDefault() }
  })

  // If a copied .mp4 fails to load, switch to the Instagram link once. This
  // keeps a reel playable even if its local copy is unreadable.
  video.addEventListener('error', () => {
    const fb = video.dataset.fallback
    if (fb && video.src !== fb && !video.dataset.usedFallback) {
      video.dataset.usedFallback = '1'
      video.src = fb
      video.load()
    }
  })
  for (const name of ['timeupdate', 'progress', 'loadedmetadata', 'durationchange', 'play', 'pause', 'volumechange', 'seeked']) {
    video.addEventListener(name, paint)
  }
  paint()
}

// A slide is a video when it says so or when its file is an mp4 (reels are
// published as one-slide stories).
function isVideoSlide(slide) {
  return slide?.kind === 'video' || /\.mp4$/i.test(String(slide?.file || ''))
}

// Cards say "1 reel" for a reel and "n frames" for a carousel — a one-slide
// reel is not five frames of reading material.
function mediaCountLabel(carousel) {
  const slides = Array.isArray(carousel?.slides) ? carousel.slides : []
  if (slides.length === 1 && isVideoSlide(slides[0])) return '1 reel'
  return `${slides.length} ${slides.length === 1 ? 'frame' : 'frames'}`
}

const captionCache = new Map()
async function getCaption(carousel) {
  if (captionCache.has(carousel.id)) return captionCache.get(carousel.id)
  // Most index entries embed the caption inline (caption_text); only fall back
  // to a fetch. Static captions come from the gated /content/ endpoint; IG
  // captions live behind the gated /media/ function.
  let caption = ''
  if (carousel.caption_text) {
    caption = carousel.caption_text
  } else {
    try {
      const path = String(carousel.caption || '')
      const url = path.startsWith('/media/') ? mediaUrl(path) : `/content/caption/${encodeURIComponent(carousel.id)}`
      const response = await fetch(url, { headers: { Accept: 'text/plain' } })
      // Accept only real text: dev servers answer unknown paths with the SPA's
      // HTML at status 200, which must not be shown as a caption.
      if (!response.ok || !(response.headers.get('content-type') || '').includes('text/plain')) throw new Error(`no caption for ${carousel.id}`)
      caption = await response.text()
    } catch {
      return 'Caption unavailable for this story.'
    }
  }
  captionCache.set(carousel.id, caption)
  return caption
}

// Which article ids a card/row opens: the carousel id, plus the published
// Instagram post id when one is known (posts whose own media id differs from
// the article id).
function articleAlias(carousel) {
  return carousel?.post?.media_id ? String(carousel.post.media_id) : ''
}

function feedRowHTML(carousel, index) {
  const title = bestTitle(carousel) || articleTitle(carousel)
  // Same topics as the grid cards (canonical topic labels, not raw hashtags).
  const tags = Array.isArray(carousel.tags) ? carousel.tags : []
  const topics = canonicalTopics(carousel)
  if (!topics.length) topics.push(...tags.map((tag) => displayTopic(tag)))
  return `<a class="article-row" href="#article/${safeText(carousel.id)}" data-article-id="${safeText(carousel.id)}" data-article-alias="${safeText(articleAlias(carousel))}" data-read-time="${safeText(readTime(carousel))}">
    <span class="row-index">${index + 1}</span>
    <span class="row-main"><h3>${safeText(title)}</h3>${topics.length ? `<div class="carousel-tags">${topics.slice(0, 2).map((topic) => `<span class="carousel-tag">${safeText(topic)}</span>`).join('')}</div>` : ''}</span>
    <span class="row-meta">${mediaCountLabel(carousel)} · ${readTime(carousel)}</span>
    <span class="row-arrow">↗</span>
  </a>`
}

// Feed entries that came straight from Instagram carry no slide files: their
// cover is the post's own permalink (or the account's media URL). When an
// entry has no cover at all, the post's permalink is used.
function withInstagramCover(carousel) {
  if (!carousel) return carousel
  const slides = Array.isArray(carousel.slides) ? carousel.slides : []
  if (slides.some((slide) => slide && (slide.file || slide.kind === 'video'))) return carousel
  const permalink = String(carousel.post?.permalink || carousel.permalink || '').split('?')[0].replace(/\/+$/, '')
  const cover = permalink ? `${permalink}/media/` : (carousel.media_url || carousel.thumbnail_url || '')
  if (!cover) return carousel
  const text = String(carousel.caption_text || '').split(/\r?\n/).map((line) => line.trim()).find((line) => line && !/^[A-Z][A-Z0-9 &+'\/-]{2,40}:$/.test(line)) || ''
  return { ...carousel, slides: [{ id: 'title_text', kind: /^video$/i.test(String(carousel.media_type || '')) ? 'video' : 'image', file: cover, text: text.slice(0, 120) }] }
}

function renderFeedInto(el, carousels, viewable) {
  if (!el) return
  carousels = (carousels || []).map(withInstagramCover)
  const useList = viewable && feedView === 'list'
  el.className = useList ? 'article-list' : 'carousel-feed'
  el.innerHTML = carousels.length
    ? (useList ? carousels.map(feedRowHTML).join('') : carousels.map(feedCardHTML).join(''))
    : '<div class="empty"><div class="empty-mark">✦</div><h3>Nothing here yet.</h3><p>Stories filed under this topic will appear here.</p></div>'
  bindFeed(el)
}

// Slide counter like "2 / 6" — no leading zeros (no "02 / 06").
function slideCounter(index, total) {
  return `${index + 1} / ${total}`
}

function feedCardHTML(carousel) {
  const slides = Array.isArray(carousel.slides) ? carousel.slides : []
  const tags = Array.isArray(carousel.tags) ? carousel.tags : []
  const topics = canonicalTopics(carousel)
  if (!topics.length) topics.push(...tags.map((tag) => displayTopic(tag)))
  const chips = topics.length ? `<div class="card-topics">${topics.slice(0, 2).map((topic) => `<span class="cover-topic">${safeText(topic)}</span>`).join('')}</div>` : ''
  const nav = slides.length > 1 ? `<button class="cover-nav left" type="button" aria-label="Previous image">←</button><button class="cover-nav right" type="button" aria-label="Next image">→</button>` : ''
  const source = (carousel.video_sources || []).find((s) => s.slide === (slides[0] || {}).id)
  const title = bestTitle(carousel)
  // Empty cover slides fall back to the story title as their alt text.
  const rawFirstText = displayText((slides[0] || {}).text).trim()
  const firstSlide = { ...(slides[0] || {}), text: (rawFirstText && !isFragmentTitle(rawFirstText)) ? (slides[0] || {}).text : title }
  if (source?.url) firstSlide.fallback = source.url
  const counterText = (index = 0) => slideCounter(index, slides.length)
  // A single-slide post (reel) has no counter: "1 / 1" is useless.
  const counter = slides.length > 1 ? `<span class="article-count">${counterText(0)}</span>` : ''
  return `<a class="article-card" href="#article/${safeText(carousel.id)}" data-article-id="${safeText(carousel.id)}" data-article-alias="${safeText(articleAlias(carousel))}" data-read-time="${safeText(readTime(carousel))}">
    ${chips}<div class="article-cover" data-index="0" data-slides="${encodeURIComponent(JSON.stringify(slides.map((s) => s.file).filter(Boolean)))}" data-kinds="${encodeURIComponent(JSON.stringify(slides.map((s) => (isVideoSlide(s) ? 'video' : 'image'))))}" data-sources="${encodeURIComponent(JSON.stringify(slides.map((s) => (carousel.video_sources || []).find((v) => v.slide === s.id)?.url || '')))}" data-posters="${encodeURIComponent(JSON.stringify(slides.map((s) => s.poster || '')))}">${nav}<span class="cover-slide">${articleImage(firstSlide)}</span>${isVideoSlide(firstSlide) ? `<span class="reel-cover-controls">${reelControlsHTML()}</span>` : ''}${counter}<span class="article-open">Open story ↗</span></div><span class="card-read-time">${readTime(carousel)}</span>
  </a>`
}

// Warm the browser cache with the slides on either side of the current one,
// so the next/previous step finds its image already decoded and swaps
// instantly. Only image slides are preloaded (a video preload would compete
// for bandwidth), and each URL is preloaded once.
const preloadedUrls = new Set()
function preloadImage(url) {
  const u = mediaUrl(url)
  if (!u || preloadedUrls.has(u)) return
  preloadedUrls.add(u)
  const img = new Image()
  img.decoding = 'async'
  img.src = u
}
function preloadAdjacentSlides(slides, index) {
  const count = slides.length
  if (count < 2) return
  for (const offset of [1, -1]) {
    const slide = slides[(index + offset + count) % count]
    if (!slide || !slide.file || isVideoSlide(slide)) continue
    preloadImage(slide.file)
  }
}

function flipCover(cover, dir) {
  if (!cover) return false
  const files = JSON.parse(decodeURIComponent(cover.dataset.slides || '[]'))
  if (!files.length) return false
  const kinds = JSON.parse(decodeURIComponent(cover.dataset.kinds || '[]'))
  const sources = JSON.parse(decodeURIComponent(cover.dataset.sources || '[]'))
  const posters = JSON.parse(decodeURIComponent(cover.dataset.posters || '[]'))
  const index = (Number(cover.dataset.index || 0) + dir + files.length) % files.length
  cover.dataset.index = index
  const kind = kinds[index] || (/\.mp4$/i.test(files[index] || '') ? 'video' : 'image')
  const isVideo = kind === 'video'
  // Swap only the image element, after the new one has decoded: the old
  // frame stays on screen until the new one is ready, so the cover never
  // flashes black or re-lays out while navigating.
  const holder = document.createElement('div')
  holder.innerHTML = articleImage({ file: files[index], kind, fallback: sources[index], poster: posters[index] || '', text: '' })
  const next = holder.firstElementChild
  const slideBox = cover.querySelector('.cover-slide')
  const commit = () => {
    if (!next || !slideBox) return
    slideBox.replaceChildren(next)
    // A reel needs its control bar after the video was swapped in.
    const existing = cover.querySelector('.reel-cover-controls')
    if (isVideo) {
      if (!existing) cover.insertAdjacentHTML('beforeend', `<span class="reel-cover-controls">${reelControlsHTML()}</span>`)
      bindReelPlayer(cover)
      autoplayReel(cover)
    } else if (existing) {
      existing.remove()
    }
    const count = cover.querySelector('.article-count')
    if (count) count.textContent = slideCounter(index, files.length)
    preloadCoverNeighbors(cover, files, kinds, index)
  }
  if (next && !isVideo && typeof next.decode === 'function') next.decode().then(commit, commit)
  else commit()
  return true
}

function preloadCoverNeighbors(cover, files, kinds, index) {
  const count = files.length
  if (count < 2) return
  for (const offset of [1, -1]) {
    const i = (index + offset + count) % count
    if (kinds[i] === 'video' || /\.mp4$/i.test(files[i] || '')) continue
    preloadImage(files[i])
  }
}

function bindCoverSwipe(cover) {
  if (!cover || !('ontouchstart' in window)) return
  let startX = null
  let startY = null
  cover.addEventListener('touchstart', (event) => {
    const touch = event.touches[0]
    startX = touch.clientX
    startY = touch.clientY
  }, { passive: true })
  cover.addEventListener('touchend', (event) => {
    if (startX === null) return
    const touch = event.changedTouches[0]
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY
    startX = null
    startY = null
    // Require a decisive horizontal swipe so vertical page scrolling is never hijacked.
    if (Math.abs(dx) < 45 || Math.abs(dx) < Math.abs(dy) * 1.2) return
    cover.dataset.swipedAt = Date.now()
    flipCover(cover, dx < 0 ? 1 : -1)
  }, { passive: true })
}

// Reels on a card get the same control bar as the story view. Their video is
// swapped in by flipCover, so the bar is rebound after every flip.
function bindCoverReel(cover) {
  if (!cover || !cover.querySelector('.reel-controls')) return
  bindReelPlayer(cover)
  if (cover.dataset.reelBound === '1') return
  cover.dataset.reelBound = '1'
}

function bindFeed(feed) {
  if (!feed) return
  feed.querySelectorAll('.article-cover').forEach((cover) => {
    bindCoverSwipe(cover)
    bindCoverReel(cover)
    // Warm the second slide of multi-image covers so the first flip is instant.
    try {
      const files = JSON.parse(decodeURIComponent(cover.dataset.slides || '[]'))
      const kinds = JSON.parse(decodeURIComponent(cover.dataset.kinds || '[]'))
      if (files.length > 1 && kinds[1] !== 'video' && !/\.mp4$/i.test(files[1] || '')) preloadImage(files[1])
    } catch { /* malformed data attribute: nothing to preload */ }
  })
  // Covers are silent until the visitor interacts (a grid of playing sound
  // would be hostile); the control bar unlocks audio per card.
  autoplayReel(feed)
  feed.onclick = (event) => {
    // The control bar belongs to the video, not the card: clicking play, the
    // scrub bar or the sound button must never open the story.
    if (event.target.closest('.reel-controls')) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    // A swipe that flipped a cover shouldn't also trigger the card's article link.
    const cover = event.target.closest('.article-cover')
    if (cover && Date.now() - Number(cover.dataset.swipedAt || 0) < 600) {
      event.preventDefault()
      return
    }
    const nav = event.target.closest('.cover-nav')
    if (nav) {
      event.preventDefault()
      flipCover(nav.closest('.article-cover'), nav.classList.contains('left') ? -1 : 1)
      return
    }
    const card = event.target.closest('[data-article-id]')
    if (!card) return
    event.preventDefault()
    // Open by the id in the URL (article id, or its published Instagram id).
    const target = decodeURIComponent((card.getAttribute('href') || '').replace(/^#article\//, '')) || card.dataset.articleId
    trackEvent('article_open', { article_id: card.dataset.articleId })
    location.hash = `article/${target}`
  }
}

// A story can be opened by its article id or by the Instagram media id of the
// post it was published as — both must find the same carousel.
function findArticle(id) {
  const key = String(id)
  return (window.__echoshiftersCarousels || []).find((item) => String(item.id) === key) || (window.__echoshiftersCarousels || []).find((item) => String(item.post?.media_id || '') === key)
}

function renderTopicPage(rawSlug) {
  if (!hasAccount()) return renderLockedPage('That topic')
  const slug = decodeURIComponent(rawSlug || '')
  // Legacy topic slugs (arts/economy/markets) redirect to the topic that absorbed them.
  const topicName = buildTopicsData().find(({ name }) => topicToSlug(name) === slug)?.name || TOPIC_LEGACY[slug]
  // Only the catalog topics have an index page. A removed topic (Culture, Health,
  // Sports, Environment) or an unknown slug sends the visitor back to
  // the topic list; its stories still live in the general journal.
  if (!topicName) {
    document.querySelector('main').innerHTML = `<section class="page-view"><a class="back-link" href="#page/topics">← All topics</a><div class="eyebrow">Topic index</div><h1>Topic not<br><em>listed.</em></h1><p class="page-lead">That subject does not have its own index page. Its stories are still in the journal — browse everything on the articles page.</p><div class="actions"><a class="primary" href="#page/articles">Open the journal →</a><a class="secondary" href="#page/topics">All topics</a></div></section>`
    return
  }
  const articles = (window.__echoshiftersCarousels || []).filter((carousel) => canonicalTopics(carousel).includes(topicName))
  const count = articles.length
  document.querySelector('main').innerHTML = `<section class="page-view"><a class="back-link" href="#page/topics">← All topics</a><div class="eyebrow">Topic index</div><h1>${safeText(topicName || slug)}</h1><p class="page-lead">${count ? `${count} ${count === 1 ? 'story' : 'stories'} filed under ${safeText(topicName)}.` : 'No stories filed under this topic yet, check back soon.'}</p>${pageSearchHTML(count ? `Search ${count} ${count === 1 ? 'story' : 'stories'} in ${safeText(topicName)}…` : 'Search stories…')}${feedToggleHTML()}<div id="topic-feed" class="carousel-feed" data-feed="view"></div></section>`
  renderFeedInto(document.querySelector('#topic-feed'), articles, true)
  bindPageSearch()
  bindFeedToggle()
}

// fetch JSON but never blow up on HTML/404/dev-server fallbacks; returns
// 'unauthorized' for 401, null for anything unusable, parsed JSON otherwise.
async function fetchJsonSafe(url) {
  try {
    const response = await fetch(url)
    if (response.status === 401) return 'unauthorized'
    if (!response.ok) return null
    const type = response.headers.get('content-type') || ''
    if (!type.includes('json')) return null
    return await response.json()
  } catch {
    return null
  }
}

function renderMembersFeedState() {
  document.querySelectorAll('[data-feed]').forEach((el) => {
    el.innerHTML = `<div class="empty locked-teaser"><div class="empty-mark">✦</div><h3>The journal is for members.</h3><p>Create a free account to read the latest stories.</p><button class="primary" data-auth-trigger>Create a free account →</button></div>`
    el.querySelector('[data-auth-trigger]')?.addEventListener('click', () => openAuth())
  })
}

async function loadCarouselFeed() {
  const feed = document.querySelector('#carousel-feed')
  try {
    // One gated endpoint returns the merged index (static + Instagram, IG
    // first). The server only answers for verified Clerk sessions.
    let data = await fetchJsonSafe('/content/carousels/index.json')
    if (data === 'unauthorized') {
      renderMembersFeedState()
      return
    }
    if (!data) {
      // Dev fallback: plain `vite` has no Netlify functions, so the gated
      // endpoint doesn't exist. Read the static files directly (they still
      // exist in public/ during dev; production strips them and has /content).
      const [staticData, igData] = await Promise.all([
        fetchJsonSafe('/carousels/index.json'),
        fetchJsonSafe('/media/index.json'),
      ])
      const staticCarousels = staticData && Array.isArray(staticData.carousels) ? staticData.carousels : []
      const igCarousels = igData && Array.isArray(igData.carousels) ? igData.carousels : []
      const seen = new Set()
      data = { carousels: [...igCarousels, ...staticCarousels].filter((c) => (seen.has(c.id) ? false : (seen.add(c.id), true))) }
    }
    const carousels = Array.isArray(data.carousels) ? data.carousels : []
    // The dev fallback bypasses the server gate, so enforce the client gate
    // here too — signed-out visitors see the teaser, never the feed.
    if (!hasAccount()) {
      renderMembersFeedState()
      return
    }
    // The poller compares the raw Instagram index ids against what the feed
    // already shows. A merged entry may carry the static copy's id with the
    // IG post id in `post.media_id`, so both count as "already shown" —
    // otherwise every static copy of an IG post looked like a new story.
    __echoshiftersIgIds = new Set()
    for (const c of carousels) {
      __echoshiftersIgIds.add(String(c.id))
      if (c.post?.media_id) __echoshiftersIgIds.add(String(c.post.media_id))
    }
    if (!carousels.length) throw new Error('No carousel data')
    window.__echoshiftersCarousels = carousels.map(withInstagramCover)
    window.__echoshiftersGetCaption = getCaption
    // A 401 never reaches here (early return), so anyone rendering the feed is
    // signed in — the server already checked the Clerk session.
    document.querySelectorAll('[data-feed]').forEach((el) => renderFeedInto(el, el.dataset.feed === 'home' ? carousels.slice(0, 6) : carousels, el.dataset.feed === 'view'))
    refreshSearchIndex()
  } catch (error) {
    if (feed) feed.innerHTML = ''
    const empty = document.querySelector('#article-empty')
    if (empty) empty.hidden = false
    console.warn('Could not load carousel feed', error)
  }
}

// Poll the live index so new Instagram posts appear without a manual refresh.
// Skips while a story is open so readers are never interrupted.
let __echoshiftersIgIds = new Set()
let __echoshiftersSearchIndex = []
let __echoshiftersSearchVisible = false
const searchOverlay = document.querySelector('#search-overlay')
const searchInput = document.querySelector('#search-input')
const searchResults = document.querySelector('#search-results')
const searchCount = document.querySelector('#search-count')
let searchActiveIndex = -1

function refreshSearchIndex() {
  const carousels = window.__echoshiftersCarousels || []
  __echoshiftersSearchIndex = carousels.map((carousel) => {
    const slides = Array.isArray(carousel.slides) ? carousel.slides : []
    const topics = canonicalTopics(carousel)
    const caption = String(carousel.caption_text || '')
    return {
      id: carousel.id,
      title: bestTitle(carousel) || String(carousel.id),
      topics: topics.map(String).join(' '),
      caption: displayText(caption).trim(),
      captionLoading: !carousel.caption,
    }
  })
}

function openSearch() {
  if (!hasAccount()) { showToast('Sign in to search the journal.'); openAuth(); return }
  if (!searchOverlay) return
  __echoshiftersSearchVisible = true
  searchOverlay.hidden = false
  searchInput.value = ''
  searchActiveIndex = -1
  searchResults.innerHTML = ''
  searchCount.hidden = true
  refreshSearchIndex()
  window.scrollTo({ top: 0, behavior: 'instant' })
  setTimeout(() => searchInput?.focus(), 0)
}

function closeSearch() {
  __echoshiftersSearchVisible = false
  searchOverlay.hidden = true
  searchInput.blur()
}

function normalizeQuery(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
}

function searchIndex(text) {
  const query = normalizeQuery(text)
  if (!query) return []
  const queryWords = query.split(/\s+/).filter(Boolean)
  return __echoshiftersSearchIndex
    .map((item) => {
      const haystack = `${item.title} ${item.topics} ${item.caption}`.toLowerCase()
      let score = 0
      for (const word of queryWords) {
        if (!word) continue
        if (item.title.toLowerCase().includes(word)) score += 3
        if (item.topics.toLowerCase().includes(word)) score += 2
        if (item.caption.toLowerCase().includes(word)) score += 1
      }
      const matchAtStart = item.title.toLowerCase().startsWith(query) ? 2 : 0
      return { item, score: score + matchAtStart }
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((r) => r.item)
}

function snippet(text, query, max = 90) {
  if (!text) return ''
  const lower = text.toLowerCase()
  const idx = lower.indexOf(query.toLowerCase())
  const start = idx >= 0 ? Math.max(0, idx - 25) : 0
  const end = start + max + 40
  let s = text.slice(start, end)
  if (start > 0) s = '…' + s
  if (end < text.length) s = s + '…'
  return s
}

function renderSearchResults(query, resultsEl = searchResults, countEl = searchCount) {
  if (!query || !normalizeQuery(query)) {
    resultsEl.innerHTML = ''
    countEl.hidden = true
    searchActiveIndex = -1
    return
  }
  const matches = searchIndex(query)
  if (!matches.length) {
    resultsEl.innerHTML = '<div class="search-empty">No stories match “' + safeText(normalizeQuery(query)) + '”.</div>'
    countEl.hidden = true
    searchActiveIndex = -1
    return
  }
  countEl.hidden = false
  countEl.textContent = `${matches.length} result${matches.length === 1 ? '' : 's'} for “${safeText(normalizeQuery(query))}”`
  searchActiveIndex = -1
  resultsEl.innerHTML = matches
    .map((item, i) => {
      const slug = topicToSlug(item.topics.split(' ')[0]) || 'articles'
      return `<a class="search-result" href="#article/${safeText(item.id)}" data-search-result="${i}">
        <h3>${safeText(item.title)}</h3>
        <div class="search-result-meta">${safeText(item.topics || 'Journal')}</div>
        <div class="search-result-snippet">${safeText(snippet(item.caption || item.title, normalizeQuery(query)))}</div>
      </a>`
    })
    .join('')
}

function navigateSearchResult(delta) {
  const items = searchResults.querySelectorAll('[data-search-result]')
  if (!items.length) return
  searchActiveIndex = (searchActiveIndex + delta + items.length) % items.length
  items.forEach((el, i) => el.classList.toggle('active', i === searchActiveIndex))
  const target = items[searchActiveIndex]
  if (target) {
    target.scrollIntoView({ block: 'nearest' })
    target.focus({ preventScroll: true })
  }
}

// In-page search bar for the article-listing pages. Visible only where there
// are articles to search, so it doubles as the visible search entry point.
function pageSearchHTML(placeholder = 'Search stories, topics, captions…') {
  return `<div class="page-search" role="search">
    <div class="search-input-wrap">
      <span class="page-search-icon" aria-hidden="true">⌕</span>
      <input class="search-input page-search-input" type="search" placeholder="${safeText(placeholder)}" autocomplete="off" aria-label="Search the journal">
    </div>
    <div class="page-search-results search-results"></div>
    <div class="search-count" hidden></div>
  </div>`
}

function bindPageSearch(scope = document) {
  scope.querySelectorAll('.page-search').forEach((box) => {
    const input = box.querySelector('.page-search-input')
    const results = box.querySelector('.page-search-results')
    const count = box.querySelector('.search-count')
    if (!input || !results || !count) return
    input.addEventListener('input', () => {
      // When the in-page bar is used, close the keyboard-overlay variant so the
      // two never show results at once.
      if (__echoshiftersSearchVisible) closeSearch()
      renderSearchResults(input.value, results, count)
    })
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && input.value) {
        input.value = ''
        renderSearchResults('', results, count)
      }
    })
    results.addEventListener('click', (e) => {
      const link = e.target.closest('[data-search-result]')
      if (!link) return
      trackEvent('search_result_open', { query: input.value, article_id: link.getAttribute('href')?.slice(9) || '' })
    })
  })
}

function bindSearchShortcut() {
  document.removeEventListener('keydown', searchKeyHandler)
  document.addEventListener('keydown', searchKeyHandler)
}

function searchKeyHandler(event) {
  const cmdOrCtrl = event.metaKey || event.ctrlKey
  if (cmdOrCtrl && event.key === 'k') {
    event.preventDefault()
    if (!__echoshiftersSearchVisible) openSearch()
    return
  }
  if (!__echoshiftersSearchVisible) return
  if (event.key === 'Escape') { closeSearch(); return }
  if (event.key === 'ArrowDown') { event.preventDefault(); navigateSearchResult(1); return }
  if (event.key === 'ArrowUp') { event.preventDefault(); navigateSearchResult(-1); return }
  if (event.key === 'Enter') {
    const active = searchResults.querySelector('[data-search-result].active')
    if (active) { active.click(); closeSearch() }
    else if (searchActiveIndex >= 0) { const items = searchResults.querySelectorAll('[data-search-result]'); const target = items[searchActiveIndex]; if (target) { target.click(); closeSearch() } }
    return
  }
}

searchInput?.addEventListener('input', (e) => renderSearchResults(e.target.value))
searchResults?.addEventListener('click', (e) => {
  const link = e.target.closest('[data-search-result]')
  if (!link) return
  closeSearch()
  trackEvent('search_result_open', { query: searchInput.value, article_id: link.getAttribute('href')?.slice(9) || '' })
})
// Poll the live index so new Instagram posts appear without a manual refresh.
// It never re-renders the feed for changes the reader did not ask for: the grid
// stays exactly as it is (no black flash, no scroll jump, no video restarted).
// New posts show up on the next visit; if the reader is on a feed page and a
// genuinely new post appears, a small "new stories" toast offers the refresh.
async function pollInstagramFeed() {
  try {
    const hash = location.hash || '#home'
    const isFeedView = hash === '#' || hash === '#home' || hash.startsWith('#page/articles')
    const data = await fetchJsonSafe('/content/media/index.json')
    if (!data || !Array.isArray(data.carousels)) return
    const carousels = data.carousels
    if (!carousels.length) return
    const ids = new Set(carousels.map((c) => String(c.id)))
    // Only a genuinely new post is news; removals are picked up on the next load.
    // The first poll after a fresh load can race with the initial feed load —
    // until the feed knows what is shown, there is nothing to compare against.
    if (!__echoshiftersIgIds.size) { __echoshiftersIgIds = ids; return }
    const hasNew = [...ids].some((id) => !__echoshiftersIgIds.has(id))
    __echoshiftersIgIds = ids
    if (!hasNew || !isFeedView) return
    if (document.visibilityState !== 'visible') return
    // Never move the page under the reader: ask first.
    showNewStoriesToast()
  } catch {
    // Swallow transient failures; the next poll retries.
  }
}

let newStoriesToast = null
function showNewStoriesToast() {
  if (newStoriesToast && document.body.contains(newStoriesToast)) return
  const el = document.createElement('div')
  el.className = 'new-stories-toast'
  el.innerHTML = '<button type="button">✦ New stories are in — refresh</button>'
  el.querySelector('button').addEventListener('click', () => {
    el.remove()
    newStoriesToast = null
    // Refresh the data and re-render without blanking the page.
    loadCarouselFeed()
  })
  document.body.appendChild(el)
  newStoriesToast = el
}
setInterval(pollInstagramFeed, 60_000)

let activeStory = null

function goToStory(dir) {
  const state = activeStory
  if (!state || typeof state.render !== 'function') return
  state.index = (state.index + dir + state.slides.length) % state.slides.length
  trackEvent('carousel_slide_change', { article_id: state.id, slide_index: state.index + 1 })
  state.render()
}

function bindStorySwipe(el, onSwipe) {
  if (!el || !('ontouchstart' in window)) return
  let startX = null
  let startY = null
  el.addEventListener('touchstart', (event) => {
    const touch = event.touches[0]
    startX = touch.clientX
    startY = touch.clientY
  }, { passive: true })
  el.addEventListener('touchend', (event) => {
    if (startX === null) return
    const touch = event.changedTouches[0]
    const dx = touch.clientX - startX
    const dy = touch.clientY - startY
    startX = null
    startY = null
    // Only a decisive horizontal swipe changes slides; vertical scrolling stays native.
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 1.2) return
    onSwipe(dx < 0 ? 1 : -1)
  }, { passive: true })
}

async function openArticle(id) {
  if (!hasAccount()) return renderLockedPage('That story')
  const carousel = findArticle(id)
  if (!carousel) return
  const slides = (carousel.slides || []).filter((slide) => slide?.file)
  if (!slides.length) return
  // Attach Instagram's video link (if any) to the slide it belongs to, so the
  // player can fall back to it when the copied file will not play.
  for (const source of carousel.video_sources || []) {
    const slide = slides.find((s) => s.id === source.slide)
    if (slide && source.url) slide.fallback = source.url
  }
  const title = bestTitle(carousel) || articleTitle(carousel)
  const caption = displayText(await getCaption(carousel))
  setPageMeta(`${title}${SEO_TITLE_SUFFIX}`, caption.replace(/\s+/g, ' ').trim().slice(0, 155) || `A story from the ECHOSHIFTERS journal: ${title}.`)
  document.querySelector('main').innerHTML = `<section class="article-detail"><a class="back-link" href="#page/articles">← Back to journal</a><div class="detail-heading"><div><div class="eyebrow">Journal</div><h1>${safeText(title)}</h1><span class="detail-read-time">${readTime(carousel)}</span></div></div><div class="story-layout"><aside class="caption-panel"><p id="detail-caption">${safeText(caption)}</p></aside><div class="story-visual"><div class="story-carousel"><div class="story-frame"><div class="story-stage"></div>${slides.length > 1 ? '<button class="carousel-control prev" type="button" aria-label="Previous slide">←</button><button class="carousel-control next" type="button" aria-label="Next slide">→</button>' : ''}<span class="slide-label" id="story-indicator" aria-live="polite"></span></div></div></div></div></section>`
  activeStory = { id: carousel.id, slides, index: 0 }
  const stage = document.querySelector('.story-stage')
  const indicator = document.querySelector('#story-indicator')
  const total = slides.length
  // A video story is a single post: no "1 / 1" counter over the reel.
  const showIndicator = total > 1
  const indicatorText = () => slideCounter(activeStory.index, total)
  activeStory.render = () => {
    const slide = slides[activeStory.index] || {}
    const fallbackTitle = bestTitle(carousel) || articleTitle(carousel)
    // Slide captions that are cut-off fragments are only alt text; use the
    // clean title instead.
    const altText = (slide.text && !isFragmentTitle(displayText(slide.text).trim())) ? slide.text : fallbackTitle
    // The new media is built off-DOM and only swapped in once it is ready to
    // paint, so the previous slide stays on screen until then — navigating
    // never blanks the stage to black and never re-renders the layout.
    const html = articleImage({ ...slide, text: altText })
    const video = isVideoSlide(slide)
    const holder = document.createElement('div')
    holder.innerHTML = html
    const next = holder.firstElementChild
    if (!next) return
    const commit = () => {
      if (video) {
        // The player column stacks the video and its control bar underneath it.
        const player = document.createElement('div')
        player.className = 'reel-player'
        player.appendChild(next)
        player.insertAdjacentHTML('beforeend', reelControlsHTML())
        stage.replaceChildren(player)
        bindReelPlayer(player)
        autoplayReel(player)
      } else {
        stage.replaceChildren(next)
      }
      // The single slide indicator (current / total) sits over the stage and
      // moves with every navigation step. Single-slide posts (reels) hide it.
      if (indicator) indicator.textContent = showIndicator ? indicatorText() : ''
      if (indicator) indicator.hidden = !showIndicator
    }
    if (!video && typeof next.decode === 'function') {
      next.decode().then(commit, commit)
    } else {
      commit()
    }
    preloadAdjacentSlides(slides, activeStory.index)
  }
  // Slides advance with the visible arrow buttons (posts with more than one
  // slide), the keyboard arrows and touch swipes.
  document.querySelector('.article-detail .carousel-control.prev')?.addEventListener('click', () => goToStory(-1))
  document.querySelector('.article-detail .carousel-control.next')?.addEventListener('click', () => goToStory(1))
  bindStorySwipe(stage, (dir) => goToStory(dir))
  activeStory.render()
  window.scrollTo({ top: 0, behavior: 'smooth' })
}  window.addEventListener('hashchange', () => { if (__echoshiftersSearchVisible) closeSearch(); handleRoute() })
  document.querySelector('#cookie-settings')?.addEventListener('click', (event) => {
    event.preventDefault()
    // The granular settings modal lives in index.html and is owned by the
    // inline consent script, which exposes this opener.
    if (typeof window.__echoshiftersOpenCookieSettings === 'function') {
      window.__echoshiftersOpenCookieSettings()
      return
    }
    const banner = document.querySelector('#cookie-banner')
    if (!banner) return
    banner.hidden = false
    banner.scrollIntoView({ behavior: 'smooth', block: 'end' })
  })
bindHomeButtons()
loadCarouselFeed().then(() => handleRoute())

let authMode = localStorage.getItem('echoshifters-auth-mode') || 'signUp'
const AUTH_LABELS = {
  signUp: { title: 'Create your account', note: 'New here? It only takes a minute.' },
  signIn: { title: 'Welcome back', note: 'Log in to keep reading.' },
}

const authAppearance = {
  variables: {
    colorPrimary: '#007F7C',
    colorTextOnPrimary: '#f0fffd',
    colorBackground: '#151a18',
    colorInputBackground: '#0f1312',
    colorInputText: '#f2f3ed',
    colorText: '#f2f3ed',
    colorTextSecondary: '#9da7a2',
    colorDanger: '#ff7a6e',
    colorSuccess: '#3fcfae',
    colorAlphaShade: '#050707cc',
    colorBorder: '#2b4a47',
    borderRadius: '0.5rem',
    fontSize: '14px',
    fontFamily: "'Manrope','Segoe UI',system-ui,sans-serif",
  },
  elements: {
    card: { background: 'transparent', boxShadow: 'none', border: 'none' },
    header: { padding: '0 0 1.1rem' },
    headerTitle: { color: '#f2f3ed', fontSize: '1.2rem', margin: 0, fontFamily: "'Playfair Display','Georgia',serif", fontWeight: 500 },
    headerSubtitle: { color: '#9da7a2' },
    formButtonPrimary: { background: '#007F7C', color: '#f0fffd', fontWeight: 700, borderRadius: '0.5rem', ':hover': { background: '#0a918c' }, ':focus': { boxShadow: '0 0 0 3px #2fc9c366' } },
    formFieldInput: { background: '#0f1312', border: '1px solid #2b4a47', borderRadius: '0.5rem', color: '#f2f3ed', ':hover': { borderColor: '#3f7b76' }, ':focus': { borderColor: '#2fc9c3' } },
    formFieldLabel: { color: '#bac1bd' },
    dividerLine: { background: '#2b4a47' },
    dividerText: { color: '#68716c' },
    socialButtonsBlockButton: { background: '#0f1312', border: '1px solid #2b4a47', color: '#f2f3ed', borderRadius: '0.5rem' },
    formHintText: { color: '#68716c', fontSize: '12px' },
    formFieldErrorText: { color: '#ff7a6e' },
  },
}

let clerkAuthEl = null

function unmountAuth() {
  const host = clerkAuthHost
  if (!clerk) { host.replaceChildren(); return }
  if (clerkAuthEl) {
    try { clerk.unmountSignUp(clerkAuthEl) } catch { /* noop */ }
    try { clerk.unmountSignIn(clerkAuthEl) } catch { /* noop */ }
    clerkAuthEl = null
  }
  host.replaceChildren()
}

function setAuthMode(mode, persist = true) {
  authMode = mode
  if (!clerk) { showToast('Member sign-in will be available soon.'); return }
  if (persist) localStorage.setItem('echoshifters-auth-mode', mode)
  authTabs.forEach((tab) => tab.classList.toggle('active', tab.dataset.mode === mode))
  authTitle.textContent = AUTH_LABELS[mode].title
  unmountAuth()
  // Mount into a fresh container that we never mutate while Clerk controls it.
  clerkAuthEl = document.createElement('div')
  clerkAuthHost.appendChild(clerkAuthEl)
  const props = { appearance: authAppearance }
  try {
    if (mode === 'signUp') {
      clerk.mountSignUp(clerkAuthEl, props)
    } else {
      clerk.mountSignIn(clerkAuthEl, props)
    }
  } catch (error) {
    clerkAuthEl = null
    clerkAuthHost.replaceChildren()
    const err = document.createElement('p')
    err.className = 'auth-error'
    err.textContent = `Could not load the form: ${error?.message || error}`
    clerkAuthHost.appendChild(err)
    console.error(error)
  }
}

function renderAuth() {
  authControls.innerHTML = ''
  if (!clerk) { const button = document.createElement('button'); button.className = 'auth-link'; button.textContent = 'Members'; button.onclick = () => openAuth(); authControls.appendChild(button); return }
  if (clerk.user) {
    const userButton = document.createElement('div')
    authControls.appendChild(userButton)
    clerk.mountUserButton(userButton)
  } else {
    const button = document.createElement('button')
    button.className = 'auth-link'
    button.textContent = 'Log In / Sign Up'
    button.onclick = () => openAuth()
    authControls.appendChild(button)
  }
}

async function openAuth(mode) {
  const loadedClerk = await loadClerk()
  if (!loadedClerk) { showToast('Member sign-in is unavailable right now.'); return }
  setAuthMode(mode ?? authMode)
  modal.classList.add('show')
}

function closeAuth() {
  unmountAuth()
  modal.classList.remove('show')
}

let toastTimer
function showToast(message) {
  toast.textContent = message
  toast.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => { toast.hidden = true }, 3400)
}

renderAuth()
loadClerk().then((loadedClerk) => {
  clerkReady = true
  if (!loadedClerk) { handleRoute(); return }
  renderAuth()
  // Clerk fires this listener on EVERY session update (token refresh, focus,
  // tab visibility, …), not only on sign-in/sign-out. Re-routing on every
  // fire re-rendered the current page and wiped whatever the visitor was
  // typing (e.g. the contact form, which is public and used while signed
  // out). Only re-route when the signed-in identity actually changed.
  let lastUserId = loadedClerk.user?.id || null
  // On phones, Clerk signs in via a redirect back to the site: the page loads
  // and renders BEFORE Clerk has restored the session, so a gated route shows
  // the "checking your membership" state. Re-route now that the session is
  // known — but only when that state is on screen (or the user just became
  // known), so a public page with typed form text is never re-rendered.
  if (loadedClerk.user || document.querySelector('.loading-members')) handleRoute()
  loadedClerk.addListener(({ user }) => {
    if (user) closeAuth()
    renderAuth()
    const userId = user?.id || null
    if (userId === lastUserId) return
    lastUserId = userId
    handleRoute()
  })
})
authTabs.forEach((tab) => tab.addEventListener('click', () => setAuthMode(tab.dataset.mode)))
document.querySelector('#close-auth').onclick = closeAuth
modal.onclick = (event) => { if (event.target === modal) closeAuth() }
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && modal.classList.contains('show')) closeAuth() })
document.addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
  if (modal.classList.contains('show')) return
  const tag = document.activeElement?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return
  if (!document.querySelector('.story-carousel')) return
  event.preventDefault()
  goToStory(event.key === 'ArrowRight' ? 1 : -1)
})
document.querySelector('#article-auth').onclick = () => openAuth()
document.querySelector('.menu').onclick = () => { const nav = document.querySelector('.nav'); const open = nav.classList.toggle('open'); document.querySelector('.menu').setAttribute('aria-expanded', String(open)) }
document.addEventListener('click', (event) => {
  const link = event.target.closest('a[href^="#"]')
  if (link) document.querySelector('.nav').classList.remove('open')
  const toastLink = event.target.closest('[data-toast]')
  if (toastLink) { event.preventDefault(); showToast(toastLink.dataset.toast) }
  if (searchOverlay && __echoshiftersSearchVisible && !searchOverlay.contains(event.target)) closeSearch()
})

// ---- YouTube publishing admin ------------------------------------------------
// Kept as a small section inside the existing Clerk-gated site. The server-side
// admin endpoint enforces authorization; this UI never receives OAuth tokens.

function youtubeAdminRecordHTML(record) {
  const title = safeText(record.title || record.instagram_media_id || 'Reel')
  const id = safeText(record.instagram_media_id || '')
  const status = safeText(record.status || 'queued')
  const privacy = safeText(record.privacy_status || 'public')
  const youtubeId = record.youtube_video_id ? `<span>YouTube ID: <code>${safeText(record.youtube_video_id)}</code></span>` : ''
  const error = record.last_error ? `<p class="youtube-admin-error">${safeText(record.last_error)}</p>` : ''
  const retry = record.status === 'failed' ? `<button class="secondary youtube-admin-retry" type="button" data-media-id="${id}">Retry</button>` : ''
  const uploaded = record.uploaded_at ? `<span>Uploaded: ${safeText(record.uploaded_at)}</span>` : ''
  return `<article class="youtube-admin-record"><div><strong>${title}</strong><p><span>Instagram media ID: ${id}</span> · <span>Status: ${status}</span> · <span>Privacy: ${privacy}</span> ${youtubeId} ${uploaded}</p>${error}</div>${retry}</article>`
}

// One row of the manual "reels on the website" list.
function youtubeWebsiteReelHTML(reel, index) {
  const id = safeText(reel.instagram_media_id)
  const status = String(reel.status || 'not-uploaded')
  const lastAttemptMs = reel.last_attempt_at ? Date.parse(reel.last_attempt_at) : 0
  // A record that is "queued" but was attempted a while ago (or never) is not
  // actually uploading anymore — the worker died or was skipped — so let the
  // operator start it again instead of showing an endless "Uploading…".
  const stale = (status === 'queued' || status === 'uploading') && (!lastAttemptMs || Date.now() - lastAttemptMs > 10 * 60 * 1000)
  const uploading = (status === 'queued' || status === 'uploading') && !stale
  const statusLabel = status === 'uploaded' ? 'Uploaded' : status === 'failed' ? 'Failed' : uploading ? 'Uploading…' : status === 'queued' || status === 'uploading' ? 'Not uploaded' : 'Not uploaded'
  const date = reel.instagram_timestamp ? new Date(reel.instagram_timestamp).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
  const yt = reel.youtube_video_id ? `<a class="youtube-reel-yt" href="https://www.youtube.com/watch?v=${encodeURIComponent(reel.youtube_video_id)}" target="_blank" rel="noopener noreferrer">Open on YouTube ↗</a>` : ''
  const error = reel.last_error ? `<p class="youtube-admin-error">${safeText(reel.last_error)}</p>` : ''
  const action = status === 'uploaded'
    ? `<span class="youtube-reel-done">✓ ${safeText((reel.uploaded_at || '').slice(0, 10))}</span>${yt}`
    : `<button class="primary youtube-reel-post" type="button" data-media-id="${id}" ${uploading ? 'disabled' : ''}>${uploading ? 'Uploading…' : status === 'failed' ? 'Try again' : 'Post to YouTube'} →</button>`
  return `<article class="youtube-reel" data-status="${safeText(status)}">
    <span class="youtube-reel-num">${index + 1}</span>
    <span class="youtube-reel-main"><strong>${safeText(reel.title || id)}</strong><span class="youtube-reel-meta">${safeText(date)}${reel.topic ? ` · ${safeText(reel.topic)}` : ''} · <span class="youtube-reel-status is-${safeText(uploading ? 'uploading' : status)}">${safeText(statusLabel)}</span></span>${error}</span>
    <span class="youtube-reel-actions">${action}</span>
  </article>`
}

function youtubeAdminHTML(payload) {
  const connection = payload.connection || {}
  const summary = payload.summary || {}
  const uploaded = payload.uploaded || []
  const failed = payload.failed || []
  const queued = payload.queued || []
  const websiteReels = Array.isArray(payload.website_reels) ? payload.website_reels : []
  const connected = Boolean(connection.connected)
  const publishing = Boolean(payload.publishing_enabled)
  const connectHref = `/.netlify/functions/youtube-connect?admin_token=${encodeURIComponent(adminToken())}`
  const connectionText = connected ? 'Connected' : connection.needs_reconnect ? 'Reconnect required' : 'Not connected'
  const uploadedCount = websiteReels.filter((r) => r.status === 'uploaded').length
  const totalReels = websiteReels.length
  return `<section class="page-view active youtube-admin-page">
    <a class="back-link" href="#page/articles">← Back to the journal</a>
    <div class="eyebrow">Admin · Publishing</div>
    <h1>YouTube<br><em>Reels.</em></h1>
    <p class="page-lead">Upload each reel on the website to YouTube as a Short, one by one, oldest first. When all of them are up, switch automatic publishing on: from then on a new reel goes to YouTube as soon as it appears on the website.</p>
    <div class="youtube-admin-grid">
      <section class="youtube-admin-card">
        <div class="eyebrow">Connection</div>
        <h2>YouTube account</h2>
        <p class="youtube-admin-status ${connected ? 'is-connected' : ''}">${connectionText}</p>
        <div class="actions"><a class="primary" href="${connectHref}">${connected ? 'Reconnect YouTube' : 'Connect YouTube'} →</a><button class="secondary" id="youtube-admin-refresh" type="button">Refresh status</button><button class="secondary youtube-admin-reconcile" type="button">Sync with YouTube</button><button class="secondary youtube-admin-reset-uploaded" type="button">Clear uploaded records</button></div>
        ${connection.needs_reconnect ? '<p class="youtube-admin-note">Google authorization was revoked or expired. Reconnect to resume uploads.</p>' : ''}
        <p class="youtube-admin-note">“Sync with YouTube” clears records of videos that no longer exist on the channel (deleted in YouTube Studio) so those reels can be posted again. If it says the connection lacks permission, click “Reconnect YouTube” once (it re-authorises the full scope), or use “Clear uploaded records” to mark every reel as not uploaded again.</p>
      </section>
      <section class="youtube-admin-card">
        <div class="eyebrow">Automatic publishing</div>
        <h2>${publishing ? 'Enabled' : 'Disabled'} <span class="youtube-reel-count">${uploadedCount} / ${totalReels} reels uploaded</span></h2>
        <p class="youtube-admin-note">${publishing ? `On. Reels that appear on the website from ${payload.auto_publish_since ? safeText(String(payload.auto_publish_since).slice(0, 16).replace('T', ' ')) + ' UTC' : 'now'} onward are posted to YouTube automatically, oldest first.${uploadedCount < totalReels ? ' Reels published before that are not auto-posted — use the list below.' : ''}` : `Off. Post the reels below one at a time. When all ${totalReels} reels are uploaded, turn this on and every new reel will be posted to YouTube automatically as soon as it appears on the website.`}</p>${payload.next_upload_at ? `<p class="youtube-admin-note">Next automatic upload slot: ${safeText(payload.next_upload_at)}</p>` : ''}
        <div class="actions"><button class="primary youtube-admin-toggle" type="button" data-enabled="${publishing ? 'false' : 'true'}" ${!publishing && uploadedCount < totalReels && totalReels > 0 ? '' : ''}>${publishing ? 'Turn automatic publishing off' : 'Activate automatic publishing'}</button></div>
        ${!publishing && uploadedCount < totalReels && totalReels > 0 ? `<p class="youtube-admin-note youtube-admin-warn">Tip: ${totalReels - uploadedCount} reel(s) still to upload — you can still turn it on now, it only posts reels published from now on.</p>` : ''}
        ${payload.worker_last_run ? `<p class="youtube-admin-note">Last worker run: ${safeText(payload.worker_last_run.stage || '')} at ${safeText(payload.worker_last_run.at || '')}${payload.worker_last_run.error ? ` — ${safeText(payload.worker_last_run.error)}` : ''}${typeof payload.worker_last_run.processed === 'number' ? ` · processed ${payload.worker_last_run.processed}, failed ${payload.worker_last_run.failed}, remaining ${payload.worker_last_run.remaining}` : ''}</p>` : ''}
      </section>
    </div>
    <section class="youtube-admin-card">
      <div class="eyebrow">Manual publishing</div>
      <h2>Reels on the website <span class="youtube-reel-count">${totalReels} reel${totalReels === 1 ? '' : 's'}, oldest first</span></h2>
      <p class="youtube-admin-note">Click “Post to YouTube” on a reel to upload it now. Each reel is uploaded as a public Short with its first frame as the thumbnail.</p>
      <div class="youtube-reel-list" id="youtube-reel-list">${websiteReels.length ? websiteReels.map(youtubeWebsiteReelHTML).join('') : '<p class="youtube-admin-note">No reels found on the website.</p>'}</div>
    </section>
    <section class="youtube-admin-card">
      <div class="eyebrow">Maintenance</div>
      <h2>Queue & cleanup</h2>
      <div class="actions"><button class="secondary youtube-admin-publish-now" type="button">Publish queued now</button><button class="secondary youtube-admin-reset-failed" type="button" ${failed.length ? '' : 'disabled'}>Reset failed & retry</button><button class="secondary youtube-admin-clear-locks" type="button">Clear stuck locks</button><button class="secondary youtube-admin-clear-queue" type="button">Stop & clear queue</button>${uploaded.length ? '<button class="secondary youtube-admin-delete-all" type="button">Delete all uploaded videos</button>' : ''}</div>
      <p class="youtube-admin-note">Queued: ${Number(summary.queued) || 0} · Uploading: ${Number(summary.uploading) || 0} · Uploaded: ${Number(summary.uploaded) || 0} · Failed: ${Number(summary.failed) || 0}</p>
      ${failed.length ? `<h3 class="youtube-admin-subhead">Failed uploads</h3>${failed.map(youtubeAdminRecordHTML).join('')}` : ''}
      ${queued.length ? `<h3 class="youtube-admin-subhead">Queued uploads</h3>${queued.map(youtubeAdminRecordHTML).join('')}` : ''}
    </section>
  </section>`
}

// ---- Admin password gate (YouTube publishing admin page) --------------------
// The admin page is protected by a password (ADMIN_PASSWORD on the server).
// The server answers { action: 'admin-login', password } with a short-lived
// session token, kept in sessionStorage and sent with every admin request.
const ADMIN_TOKEN_KEY = 'echoshifters-admin-token'
function adminToken() {
  try { return sessionStorage.getItem(ADMIN_TOKEN_KEY) || '' } catch { return '' }
}
function setAdminToken(token) {
  try { token ? sessionStorage.setItem(ADMIN_TOKEN_KEY, token) : sessionStorage.removeItem(ADMIN_TOKEN_KEY) } catch { /* ignore */ }
}
function clearAdminToken() { setAdminToken('') }

// Every admin call goes through here so the session token is attached.
async function adminFetch(url, options = {}) {
  const token = adminToken()
  const headers = { accept: 'application/json', ...(options.headers || {}) }
  if (token) headers['x-admin-token'] = token
  return fetch(url, { ...options, credentials: 'same-origin', headers })
}

async function adminLogin(password) {
  const response = await adminFetch('/.netlify/functions/youtube-admin', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ action: 'admin-login', password }),
  })
  const payload = await response.json().catch(() => ({}))
  if (response.ok && payload.ok && payload.token) {
    setAdminToken(payload.token)
    return { ok: true }
  }
  return { ok: false, error: payload.error || 'wrong_password' }
}

function adminGateHTML(message = '') {
  return `<section class="page-view active youtube-admin-page">
    <a class="back-link" href="#home">← Back to home</a>
    <div class="eyebrow">Admin · Publishing</div>
    <h1>Admin<br><em>access.</em></h1>
    <p class="page-lead">This page is password-protected. Enter the admin password to manage YouTube publishing.</p>
    <form class="contact-form admin-login-form" id="admin-login-form" novalidate>
      <div class="contact-field"><label for="admin-password">Admin password</label><input id="admin-password" name="password" type="password" autocomplete="current-password" required placeholder="Enter the admin password"><span class="contact-field-error" id="admin-login-error" role="alert" ${message ? '' : 'hidden'}>${safeText(message)}</span></div>
      <div class="contact-form-actions"><button class="primary" type="submit" id="admin-login-submit">Unlock admin →</button></div>
    </form></section>`
}

function renderAdminGate(message = '') {
  const main = document.querySelector('main')
  main.innerHTML = adminGateHTML(message)
  const form = document.querySelector('#admin-login-form')
  const submit = document.querySelector('#admin-login-submit')
  if (!form) return
  form.addEventListener('submit', async (event) => {
    event.preventDefault()
    const password = form.elements.password.value
    const errorEl = document.querySelector('#admin-login-error')
    if (!password) {
      if (errorEl) { errorEl.textContent = 'Please enter the admin password.'; errorEl.hidden = false }
      form.elements.password.focus()
      return
    }
    submit.disabled = true
    submit.textContent = 'Checking…'
    const result = await adminLogin(password)
    submit.disabled = false
    submit.textContent = 'Unlock admin →'
    if (result.ok) {
      renderYouTubeAdminPage()
      return
    }
    const messages = {
      wrong_password: 'Wrong password. Please try again.',
      rate_limited: 'Too many attempts. Please wait a few minutes and try again.',
      admin_password_not_configured: 'Admin access is not configured on the server (ADMIN_PASSWORD is missing).',
    }
    if (errorEl) { errorEl.textContent = messages[result.error] || 'Could not verify the password.'; errorEl.hidden = false }
    form.elements.password.select()
  })
}

async function fetchYouTubeAdmin() {
  const response = await adminFetch('/.netlify/functions/youtube-admin', { headers: { accept: 'application/json' } })
  const payload = await response.json().catch(() => ({}))
  if (response.status === 401) { clearAdminToken(); const err = new Error('admin-password-required'); err.needLogin = true; throw err }
  if (!response.ok) throw new Error(payload.error || 'Could not load YouTube status.')
  return payload
}

function bindYouTubeAdmin() {
  document.querySelector('#youtube-admin-refresh')?.addEventListener('click', () => renderYouTubeAdminPage())
  // Per-reel manual upload ("Post to YouTube"): starts the background worker
  // for that reel and polls until it is uploaded (or has failed).
  document.querySelectorAll('.youtube-reel-post').forEach((button) => {
    button.addEventListener('click', async () => {
      const mediaId = button.dataset.mediaId
      if (!mediaId) return
      const row = button.closest('.youtube-reel')
      button.disabled = true
      button.textContent = 'Uploading…'
      const statusEl = row?.querySelector('.youtube-reel-status')
      const setRowStatus = (text, cls) => { if (statusEl) { statusEl.textContent = text; statusEl.className = `youtube-reel-status is-${cls}` } }
      setRowStatus('Uploading…', 'uploading')
      try {
        const response = await adminFetch('/.netlify/functions/youtube-admin', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ action: 'post-now', media_id: mediaId }),
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok || !payload.ok) throw new Error(payload.error || 'Upload failed.')
        // The upload runs in the background worker (download + upload + poster
        // thumbnail, usually 20-90 s). Poll the reel's state until it settles.
        const deadline = Date.now() + 6 * 60 * 1000
        let finalStatus = ''
        while (Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 3000))
          let state = null
          try {
            const check = await fetchYouTubeAdmin()
            state = (check.website_reels || []).find((r) => String(r.instagram_media_id) === String(mediaId))
          } catch { continue }
          const status = state?.status || ''
          if (status === 'uploaded') { finalStatus = 'uploaded'; break }
          if (status === 'failed' && state?.last_error) { finalStatus = 'failed'; setRowStatus('Failed', 'failed'); throw new Error(state.last_error) }
          if (status === 'not-uploaded' && Date.now() - (deadline - 6 * 60 * 1000) > 15000) { finalStatus = 'failed'; throw new Error('The upload did not start. Please try again.') }
        }
        if (finalStatus === 'uploaded') showToast('Uploaded to YouTube.')
        else showToast('Still uploading — refresh in a moment to check.')
      } catch (error) {
        showToast(String(error?.message || error))
      }
      await renderYouTubeAdminPage()
    })
  })
  // "Clear uploaded records": mark every reel as not uploaded again (after
  // deleting the videos by hand in YouTube Studio).
  document.querySelector('.youtube-admin-reset-uploaded')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    if (!window.confirm('Mark every reel as not uploaded again? Use this only if you deleted the videos on YouTube. Nothing is deleted from YouTube.')) return
    button.disabled = true
    button.textContent = 'Clearing…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'reset-uploaded-records' }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not clear the records.')
      showToast(`Cleared ${result.removed ?? 0} uploaded record(s). All reels can be posted again.`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Clear uploaded records'
    }
  })
  // "Sync with YouTube": drop records whose YouTube video was deleted.
  document.querySelector('.youtube-admin-reconcile')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    button.disabled = true
    button.textContent = 'Checking…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'reconcile-uploaded' }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not check YouTube.')
      showToast(`Checked ${result.checked ?? 0} uploaded video(s): ${result.removed?.length ?? 0} no longer on YouTube, ${result.kept?.length ?? 0} still there.`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Sync with YouTube'
    }
  })
  document.querySelector('.youtube-admin-publish-now')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    button.disabled = true
    button.textContent = 'Starting…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'publish-now' }),
      })
      if (!response.ok) throw new Error('Could not start publishing.')
      showToast('Upload worker started. Refresh in a moment to see progress.')
      button.textContent = 'Started'
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Publish queued now'
    }
  })
  document.querySelector('.youtube-admin-reset-failed')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    button.disabled = true
    button.textContent = 'Resetting…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'reset-failed' }),
      })
      if (!response.ok) throw new Error('Could not reset failed uploads.')
      const result = await response.json().catch(() => ({}))
      showToast(`Re-queued ${result.reset ?? 0} failed upload(s); worker started.`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Reset failed & retry'
    }
  })
  document.querySelector('.youtube-admin-clear-queue')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    button.disabled = true
    button.textContent = 'Clearing…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'clear-queue' }),
      })
      if (!response.ok) throw new Error('Could not clear the queue.')
      const result = await response.json().catch(() => ({}))
      showToast(`Removed ${result.removed ?? 0} pending upload(s).`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Stop & clear queue'
    }
  })
  document.querySelector('.youtube-admin-delete-all')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    if (!window.confirm('Delete ALL uploaded videos from your YouTube channel? This cannot be undone.')) return
    button.disabled = true
    button.textContent = 'Deleting…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'delete-uploaded' }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not delete uploaded videos.')
      showToast(`Deleted ${result.deleted?.length ?? 0} video(s)${result.failed?.length ? `, ${result.failed.length} failed` : ''}.`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Delete all uploaded videos'
    }
  })
  document.querySelector('.youtube-admin-clear-locks')?.addEventListener('click', async (event) => {
    const button = event.currentTarget
    button.disabled = true
    button.textContent = 'Clearing…'
    try {
      const response = await adminFetch('/.netlify/functions/youtube-admin', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({ action: 'clear-locks', include_active: true }),
      })
      if (!response.ok) throw new Error('Could not clear locks.')
      const result = await response.json().catch(() => ({}))
      showToast(`Cleared ${result.locks?.removed ?? 0} lock(s).`)
      await renderYouTubeAdminPage()
    } catch (error) {
      showToast(String(error?.message || error))
      button.disabled = false
      button.textContent = 'Clear stuck locks'
    }
  })
  document.querySelectorAll('.youtube-admin-toggle').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true
      try {
        const response = await adminFetch('/.netlify/functions/youtube-admin', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ action: 'set-auto-publish', enabled: button.dataset.enabled === 'true' }),
        })
        if (!response.ok) throw new Error('Could not update automatic publishing.')
        await renderYouTubeAdminPage()
      } catch (error) {
        showToast(String(error?.message || error))
        button.disabled = false
      }
    })
  })
  document.querySelectorAll('.youtube-admin-retry').forEach((button) => {
    button.addEventListener('click', async () => {
      button.disabled = true
      button.textContent = 'Retrying…'
      try {
        const response = await adminFetch('/.netlify/functions/youtube-admin', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json', accept: 'application/json' },
          body: JSON.stringify({ action: 'retry', media_id: button.dataset.mediaId }),
        })
        const payload = await response.json().catch(() => ({}))
        if (!response.ok) throw new Error(payload.error || 'Retry failed.')
        await renderYouTubeAdminPage()
        showToast('Upload retried.')
      } catch (error) {
        showToast(String(error?.message || error))
        button.disabled = false
        button.textContent = 'Retry'
      }
    })
  })
}

async function renderYouTubeAdminPage() {
  const main = document.querySelector('main')
  // An admin-password session is required before anything else is loaded.
  if (!adminToken()) { renderAdminGate(); return }
  main.innerHTML = `<section class="page-view active"><div class="empty"><div class="empty-mark">✦</div><h3>Loading YouTube publishing…</h3></div></section>`
  try {
    const payload = await fetchYouTubeAdmin()
    main.innerHTML = youtubeAdminHTML(payload)
    bindYouTubeAdmin()
    window.scrollTo({ top: 0, behavior: 'smooth' })
  } catch (error) {
    if (error?.needLogin) { renderAdminGate(); return }
    main.innerHTML = `<section class="page-view active"><a class="back-link" href="#page/articles">← Back to the journal</a><div class="eyebrow">Admin · Publishing</div><h1>YouTube<br><em>Reels.</em></h1><p class="page-lead">Could not load YouTube publishing status: ${safeText(String(error?.message || error))}</p><div class="actions"><button class="primary" id="youtube-admin-refresh" type="button">Try again</button></div></section>`
    document.querySelector('#youtube-admin-refresh')?.addEventListener('click', () => renderYouTubeAdminPage())
  }
}
