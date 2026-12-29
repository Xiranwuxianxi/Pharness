// Optional loopback HTTP bridge for the local AgentVoice (CangjieVoice) service.
// Zero external dependencies; never spawns processes or contacts non-loopback hosts.

export const DEFAULT_VOICE_BASE_URL = 'http://127.0.0.1:8765'
export const DEFAULT_VOICE_TIMEOUT_MS = 2000
export const VOICE_STATES = Object.freeze([
  'idle',
  'connecting',
  'listening',
  'speaking',
  'stopped',
  'error',
])

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]'])
const MAX_URL_LENGTH = 512
const MAX_BODY_BYTES = 64 * 1024
const MAX_TIMEOUT_MS = 60_000
const MAX_VERSION_CHARS = 64
const MAX_FEATURES = 32
const MAX_FEATURE_CHARS = 64
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const WHITESPACE_RE = /\s/
const UNHEALTHY_STATUSES = new Set(['error', 'unhealthy', 'unavailable', 'down'])

const ALLOWED_TRANSITIONS = Object.freeze({
  idle: new Set(['connecting', 'stopped', 'error']),
  connecting: new Set(['listening', 'speaking', 'stopped', 'error']),
  listening: new Set(['speaking', 'stopped', 'error']),
  speaking: new Set(['listening', 'stopped', 'error']),
  stopped: new Set(['connecting']),
  error: new Set(['connecting', 'stopped']),
})

function makeError(code, message = code) {
  const err = new Error(message)
  err.code = code
  return err
}

function fail(code, message) {
  throw makeError(code, message)
}

function normalizeTimeout(timeoutMs) {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return DEFAULT_VOICE_TIMEOUT_MS
  }
  return Math.max(1, Math.min(Math.floor(timeoutMs), MAX_TIMEOUT_MS))
}

function normalizeReason(value, fallback) {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return fallback
  return trimmed.slice(0, 64)
}

function probeFailure(reason, status = null, version = null, features = []) {
  return {available: false, status, version, features, reason}
}

function extractVersion(data) {
  if (typeof data.version !== 'string') return null
  const trimmed = data.version.trim()
  if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) return null
  return trimmed.slice(0, MAX_VERSION_CHARS)
}

function extractFeatures(data) {
  if (!Array.isArray(data.features)) return []
  const out = []
  for (const entry of data.features) {
    if (typeof entry !== 'string') continue
    const trimmed = entry.trim()
    if (!trimmed || CONTROL_CHAR_RE.test(trimmed)) continue
    out.push(trimmed.slice(0, MAX_FEATURE_CHARS))
    if (out.length >= MAX_FEATURES) break
  }
  return out
}

function cancelBodyQuietly(res) {
  try {
    const p = res?.body?.cancel?.()
    if (p && typeof p.catch === 'function') p.catch(() => {})
  } catch {}
}

function raceAbort(promise, signal) {
  if (!signal) return promise
  if (signal.aborted) {
    promise.catch(() => {})
    return Promise.reject(makeError('aborted', 'Operation aborted'))
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(makeError('aborted', 'Operation aborted'))
    signal.addEventListener('abort', onAbort, {once: true})
    promise.then(
      value => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      err => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      },
    )
  })
}

async function readTextBounded(res, maxBytes, signal) {
  if (signal?.aborted) throw makeError('aborted', 'Operation aborted')
  if (!res?.body || typeof res.body.getReader !== 'function') {
    if (typeof res?.text === 'function') {
      const text = await raceAbort(Promise.resolve().then(() => res.text()), signal)
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw makeError('body_too_large', 'Voice server response exceeded size limit')
      }
      return text
    }
    return ''
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  const onAbort = () => {
    try {
      const p = reader.cancel(signal.reason)
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {}
  }
  signal?.addEventListener('abort', onAbort, {once: true})
  try {
    for (;;) {
      if (signal?.aborted) throw makeError('aborted', 'Operation aborted')
      const {done, value} = await raceAbort(reader.read(), signal)
      if (done) break
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value)
      bytes += chunk.byteLength
      if (bytes > maxBytes) {
        throw makeError('body_too_large', 'Voice server response exceeded size limit')
      }
      text += decoder.decode(chunk, {stream: true})
    }
    if (signal?.aborted) throw makeError('aborted', 'Operation aborted')
    text += decoder.decode()
    return text
  } finally {
    signal?.removeEventListener('abort', onAbort)
    try {
      const p = reader.cancel()
      if (p && typeof p.catch === 'function') p.catch(() => {})
    } catch {}
    try { reader.releaseLock() } catch {}
  }
}

