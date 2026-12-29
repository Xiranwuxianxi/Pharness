// Inbound IM webhook receiver. Pure Node.js, zero external dependencies.
// Verifies signatures, drops replayed deliveries, rate-limits, then emits a
// normalized task event. Never runs shell commands and never echoes secrets,
// raw signatures, or stack traces in HTTP responses.
import {createHmac, createHash, timingSafeEqual} from 'node:crypto'
import {createServer} from 'node:http'

export const DEFAULT_MAX_BODY_BYTES = 262144
export const DEFAULT_MAX_EVENTS = 1000
export const DEFAULT_TTL_MS = 300000
export const DEFAULT_RATE_LIMIT_PER_MIN = 60
export const DEFAULT_MAX_SKEW_SEC = 300
export const DEFAULT_HOST = '127.0.0.1'

const MAX_TEXT = 4000
const MAX_ID = 200
const MAX_FIELD = 200
const MAX_SIG = 256
const MAX_ERROR_JSON = 256
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1'])
const PROVIDER_PATHS = new Set(['generic', 'slack', 'github', 'feishu', 'dingtalk', 'wecom', 'discord'])

const fail = (code, extra) => {
  throw Object.assign(Error(code), {code, ...extra})
}

function clip(value, max) {
  const s = String(value ?? '')
  return s.length <= max ? s : s.slice(0, max)
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a ?? ''), 'utf8')
  const right = Buffer.from(String(b ?? ''), 'utf8')
  if (left.length === 0 || right.length === 0) return false
  if (left.length !== right.length) {
    timingSafeEqual(left, left)
    return false
  }
  return timingSafeEqual(left, right)
}

function asBodyBuffer(rawBody) {
  if (Buffer.isBuffer(rawBody)) return rawBody
  if (rawBody instanceof Uint8Array) return Buffer.from(rawBody)
  if (typeof rawBody === 'string') return Buffer.from(rawBody, 'utf8')
  if (rawBody == null) return Buffer.alloc(0)
  return Buffer.from(String(rawBody), 'utf8')
}

function parseUnixSec(timestamp) {
  if (timestamp == null || timestamp === '') return null
  const n = typeof timestamp === 'number' ? timestamp : Number(String(timestamp).trim())
  if (!Number.isFinite(n) || n <= 0) return NaN
  return Math.floor(n)
}

function stripPrefix(signature, prefix) {
  const sig = String(signature ?? '')
  const pre = prefix == null ? '' : String(prefix)
  if (!pre) return sig
  if (sig.startsWith(pre)) return sig.slice(pre.length)
  return null
}

function hmacDigest(secret, message) {
  return createHmac('sha256', secret).update(message).digest()
}

function digestMatches(actualBuf, provided) {
  const hex = actualBuf.toString('hex')
  const b64 = actualBuf.toString('base64')
  const given = String(provided ?? '').trim()
  if (!given || given.length > MAX_SIG) return false
  if (/^[0-9a-fA-F]+$/.test(given) && given.length === hex.length) {
    return safeEqual(given.toLowerCase(), hex)
  }
  return safeEqual(given, b64) || safeEqual(given, hex)
}

function signedMessage({rawBody, prefix, timestamp}) {
  const body = asBodyBuffer(rawBody)
  const pre = prefix == null ? '' : String(prefix)
  const slack = pre === 'v0=' || pre === 'v0'
  if (slack) {
    const ts = String(timestamp ?? '')
    return Buffer.concat([Buffer.from('v0:' + ts + ':', 'utf8'), body])
  }
  if (timestamp != null && timestamp !== '') {
    return Buffer.concat([Buffer.from(String(timestamp) + ':', 'utf8'), body])
  }
  return body
}

/**
 * Verify an HMAC-SHA256 webhook signature.
 * Supports GitHub/generic body HMAC, Slack v0 (prefix v0=), and timestamp+body.
 * Returns true only when the signature matches and any timestamp is inside the skew window.
 */
export function verifyHmacSha256({
  secret,
  rawBody,
  signature,
  prefix,
  timestamp,
  maxSkewSec = DEFAULT_MAX_SKEW_SEC,
  nowSec,
} = {}) {
  return inspectHmacSha256({secret, rawBody, signature, prefix, timestamp, maxSkewSec, nowSec}).ok
}

