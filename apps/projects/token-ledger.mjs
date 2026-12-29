// Permanent cumulative token usage ledger.
// Daily aggregates survive pruning of per-run history such as harness_runs.

import { DatabaseSync } from 'node:sqlite'

const LABEL_MAX = 120
const DAYS_DEFAULT = 30
const DAYS_MIN = 1
const DAYS_MAX = 365
const BY_MODEL_CAP = 50
const DAY_MS = 86400000
const CONTROL_RE = /[\u0000-\u001F\u007F]/g
const SECRET_KEY_RE = /sk-[A-Za-z0-9_-]{10,}/g
const BEARER_RE = /Bearer \S+/g
const REDACTED = '[redacted]'

const SCHEMA = `
CREATE TABLE IF NOT EXISTS token_ledger_daily (
  day TEXT NOT NULL,
  model TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_tokens INTEGER NOT NULL DEFAULT 0,
  calls INTEGER NOT NULL DEFAULT 0,
  estimated_calls INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, model, provider)
);
CREATE TABLE IF NOT EXISTS token_ledger_meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  since_at INTEGER NOT NULL,
  reset_at INTEGER
);
`

function clockOf(now) {
  return typeof now === 'function' ? now : Date.now
}

function finiteMs(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}

function utcDay(ms) {
  return new Date(ms).toISOString().slice(0, 10)
}

function shiftUtcDay(day, deltaDays) {
  return utcDay(Date.parse(`${day}T00:00:00Z`) + deltaDays * DAY_MS)
}

function clampTokens(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n <= 0) return 0
  const i = Math.trunc(n)
  if (i > Number.MAX_SAFE_INTEGER) return Number.MAX_SAFE_INTEGER
  return i
}

function clampDays(value) {
  if (value === undefined || value === null) return DAYS_DEFAULT
  const n = Number(value)
  if (!Number.isFinite(n)) return DAYS_DEFAULT
  const i = Math.trunc(n)
  if (i < DAYS_MIN) return DAYS_MIN
  if (i > DAYS_MAX) return DAYS_MAX
  return i
}

function sanitizeLabel(value, fallback) {
  let s = value == null ? '' : String(value)
  s = s.replace(CONTROL_RE, '')
  s = s.replace(SECRET_KEY_RE, REDACTED)
  s = s.replace(BEARER_RE, REDACTED)
  if (s.length > LABEL_MAX) s = s.slice(0, LABEL_MAX)
  return s || fallback
}

function asCount(value) {
  const n = Number(value)
  return Number.isFinite(n) ? n : 0
}

function packTotals(row) {
  const inputTokens = asCount(row?.input_tokens)
  const outputTokens = asCount(row?.output_tokens)
  const cachedTokens = asCount(row?.cached_tokens)
  return {
    inputTokens,
    outputTokens,
    cachedTokens,
    totalTokens: inputTokens + outputTokens,
    calls: asCount(row?.calls),
    estimatedCalls: asCount(row?.estimated_calls),
  }
}

function withTx(store, fn) {
  store.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    store.exec('COMMIT')
    return result
  } catch (err) {
    try {
      store.exec('ROLLBACK')
    } catch {
      // The original error is the one callers need.
    }
    throw err
  }
}

