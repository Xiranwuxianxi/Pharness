// Capabilities Hub view-model: tabs, MCP table rows, skill board, and skill moves.
// Pure Node, zero dependencies. Strings, codes, and comments stay ASCII for i18n.
// This module never returns tokens, env values, bearer strings, raw headers, or secrets.

export const DEFAULT_HUB_TAB = 'connectors'
export const SKILL_STALE_DAYS = 20
export const HUB_TAB_IDS = Object.freeze(['connectors', 'skills', 'mcp'])
export const HUB_LAYOUTS = Object.freeze(['catalog', 'board', 'table'])
export const MCP_TRANSPORTS = Object.freeze(['stdio', 'streamable-http'])
export const MCP_STATUSES = Object.freeze(['disabled', 'untested', 'connected', 'error', 'auth_expired'])
export const MCP_AUTH_KINDS = Object.freeze(['none', 'bearer', 'oauth', 'env'])
export const SKILL_STATES = Object.freeze(['active', 'staged', 'discarded'])

export const HUB_TABS = Object.freeze([
  Object.freeze({id: 'connectors', layout: 'catalog', labelKey: 'hub.tab.connectors'}),
  Object.freeze({id: 'skills', layout: 'board', labelKey: 'hub.tab.skills'}),
  Object.freeze({id: 'mcp', layout: 'table', labelKey: 'hub.tab.mcp'})
])

const TAB_BY_ID = new Map(HUB_TABS.map(tab => [tab.id, tab]))
const SKILL_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const MCP_NAME_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const AUTH_EXPIRED_RE = /(?:auth_expired|oauth_expired|token_expired|invalid_grant|unauthorized|\b401\b)/i
const SECRET_KEY_RE = /^(?:token|access[_-]?token|refresh[_-]?token|id[_-]?token|secret|secrets|password|passwd|authorization|auth[_-]?header|bearer|api[_-]?key|apikey|headers?|env|cookie|credential|credentials|private[_-]?key)$/i
const BOARD_ITEM_KEYS = Object.freeze(['name', 'description', 'tokens', 'unusedDays'])

export function normalizeHubTab(id) {
  const key = String(id ?? '').trim().toLowerCase()
  return TAB_BY_ID.has(key) ? key : DEFAULT_HUB_TAB
}

export function tabLayout(id) {
  return TAB_BY_ID.get(normalizeHubTab(id)).layout
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

function asArray(value) {
  return Array.isArray(value) ? value : []
}

function asciiText(value, max) {
  if (typeof value !== 'string') return ''
  let out = ''
  for (let i = 0; i < value.length && out.length < max; i++) {
    const code = value.charCodeAt(i)
    if (code >= 0x20 && code <= 0x7e) out += value[i]
  }
  return out
}

function finiteInt(value, fallback = 0) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.max(0, Math.trunc(n))
}

function truthyFlag(value) {
  return value === true || value === 1 || value === 'true'
}

function falsyFlag(value) {
  return value === false || value === 0 || value === 'false'
}

function lookupProbe(probeMap, name) {
  if (!probeMap || typeof probeMap !== 'object') return null
  if (typeof probeMap.get === 'function') {
    const hit = probeMap.get(name)
    return isPlainObject(hit) ? hit : null
  }
  if (!Object.hasOwn(probeMap, name)) return null
  const hit = probeMap[name]
  return isPlainObject(hit) ? hit : null
}

function normalizeTransport(server) {
  const raw = String(server.transport ?? '').trim().toLowerCase()
  if (raw === 'stdio') return 'stdio'
  if (raw === 'streamable-http' || raw === 'http' || raw === 'https' || raw === 'sse') return 'streamable-http'
  const url = typeof server.url === 'string' ? server.url.trim() : ''
  if (url) return 'streamable-http'
  return 'stdio'
}

function hasSecretMaterial(server) {
  if (truthyFlag(server.hasToken) || truthyFlag(server.hasSecret) || truthyFlag(server.hasEnv)) return true
  if (typeof server.token === 'string' && server.token.length > 0) return true
  if (typeof server.secret === 'string' && server.secret.length > 0) return true
  if (isPlainObject(server.env) && Object.keys(server.env).length > 0) return true
  return false
}

function detectAuthKind(server, transport) {
  const explicit = String(server.authKind ?? server.auth ?? '').trim().toLowerCase()
  if (MCP_AUTH_KINDS.includes(explicit)) return explicit
  if (truthyFlag(server.oauth) || explicit === 'oauth2') return 'oauth'
  if (transport === 'streamable-http') {
    if (hasSecretMaterial(server) || truthyFlag(server.hasBearer)) return 'bearer'
    return 'none'
  }
  if (truthyFlag(server.hasEnv) || (isPlainObject(server.env) && Object.keys(server.env).length > 0)) return 'env'
  return 'none'
}

