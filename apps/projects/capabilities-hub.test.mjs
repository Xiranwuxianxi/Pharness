import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {
  DEFAULT_HUB_TAB,
  HUB_LAYOUTS,
  HUB_TAB_IDS,
  HUB_TABS,
  MCP_AUTH_KINDS,
  MCP_STATUSES,
  MCP_TRANSPORTS,
  SKILL_STALE_DAYS,
  SKILL_STATES,
  buildMcpViewRows,
  buildSkillBoardModel,
  normalizeHubTab,
  planSkillMove,
  tabLayout
} from './capabilities-hub.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_PATH = join(HERE, 'capabilities-hub.mjs')
const TEST_PATH = join(HERE, 'capabilities-hub.test.mjs')
const ROW_KEYS = ['authKind', 'configured', 'enabled', 'hint', 'name', 'status', 'toolCount', 'transport']
const SECRET_MARKERS = [
  'SECRET_TOKEN_VALUE',
  'super-secret-env',
  'Bearer abc.def.ghi',
  'raw-header-secret',
  'oauth-refresh-secret',
  'plain-password'
]

function assertAsciiFile(path) {
  const text = readFileSync(path, 'utf8')
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    assert.ok(code <= 0x7f, path + ' has non-ASCII at index ' + i)
  }
}

function assertNoSecrets(value) {
  const dumped = JSON.stringify(value)
  for (const marker of SECRET_MARKERS) {
    assert.equal(dumped.includes(marker), false, 'leaked marker: ' + marker)
  }
  const walk = (node, path) => {
    if (Array.isArray(node)) {
      node.forEach((item, i) => walk(item, path + '[' + i + ']'))
      return
    }
    if (!node || typeof node !== 'object') return
    for (const [key, child] of Object.entries(node)) {
      assert.equal(
        /token|secret|password|authorization|bearer|headers?|env|cookie|credential/i.test(key),
        false,
        'secret-like key at ' + path + '.' + key
      )
      walk(child, path + '.' + key)
    }
  }
  walk(value, '$')
}

test('HUB_TABS lists three tabs with distinct layouts catalog, board, and table', () => {
  assert.equal(HUB_TABS.length, 3)
  assert.deepEqual(HUB_TABS.map(tab => tab.id), ['connectors', 'skills', 'mcp'])
  assert.deepEqual(HUB_TABS.map(tab => tab.layout), ['catalog', 'board', 'table'])
  assert.equal(new Set(HUB_TABS.map(tab => tab.layout)).size, 3)
  assert.deepEqual(HUB_TABS[0], {id: 'connectors', layout: 'catalog', labelKey: 'hub.tab.connectors'})
  assert.deepEqual(HUB_TABS[1], {id: 'skills', layout: 'board', labelKey: 'hub.tab.skills'})
  assert.deepEqual(HUB_TABS[2], {id: 'mcp', layout: 'table', labelKey: 'hub.tab.mcp'})
  assert.deepEqual([...HUB_TAB_IDS], ['connectors', 'skills', 'mcp'])
  assert.deepEqual([...HUB_LAYOUTS], ['catalog', 'board', 'table'])
  assert.equal(Object.isFrozen(HUB_TABS), true)
  for (const tab of HUB_TABS) assert.equal(Object.isFrozen(tab), true)
})

test('normalizeHubTab keeps valid ids and defaults invalid or missing values to connectors', () => {
  assert.equal(DEFAULT_HUB_TAB, 'connectors')
  assert.equal(normalizeHubTab('connectors'), 'connectors')
  assert.equal(normalizeHubTab('skills'), 'skills')
  assert.equal(normalizeHubTab('mcp'), 'mcp')
  assert.equal(normalizeHubTab(' Skills '), 'skills')
  assert.equal(normalizeHubTab('MCP'), 'mcp')
  assert.equal(normalizeHubTab(''), 'connectors')
  assert.equal(normalizeHubTab('catalog'), 'connectors')
  assert.equal(normalizeHubTab('unknown'), 'connectors')
  assert.equal(normalizeHubTab(null), 'connectors')
  assert.equal(normalizeHubTab(undefined), 'connectors')
  assert.equal(normalizeHubTab(12), 'connectors')
})

