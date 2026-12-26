// Server-side YouTube OAuth and token storage helpers.
//
// This module is intentionally backend-only: client ids, client secrets,
// authorization codes, access tokens and refresh tokens must never be returned
// to the browser or written to function logs.

import { randomBytes } from 'node:crypto'
import { getStore } from '@netlify/blobs'

const STORE_NAME = 'echoshifters-carousels'
const CONNECTION_KEY = 'config/youtube-connection'
const OAUTH_STATE_PREFIX = 'config/youtube-oauth-state/'
const STATE_TTL_MS = 10 * 60 * 1000

export const YOUTUBE_UPLOAD_SCOPE = 'https://www.googleapis.com/auth/youtube.upload'
// Full YouTube scope is needed to delete/manage uploaded videos. Connecting
// requests both: upload alone cannot delete.
export const YOUTUBE_DELETE_SCOPE = 'https://www.googleapis.com/auth/youtube'
export const YOUTUBE_OAUTH_SCOPES = `${YOUTUBE_UPLOAD_SCOPE} ${YOUTUBE_DELETE_SCOPE}`

export function env(key) {
  return process.env[key] || ''
}

export function youtubeStore() {
  return getStore(STORE_NAME)
}

export function youtubeOAuthConfig() {
  const overrides = typeof youtubeOAuthConfig.overrides === 'object' && youtubeOAuthConfig.overrides !== null
    ? youtubeOAuthConfig.overrides
    : {}
  return {
    clientId: overrides.clientId ?? env('YOUTUBE_CLIENT_ID'),
    clientSecret: overrides.clientSecret ?? env('YOUTUBE_CLIENT_SECRET'),
    redirectUri: overrides.redirectUri ?? (env('YOUTUBE_REDIRECT_URI') || 'https://echoshifters.com/.netlify/functions/youtube-callback'),
    refreshToken: overrides.refreshToken ?? env('YOUTUBE_REFRESH_TOKEN'),
  }
}

youtubeOAuthConfig.overrides = null

function configured(config) {
  return Boolean(config.clientId && config.clientSecret && config.redirectUri)
}

export function buildAuthorizationUrl(options = {}) {
  const config = youtubeOAuthConfig()
  if (!configured(config)) throw new Error('YouTube OAuth is not configured (YOUTUBE_CLIENT_ID, YOUTUBE_CLIENT_SECRET and YOUTUBE_REDIRECT_URI are required).')
  const state = options.state || randomBytes(24).toString('hex')
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: YOUTUBE_OAUTH_SCOPES,
    access_type: 'offline',
    include_granted_scopes: 'true',
    prompt: 'consent',
    state,
  })
  return { url: `https://accounts.google.com/o/oauth2/v2/auth?${params}`, state }
}

export async function createOAuthState() {
  const state = randomBytes(24).toString('hex')
  const createdAt = Date.now()
  await youtubeStore().setJSON(`${OAUTH_STATE_PREFIX}${state}`, { state, createdAt })
  return state
}

export async function consumeOAuthState(state) {
  const value = String(state || '').trim()
  if (!value || !/^[a-f0-9]{32,128}$/i.test(value)) return false
  const key = `${OAUTH_STATE_PREFIX}${value}`
  const record = await youtubeStore().get(key, { type: 'json' }).catch(() => null)
  await youtubeStore().delete(key).catch(() => { })
  if (!record || record.state !== value) return false
  return Number.isFinite(record.createdAt) && Date.now() - record.createdAt <= STATE_TTL_MS
}

export async function exchangeAuthorizationCode(code) {
  const config = youtubeOAuthConfig()
  if (!configured(config)) throw new Error('YouTube OAuth is not configured.')
  const body = new URLSearchParams({
    code: String(code || ''),
    client_id: config.clientId,
    client_secret: config.clientSecret,
    redirect_uri: config.redirectUri,
    grant_type: 'authorization_code',
  })
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.access_token) {
    const error = new Error(`YouTube token exchange failed${data.error ? ` (${data.error})` : ''}.`)
    error.status = 502
    error.providerError = data.error || ''
    throw error
  }
  return data
}

export async function getYouTubeConnection() {
  const config = youtubeOAuthConfig()
  const stored = await youtubeStore().get(CONNECTION_KEY, { type: 'json' }).catch(() => null)
  if (stored && stored.refresh_token) return { ...stored, source: 'blob' }
  if (config.refreshToken) {
    return {
      refresh_token: config.refreshToken,
      connected: true,
      source: 'env',
    }
  }
  return null
}

