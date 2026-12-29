import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {setImmediate} from 'node:timers/promises'
import {
  SKILL_STATES, DEFAULT_STALE_DAYS, DAY_MS, estimateSkillTokens, createSkillLifecycle
} from './skill-lifecycle.mjs'

const skill = (name, description = 'A skill') => ({name, description, source: '/skills'})
const alpha = skill('Alpha')
const beta = skill('beta', 'A second skill')
const gamma = skill('gamma', 'Third')
const skills = [alpha, beta, gamma]
const error = code => ({code, message: code})

function fixture(initial = {}) {
  let data = initial
  let time = 0
  let saves = 0
  const api = createSkillLifecycle({
    now: () => time,
    load: () => data,
    save(snapshot) {
      saves++
      data = structuredClone(snapshot)
    }
  })
  return {
    ...api,
    at(ms) { time = ms },
    get data() { return data },
    get saves() { return saves }
  }
}

test('view is read-only and sync fixes the first-seen time for never-used skills', async () => {
  assert.deepEqual(SKILL_STATES, ['active', 'staged', 'discarded'])
  assert.ok(Object.isFrozen(SKILL_STATES))
  assert.equal(DEFAULT_STALE_DAYS, 20)
  assert.equal(DAY_MS, 86400000)
  const f = fixture()
  const first = await f.view([alpha])
  assert.equal(first.active[0].firstSeenAt, 0)
  assert.equal(first.active[0].useCount, 0)
  assert.equal(first.active[0].daysUnused, 0)
  assert.equal(f.saves, 0)
  assert.deepEqual(f.data, {})
  f.at(DAY_MS)
  await f.syncDiscovered([alpha])
  f.at(21 * DAY_MS)
  await f.syncDiscovered([alpha])
  assert.equal(f.saves, 1)
  const view = await f.view([alpha, beta])
  assert.equal(view.active[0].firstSeenAt, DAY_MS)
  assert.equal(view.active[0].daysUnused, 20)
  assert.deepEqual(view.stale, [view.active[0]])
  assert.equal(view.active[1].firstSeenAt, 21 * DAY_MS)
  assert.equal(view.active[1].stale, false)
  assert.equal(f.data.beta, undefined)
})

test('last use becomes stale at 20.0 days, never at 19.9 days', async () => {
  const f = fixture()
  await f.syncDiscovered([alpha])
  f.at(5 * DAY_MS)
  await f.recordUse('ALPHA')
  f.at(5 * DAY_MS + 19.9 * DAY_MS)
  const before = await f.view([alpha])
  assert.equal(before.active[0].daysUnused, 19)
  assert.equal(before.active[0].stale, false)
  assert.deepEqual(before.stale, [])
  assert.equal((await f.view([alpha], {staleAfterDays: 19})).stale.length, 1)
  f.at(25 * DAY_MS)
  const at = await f.view([alpha])
  assert.equal(at.active[0].daysUnused, 20)
  assert.equal(at.active[0].stale, true)
  assert.deepEqual(at.stale, at.active)
  assert.equal((await f.view([alpha], {staleAfterDays: 21})).stale.length, 0)
})

test('snooze suppresses reminders until the exact expiry without recording use', async () => {
  const f = fixture()
  await f.recordUse('alpha')
  f.at(20 * DAY_MS)
  await f.snoozeReminder('Alpha')
  assert.equal(f.data.alpha.snoozedUntil, 40 * DAY_MS)
  f.at(40 * DAY_MS - 1)
  assert.equal((await f.view([alpha])).active[0].stale, false)
  f.at(40 * DAY_MS)
  const {stale} = await f.view([alpha])
  assert.equal(stale[0].daysUnused, 40)
  assert.equal(stale[0].lastUsedAt, 0)
  for (const days of [1, 365]) {
    await f.snoozeReminder('alpha', days)
    assert.equal(f.data.alpha.snoozedUntil, (40 + days) * DAY_MS)
  }
})

