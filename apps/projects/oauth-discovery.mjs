// MCP OAuth discovery: protected resource metadata + authorization server metadata + dynamic client registration.
// Pure Node.js, zero external dependencies. Every endpoint must pass validateOauthEndpoint with the caller's options.
// Security boundaries: redirects are refused, every request has its own 15s deadline, bodies are capped at 256KB and
// must be JSON, and errors carry only safe codes (never server text, tokens, or client secrets).
import {validateOauthEndpoint, transportFor, cancelBody} from './oauth-pkce.mjs'

const TIMEOUT_MS = 15000
const MAX_BODY_BYTES = 256 * 1024
const MAX_SCOPES = 20

const fail = code => { throw Object.assign(Error(code), {code}) }
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const checkActive = signal => { if (signal?.aborted) fail('aborted') }

async function checkEndpoint(raw, opts) {
  try {
    return await validateOauthEndpoint(raw, opts)
  } catch (err) {
    if (err?.code === 'oauth_blocked') fail('oauth_blocked')
    fail('oauth_bad_response')
  }
}

async function readBoundedJson(res, state) {
  const reader = res.body?.getReader?.()
  if (!reader) {
    let text
    try {
      text = await res.text()
    } catch {
      if (state.signal?.aborted) fail('aborted')
      if (state.timedOut) fail('oauth_timeout')
      fail('oauth_bad_response')
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_BODY_BYTES) fail('oauth_bad_response')
    try { return JSON.parse(text) } catch { fail('oauth_bad_response') }
  }
  const chunks = []
  let size = 0
  try {
    for (;;) {
      const {value, done} = await reader.read()
      if (state.signal?.aborted) fail('aborted')
      if (state.timedOut) fail('oauth_timeout')
      if (done) break
      size += value.byteLength
      if (size > MAX_BODY_BYTES) fail('oauth_bad_response')
      chunks.push(value)
    }
  } catch (err) {
    if (err?.code) throw err
    if (state.signal?.aborted) fail('aborted')
    if (state.timedOut) fail('oauth_timeout')
    fail('oauth_bad_response')
  } finally {
    try { await reader.cancel() } catch {}
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { fail('oauth_bad_response') }
}

async function requestJson(url, {method = 'GET', headers = {}, body, signal} = {}, opts = {}) {
  checkActive(signal)
  const target = await checkEndpoint(url, opts)
  checkActive(signal)
  let post
  try {
    post = await transportFor(target, opts, 'oauth_blocked')
  } catch (err) {
    if (err?.code === 'oauth_blocked' || err?.code === 'aborted') fail(err.code)
    fail('oauth_unavailable')
  }
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => { timedOut = true; controller.abort() }, TIMEOUT_MS)
  timer.unref?.()
  const onAbort = () => controller.abort()
  signal?.addEventListener('abort', onAbort, {once: true})
  if (signal?.aborted) controller.abort()
  try {
    let res
    try {
      res = await post({
        method,
        headers: {Accept: 'application/json', ...headers},
        body,
        redirect: 'manual',
        signal: controller.signal,
      })
    } catch {
      if (signal?.aborted) fail('aborted')
      if (timedOut) fail('oauth_timeout')
      fail('oauth_unavailable')
    }
    if (signal?.aborted) { void cancelBody(res); fail('aborted') }
    if (timedOut) { void cancelBody(res); fail('oauth_timeout') }
    if (res.status >= 300 && res.status < 400) { void cancelBody(res); fail('oauth_blocked') }
    if (!res.ok) {
      void cancelBody(res)
      return {ok: false, status: res.status, headers: res.headers}
    }
    const data = await readBoundedJson(res, {signal, timedOut})
    return {ok: true, status: res.status, headers: res.headers, data}
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

function resourceMetadataUrl(header) {
  if (typeof header !== 'string') return null
  const match = /(?:^|[\s,])resource_metadata\s*=\s*(?:"([^"]+)"|([^\s,]+))/i.exec(header)
  const value = match?.[1] ?? match?.[2] ?? ''
  return value.trim() || null
}

function pickScopes(data) {
  const out = []
  const seen = new Set()
  if (!Array.isArray(data?.scopes_supported)) return out
  for (const item of data.scopes_supported) {
    if (out.length >= MAX_SCOPES) break
    if (typeof item !== 'string') continue
    const scope = item.trim()
    if (!scope || scope.length > 128 || /[\u0000-\u0020\u007f"\\]/.test(scope)) continue
    if (seen.has(scope)) continue
    seen.add(scope)
    out.push(scope)
  }
  return out
}

function sameOrigin(a, b) {
  try { return new URL(a).origin === new URL(b).origin } catch { return false }
}

function normalizeIssuer(raw) {
  return String(raw).replace(/\/+$/, '')
}

async function protectedResourceMetadata(resourceUrl, signal, opts) {
  const init = await requestJson(resourceUrl, {
    method: 'POST',
    headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream'},
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1, method: 'initialize',
      params: {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'Pharness', version: '1'}},
    }),
    signal,
  }, opts)
  const hinted = resourceMetadataUrl(init.headers?.get?.('www-authenticate'))
  if (hinted) {
    let target
    try { target = new URL(hinted, resourceUrl).toString() } catch { fail('oauth_bad_response') }
    const res = await requestJson(target, {signal}, opts)
    if (!res.ok) fail('oauth_unavailable')
    return res.data
  }
  const u = new URL(resourceUrl)
  const path = u.pathname === '/' ? '' : u.pathname.replace(/\/+$/, '')
  const candidates = [...new Set([
    u.origin + '/.well-known/oauth-protected-resource' + path,
    u.origin + '/.well-known/oauth-protected-resource',
  ])]
  for (const candidate of candidates) {
    checkActive(signal)
    const res = await requestJson(candidate, {signal}, opts)
    if (res.ok) return res.data
  }
  // Older servers (Atlassian) publish no resource document: the MCP origin itself is the authorization server.
  if (init.status === 401) return {}
  fail('oauth_unavailable')
}

