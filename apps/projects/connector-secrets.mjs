// Encrypted connector credential vault (bearer tokens and OAuth token bundles).
// Pure Node module with dependency-injected crypto and persistence.
import {SLUG_RE} from './connectors.mjs'

export const SECRET_ERROR_CODES = Object.freeze({
  bad_args: 'bad_args',
  secret_store_error: 'secret_store_error',
  secret_corrupt: 'secret_corrupt'
})

export const MAX_TOKEN_LENGTH = 4000
export const MAX_SCOPE_LENGTH = 2000
export const DEFAULT_REFRESH_SKEW_MS = 60000

const SCHEMA_VERSION = 1
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const RESERVED_KEYS = new Set(['__proto__', 'constructor', 'prototype'])

function makeError(code) {
  const err = new Error(code)
  err.name = 'ConnectorSecretError'
  err.code = code
  return err
}

function isPlainObject(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function validateSlug(slug) {
  if (typeof slug !== 'string' || !SLUG_RE.test(slug) || RESERVED_KEYS.has(slug)) {
    throw makeError(SECRET_ERROR_CODES.bad_args)
  }
  return slug
}

function validateToken(value, code = SECRET_ERROR_CODES.bad_args) {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.trim().length === 0 ||
    value.length > MAX_TOKEN_LENGTH ||
    CONTROL_CHAR_RE.test(value)
  ) {
    throw makeError(code)
  }
  return value
}

function validateOptionalToken(value, code = SECRET_ERROR_CODES.bad_args) {
  if (value === undefined || value === null) return null
  return validateToken(value, code)
}

function validateExpiresAt(value, code = SECRET_ERROR_CODES.bad_args) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw makeError(code)
  }
  return value
}

function validateScope(value, code = SECRET_ERROR_CODES.bad_args) {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || value.length > MAX_SCOPE_LENGTH || CONTROL_CHAR_RE.test(value)) {
    throw makeError(code)
  }
  const trimmed = value.trim()
  return trimmed.length === 0 ? null : trimmed
}

function validateSkewMs(skewMs) {
  if (typeof skewMs !== 'number' || !Number.isFinite(skewMs) || skewMs < 0) {
    throw makeError(SECRET_ERROR_CODES.bad_args)
  }
  return skewMs
}

function validateStoredEntry(entry) {
  if (!isPlainObject(entry)) throw makeError(SECRET_ERROR_CODES.secret_corrupt)
  if (entry.v !== SCHEMA_VERSION) throw makeError(SECRET_ERROR_CODES.secret_corrupt)
  if (typeof entry.ciphertext !== 'string' || entry.ciphertext.length === 0) {
    throw makeError(SECRET_ERROR_CODES.secret_corrupt)
  }
  if (entry.kind === 'bearer') {
    return {
      v: SCHEMA_VERSION,
      kind: 'bearer',
      ciphertext: entry.ciphertext
    }
  }
  if (entry.kind === 'oauth') {
    return {
      v: SCHEMA_VERSION,
      kind: 'oauth',
      expiresAt: validateExpiresAt(entry.expiresAt, SECRET_ERROR_CODES.secret_corrupt),
      scope: validateScope(entry.scope, SECRET_ERROR_CODES.secret_corrupt),
      ciphertext: entry.ciphertext
    }
  }
  throw makeError(SECRET_ERROR_CODES.secret_corrupt)
}

function clonePlainMap(source) {
  const out = {}
  for (const key of Object.keys(source)) {
    if (RESERVED_KEYS.has(key)) continue
    Object.defineProperty(out, key, {
      value: source[key],
      enumerable: true,
      writable: true,
      configurable: true
    })
  }
  return out
}

function buildStatus(slug, entry, nowMs) {
  if (!entry) {
    return {
      slug,
      configured: false,
      kind: null,
      expiresAt: null,
      expired: false,
      scope: null
    }
  }
  if (entry.kind === 'bearer') {
    return {
      slug,
      configured: true,
      kind: 'bearer',
      expiresAt: null,
      expired: false,
      scope: null
    }
  }
  const expiresAt = entry.expiresAt
  const expired = expiresAt !== null && nowMs >= expiresAt
  return {
    slug,
    configured: true,
    kind: 'oauth',
    expiresAt,
    expired,
    scope: entry.scope
  }
}