export async function saveYouTubeConnection(tokenData, metadata = {}) {
  const existing = await youtubeStore().get(CONNECTION_KEY, { type: 'json' }).catch(() => null)
  const next = {
    ...existing,
    ...metadata,
    access_token: tokenData.access_token || existing?.access_token || '',
    refresh_token: tokenData.refresh_token || existing?.refresh_token || '',
    token_type: tokenData.token_type || existing?.token_type || 'Bearer',
    scope: tokenData.scope || existing?.scope || YOUTUBE_OAUTH_SCOPES,
    expires_in: Number(tokenData.expires_in) || existing?.expires_in || 0,
    obtained_at: new Date().toISOString(),
    needs_reconnect: false,
    last_error: '',
  }
  if (!next.refresh_token) throw new Error('Google did not return a refresh token; reconnect with offline access.')
  await youtubeStore().setJSON(CONNECTION_KEY, next)
  return next
}

export async function refreshYouTubeAccessToken(connection) {
  const config = youtubeOAuthConfig()
  if (!configured(config)) throw new Error('YouTube OAuth is not configured.')
  if (!connection?.refresh_token) throw new Error('No YouTube refresh token is stored; reconnect YouTube.')
  const body = new URLSearchParams({
    client_id: config.clientId,
    client_secret: config.clientSecret,
    refresh_token: connection.refresh_token,
    grant_type: 'refresh_token',
  })
  const response = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok || !data.access_token) {
    const revoked = data.error === 'invalid_grant'
    const error = new Error(revoked ? 'YouTube authorization was revoked or expired; reconnect YouTube.' : `YouTube token refresh failed${data.error ? ` (${data.error})` : ''}.`)
    error.status = revoked ? 401 : 502
    error.revoked = revoked
    error.providerError = data.error || ''
    throw error
  }
  const existing = await youtubeStore().get(CONNECTION_KEY, { type: 'json' }).catch(() => null)
  if (existing?.refresh_token) {
    await youtubeStore().setJSON(CONNECTION_KEY, {
      ...existing,
      access_token: data.access_token,
      token_type: data.token_type || existing.token_type || 'Bearer',
      scope: data.scope || existing.scope || YOUTUBE_OAUTH_SCOPES,
      expires_in: Number(data.expires_in) || existing.expires_in || 0,
      obtained_at: new Date().toISOString(),
      needs_reconnect: false,
      last_error: '',
    })
  }
  return data
}

export function accessTokenIsFresh(connection) {
  if (!connection?.access_token) return false
  const obtainedAt = Date.parse(connection.obtained_at || '')
  const expiresIn = Number(connection.expires_in) || 0
  if (!Number.isFinite(obtainedAt) || expiresIn <= 0) return false
  return Date.now() < obtainedAt + Math.max(0, expiresIn - 300) * 1000
}

export async function getValidYouTubeAccessToken() {
  const connection = await getYouTubeConnection()
  if (!connection) {
    const error = new Error('YouTube is not connected.')
    error.status = 401
    throw error
  }
  if (accessTokenIsFresh(connection)) return { accessToken: connection.access_token, connection }
  const refreshed = await refreshYouTubeAccessToken(connection)
  return {
    accessToken: refreshed.access_token,
    connection: { ...connection, ...refreshed, obtained_at: new Date().toISOString() },
  }
}

export async function markYouTubeNeedsReconnect(error) {
  const stored = await youtubeStore().get(CONNECTION_KEY, { type: 'json' }).catch(() => null)
  if (!stored) return
  await youtubeStore().setJSON(CONNECTION_KEY, {
    ...stored,
    needs_reconnect: true,
    last_error: String(error?.message || error || 'YouTube authorization requires reconnection.'),
  })
}

export function publicConnectionStatus(connection) {
  const config = youtubeOAuthConfig()
  if (!connection) {
    return {
      connected: false,
      needs_reconnect: false,
      source: null,
      can_connect: Boolean(config.clientId && config.clientSecret && config.redirectUri),
    }
  }
  return {
    connected: Boolean(connection.refresh_token) && !connection.needs_reconnect,
    needs_reconnect: Boolean(connection.needs_reconnect),
    source: connection.source || null,
    token_type: connection.token_type || 'Bearer',
    scope: connection.scope || YOUTUBE_OAUTH_SCOPES,
    obtained_at: connection.obtained_at || null,
    expires_in: Number(connection.expires_in) || null,
  }
}