function inspectHmacSha256({
  secret,
  rawBody,
  signature,
  prefix,
  timestamp,
  maxSkewSec = DEFAULT_MAX_SKEW_SEC,
  nowSec,
} = {}) {
  if (typeof secret !== 'string' || secret.length === 0) return {ok: false, reason: 'missing_secret'}
  if (signature == null || signature === '') return {ok: false, reason: 'missing_signature'}
  if (typeof signature !== 'string' && typeof signature !== 'number') return {ok: false, reason: 'bad_signature'}
  const sig = String(signature)
  if (sig.length > MAX_SIG + 16) return {ok: false, reason: 'bad_signature'}

  const pre = prefix == null ? '' : String(prefix)
  const slack = pre === 'v0=' || pre === 'v0'
  const tsPresent = timestamp != null && timestamp !== ''
  if (slack && !tsPresent) return {ok: false, reason: 'missing_timestamp'}

  if (tsPresent || slack) {
    const ts = parseUnixSec(timestamp)
    if (!Number.isFinite(ts)) return {ok: false, reason: 'bad_timestamp'}
    const now = nowSec == null ? Math.floor(Date.now() / 1000) : Number(nowSec)
    if (!Number.isFinite(now)) return {ok: false, reason: 'bad_timestamp'}
    const skew = Number(maxSkewSec)
    const windowSec = Number.isFinite(skew) && skew >= 0 ? skew : DEFAULT_MAX_SKEW_SEC
    if (Math.abs(now - ts) > windowSec) return {ok: false, reason: 'stale_timestamp'}
  }

  const stripped = stripPrefix(sig, pre)
  if (stripped == null || stripped === '') return {ok: false, reason: 'bad_signature'}
  const digest = hmacDigest(secret, signedMessage({rawBody, prefix: pre, timestamp}))
  if (!digestMatches(digest, stripped)) return {ok: false, reason: 'bad_signature'}
  return {ok: true, reason: 'ok'}
}

/**
 * Handle a Feishu url_verification challenge.
 * Rejects missing or mismatched tokens. Never accepts an unverified challenge.
 */
export function verifyFeishuChallenge(payload, expectedToken) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) {
    return {ok: false, reason: 'bad_payload'}
  }
  if (payload.type !== 'url_verification') return {ok: false, reason: 'not_challenge'}
  if (typeof expectedToken !== 'string' || expectedToken.length === 0) {
    return {ok: false, reason: 'missing_token'}
  }
  if (typeof payload.token !== 'string' || payload.token.length === 0) {
    return {ok: false, reason: 'missing_token'}
  }
  if (!safeEqual(payload.token, expectedToken)) return {ok: false, reason: 'bad_token'}
  if (typeof payload.challenge !== 'string' || payload.challenge.length === 0 || payload.challenge.length > 512) {
    return {ok: false, reason: 'bad_challenge'}
  }
  return {ok: true, challenge: payload.challenge}
}

/**
 * Read a request body with a hard byte cap. Rejects with code payload_too_large.
 */
export function readBoundedBody(req, maxBodyBytes = DEFAULT_MAX_BODY_BYTES) {
  const limit = Number(maxBodyBytes)
  const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : DEFAULT_MAX_BODY_BYTES
  const declared = Number(req?.headers?.['content-length'])
  if (Number.isFinite(declared) && declared > cap) {
    req.resume?.()
    return Promise.reject(Object.assign(Error('payload_too_large'), {code: 'payload_too_large'}))
  }
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    let settled = false
    const done = (err, buf) => {
      if (settled) return
      settled = true
      if (err) reject(err)
      else resolve(buf)
    }
    req.on('data', chunk => {
      if (settled) return
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += buf.length
      if (size > cap) {
        req.resume?.()
        done(Object.assign(Error('payload_too_large'), {code: 'payload_too_large'}))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => done(null, Buffer.concat(chunks, size)))
    req.on('error', err => done(Object.assign(Error('bad_body'), {code: 'bad_body', cause: err})))
    req.on('aborted', () => done(Object.assign(Error('bad_body'), {code: 'bad_body'})))
  })
}

/**
 * Bounded replay cache. Event ids expire after ttlMs and the map never exceeds maxEvents.
 */
