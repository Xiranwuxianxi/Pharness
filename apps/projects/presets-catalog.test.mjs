import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {REMOTE_PRESETS} from './remote-presets.mjs'
import {inspectStdioConnector} from './connectors-local.mjs'
import {connectorBySlug} from './connectors.mjs'
import {buildPresetsCatalog, filterPresetsCatalog} from './presets-catalog.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE_PATH = join(HERE, 'presets-catalog.mjs')

const SECRET_MARKERS = [
  'SECRET_TOKEN_VALUE',
  'super-secret-env',
  'Bearer abc.def.ghi',
  'plain-password',
  'oauth-refresh-secret'
]

function assertSummaryMatches(catalog) {
  assert.equal(catalog.summary.remoteTotal, catalog.remote.length)
  assert.equal(catalog.summary.localTotal, catalog.local.length)
  assert.equal(catalog.summary.remoteVerified, catalog.remote.filter(row => row.verified === true).length)
  assert.equal(catalog.summary.localAvailable, catalog.local.filter(row => row.available === true).length)
  assert.equal(
    catalog.summary.configuredCount,
    [...catalog.remote, ...catalog.local].filter(row => row.configured === true).length
  )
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
        /^(?:token|tokens|access[_-]?token|refresh[_-]?token|id[_-]?token|tokenHint|tokenEnv|secret|secrets|password|passwd|authorization|bearer|api[_-]?key|apikey|headers?|env|cookie|credential|credentials)$/i.test(key),
        false,
        'secret-like key at ' + path + '.' + key
      )
      walk(child, path + '.' + key)
    }
  }
  walk(value, '$')
}

function sampleLocalResults() {
  const slack = inspectStdioConnector(connectorBySlug('slack'), {
    env: {PATH: '/usr/bin'},
    platform: 'linux',
    isFile: filePath => filePath === '/usr/bin/npx'
  })
  const github = inspectStdioConnector(connectorBySlug('github'), {
    env: {PATH: '/usr/bin'},
    platform: 'linux',
    localBinDirs: ['/work/node_modules/.bin'],
    isFile: filePath => filePath === '/usr/bin/npx' || filePath === '/work/node_modules/.bin/mcp-server-github'
  })
  const voice = inspectStdioConnector(connectorBySlug('agentvoice'), {
    env: {PATH: '/opt/bin'},
    platform: 'linux',
    isFile: () => false
  })
  return [slack, github, voice]
}

test('default remote presets keep verified:false and empty honest endpoints', () => {
  const catalog = buildPresetsCatalog()
  assert.equal(REMOTE_PRESETS.length, 13)
  assert.equal(catalog.remote.length, 13)
  assert.deepEqual(catalog.remote.map(row => row.id), REMOTE_PRESETS.map(preset => preset.slug))
  for (const row of catalog.remote) {
    const source = REMOTE_PRESETS.find(preset => preset.slug === row.id)
    assert.ok(source, row.id)
    assert.equal(row.verified, false, row.id)
    assert.equal(source.verified, false, row.id)
    assert.equal(row.endpoint, '', row.id)
    assert.equal(source.endpoint, '', row.id)
    assert.equal(row.docsUrl, source.docsUrl, row.id)
    assert.equal(row.availability, 'unverified', row.id)
    assert.equal(row.group, 'remote', row.id)
    assert.equal(row.configured, false, row.id)
    assert.ok(row.name.length > 0, row.id)
  }
  assert.equal(catalog.summary.remoteTotal, 13)
  assert.equal(catalog.summary.remoteVerified, 0)
  assertSummaryMatches(catalog)
})

test('custom presets never fabricate endpoints or verified:true', () => {
  const catalog = buildPresetsCatalog({
    presets: [
      {slug: 'notion', verified: false, endpoint: '', docsUrl: 'https://developers.notion.com/docs/mcp'},
      {slug: 'linear', verified: true, endpoint: ''},
      {slug: 'figma', docsUrl: 'https://www.figma.com/developers/api'}
    ]
  })
  assert.equal(catalog.remote.length, 3)
  for (const row of catalog.remote) {
    assert.equal(row.verified, false, row.id)
    assert.equal(row.endpoint, '', row.id)
    if (row.docsUrl) assert.notEqual(row.endpoint, row.docsUrl)
  }
  assert.equal(catalog.remote[0].docsUrl, 'https://developers.notion.com/docs/mcp')
  assert.equal(catalog.remote[2].docsUrl, 'https://www.figma.com/developers/api')
  assertSummaryMatches(catalog)
})

