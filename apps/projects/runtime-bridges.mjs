// Unified host controller for optional loopback AgentVoice and outbound
// secret injection. Wraps voice-bridge.mjs and secret-proxy.mjs. Secret
// values stay in closures: they never appear in status snapshots, logs, or
// error messages. Pure ESM, zero extra dependencies.

import {
  DEFAULT_VOICE_BASE_URL,
  probeVoiceServer,
  createVoiceSession,
  validateVoiceBaseUrl,
} from './voice-bridge.mjs'
import {createSecretInjector} from './secret-proxy.mjs'

export const DEFAULT_RUNTIME_VOICE_URL = DEFAULT_VOICE_BASE_URL
export const SECRET_PLACEHOLDER_RE = /\{\{SECRET:([A-Za-z0-9._-]{1,64})\}\}/g
export const REDACTED = '[REDACTED]'

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1'])
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SECRET_NAME_RE = /^[A-Za-z0-9._-]{1,64}$/
const HEADER_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
const MAX_SECRET_LENGTH = 4000
const MAX_URL_LENGTH = 2048
const MAX_BODY_CHARS = 256 * 1024
const MAX_ALLOWED = 64
const MAX_ORIGINS = 32
const PRIVATE_RESPONSE_HEADERS = new Set([
  'set-cookie', 'set-cookie2', 'cookie', 'authorization', 'proxy-authorization',
])
const PLACEHOLDER_PREFIX = 'PHARNESS_SECRET_'
const FORBIDDEN_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'keep-alive',
  'proxy-connection',
  'te',
  'trailer',
  'upgrade',
])

function makeError(code, message = code) {
  const err = new Error(message)
  err.code = code
  return err
}

function fail(code, message) {
  throw makeError(code, message)
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function replaceAll(text, search, replacement) {
  return text.split(search).join(replacement)
}

function encodeSafe(value) {
  try {
    return encodeURIComponent(value)
  } catch {
    return value
  }
}

function placeholderForName(name) {
  const sanitized = name.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()
  const padded = sanitized.length >= 4 ? sanitized : `${sanitized}${'X'.repeat(4 - sanitized.length)}`
  return `${PLACEHOLDER_PREFIX}${padded}`
}

function findSecretNames(text) {
  if (typeof text !== 'string' || !text) return []
  const names = []
  SECRET_PLACEHOLDER_RE.lastIndex = 0
  let match
  while ((match = SECRET_PLACEHOLDER_RE.exec(text))) names.push(match[1])
  return names
}

function collectNamesFromValue(value, into) {
  if (typeof value === 'string') {
    for (const name of findSecretNames(value)) into.add(name)
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value) collectNamesFromValue(entry, into)
    return
  }
  if (isPlainObject(value)) {
    for (const entry of Object.values(value)) collectNamesFromValue(entry, into)
  }
}

function mapStrings(value, mapper) {
  if (typeof value === 'string') return mapper(value)
  if (Array.isArray(value)) return value.map(entry => mapStrings(entry, mapper))
  if (isPlainObject(value)) {
    const out = {}
    for (const [key, entry] of Object.entries(value)) out[key] = mapStrings(entry, mapper)
    return out
  }
  return value
}

function readHeaders(input) {
  const out = {}
  if (input === undefined || input === null) return out
  let entries
  if (typeof input.entries === 'function' && typeof input.get === 'function') {
    entries = Array.from(input.entries())
  } else if (typeof input === 'object' && !Array.isArray(input)) {
    entries = Object.entries(input)
  } else {
    fail('secret_header_invalid', 'Request headers must be a plain object or Headers')
  }
  for (const [rawName, rawValue] of entries) {
    if (rawValue === undefined || rawValue === null) continue
    if (typeof rawName !== 'string' || !HEADER_TOKEN_RE.test(rawName)) {
      fail('secret_header_invalid', 'Request header name is not a valid HTTP token')
    }
    const name = rawName.toLowerCase()
    if (FORBIDDEN_HEADERS.has(name)) {
      fail('secret_header_invalid', `Request header ${name} is not allowed`)
    }
    if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
      fail('secret_header_invalid', `Request header ${name} must be a string`)
    }
    const value = String(rawValue)
    if (/[\r\n\u0000]/.test(value)) {
      fail('secret_header_invalid', `Request header ${name} contains forbidden characters`)
    }
    if (Object.hasOwn(out, name)) {
      fail('secret_header_invalid', `Request header ${name} is duplicated`)
    }
    out[name] = value
  }
  return out
}