test('staged and discarded skills save tokens and stay out of stale and active results', async () => {
  const f = fixture()
  await f.syncDiscovered(skills)
  f.at(DAY_MS)
  await f.setState('BETA', 'staged')
  await f.setState('gamma', 'discarded')
  const saved = structuredClone(f.data)
  f.at(100 * DAY_MS)
  await f.syncDiscovered([gamma, beta])
  assert.deepEqual(f.data, saved)
  const view = await f.view(skills)
  assert.equal(view.total, 3)
  assert.deepEqual(view.stale, view.active)
  assert.equal(view.active[0].name, 'Alpha')
  assert.equal(view.staged[0].stale, false)
  assert.equal(view.discarded[0].stale, false)
  assert.equal(view.discarded[0].updatedAt, DAY_MS)
  assert.equal(view.estimatedActiveTokens, estimateSkillTokens(alpha))
  assert.equal(view.estimatedSavedTokens, estimateSkillTokens(beta) + estimateSkillTokens(gamma))
  assert.deepEqual(await f.filterActive(skills), [alpha])
  await f.setState('gamma', 'active')
  assert.deepEqual(await f.filterActive(skills), [alpha, gamma])
  assert.equal(f.data.gamma.firstSeenAt, 0)
})

test('estimates weight CJK more than ASCII, include optional body and ignore source', () => {
  assert.equal(estimateSkillTokens({}), 0)
  const ascii = estimateSkillTokens(skill('abcd', 'abcd'))
  const cjk = estimateSkillTokens(skill('abcd', '\u4e2d\u6587\u3042\uac00'))
  assert.ok(Number.isInteger(ascii) && ascii > 0)
  assert.ok(Number.isInteger(cjk) && cjk > ascii)
  assert.ok(estimateSkillTokens({...alpha, body: 'longer text'}) > estimateSkillTokens(alpha))
  assert.equal(estimateSkillTokens({...alpha, source: 'x'.repeat(500)}), estimateSkillTokens(alpha))
})

test('recordUse resets idle days, increments count and preserves soft state', async () => {
  const f = fixture()
  await f.recordUse('alpha')
  f.at(30 * DAY_MS)
  assert.equal((await f.view([alpha])).stale.length, 1)
  await f.recordUse('Alpha')
  const {active, stale} = await f.view([alpha])
  assert.equal(active[0].daysUnused, 0)
  assert.equal(active[0].lastUsedAt, 30 * DAY_MS)
  assert.equal(active[0].useCount, 2)
  assert.deepEqual(stale, [])
  await f.setState('alpha', 'discarded')
  f.at(31 * DAY_MS)
  await f.recordUse('alpha')
  assert.equal(f.data.alpha.state, 'discarded')
  assert.equal(f.data.alpha.useCount, 3)
  assert.equal(f.data.alpha.updatedAt, 30 * DAY_MS)
})

test('discovery keeps first spelling and source, supports safe object-key names', async () => {
  const f = fixture({Alpha: {state: 'staged', updatedAt: 0}})
  f.at(DAY_MS)
  const list = [alpha, {...alpha, name: 'alpha', source: '/other'}, skill('constructor')]
  await f.syncDiscovered(list)
  assert.equal(f.data.alpha.firstSeenAt, DAY_MS)
  assert.equal(f.data.alpha.updatedAt, 0)
  const view = await f.view(list)
  assert.equal(view.total, 2)
  assert.equal(view.staged[0].name, 'Alpha')
  assert.equal(view.staged[0].source, alpha.source)
  assert.deepEqual(await f.filterActive(list), [list[2]])
  await f.recordUse('constructor')
  assert.equal(f.data.constructor.useCount, 1)
})

