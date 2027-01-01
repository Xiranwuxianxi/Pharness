import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync, spawnSync} from 'node:child_process'
import {VERSION, RELEASE_URL, allowedUrl, appBundleOf, compareVersions, createUpdater, platformKey, psQuote, shQuote, validateManifest} from './updater.mjs'
import {service} from './service.mjs'

const root = new URL('../../', import.meta.url)
const sha = b => createHash('sha256').update(b).digest('hex')
const temp = () => mkdtempSync(join(tmpdir(), 'pharness-update-'))
const RELEASE = 'https://api.example.test/releases/latest'
const DL = 'https://github.com/Xiranwuxianxi/Pharness/releases/download/v0.2.0/'
const NAMES = {'windows-x64': 'Pharness_0.2.0_x64-setup.exe', 'macos-arm64': 'Pharness_0.2.0_aarch64.dmg',
  'macos-x64': 'Pharness_0.2.0_x64.dmg', 'linux-x64': 'Pharness_0.2.0_amd64.AppImage'}
const PLATFORMS = {'windows-x64': ['win32', 'x64'], 'macos-arm64': ['darwin', 'arm64'], 'macos-x64': ['darwin', 'x64'], 'linux-x64': ['linux', 'x64']}

/** A fake GitHub: the release JSON, latest.json and installers, all in memory. */
function github({version = '0.2.0', body = Buffer.from('installer bytes'), manifest, assets, routes = {}, release} = {}) {
  const calls = []
  const files = {}
  const entries = {}
  for (const [key, name] of Object.entries(NAMES)) {
    const n = name.replace('0.2.0', version)
    files[DL + n] = body
    entries[key] = {name: n, sha256: sha(body), size: body.length}
  }
  const latest = manifest ?? {version, pubDate: '2026-12-27T00:00:00Z', notes: 'Notes', assets: entries}
  files[DL + 'latest.json'] = Buffer.from(JSON.stringify(latest))
  const list = assets ?? [{name: 'latest.json', browser_download_url: DL + 'latest.json'},
    ...Object.values(entries).map(e => ({name: e.name, browser_download_url: DL + e.name}))]
  const info = release ?? {html_url: 'https://github.com/Xiranwuxianxi/Pharness/releases/tag/v' + version, assets: list}
  const fetch = async (url, init = {}) => {
    calls.push({url, init})
    if (routes[url]) return routes[url](init)
    if (url === RELEASE) return new Response(JSON.stringify(info), {status: 200})
    if (files[url]) return new Response(files[url], {status: 200})
    return new Response('nope', {status: 404})
  }
  return {fetch, calls, entries, downloads: () => calls.filter(c => c.url.startsWith(DL) && !c.url.endsWith('latest.json')).length}
}

function make(dir, gh, extra = {}) {
  const [platform, arch] = PLATFORMS[extra.key ?? 'windows-x64']
  return createUpdater({version: '0.1.0', dataDir: dir, platform, arch, env: {}, fetch: gh.fetch, autoCheck: false,
    releaseUrl: RELEASE, appPid: 4242, now: () => 1000, ...extra})
}

test('VERSION matches package.json, tauri.conf.json and Cargo.toml', () => {
  const pkg = JSON.parse(readFileSync(new URL('package.json', root), 'utf8')).version
  const tauri = JSON.parse(readFileSync(new URL('src-tauri/tauri.conf.json', root), 'utf8')).version
  const cargo = /^\[package\][^[]*?^version\s*=\s*"([^"]+)"/m.exec(readFileSync(new URL('src-tauri/Cargo.toml', root), 'utf8'))[1]
  assert.equal(pkg, VERSION)
  assert.equal(tauri, VERSION)
  assert.equal(cargo, VERSION)
  assert.equal(RELEASE_URL, 'https://api.github.com/repos/Xiranwuxianxi/Pharness/releases/latest')
})

test('version comparison, platform keys and download hosts', () => {
  assert.equal(compareVersions('0.10.0', '0.9.9'), 1)
  assert.equal(compareVersions('1.0.0', '1.0.0'), 0)
  assert.equal(compareVersions('1.0.0', '1.0.1'), -1)
  assert.equal(compareVersions('1.0', '0.0.1'), -1)
  assert.equal(platformKey('win32', 'x64'), 'windows-x64')
  assert.equal(platformKey('darwin', 'arm64'), 'macos-arm64')
  assert.equal(platformKey('linux', 'x64'), 'linux-x64')
  assert.equal(platformKey('freebsd', 'x64'), null)
  assert.equal(platformKey('linux', 'ia32'), null)
  for (const ok of ['https://github.com/a/b/releases/download/v1/x.exe', 'https://objects.githubusercontent.com/x',
    'https://release-assets.githubusercontent.com/x']) assert.ok(allowedUrl(ok), ok)
  for (const bad of ['http://github.com/x', 'https://github.com.evil.test/x', 'https://evilgithubusercontent.com/x',
    'https://user:pw@github.com/x', 'https://github.com:8443/x', 'https://example.com/x', 'not a url', null]) assert.ok(!allowedUrl(bad), String(bad))
  assert.equal(appBundleOf('/Applications/Pharness.app/Contents/Resources/runtime/node'), '/Applications/Pharness.app')
  assert.equal(appBundleOf('/usr/bin/node'), null)
})

