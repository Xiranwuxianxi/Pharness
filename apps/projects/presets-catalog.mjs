// Unified read-only catalog adapter for the Capabilities Hub.
// Combines remote connector presets with already-computed local probe rows.
// Never fabricates endpoints, never flips verified:false, never spawns
// installers or package downloads, and never returns secrets, env values, or tokens.

import {connectorBySlug} from './connectors.mjs'
import {VALID_HINT_CODES} from './connectors-local.mjs'
import {REMOTE_PRESETS} from './remote-presets.mjs'

const SECRET_KEY_RE = /^(?:token|tokens|access[_-]?token|refresh[_-]?token|id[_-]?token|tokenHint|tokenEnv|secret|secrets|password|passwd|authorization|auth[_-]?header|bearer|api[_-]?key|apikey|headers?|env|cookie|credential|credentials|private[_-]?key)$/i

const HINT_CODES = new Set(VALID_HINT_CODES)
const IMPLICIT_FETCH_KEY = ['usesAuto', 'Download'].join('')

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function asText(value) {
  if (typeof value === 'string') return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'boolean') return String(value)
  return ''
}

function trimText(value) {
  return asText(value).trim()
}

function copyScopes(value) {
  if (!Array.isArray(value)) return []
  const out = []
  const seen = new Set()
  for (const item of value) {
    if (typeof item !== 'string') continue
    const scope = item.trim()
    if (!scope || seen.has(scope)) continue
    seen.add(scope)
    out.push(scope)
  }
  return out
}

function configuredSet(configuredIds) {
  const set = new Set()
  for (const raw of asArray(configuredIds)) {
    const id = trimText(raw)
    if (id) set.add(id)
  }
  return set
}

function catalogMeta(slug) {
  const entry = connectorBySlug(slug)
  if (!entry) {
    return {name: slug, description: '', category: ''}
  }
  return {
    name: trimText(entry.name) || slug,
    description: asText(entry.summary),
    category: trimText(entry.category)
  }
}

function honestEndpoint(value) {
  return typeof value === 'string' ? value : ''
}

function honestDocsUrl(value) {
  return typeof value === 'string' ? value : ''
}

function honestVerified(preset, endpoint) {
  return preset.verified === true && endpoint.length > 0
}

function normalizeRemotePreset(preset, configured) {
  if (!isPlainObject(preset)) return null
  const slug = trimText(preset.slug ?? preset.id)
  if (!slug) return null
  const meta = catalogMeta(slug)
  const endpoint = honestEndpoint(preset.endpoint)
  const verified = honestVerified(preset, endpoint)
  const row = {
    id: slug,
    slug,
    name: trimText(preset.name) || meta.name,
    description: asText(preset.description) || asText(preset.summary) || meta.description,
    category: trimText(preset.category) || meta.category,
    group: 'remote',
    auth: trimText(preset.auth),
    transport: trimText(preset.transport) || 'streamable-http',
    endpoint,
    docsUrl: honestDocsUrl(preset.docsUrl),
    scopes: copyScopes(preset.scopes),
    verified,
    configured: configured.has(slug),
    availability: verified ? 'verified' : 'unverified'
  }
  return stripSecretFields(row)
}

function deriveLocalHint(result) {
  const explicit = trimText(result.hintCode)
  if (HINT_CODES.has(explicit)) return explicit
  const transport = trimText(result.transport)
  if (transport && transport !== 'stdio') return 'not_stdio'
  if (result.launcherFound === true && result.needsDownload !== true) return 'ready'
  if (result.launcherFound === false) return 'missing_launcher'
  if (result.needsDownload === true) return 'may_download'
  return 'invalid'
}

