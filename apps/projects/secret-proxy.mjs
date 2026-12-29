// Placeholder -> real secret outbound injection.
//
// Untrusted code (agents, tools, sandboxes) only ever sees opaque placeholder
// markers such as PHARNESS_SECRET_OPENAI_KEY. Right before a request leaves the
// host, inject() swaps each marker for its real value, but only when the
// destination is an approved exact https origin (and optional path prefix).
// A marker aimed anywhere else is refused with secret_origin_denied, so a real
// secret can never be sent to a rogue host. scrub() maps any leaked real value
// back to its marker for logs and error strings.
//
// Pure Node, no external dependencies. Error messages never contain secret values.

const PLACEHOLDER_RE = /^PHARNESS_SECRET_[A-Za-z0-9_]{1,112}$/
const PLACEHOLDER_SCAN_RE = /PHARNESS_SECRET_[A-Za-z0-9_]+/g
const PLACEHOLDER_MIN_LENGTH = 20
const MAX_VALUE_LENGTH = 4000
const MAX_PREFIX_LENGTH = 64
const MAX_PATH_PREFIX_LENGTH = 512
// Raw values at least this long are also checked for in outbound requests to
// destinations they are not approved for (defense in depth against a value
// that leaked into the sandbox some other way).
const RAW_VALUE_GUARD_MIN_LENGTH = 8
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const HEADER_TOKEN_RE = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/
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

function makeError(code, message) {
  const err = new Error(message)
  err.code = code
  return err
}

function bindingError(index, field) {
  return makeError('secret_binding_invalid', `Secret binding #${index} has an invalid ${field}`)
}

function validateOrigin(raw, index) {
  if (typeof raw !== 'string' || !raw || raw.length > 256 || CONTROL_CHAR_RE.test(raw)) {
    throw bindingError(index, 'origin')
  }
  let url
  try {
    url = new URL(raw)
  } catch {
    throw bindingError(index, 'origin')
  }
  // Exact canonical origin only: https, no credentials, path, query, hash,
  // explicit default port, trailing slash, or uppercase.
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    raw !== url.origin ||
    !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$|^\[[0-9a-f:.]+\]$/.test(url.hostname)
  ) {
    throw bindingError(index, 'origin')
  }
  return url.origin
}

function validatePathPrefix(raw, index) {
  if (raw === undefined) return '/'
  if (
    typeof raw !== 'string' ||
    !raw.startsWith('/') ||
    raw.length > MAX_PATH_PREFIX_LENGTH ||
    CONTROL_CHAR_RE.test(raw) ||
    /[?#%\\\s]/.test(raw)
  ) {
    throw bindingError(index, 'pathPrefix')
  }
  let normalized
  try {
    normalized = new URL(raw, 'https://placeholder.invalid').pathname
  } catch {
    throw bindingError(index, 'pathPrefix')
  }
  // Rejects dot segments and anything the URL parser would rewrite.
  if (normalized !== raw) throw bindingError(index, 'pathPrefix')
  return raw
}

function normalizeHeaderName(raw) {
  if (typeof raw !== 'string' || !HEADER_TOKEN_RE.test(raw)) return null
  return raw.toLowerCase()
}

function validateBinding(binding, index) {
  if (!binding || typeof binding !== 'object' || Array.isArray(binding)) {
    throw bindingError(index, 'shape')
  }
  const {placeholder, value, origins, header, prefix, pathPrefix} = binding

  if (
    typeof placeholder !== 'string' ||
    placeholder.length < PLACEHOLDER_MIN_LENGTH ||
    !PLACEHOLDER_RE.test(placeholder)
  ) {
    throw bindingError(index, 'placeholder')
  }

  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_VALUE_LENGTH ||
    CONTROL_CHAR_RE.test(value)
  ) {
    throw bindingError(index, 'value')
  }
  PLACEHOLDER_SCAN_RE.lastIndex = 0
  if (PLACEHOLDER_SCAN_RE.test(value)) throw bindingError(index, 'value')

  if (!Array.isArray(origins) || origins.length === 0 || origins.length > 32) {
    throw bindingError(index, 'origins')
  }
  const originSet = new Set(origins.map(o => validateOrigin(o, index)))

  let headerName = null
  if (header !== undefined) {
    headerName = normalizeHeaderName(header)
    if (!headerName || FORBIDDEN_HEADERS.has(headerName)) throw bindingError(index, 'header')
  }

  let normalizedPrefix = ''
  if (prefix !== undefined) {
    if (
      headerName === null ||
      typeof prefix !== 'string' ||
      prefix.length > MAX_PREFIX_LENGTH ||
      CONTROL_CHAR_RE.test(prefix)
    ) {
      throw bindingError(index, 'prefix')
    }
    normalizedPrefix = prefix
  }

  return Object.freeze({
    placeholder,
    value,
    encodedValue: encodeURIComponent(value),
    origins: originSet,
    header: headerName,
    prefix: normalizedPrefix,
    pathPrefix: validatePathPrefix(pathPrefix, index),
  })
}

