import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createTokenLedger } from './token-ledger.mjs'

const NOW = Date.parse('2026-12-29T15:04:05Z')

function at(iso) {
  return Date.parse(iso)
}

function withMemoryDb(fn) {
  const db = new DatabaseSync(':memory:')
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

function emptyTotals() {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    calls: 0,
    estimatedCalls: 0,
  }
}

test('accumulates tokens, calls, and estimatedCalls across models, providers, and days', () => {
  withMemoryDb((db) => {
    const ledger = createTokenLedger({ db, now: () => NOW })
    const created = ledger.summary()
    assert.equal(created.sinceAt, NOW)
    assert.equal(created.resetAt, null)
    assert.deepEqual(created.totals, emptyTotals())
    assert.deepEqual(created.byModel, [])
    assert.deepEqual(created.recentDays, [])

    ledger.record({
      model: 'alpha',
      provider: 'openai',
      input: 10,
      output: 5,
      cached: 2,
      at: at('2026-12-27T01:00:00Z'),
    })
    ledger.record({
      model: 'alpha',
      provider: 'openai',
      input: 3,
      output: 1,
      cached: 4,
      estimated: true,
      at: at('2026-12-27T08:00:00Z'),
    })
    ledger.record({
      model: 'beta',
      provider: 'anthropic',
      input: 100,
      output: 20,
      cached: 8,
      at: at('2026-12-28T00:00:00Z'),
    })
    ledger.record({
      model: 'alpha',
      provider: 'local',
      input: 7,
      output: 3,
      cached: 1,
      estimated: true,
      at: at('2026-12-29T00:00:00Z'),
    })
    ledger.record({
      model: 'alpha',
      provider: 'openai',
      input: 1,
      output: 1,
      at: at('2026-12-29T12:00:00Z'),
    })

    const summary = ledger.summary({ days: 30 })
    assert.deepEqual(summary.totals, {
      inputTokens: 121,
      outputTokens: 30,
      cachedTokens: 15,
      totalTokens: 151,
      calls: 5,
      estimatedCalls: 2,
    })

    const alphaOpenai = summary.byModel.find((row) => row.model === 'alpha' && row.provider === 'openai')
    assert.deepEqual(alphaOpenai, {
      model: 'alpha',
      provider: 'openai',
      inputTokens: 14,
      outputTokens: 7,
      cachedTokens: 6,
      totalTokens: 21,
      calls: 3,
    })

    const day27 = summary.recentDays.find((row) => row.day === '2026-12-27')
    assert.deepEqual(day27, {
      day: '2026-12-27',
      inputTokens: 13,
      outputTokens: 6,
      cachedTokens: 6,
      totalTokens: 19,
      calls: 2,
    })
    assert.deepEqual(
      summary.recentDays.map((row) => row.day),
      ['2026-12-29', '2026-12-28', '2026-12-27'],
    )
  })
})