test('localResults merge cleanly without spawning downloads', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  assert.equal(source.includes('child_process'), false)
  assert.equal(source.includes('spawn('), false)
  assert.equal(source.includes('execFile'), false)
  assert.equal(/\bnpx\b/.test(source), false)
  assert.equal(source.includes('inspectStdioConnector'), false)

  const localResults = sampleLocalResults()
  const catalog = buildPresetsCatalog({localResults})
  assert.equal(catalog.local.length, 3)
  assert.deepEqual(catalog.local.map(row => row.id), ['slack', 'github', 'agentvoice'])

  const slack = catalog.local.find(row => row.id === 'slack')
  const github = catalog.local.find(row => row.id === 'github')
  const voice = catalog.local.find(row => row.id === 'agentvoice')

  assert.equal(slack.hintCode, 'may_download')
  assert.equal(slack.available, false)
  assert.equal(slack.needsDownload, true)
  assert.equal(slack.availability, 'may_download')
  assert.equal(slack.group, 'local')
  assert.equal(slack.verified, false)

  assert.equal(github.hintCode, 'ready')
  assert.equal(github.available, true)
  assert.equal(github.needsDownload, false)
  assert.equal(github.availability, 'ready')

  assert.equal(voice.hintCode, 'missing_launcher')
  assert.equal(voice.available, false)
  assert.equal(voice.availability, 'missing_launcher')

  assert.equal(catalog.summary.localTotal, 3)
  assert.equal(catalog.summary.localAvailable, 1)
  assertSummaryMatches(catalog)
})

test('configuredIds marks configured accurately', () => {
  const localResults = sampleLocalResults()
  const catalog = buildPresetsCatalog({
    localResults,
    configuredIds: ['notion', 'github', 'missing-id', 12, null]
  })
  assert.equal(catalog.remote.find(row => row.id === 'notion').configured, true)
  assert.equal(catalog.remote.find(row => row.id === 'linear').configured, false)
  assert.equal(catalog.local.find(row => row.id === 'github').configured, true)
  assert.equal(catalog.local.find(row => row.id === 'slack').configured, false)
  assert.equal(catalog.summary.configuredCount, 2)
  assertSummaryMatches(catalog)

  const none = buildPresetsCatalog({localResults, configuredIds: []})
  assert.equal(none.remote.every(row => row.configured === false), true)
  assert.equal(none.local.every(row => row.configured === false), true)
  assert.equal(none.summary.configuredCount, 0)
})

test('secret token and env fields are stripped from returned rows', () => {
  const catalog = buildPresetsCatalog({
    presets: [{
      slug: 'notion',
      verified: false,
      endpoint: '',
      docsUrl: 'https://developers.notion.com/docs/mcp',
      token: 'SECRET_TOKEN_VALUE',
      tokenHint: 'SECRET_TOKEN_VALUE',
      secret: 'oauth-refresh-secret',
      password: 'plain-password',
      env: {NOTION_TOKEN: 'super-secret-env'},
      authorization: 'Bearer abc.def.ghi',
      headers: {Authorization: 'Bearer abc.def.ghi'}
    }],
    localResults: [{
      slug: 'slack',
      transport: 'stdio',
      launcher: 'npx',
      launcherFound: true,
      resolvedLauncher: '/usr/bin/npx',
      packageName: '@modelcontextprotocol/server-slack',
      needsDownload: true,
      hintCode: 'may_download',
      token: 'SECRET_TOKEN_VALUE',
      env: {SLACK_BOT_TOKEN: 'super-secret-env'},
      secret: 'oauth-refresh-secret'
    }],
    configuredIds: ['notion']
  })
  assertNoSecrets(catalog)
  assert.equal(catalog.remote[0].id, 'notion')
  assert.equal(catalog.local[0].id, 'slack')
  assert.equal(JSON.stringify(catalog).includes('SECRET_TOKEN_VALUE'), false)
  assert.equal(JSON.stringify(catalog).includes('super-secret-env'), false)
})