function isConfigured(server, transport) {
  if (transport === 'stdio') {
    const command = typeof server.command === 'string' ? server.command.trim() : ''
    return command.length > 0
  }
  const url = typeof server.url === 'string' ? server.url.trim() : ''
  return url.length > 0
}

function probeToolCount(probe) {
  if (!probe) return 0
  if (probe.toolCount != null) return finiteInt(probe.toolCount, 0)
  if (probe.count != null) return finiteInt(probe.count, 0)
  if (Array.isArray(probe.tools)) return probe.tools.length
  return 0
}

function probeLooksExpired(probe) {
  if (!probe) return false
  if (truthyFlag(probe.expired) || truthyFlag(probe.authExpired)) return true
  if (probe.statusCode === 401 || probe.httpStatus === 401 || probe.status === 401) return true
  const blob = [probe.code, probe.error, probe.reason, probe.status].map(x => String(x ?? '')).join(' ')
  return AUTH_EXPIRED_RE.test(blob)
}

function readProbeStatus(probe) {
  if (!probe) return null
  const status = String(probe.status ?? '').trim().toLowerCase()
  if (status === 'connected' || status === 'error' || status === 'auth_expired' || status === 'untested') return status
  if (truthyFlag(probe.ok) || truthyFlag(probe.connected)) return 'connected'
  if (probeLooksExpired(probe)) return 'auth_expired'
  if (falsyFlag(probe.ok) || probe.error != null || probe.code != null) return 'error'
  return null
}

function mcpHint(status, configured) {
  if (status === 'error' && !configured) return 'missing_config'
  return status
}

function buildMcpRow(server, probeMap) {
  if (!isPlainObject(server)) return null
  const name = String(server.name ?? '').trim()
  if (!MCP_NAME_RE.test(name)) return null
  const transport = normalizeTransport(server)
  const enabled = truthyFlag(server.enabled)
  const configured = isConfigured(server, transport)
  const probe = lookupProbe(probeMap, name)
  let status = 'untested'
  if (!enabled) status = 'disabled'
  else {
    const probed = readProbeStatus(probe)
    if (probed === 'connected' || probed === 'error' || probed === 'auth_expired') status = probed
    else if (!configured) status = 'error'
    else status = 'untested'
  }
  const row = {
    name,
    transport,
    enabled,
    status,
    toolCount: probeToolCount(probe),
    authKind: detectAuthKind(server, transport),
    configured,
    hint: mcpHint(status, configured)
  }
  return stripSecretFields(row)
}

function stripSecretFields(row) {
  const safe = {}
  for (const key of ['name', 'transport', 'enabled', 'status', 'toolCount', 'authKind', 'configured', 'hint']) {
    if (SECRET_KEY_RE.test(key)) continue
    safe[key] = row[key]
  }
  return safe
}

export function buildMcpViewRows(servers, probeMap = {}) {
  const list = asArray(servers)
  const rows = []
  const seen = new Set()
  for (const server of list) {
    const row = buildMcpRow(server, probeMap)
    if (!row) continue
    const key = row.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    rows.push(row)
  }
  return rows
}

function estimateItemTokens(item) {
  if (item.tokens != null) return finiteInt(item.tokens, 0)
  if (item.estimatedTokens != null) return finiteInt(item.estimatedTokens, 0)
  const text = String(item.name ?? '') + ' ' + String(item.description ?? '')
  const compact = text.replace(/\s+/g, '')
  if (!compact) return 0
  return Math.max(1, Math.ceil(compact.length / 4))
}

function unusedDaysOf(item, nowMs) {
  if (item.unusedDays != null) return finiteInt(item.unusedDays, 0)
  if (item.lastUsedDays != null) return finiteInt(item.lastUsedDays, 0)
  if (item.daysUnused != null) return finiteInt(item.daysUnused, 0)
  const stamp = item.lastUsedAt ?? item.lastUsed ?? item.usedAt
  if (stamp == null || stamp === '') return 0
  const then = typeof stamp === 'number' ? stamp : Date.parse(String(stamp))
  if (!Number.isFinite(then)) return 0
  const now = Number.isFinite(nowMs) ? nowMs : Date.now()
  return Math.max(0, Math.floor((now - then) / 86400000))
}

function sanitizeSkillItem(raw, nowMs) {
  const source = typeof raw === 'string' ? {name: raw} : raw
  if (!isPlainObject(source) && typeof raw !== 'string') return null
  const name = String(source.name ?? '').trim()
  if (!SKILL_NAME_RE.test(name)) return null
  const description = asciiText(source.description ?? '', 200)
  const tokens = estimateItemTokens({...source, name, description})
  const unusedDays = unusedDaysOf(source, nowMs)
  const item = {name, description, tokens, unusedDays}
  for (const key of Object.keys(item)) {
    if (!BOARD_ITEM_KEYS.includes(key) || SECRET_KEY_RE.test(key)) delete item[key]
  }
  return item
}

