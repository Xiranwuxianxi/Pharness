// Bounded failover-event log and secret-free hub status aggregator.
// Stores only a strict whitelist of switch metadata. Never keeps raw errors,
// stacks, secrets, tokens, keys, URLs, or filesystem paths.

const DEFAULT_MAX_ENTRIES = 20
const MIN_MAX_ENTRIES = 1
const MAX_MAX_ENTRIES = 100
const DEFAULT_LIST_LIMIT = 20
const HUB_FAILOVER_LIMIT = 10
const MAX_REASON = 200
const REDACTED = '[redacted]'

const SAFE_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/
const KIND_RE = /^[a-z][a-z0-9_]{0,31}$/
const ERROR_CODE_RE = /^[a-z][a-z0-9_]{0,63}$/
const CHANNEL_PATH_RE = /^\/[A-Za-z0-9._~/-]{0,200}$/
const SECRET_KEY_RE = /^(?:token|tokens|access[_-]?token|refresh[_-]?token|id[_-]?token|tokenHint|tokenEnv|secret|secrets|password|passwd|authorization|auth[_-]?header|bearer|api[_-]?key|apikey|headers?|env|cookie|credential|credentials|private[_-]?key|stack|cause|errorStack)$/i
const SECRETISH_RE = /(?:sk[-_]|bearer\s|api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|authorization)/i
const URL_OR_PATH_RE = /(?:https?:\/\/|file:\/\/|\\\\|[A-Za-z]:[\\/]|\/(?:Users|home|tmp|var|etc|opt|root)\/)/i
const STACK_RE = /(?:\n\s*at\s|\bstack\b|Error:)/i
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype'])

const CHANNEL_KEYS = Object.freeze([
  'id', 'platform', 'status', 'host', 'port', 'path',
  'receivedCount', 'droppedCount', 'lastEventAt', 'error',
])
const SUMMARY_KEYS = Object.freeze([
  'remoteTotal', 'remoteVerified', 'localTotal', 'localAvailable', 'configuredCount',
])

function clampInt(value, fallback, min, max) {
  if (!Number.isInteger(value)) return fallback
  if (value < min) return min
  if (value > max) return max
  return value
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function looksUnsafeText(value) {
  return CONTROL_CHAR_RE.test(value) ||
    SECRETISH_RE.test(value) ||
    URL_OR_PATH_RE.test(value) ||
    STACK_RE.test(value)
}

function safeId(value) {
  if (value == null) return null
  if (typeof value !== 'string') return REDACTED
  if (!SAFE_ID_RE.test(value) || RESERVED_IDS.has(value) || /^sk[-_]/i.test(value)) return REDACTED
  return value
}

function safeKind(value) {
  if (typeof value !== 'string') return 'unknown'
  const kind = value.trim()
  if (!KIND_RE.test(kind) || looksUnsafeText(kind)) return 'unknown'
  return kind
}

function safeReason(value) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || text.length > MAX_REASON || looksUnsafeText(text)) return ''
  return text
}

function safeAt(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value
  return Date.now()
}

function sanitizeFailoverEvent(event) {
  const src = isPlainObject(event) ? event : {}
  const from = safeId(src.from)
  return Object.freeze({
    from: from == null ? REDACTED : from,
    to: src.to == null ? null : safeId(src.to),
    kind: safeKind(src.kind),
    reason: safeReason(src.reason),
    exhausted: src.exhausted === true,
    at: safeAt(src.at),
  })
}

function safeRead(obj, key) {
  if (obj == null) return undefined
  try {
    return obj[key]
  } catch {
    return undefined
  }
}

function safeCall(fn, fallback) {
  if (typeof fn !== 'function') return fallback
  try {
    return fn()
  } catch {
    return fallback
  }
}

function safeCount(value) {
  return Number.isInteger(value) && value >= 0 ? value : 0
}

function safeChannelText(value, max = 64) {
  if (typeof value !== 'string') return ''
  const text = value.trim()
  if (!text || text.length > max || looksUnsafeText(text)) return ''
  return text
}