test('tabLayout returns the layout for a tab and falls back with normalizeHubTab', () => {
  assert.equal(tabLayout('connectors'), 'catalog')
  assert.equal(tabLayout('skills'), 'board')
  assert.equal(tabLayout('mcp'), 'table')
  assert.equal(tabLayout('nope'), 'catalog')
  assert.equal(tabLayout(), 'catalog')
})

test('buildMcpViewRows emits only the safe table fields', () => {
  const rows = buildMcpViewRows([
    {name: 'local-fs', transport: 'stdio', command: 'node', enabled: true}
  ])
  assert.equal(rows.length, 1)
  assert.deepEqual(Object.keys(rows[0]).sort(), ROW_KEYS)
  assert.equal(rows[0].name, 'local-fs')
  assert.equal(rows[0].transport, 'stdio')
  assert.equal(rows[0].enabled, true)
  assert.equal(rows[0].status, 'untested')
  assert.equal(rows[0].toolCount, 0)
  assert.equal(rows[0].configured, true)
})

test('buildMcpViewRows strips tokens, env values, bearer strings, headers, and secrets', () => {
  const servers = [
    {
      name: 'stdio-secret',
      transport: 'stdio',
      command: 'node',
      enabled: true,
      token: 'SECRET_TOKEN_VALUE',
      env: {API_KEY: 'super-secret-env'},
      headers: {Authorization: 'Bearer abc.def.ghi', 'X-Secret': 'raw-header-secret'},
      bearer: 'Bearer abc.def.ghi',
      password: 'plain-password',
      secret: 'oauth-refresh-secret'
    },
    {
      name: 'http-secret',
      transport: 'http',
      url: 'https://example.com/mcp',
      enabled: true,
      token: 'SECRET_TOKEN_VALUE',
      authorization: 'Bearer abc.def.ghi',
      refreshToken: 'oauth-refresh-secret'
    }
  ]
  const rows = buildMcpViewRows(servers, {
    'stdio-secret': {ok: true, toolCount: 2, token: 'SECRET_TOKEN_VALUE'},
    'http-secret': {status: 'connected', tools: ['a'], headers: {Authorization: 'Bearer abc.def.ghi'}}
  })
  assert.equal(rows.length, 2)
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), ROW_KEYS)
  assertNoSecrets(rows)
  assert.equal(rows[0].authKind, 'env')
  assert.equal(rows[1].authKind, 'bearer')
  assert.equal(rows[1].transport, 'streamable-http')
})

test('buildMcpViewRows maps stdio and streamable-http honestly, including store http alias', () => {
  const rows = buildMcpViewRows([
    {name: 'stdio-one', transport: 'stdio', command: 'npx', enabled: true},
    {name: 'http-one', transport: 'streamable-http', url: 'https://mcp.example.com/rpc', enabled: true},
    {name: 'http-alias', transport: 'http', url: 'https://mcp.example.com/v2', enabled: true},
    {name: 'url-only', url: 'https://mcp.example.com/v3', enabled: true}
  ])
  assert.deepEqual(rows.map(row => row.transport), ['stdio', 'streamable-http', 'streamable-http', 'streamable-http'])
  for (const row of rows) assert.equal(MCP_TRANSPORTS.includes(row.transport), true)
  assert.equal(rows[0].configured, true)
  assert.equal(rows[1].configured, true)
})