export function createReplayCache({maxEvents = DEFAULT_MAX_EVENTS, ttlMs = DEFAULT_TTL_MS, now = Date.now} = {}) {
  const cap = Number.isFinite(Number(maxEvents)) && Number(maxEvents) > 0 ? Math.floor(Number(maxEvents)) : DEFAULT_MAX_EVENTS
  const ttl = Number.isFinite(Number(ttlMs)) && Number(ttlMs) > 0 ? Math.floor(Number(ttlMs)) : DEFAULT_TTL_MS
  const seen = new Map()

  function prune(at) {
    for (const [id, exp] of seen) {
      if (exp <= at) seen.delete(id)
      else break
    }
    while (seen.size > cap) {
      const first = seen.keys().next().value
      seen.delete(first)
    }
  }

  function has(id) {
    const at = now()
    prune(at)
    const exp = seen.get(id)
    if (exp == null) return false
    if (exp <= at) {
      seen.delete(id)
      return false
    }
    return true
  }

  function add(id) {
    const at = now()
    prune(at)
    if (seen.has(id)) seen.delete(id)
    seen.set(id, at + ttl)
    prune(at)
  }

  function checkAndAdd(id) {
    if (typeof id !== 'string' || id.length === 0) return 'bad_id'
    if (has(id)) return 'duplicate'
    add(id)
    return 'ok'
  }

  return {
    has,
    add,
    checkAndAdd,
    size: () => seen.size,
    clear: () => seen.clear(),
  }
}

function createRateLimiter({rateLimitPerMin, now}) {
  const limit = Number.isFinite(Number(rateLimitPerMin)) && Number(rateLimitPerMin) > 0
    ? Math.floor(Number(rateLimitPerMin))
    : DEFAULT_RATE_LIMIT_PER_MIN
  const hits = []
  return {
    allow() {
      const at = now()
      const windowStart = at - 60000
      while (hits.length && hits[0] <= windowStart) hits.shift()
      if (hits.length >= limit) return false
      hits.push(at)
      return true
    },
  }
}

function header(req, name) {
  const raw = req.headers?.[name]
  if (Array.isArray(raw)) return raw[0] == null ? '' : String(raw[0])
  return raw == null ? '' : String(raw)
}

function parseJson(buf) {
  if (!buf || buf.length === 0) return {ok: true, value: {}}
  try {
    return {ok: true, value: JSON.parse(buf.toString('utf8'))}
  } catch {
    return {ok: false, value: null}
  }
}

function detectProvider(req, payload, handlers) {
  const url = String(req.url || '/')
  const path = url.split('?')[0]
  const parts = path.split('/').filter(Boolean)
  const last = parts[parts.length - 1]
  if (last && PROVIDER_PATHS.has(last) && handlers[last]) return last
  const hinted = header(req, 'x-provider').toLowerCase()
  if (hinted && handlers[hinted]) return hinted
  if (header(req, 'x-slack-signature') && handlers.slack) return 'slack'
  if (header(req, 'x-hub-signature-256') && handlers.github) return 'github'
  if (payload && typeof payload === 'object') {
    if ((payload.type === 'url_verification' || payload.schema === '2.0' || payload.header) && handlers.feishu) {
      return 'feishu'
    }
  }
  if (handlers.generic) return 'generic'
  const keys = Object.keys(handlers)
  return keys.length === 1 ? keys[0] : 'generic'
}

function handlerConfig(handlers, provider) {
  const cfg = handlers?.[provider]
  if (cfg && typeof cfg === 'object') return cfg
  return {}
}

function pickSignature(req, cfg) {
  const names = []
  if (cfg.signatureHeader) names.push(String(cfg.signatureHeader).toLowerCase())
  names.push('x-signature', 'x-hub-signature-256', 'x-slack-signature', 'x-lark-signature')
  for (const name of names) {
    const value = header(req, name)
    if (value) return value
  }
  return ''
}

function pickTimestamp(req, cfg, payload) {
  const names = []
  if (cfg.timestampHeader) names.push(String(cfg.timestampHeader).toLowerCase())
  names.push('x-request-timestamp', 'x-slack-request-timestamp', 'x-lark-request-timestamp')
  for (const name of names) {
    const value = header(req, name)
    if (value) return value
  }
  if (payload && typeof payload === 'object' && payload.timestamp != null) return payload.timestamp
  return ''
}

function pickPrefix(cfg, signature) {
  if (cfg.prefix != null) return String(cfg.prefix)
  const sig = String(signature || '')
  if (sig.startsWith('v0=')) return 'v0='
  if (sig.startsWith('sha256=')) return 'sha256='
  return ''
}

function eventIdOf(req, payload, rawBody) {
  const fromHeader = header(req, 'x-event-id') || header(req, 'x-github-delivery') || header(req, 'x-request-id')
  if (fromHeader) return clip(fromHeader, MAX_ID)
  if (payload && typeof payload === 'object') {
    const candidates = [
      payload.event_id,
      payload.id,
      payload.uuid,
      payload.header?.event_id,
      payload.event?.event_id,
    ]
    for (const c of candidates) {
      if (typeof c === 'string' && c) return clip(c, MAX_ID)
      if (typeof c === 'number' && Number.isFinite(c)) return clip(String(c), MAX_ID)
    }
  }
  return createHash('sha256').update(rawBody).digest('hex')
}