test('bad names, states, day ranges and discovery arguments fail before saving', async () => {
  const f = fixture()
  const bad = error('bad_args')
  assert.throws(() => createSkillLifecycle({}), bad)
  for (const name of ['', '../a', 'a/b', '_a', 'a b', '__proto__', 'x'.repeat(65), null, ['x']]) {
    await assert.rejects(f.recordUse(name), bad)
    await assert.rejects(f.setState(name, 'active'), bad)
    await assert.rejects(f.snoozeReminder(name), bad)
    await assert.rejects(f.filterActive([skill(name)]), bad)
  }
  for (const days of [0, -1, 1.5, 366, Infinity, NaN, '5', null]) {
    await assert.rejects(f.snoozeReminder('alpha', days), bad)
  }
  await assert.rejects(f.setState('alpha', 'deleted'), bad)
  await assert.rejects(f.view(skills, {staleAfterDays: -1}), bad)
  await assert.rejects(f.view(null), bad)
  await assert.rejects(f.syncDiscovered([alpha, {name: 'beta', description: 3}]), bad)
  assert.equal(f.saves, 0)
  await f.recordUse('Z.0-' + '_'.repeat(60))
  assert.equal(f.saves, 1)
})

test('corrupt snapshots block both reads and writes without overwriting data', async () => {
  const row = {state: 'active'}
  for (const snapshot of [
    [], 'invalid', 0, {bad: null}, {'../a': row}, {a: row, A: row},
    {a: {}}, {a: {state: 'unknown'}}, {a: {...row, useCount: -1}},
    {a: {...row, firstSeenAt: '0'}}, {a: {...row, lastUsedAt: NaN}},
    {a: {...row, updatedAt: Infinity}}, {a: {...row, snoozedUntil: -10}}
  ]) {
    const f = fixture(snapshot)
    const corrupt = error('skill_state_corrupt')
    await assert.rejects(f.view(skills), corrupt)
    await assert.rejects(f.filterActive(skills), corrupt)
    await assert.rejects(f.recordUse('alpha'), corrupt)
    await assert.rejects(f.syncDiscovered(skills), corrupt)
    assert.equal(f.saves, 0)
  }
})

test('storage failures are sanitized and a rejected write leaves the queue usable', async () => {
  let data = {alpha: {state: 'staged', useCount: 1}}
  let loads = 0
  let saves = 0
  const api = createSkillLifecycle({
    load() {
      if (++loads === 1) throw new Error('private load detail')
      return data
    },
    async save(next) {
      if (++saves === 1) throw new Error('private save detail')
      data = next
    }
  })
  await assert.rejects(api.filterActive(skills), error('skill_state_error'))
  await assert.rejects(api.recordUse('alpha'), error('skill_state_error'))
  assert.deepEqual(data.alpha, {state: 'staged', useCount: 1})
  await api.recordUse('alpha')
  assert.equal(data.alpha.useCount, 2)
})

test('concurrent reads and writes serialize without losing updates', async () => {
  let data = {}
  const api = createSkillLifecycle({
    now: () => 42,
    async load() {
      const snapshot = structuredClone(data)
      await setImmediate()
      return snapshot
    },
    async save(next) {
      await setImmediate()
      data = structuredClone(next)
    }
  })
  const writes = [
    api.syncDiscovered(skills),
    ...Array.from({length: 25}, () => api.recordUse('alpha')),
    api.setState('alpha', 'staged'),
    api.snoozeReminder('Alpha', 2),
    api.recordUse('beta'),
    ...Array.from({length: 25}, () => api.recordUse('ALPHA'))
  ]
  const read = api.view(skills)
  await Promise.all(writes)
  const view = await read
  assert.equal(view.staged[0].useCount, 50)
  assert.equal(view.staged[0].snoozedUntil, 42 + 2 * DAY_MS)
  assert.equal(data.alpha.useCount, 50)
  assert.equal(data.beta.useCount, 1)
  assert.equal(data.gamma.firstSeenAt, 42)
})

test('module source is ASCII only', async () => {
  const source = await readFile(new URL('./skill-lifecycle.mjs', import.meta.url))
  assert.ok(source.every(byte => byte < 128))
})