/**
 * Strictly validate an AgentVoice base URL.
 * Only http:// URLs targeting exact loopback hosts (127.0.0.1, localhost, [::1])
 * without credentials, query strings, or hash fragments are permitted.
 * Returns the normalized base URL without trailing slashes.
 */
export function validateVoiceBaseUrl(raw) {
  if (typeof raw !== 'string') fail('invalid_voice_url', 'Voice service URL must be a string')
  if (CONTROL_CHAR_RE.test(raw)) {
    fail('invalid_voice_url', 'Voice service URL contains invalid characters')
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > MAX_URL_LENGTH) {
    fail('invalid_voice_url', 'Voice service URL is missing or too long')
  }
  if (WHITESPACE_RE.test(trimmed) || trimmed.includes('\\')) {
    fail('invalid_voice_url', 'Voice service URL contains invalid characters')
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    fail('voice_url_query_or_hash', 'Voice service URL must not contain a query string or hash fragment')
  }

  let url
  try {
    url = new URL(trimmed)
  } catch {
    fail('invalid_voice_url', 'Voice service URL is not valid')
  }

  if (url.protocol !== 'http:') {
    fail('voice_url_protocol', 'Voice service URL must use http://')
  }
  if (url.username || url.password) {
    fail('voice_url_credentials', 'Voice service URL must not contain credentials')
  }
  if (url.search || url.hash) {
    fail('voice_url_query_or_hash', 'Voice service URL must not contain a query string or hash fragment')
  }

  const authorityMatch = trimmed.match(/^http:\/\/([^/]*)/i)
  if (!authorityMatch || !authorityMatch[1]) {
    fail('invalid_voice_url', 'Voice service URL authority is missing')
  }
  const authority = authorityMatch[1]
  if (authority.includes('@')) {
    fail('voice_url_credentials', 'Voice service URL must not contain credentials')
  }

  let rawHost = authority
  if (rawHost.startsWith('[')) {
    const closeIdx = rawHost.indexOf(']')
    if (closeIdx === -1) fail('invalid_voice_url', 'Voice service URL IPv6 host is invalid')
    rawHost = rawHost.slice(0, closeIdx + 1)
  } else {
    const colonIdx = rawHost.indexOf(':')
    if (colonIdx !== -1) rawHost = rawHost.slice(0, colonIdx)
  }

  if (!LOOPBACK_HOSTS.has(rawHost.toLowerCase()) || !LOOPBACK_HOSTS.has(url.hostname)) {
    fail('voice_url_host', 'Voice service URL must target a loopback host (127.0.0.1, localhost, or [::1])')
  }
  if (url.port === '0') {
    fail('invalid_voice_url', 'Voice service URL port must be between 1 and 65535')
  }

  return url.href.replace(/\/+$/, '')
}

/**
 * Probe <baseUrl>/health with manual redirect handling and a timeout that
 * remains active until the response body finishes reading. Never throws.
 */