export function createTokenLedger({ db, now = Date.now } = {}) {
  const clock = clockOf(now)
  const store = db ?? new DatabaseSync(':memory:')

  store.exec(SCHEMA)

  const readMeta = store.prepare('SELECT since_at, reset_at FROM token_ledger_meta WHERE id = 1')
  const insertMeta = store.prepare(
    'INSERT OR IGNORE INTO token_ledger_meta (id, since_at, reset_at) VALUES (1, ?, NULL)',
  )
  const upsert = store.prepare(`
    INSERT INTO token_ledger_daily (
      day, model, provider, input_tokens, output_tokens, cached_tokens, calls, estimated_calls, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(day, model, provider) DO UPDATE SET
      input_tokens = input_tokens + excluded.input_tokens,
      output_tokens = output_tokens + excluded.output_tokens,
      cached_tokens = cached_tokens + excluded.cached_tokens,
      calls = calls + 1,
      estimated_calls = estimated_calls + excluded.estimated_calls,
      updated_at = excluded.updated_at
  `)
  const sumAll = store.prepare(`
    SELECT
      COALESCE(SUM(input_tokens), 0) AS input_tokens,
      COALESCE(SUM(output_tokens), 0) AS output_tokens,
      COALESCE(SUM(cached_tokens), 0) AS cached_tokens,
      COALESCE(SUM(calls), 0) AS calls,
      COALESCE(SUM(estimated_calls), 0) AS estimated_calls
    FROM token_ledger_daily
  `)
  const byModelStmt = store.prepare(`
    SELECT
      model,
      provider,
      SUM(input_tokens) AS input_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(cached_tokens) AS cached_tokens,
      SUM(calls) AS calls
    FROM token_ledger_daily
    GROUP BY model, provider
    ORDER BY (SUM(input_tokens) + SUM(output_tokens)) DESC, model ASC, provider ASC
    LIMIT ?
  `)
  const recentStmt = store.prepare(`
    SELECT
      day,
      SUM(input_tokens) AS input_tokens,
      SUM(output_tokens) AS output_tokens,
      SUM(cached_tokens) AS cached_tokens,
      SUM(calls) AS calls
    FROM token_ledger_daily
    WHERE day >= ?
    GROUP BY day
    ORDER BY day DESC
    LIMIT ?
  `)
  const clearDaily = store.prepare('DELETE FROM token_ledger_daily')
  const updateMeta = store.prepare(
    'UPDATE token_ledger_meta SET since_at = ?, reset_at = ? WHERE id = 1',
  )

  const stamp = () => finiteMs(clock(), Date.now())
  insertMeta.run(stamp())

  function record(opts = {}) {
    const {
      model = 'unknown',
      provider = '',
      input = 0,
      output = 0,
      cached = 0,
      estimated = false,
      at,
      countEmpty = false,
    } = opts ?? {}

    const inputTokens = clampTokens(input)
    const outputTokens = clampTokens(output)
    const cachedTokens = clampTokens(cached)
    if (inputTokens === 0 && outputTokens === 0 && cachedTokens === 0 && countEmpty !== true) {
      return false
    }

    const when = at === undefined || at === null ? stamp() : finiteMs(at, stamp())
    const day = utcDay(when)
    const safeModel = sanitizeLabel(model, 'unknown')
    const safeProvider = sanitizeLabel(provider, '')
    const estimatedInc = estimated ? 1 : 0

    withTx(store, () => {
      upsert.run(
        day,
        safeModel,
        safeProvider,
        inputTokens,
        outputTokens,
        cachedTokens,
        estimatedInc,
        when,
      )
    })
    return true
  }

  function summary(opts = {}) {
    const { days = DAYS_DEFAULT } = opts ?? {}
    const windowDays = clampDays(days)
    const meta = readMeta.get() ?? { since_at: stamp(), reset_at: null }
    const totals = packTotals(sumAll.get())
    const byModel = byModelStmt.all(BY_MODEL_CAP).map((row) => {
      const packed = packTotals(row)
      return {
        model: row.model,
        provider: row.provider,
        inputTokens: packed.inputTokens,
        outputTokens: packed.outputTokens,
        cachedTokens: packed.cachedTokens,
        totalTokens: packed.totalTokens,
        calls: packed.calls,
      }
    })
    const start = shiftUtcDay(utcDay(stamp()), 1 - windowDays)
    const recentDays = recentStmt.all(start, windowDays).map((row) => {
      const packed = packTotals(row)
      return {
        day: row.day,
        inputTokens: packed.inputTokens,
        outputTokens: packed.outputTokens,
        cachedTokens: packed.cachedTokens,
        totalTokens: packed.totalTokens,
        calls: packed.calls,
      }
    })
    return {
      sinceAt: asCount(meta.since_at),
      resetAt: meta.reset_at == null ? null : asCount(meta.reset_at),
      totals,
      byModel,
      recentDays,
    }
  }

  function reset() {
    const t = stamp()
    withTx(store, () => {
      clearDaily.run()
      updateMeta.run(t, t)
    })
    return { sinceAt: t, resetAt: t }
  }

  return { record, summary, reset }
}
