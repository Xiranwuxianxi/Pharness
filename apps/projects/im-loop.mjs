// Persistent bidirectional IM task loop. Pure Node.js, zero deps.
// Inbound IM events are deduplicated and persisted in SQLite (node:sqlite),
// routed per channel (auto / confirm / queue), executed through an injected
// runTask(), and the result summary is optionally replied back through an
// outbound webhook. Signing secrets are never stored in SQLite: routes only
// keep a secret *key* that is resolved at send time via resolveSecret().
// Thrown errors carry ASCII codes only and never echo user data or secrets.
import {DatabaseSync} from 'node:sqlite'
import {createHash} from 'node:crypto'
import {pageUrl} from './browser.mjs'
import {redact} from './evidence.mjs'
import {buildHookRequest} from './notify.mjs'

export const IM_LOOP_ERROR_CODES = Object.freeze({
  bad_args: 'bad_args',
  bad_channel_id: 'bad_channel_id',
  bad_mode: 'bad_mode',
  bad_event: 'bad_event',
  not_found: 'not_found',
  invalid_state: 'invalid_state',
  missing_runner: 'missing_runner',
  reply_failed: 'reply_failed',
  run_failed: 'run_failed',
  interrupted: 'interrupted',
})

export const IM_LOOP_MODES = Object.freeze(['auto', 'confirm', 'queue'])
export const IM_TASK_STATUSES = Object.freeze(['pending', 'needs_confirm', 'running', 'done', 'failed', 'rejected', 'acked'])
export const IM_REPLY_STATUSES = Object.freeze(['none', 'sent', 'failed'])
export const SIGNED_REPLY_PLATFORMS = Object.freeze(['a', 'b', 'c'])
export const REPLY_PLATFORMS = Object.freeze(['a', 'b', 'c', 'generic'])
export const MAX_SUMMARY = 2000
export const MAX_TEXT = 8000
export const MAX_LIST = 500

// Destructive or sensitive requests that must be held for explicit approval.
// CJK terms are written as \u escapes so this file stays ASCII-only:
// delete-all, format (disk), wire transfer, payment, secret key, password, wipe.
export const HIGH_RISK_TASK_RE = new RegExp([
  '\\brm\\s+(?:-[a-z]*\\s+)*-[a-z]*(?:rf|fr)[a-z]*\\b',
  '\\brm\\s+-[a-z]*r[a-z]*\\s+-[a-z]*f',
  '\\brm\\s+-[a-z]*f[a-z]*\\s+-[a-z]*r',
  '\\bdel\\s+(?:\\S+\\s+)*\\/[sq]\\b',
  '\\brmdir\\s+(?:\\S+\\s+)*\\/s\\b',
  '\\bformat\\b',
  '\\bmkfs\\b',
  '\\bdrop\\s+(?:table|database|schema)\\b',
  '\\btruncate\\s+table\\b',
  '\\bforce[\\s-]?push\\b',
  '\\bgit\\s+push\\b[^\\n]*(?:--force|\\s-f\\b)',
  '\\bgit\\s+reset\\s+--hard\\b',
  '\\btransfer\\b',
  '\\bpay(?:ment|out)?s?\\b',
  '\\bpasswords?\\b',
  '\\bsecrets?\\b',
  '\\btokens?\\b',
  '\\bprivate\\s+key\\b',
  '\\u5220\\u9664\\u5168\\u90e8',
  '\\u683c\\u5f0f\\u5316',
  '\\u8f6c\\u8d26',
  '\\u4ed8\\u6b3e',
  '\\u5bc6\\u94a5',
  '\\u5bc6\\u7801',
  '\\u6e05\\u7a7a',
].join('|'), 'i')

export function requiresImConfirmation(text) {
  if (typeof text !== 'string' || text.length === 0) return false
  return HIGH_RISK_TASK_RE.test(text)
}

const CHANNEL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/
const PLATFORM_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/
const AGENT_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/
const SECRET_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,127}$/
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/
const SUMMARY_STRIP_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype'])
const RAW_SECRET_FIELDS = ['secret', 'replySecret', 'token', 'password']

function makeError(code) {
  const err = new Error(code)
  err.name = 'ImLoopError'
  err.code = code
  return err
}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

function validateChannelId(id) {
  if (typeof id !== 'string' || !CHANNEL_ID_RE.test(id) || RESERVED_IDS.has(id)) {
    throw makeError(IM_LOOP_ERROR_CODES.bad_channel_id)
  }
  return id
}

function validateTaskId(id) {
  if (!Number.isSafeInteger(id) || id < 1) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  return id
}