test('buildMcpViewRows reports disabled, untested, connected, error, and auth_expired', () => {
  const servers = [
    {name: 'off', transport: 'stdio', command: 'node', enabled: false},
    {name: 'fresh', transport: 'stdio', command: 'node', enabled: true},
    {name: 'up', transport: 'streamable-http', url: 'https://mcp.example.com/a', enabled: true},
    {name: 'down', transport: 'stdio', command: 'node', enabled: true},
    {name: 'expired', transport: 'http', url: 'https://mcp.example.com/b', enabled: true, hasToken: true},
    {name: 'noconfig', transport: 'stdio', enabled: true}
  ]
  const probeMap = {
    off: {ok: true, status: 'connected', toolCount: 9},
    up: {ok: true, count: 4},
    down: {ok: false, code: 'mcp_failed'},
    expired: {ok: false, code: 'oauth_expired'}
  }
  const rows = buildMcpViewRows(servers, probeMap)
  const byName = Object.fromEntries(rows.map(row => [row.name, row]))
  assert.equal(byName.off.status, 'disabled')
  assert.equal(byName.off.toolCount, 9)
  assert.equal(byName.fresh.status, 'untested')
  assert.equal(byName.up.status, 'connected')
  assert.equal(byName.up.toolCount, 4)
  assert.equal(byName.down.status, 'error')
  assert.equal(byName.expired.status, 'auth_expired')
  assert.equal(byName.expired.authKind, 'bearer')
  assert.equal(byName.noconfig.status, 'error')
  assert.equal(byName.noconfig.configured, false)
  assert.equal(byName.noconfig.hint, 'missing_config')
  for (const row of rows) {
    assert.equal(MCP_STATUSES.includes(row.status), true)
    assert.equal(MCP_AUTH_KINDS.includes(row.authKind), true)
  }
})

test('buildMcpViewRows ignores invalid servers, duplicate names, and a missing probeMap', () => {
  const rows = buildMcpViewRows([
    null,
    {name: 'Bad Name', transport: 'stdio', command: 'node', enabled: true},
    {name: 'keep-me', transport: 'stdio', command: 'node', enabled: true},
    {name: 'keep-me', transport: 'http', url: 'https://example.com/mcp', enabled: true}
  ])
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'keep-me')
  assert.equal(rows[0].status, 'untested')
  assert.deepEqual(buildMcpViewRows(null), [])
  assert.deepEqual(buildMcpViewRows(undefined, undefined), [])
})

test('buildSkillBoardModel builds active, staged, and discarded columns', () => {
  const model = buildSkillBoardModel({
    active: [{name: 'alpha', tokens: 40, unusedDays: 2, description: 'Active skill'}],
    staged: [{name: 'beta', tokens: 15, unusedDays: 1}],
    discarded: ['gamma']
  })
  assert.deepEqual(model.columns.map(col => col.id), ['active', 'staged', 'discarded'])
  assert.deepEqual(model.columns[0].items.map(item => item.name), ['alpha'])
  assert.deepEqual(model.columns[1].items.map(item => item.name), ['beta'])
  assert.deepEqual(model.columns[2].items.map(item => item.name), ['gamma'])
  assert.equal(model.estimatedActiveTokens, 40)
  assert.equal(model.estimatedSavedTokens, 15 + model.columns[2].items[0].tokens)
  assert.equal(SKILL_STATES.includes(model.columns[0].id), true)
})

test('buildSkillBoardModel hides staleBanner when no skill is stale', () => {
  const model = buildSkillBoardModel({
    active: [{name: 'fresh', tokens: 10, unusedDays: 19}],
    staged: [{name: 'waiting', tokens: 8, unusedDays: 3}],
    discarded: [{name: 'old-gone', tokens: 5, unusedDays: 90}]
  })
  assert.equal(model.staleBanner.show, false)
  assert.equal(model.staleBanner.count, 0)
  assert.equal(model.staleBanner.daysThreshold, 20)
  assert.deepEqual(model.staleBanner.names, [])
  assert.equal(SKILL_STALE_DAYS, 20)
})

test('buildSkillBoardModel shows staleBanner with count and names when stale skills exist', () => {
  const model = buildSkillBoardModel({
    active: [
      {name: 'fresh', tokens: 10, unusedDays: 1},
      {name: 'dusty', tokens: 12, unusedDays: 20}
    ],
    staged: [{name: 'parked', tokens: 7, unusedDays: 45}],
    discarded: []
  })
  assert.equal(model.staleBanner.show, true)
  assert.equal(model.staleBanner.count, 2)
  assert.equal(model.staleBanner.daysThreshold, 20)
  assert.deepEqual(model.staleBanner.names, ['dusty', 'parked'])
})