function pathAllowed(pathname, pathPrefix) {
  if (pathPrefix === '/') return true
  if (pathPrefix.endsWith('/')) return pathname.startsWith(pathPrefix)
  return pathname === pathPrefix || pathname.startsWith(`${pathPrefix}/`)
}

function destinationAllowed(binding, url) {
  return url.protocol === 'https:' && binding.origins.has(url.origin) && pathAllowed(url.pathname, binding.pathPrefix)
}

function originDenied() {
  return makeError('secret_origin_denied', 'Secret placeholder is not approved for this destination')
}

function placementDenied() {
  return makeError('secret_placement_denied', 'Secret placeholder is not allowed in this part of the request')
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
    throw makeError('secret_header_invalid', 'Request headers must be a plain object or Headers')
  }
  for (const [rawName, rawValue] of entries) {
    if (rawValue === undefined || rawValue === null) continue
    const name = normalizeHeaderName(rawName)
    if (!name) throw makeError('secret_header_invalid', 'Request header name is not a valid HTTP token')
    if (typeof rawValue !== 'string' && typeof rawValue !== 'number') {
      throw makeError('secret_header_invalid', `Request header ${name} must be a string`)
    }
    const value = String(rawValue)
    if (/[\r\n\u0000]/.test(value)) {
      throw makeError('secret_header_invalid', `Request header ${name} contains forbidden characters`)
    }
    if (Object.hasOwn(out, name)) {
      throw makeError('secret_header_invalid', `Request header ${name} is duplicated`)
    }
    out[name] = value
  }
  return out
}

function findPlaceholders(text) {
  return text.match(PLACEHOLDER_SCAN_RE) || []
}

function replaceAll(text, search, replacement) {
  return text.split(search).join(replacement)
}

/**
 * Build an injector from secret bindings. The returned object exposes only
 * functions and placeholder names; real values stay in the closure.
 */