// Returns a normalized public https URL string, or null when invalid. Rejects
// non-https schemes, loopback/private/LAN addresses, embedded credentials and control characters.
function normalizeHttpsUrl(value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > 2000 || CONTROL_CHAR_RE.test(trimmed)) return null
  const parsed = pageUrl(trimmed)
  if (!parsed || parsed.protocol !== 'https:') return null
  return parsed.toString()
}

function optionalString(value, max, code) {
  if (value == null) return null
  if (typeof value !== 'string' || value.length > max || CONTROL_CHAR_RE.test(value)) throw makeError(code)
  return value
}

function cleanSummary(result) {
  let raw
  if (typeof result === 'string') raw = result
  else if (isPlainObject(result)) {
    raw = [result.summary, result.text, result.output, result.result].find(v => typeof v === 'string')
    if (raw === undefined) {
      try {
        raw = JSON.stringify(result)
      } catch {
        raw = ''
      }
    }
  } else if (result == null) raw = ''
  else raw = String(result)
  let s = redact(String(raw)).replace(/\r\n?/g, '\n').replace(SUMMARY_STRIP_RE, '').trim()
  if (s.length > MAX_SUMMARY) s = s.slice(0, MAX_SUMMARY - 3) + '...'
  return s
}

function routeFromRow(row) {
  if (!row) return null
  return {
    channelId: row.channel_id,
    enabled: row.enabled === 1,
    mode: row.mode,
    targetBot: row.target_bot,
    agent: row.agent,
    replyPlatform: row.reply_platform,
    replyWebhook: row.reply_webhook,
    replySecretKey: row.reply_secret_key,
    updatedAt: row.updated_at,
  }
}

function taskFromRow(row) {
  if (!row) return null
  return {
    id: row.id,
    dedupKey: row.dedup_key,
    channelId: row.channel_id,
    platform: row.platform,
    externalId: row.external_id,
    sender: row.sender,
    text: row.text,
    replyTo: row.reply_to,
    status: row.status,
    targetBot: row.target_bot,
    agent: row.agent,
    resultSummary: row.result_summary,
    replyStatus: row.reply_status,
    errorCode: row.error_code,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS im_routes (
  channel_id TEXT PRIMARY KEY,
  enabled INTEGER NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('auto', 'confirm', 'queue')),
  target_bot INTEGER,
  agent TEXT NOT NULL,
  reply_platform TEXT,
  reply_webhook TEXT,
  reply_secret_key TEXT,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS im_tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  dedup_key TEXT NOT NULL UNIQUE,
  channel_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  external_id TEXT,
  sender TEXT,
  text TEXT NOT NULL,
  reply_to TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'needs_confirm', 'running', 'done', 'failed', 'rejected', 'acked')),
  target_bot INTEGER,
  agent TEXT,
  result_summary TEXT,
  reply_status TEXT NOT NULL CHECK (reply_status IN ('none', 'sent', 'failed')),
  error_code TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS im_tasks_channel_status ON im_tasks (channel_id, status);
