#!/usr/bin/env node
/**
 * Estimate when Instagram's documented rolling content-publishing quota will
 * have room again. This does NOT predict undocumented temporary blocks or
 * other Graph API/app limits.
 *
 * Usage:
 *   node scripts/instagram-rate-limit.mjs
 *   node scripts/instagram-rate-limit.mjs --watch 60
 *
 * Requires IG_USER_ID and IG_ACCESS_TOKEN in the process environment or in
 * my-clerk-vite-app/.env (dotenv is loaded by Netlify CLI, not by this script).
 * The token is sent only to Meta's Graph API and is never printed.
 */

import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const API_VERSION = process.env.IG_API_VERSION || 'v26.0'
const DEFAULT_CHECK_INTERVAL_SECONDS = 300
const PUBLISHING_WINDOW_SECONDS = 24 * 60 * 60
const MAX_QUOTA_WINDOW_SECONDS = 90 * 24 * 60 * 60
function parseWindowSeconds(value) {
  if (!value) return PUBLISHING_WINDOW_SECONDS
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 60 || seconds > MAX_QUOTA_WINDOW_SECONDS) {
    throw new Error('IG_QUOTA_WINDOW_SECONDS must be an integer between 60 and 7776000.')
  }
  return seconds
}
function parseDotEnv(text) {
  const values = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/)
    if (!match) continue
    let value = match[2].trim()
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1)
    }
    values[match[1]] = value
  }
  return values
}

