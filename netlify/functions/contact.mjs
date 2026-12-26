// Contact form endpoint: POST /contact
//
// Public (no Clerk session needed) — the Get in Touch page posts here.
// The message is delivered to the site's contact mailbox (CONTACT_TO, default
// contact@echoshifters.com) through an email provider configured with
// environment variables — no secrets ever reach the browser:
//
//   RESEND_API_KEY   + RESEND_FROM (optional, a verified sender) → Resend HTTP API
//   BREVO_API_KEY    + BREVO_FROM  (optional, a verified sender) → Brevo (Sendinblue) API
//   MAILERSEND_API_TOKEN (+ MAILERSEND_FROM) → MailerSend API
//
// The first provider whose key is set is used. Without any provider the
// endpoint stores the message in Netlify Blobs (contact.conversations) so
// nothing is lost, and answers 503 email_not_configured — the form shows an
// honest error instead of a fake success.
//
// Spam/abuse protection: a honeypot field (`website`), a submit-timing trap
// (`elapsed`), a max message length, and a per-IP rate limit.

import { getStore } from '@netlify/blobs'
import { randomUUID } from 'node:crypto'

export const config = { path: '/contact' }

const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }
const STORE_NAME = 'echoshifters-carousels'
const SUBMISSIONS_KEY = 'contact/submissions'
const MAX_SUBMISSIONS_KEPT = 500

const MAX_NAME = 120
const MAX_EMAIL = 254
const MAX_MESSAGE = 5000
const MIN_MESSAGE = 2
const DEFAULT_TO = 'contact@echoshifters.com'

function json(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS })
}

function validEmail(value) {
  const email = String(value || '').trim()
  // Pragmatic validation: no spaces, one @, a dot in the domain part.
  if (email.length > MAX_EMAIL) return null
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) ? email : null
}

function cleanText(value, max) {
  return String(value ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .trim()
    .slice(0, max)
}

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

// Best-effort in-memory rate limit per IP. Lambda instances are scaled out, so
// this is a deterrent rather than a guarantee; the honeypot and timing trap
// cover the rest.
const recent = new Map()
const WINDOW_MS = 10 * 60 * 1000
const MAX_PER_WINDOW = 5
const MIN_GAP_MS = 15 * 1000

function rateLimited(ip) {
  const now = Date.now()
  const hits = (recent.get(ip) || []).filter((t) => now - t < WINDOW_MS)
  const last = hits[hits.length - 1] || 0
  hits.push(now)
  recent.set(ip, hits)
  if (recent.size > 1000) recent.clear()
  return hits.length > MAX_PER_WINDOW || now - last < MIN_GAP_MS
}

function provider() {
  const to = (process.env.CONTACT_TO || DEFAULT_TO).trim()
  if (process.env.RESEND_API_KEY) {
    return {
      name: 'resend',
      to,
      from: (process.env.RESEND_FROM || 'ECHOSHIFTERS <onboarding@resend.dev>').trim(),
      async send({ subject, text, html, replyTo }) {
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
          body: JSON.stringify({ from: this.from, to: [to], subject, text, html, reply_to: replyTo }),
        })
        if (!response.ok) throw new Error(`Resend API error ${response.status}: ${(await response.text()).slice(0, 200)}`)
      },
    }
  }
  if (process.env.BREVO_API_KEY) {
    return {
      name: 'brevo',
      to,
      from: (process.env.BREVO_FROM || DEFAULT_TO).trim(),
      async send({ subject, text, html, replyTo, fromName }) {
        const fromEmail = (this.from.match(/<([^>]+)>/)?.[1] || this.from).trim()
        const response = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': process.env.BREVO_API_KEY, 'content-type': 'application/json' },
          body: JSON.stringify({
            sender: { email: fromEmail, name: fromName || 'ECHOSHIFTERS website' },
            to: [{ email: to }],
            replyTo: { email: replyTo, name: fromName || '' },
            subject,
            textContent: text,
            htmlContent: html,
          }),
        })
        if (!response.ok) throw new Error(`Brevo API error ${response.status}: ${(await response.text()).slice(0, 200)}`)
      },
    }
  }
  if (process.env.MAILERSEND_API_TOKEN) {
    return {
      name: 'mailersend',
      to,
      from: (process.env.MAILERSEND_FROM || DEFAULT_TO).trim(),
      async send({ subject, text, html, replyTo, fromName }) {
        const fromEmail = (this.from.match(/<([^>]+)>/)?.[1] || this.from).trim()
        const response = await fetch('https://api.mailersend.com/v1/email', {
          method: 'POST',
          headers: { Authorization: `Bearer ${process.env.MAILERSEND_API_TOKEN}`, 'content-type': 'application/json' },
          body: JSON.stringify({
            from: { email: fromEmail, name: fromName || 'ECHOSHIFTERS website' },
            to: [{ email: to }],
            reply_to: { email: replyTo },
            subject,
            text,
            html,
          }),
        })
        if (!response.ok) throw new Error(`MailerSend API error ${response.status}: ${(await response.text()).slice(0, 200)}`)
      },
    }
  }
  return null
}