function parseRequestUrl(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_URL_LENGTH || CONTROL_CHAR_RE.test(raw)) {
    fail('secret_url_invalid', 'Request URL is invalid')
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    fail('secret_url_invalid', 'Request URL is invalid')
  }
  if (url.username || url.password) {
    fail('secret_url_invalid', 'Request URL must not contain credentials')
  }
  return url
}

function isLoopbackHttp(url) {
  return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname)
}

function isInjectableDestination(url) {
  return url.protocol === 'https:' || isLoopbackHttp(url)
}

function normalizeOrigin(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 256 || CONTROL_CHAR_RE.test(raw)) {
    fail('secret_allow_invalid', 'Allowed secret origin is invalid')
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    fail('secret_allow_invalid', 'Allowed secret origin is invalid')
  }
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    fail('secret_allow_invalid', 'Allowed secret origin must be an exact origin')
  }
  if (url.protocol === 'https:') return url.origin
  if (isLoopbackHttp(url)) return url.origin
  fail('secret_allow_invalid', 'Allowed secret origin must be HTTPS or loopback HTTP')
}

function normalizeHost(raw) {
  if (typeof raw !== 'string' || !raw || raw.length > 253 || CONTROL_CHAR_RE.test(raw)) {
    fail('secret_allow_invalid', 'Allowed secret host is invalid')
  }
  return raw.trim().toLowerCase()
}

function pathAllowed(pathname, pathPrefix) {
  if (!pathPrefix || pathPrefix === '/') return true
  if (pathPrefix.endsWith('/')) return pathname.startsWith(pathPrefix)
  return pathname === pathPrefix || pathname.startsWith(`${pathPrefix}/`)
}

function scopeAllowed(pathname, scopes) {
  if (!scopes || scopes.length === 0) return true
  return scopes.some(scope => pathAllowed(pathname, scope.startsWith('/') ? scope : `/${scope}`))
}

function normalizePathPrefix(raw) {
  if (raw === undefined || raw === null) return '/'
  if (typeof raw !== 'string' || !raw.startsWith('/') || raw.length > 512 || CONTROL_CHAR_RE.test(raw)) {
    fail('secret_allow_invalid', 'Allowed secret pathPrefix is invalid')
  }
  return raw
}

function normalizeScopes(raw) {
  if (raw === undefined || raw === null) return []
  if (!Array.isArray(raw) || raw.length > 32) {
    fail('secret_allow_invalid', 'Allowed secret scopes are invalid')
  }
  return raw.map(scope => {
    if (typeof scope !== 'string' || !scope || scope.length > 128 || CONTROL_CHAR_RE.test(scope)) {
      fail('secret_allow_invalid', 'Allowed secret scope is invalid')
    }
    return scope
  })
}