test('filterPresetsCatalog handles query, group, onlyConfigured, and invalid inputs', () => {
  const catalog = buildPresetsCatalog({
    localResults: sampleLocalResults(),
    configuredIds: ['notion', 'github']
  })

  const byQuery = filterPresetsCatalog(catalog, {query: 'NOTION'})
  assert.equal(byQuery.remote.length, 1)
  assert.equal(byQuery.remote[0].id, 'notion')
  assert.equal(byQuery.local.length, 0)
  assertSummaryMatches(byQuery)

  const byName = filterPresetsCatalog(catalog, {query: 'github'})
  assert.equal(byName.local.length, 1)
  assert.equal(byName.local[0].id, 'github')
  assertSummaryMatches(byName)

  const byGroupRemote = filterPresetsCatalog(catalog, {group: 'remote'})
  assert.equal(byGroupRemote.remote.length, 13)
  assert.equal(byGroupRemote.local.length, 0)
  assertSummaryMatches(byGroupRemote)

  const byGroupLocal = filterPresetsCatalog(catalog, {group: 'local'})
  assert.equal(byGroupLocal.remote.length, 0)
  assert.equal(byGroupLocal.local.length, 3)
  assertSummaryMatches(byGroupLocal)

  const byCategory = filterPresetsCatalog(catalog, {group: 'docs'})
  assert.ok(byCategory.remote.every(row => row.category === 'docs'))
  assert.ok(byCategory.remote.some(row => row.id === 'notion'))
  assert.equal(byCategory.local.length, 0)
  assertSummaryMatches(byCategory)

  const configuredOnly = filterPresetsCatalog(catalog, {onlyConfigured: true})
  assert.deepEqual(configuredOnly.remote.map(row => row.id), ['notion'])
  assert.deepEqual(configuredOnly.local.map(row => row.id), ['github'])
  assert.equal(configuredOnly.summary.configuredCount, 2)
  assertSummaryMatches(configuredOnly)

  const combined = filterPresetsCatalog(catalog, {query: 'git', group: 'local', onlyConfigured: true})
  assert.equal(combined.remote.length, 0)
  assert.deepEqual(combined.local.map(row => row.id), ['github'])
  assertSummaryMatches(combined)

  const invalid = filterPresetsCatalog(catalog, {
    query: {text: 'notion'},
    group: 12,
    onlyConfigured: 'yes'
  })
  assert.equal(invalid.remote.length, 13)
  assert.equal(invalid.local.length, 3)
  assertSummaryMatches(invalid)

  const numericQuery = filterPresetsCatalog(catalog, {query: 0})
  assertSummaryMatches(numericQuery)

  const empty = filterPresetsCatalog(null, {query: 'notion'})
  assert.deepEqual(empty, {
    remote: [],
    local: [],
    summary: {remoteTotal: 0, remoteVerified: 0, localTotal: 0, localAvailable: 0, configuredCount: 0}
  })

  const missingLists = filterPresetsCatalog({}, {query: undefined, group: undefined})
  assert.equal(missingLists.remote.length, 0)
  assert.equal(missingLists.local.length, 0)
  assertSummaryMatches(missingLists)
})

test('summary counts always match returned arrays', () => {
  const built = buildPresetsCatalog({
    localResults: sampleLocalResults(),
    configuredIds: ['arxiv', 'slack']
  })
  assertSummaryMatches(built)

  const filtered = filterPresetsCatalog(built, {query: 'a', group: 'all'})
  assertSummaryMatches(filtered)

  const none = filterPresetsCatalog(built, {query: 'zzzz-no-match'})
  assert.equal(none.remote.length, 0)
  assert.equal(none.local.length, 0)
  assert.deepEqual(none.summary, {
    remoteTotal: 0,
    remoteVerified: 0,
    localTotal: 0,
    localAvailable: 0,
    configuredCount: 0
  })

  const omittedLocal = buildPresetsCatalog({presets: REMOTE_PRESETS})
  assert.equal(omittedLocal.local.length, 0)
  assertSummaryMatches(omittedLocal)

  const badInputs = buildPresetsCatalog({
    presets: 'nope',
    localResults: {slug: 'slack'},
    configuredIds: 'notion'
  })
  assert.equal(badInputs.remote.length, 0)
  assert.equal(badInputs.local.length, 0)
  assertSummaryMatches(badInputs)
})