function extractText(payload) {
  if (payload == null) return ''
  if (typeof payload === 'string') return clip(payload, MAX_TEXT)
  if (typeof payload !== 'object') return ''
  const direct = payload.text ?? payload.message ?? payload.content
  if (typeof direct === 'string') return clip(direct, MAX_TEXT)
  const slackText = payload.event?.text
  if (typeof slackText === 'string') return clip(slackText, MAX_TEXT)
  const feishuContent = payload.event?.message?.content
  if (typeof feishuContent === 'string') {
    try {
      const parsed = JSON.parse(feishuContent)
      if (parsed && typeof parsed.text === 'string') return clip(parsed.text, MAX_TEXT)
    } catch {
      return clip(feishuContent, MAX_TEXT)
    }
    return clip(feishuContent, MAX_TEXT)
  }
  return ''
}

function extractSender(payload) {
  if (!payload || typeof payload !== 'object') return 'unknown'
  const candidates = [
    payload.sender,
    payload.user,
    payload.event?.user,
    payload.event?.sender?.sender_id?.open_id,
    payload.event?.sender?.sender_id?.user_id,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c) return clip(c, MAX_FIELD)
    if (c && typeof c === 'object') {
      const nested = c.id ?? c.name ?? c.open_id
      if (typeof nested === 'string' && nested) return clip(nested, MAX_FIELD)
    }
  }
  return 'unknown'
}

function extractChannel(payload) {
  if (!payload || typeof payload !== 'object') return ''
  const candidates = [
    payload.channel,
    payload.event?.channel,
    payload.event?.message?.chat_id,
    payload.chat_id,
  ]
  for (const c of candidates) {
    if (typeof c === 'string' && c) return clip(c, MAX_FIELD)
  }
  return ''
}

function normalizeTask({id, provider, payload, receivedAt}) {
  return {
    id: clip(id, MAX_ID),
    provider: clip(provider || 'generic', MAX_FIELD),
    sender: extractSender(payload),
    channel: extractChannel(payload),
    text: extractText(payload),
    receivedAt,
  }
}

function writeJson(res, status, body) {
  let payload
  try {
    payload = JSON.stringify(body)
  } catch {
    payload = '{"error":"internal_error"}'
    status = 500
  }
  if (payload.length > MAX_ERROR_JSON && status !== 200) {
    payload = '{"error":"request_rejected"}'
  }
  const buf = Buffer.from(payload, 'utf8')
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(buf.length),
    'cache-control': 'no-store',
  })
  res.end(buf)
}

function isLoopbackHost(host) {
  const h = String(host ?? '').trim().toLowerCase()
  return LOOPBACK_HOSTS.has(h)
}

/**
 * Create an inbound webhook receiver.
 * Pipeline: bounded body -> signature/challenge -> replay dedup -> rate limit -> normalize -> onTask.
 */