function normalizeAllowedEntry(entry, index) {
  if (typeof entry === 'string') {
    if (!SECRET_NAME_RE.test(entry)) fail('secret_allow_invalid', `Allowed secret #${index} has an invalid name`)
    return {
      name: entry,
      origins: null,
      hosts: null,
      header: null,
      prefix: '',
      pathPrefix: '/',
      scopes: [],
    }
  }
  if (!isPlainObject(entry) || typeof entry.name !== 'string' || !SECRET_NAME_RE.test(entry.name)) {
    fail('secret_allow_invalid', `Allowed secret #${index} has an invalid name`)
  }
  const origins = []
  if (entry.origins !== undefined) {
    if (!Array.isArray(entry.origins) || entry.origins.length === 0 || entry.origins.length > MAX_ORIGINS) {
      fail('secret_allow_invalid', `Allowed secret #${index} has invalid origins`)
    }
    for (const origin of entry.origins) origins.push(normalizeOrigin(origin))
  }
  if (entry.origin !== undefined) origins.push(normalizeOrigin(entry.origin))
  const hosts = []
  if (entry.hosts !== undefined) {
    if (!Array.isArray(entry.hosts) || entry.hosts.length === 0 || entry.hosts.length > MAX_ORIGINS) {
      fail('secret_allow_invalid', `Allowed secret #${index} has invalid hosts`)
    }
    for (const host of entry.hosts) hosts.push(normalizeHost(host))
  }
  if (entry.host !== undefined) hosts.push(normalizeHost(entry.host))
  if (origins.length === 0 && hosts.length === 0) {
    fail('secret_allow_invalid', `Allowed secret #${index} must list origins or hosts`)
  }

  let header = null
  if (entry.header !== undefined) {
    if (typeof entry.header !== 'string' || !HEADER_TOKEN_RE.test(entry.header)) {
      fail('secret_allow_invalid', `Allowed secret #${index} has an invalid header`)
    }
    header = entry.header.toLowerCase()
    if (FORBIDDEN_HEADERS.has(header)) {
      fail('secret_allow_invalid', `Allowed secret #${index} has an invalid header`)
    }
  }
  let prefix = ''
  if (entry.prefix !== undefined) {
    if (header === null || typeof entry.prefix !== 'string' || entry.prefix.length > 64 || CONTROL_CHAR_RE.test(entry.prefix)) {
      fail('secret_allow_invalid', `Allowed secret #${index} has an invalid prefix`)
    }
    prefix = entry.prefix
  }

  return {
    name: entry.name,
    origins: origins.length ? new Set(origins) : null,
    hosts: hosts.length ? new Set(hosts) : null,
    header,
    prefix,
    pathPrefix: normalizePathPrefix(entry.pathPrefix),
    scopes: normalizeScopes(entry.scopes),
  }
}

function normalizeAllowedSecrets(allowedSecrets) {
  if (allowedSecrets === undefined || allowedSecrets === null) return new Map()
  const entries = []
  if (Array.isArray(allowedSecrets)) {
    if (allowedSecrets.length > MAX_ALLOWED) fail('secret_allow_invalid', 'Too many allowed secrets')
    allowedSecrets.forEach((entry, index) => entries.push(normalizeAllowedEntry(entry, index)))
  } else if (isPlainObject(allowedSecrets)) {
    const keys = Object.keys(allowedSecrets)
    if (keys.length > MAX_ALLOWED) fail('secret_allow_invalid', 'Too many allowed secrets')
    keys.forEach((key, index) => {
      const value = allowedSecrets[key]
      if (value === true) entries.push(normalizeAllowedEntry(key, index))
      else if (isPlainObject(value)) entries.push(normalizeAllowedEntry({name: key, ...value}, index))
      else fail('secret_allow_invalid', `Allowed secret #${index} has an invalid shape`)
    })
  } else {
    fail('secret_allow_invalid', 'allowedSecrets must be an array or object')
  }
  const byName = new Map()
  for (const entry of entries) {
    if (byName.has(entry.name)) fail('secret_allow_invalid', 'Duplicate allowed secret name')
    byName.set(entry.name, entry)
  }
  return byName
}

function destinationAllows(rule, url) {
  if (!isInjectableDestination(url)) return false
  if (!pathAllowed(url.pathname, rule.pathPrefix)) return false
  if (!scopeAllowed(url.pathname, rule.scopes)) return false
  if (rule.origins && !rule.origins.has(url.origin)) return false
  if (rule.hosts && !rule.hosts.has(url.hostname.toLowerCase())) return false
  if (!rule.origins && !rule.hosts) return false
  return true
}