export async function probeVoiceServer({
  baseUrl = DEFAULT_VOICE_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_VOICE_TIMEOUT_MS,
  signal,
} = {}) {
  let normalized
  try {
    normalized = validateVoiceBaseUrl(baseUrl)
  } catch (err) {
    return probeFailure(err?.code || 'invalid_voice_url')
  }

  if (signal?.aborted) return probeFailure('aborted')
  if (typeof fetchImpl !== 'function') return probeFailure('fetch_unavailable')

  const effectiveTimeout = normalizeTimeout(timeoutMs)
  const controller = new AbortController()
  let timedOut = false
  let resStatus = null
  let res = null

  const timer = setTimeout(() => {
    timedOut = true
    controller.abort(makeError('timeout', 'Voice health probe timed out'))
  }, effectiveTimeout)
  timer.unref?.()

  const onCallerAbort = () => {
    controller.abort(makeError('aborted', 'Voice health probe aborted'))
  }
  signal?.addEventListener('abort', onCallerAbort, {once: true})

  try {
    const healthUrl = `${normalized}/health`
    const fetchPromise = Promise.resolve().then(() => fetchImpl(healthUrl, {
      method: 'GET',
      headers: {Accept: 'application/json'},
      redirect: 'manual',
      signal: controller.signal,
    }))
    res = await raceAbort(fetchPromise, controller.signal)

    if (!res || typeof res !== 'object') {
      return probeFailure('invalid_response')
    }

    resStatus = typeof res.status === 'number' ? res.status : null

    if (res.type === 'opaqueredirect' || (resStatus !== null && resStatus >= 300 && resStatus < 400)) {
      cancelBodyQuietly(res)
      return probeFailure('redirect_refused', resStatus)
    }

    if (res.ok === false || resStatus === null || resStatus < 200 || resStatus >= 300) {
      cancelBodyQuietly(res)
      return probeFailure(resStatus === 404 ? 'not_found' : 'http_error', resStatus)
    }

    const bodyText = await readTextBounded(res, MAX_BODY_BYTES, controller.signal)
    if (!bodyText.trim()) {
      return probeFailure('invalid_json', resStatus)
    }

    let data
    try {
      data = JSON.parse(bodyText)
    } catch {
      return probeFailure('invalid_json', resStatus)
    }

    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return probeFailure('invalid_json', resStatus)
    }

    const version = extractVersion(data)
    const features = extractFeatures(data)
    const statusText = typeof data.status === 'string' ? data.status.trim().toLowerCase() : ''
    if (data.ok === false || data.healthy === false || UNHEALTHY_STATUSES.has(statusText)) {
      return probeFailure('unhealthy', resStatus, version, features)
    }
    if (data.ready === false) {
      return probeFailure('not_ready', resStatus, version, features)
    }

    return {available: true, status: resStatus, version, features, reason: 'ok'}
  } catch (err) {
    if (res) cancelBodyQuietly(res)
    if (signal?.aborted) return probeFailure('aborted')
    if (timedOut) return probeFailure('timeout')
    if (err?.code === 'body_too_large') return probeFailure('body_too_large', resStatus)
    if (err?.code === 'aborted') return probeFailure('aborted')
    return probeFailure('unreachable')
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onCallerAbort)
  }
}

/**
 * Create a lightweight voice session state machine for the local AgentVoice service.
 * States: idle, connecting, listening, speaking, stopped, error.
 */