export function createWebhookReceiver({
  handlers = {},
  onTask,
  maxBodyBytes = DEFAULT_MAX_BODY_BYTES,
  maxEvents = DEFAULT_MAX_EVENTS,
  ttlMs = DEFAULT_TTL_MS,
  rateLimitPerMin = DEFAULT_RATE_LIMIT_PER_MIN,
  maxSkewSec = DEFAULT_MAX_SKEW_SEC,
  now = Date.now,
} = {}) {
  if (typeof onTask !== 'function') fail('bad_args')
  const handlerMap = handlers && typeof handlers === 'object' ? handlers : {}
  const bodyCap = Number.isFinite(Number(maxBodyBytes)) && Number(maxBodyBytes) > 0
    ? Math.floor(Number(maxBodyBytes))
    : DEFAULT_MAX_BODY_BYTES
  const clock = typeof now === 'function' ? now : Date.now
  const replay = createReplayCache({maxEvents, ttlMs, now: clock})
  const limiter = createRateLimiter({rateLimitPerMin, now: clock})
  const counters = {
    received: 0,
    accepted: 0,
    rejected: 0,
    duplicates: 0,
    rateLimited: 0,
    oversized: 0,
    challenges: 0,
  }

  let server = null
  let bound = null

  function reject(res, status, code) {
    counters.rejected += 1
    writeJson(res, status, {error: code})
  }

  async function handler(req, res) {
    counters.received += 1
    try {
      if (req.method !== 'POST') {
        reject(res, 405, 'method_not_allowed')
        return
      }

      let rawBody
      try {
        rawBody = await readBoundedBody(req, bodyCap)
      } catch (err) {
        if (err && err.code === 'payload_too_large') {
          counters.oversized += 1
          reject(res, 413, 'payload_too_large')
          return
        }
        reject(res, 400, 'bad_body')
        return
      }

      const parsed = parseJson(rawBody)
      const payload = parsed.ok ? parsed.value : null
      const provider = detectProvider(req, payload, handlerMap)
      const cfg = handlerConfig(handlerMap, provider)

      if (payload && payload.type === 'url_verification') {
        const expected = typeof cfg.token === 'string' ? cfg.token : (typeof handlerMap.feishu?.token === 'string' ? handlerMap.feishu.token : '')
        const checked = verifyFeishuChallenge(payload, expected)
        if (!checked.ok) {
          reject(res, 401, checked.reason === 'bad_token' || checked.reason === 'missing_token' ? checked.reason : 'bad_challenge')
          return
        }
        counters.challenges += 1
        counters.accepted += 1
        writeJson(res, 200, {challenge: checked.challenge})
        return
      }

      if (!parsed.ok) {
        reject(res, 400, 'bad_json')
        return
      }

      if (typeof cfg.verify === 'function') {
        let customOk = false
        try {
          customOk = !!(await cfg.verify({req, rawBody, payload, provider}))
        } catch {
          customOk = false
        }
        if (!customOk) {
          reject(res, 401, 'bad_signature')
          return
        }
      } else {
        const secret = typeof cfg.secret === 'string' ? cfg.secret : ''
        const signature = pickSignature(req, cfg)
        const timestamp = pickTimestamp(req, cfg, payload)
        const prefix = pickPrefix(cfg, signature)
        const inspected = inspectHmacSha256({
          secret,
          rawBody,
          signature,
          prefix,
          timestamp: timestamp === '' ? undefined : timestamp,
          maxSkewSec: cfg.maxSkewSec ?? maxSkewSec,
          nowSec: Math.floor(clock() / 1000),
        })
        if (!inspected.ok) {
          const code = inspected.reason === 'stale_timestamp'
            ? 'stale_timestamp'
            : (inspected.reason === 'missing_signature' ? 'missing_signature' : 'bad_signature')
          reject(res, 401, code)
          return
        }
        if (typeof cfg.token === 'string' && cfg.token && payload && typeof payload.token === 'string') {
          if (!safeEqual(payload.token, cfg.token)) {
            reject(res, 401, 'bad_token')
            return
          }
        }
        if (typeof cfg.token === 'string' && cfg.token && payload?.header?.token) {
          if (!safeEqual(String(payload.header.token), cfg.token)) {
            reject(res, 401, 'bad_token')
            return
          }
        }
      }

      const id = eventIdOf(req, payload, rawBody)
      const dup = replay.checkAndAdd(id)
      if (dup === 'duplicate') {
        counters.duplicates += 1
        writeJson(res, 200, {ok: true, duplicate: true})
        return
      }

      if (!limiter.allow()) {
        counters.rateLimited += 1
        reject(res, 429, 'rate_limited')
        return
      }

      const task = normalizeTask({
        id,
        provider,
        payload,
        receivedAt: clock(),
      })

      try {
        await onTask(task)
      } catch {
        reject(res, 500, 'handler_failed')
        return
      }

      counters.accepted += 1
      writeJson(res, 200, {ok: true, id: task.id})
    } catch {
      if (!res.headersSent) reject(res, 500, 'internal_error')
    }
  }

  async function start({host = DEFAULT_HOST, port = 0, allowNonLoopback = false} = {}) {
    const bindHost = host == null || host === '' ? DEFAULT_HOST : String(host)
    if (!allowNonLoopback && !isLoopbackHost(bindHost)) fail('non_loopback')
    if (server) return bound
    server = createServer((req, res) => {
      handler(req, res)
    })
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(Number(port) || 0, bindHost, () => {
        server.off('error', reject)
        resolve()
      })
    })
    const addr = server.address()
    bound = {
      host: addr.address,
      port: addr.port,
      url: 'http://' + (addr.family === 'IPv6' ? '[' + addr.address + ']' : addr.address) + ':' + addr.port,
    }
    return bound
  }

  async function close() {
    if (!server) return
    const current = server
    server = null
    bound = null
    current.closeAllConnections?.()
    await new Promise(resolve => current.close(() => resolve()))
  }

  function stats() {
    return {
      ...counters,
      replaySize: replay.size(),
      listening: !!server,
      host: bound?.host ?? null,
      port: bound?.port ?? null,
    }
  }

  return {handler, start, close, stats}
}