async function authorizationServerMetadata(issuerUrl, signal, opts) {
  const issuer = new URL(issuerUrl)
  const issuerPath = issuer.pathname === '/' ? '' : issuer.pathname.replace(/\/+$/, '')
  const base = normalizeIssuer(issuerUrl)
  const candidates = [...new Set([
    issuer.origin + '/.well-known/oauth-authorization-server' + issuerPath,
    issuer.origin + '/.well-known/openid-configuration' + issuerPath,
    base + '/.well-known/openid-configuration',
  ])]
  for (const candidate of candidates) {
    checkActive(signal)
    const res = await requestJson(candidate, {signal}, opts)
    if (!res.ok) continue
    const data = res.data
    if (!isObject(data)) fail('oauth_bad_response')
    if (typeof data.issuer !== 'string' || normalizeIssuer(data.issuer) !== base) fail('oauth_bad_response')
    if (!Array.isArray(data.code_challenge_methods_supported) || !data.code_challenge_methods_supported.includes('S256')) {
      fail('oauth_unavailable')
    }
    return data
  }
  fail('oauth_unavailable')
}

/** Discover OAuth endpoints for a protected MCP resource using MCP authorization metadata rules. */
export async function discoverAuth({resource, signal, registered = false} = {}, opts = {}) {
  checkActive(signal)
  const resourceUrl = await checkEndpoint(resource, opts)
  checkActive(signal)
  const protectedData = await protectedResourceMetadata(resourceUrl, signal, opts)
  checkActive(signal)
  if (!isObject(protectedData)) fail('oauth_bad_response')
  if (protectedData.resource !== undefined) {
    if (typeof protectedData.resource !== 'string' || !protectedData.resource.trim() ||
        !sameOrigin(protectedData.resource, resourceUrl)) fail('oauth_bad_response')
  }
  const authServerRaw = Array.isArray(protectedData.authorization_servers) &&
    typeof protectedData.authorization_servers[0] === 'string' && protectedData.authorization_servers[0].trim()
    ? protectedData.authorization_servers[0].trim()
    : new URL(resourceUrl).origin
  const issuerUrl = await checkEndpoint(authServerRaw, opts)
  checkActive(signal)
  const metadata = await authorizationServerMetadata(issuerUrl, signal, opts)
  checkActive(signal)
  if (typeof metadata.authorization_endpoint !== 'string' || !metadata.authorization_endpoint.trim()) fail('oauth_bad_response')
  if (typeof metadata.token_endpoint !== 'string' || !metadata.token_endpoint.trim()) fail('oauth_bad_response')
  // A client the user registered themselves does not need dynamic registration.
  const canRegister = typeof metadata.registration_endpoint === 'string' && metadata.registration_endpoint.trim() !== ''
  if (!canRegister && !registered) fail('oauth_needs_client')
  const authorizeUrl = await checkEndpoint(metadata.authorization_endpoint, opts)
  const tokenUrl = await checkEndpoint(metadata.token_endpoint, opts)
  const registrationUrl = canRegister ? await checkEndpoint(metadata.registration_endpoint, opts) : null
  let revokeUrl = null
  if (metadata.revocation_endpoint !== undefined && metadata.revocation_endpoint !== null && metadata.revocation_endpoint !== '') {
    if (typeof metadata.revocation_endpoint !== 'string') fail('oauth_bad_response')
    revokeUrl = await checkEndpoint(metadata.revocation_endpoint, opts)
  }
  checkActive(signal)
  return {
    resource: resourceUrl,
    authorizeUrl,
    tokenUrl,
    registrationUrl,
    revokeUrl,
    scopes: pickScopes(protectedData),
  }
}

function cleanText(value, max) {
  if (typeof value !== 'string') fail('oauth_bad_response')
  const text = value.trim()
  if (!text || text.length > max || /[\u0000-\u001f\u007f]/.test(text)) fail('oauth_bad_response')
  return text
}

/** Register a public PKCE client with RFC 7591 dynamic client registration; secrets are never returned. */
export async function registerClient({registrationUrl, redirectUri, clientName, scopes, signal} = {}, opts = {}) {
  checkActive(signal)
  const url = await checkEndpoint(registrationUrl, opts)
  const redirect = cleanText(redirectUri, 1000)
  if (/[\u0020"\\]/.test(redirect) || !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(redirect)) fail('oauth_bad_response')
  const name = typeof clientName === 'string' && clientName.trim() ? cleanText(clientName, 200) : 'Pharness'
  if (scopes !== undefined && !Array.isArray(scopes)) fail('oauth_bad_response')
  checkActive(signal)
  const res = await requestJson(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      client_name: name,
      redirect_uris: [redirect],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
    signal,
  }, opts)
  if (!res.ok) fail('oauth_unavailable')
  const data = res.data
  if (!isObject(data)) fail('oauth_bad_response')
  const method = typeof data.token_endpoint_auth_method === 'string' ? data.token_endpoint_auth_method : null
  const hasSecret = Object.hasOwn(data, 'client_secret') && data.client_secret !== null &&
    data.client_secret !== undefined && String(data.client_secret) !== ''
  if (hasSecret && method !== 'none') fail('oauth_needs_client')
  if (typeof data.client_id !== 'string' || !data.client_id.trim()) fail('oauth_bad_response')
  const clientId = cleanText(data.client_id, 256)
  checkActive(signal)
  return {clientId}
}