function extractSecretValue(entry) {
  if (typeof entry === 'string') return entry
  if (!entry || typeof entry !== 'object') return null
  if (typeof entry.value === 'string') return entry.value
  if (entry.kind === 'bearer' && typeof entry.token === 'string') return entry.token
  if (entry.kind === 'oauth' && typeof entry.accessToken === 'string') return entry.accessToken
  if (typeof entry.token === 'string') return entry.token
  if (typeof entry.accessToken === 'string') return entry.accessToken
  return null
}

function validSecretValue(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_SECRET_LENGTH &&
    !CONTROL_CHAR_RE.test(value)
  )
}

function voiceStateFromProbe(probe) {
  if (probe?.available === true) return 'ready'
  if (probe?.reason === 'not_ready') return 'not_ready'
  return 'offline'
}

function publicVoiceStatus({probe, url, state}) {
  return {
    state,
    available: probe?.available === true,
    reason: typeof probe?.reason === 'string' ? probe.reason : 'unreachable',
    url,
    status: typeof probe?.status === 'number' ? probe.status : null,
  }
}

function sanitizeVoiceUrl(raw) {
  try {
    return validateVoiceBaseUrl(raw)
  } catch {
    return typeof raw === 'string' && raw.trim() ? raw.trim().slice(0, 512) : DEFAULT_RUNTIME_VOICE_URL
  }
}