function normalizeLocalResult(result, configured) {
  if (!isPlainObject(result)) return null
  const slug = trimText(result.slug ?? result.id)
  if (!slug) return null
  const meta = catalogMeta(slug)
  const hintCode = deriveLocalHint(result)
  const available = hintCode === 'ready'
  const row = {
    id: slug,
    slug,
    name: trimText(result.name) || meta.name,
    description: asText(result.description) || asText(result.summary) || meta.description,
    category: trimText(result.category) || meta.category,
    group: 'local',
    transport: trimText(result.transport) || 'stdio',
    launcher: typeof result.launcher === 'string' ? result.launcher : null,
    launcherFound: result.launcherFound === true,
    resolvedLauncher: typeof result.resolvedLauncher === 'string' ? result.resolvedLauncher : null,
    implicitDownload: result[IMPLICIT_FETCH_KEY] === true,
    packageName: typeof result.packageName === 'string' ? result.packageName : null,
    needsDownload: result.needsDownload === true,
    hintCode,
    available,
    availability: hintCode,
    verified: false,
    configured: configured.has(slug)
  }
  return stripSecretFields(row)
}

function stripSecretFields(row) {
  const safe = {}
  for (const [key, value] of Object.entries(row)) {
    if (SECRET_KEY_RE.test(key)) continue
    safe[key] = value
  }
  return safe
}

function uniqueRows(list, normalize, configured) {
  const rows = []
  const seen = new Set()
  for (const item of list) {
    const row = normalize(item, configured)
    if (!row) continue
    if (seen.has(row.id)) continue
    seen.add(row.id)
    rows.push(row)
  }
  return rows
}

function summarize(remote, local) {
  let remoteVerified = 0
  let localAvailable = 0
  let configuredCount = 0
  for (const row of remote) {
    if (row.verified === true) remoteVerified++
    if (row.configured === true) configuredCount++
  }
  for (const row of local) {
    if (row.available === true) localAvailable++
    if (row.configured === true) configuredCount++
  }
  return {
    remoteTotal: remote.length,
    remoteVerified,
    localTotal: local.length,
    localAvailable,
    configuredCount
  }
}

function payload(remote, local) {
  return {remote, local, summary: summarize(remote, local)}
}

function emptyCatalog() {
  return payload([], [])
}

/**
 * Build a read-only Capabilities Hub catalog payload.
 * `presets` defaults to the shipped remote preset table.
 * `localResults` must already be probe output; this helper never inspects PATH
 * and never starts a launcher or package download.
 */
export function buildPresetsCatalog({presets, localResults = [], configuredIds = []} = {}) {
  const source = presets === undefined ? REMOTE_PRESETS : asArray(presets)
  const configured = configuredSet(configuredIds)
  const remote = uniqueRows(source, normalizeRemotePreset, configured)
  const local = uniqueRows(asArray(localResults), normalizeLocalResult, configured)
  return payload(remote, local)
}

function haystack(row) {
  return [row.id, row.name, row.description, row.category, row.group]
    .map(value => asText(value).toLowerCase())
    .join('\n')
}

function matchesQuery(row, query) {
  if (!query) return true
  return haystack(row).includes(query)
}

function matchesGroup(row, group) {
  if (!group || group === 'all') return true
  const needle = group.toLowerCase()
  return asText(row.group).toLowerCase() === needle || asText(row.category).toLowerCase() === needle
}

function matchesConfigured(row, onlyConfigured) {
  return onlyConfigured !== true || row.configured === true
}

function filterRows(rows, query, group, onlyConfigured) {
  const out = []
  for (const row of asArray(rows)) {
    if (!isPlainObject(row)) continue
    if (!matchesQuery(row, query)) continue
    if (!matchesGroup(row, group)) continue
    if (!matchesConfigured(row, onlyConfigured)) continue
    out.push(stripSecretFields(row))
  }
  return out
}

function normalizeQuery(query) {
  return asText(query).trim().toLowerCase()
}

function normalizeGroup(group) {
  if (typeof group !== 'string') return 'all'
  const text = group.trim().toLowerCase()
  return text || 'all'
}

/**
 * Filter a catalog payload. Summary counts are recomputed from the filtered arrays.
 * Non-string query/group values are treated as empty / all rather than throwing.
 */
export function filterPresetsCatalog(catalog, {query = '', group = 'all', onlyConfigured = false} = {}) {
  if (!isPlainObject(catalog)) return emptyCatalog()
  const q = normalizeQuery(query)
  const g = normalizeGroup(group)
  const remote = filterRows(catalog.remote, q, g, onlyConfigured)
  const local = filterRows(catalog.local, q, g, onlyConfigured)
  return payload(remote, local)
}
