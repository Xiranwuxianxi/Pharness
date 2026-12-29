import test from 'node:test'
import assert from 'node:assert/strict'
import {chmodSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {connectorBySlug} from './connectors.mjs'
import {
  VALID_HINT_CODES,
  detectAutoDownload,
  inspectStdioConnector,
  stripAutoDownloadArgs,
} from './connectors-local.mjs'

function makeFileSet(paths) {
  const set = new Set(paths)
  return p => set.has(p)
}

test('detectAutoDownload: npx -y and --yes extract package names', () => {
  assert.deepEqual(
    detectAutoDownload('npx', ['-y', '@modelcontextprotocol/server-slack']),
    {usesAutoDownload: true, flag: '-y', packageName: '@modelcontextprotocol/server-slack'},
  )
  assert.deepEqual(
    detectAutoDownload('npx.cmd', ['--yes', '@modelcontextprotocol/server-github']),
    {usesAutoDownload: true, flag: '--yes', packageName: '@modelcontextprotocol/server-github'},
  )
  assert.deepEqual(
    detectAutoDownload('C:\\Program Files\\nodejs\\npx.cmd', ['--yes=true', '-p', '@scope/pkg', 'bin']),
    {usesAutoDownload: true, flag: '--yes=true', packageName: '@scope/pkg'},
  )
  assert.deepEqual(
    detectAutoDownload('npx', ['--package=@scope/server', '-y']),
    {usesAutoDownload: true, flag: '-y', packageName: '@scope/server'},
  )
  assert.deepEqual(
    detectAutoDownload('npx', ['--yes=false', '@modelcontextprotocol/server-slack']),
    {usesAutoDownload: false, flag: null, packageName: '@modelcontextprotocol/server-slack'},
  )
  assert.deepEqual(
    detectAutoDownload('npx', ['@modelcontextprotocol/server-slack']),
    {usesAutoDownload: false, flag: null, packageName: '@modelcontextprotocol/server-slack'},
  )
  assert.deepEqual(
    detectAutoDownload('npx', ['my-pkg', '--', '-y']),
    {usesAutoDownload: false, flag: null, packageName: 'my-pkg'},
  )
})

test('detectAutoDownload: bunx, uvx, and deno remote URLs', () => {
  assert.deepEqual(
    detectAutoDownload('bunx', ['@modelcontextprotocol/server-slack']),
    {usesAutoDownload: true, flag: 'bunx', packageName: '@modelcontextprotocol/server-slack'},
  )
  assert.deepEqual(
    detectAutoDownload('bunx', ['--bun', 'some-mcp']),
    {usesAutoDownload: true, flag: 'bunx', packageName: 'some-mcp'},
  )
  assert.deepEqual(
    detectAutoDownload('uvx', ['mcp-server-sqlite']),
    {usesAutoDownload: true, flag: 'uvx', packageName: 'mcp-server-sqlite'},
  )
  assert.deepEqual(
    detectAutoDownload('uvx', ['--from', 'my-pkg', 'my-bin']),
    {usesAutoDownload: true, flag: 'uvx', packageName: 'my-pkg'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '-A', 'https://example.com/server.ts']),
    {usesAutoDownload: true, flag: 'https://', packageName: 'https://example.com/server.ts'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--allow-net', 'jsr:@scope/mcp']),
    {usesAutoDownload: true, flag: 'jsr:', packageName: 'jsr:@scope/mcp'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', 'npm:@modelcontextprotocol/server-github']),
    {usesAutoDownload: true, flag: 'npm:', packageName: 'npm:@modelcontextprotocol/server-github'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--allow-net', './local-server.ts']),
    {usesAutoDownload: false, flag: null, packageName: null},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--', 'https://example.com/arg-not-module']),
    {usesAutoDownload: false, flag: null, packageName: null},
  )
})

test('detectAutoDownload: deno --reload and --check are boolean flags, not value flags', () => {
  assert.deepEqual(
    detectAutoDownload('deno', ['--reload', 'https://example.com/server.ts']),
    {usesAutoDownload: true, flag: 'https://', packageName: 'https://example.com/server.ts'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--check', 'jsr:@scope/mcp']),
    {usesAutoDownload: true, flag: 'jsr:', packageName: 'jsr:@scope/mcp'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--config=deno.json', 'https://example.com/server.ts']),
    {usesAutoDownload: true, flag: 'https://', packageName: 'https://example.com/server.ts'},
  )
  assert.deepEqual(
    detectAutoDownload('deno', ['run', '--config', 'deno.json', 'npm:@scope/pkg']),
    {usesAutoDownload: true, flag: 'npm:', packageName: 'npm:@scope/pkg'},
  )
})

test('detectAutoDownload: node and local binaries do not auto-download', () => {
  assert.deepEqual(
    detectAutoDownload('node', ['/opt/mcp/server.mjs']),
    {usesAutoDownload: false, flag: null, packageName: null},
  )
  assert.deepEqual(
    detectAutoDownload('av.cmd', ['mcp']),
    {usesAutoDownload: false, flag: null, packageName: null},
  )
  assert.deepEqual(
    detectAutoDownload('python3', ['-m', 'mcp_server']),
    {usesAutoDownload: false, flag: null, packageName: null},
  )
})

test('stripAutoDownloadArgs: removes -y/--yes for npx without mutating input', () => {
  const input = ['-y', '@modelcontextprotocol/server-slack']
  const snapshot = [...input]
  const stripped = stripAutoDownloadArgs('npx', input)
  assert.deepEqual(stripped, ['@modelcontextprotocol/server-slack'])
  assert.deepEqual(input, snapshot)
  assert.notEqual(stripped, input)

  assert.deepEqual(
    stripAutoDownloadArgs('npx.cmd', ['--yes', '-p', '@scope/pkg', '-y', 'bin', '-y']),
    ['-p', '@scope/pkg', 'bin', '-y'],
  )
  assert.deepEqual(
    stripAutoDownloadArgs('npx', ['--yes=true', '--', '-y', 'arg']),
    ['--', '-y', 'arg'],
  )

  const other = ['-y', 'flag']
  const otherCopy = stripAutoDownloadArgs('node', other)
  assert.deepEqual(otherCopy, ['-y', 'flag'])
  assert.notEqual(otherCopy, other)
})

test('inspectStdioConnector: npx -y Slack and GitHub catalog entries report may_download until local bin exists', () => {
  const slack = connectorBySlug('slack')
  const github = connectorBySlug('github')
  assert.ok(slack && github)

  const resSlack = inspectStdioConnector(slack, {
    env: {PATH: '/usr/bin'},
    platform: 'linux',
    isFile: makeFileSet(['/usr/bin/npx']),
  })
  assert.deepEqual(resSlack, {
    slug: 'slack',
    transport: 'stdio',
    launcher: 'npx',
    launcherFound: true,
    resolvedLauncher: '/usr/bin/npx',
    usesAutoDownload: true,
    packageName: '@modelcontextprotocol/server-slack',
    needsDownload: true,
    hintCode: 'may_download',
  })

  const resGithubLocal = inspectStdioConnector(github, {
    env: {PATH: '/usr/bin'},
    platform: 'linux',
    localBinDirs: ['/work/node_modules/.bin'],
    isFile: makeFileSet(['/usr/bin/npx', '/work/node_modules/.bin/mcp-server-github']),
  })
  assert.deepEqual(resGithubLocal, {
    slug: 'github',
    transport: 'stdio',
    launcher: 'npx',
    launcherFound: true,
    resolvedLauncher: '/usr/bin/npx',
    usesAutoDownload: true,
    packageName: '@modelcontextprotocol/server-github',
    needsDownload: false,
    hintCode: 'ready',
  })

  const resSlackDirectBin = inspectStdioConnector(slack, {
    env: {PATH: 'C:\\nodejs', PATHEXT: '.CMD;.EXE'},
    platform: 'win32',
    localBinDirs: ['C:\\proj\\node_modules\\.bin'],
    isFile: makeFileSet(['C:\\nodejs\\npx.CMD', 'C:\\proj\\node_modules\\.bin\\server-slack.cmd']),
  })
  assert.equal(resSlackDirectBin.launcherFound, true)
  assert.equal(resSlackDirectBin.resolvedLauncher, 'C:\\nodejs\\npx.CMD')
  assert.equal(resSlackDirectBin.needsDownload, false)
  assert.equal(resSlackDirectBin.hintCode, 'ready')

  const resGithubGlobalBin = inspectStdioConnector(github, {
    env: {PATH: '/usr/local/bin'},
    platform: 'linux',
    isFile: makeFileSet(['/usr/local/bin/npx', '/usr/local/bin/mcp-server-github']),
  })
  assert.equal(resGithubGlobalBin.needsDownload, false)
  assert.equal(resGithubGlobalBin.hintCode, 'ready')
})

test('inspectStdioConnector: local agentvoice (av.cmd) respects win32 PATHEXT and missing launcher', () => {
  const av = connectorBySlug('agentvoice')
  assert.ok(av)

  const found = inspectStdioConnector(av, {
    env: {Path: 'C:\\Tools\\AgentVoice', PATHEXT: '.EXE;.CMD'},
    platform: 'win32',
    isFile: makeFileSet(['C:\\Tools\\AgentVoice\\av.cmd']),
  })
  assert.deepEqual(found, {
    slug: 'agentvoice',
    transport: 'stdio',
    launcher: 'av.cmd',
    launcherFound: true,
    resolvedLauncher: 'C:\\Tools\\AgentVoice\\av.cmd',
    usesAutoDownload: false,
    packageName: null,
    needsDownload: false,
    hintCode: 'ready',
  })

  const missing = inspectStdioConnector(av, {
    env: {PATH: 'C:\\Windows\\System32', PATHEXT: '.EXE;.CMD'},
    platform: 'win32',
    isFile: makeFileSet([]),
  })
  assert.deepEqual(missing, {
    slug: 'agentvoice',
    transport: 'stdio',
    launcher: 'av.cmd',
    launcherFound: false,
    resolvedLauncher: null,
    usesAutoDownload: false,
    packageName: null,
    needsDownload: false,
    hintCode: 'missing_launcher',
  })
})

test('inspectStdioConnector: direct node script and missing launcher', () => {
  const entry = {
    slug: 'local-node',
    transport: 'stdio',
    command: 'node',
    args: ['/opt/my-mcp/index.mjs'],
  }
  const ok = inspectStdioConnector(entry, {
    env: {PATH: '/usr/local/bin'},
    platform: 'linux',
    isFile: makeFileSet(['/usr/local/bin/node']),
  })
  assert.deepEqual(ok, {
    slug: 'local-node',
    transport: 'stdio',
    launcher: 'node',
    launcherFound: true,
    resolvedLauncher: '/usr/local/bin/node',
    usesAutoDownload: false,
    packageName: null,
    needsDownload: false,
    hintCode: 'ready',
  })

  const miss = inspectStdioConnector(
    {slug: 'missing-npx', transport: 'stdio', command: 'npx', args: ['-y', '@scope/pkg']},
    {env: {PATH: '/usr/bin'}, platform: 'linux', isFile: makeFileSet([])},
  )
  assert.equal(miss.launcherFound, false)
  assert.equal(miss.usesAutoDownload, true)
  assert.equal(miss.needsDownload, true)
  assert.equal(miss.hintCode, 'missing_launcher')
})

test('inspectStdioConnector: remote, none, builtin, and invalid entries', () => {
  for (const slug of ['notion', 'wechat', 'web-search']) {
    const entry = connectorBySlug(slug)
    assert.ok(entry)
    const res = inspectStdioConnector(entry)
    assert.deepEqual(res, {
      slug: entry.slug,
      transport: entry.transport,
      launcher: null,
      launcherFound: false,
      resolvedLauncher: null,
      usesAutoDownload: false,
      packageName: null,
      needsDownload: false,
      hintCode: 'not_stdio',
    })
  }

  for (const bad of [null, undefined, {}, {slug: 'x'}, {slug: 'x', transport: 'stdio', command: ''}, {slug: 'x', transport: 'stdio', command: 'node', args: 'bad'}]) {
    const res = inspectStdioConnector(bad)
    assert.equal(res.hintCode, 'invalid')
    assert.ok(VALID_HINT_CODES.includes(res.hintCode))
  }
})

test('inspectStdioConnector: deno remote URL never matches a local binary with the same basename', () => {
  const entry = {
    slug: 'deno-remote',
    transport: 'stdio',
    command: 'deno',
    args: ['run', '-A', 'https://example.com/server.ts'],
  }
  const res = inspectStdioConnector(entry, {
    env: {PATH: '/usr/bin'},
    platform: 'linux',
    localBinDirs: ['/work/node_modules/.bin'],
    isFile: makeFileSet(['/usr/bin/deno', '/work/node_modules/.bin/server.ts']),
  })
  assert.equal(res.usesAutoDownload, true)
  assert.equal(res.needsDownload, true)
  assert.equal(res.hintCode, 'may_download')
})

test('inspectStdioConnector: real filesystem lookup without executing binaries', t => {
  const dir = mkdtempSync(join(tmpdir(), 'pharness-conn-local-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  const binPath = join(dir, 'av.cmd')
  writeFileSync(binPath, '@echo off\r\nexit /b 99\r\n')
  if (process.platform !== 'win32') chmodSync(binPath, 0o755)

  const res = inspectStdioConnector(connectorBySlug('agentvoice'), {
    env: {PATH: dir, PATHEXT: '.CMD;.EXE'},
    platform: process.platform,
  })
  assert.equal(res.launcherFound, true)
  assert.equal(res.resolvedLauncher, binPath)
  assert.equal(res.hintCode, 'ready')
})