async function readOutboundBody(body, limit, signal) {
  if (!body) return {text: '', truncated: false}
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let text = ''
  let remaining = limit
  const cancel = () => { reader.cancel().catch(() => {}) }
  signal.addEventListener('abort', cancel, {once: true})
  try {
    for (;;) {
      signal.throwIfAborted()
      const {done, value} = await reader.read()
      if (done) return {text: text + decoder.decode(), truncated: false}
      const chunk = value.subarray(0, remaining)
      text += decoder.decode(chunk, {stream: true})
      remaining -= chunk.byteLength
      if (chunk.byteLength < value.byteLength) {
        cancel()
        // Leave a partial UTF-8 sequence in the decoder.
        return {text, truncated: true}
      }
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    reader.releaseLock()
  }
}

/**
 * Create a secret-free runtime bridge coordinator.
 * Voice probing never throws. Outbound injection resolves secrets on demand
 * and only for explicitly allowed HTTPS or loopback destinations.
 */
export function createRuntimeBridges({
  secrets,
  voiceUrl = DEFAULT_RUNTIME_VOICE_URL,
  fetchImpl,
  now = Date.now,
} = {}) {
  const resolvedFetch = typeof fetchImpl === 'function' ? fetchImpl : fetch
  const clock = typeof now === 'function' ? now : Date.now
  const normalizedVoiceUrl = sanitizeVoiceUrl(voiceUrl)

  let closed = false
  const shutdown = new AbortController()
  let session = null
  const knownValues = []

  function assertOpen() {
    if (closed) fail('bridges_closed', 'Runtime bridges are closed')
  }

  function rememberValue(value) {
    if (!validSecretValue(value)) return
    if (!knownValues.includes(value)) knownValues.push(value)
    const encoded = encodeSafe(value)
    if (encoded !== value && !knownValues.includes(encoded)) knownValues.push(encoded)
  }

  function scrubText(text) {
    let out
    try {
      out = typeof text === 'string' ? text : text === undefined || text === null ? '' : String(text)
    } catch {
      return ''
    }
    const ordered = [...knownValues].sort((a, b) => b.length - a.length)
    for (const value of ordered) {
      if (!value) continue
      out = replaceAll(out, value, REDACTED)
    }
    return out
  }

  function scrubError(err) {
    const code = typeof err?.code === 'string' ? err.code : 'runtime_bridge_error'
    const message = scrubText(typeof err?.message === 'string' ? err.message : code)
    const wrapped = makeError(code, message || code)
    return wrapped
  }

  async function lookupSecret(name) {
    let entry
    try {
      if (secrets && typeof secrets.get === 'function') {
        entry = await secrets.get(name)
      } else if (secrets instanceof Map) {
        entry = secrets.get(name)
      } else if (isPlainObject(secrets) || (secrets && typeof secrets === 'object')) {
        entry = secrets[name]
      } else {
        return null
      }
    } catch {
      fail('secret_unavailable', 'Secret is unavailable')
    }
    const value = extractSecretValue(entry)
    if (!validSecretValue(value)) return null
    rememberValue(value)
    if (entry?.kind === 'oauth') rememberValue(entry.refreshToken)
    return value
  }

  async function voiceStatus() {
    let probe
    try {
      probe = await probeVoiceServer({
        baseUrl: voiceUrl,
        fetchImpl: resolvedFetch,
      })
    } catch {
      probe = {available: false, status: null, reason: 'unreachable'}
    }
    const state = voiceStateFromProbe(probe)
    return publicVoiceStatus({
      probe,
      url: normalizedVoiceUrl,
      state,
    })
  }

  function ensureSession() {
    if (session) return session
    try {
      session = createVoiceSession({
        baseUrl: voiceUrl,
        fetchImpl: resolvedFetch,
      })
    } catch (err) {
      throw scrubError(err)
    }
    return session
  }

  function sessionView(snapshot) {
    return {
      state: snapshot.state,
      available: snapshot.available === true,
      reason: snapshot.reason,
      url: snapshot.baseUrl || normalizedVoiceUrl,
      status: snapshot.state,
      sessionId: snapshot.sessionId,
      error: snapshot.error,
      startedAt: snapshot.startedAt,
      endedAt: snapshot.endedAt,
      updatedAt: snapshot.updatedAt ?? clock(),
    }
  }

  async function voiceStart(options = {}) {
    assertOpen()
    const active = ensureSession()
    try {
      const snapshot = await active.start(options)
      return sessionView(snapshot)
    } catch (err) {
      throw scrubError(err)
    }
  }

  function voiceStop(reason = 'stopped') {
    if (!session) {
      return {
        state: 'stopped',
        available: false,
        reason: 'stopped',
        url: normalizedVoiceUrl,
        status: 'stopped',
        sessionId: null,
        error: null,
        startedAt: null,
        endedAt: clock(),
        updatedAt: clock(),
      }
    }
    const snapshot = session.stop(reason)
    return sessionView(snapshot)
  }

  function rewritePlaceholders(text, values) {
    let out = text
    for (const [name, value] of values) {
      out = replaceAll(out, `{{SECRET:${name}}}`, value)
    }
    return out
  }

  function rewriteToProxyPlaceholders(text, names) {
    let out = text
    for (const name of names) {
      out = replaceAll(out, `{{SECRET:${name}}}`, placeholderForName(name))
    }
    return out
  }

  async function prepareOutbound({url, headers, body, allowedSecrets} = {}, hydratePath = false) {
    assertOpen()
    try {
      const parsed = parseRequestUrl(url)
      const outHeaders = readHeaders(headers)
      if (typeof body === 'string' && body.length > MAX_BODY_CHARS) {
        fail('secret_body_invalid', 'Request body exceeded size limit')
      }

      if (findSecretNames(parsed.hash).length > 0) {
        fail('secret_placement_denied', 'Secret placeholder is not allowed in this part of the request')
      }

      // URL escapes braces in paths. Restore only literal markers for host sends.
      const pathname = hydratePath && url.includes('{{SECRET:')
        ? parsed.pathname.replace(/%7B%7BSECRET:([A-Za-z0-9._-]{1,64})%7D%7D/g, (encoded, name) => {
          const marker = `{{SECRET:${name}}}`
          return url.includes(marker) ? marker : encoded
        })
        : parsed.pathname
      const pathAndSearch = pathname + parsed.search
      const used = new Set()
      for (const name of findSecretNames(pathAndSearch)) used.add(name)
      for (const value of Object.values(outHeaders)) {
        for (const name of findSecretNames(value)) used.add(name)
      }
      collectNamesFromValue(body, used)

      if (used.size === 0) {
        return {url: parsed.href, headers: outHeaders, body, injected: []}
      }

      if (!isInjectableDestination(parsed)) {
        fail('secret_origin_denied', 'Secret placeholder is not approved for this destination')
      }

      const rules = normalizeAllowedSecrets(allowedSecrets)
      const resolved = new Map()
      for (const name of used) {
        const rule = rules.get(name)
        if (!rule) fail('secret_not_allowed', 'Secret is not in the allowed set')
        if (!destinationAllows(rule, parsed)) {
          fail('secret_origin_denied', 'Secret placeholder is not approved for this destination')
        }
        if (rule.header) {
          const locations = []
          if (findSecretNames(pathAndSearch).includes(name)) locations.push('url')
          for (const [headerName, headerValue] of Object.entries(outHeaders)) {
            if (findSecretNames(headerValue).includes(name)) locations.push(headerName)
          }
          const bodyNames = new Set()
          collectNamesFromValue(body, bodyNames)
          if (bodyNames.has(name)) locations.push('body')
          if (locations.some(where => where !== rule.header)) {
            fail('secret_placement_denied', 'Secret placeholder is not allowed in this part of the request')
          }
          if (rule.prefix) {
            const actual = outHeaders[rule.header]
            const expected = `${rule.prefix}{{SECRET:${name}}}`
            if (
              typeof actual !== 'string' ||
              actual.length !== expected.length ||
              actual.slice(0, rule.prefix.length).toLowerCase() !== rule.prefix.toLowerCase() ||
              !actual.endsWith(`{{SECRET:${name}}}`)
            ) {
              fail('secret_placement_denied', 'Secret placeholder is not allowed in this part of the request')
            }
          }
        }
        const value = await lookupSecret(name)
        if (!value) fail('secret_unavailable', 'Secret is unavailable')
        resolved.set(name, value)
      }

      const names = [...resolved.keys()]
      if (parsed.protocol === 'https:') {
        const bindings = names.map(name => {
          const rule = rules.get(name)
          const origins = rule.origins
            ? [...rule.origins].filter(origin => origin.startsWith('https:'))
            : [parsed.origin]
          if (origins.length === 0) {
            fail('secret_origin_denied', 'Secret placeholder is not approved for this destination')
          }
          const binding = {
            placeholder: placeholderForName(name),
            value: resolved.get(name),
            origins,
            pathPrefix: rule.pathPrefix,
          }
          if (rule.header) binding.header = rule.header
          if (rule.prefix) binding.prefix = rule.prefix
          return binding
        })
        const injector = createSecretInjector(bindings)
        const rewrittenHeaders = {}
        for (const [headerName, headerValue] of Object.entries(outHeaders)) {
          rewrittenHeaders[headerName] = rewriteToProxyPlaceholders(headerValue, names)
        }
        const target = pathname === parsed.pathname ? parsed.href : parsed.origin + pathAndSearch + parsed.hash
        const rewrittenUrl = rewriteToProxyPlaceholders(target, names)
        const injected = injector.inject({url: rewrittenUrl, headers: rewrittenHeaders})
        const injectedBody = mapStrings(body, text => rewritePlaceholders(text, resolved))
        return {
          url: injected.url,
          headers: injected.headers,
          body: injectedBody,
          injected: names,
        }
      }

      const injectedHeaders = {}
      for (const [headerName, headerValue] of Object.entries(outHeaders)) {
        injectedHeaders[headerName] = rewritePlaceholders(headerValue, resolved)
      }
      let encodedPath = pathAndSearch
      for (const [name, value] of resolved) {
        encodedPath = replaceAll(encodedPath, `{{SECRET:${name}}}`, encodeSafe(value))
      }
      const outUrl = `${parsed.origin}${encodedPath}${parsed.hash}`
      return {
        url: outUrl,
        headers: injectedHeaders,
        body: mapStrings(body, text => rewritePlaceholders(text, resolved)),
        injected: names,
      }
    } catch (err) {
      throw scrubError(err)
    }
  }

  function scrubBody(text, truncated) {
    text = scrubText(text)
    if (truncated) {
      // Check only after full matches, including values with repeated prefixes.
      let end = text.length
      for (const value of knownValues) {
        const start = Math.max(0, text.length - value.length + 1)
        for (let i = start; i < end; i++) {
          if (text[i] === value[0] && value.startsWith(text.slice(i))) {
            end = i
            break
          }
        }
      }
      if (end < text.length) text = text.slice(0, end) + REDACTED
    }
    return text
  }

  async function sendOutbound({
    url, method = 'GET', headers = {}, body = undefined, allowedSecrets = [],
    maxResponseBytes = 1048576, timeoutMs = 30000, signal,
  } = {}) {
    assertOpen()
    if (!Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 0 ||
        !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647) {
      fail('bad_args')
    }
    const timeout = new AbortController()
    const signals = [shutdown.signal, timeout.signal]
    if (signal) signals.push(signal)
    const active = AbortSignal.any(signals)
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    const abort = Promise.withResolvers()
    const onAbort = () => abort.reject(makeError('aborted'))
    active.addEventListener('abort', onAbort, {once: true})

    async function send() {
      active.throwIfAborted()
      const request = await prepareOutbound({url, headers, body, allowedSecrets}, true)
      active.throwIfAborted()
      if (!['https:', 'http:'].includes(new URL(request.url).protocol)) fail('secret_url_invalid')
      const json = isPlainObject(request.body) || Array.isArray(request.body)
      if (json) request.headers['content-type'] ??= 'application/json'
      const response = await resolvedFetch(request.url, {
        method, headers: request.headers, body: json ? JSON.stringify(request.body) : request.body,
        redirect: 'manual', signal: active,
      })
      active.throwIfAborted()
      const {text, truncated} = await readOutboundBody(response.body, maxResponseBytes, active)
      active.throwIfAborted()
      const safeHeaders = []
      for (const [name, value] of new Headers(response.headers)) {
        if (!PRIVATE_RESPONSE_HEADERS.has(name)) safeHeaders.push([scrubText(name), scrubText(value)])
      }
      // Omit the provider's statusText entirely. Only the numeric status crosses the bridge.
      return {
        status: response.status, ok: response.ok, headers: Object.fromEntries(safeHeaders),
        bodyText: scrubBody(text, truncated), truncated,
      }
    }

    try {
      return await Promise.race([send(), abort.promise])
    } catch (err) {
      if (closed) fail('bridges_closed')
      if (active.aborted) fail(timeout.signal.aborted ? 'outbound_timeout' : 'aborted')
      const safe = scrubError(err)
      if (!/^secret_[a-z_]+$/.test(safe.code) || scrubText(safe.code) !== safe.code) {
        safe.code = 'outbound_failed'
      }
      throw safe
    } finally {
      clearTimeout(timer)
      active.removeEventListener('abort', onAbort)
    }
  }

  function close() {
    shutdown.abort()
    if (session) {
      try { session.stop('closed') } catch {}
      session = null
    }
    knownValues.length = 0
    closed = true
    return {closed: true}
  }

  return {
    voiceStatus,
    voiceStart,
    voiceStop,
    prepareOutbound,
    sendOutbound,
    scrubText,
    close,
  }
}