test('survives reopening against the same SQLite database', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pharness-token-ledger-'))
  const file = join(dir, 'ledger.sqlite')
  try {
    const first = new DatabaseSync(file)
    const writer = createTokenLedger({ db: first, now: () => NOW })
    writer.record({
      model: 'persist-model',
      provider: 'persist-provider',
      input: 40,
      output: 9,
      cached: 6,
      estimated: true,
      at: at('2026-12-29T10:00:00Z'),
    })
    const before = writer.summary()
    first.close()

    const second = new DatabaseSync(file)
    const reader = createTokenLedger({ db: second, now: () => NOW + 5000 })
    const after = reader.summary()
    second.close()

    assert.equal(after.sinceAt, before.sinceAt)
    assert.equal(after.resetAt, null)
    assert.deepEqual(after.totals, before.totals)
    assert.deepEqual(after.byModel, before.byModel)
    assert.deepEqual(after.recentDays, before.recentDays)
    assert.equal(after.totals.inputTokens, 40)
    assert.equal(after.totals.estimatedCalls, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sanitizes secret-looking labels and clamps malformed numbers without throwing', () => {
  withMemoryDb((db) => {
    const ledger = createTokenLedger({ db, now: () => NOW })
    const secretModel = 'sk-abcdefghijklmnopqrstuvwxyz0123'
    const secretProvider = 'Bearer abcdefghijklmnopqrstuvwxyz'

    assert.doesNotThrow(() => {
      ledger.record({
        model: `gpt\u0000-4\u0007${secretModel}`,
        provider: `${secretProvider}\u001f`,
        input: 11,
        output: 2,
        cached: 1,
      })
    })
    assert.doesNotThrow(() => {
      ledger.record({
        model: 'safe-model',
        provider: 'safe-provider',
        input: -9,
        output: Number.NaN,
        cached: 'nope',
      })
    })
    assert.doesNotThrow(() => {
      ledger.record({
        model: 'safe-model',
        provider: 'safe-provider',
        input: 4.8,
        output: Number.POSITIVE_INFINITY,
        cached: -3,
      })
    })
    assert.doesNotThrow(() => {
      ledger.record({
        model: `${'m'.repeat(130)}${secretModel}`,
        provider: '',
        input: 1,
        output: 0,
      })
    })

    const summary = ledger.summary()
    const dumped = JSON.stringify(summary)
    assert.equal(dumped.includes(secretModel), false)
    assert.equal(dumped.includes('abcdefghijklmnopqrstuvwxyz'), false)
    assert.equal(dumped.includes('Bearer '), false)

    const raw = db.prepare('SELECT model, provider FROM token_ledger_daily').all()
    const rawDump = JSON.stringify(raw)
    assert.equal(rawDump.includes(secretModel), false)
    assert.equal(rawDump.includes('Bearer abcdef'), false)
    for (const row of raw) {
      assert.equal(row.model.length <= 120, true)
      assert.equal(row.provider.length <= 120, true)
      assert.equal(/[\u0000-\u001F\u007F]/.test(row.model), false)
      assert.equal(/[\u0000-\u001F\u007F]/.test(row.provider), false)
    }

    const safe = summary.byModel.find((row) => row.model === 'safe-model')
    assert.equal(safe.inputTokens, 4)
    assert.equal(safe.outputTokens, 0)
    assert.equal(safe.cachedTokens, 0)
    assert.equal(safe.calls, 1)

    const beforeEmpty = summary.totals.calls
    ledger.record({ input: 0, output: 0, cached: 0 })
    ledger.record({ input: -1, output: Number.NaN, cached: undefined })
    assert.equal(ledger.summary().totals.calls, beforeEmpty)

    ledger.record({ model: 'empty-call', input: 0, output: 0, cached: 0, countEmpty: true })
    const afterEmpty = ledger.summary()
    assert.equal(afterEmpty.totals.calls, beforeEmpty + 1)
    const emptyRow = afterEmpty.byModel.find((row) => row.model === 'empty-call')
    assert.equal(emptyRow.calls, 1)
    assert.equal(emptyRow.totalTokens, 0)
  })
})

test('byModel sorts by totalTokens descending and recentDays respects the days window', () => {
  withMemoryDb((db) => {
    const ledger = createTokenLedger({ db, now: () => NOW })
    ledger.record({
      model: 'low',
      provider: 'p1',
      input: 5,
      output: 5,
      at: at('2026-12-29T01:00:00Z'),
    })
    ledger.record({
      model: 'high',
      provider: 'p2',
      input: 80,
      output: 20,
      at: at('2026-12-20T01:00:00Z'),
    })
    ledger.record({
      model: 'mid',
      provider: 'p3',
      input: 30,
      output: 10,
      at: at('2026-12-10T01:00:00Z'),
    })
    ledger.record({
      model: 'old',
      provider: 'p4',
      input: 1000,
      output: 1,
      at: at('2026-11-01T01:00:00Z'),
    })

    const ranked = ledger.summary({ days: 30 })
    assert.deepEqual(
      ranked.byModel.map((row) => row.model),
      ['old', 'high', 'mid', 'low'],
    )
    assert.equal(ranked.byModel[0].totalTokens, 1001)
    assert.equal(ranked.byModel[1].totalTokens, 100)
    assert.equal(ranked.byModel[2].totalTokens, 40)
    assert.equal(ranked.byModel[3].totalTokens, 10)

    assert.deepEqual(
      ranked.recentDays.map((row) => row.day),
      ['2026-12-29', '2026-12-20', '2026-12-10'],
    )
    assert.equal(
      ranked.recentDays.some((row) => row.day === '2026-11-01'),
      false,
    )

    const week = ledger.summary({ days: 7 })
    assert.deepEqual(
      week.recentDays.map((row) => row.day),
      ['2026-12-29'],
    )
    assert.equal(week.totals.calls, 4)

    const clamped = ledger.summary({ days: 0 })
    assert.deepEqual(
      clamped.recentDays.map((row) => row.day),
      ['2026-12-29'],
    )
  })
})

test('reset clears totals and updates resetAt', () => {
  withMemoryDb((db) => {
    let clock = NOW
    const ledger = createTokenLedger({ db, now: () => clock })
    ledger.record({ model: 'alpha', provider: 'openai', input: 12, output: 8, cached: 3 })
    ledger.record({ model: 'beta', provider: 'anthropic', input: 4, output: 1, estimated: true })
    assert.equal(ledger.summary().totals.calls, 2)

    clock = NOW + 2500
    const resetResult = ledger.reset()
    const summary = ledger.summary()
    assert.equal(resetResult.resetAt, NOW + 2500)
    assert.equal(summary.resetAt, NOW + 2500)
    assert.equal(summary.sinceAt, NOW + 2500)
    assert.deepEqual(summary.totals, emptyTotals())
    assert.deepEqual(summary.byModel, [])
    assert.deepEqual(summary.recentDays, [])

    ledger.record({ model: 'alpha', provider: 'openai', input: 2, output: 2 })
    const after = ledger.summary()
    assert.equal(after.totals.totalTokens, 4)
    assert.equal(after.totals.calls, 1)
    assert.equal(after.resetAt, NOW + 2500)
    assert.equal(after.sinceAt, NOW + 2500)
  })
})

test('in-memory fallback works when no db is passed', () => {
  const ledger = createTokenLedger({ now: () => NOW })
  ledger.record({ model: 'solo', input: 6, output: 4, cached: 2 })
  const summary = ledger.summary()
  assert.equal(summary.totals.inputTokens, 6)
  assert.equal(summary.totals.outputTokens, 4)
  assert.equal(summary.totals.cachedTokens, 2)
  assert.equal(summary.totals.totalTokens, 10)
  assert.equal(summary.byModel[0].model, 'solo')
  assert.equal(summary.recentDays[0].day, '2026-12-29')
})