export function createSecretInjector(bindings) {
  if (!Array.isArray(bindings) || bindings.length === 0 || bindings.length > 256) {
    throw makeError('secret_binding_invalid', 'Secret bindings must be a non-empty array')
  }
  const byPlaceholder = new Map()
  const validated = bindings.map((binding, index) => {
    const v = validateBinding(binding, index)
    if (byPlaceholder.has(v.placeholder)) {
      throw makeError('secret_binding_invalid', `Secret binding #${index} duplicates a placeholder`)
    }
    byPlaceholder.set(v.placeholder, v)
    return v
  })
  // Longest values first so a value that contains another is scrubbed whole.
  const scrubOrder = [...validated].sort((a, b) => b.value.length - a.value.length)

  function inject({url, headers} = {}) {
    let parsed
    try {
      parsed = new URL(url instanceof URL ? url.href : url)
    } catch {
      throw makeError('secret_url_invalid', 'Request URL is invalid')
    }
    if (typeof url === 'string' && CONTROL_CHAR_RE.test(url)) {
      throw makeError('secret_url_invalid', 'Request URL is invalid')
    }
    const outHeaders = readHeaders(headers)

    // Collect every known placeholder and where it occurs.
    const uses = new Map() // placeholder -> Set of locations ('url' | header name)
    const note = (token, where) => {
      if (!byPlaceholder.has(token)) return
      if (!uses.has(token)) uses.set(token, new Set())
      uses.get(token).add(where)
    }
    const userinfo = `${parsed.username}:${parsed.password}`
    for (const token of findPlaceholders(decodeURIComponentSafe(userinfo))) {
      if (byPlaceholder.has(token)) throw placementDenied()
    }
    for (const token of findPlaceholders(parsed.pathname + parsed.search)) note(token, 'url')
    for (const token of findPlaceholders(decodeURIComponentSafe(parsed.pathname + parsed.search))) {
      // Percent-encoded markers would bypass literal replacement; refuse them.
      if (byPlaceholder.has(token) && !(parsed.pathname + parsed.search).includes(token)) throw placementDenied()
    }
    for (const [name, value] of Object.entries(outHeaders)) {
      for (const token of findPlaceholders(value)) note(token, name)
    }

    // Origin / scheme / path gate comes first: never reveal anything to an
    // unapproved destination.
    for (const token of uses.keys()) {
      if (!destinationAllowed(byPlaceholder.get(token), parsed)) throw originDenied()
    }

    // Defense in depth: a raw value must never travel to a destination its
    // binding does not approve, even if the caller already had it.
    const outboundText = [parsed.href, ...Object.values(outHeaders)].join('\n')
    for (const b of validated) {
      if (b.value.length < RAW_VALUE_GUARD_MIN_LENGTH || destinationAllowed(b, parsed)) continue
      if (outboundText.includes(b.value) || outboundText.includes(b.encodedValue)) throw originDenied()
    }

    // Placement rules for header-scoped bindings.
    for (const [token, locations] of uses) {
      const b = byPlaceholder.get(token)
      if (b.header === null) continue
      for (const where of locations) {
        if (where !== b.header) throw placementDenied()
      }
      if (b.prefix) {
        const actual = outHeaders[b.header]
        const expected = b.prefix + b.placeholder
        if (actual.length !== expected.length || actual.slice(0, b.prefix.length).toLowerCase() !== b.prefix.toLowerCase() || !actual.endsWith(b.placeholder)) {
          throw placementDenied()
        }
      }
    }

    const injected = []
    let pathAndSearch = parsed.pathname + parsed.search
    for (const [token, locations] of uses) {
      const b = byPlaceholder.get(token)
      for (const where of locations) {
        if (where === 'url') {
          pathAndSearch = replaceAll(pathAndSearch, token, b.encodedValue)
        } else {
          outHeaders[where] = replaceAll(outHeaders[where], token, b.value)
        }
      }
      injected.push(token)
    }

    const outUrl = uses.size === 0 ? parsed.href : `${parsed.origin}${pathAndSearch}${parsed.hash}`
    return {url: outUrl, headers: outHeaders, injected}
  }

  function scrub(text) {
    let out
    try {
      out = typeof text === 'string' ? text : text === undefined || text === null ? '' : String(text)
    } catch {
      return ''
    }
    for (const b of scrubOrder) {
      out = replaceAll(out, b.value, b.placeholder)
      if (b.encodedValue !== b.value) out = replaceAll(out, b.encodedValue, b.placeholder)
    }
    return out
  }

  return Object.freeze({
    placeholders: Object.freeze(validated.map(b => b.placeholder)),
    inject,
    scrub,
  })
}

function decodeURIComponentSafe(text) {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}