function collectColumnItems(list, nowMs) {
  const items = []
  const seen = new Set()
  for (const raw of asArray(list)) {
    const item = sanitizeSkillItem(raw, nowMs)
    if (!item) continue
    const key = item.name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    items.push(item)
  }
  return items
}

function columnsFromView(view, nowMs) {
  const empty = {active: [], staged: [], discarded: []}
  if (!isPlainObject(view)) return empty
  if (Array.isArray(view.columns)) {
    const out = {active: [], staged: [], discarded: []}
    for (const col of view.columns) {
      if (!isPlainObject(col)) continue
      const id = String(col.id ?? '').trim().toLowerCase()
      if (!SKILL_STATES.includes(id)) continue
      out[id] = collectColumnItems(col.items, nowMs)
    }
    return out
  }
  if (Array.isArray(view.items)) {
    const buckets = {active: [], staged: [], discarded: []}
    for (const raw of view.items) {
      const state = isPlainObject(raw) ? String(raw.state ?? raw.column ?? '').trim().toLowerCase() : ''
      if (!SKILL_STATES.includes(state)) continue
      buckets[state].push(raw)
    }
    return {
      active: collectColumnItems(buckets.active, nowMs),
      staged: collectColumnItems(buckets.staged, nowMs),
      discarded: collectColumnItems(buckets.discarded, nowMs)
    }
  }
  return {
    active: collectColumnItems(view.active, nowMs),
    staged: collectColumnItems(view.staged, nowMs),
    discarded: collectColumnItems(view.discarded, nowMs)
  }
}

function staleNamesFromView(view, columns) {
  const known = new Map()
  for (const state of SKILL_STATES) {
    for (const item of columns[state]) known.set(item.name.toLowerCase(), item.name)
  }
  const names = []
  const seen = new Set()
  const pushName = raw => {
    const name = typeof raw === 'string' ? raw.trim() : isPlainObject(raw) ? String(raw.name ?? '').trim() : ''
    if (!SKILL_NAME_RE.test(name)) return
    const key = name.toLowerCase()
    if (!known.has(key) || seen.has(key)) return
    seen.add(key)
    names.push(known.get(key))
  }
  if (isPlainObject(view) && Array.isArray(view.stale)) {
    for (const entry of view.stale) pushName(entry)
    return names
  }
  for (const state of ['active', 'staged']) {
    for (const item of columns[state]) {
      if (item.unusedDays >= SKILL_STALE_DAYS) pushName(item.name)
    }
  }
  return names
}

export function buildSkillBoardModel(lifecycleView) {
  const nowMs = isPlainObject(lifecycleView) && Number.isFinite(Number(lifecycleView.now))
    ? Number(lifecycleView.now)
    : Date.now()
  const buckets = columnsFromView(lifecycleView, nowMs)
  const columns = SKILL_STATES.map(id => ({id, items: buckets[id]}))
  const names = staleNamesFromView(lifecycleView, buckets)
  const estimatedActiveTokens = buckets.active.reduce((sum, item) => sum + item.tokens, 0)
  const estimatedSavedTokens = buckets.staged.reduce((sum, item) => sum + item.tokens, 0)
    + buckets.discarded.reduce((sum, item) => sum + item.tokens, 0)
  return {
    columns,
    staleBanner: {
      show: names.length >= 1,
      count: names.length,
      daysThreshold: SKILL_STALE_DAYS,
      names
    },
    estimatedActiveTokens,
    estimatedSavedTokens
  }
}

function moveResult({ok, changed, name, from, to, code}) {
  return {ok, changed, name, from, to, code}
}

export function planSkillMove(input = {}) {
  const src = isPlainObject(input) ? input : {}
  const name = typeof src.name === 'string' ? src.name.trim() : ''
  const from = typeof src.from === 'string' ? src.from.trim().toLowerCase() : ''
  const to = typeof src.to === 'string' ? src.to.trim().toLowerCase() : ''
  if (!SKILL_NAME_RE.test(name)) {
    return moveResult({ok: false, changed: false, name, from, to, code: 'invalid_name'})
  }
  if (!SKILL_STATES.includes(from) || !SKILL_STATES.includes(to)) {
    return moveResult({ok: false, changed: false, name, from, to, code: 'invalid_state'})
  }
  if (from === to) {
    return moveResult({ok: true, changed: false, name, from, to, code: 'noop'})
  }
  return moveResult({ok: true, changed: true, name, from, to, code: 'ok'})
}