test('unsupported platforms and the browser build never touch the network', async () => {
  const dir = temp()
  try {
    for (const [extra, mode] of [[{desktopHost: false}, null], [{platform: 'win32', arch: 'arm64'}, null],
      [{platform: 'linux', arch: 'arm64'}, null], [{platform: 'freebsd', arch: 'x64'}, null]]) {
      const gh = github()
      const u = make(dir, gh, extra)
      const s = await u.check({manual: true})
      assert.equal(s.supported, false)
      assert.equal(s.installMode, mode)
      assert.equal(gh.calls.length, 0)
      assert.equal(u.exitPlan(), null)
      u.close()
    }
    assert.ok(!existsSync(join(dir, 'updates')))
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('latest.json validation', () => {
  const good = {version: '1.2.3', notes: 'n', pubDate: 'd', assets: {'windows-x64': {name: 'Pharness_1.2.3_x64-setup.exe', sha256: 'a'.repeat(64), size: 5}}}
  assert.equal(validateManifest(good).assets['windows-x64'].size, 5)
  const bad = [null, [], {...good, version: '1.2'}, {...good, version: 'v1.2.3'}, {...good, assets: null},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], sha256: 'A'.repeat(64)}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], sha256: 'a'.repeat(63)}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], size: 0}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], size: 1.5}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], size: '5'}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], name: '../x.exe'}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], name: 'a\\x.exe'}}},
    {...good, assets: {'windows-x64': {...good.assets['windows-x64'], name: 'dir/x.exe'}}}]
  for (const m of bad) assert.throws(() => validateManifest(m), e => e.updateCode === 'manifest', JSON.stringify(m))
})