function sanitizeChannel(row) {
  if (!isPlainObject(row)) return null
  const id = safeId(row.id)
  if (id == null || id === REDACTED) return null
  const path = typeof row.path === 'string' && CHANNEL_PATH_RE.test(row.path) && !row.path.split('/').includes('..')
    ? row.path
    : ''
  const error = row.error == null
    ? null
    : (typeof row.error === 'string' && ERROR_CODE_RE.test(row.error) ? row.error : null)
  const port = Number.isInteger(row.port) && row.port >= 0 && row.port <= 65535 ? row.port : null
  const lastEventAt = typeof row.lastEventAt === 'number' && Number.isFinite(row.lastEventAt)
    ? row.lastEventAt
    : null
  return Object.freeze({
    id,
    platform: safeChannelText(row.platform, 32) || 'generic',
    status: safeChannelText(row.status, 32) || 'unknown',
    host: row.host === '127.0.0.1' ? '127.0.0.1' : '',
    port,
    path,
    receivedCount: safeCount(row.receivedCount),
    droppedCount: safeCount(row.droppedCount),
    lastEventAt,
    error,
  })
}

function sanitizeChannels(list) {
  if (!Array.isArray(list)) return []
  const out = []
  for (const row of list) {
    const channel = sanitizeChannel(row)
    if (channel) out.push(channel)
  }
  return out
}

function sanitizeSummary(summary) {
  if (!isPlainObject(summary)) return null
  const out = {}
  for (const key of SUMMARY_KEYS) {
    const value = summary[key]
    out[key] = Number.isInteger(value) && value >= 0 ? value : 0
  }
  return Object.freeze(out)
}

function stripSecretKeys(value) {
  if (Array.isArray(value)) {
    const out = value.map(stripSecretKeys)
    return Object.isFrozen(value) ? Object.freeze(out) : out
  }
  if (!isPlainObject(value)) return value
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY_RE.test(key)) continue
    out[key] = stripSecretKeys(child)
  }
  return Object.isFrozen(value) ? Object.freeze(out) : out
}

/**
 * Create a bounded in-memory log of automatic quota/seat switches.
 * maxEntries is clamped to 1..100 (default 20). Oldest entries are evicted first.
 */
export function createFailoverLog({maxEntries = DEFAULT_MAX_ENTRIES} = {}) {
  const cap = clampInt(maxEntries, DEFAULT_MAX_ENTRIES, MIN_MAX_ENTRIES, MAX_MAX_ENTRIES)
  const entries = []

  function record(event) {
    const stored = sanitizeFailoverEvent(event)
    entries.push(stored)
    while (entries.length > cap) entries.shift()
    return stored
  }

  function list(limit = DEFAULT_LIST_LIMIT) {
    const n = clampInt(limit, DEFAULT_LIST_LIMIT, 0, MAX_MAX_ENTRIES)
    if (n === 0 || entries.length === 0) return []
    const start = Math.max(0, entries.length - n)
    const newestFirst = []
    for (let i = entries.length - 1; i >= start; i--) newestFirst.push(entries[i])
    return newestFirst
  }

  function clear() {
    entries.length = 0
  }

  function size() {
    return entries.length
  }

  return Object.freeze({record, list, clear, size})
}

/**
 * Aggregate secret-free hub status for the UI.
 * Missing or throwing dependencies yield empty/null slices instead of crashing.
 */
export function buildHubStatus({webhookHost, presetsCatalog, failoverLog} = {}) {
  let webhooks = []
  let webhookQueueSize = 0
  if (webhookHost != null) {
    const listChannels = safeRead(webhookHost, 'listChannels')
    webhooks = sanitizeChannels(safeCall(
      typeof listChannels === 'function' ? listChannels.bind(webhookHost) : null,
      [],
    ))
    const queueSize = safeRead(webhookHost, 'queueSize')
    webhookQueueSize = safeCount(safeCall(
      typeof queueSize === 'function' ? queueSize.bind(webhookHost) : null,
      0,
    ))
  }

  let presets = null
  if (presetsCatalog != null) {
    presets = sanitizeSummary(safeRead(presetsCatalog, 'summary'))
  }

  let failoverEvents = []
  if (failoverLog != null) {
    const list = safeRead(failoverLog, 'list')
    const listed = safeCall(
      typeof list === 'function' ? () => list.call(failoverLog, HUB_FAILOVER_LIMIT) : null,
      [],
    )
    failoverEvents = Array.isArray(listed) ? listed.map(sanitizeFailoverEvent) : []
  }

  return stripSecretKeys({
    webhooks,
    webhookQueueSize,
    presets,
    failoverEvents,
  })
}

// Keep the public channel field list available for tests and callers that
// want to assert the secret-free projection without importing the host.
export const HUB_CHANNEL_KEYS = CHANNEL_KEYS