`

/**
 * Create a persistent IM task loop.
 * runTask({id, channelId, platform, sender, text, targetBot, agent}) -> result
 * sendReply({url, body, channelId, taskId}) -> any (throw / false / {ok:false} = failure)
 * resolveSecret(secretKey) -> string | Promise<string>
 */
export function createImTaskLoop({
  dbPath = ':memory:',
  db = null,
  runTask,
  sendReply = null,
  resolveSecret = null,
  now = Date.now,
} = {}) {
  if (typeof now !== 'function') throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  if (runTask != null && typeof runTask !== 'function') throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  if (sendReply != null && typeof sendReply !== 'function') throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  if (resolveSecret != null && typeof resolveSecret !== 'function') throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  if (db == null && typeof dbPath !== 'string') throw makeError(IM_LOOP_ERROR_CODES.bad_args)

  const ownsDb = db == null
  const conn = ownsDb ? new DatabaseSync(dbPath) : db
  if (!conn || typeof conn.prepare !== 'function' || typeof conn.exec !== 'function') {
    throw makeError(IM_LOOP_ERROR_CODES.bad_args)
  }
  if (ownsDb && dbPath !== ':memory:') {
    // Set the wait first: switching the journal mode must also wait while another process closes this database.
    conn.exec('PRAGMA busy_timeout = 5000')
    conn.exec('PRAGMA journal_mode = WAL')
  }
  conn.exec(SCHEMA)

  function clock() {
    const t = now()
    return Number.isFinite(t) ? Math.floor(t) : Date.now()
  }

  // A task left in 'running' by a crashed process can never finish: surface it
  // as failed so the user can retry it explicitly.
  conn.prepare("UPDATE im_tasks SET status = 'failed', error_code = ?, updated_at = ? WHERE status = 'running'")
    .run(IM_LOOP_ERROR_CODES.interrupted, clock())

  const stmt = {
    upsertRoute: conn.prepare(`INSERT INTO im_routes
      (channel_id, enabled, mode, target_bot, agent, reply_platform, reply_webhook, reply_secret_key, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id) DO UPDATE SET enabled = excluded.enabled, mode = excluded.mode,
        target_bot = excluded.target_bot, agent = excluded.agent, reply_platform = excluded.reply_platform,
        reply_webhook = excluded.reply_webhook, reply_secret_key = excluded.reply_secret_key,
        updated_at = excluded.updated_at`),
    getRoute: conn.prepare('SELECT * FROM im_routes WHERE channel_id = ?'),
    listRoutes: conn.prepare('SELECT * FROM im_routes ORDER BY channel_id'),
    removeRoute: conn.prepare('DELETE FROM im_routes WHERE channel_id = ?'),
    insertTask: conn.prepare(`INSERT OR IGNORE INTO im_tasks
      (dedup_key, channel_id, platform, external_id, sender, text, reply_to, status, target_bot, agent,
       result_summary, reply_status, error_code, attempts, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'none', NULL, 0, ?, ?)`),
    getTask: conn.prepare('SELECT * FROM im_tasks WHERE id = ?'),
    getTaskByKey: conn.prepare('SELECT * FROM im_tasks WHERE dedup_key = ?'),
    claim: conn.prepare(`UPDATE im_tasks SET status = 'running', attempts = attempts + 1, error_code = NULL,
      reply_status = 'none', updated_at = ? WHERE id = ? AND status = ?`),
    finishDone: conn.prepare(`UPDATE im_tasks SET status = 'done', result_summary = ?, error_code = NULL,
      updated_at = ? WHERE id = ? AND status = 'running'`),
    finishFailed: conn.prepare(`UPDATE im_tasks SET status = 'failed', error_code = ?, updated_at = ?
      WHERE id = ? AND status = 'running'`),
    setReply: conn.prepare('UPDATE im_tasks SET reply_status = ?, error_code = ?, updated_at = ? WHERE id = ?'),
    transition: conn.prepare('UPDATE im_tasks SET status = ?, updated_at = ? WHERE id = ? AND status = ?'),
  }

  const inflight = new Set()
  let closed = false

  function ensureOpen() {
    if (closed) throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
  }

  function track(promise) {
    inflight.add(promise)
    promise.finally(() => inflight.delete(promise)).catch(() => {})
    return promise
  }

  // ---- routes ----

  function setRoute(config) {
    ensureOpen()
    if (!isPlainObject(config)) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    // Raw secrets must go through the external secret store, never SQLite.
    for (const f of RAW_SECRET_FIELDS) {
      if (Object.prototype.hasOwnProperty.call(config, f)) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    }
    const channelId = validateChannelId(config.channelId)
    const enabled = config.enabled == null ? true : config.enabled
    if (typeof enabled !== 'boolean') throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    const mode = config.mode == null ? 'confirm' : config.mode
    if (!IM_LOOP_MODES.includes(mode)) throw makeError(IM_LOOP_ERROR_CODES.bad_mode)
    const targetBot = config.targetBot == null ? null : config.targetBot
    if (targetBot !== null && (!Number.isSafeInteger(targetBot) || targetBot < 0)) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    }
    const agent = config.agent == null ? 'default' : config.agent
    if (typeof agent !== 'string' || !AGENT_RE.test(agent)) throw makeError(IM_LOOP_ERROR_CODES.bad_args)

    let replyPlatform = config.replyPlatform == null ? null : config.replyPlatform
    if (replyPlatform !== null && !REPLY_PLATFORMS.includes(replyPlatform)) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    let replyWebhook = null
    if (config.replyWebhook != null) {
      replyWebhook = normalizeHttpsUrl(config.replyWebhook)
      if (replyWebhook === null) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
      if (replyPlatform === null) replyPlatform = 'generic'
    } else if (replyPlatform !== null) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    }
    const replySecretKey = config.replySecretKey == null ? null : config.replySecretKey
    if (replySecretKey !== null && (typeof replySecretKey !== 'string' || !SECRET_KEY_RE.test(replySecretKey))) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    }
    if ((replyPlatform === 'a' || replyPlatform === 'b') && replySecretKey === null) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    }
    stmt.upsertRoute.run(channelId, enabled ? 1 : 0, mode, targetBot, agent, replyPlatform, replyWebhook,
      replySecretKey, clock())
    return getRoute(channelId)
  }

  function getRoute(channelId) {
    ensureOpen()
    return routeFromRow(stmt.getRoute.get(validateChannelId(channelId)))
  }

  function listRoutes() {
    ensureOpen()
    return stmt.listRoutes.all().map(routeFromRow)
  }

  function removeRoute(channelId) {
    ensureOpen()
    return Number(stmt.removeRoute.run(validateChannelId(channelId)).changes) > 0
  }

  // ---- tasks ----

  function getTask(id) {
    ensureOpen()
    return taskFromRow(stmt.getTask.get(validateTaskId(id)))
  }

  function requireTask(id) {
    const row = stmt.getTask.get(validateTaskId(id))
    if (!row) throw makeError(IM_LOOP_ERROR_CODES.not_found)
    return row
  }

  function listTasks({channelId, status, limit = 50} = {}) {
    ensureOpen()
    const where = []
    const params = []
    if (channelId != null) {
      where.push('channel_id = ?')
      params.push(validateChannelId(channelId))
    }
    if (status != null) {
      if (!IM_TASK_STATUSES.includes(status)) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
      where.push('status = ?')
      params.push(status)
    }
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIST) throw makeError(IM_LOOP_ERROR_CODES.bad_args)
    params.push(limit)
    const sql = 'SELECT * FROM im_tasks' + (where.length ? ' WHERE ' + where.join(' AND ') : '') +
      ' ORDER BY id DESC LIMIT ?'
    return conn.prepare(sql).all(...params).map(taskFromRow)
  }

  function computeDedupKey({channelId, eventId, sender, text, ts}) {
    if (eventId != null) return 'evt:' + channelId + ':' + eventId
    const material = channelId + ':' + (sender ?? '') + ':' + text + ':' + Math.floor(ts / 60000)
    return 'sha:' + createHash('sha256').update(material, 'utf8').digest('hex')
  }

  function validateEvent(event) {
    if (!isPlainObject(event)) throw makeError(IM_LOOP_ERROR_CODES.bad_event)
    const channelId = validateChannelId(event.channelId)
    const platform = event.platform
    if (typeof platform !== 'string' || !PLATFORM_RE.test(platform)) throw makeError(IM_LOOP_ERROR_CODES.bad_event)
    const text = event.text
    if (typeof text !== 'string' || text.trim().length === 0 || text.length > MAX_TEXT) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_event)
    }
    let eventId = event.eventId
    if (eventId == null || eventId === '') eventId = null
    else if (typeof eventId === 'number' && Number.isSafeInteger(eventId)) eventId = String(eventId)
    else if (typeof eventId !== 'string' || eventId.length > 200 || CONTROL_CHAR_RE.test(eventId)) {
      throw makeError(IM_LOOP_ERROR_CODES.bad_event)
    }
    const sender = optionalString(event.sender, 200, IM_LOOP_ERROR_CODES.bad_event)
    const replyTo = optionalString(event.replyTo, 2000, IM_LOOP_ERROR_CODES.bad_event)
    let ts
    if (event.receivedAt == null) ts = clock()
    else if (typeof event.receivedAt === 'number' && Number.isFinite(event.receivedAt) && event.receivedAt >= 0) {
      ts = Math.floor(event.receivedAt)
    } else throw makeError(IM_LOOP_ERROR_CODES.bad_event)
    return {channelId, platform, text: text.trim(), eventId, sender, replyTo, ts}
  }

  function ingest(event) {
    ensureOpen()
    const ev = validateEvent(event)
    const dedupKey = computeDedupKey(ev)
    const existing = stmt.getTaskByKey.get(dedupKey)
    if (existing) return {duplicated: true, task: taskFromRow(existing)}

    const route = stmt.getRoute.get(ev.channelId)
    let status
    let autoRun = false
    if (!route || route.enabled !== 1 || route.mode === 'queue') status = 'pending'
    else if (route.mode === 'confirm' || requiresImConfirmation(ev.text)) status = 'needs_confirm'
    else if (typeof runTask !== 'function') status = 'pending'
    else {
      status = 'pending'
      autoRun = true
    }

    const t = clock()
    const info = stmt.insertTask.run(dedupKey, ev.channelId, ev.platform, ev.eventId, ev.sender, ev.text,
      ev.replyTo, status, route ? route.target_bot : null, route ? route.agent : null, t, t)
    if (Number(info.changes) === 0) {
      // Lost a race with a concurrent insert of the same event.
      return {duplicated: true, task: taskFromRow(stmt.getTaskByKey.get(dedupKey))}
    }
    const id = Number(info.lastInsertRowid)
    if (!autoRun) return {duplicated: false, task: taskFromRow(stmt.getTask.get(id))}
    const execution = startExecution(id, 'pending')
    return {duplicated: false, task: taskFromRow(stmt.getTask.get(id)), execution}
  }

  // Synchronously claims the task (fromStatus -> running) and returns a
  // promise that always resolves with the final public task record.
  function startExecution(id, fromStatus) {
    if (typeof runTask !== 'function') throw makeError(IM_LOOP_ERROR_CODES.missing_runner)
    const claimed = Number(stmt.claim.run(clock(), id, fromStatus).changes)
    if (claimed === 0) throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
    return track(executeTask(id))
  }

  async function executeTask(id) {
    const row = stmt.getTask.get(id)
    let result
    try {
      result = await runTask({
        id,
        channelId: row.channel_id,
        platform: row.platform,
        sender: row.sender,
        text: row.text,
        targetBot: row.target_bot,
        agent: row.agent,
      })
    } catch {
      // Never persist the runner's error message: it may contain secrets.
      if (!closed) stmt.finishFailed.run(IM_LOOP_ERROR_CODES.run_failed, clock(), id)
      return closed ? null : taskFromRow(stmt.getTask.get(id))
    }
    if (closed) return null
    const summary = cleanSummary(result)
    stmt.finishDone.run(summary, clock(), id)
    await deliverReply(id, summary)
    return closed ? null : taskFromRow(stmt.getTask.get(id))
  }

  async function buildReply(row, summary) {
    const route = stmt.getRoute.get(row.channel_id)
    const text = summary.length > 0 ? summary : '(no output)'
    if (route && route.reply_webhook) {
      const platform = route.reply_platform
      if (SIGNED_REPLY_PLATFORMS.includes(platform)) {
        let secret
        if (route.reply_secret_key && typeof resolveSecret === 'function') {
          secret = await resolveSecret(route.reply_secret_key)
        }
        return buildHookRequest({
          platform,
          secret: typeof secret === 'string' ? secret : undefined,
          webhook: route.reply_webhook,
          text,
          now: clock(),
        })
      }
      return {url: route.reply_webhook, body: {text, taskId: row.id, channelId: row.channel_id}}
    }
    const url = normalizeHttpsUrl(row.reply_to)
    if (url === null) return null
    return {url, body: {text, taskId: row.id, channelId: row.channel_id}}
  }

  async function deliverReply(id, summary) {
    if (typeof sendReply !== 'function') return
    const row = stmt.getTask.get(id)
    const route = stmt.getRoute.get(row.channel_id)
    if (!(route && route.reply_webhook) && normalizeHttpsUrl(row.reply_to) === null) return
    let ok = false
    try {
      const req = await buildReply(row, summary)
      if (req) {
        const res = await sendReply({url: req.url, body: req.body, channelId: row.channel_id, taskId: id})
        ok = !(res === false || (isPlainObject(res) && res.ok === false))
      }
    } catch {
      ok = false
    }
    if (closed) return
    stmt.setReply.run(ok ? 'sent' : 'failed', ok ? null : IM_LOOP_ERROR_CODES.reply_failed, clock(), id)
  }

  async function approveTask(id) {
    ensureOpen()
    const row = requireTask(id)
    if (row.status !== 'needs_confirm' && row.status !== 'pending') throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
    return startExecution(row.id, row.status)
  }

  async function retryTask(id) {
    ensureOpen()
    const row = requireTask(id)
    if (row.status !== 'failed') throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
    return startExecution(row.id, 'failed')
  }

  function transitionTask(id, allowed, to) {
    ensureOpen()
    const row = requireTask(id)
    if (!allowed.includes(row.status)) throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
    const changed = Number(stmt.transition.run(to, clock(), row.id, row.status).changes)
    if (changed === 0) throw makeError(IM_LOOP_ERROR_CODES.invalid_state)
    return taskFromRow(stmt.getTask.get(row.id))
  }

  function rejectTask(id) {
    return transitionTask(id, ['needs_confirm', 'pending'], 'rejected')
  }

  function ackTask(id) {
    return transitionTask(id, ['done', 'failed', 'rejected'], 'acked')
  }

  async function waitIdle() {
    while (inflight.size > 0) {
      await Promise.allSettled([...inflight])
    }
  }

  function close() {
    if (closed) return
    closed = true
    if (ownsDb) conn.close()
  }

  return Object.freeze({
    setRoute,
    getRoute,
    listRoutes,
    removeRoute,
    ingest,
    approveTask,
    rejectTask,
    retryTask,
    ackTask,
    listTasks,
    getTask,
    waitIdle,
    close,
  })
}