async function saveSubmission(record) {
  try {
    const s = getStore(STORE_NAME)
    const raw = await s.get(SUBMISSIONS_KEY, { type: 'json' }).catch(() => null)
    const list = raw && Array.isArray(raw.submissions) ? raw.submissions : []
    list.push(record)
    await s.setJSON(SUBMISSIONS_KEY, { submissions: list.slice(-MAX_SUBMISSIONS_KEPT) })
    return true
  } catch {
    return false
  }
}

export default async (req) => {
  if (req.method !== 'POST') return json({ ok: false, error: 'method_not_allowed' }, 405)

  const ip = req.headers.get('x-nf-client-connection-ip') || req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'

  let body
  try {
    body = await req.json()
  } catch {
    return json({ ok: false, error: 'bad_json' }, 400)
  }

  // Honeypot: real visitors never fill the hidden `website` field. Bots get a
  // silent success so they do not adapt, and nothing is sent.
  if (typeof body.website === 'string' && body.website.trim()) return json({ ok: true })

  // Timing trap: a human takes at least a couple of seconds to write a
  // message; a form posted within 1.5s of rendering is a bot.
  const elapsed = Number(body.elapsed)
  if (Number.isFinite(elapsed) && elapsed >= 0 && elapsed < 1500) return json({ ok: true })

  if (rateLimited(ip)) return json({ ok: false, error: 'rate_limited' }, 429)

  const name = cleanText(body.name, MAX_NAME)
  const email = validEmail(body.email)
  const message = cleanText(body.message, MAX_MESSAGE)

  const errors = {}
  if (name.length < 1) errors.name = 'Please enter your name.'
  if (!email) errors.email = 'Please enter a valid email address.'
  if (message.length < MIN_MESSAGE) errors.message = 'Please write a message.'
  if (Object.keys(errors).length) return json({ ok: false, error: 'invalid_fields', fields: errors }, 400)

  // The subject must not let header injection through newlines.
  const oneLine = (s) => String(s).replace(/[\r\n]+/g, ' ').trim()
  const subject = `Website enquiry from ${oneLine(name).slice(0, 80)}`
  const text = `New message from the ECHOSHIFTERS contact form\n\nName: ${name}\nEmail: ${email}\n\n${message}\n`
  const html = `<p><strong>New message from the ECHOSHIFTERS contact form</strong></p>
<p><strong>Name:</strong> ${escapeHtml(name)}<br><strong>Email:</strong> ${escapeHtml(email)}</p>
<p style="white-space:pre-wrap">${escapeHtml(message)}</p>`

  const record = { id: randomUUID(), at: new Date().toISOString(), name, email, message: message.slice(0, 500), delivered: false, provider: null }

  const mailer = provider()
  if (!mailer) {
    record.provider = 'none'
    await saveSubmission(record)
    console.error('[contact] No email provider configured (set RESEND_API_KEY, BREVO_API_KEY or MAILERSEND_API_TOKEN). The message was stored in Netlify Blobs instead of emailed.')
    return json({ ok: false, error: 'email_not_configured' }, 503)
  }

  try {
    await mailer.send({ subject, text, html, replyTo: email, fromName: name })
    record.delivered = true
    record.provider = mailer.name
    await saveSubmission(record)
    return json({ ok: true })
  } catch (error) {
    record.provider = mailer.name
    record.error = String((error && error.message) || error).slice(0, 300)
    await saveSubmission(record)
    console.error('[contact] delivery failed:', record.error)
    return json({ ok: false, error: 'delivery_failed' }, 502)
  }
}