test('buildSkillBoardModel accepts an explicit stale list and items-with-state input', () => {
  const model = buildSkillBoardModel({
    items: [
      {name: 'one', state: 'active', tokens: 11, unusedDays: 0},
      {name: 'two', state: 'staged', tokens: 6, unusedDays: 0},
      {name: 'bad name', state: 'active', tokens: 99}
    ],
    stale: ['one', 'missing', {name: 'two'}]
  })
  assert.deepEqual(model.columns[0].items.map(item => item.name), ['one'])
  assert.deepEqual(model.columns[1].items.map(item => item.name), ['two'])
  assert.equal(model.staleBanner.show, true)
  assert.equal(model.staleBanner.count, 2)
  assert.deepEqual(model.staleBanner.names, ['one', 'two'])
  assert.equal(model.estimatedActiveTokens, 11)
  assert.equal(model.estimatedSavedTokens, 6)
})

test('buildSkillBoardModel returns empty columns for missing lifecycle input', () => {
  const model = buildSkillBoardModel(null)
  assert.deepEqual(model.columns.map(col => col.id), ['active', 'staged', 'discarded'])
  assert.deepEqual(model.columns.map(col => col.items), [[], [], []])
  assert.equal(model.staleBanner.show, false)
  assert.equal(model.estimatedActiveTokens, 0)
  assert.equal(model.estimatedSavedTokens, 0)
})

test('planSkillMove allows transitions across active, staged, and discarded', () => {
  const pairs = [
    ['active', 'staged'],
    ['active', 'discarded'],
    ['staged', 'active'],
    ['staged', 'discarded'],
    ['discarded', 'active'],
    ['discarded', 'staged']
  ]
  for (const [from, to] of pairs) {
    const plan = planSkillMove({name: 'alpha-skill', from, to})
    assert.deepEqual(plan, {ok: true, changed: true, name: 'alpha-skill', from, to, code: 'ok'})
  }
})

test('planSkillMove is a no-op when from equals to', () => {
  for (const state of SKILL_STATES) {
    const plan = planSkillMove({name: 'alpha-skill', from: state, to: state})
    assert.deepEqual(plan, {ok: true, changed: false, name: 'alpha-skill', from: state, to: state, code: 'noop'})
  }
})

test('planSkillMove rejects invalid states', () => {
  const plan = planSkillMove({name: 'alpha-skill', from: 'active', to: 'archived'})
  assert.equal(plan.ok, false)
  assert.equal(plan.changed, false)
  assert.equal(plan.code, 'invalid_state')
  const missing = planSkillMove({name: 'alpha-skill', from: 'active'})
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'invalid_state')
  const unknownFrom = planSkillMove({name: 'alpha-skill', from: 'inbox', to: 'active'})
  assert.equal(unknownFrom.code, 'invalid_state')
})

test('planSkillMove rejects invalid skill names', () => {
  for (const name of ['', 'Bad Name', '../escape', 'a'.repeat(65), null, 12]) {
    const plan = planSkillMove({name, from: 'active', to: 'staged'})
    assert.equal(plan.ok, false)
    assert.equal(plan.changed, false)
    assert.equal(plan.code, 'invalid_name')
  }
  const empty = planSkillMove()
  assert.equal(empty.ok, false)
  assert.equal(empty.code, 'invalid_name')
})

test('capabilities hub module and tests contain only ASCII', () => {
  assertAsciiFile(MODULE_PATH)
  assertAsciiFile(TEST_PATH)
  const exported = [
    HUB_TABS, HUB_TAB_IDS, HUB_LAYOUTS, MCP_TRANSPORTS, MCP_STATUSES, MCP_AUTH_KINDS, SKILL_STATES
  ]
  assertNoSecrets(exported)
  const sample = {
    tabs: HUB_TABS,
    rows: buildMcpViewRows([{name: 'ascii-row', transport: 'stdio', command: 'node', enabled: true}]),
    board: buildSkillBoardModel({active: ['ascii-skill'], staged: [], discarded: []}),
    move: planSkillMove({name: 'ascii-skill', from: 'active', to: 'staged'})
  }
  const dumped = JSON.stringify(sample)
  for (let i = 0; i < dumped.length; i++) {
    assert.ok(dumped.charCodeAt(i) <= 0x7f)
  }
})