async function loadLocalEnv() {
  try {
    const text = await readFile(resolve(process.cwd(), '.env'), 'utf8')
    const parsed = parseDotEnv(text)
    for (const [key, value] of Object.entries(parsed)) {
      if (!process.env[key]) process.env[key] = value
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.ceil(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const remainder = total % 60
  if (hours) return `${hours}h ${minutes}m`
  if (minutes) return `${minutes}m ${remainder}s`
  return `${remainder}s`
}

function parseRetryAfter(value, nowMs) {
  if (!value) return null
  const seconds = Number(value)
  if (Number.isFinite(seconds) && seconds >= 0) return nowMs + seconds * 1000
  const date = Date.parse(value)
  return Number.isFinite(date) ? date : null
}

async function readPublishingQuota({ userId, token, nowMs = Date.now(), sinceSeconds } = {}) {
  const nowSeconds = Math.floor(nowMs / 1000)
  const since = sinceSeconds ?? nowSeconds - parseWindowSeconds(process.env.IG_QUOTA_WINDOW_SECONDS)
  const url = new URL(`https://graph.facebook.com/${API_VERSION}/${encodeURIComponent(userId)}/content_publishing_limit`)
  url.searchParams.set('fields', 'config,quota_usage')
  url.searchParams.set('since', String(since))
  url.searchParams.set('access_token', token)

  let response
  try {
    response = await fetch(url, { headers: { Accept: 'application/json' } })
  } catch (error) {
    return { ok: false, kind: 'network', message: `Could not reach Meta: ${error.message}` }
  }

  const retryAt = parseRetryAfter(response.headers.get('retry-after'), nowMs)
  let body
  try {
    body = await response.json()
  } catch {
    return {
      ok: false,
      kind: 'invalid-response',
      status: response.status,
      retryAt,
      message: 'Meta returned a non-JSON response; no reset time can be inferred.',
    }
  }

  if (!response.ok || body?.error) {
    const error = body?.error || {}
    const subcode = error.error_subcode
    const rawMessage = error.message || `HTTP ${response.status}`
    const rateLimited = Number(error.code) === 4 || Number(error.code) === 17 || Number(error.code) === 32 || response.status === 429
    return {
      ok: false,
      kind: rateLimited ? 'rate-limited' : 'api-error',
      status: response.status,
      code: error.code ?? null,
      subcode: subcode ?? null,
      isTransient: error.is_transient ?? null,
      retryAt,
      message: rawMessage,
    }
  }

  const record = Array.isArray(body.data) ? body.data[0] : body.data
  if (!record || !Number.isFinite(Number(record.quota_usage))) {
    return { ok: false, kind: 'invalid-response', message: 'Response did not include a numeric quota_usage.' }
  }

  const usage = Number(record.quota_usage)
  const total = Number(record.config?.quota_total)
  if (!Number.isFinite(total) || total <= 0) {
    return {
      ok: false,
      kind: 'invalid-response',
      usage,
      message: 'Response did not include a valid config.quota_total.',
    }
  }

  const windowSeconds = nowSeconds - since
  // The publishing-limit edge reports quota usage for the supplied `since`
  // interval; config is a limit, not an expiry timestamp. Once saturated,
  // the earliest possible release is one complete query window after `since`.
  return {
    ok: true,
    usage,
    total,
    duration: windowSeconds,
    checkedAt: nowMs,
    resetAt: usage >= total ? (since + windowSeconds) * 1000 : null,
  }
}

function renderResult(result, nowMs = Date.now()) {
  const checked = new Date(nowMs).toLocaleString()
  if (result.ok) {
    const remaining = Math.max(0, result.total - result.usage)
    console.log(`Checked ${checked}`)
    console.log(`Published containers in the rolling ${formatDuration(result.duration)} window: ${result.usage}/${result.total} (${remaining} remaining).`)
    if (result.usage >= result.total && result.resetAt) {
      const reset = new Date(result.resetAt)
      console.log(`Documented quota is expected to have room at about ${reset.toLocaleString()} (${formatDuration((result.resetAt - nowMs) / 1000)} from now).`)
    } else {
      console.log('The documented publishing quota is not currently exhausted.')
    }
    console.log('This only reports the documented rolling publishing quota; it cannot determine when an undocumented temporary restriction or a different API limit will clear.')
    return
  }

  console.log(`Checked ${checked}`)
  if (result.kind === 'rate-limited') {
    const details = [`Graph API code ${result.code ?? 'unknown'}`]
    if (result.subcode != null) details.push(`subcode ${result.subcode}`)
    if (result.isTransient != null) details.push(`is_transient=${result.isTransient}`)
    console.log(`Meta reported a rate-limit-like error (${details.join(', ')}): ${result.message}`)
    if (result.retryAt) {
      console.log(`Meta supplied Retry-After; retry no earlier than ${new Date(result.retryAt).toLocaleString()}.`)
    } else {
      console.log('Meta did not supply a reset timestamp. Its content_publishing_limit quota endpoint cannot reveal the expiry of every app-level or temporary publishing restriction, so an exact finish time is unavailable.')
    }
  } else {
    console.log(`Could not read the publishing quota (${result.kind}${result.status ? `, HTTP ${result.status}` : ''}): ${result.message}`)
    if (result.retryAt) console.log(`Retry-After suggests retrying at ${new Date(result.retryAt).toLocaleString()}.`)
  }
}

function parseArgs(argv) {
  const watchIndex = argv.indexOf('--watch')
  if (watchIndex < 0) return { intervalSeconds: null }
  const value = argv[watchIndex + 1]
  if (value == null || value.startsWith('--')) return { intervalSeconds: DEFAULT_CHECK_INTERVAL_SECONDS }
  const seconds = Number(value)
  if (!Number.isInteger(seconds) || seconds < 30) {
    throw new Error('--watch interval must be an integer of at least 30 seconds.')
  }
  return { intervalSeconds: seconds }
}

async function main() {
  await loadLocalEnv()
  const userId = process.env.IG_USER_ID
  const token = process.env.IG_ACCESS_TOKEN
  if (!userId || !token) {
    throw new Error('Set IG_USER_ID and IG_ACCESS_TOKEN in the environment or .env file.')
  }
  parseWindowSeconds(process.env.IG_QUOTA_WINDOW_SECONDS)

  const { intervalSeconds } = parseArgs(process.argv.slice(2))
  do {
    const nowMs = Date.now()
    const result = await readPublishingQuota({ userId, token, nowMs })
    renderResult(result, nowMs)
    if (intervalSeconds == null) break
    await new Promise((resolvePromise) => setTimeout(resolvePromise, intervalSeconds * 1000))
  } while (true)
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    console.error(error.message)
    process.exitCode = 1
  })
}

export { formatDuration, parseDotEnv, parseRetryAfter, readPublishingQuota, renderResult }
