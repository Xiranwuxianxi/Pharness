export const SKILL_STATES = Object.freeze(['active', 'staged', 'discarded'])
export const DEFAULT_STALE_DAYS = 20
export const DAY_MS = 86400000

// Match skills.mjs, including case-insensitive lookup.
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/i
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff01-\uff60]/u
const NUMERIC_FIELDS = new Set(['firstSeenAt', 'lastUsedAt', 'updatedAt', 'snoozedUntil', 'useCount'])
const isCount = value => Number.isSafeInteger(value) && value >= 0
const isName = value => typeof value === 'string' && NAME.test(value)
const isRecord = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

function fail(code) {
  throw Object.assign(new Error(code), {code})
}

// Approximate one token per CJK character or four other code points.
// Source paths and lifecycle metadata are outside the estimate.
export function estimateSkillTokens(skill) {
  let units = 0
  for (const field of ['name', 'description', 'body']) {
    const text = skill?.[field]
    if (typeof text !== 'string') continue
    for (const char of text) units += CJK.test(char) ? 4 : 1
  }
  return Math.ceil(units / 4)
}

function discovered(skills) {
  if (!Array.isArray(skills)) fail('bad_args')
  const unique = new Map()
  for (const skill of skills) {
    if (!isRecord(skill) || !isName(skill.name)) fail('bad_args')
    for (const field of ['description', 'source', 'body']) {
      if (skill[field] !== undefined && typeof skill[field] !== 'string') fail('bad_args')
    }
    const key = skill.name.toLowerCase()
    if (!unique.has(key)) unique.set(key, skill)
  }
  return unique
}

// Storage is a JSON object keyed by skill name. A missing store starts empty.
// Validate the entire snapshot before using or replacing any entry.
function decode(snapshot) {
  const records = new Map()
  if (snapshot == null) return records
  if (!isRecord(snapshot)) fail('skill_state_corrupt')
  for (const [name, row] of Object.entries(snapshot)) {
    const key = name.toLowerCase()
    if (!isName(name) || records.has(key) || !isRecord(row) ||
        !Object.hasOwn(row, 'state') || !SKILL_STATES.includes(row.state)) {
      fail('skill_state_corrupt')
    }
    for (const [field, value] of Object.entries(row)) {
      if (field !== 'state' && (!NUMERIC_FIELDS.has(field) || !isCount(value))) {
        fail('skill_state_corrupt')
      }
    }
    records.set(key, {...row})
  }
  return records
}

function entry(row, time) {
  return {state: 'active', useCount: 0, firstSeenAt: time, ...row}
}

export function createSkillLifecycle(options = {}) {
  if (!isRecord(options)) fail('bad_args')
  const {load, save, now = Date.now} = options
  if (![load, save, now].every(fn => typeof fn === 'function')) fail('bad_args')

  async function read() {
    let snapshot
    try {
      snapshot = await load()
    } catch {
      fail('skill_state_error')
    }
    try {
      return decode(snapshot)
    } catch {
      fail('skill_state_corrupt')
    }
  }

  function clock() {
    let time
    try {
      time = now()
    } catch {
      fail('skill_state_error')
    }
    if (!isCount(time)) fail('skill_state_error')
    return time
  }

  // Queue the full read-modify-save operation per instance. Reads wait for
  // preceding writes, and a rejected operation does not poison the queue.
  let tail = Promise.resolve()
  function enqueue(operation) {
    const result = tail.then(operation)
    tail = result.then(() => {}, () => {})
    return result
  }

  async function persist(records) {
    try {
      await save(Object.fromEntries(records))
    } catch {
      fail('skill_state_error')
    }
  }

  async function update(name, change) {
    if (!isName(name)) fail('bad_args')
    const key = name.toLowerCase()
    return enqueue(async () => {
      const records = await read()
      const time = clock()
      const row = entry(records.get(key), time)
      change(row, time)
      records.set(key, row)
      await persist(records)
      return {...row}
    })
  }

  return {
    async recordUse(name) {
      return update(name, (row, time) => {
        if (!isCount(row.useCount + 1)) fail('skill_state_error')
        row.lastUsedAt = time
        row.useCount++
      })
    },

    async setState(name, state) {
      if (!SKILL_STATES.includes(state)) fail('bad_args')
      return update(name, (row, time) => {
        row.state = state
        row.updatedAt = time
      })
    },

    async snoozeReminder(name, days = DEFAULT_STALE_DAYS) {
      if (!Number.isInteger(days) || days < 1 || days > 365) fail('bad_args')
      return update(name, (row, time) => {
        const until = time + days * DAY_MS
        if (!isCount(until)) fail('skill_state_error')
        row.snoozedUntil = until
      })
    },

    async syncDiscovered(skills) {
      const names = discovered(skills).keys()
      return enqueue(async () => {
        const records = await read()
        const time = clock()
        let changed = false
        for (const key of names) {
          const row = records.get(key)
          if (row?.firstSeenAt !== undefined) continue
          records.set(key, entry(row, time))
          changed = true
        }
        if (changed) await persist(records)
      })
    },

    async filterActive(skills) {
      const items = discovered(skills)
      return enqueue(async () => {
        const records = await read()
        const active = []
        for (const [key, skill] of items) {
          if ((records.get(key)?.state ?? 'active') === 'active') active.push(skill)
        }
        return active
      })
    },

    async view(skills, options = {}) {
      if (!isRecord(options)) fail('bad_args')
      const {staleAfterDays = DEFAULT_STALE_DAYS} = options
      if (!isCount(staleAfterDays)) fail('bad_args')
      const items = discovered(skills)
      return enqueue(async () => {
        const records = await read()
        const time = clock()
        const result = {
          active: [], staged: [], discarded: [], stale: [],
          estimatedActiveTokens: 0, estimatedSavedTokens: 0, total: items.size
        }
        for (const [key, skill] of items) {
          const row = entry(records.get(key), time)
          const since = row.lastUsedAt ?? row.firstSeenAt
          const daysUnused = Math.max(0, Math.floor((time - since) / DAY_MS))
          const stale = row.state === 'active' && daysUnused >= staleAfterDays &&
            !(row.snoozedUntil > time)
          const estimatedTokens = estimateSkillTokens(skill)
          const item = {...skill, ...row, daysUnused, stale, estimatedTokens}
          result[row.state].push(item)
          if (stale) result.stale.push(item)
          if (row.state === 'active') result.estimatedActiveTokens += estimatedTokens
          else result.estimatedSavedTokens += estimatedTokens
        }
        return result
      })
    }
  }
}