test('downloads, verifies and stages the installer, then reuses it', async () => {
  const dir = temp()
  try {
    const gh = github()
    const u = make(dir, gh)
    const first = await u.check({manual: false})
    assert.equal(first.phase, 'downloading')
    const s = await u.idle()
    assert.equal(s.phase, 'ready', JSON.stringify(s))
    assert.deepEqual(s.latest, {version: '0.2.0', notes: 'Notes', pubDate: '2026-12-27T00:00:00Z',
      releaseUrl: 'https://github.com/Xiranwuxianxi/Pharness/releases/tag/v0.2.0'})
    assert.equal(s.error, null)
    assert.equal(s.lastChecked, 1000)
    assert.equal(s.installMode, 'exit')
    const release = gh.calls.find(c => c.url === RELEASE)
    assert.equal(release.init.headers.Accept, 'application/vnd.github+json')
    assert.equal(release.init.headers['User-Agent'], 'Pharness-Updater/0.1.0')
    const staged = JSON.parse(readFileSync(join(dir, 'updates', 'staged.json'), 'utf8'))
    assert.equal(staged.version, '0.2.0')
    assert.equal(staged.sha256, gh.entries['windows-x64'].sha256)
    assert.equal(readFileSync(staged.assetPath, 'utf8'), 'installer bytes')
    assert.deepEqual(readdirSync(join(dir, 'updates', '0.2.0')).sort(), ['Pharness_0.2.0_x64-setup.exe', 'apply-update.ps1'])
    // A second check finds the same staged version and does not download again.
    await u.check({manual: true}); await u.idle()
    assert.equal(gh.downloads(), 1)
    assert.equal(u.status().phase, 'ready')
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('checksum and size mismatches are rejected without leaving .part files', async () => {
  for (const [tamper, code] of [[e => ({...e, sha256: 'f'.repeat(64)}), 'checksum'], [e => ({...e, size: e.size + 1}), 'size'],
    [e => ({...e, size: e.size - 1}), 'size']]) {
    const dir = temp()
    try {
      const base = github()
      const entries = Object.fromEntries(Object.entries(base.entries).map(([k, e]) => [k, tamper(e)]))
      const gh = github({manifest: {version: '0.2.0', assets: entries}})
      const u = make(dir, gh)
      await u.check({manual: true})
      const s = await u.idle()
      assert.equal(s.phase, 'error')
      assert.deepEqual(s.error, {code})
      assert.deepEqual(readdirSync(join(dir, 'updates', '0.2.0')), [])
      assert.ok(!existsSync(join(dir, 'updates', 'staged.json')))
      assert.equal(u.exitPlan(), null)
      u.close()
    } finally { rmSync(dir, {recursive: true, force: true}) }
  }
})

test('non-GitHub URLs, missing latest.json and missing platform assets are manifest errors', async () => {
  const evil = 'https://evil.example/Pharness_0.2.0_x64-setup.exe'
  const cases = [
    github({assets: [{name: 'latest.json', browser_download_url: 'https://evil.example/latest.json'}]}),
    github({assets: [{name: 'latest.json', browser_download_url: DL + 'latest.json'}, {name: NAMES['windows-x64'], browser_download_url: evil}]}),
    github({assets: [{name: NAMES['windows-x64'], browser_download_url: DL + NAMES['windows-x64']}]}),
    github({assets: [{name: 'latest.json', browser_download_url: DL + 'latest.json'}]}),
    github({manifest: {version: '0.2.0', assets: {'linux-x64': {name: NAMES['linux-x64'], sha256: 'a'.repeat(64), size: 3}}}}),
    github({manifest: {version: '0.2', assets: {}}}),
    github({release: {message: 'Not Found'}}),
    github({routes: {[DL + 'latest.json']: () => new Response('{not json', {status: 200})}}),
    github({routes: {[DL + 'latest.json']: () => new Response('x'.repeat(64 * 1024 + 1), {status: 200})}}),
  ]
  for (const gh of cases) {
    const dir = temp()
    try {
      const u = make(dir, gh)
      const s = await u.check({manual: true})
      assert.deepEqual(s.error, {code: 'manifest'})
      assert.equal(s.phase, 'error')
      assert.equal(gh.calls.some(c => c.url.startsWith('https://evil.example')), false)
      assert.equal(gh.downloads(), 0)
      u.close()
    } finally { rmSync(dir, {recursive: true, force: true}) }
  }
})

test('up to date: no download and latest stays null', async () => {
  const dir = temp()
  try {
    for (const version of ['0.1.0', '0.0.9']) {
      const gh = github({version})
      const u = make(dir, gh)
      const s = await u.check({manual: true})
      assert.equal(s.phase, 'idle')
      assert.equal(s.latest, null)
      assert.equal(gh.downloads(), 0)
      u.close()
    }
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('automatic checks respect enabled and skippedVersion; a manual check ignores the skip', async () => {
  const dir = temp()
  try {
    const gh = github()
    const off = make(dir, gh)
    off.setEnabled(false)
    let s = await off.check({manual: false})
    assert.equal(s.latest.version, '0.2.0')
    assert.equal(s.phase, 'idle')
    s = await off.check({manual: true})
    assert.equal(gh.downloads(), 0, 'disabled: never downloads')
    off.close()

    const again = make(dir, gh)
    assert.equal(again.status().enabled, false, 'enabled persists across instances')
    again.setEnabled(true)
    await again.check(); await again.idle()
    assert.equal(again.status().phase, 'ready')
    s = again.dismiss()
    assert.equal(s.phase, 'idle')
    assert.equal(s.skipped, '0.2.0')
    assert.ok(!existsSync(join(dir, 'updates', '0.2.0')), 'dismiss removes the staged files')
    assert.ok(!existsSync(join(dir, 'updates', 'staged.json')))
    again.close()

    const later = make(dir, gh)
    assert.equal(later.status().skipped, '0.2.0', 'skip persists across instances')
    await later.check({manual: false}); await later.idle()
    assert.equal(later.status().phase, 'idle')
    assert.equal(gh.downloads(), 1, 'skipped version is not downloaded again automatically')
    await later.check({manual: true}); await later.idle()
    assert.equal(later.status().phase, 'ready')
    assert.equal(later.status().skipped, null)
    assert.equal(gh.downloads(), 2)
    later.close()

    // A newer version than the skipped one is offered as usual.
    const newer = github({version: '0.3.0'})
    const third = make(dir, newer)
    third.dismiss()
    assert.equal(third.status().skipped, '0.2.0')
    await third.check({manual: false}); await third.idle()
    assert.equal(third.status().phase, 'ready')
    assert.equal(third.status().latest.version, '0.3.0')
    assert.ok(!existsSync(join(dir, 'updates', '0.2.0')))
    third.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('explicit Update now downloads and approves install even when auto-update is off', async () => {
  const dir = temp()
  try {
    const gh = github()
    const u = make(dir, gh)
    u.setEnabled(false)
    let s = await u.check({manual: true})
    assert.equal(s.phase, 'idle')
    assert.equal(s.approved, null)
    assert.equal(u.exitPlan(), null)
    s = await u.check({manual: true, install: true})
    await u.idle()
    s = u.status()
    assert.equal(s.phase, 'ready')
    assert.equal(s.approved, '0.2.0', 'explicit install is approved while enabled stays false')
    assert.equal(s.enabled, false)
    assert.ok(u.exitPlan(), 'approved version installs on quit even with auto-update off')
    // Dismissing clears the approval and removes the staged files.
    s = u.dismiss()
    assert.equal(s.approved, null)
    assert.equal(s.phase, 'idle')
    assert.equal(u.exitPlan(), null)
    // Toggling auto-update off clears a pending approval; toggling on keeps normal behavior.
    await u.check({manual: true, install: true}); await u.idle()
    assert.equal(u.status().approved, '0.2.0')
    u.setEnabled(true); u.setEnabled(false)
    assert.equal(u.status().approved, null)
    assert.equal(u.exitPlan(), null)
    // An explicit install of an already staged version re-approves without downloading again.
    const before = gh.downloads()
    await u.check({manual: true, install: true}); await u.idle()
    assert.equal(u.status().approved, '0.2.0')
    assert.equal(gh.downloads(), before)
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('busy is passed through and a failing busy callback reads as idle', () => {
  const dir = temp()
  try {
    let busy = true
    const u = make(dir, github(), {busy: () => busy})
    assert.equal(u.status().busy, true)
    busy = false
    assert.equal(u.status().busy, false)
    const broken = make(dir, github(), {busy: () => { throw Error('db closed') }})
    assert.equal(broken.status().busy, false)
    u.close(); broken.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('exitPlan on Windows waits for the app and runs the installer silently', async () => {
  const dir = temp()
  try {
    const u = make(dir, github())
    assert.equal(u.exitPlan(), null, 'nothing staged')
    await u.check(); await u.idle()
    const plan = u.exitPlan()
    const helper = join(dir, 'updates', '0.2.0', 'apply-update.ps1')
    assert.deepEqual(plan, {version: '0.2.0', program: 'powershell.exe',
      args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-AppPid', '4242']})
    const script = readFileSync(helper, 'utf8')
    assert.match(script, /Wait-Process -Id \$AppPid -Timeout 60/)
    assert.match(script, /param\(\[Parameter\(Mandatory = \$true\)\]\[int\]\$AppPid, \[string\]\$App\)/)
    assert.match(script, /\$mode = '\/S'/)
    assert.match(script, /if \(\$App\) \{ \$mode = '\/P', '\/UPDATE' \}/)
    assert.match(script, /Join-Path \$PSScriptRoot 'Pharness_0\.2\.0_x64-setup\.exe'/)
    assert.match(script, /install\.log/)
    assert.match(script, /savedModulePath/)
    assert.match(script, /Reopen-App/)
    assert.doesNotMatch(script, /RunAs|Stop-Process/)
    u.setEnabled(false)
    assert.equal(u.exitPlan(), null, 'disabled: keep the files but do not install')
    assert.ok(existsSync(helper))
    u.setEnabled(true)
    writeFileSync(join(dir, 'updates', '0.2.0', 'Pharness_0.2.0_x64-setup.exe'), 'short')
    assert.equal(u.exitPlan(), null, 'size changed on disk')
    u.close()
    const again = make(dir, github())
    await again.check(); await again.idle()
    const exe = "C:\\Program Files\\It's Pharness\\Pharness.exe"
    assert.deepEqual(again.exitPlan({relaunch: true, exe}).args.slice(-2), ['-App', exe])
    assert.equal(again.exitPlan({relaunch: true, exe: 'relative.exe'}).args.includes('-App'), false)
    assert.equal(again.exitPlan({relaunch: true, exe: 'C:\\a\nb.exe'}).args.includes('-App'), false)
    again.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('exitPlan on macOS needs the .app path and uses hdiutil and ditto', async () => {
  for (const key of ['macos-arm64', 'macos-x64']) {
    const dir = temp()
    try {
      const u = make(dir, github(), {key, execPath: '/usr/local/bin/node'})
      await u.check(); await u.idle()
      assert.equal(u.status().phase, 'ready')
      assert.equal(u.exitPlan(), null, 'no bundle path known')
      assert.equal(u.exitPlan({appBundle: 'relative/Pharness.app'}), null)
      assert.equal(u.exitPlan({appBundle: '/Applications/Pharness'}), null)
      assert.equal(u.exitPlan({appBundle: '/Applications/Phar\nness.app'}), null)
      const plan = u.exitPlan({appBundle: "/Applications/It's Pharness.app"})
      const helper = join(dir, 'updates', '0.2.0', 'apply-update.sh')
      assert.deepEqual(plan, {version: '0.2.0', program: '/bin/sh', args: [helper, '4242', "/Applications/It's Pharness.app"]})
      const script = readFileSync(helper, 'utf8')
      assert.ok(!script.includes('\r'))
      assert.match(script, /hdiutil attach "\$asset" -nobrowse -readonly -mountpoint "\$mnt"/)
      assert.match(script, /ditto "\$mnt\/Pharness\.app" "\$tmp"/)
      assert.match(script, /hdiutil detach/)
      assert.match(script, /kill -0 "\$pid"/)
      assert.match(script, /relaunch=\$\{3:-\}/)
      assert.match(script, /open "\$target"/)
      assert.match(script, /args\|timeout/)
      assert.match(script, new RegExp("asset=\"\\$dir/\"'" + NAMES[key].replaceAll('.', '\\.') + "'"))
      assert.deepEqual(u.exitPlan({appBundle: "/Applications/It's Pharness.app", relaunch: true}).args.slice(-1), ['relaunch'])
      u.close()
      // The bundle can also come from the runtime path recorded when the update was staged.
      const inferred = make(dir, github(), {key, execPath: '/Applications/Pharness.app/Contents/Resources/runtime/node'})
      assert.equal(inferred.status().phase, 'ready')
      assert.equal(inferred.exitPlan().args[2], '/Applications/Pharness.app')
      inferred.close()
    } finally { rmSync(dir, {recursive: true, force: true}) }
  }
})

test('exitPlan on Linux only for an AppImage that matches the staged path', async () => {
  const dir = temp()
  try {
    // deb or any run without APPIMAGE: manual mode, nothing downloaded.
    const deb = github()
    const manual = make(dir, deb, {key: 'linux-x64'})
    const s = await manual.check({manual: true}); await manual.idle()
    assert.equal(s.installMode, 'manual')
    assert.equal(s.latest.version, '0.2.0')
    assert.equal(deb.downloads(), 0)
    assert.equal(manual.exitPlan(), null)
    manual.close()

    const env = {APPIMAGE: '/home/u/Apps/Pharness.AppImage'}
    const u = make(dir, github(), {key: 'linux-x64', env})
    assert.equal(u.status().installMode, 'exit')
    await u.check(); await u.idle()
    const helper = join(dir, 'updates', '0.2.0', 'apply-update.sh')
    assert.deepEqual(u.exitPlan(), {version: '0.2.0', program: '/bin/sh', args: [helper, '4242', '/home/u/Apps/Pharness.AppImage']})
    const script = readFileSync(helper, 'utf8')
    assert.match(script, /cp "\$asset" "\$tmp" && chmod \+x "\$tmp" && mv -f "\$tmp" "\$target"/)
    assert.match(script, /install\.log/)
    assert.match(script, /relaunch=\$\{3:-\}/)
    assert.match(script, /unset APPDIR APPIMAGE ARGV0 OWD LD_LIBRARY_PATH/)
    assert.match(script, /setsid|nohup/)
    assert.match(script, /args\|timeout/)
    assert.deepEqual(u.exitPlan({relaunch: true}).args.slice(-1), ['relaunch'])
    env.APPIMAGE = '/home/u/Other.AppImage'
    assert.equal(u.exitPlan(), null, 'different AppImage than the one staged for')
    env.APPIMAGE = ''
    assert.equal(u.exitPlan(), null)
    assert.equal(u.status().installMode, 'manual')
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('shell and PowerShell quoting, and unsafe data paths fail as write errors', async () => {
  assert.equal(shQuote("/a/it's"), "'/a/it'\\''s'")
  assert.equal(psQuote("C:\\it's"), "'C:\\it''s'")
  for (const bad of ['a\nb', 'a\u0000b', 'a\u2019b']) {
    assert.throws(() => shQuote(bad))
    assert.throws(() => psQuote(bad))
  }
  const base = temp()
  try {
    const quoted = join(base, "it's")
    const ok = make(quoted, github(), {key: 'linux-x64', env: {APPIMAGE: '/x/P.AppImage'}})
    await ok.check(); await ok.idle()
    assert.equal(ok.status().phase, 'ready')
    assert.ok(readFileSync(join(quoted, 'updates', '0.2.0', 'apply-update.sh'), 'utf8').includes("it'\\''s"))
    ok.close()
    if (process.platform !== 'win32') {
      const u = make(join(base, 'line\nbreak'), github(), {key: 'linux-x64', env: {APPIMAGE: '/x/P.AppImage'}})
      await u.check(); const s = await u.idle()
      assert.deepEqual(s.error, {code: 'write'})
      u.close()
    }
  } finally { rmSync(base, {recursive: true, force: true}) }
})

test('close aborts a running check or download and nothing throws', async () => {
  const hang = init => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true}))
  for (const url of [RELEASE, DL + NAMES['windows-x64']]) {
    const dir = temp()
    try {
      const gh = github({routes: {[url]: hang}})
      const u = make(dir, gh)
      const pending = u.check({manual: true})
      await new Promise(r => setTimeout(r, 20))
      u.close()
      await pending
      const s = await u.idle()
      assert.deepEqual(s.error, {code: 'aborted'})
      assert.ok(!existsSync(join(dir, 'updates', 'staged.json')))
      if (existsSync(join(dir, 'updates', '0.2.0'))) assert.deepEqual(readdirSync(join(dir, 'updates', '0.2.0')), [])
      const after = await u.check({manual: true})
      assert.equal(after.error.code, 'aborted', 'closed updater stays quiet')
    } finally { rmSync(dir, {recursive: true, force: true}) }
  }
})

test('network and HTTP errors are recorded, never thrown; checks are single-flight', async () => {
  const dir = temp()
  try {
    const down = make(dir, {fetch: async () => { throw TypeError('fetch failed') }})
    assert.deepEqual((await down.check({manual: true})).error, {code: 'network'})
    down.close()
    const http = make(dir, github({routes: {[RELEASE]: () => new Response('rate limited', {status: 403})}}))
    assert.deepEqual((await http.check({manual: true})).error, {code: 'http'})
    http.close()
    const missing = make(dir, github({routes: {[DL + NAMES['windows-x64']]: () => new Response('', {status: 404})}}))
    await missing.check(); assert.deepEqual((await missing.idle()).error, {code: 'http'})
    missing.close()
    const cut = make(dir, github({routes: {[DL + NAMES['windows-x64']]: () => new Response(new ReadableStream({
      start(c) { c.enqueue(new Uint8Array([1, 2])); c.error(Error('reset')) }}), {status: 200})}}))
    await cut.check(); assert.deepEqual((await cut.idle()).error, {code: 'network'})
    assert.deepEqual(readdirSync(join(dir, 'updates', '0.2.0')), [])
    cut.close()

    const gh = github()
    const u = make(dir, gh)
    const a = u.check(), b = u.check({manual: true})
    assert.equal(a, b)
    await a; await u.idle()
    assert.equal(gh.calls.filter(c => c.url === RELEASE).length, 1)
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }

  // No release published yet: GitHub answers releases/latest with 404, which means "nothing new", not a failure.
  const fresh = temp()
  try {
    const unreleased = make(fresh, github({routes: {[RELEASE]: () => new Response('{"message":"Not Found"}', {status: 404})}}))
    const s = await unreleased.check({manual: true})
    assert.equal(s.phase, 'idle')
    assert.equal(s.error, null)
    assert.equal(s.latest, null)
    assert.equal(s.lastChecked, 1000)
    unreleased.close()
  } finally { rmSync(fresh, {recursive: true, force: true}) }
})

test('state survives restarts: ready stays ready, success is cleaned up, a failed install is not retried', async () => {
  const dir = temp()
  try {
    const gh = github()
    const first = make(dir, gh)
    await first.check(); await first.idle()
    first.close()

    const second = make(dir, gh)
    assert.equal(second.status().phase, 'ready')
    assert.equal(second.status().latest.version, '0.2.0')
    assert.ok(second.exitPlan())
    second.close()

    // The helper reported a failure and the old version started again.
    writeFileSync(join(dir, 'updates', '0.2.0', 'install.log'), 'fail 2\n')
    const failed = make(dir, gh)
    assert.equal(failed.status().phase, 'error')
    assert.deepEqual(failed.status().error, {code: 'write'})
    assert.ok(!existsSync(join(dir, 'updates', '0.2.0')))
    assert.ok(!existsSync(join(dir, 'updates', 'staged.json')))
    await failed.check({manual: false}); await failed.idle()
    assert.equal(gh.downloads(), 1, 'no automatic retry after a failed install')
    await failed.check({manual: true}); await failed.idle()
    assert.equal(failed.status().phase, 'ready', 'asking again is allowed')
    failed.close()

    // The new version starts: the staged files go away and the interface can say so once.
    const upgraded = make(dir, gh, {version: '0.2.0'})
    assert.equal(upgraded.status().lastInstalled, '0.2.0')
    assert.equal(upgraded.status().phase, 'idle')
    assert.deepEqual(readdirSync(join(dir, 'updates')).sort(), ['state.json'])
    upgraded.close()
    assert.equal(make(dir, gh, {version: '0.2.0'}).status().lastInstalled, null)

    // Leftover partial downloads are removed at startup.
    const partial = join(dir, 'updates', '0.9.0')
    const mk = make(dir, gh)
    await mk.check(); await mk.idle(); mk.close()
    const {mkdirSync} = await import('node:fs')
    mkdirSync(partial)
    writeFileSync(join(partial, 'x.part'), 'x')
    make(dir, gh).close()
    assert.ok(!existsSync(partial))
    if (process.platform !== 'win32') assert.equal(statSync(join(dir, 'updates')).mode & 0o777, 0o700)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('automatic schedule runs the first check after the delay and close stops it', async () => {
  const dir = temp()
  try {
    const gh = github({version: '0.1.0'})
    const u = make(dir, gh, {autoCheck: true, firstCheckDelayMs: 5, checkIntervalMs: 60000})
    await new Promise(r => setTimeout(r, 60))
    await u.idle()
    assert.equal(gh.calls.filter(c => c.url === RELEASE).length, 1)
    u.close()
    const quiet = github()
    const v = make(dir, quiet, {autoCheck: true, firstCheckDelayMs: 5})
    v.close()
    await new Promise(r => setTimeout(r, 40))
    assert.equal(quiet.calls.length, 0)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('service: browser build reports unsupported without network; commands reach the updater', async () => {
  let calls = 0
  const plain = service(undefined, ':memory:', {updaterOptions: {fetch: async () => { calls++; return new Response('{}') }}})
  try {
    const s = await plain.handle({op: 'updateCheck'})
    assert.equal(s.supported, false)
    assert.equal(s.installMode, null)
    assert.equal(calls, 0)
    assert.deepEqual(await plain.handle({op: 'updateExit', appBundle: '/Applications/Pharness.app'}), {install: null})
    assert.equal(await plain.handle({op: 'pendingCount'}), 0)
  } finally { await plain.close() }

  const seen = []
  const fake = {status: () => ({phase: 'idle'}), check: async a => { seen.push(['check', a]); return {phase: 'checking'} },
    dismiss: () => { seen.push(['dismiss']); return {} }, setEnabled: v => { seen.push(['enabled', v]); return {} },
    exitPlan: a => { seen.push(['exit', a]); return {version: '0.2.0', program: 'p', args: ['a']} }, close: () => seen.push(['close'])}
  const api = service(undefined, ':memory:', {updater: fake})
  assert.deepEqual(await api.handle({op: 'updateStatus'}), {phase: 'idle'})
  assert.deepEqual(await api.handle({op: 'updateCheck'}), {phase: 'checking'})
  assert.deepEqual(await api.handle({op: 'updateNow'}), {phase: 'checking'})
  await api.handle({op: 'updateDismiss'})
  await api.handle({op: 'updateSetEnabled', enabled: false})
  await api.handle({op: 'updateSetEnabled', enabled: 'yes'})
  assert.deepEqual(await api.handle({op: 'updateExit', appBundle: '/Applications/Pharness.app'}),
    {install: {version: '0.2.0', program: 'p', args: ['a']}})
  await api.handle({op: 'updateExit', appBundle: 7})
  await api.handle({op: 'updateExit', relaunch: true, exe: 'C:\\Program Files\\Pharness\\Pharness.exe'})
  await api.handle({op: 'updateExit', relaunch: 'yes', exe: 7})
  await api.close()
  assert.deepEqual(seen, [['check', {manual: true}], ['check', {manual: true, install: true}], ['dismiss'], ['enabled', false], ['enabled', false],
    ['exit', {appBundle: '/Applications/Pharness.app', relaunch: false, exe: null}], ['exit', {appBundle: null, relaunch: false, exe: null}],
    ['exit', {appBundle: null, relaunch: true, exe: 'C:\\Program Files\\Pharness\\Pharness.exe'}],
    ['exit', {appBundle: null, relaunch: false, exe: null}], ['close']])

  // With --desktop the real updater is created and busy reflects the store and desktop module.
  const dir = temp()
  try {
    const desk = service(undefined, join(dir, 'db.sqlite'), {desktopHost: true,
      updaterOptions: {autoCheck: false, fetch: async () => { throw TypeError('offline') }, platform: 'win32', arch: 'x64'}})
    const s = desk.handle({op: 'updateStatus'})
    assert.equal((await s).supported, true)
    assert.equal((await s).busy, false)
    assert.deepEqual((await desk.handle({op: 'updateCheck'})).error, {code: 'network'})
    await desk.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('default automatic interval is one hour and the source no longer uses a lone hourly setInterval', () => {
  const src = readFileSync(new URL('./updater.mjs', import.meta.url), 'utf8')
  assert.match(src, /checkIntervalMs=options\.checkIntervalMs\?\?60\*60\*1000/)
  assert.match(src, /tickMs=options\.tickMs\?\?5\*60\*1000/)
  assert.match(src, /retryMs=options\.retryMs\?\?10\*60\*1000/)
  assert.match(src, /setInterval\(tick,tickMs\)/)
  assert.doesNotMatch(src, /setInterval\(tick,checkIntervalMs\)/)
})

test('automatic checks follow wall clock, retry after network failure, and recover when the clock goes back', async () => {
  const dir = temp()
  try {
    let t = 1_000_000
    let offline = false
    let attempts = 0
    const gh = github({version: '0.1.0'})
    const fetch = async (url, init) => {
      if (url === RELEASE) attempts++
      if (offline) throw TypeError('offline')
      return gh.fetch(url, init)
    }
    const u = make(dir, {fetch}, {autoCheck: true, firstCheckDelayMs: 15, tickMs: 20, checkIntervalMs: 200, retryMs: 50, now: () => t})
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.equal(attempts, 1)
    t += 40
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.equal(attempts, 1, 'hourly interval not reached')
    t += 200
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.equal(attempts, 2)
    t -= 400
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.equal(attempts, 3, 'clock rollback resumes checks')
    offline = true
    t += 200
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    const afterFail = attempts
    assert.ok(afterFail > 3)
    t += 20
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.equal(attempts, afterFail, 'retry wait not reached')
    t += 50
    await new Promise(r => setTimeout(r, 50))
    await u.idle()
    assert.ok(attempts > afterFail, 'network failure retries before the hourly interval')
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('a staged update stays ready across automatic checks and failures; manual failure still shows the error', async () => {
  const dir = temp()
  try {
    const gh = github()
    const first = make(dir, gh)
    await first.check(); await first.idle()
    assert.equal(first.status().phase, 'ready')
    first.close()

    let release
    const hang = init => new Promise((_, reject) => {
      release = () => reject(TypeError('offline'))
      init.signal.addEventListener('abort', () => reject(init.signal.reason), {once: true})
    })
    const hanging = make(dir, github({routes: {[RELEASE]: hang}}))
    const pending = hanging.check({manual: false})
    await new Promise(r => setTimeout(r, 20))
    assert.equal(hanging.status().phase, 'ready', 'phase stays ready while an automatic check is in flight')
    assert.ok(hanging.exitPlan(), 'exitPlan works during an automatic check')
    hanging.close()
    await pending

    const autoFail = make(dir, {fetch: async () => { throw TypeError('offline') }})
    const s = await autoFail.check({manual: false})
    assert.equal(s.phase, 'ready')
    assert.equal(s.error, null)
    assert.equal(s.latest.version, '0.2.0')
    assert.ok(existsSync(join(dir, 'updates', 'staged.json')))
    assert.ok(autoFail.exitPlan())
    autoFail.close()

    const httpFail = make(dir, github({routes: {[RELEASE]: () => new Response('rate limited', {status: 403})}}))
    const h = await httpFail.check({manual: false})
    assert.equal(h.phase, 'ready')
    assert.equal(h.error, null)
    httpFail.close()

    const manual = make(dir, {fetch: async () => { throw TypeError('offline') }})
    const m = await manual.check({manual: true})
    assert.equal(m.phase, 'error')
    assert.deepEqual(m.error, {code: 'network'})
    assert.ok(existsSync(join(dir, 'updates', 'staged.json')))
    assert.ok(manual.exitPlan(), 'manual failure still installs the staged update on quit')
    manual.close()

    const none = temp()
    try {
      const bare = make(none, {fetch: async () => { throw TypeError('offline') }})
      const b = await bare.check({manual: false})
      assert.equal(b.phase, 'error')
      assert.deepEqual(b.error, {code: 'network'})
      bare.close()
    } finally { rmSync(none, {recursive: true, force: true}) }
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('exitPlan ignores checking, error and downloading as long as staged is intact', async () => {
  const dir = temp()
  try {
    const gh = github()
    const u = make(dir, gh)
    await u.check(); await u.idle()
    u.close()

    let resume
    const hang = () => new Promise(resolve => { resume = resolve })
    const newer = github({version: '0.3.0', routes: {[DL + 'Pharness_0.3.0_x64-setup.exe']: hang}})
    const next = make(dir, newer)
    const pending = next.check({manual: false})
    await new Promise(r => setTimeout(r, 30))
    const mid = next.status()
    assert.ok(mid.phase === 'checking' || mid.phase === 'downloading' || mid.phase === 'ready')
    const plan = next.exitPlan()
    assert.equal(plan.version, '0.2.0')
    resume(new Response('nope', {status: 500}))
    await pending
    await next.idle()
    assert.equal(next.status().phase, 'ready')
    assert.equal(next.exitPlan().version, '0.2.0')
    next.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('notInstalled is set when the helper never ran, and cleared after success, a new version, or dismiss', async () => {
  const dir = temp()
  try {
    const gh = github()
    const first = make(dir, gh)
    await first.check(); await first.idle()
    assert.equal(first.status().notInstalled, false)
    assert.ok(first.exitPlan())
    const saved = JSON.parse(readFileSync(join(dir, 'updates', 'state.json'), 'utf8'))
    assert.equal(saved.attemptedVersion, '0.2.0')
    first.close()

    const missed = make(dir, gh)
    assert.equal(missed.status().phase, 'ready')
    assert.equal(missed.status().notInstalled, true)
    assert.equal(missed.status().latest.releaseUrl, 'https://github.com/Xiranwuxianxi/Pharness/releases/tag/v0.2.0')
    missed.close()

    const dismissed = make(dir, gh)
    assert.equal(dismissed.status().notInstalled, true)
    dismissed.dismiss()
    dismissed.close()
    const afterDismiss = make(dir, gh)
    assert.equal(afterDismiss.status().notInstalled, false)
    afterDismiss.close()

    const again = make(dir, gh)
    await again.check({manual: true}); await again.idle()
    again.exitPlan()
    again.close()
    writeFileSync(join(dir, 'updates', '0.2.0', 'install.log'), 'fail 2\n')
    const failed = make(dir, gh)
    assert.equal(failed.status().phase, 'error')
    assert.equal(failed.status().notInstalled, false)
    failed.close()

    const restage = make(dir, gh)
    await restage.check({manual: true}); await restage.idle()
    restage.exitPlan()
    restage.close()
    const upgraded = make(dir, gh, {version: '0.2.0'})
    assert.equal(upgraded.status().lastInstalled, '0.2.0')
    assert.equal(upgraded.status().notInstalled, false)
    upgraded.close()

    const compat = temp()
    try {
      mkdirSync(join(compat, 'updates'), {recursive: true})
      writeFileSync(join(compat, 'updates', 'state.json'), JSON.stringify({enabled: true, lastChecked: 1}) + '\n')
      const old = make(compat, gh)
      assert.equal(old.status().notInstalled, false)
      old.close()
    } finally { rmSync(compat, {recursive: true, force: true}) }

    const swapped = make(dir, gh)
    await swapped.check({manual: true}); await swapped.idle()
    swapped.exitPlan()
    swapped.close()
    const newer = make(dir, github({version: '0.3.0'}))
    await newer.check({manual: true}); await newer.idle()
    assert.equal(newer.status().latest.version, '0.3.0')
    assert.equal(newer.status().notInstalled, false)
    const state = JSON.parse(readFileSync(join(dir, 'updates', 'state.json'), 'utf8'))
    assert.equal(state.attemptedVersion, null)
    newer.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

function cscPath() {
  const windir = process.env.WINDIR || 'C:\\Windows'
  for (const p of [join(windir, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
    join(windir, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe')]) if (existsSync(p)) return p
  return null
}
function compileExe(source, out) {
  const src = out + '.cs'
  writeFileSync(src, source)
  const csc = cscPath()
  if (csc) execFileSync(csc, ['/nologo', '/target:winexe', '/out:' + out, src], {windowsHide: true})
  else execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    "Add-Type -TypeDefinition (Get-Content -LiteralPath '" + src.replaceAll("'", "''") + "' -Raw) -OutputAssembly '" +
    out.replaceAll("'", "''") + "' -OutputType WindowsApplication"], {windowsHide: true})
}
async function waitFor(path, ms = 30000) {
  const start = Date.now()
  while (Date.now() - start < ms) {
    if (existsSync(path) && statSync(path).size) return
    await new Promise(r => setTimeout(r, 40))
  }
  throw new Error('timeout waiting for ' + path)
}

test('Windows helper installs then relaunches the app, including paths with spaces and quotes', {skip: process.platform !== 'win32'}, async () => {
  const base = temp()
  const dir = join(base, "it's 测试 dir")
  mkdirSync(dir)
  try {
    const gh = github()
    const u = make(dir, gh)
    await u.check(); await u.idle()
    const helper = join(dir, 'updates', '0.2.0', 'apply-update.ps1')
    const asset = join(dir, 'updates', '0.2.0', 'Pharness_0.2.0_x64-setup.exe')
    const appDir = join(dir, "app's folder")
    mkdirSync(appDir)
    const app = join(appDir, 'Fake App.exe')
    const plan = u.exitPlan({relaunch: true, exe: app})
    assert.deepEqual(plan.args.slice(-2), ['-App', app])
    compileExe('using System; using System.IO; public class Program { public static int Main() { string dir = AppDomain.CurrentDomain.BaseDirectory; File.WriteAllText(Path.Combine(dir, "opened.txt"), Environment.CurrentDirectory + "\\n" + (Environment.GetEnvironmentVariable("PSModulePath") ?? "")); return 0; } }', app)
    compileExe('using System; using System.IO; public class Program { public static int Main(string[] args) { string dir = AppDomain.CurrentDomain.BaseDirectory; File.WriteAllText(Path.Combine(dir, "installer-args.txt"), string.Join(" ", args ?? new string[0])); if (File.Exists(Path.Combine(dir, "fail.flag"))) return 7; return 0; } }', asset)
    const run = extra => spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', helper, '-AppPid', '999991', ...extra],
      {windowsHide: true, encoding: 'utf8', timeout: 30000})
    const logPath = join(dir, 'updates', '0.2.0', 'install.log')
    const opened = join(appDir, 'opened.txt')
    const argsFile = join(dir, 'updates', '0.2.0', 'installer-args.txt')

    let r = run(['-App', app])
    assert.equal(r.status, 0, r.stderr || r.stdout)
    assert.equal(readFileSync(logPath, 'utf8').trim().split(/\r?\n/)[0], 'ok 0')
    assert.equal(readFileSync(argsFile, 'utf8').trim(), '/P /UPDATE')
    await waitFor(opened)
    const report = readFileSync(opened, 'utf8')
    // 临时目录可能是 RUNNER~1 这样的短文件名，两边都换成完整路径再比。
    assert.equal(realpathSync.native(report.split(/\r?\n/)[0].trim()).toLowerCase(), realpathSync.native(appDir).toLowerCase())
    const pshome = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', '$PSHOME'], {windowsHide: true, encoding: 'utf8'}).trim()
    assert.equal(report.toLowerCase().includes((pshome + '\\Modules;' + pshome + '\\Modules').toLowerCase()), false)

    rmSync(opened, {force: true})
    writeFileSync(join(dir, 'updates', '0.2.0', 'fail.flag'), '1')
    r = run(['-App', app])
    assert.equal(r.status, 1)
    assert.equal(readFileSync(logPath, 'utf8').trim().split(/\r?\n/)[0], 'fail 7')
    await waitFor(opened)

    rmSync(opened, {force: true})
    rmSync(join(dir, 'updates', '0.2.0', 'fail.flag'), {force: true})
    r = run([])
    assert.equal(r.status, 0, r.stderr || r.stdout)
    assert.equal(readFileSync(logPath, 'utf8').trim().split(/\r?\n/)[0], 'ok 0')
    assert.equal(readFileSync(argsFile, 'utf8').trim(), '/S /UPDATE')
    await new Promise(res => setTimeout(res, 400))
    assert.equal(existsSync(opened), false, 'without -App the helper does not relaunch')
    u.close()
  } finally { rmSync(base, {recursive: true, force: true, maxRetries: 20, retryDelay: 100}) }
})

test('Linux helper replaces the AppImage, then opens it without the old mount variables', {skip: process.platform !== 'linux'}, async () => {
  const base = temp()
  const dir = join(base, "it's 测试 dir")
  mkdirSync(dir)
  try {
    const target = join(dir, 'My App.AppImage'), opened = join(dir, 'opened.txt')
    const script = Buffer.from('#!/bin/sh\nprintf "new %s" "${APPDIR-none}${LD_LIBRARY_PATH-none}" > "$(dirname "$0")/opened.txt"\n')
    writeFileSync(target, '#!/bin/sh\n')
    const u = make(dir, github({body: script}), {key: 'linux-x64', env: {APPIMAGE: target}})
    await u.check(); await u.idle()
    const run = extra => {
      const plan = u.exitPlan({relaunch: extra, appPid: 999999999})
      return spawnSync(plan.program, plan.args, {encoding: 'utf8', timeout: 30000, env: {...process.env, APPDIR: '/gone', LD_LIBRARY_PATH: '/gone'}})
    }
    let r = run(false)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(readFileSync(join(dir, 'updates', '0.2.0', 'install.log'), 'utf8').trim(), 'ok 0')
    assert.ok(readFileSync(target).equals(script))
    await new Promise(res => setTimeout(res, 400))
    assert.equal(existsSync(opened), false)
    r = run(true)
    assert.equal(r.status, 0, r.stderr)
    await waitFor(opened)
    assert.equal(readFileSync(opened, 'utf8'), 'new nonenone')
    u.close()
  } finally { rmSync(base, {recursive: true, force: true}) }
})

test('a failed automatic download of a newer version leaves the older ready one on offer', async () => {
  const dir = temp()
  try {
    const first = make(dir, github())
    await first.check(); await first.idle()
    first.close()
    const gh = github({version: '0.3.0', routes: {[DL + NAMES['windows-x64'].replace('0.2.0', '0.3.0')]: () => new Response('no', {status: 500})}})
    const u = make(dir, gh)
    await u.check(); const s = await u.idle()
    assert.deepEqual([s.phase, s.latest.version, s.error], ['ready', '0.2.0', null])
    assert.equal(u.exitPlan().version, '0.2.0')
    u.close()
  } finally { rmSync(dir, {recursive: true, force: true}) }
})