export function createVoiceSession({
  baseUrl = DEFAULT_VOICE_BASE_URL,
  fetchImpl = fetch,
  timeoutMs = DEFAULT_VOICE_TIMEOUT_MS,
  probeImpl = probeVoiceServer,
} = {}) {
  const normalizedBaseUrl = validateVoiceBaseUrl(baseUrl)
  const effectiveTimeout = normalizeTimeout(timeoutMs)

  let state = 'idle'
  let sessionId = null
  let available = false
  let version = null
  let features = []
  let reason = null
  let error = null
  let startedAt = null
  let endedAt = null
  let updatedAt = Date.now()

  let runSeq = 0
  let inFlightPromise = null
  let activeController = null
  let detachCallerAbort = null

  function snapshot() {
    return {
      state,
      baseUrl: normalizedBaseUrl,
      sessionId,
      available,
      version,
      features: features.slice(),
      reason,
      error,
      startedAt,
      endedAt,
      updatedAt,
    }
  }

  function clearActiveRun() {
    if (detachCallerAbort) {
      try { detachCallerAbort() } catch {}
      detachCallerAbort = null
    }
    activeController = null
    inFlightPromise = null
  }

  function applyState(nextState, patch = {}) {
    if (!VOICE_STATES.includes(nextState)) {
      fail('invalid_voice_transition', `Unknown voice session state: ${String(nextState)}`)
    }
    if (nextState !== state && !ALLOWED_TRANSITIONS[state].has(nextState)) {
      fail('invalid_voice_transition', `Invalid voice session transition: ${state} -> ${nextState}`)
    }
    state = nextState
    if ('sessionId' in patch) sessionId = patch.sessionId
    if ('available' in patch) available = Boolean(patch.available)
    if ('version' in patch) version = patch.version ?? null
    if ('features' in patch) features = Array.isArray(patch.features) ? patch.features.slice() : []
    if ('reason' in patch) reason = patch.reason ?? null
    if ('error' in patch) error = patch.error ?? null
    if ('startedAt' in patch) startedAt = patch.startedAt ?? null
    if ('endedAt' in patch) endedAt = patch.endedAt ?? null
    updatedAt = Date.now()
  }

  function finishWithStop(nextReason, fallbackReason) {
    runSeq += 1
    const controller = activeController
    clearActiveRun()
    if (controller && !controller.signal.aborted) {
      controller.abort(makeError('aborted', nextReason))
    }
    const normalized = normalizeReason(nextReason, fallbackReason)
    if (state !== 'stopped') {
      applyState('stopped', {
        available: false,
        reason: normalized,
        error: null,
        endedAt: Date.now(),
      })
    }
    return snapshot()
  }

  function start({signal} = {}) {
    if (state === 'connecting' && inFlightPromise) return inFlightPromise
    if (state === 'listening' || state === 'speaking') return Promise.resolve(snapshot())

    if (signal?.aborted) {
      return Promise.resolve(finishWithStop('aborted', 'aborted'))
    }

    const token = ++runSeq
    const controller = new AbortController()
    activeController = controller

    const onCallerAbort = () => {
      if (token !== runSeq) return
      finishWithStop('aborted', 'aborted')
    }
    if (signal) {
      signal.addEventListener('abort', onCallerAbort, {once: true})
      detachCallerAbort = () => signal.removeEventListener('abort', onCallerAbort)
    }

    applyState('connecting', {
      sessionId: `vs-${token}`,
      available: false,
      version: null,
      features: [],
      reason: null,
      error: null,
      startedAt: Date.now(),
      endedAt: null,
    })

    const attempt = (async () => {
      let result
      try {
        result = await probeImpl({
          baseUrl: normalizedBaseUrl,
          fetchImpl,
          timeoutMs: effectiveTimeout,
          signal: controller.signal,
        })
      } catch (err) {
        result = probeFailure(err?.code || 'unreachable')
      }

      if (token !== runSeq) return snapshot()
      clearActiveRun()

      if (result && result.available === true) {
        applyState('listening', {
          available: true,
          version: result.version ?? null,
          features: Array.isArray(result.features) ? result.features : [],
          reason: 'connected',
          error: null,
          endedAt: null,
        })
      } else if (signal?.aborted || result?.reason === 'aborted') {
        applyState('stopped', {
          available: false,
          version: null,
          features: [],
          reason: 'aborted',
          error: null,
          endedAt: Date.now(),
        })
      } else {
        const failureReason = normalizeReason(result?.reason, 'unavailable')
        applyState('error', {
          available: false,
          version: result?.version ?? null,
          features: Array.isArray(result?.features) ? result.features : [],
          reason: failureReason,
          error: failureReason,
          endedAt: Date.now(),
        })
      }
      return snapshot()
    })()

    inFlightPromise = attempt
    return attempt
  }

  function stop(stopReason = 'stopped') {
    return finishWithStop(stopReason, 'stopped')
  }

  function cancel(cancelReason = 'cancelled') {
    return finishWithStop(cancelReason, 'cancelled')
  }

  function transition(nextState, {reason: nextReason = null, error: nextError = null} = {}) {
    if (nextState === 'stopped') {
      return finishWithStop(nextReason || 'stopped', 'stopped')
    }
    if (nextState === 'error') {
      runSeq += 1
      const controller = activeController
      clearActiveRun()
      if (controller && !controller.signal.aborted) {
        controller.abort(makeError('aborted', 'error'))
      }
      const normalizedErr = normalizeReason(nextError || nextReason, 'error')
      applyState('error', {
        available: false,
        reason: normalizeReason(nextReason, normalizedErr),
        error: normalizedErr,
        endedAt: Date.now(),
      })
      return snapshot()
    }
    applyState(nextState, {
      reason: nextReason === null ? null : normalizeReason(nextReason, null),
      error: nextError === null ? null : normalizeReason(nextError, null),
    })
    return snapshot()
  }

  return {
    start,
    stop,
    cancel,
    transition,
    status: snapshot,
  }
}