export function createConnectorSecrets(options) {
  if (!isPlainObject(options)) throw makeError(SECRET_ERROR_CODES.bad_args)
  const {encrypt, decrypt, load, save, now = Date.now} = options
  if (
    typeof encrypt !== 'function' ||
    typeof decrypt !== 'function' ||
    typeof load !== 'function' ||
    typeof save !== 'function' ||
    typeof now !== 'function'
  ) {
    throw makeError(SECRET_ERROR_CODES.bad_args)
  }

  let writeQueue = Promise.resolve()
  function serializeWrite(fn) {
    const next = writeQueue.then(fn, fn)
    writeQueue = next.catch(() => {})
    return next
  }

  function currentTime() {
    let ts
    try {
      ts = now()
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
    if (typeof ts !== 'number' || !Number.isFinite(ts)) {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
    return ts
  }

  async function loadStore() {
    let raw
    try {
      raw = await load()
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
    if (raw === null || raw === undefined) return {}
    if (!isPlainObject(raw)) throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    return raw
  }

  async function saveStore(store) {
    try {
      await save(store)
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
  }

  async function encryptPayload(payload) {
    const serialized = JSON.stringify(payload)
    let ciphertext
    try {
      ciphertext = await encrypt(serialized)
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
    if (typeof ciphertext !== 'string' || ciphertext.length === 0) {
      throw makeError(SECRET_ERROR_CODES.secret_store_error)
    }
    return ciphertext
  }

  async function decryptEntry(entry) {
    let plaintext
    try {
      plaintext = await decrypt(entry.ciphertext)
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    }
    if (typeof plaintext !== 'string' || plaintext.length === 0) {
      throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    }
    let parsed
    try {
      parsed = JSON.parse(plaintext)
    } catch {
      throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    }
    if (!isPlainObject(parsed) || parsed.kind !== entry.kind) {
      throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    }
    if (entry.kind === 'bearer') {
      return {
        kind: 'bearer',
        token: validateToken(parsed.token, SECRET_ERROR_CODES.secret_corrupt)
      }
    }
    const expiresAt = validateExpiresAt(parsed.expiresAt, SECRET_ERROR_CODES.secret_corrupt)
    const scope = validateScope(parsed.scope, SECRET_ERROR_CODES.secret_corrupt)
    if (expiresAt !== entry.expiresAt || scope !== entry.scope) {
      throw makeError(SECRET_ERROR_CODES.secret_corrupt)
    }
    return {
      kind: 'oauth',
      accessToken: validateToken(parsed.accessToken, SECRET_ERROR_CODES.secret_corrupt),
      refreshToken: validateOptionalToken(parsed.refreshToken, SECRET_ERROR_CODES.secret_corrupt),
      expiresAt,
      scope
    }
  }

  return Object.freeze({
    async setBearer(slug, token) {
      const validSlug = validateSlug(slug)
      const validToken = validateToken(token)
      const ciphertext = await encryptPayload({kind: 'bearer', token: validToken})
      const entry = {
        v: SCHEMA_VERSION,
        kind: 'bearer',
        ciphertext
      }
      await serializeWrite(async () => {
        const store = await loadStore()
        const next = clonePlainMap(store)
        Object.defineProperty(next, validSlug, {
          value: entry,
          enumerable: true,
          writable: true,
          configurable: true
        })
        await saveStore(next)
      })
      return buildStatus(validSlug, entry, currentTime())
    },

    async setOauth(slug, bundle) {
      const validSlug = validateSlug(slug)
      if (!isPlainObject(bundle)) throw makeError(SECRET_ERROR_CODES.bad_args)
      const accessToken = validateToken(bundle.accessToken)
      const refreshToken = validateOptionalToken(bundle.refreshToken)
      const expiresAt = validateExpiresAt(bundle.expiresAt)
      const scope = validateScope(bundle.scope)
      const ciphertext = await encryptPayload({
        kind: 'oauth',
        accessToken,
        refreshToken,
        expiresAt,
        scope
      })
      const entry = {
        v: SCHEMA_VERSION,
        kind: 'oauth',
        expiresAt,
        scope,
        ciphertext
      }
      await serializeWrite(async () => {
        const store = await loadStore()
        const next = clonePlainMap(store)
        Object.defineProperty(next, validSlug, {
          value: entry,
          enumerable: true,
          writable: true,
          configurable: true
        })
        await saveStore(next)
      })
      return buildStatus(validSlug, entry, currentTime())
    },

    async get(slug) {
      const validSlug = validateSlug(slug)
      const store = await loadStore()
      if (!Object.hasOwn(store, validSlug)) return null
      const entry = validateStoredEntry(store[validSlug])
      return decryptEntry(entry)
    },

    async status(slug) {
      const validSlug = validateSlug(slug)
      const store = await loadStore()
      if (!Object.hasOwn(store, validSlug)) {
        return buildStatus(validSlug, null, currentTime())
      }
      const entry = validateStoredEntry(store[validSlug])
      return buildStatus(validSlug, entry, currentTime())
    },

    async listStatus() {
      const store = await loadStore()
      const nowMs = currentTime()
      const keys = Object.keys(store).sort()
      return keys.map(key => {
        if (!SLUG_RE.test(key) || RESERVED_KEYS.has(key)) {
          throw makeError(SECRET_ERROR_CODES.secret_corrupt)
        }
        const entry = validateStoredEntry(store[key])
        return buildStatus(key, entry, nowMs)
      })
    },

    async needsRefresh(slug, skewMs = DEFAULT_REFRESH_SKEW_MS) {
      const validSlug = validateSlug(slug)
      const validSkew = validateSkewMs(skewMs)
      const store = await loadStore()
      if (!Object.hasOwn(store, validSlug)) return false
      const entry = validateStoredEntry(store[validSlug])
      if (entry.kind !== 'oauth' || entry.expiresAt === null) return false
      return currentTime() + validSkew >= entry.expiresAt
    },

    async remove(slug) {
      const validSlug = validateSlug(slug)
      return serializeWrite(async () => {
        const store = await loadStore()
        if (!Object.hasOwn(store, validSlug)) return false
        const next = clonePlainMap(store)
        delete next[validSlug]
        await saveStore(next)
        return true
      })
    }
  })
}
