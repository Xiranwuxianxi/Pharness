import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync, spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {buildManifest, classify, render, versionOfTag} from './release-manifest.mjs'

const script = fileURLToPath(new URL('./release-manifest.mjs', import.meta.url))
const sha = s => createHash('sha256').update(s).digest('hex')

// Same layout as the desktop.yml artifacts: one folder per target holding installers and SHA256SUMS.
function artifacts(version = '1.2.3', skip = []) {
  const dir = mkdtempSync(join(tmpdir(), 'pharness-release-'))
  const files = {
    'windows-x64': ['Pharness-windows-x64-1-1', `Pharness_${version}_x64-setup.exe`],
    'macos-arm64': ['Pharness-macos-arm64-1-1', `Pharness_${version}_aarch64.dmg`],
    'macos-x64': ['Pharness-macos-x64-1-1', `Pharness_${version}_x64.dmg`],
    'linux-x64': ['Pharness-linux-x64-1-1', `Pharness_${version}_amd64.AppImage`],
  }
  for (const [key, [folder, name]] of Object.entries(files)) {
    mkdirSync(join(dir, folder), {recursive: true})
    writeFileSync(join(dir, folder, 'SHA256SUMS'), 'x\n')
    if (!skip.includes(key)) writeFileSync(join(dir, folder, name), 'content of ' + key)
  }
  writeFileSync(join(dir, 'Pharness-linux-x64-1-1', `Pharness_${version}_amd64.deb`), 'deb')
  return dir
}

test('release manifest: four platforms with correct sha256, size and stable output', async () => {
  const dir = artifacts()
  try {
    const m = await buildManifest({tag: 'v1.2.3', dir, notes: 'line 1\r\nline 2', pubDate: '2026-12-27T00:00:00Z'})
    assert.equal(m.version, '1.2.3')
    assert.equal(m.notes, 'line 1\nline 2')
    assert.deepEqual(Object.keys(m.assets), ['linux-x64', 'macos-arm64', 'macos-x64', 'windows-x64'])
    for (const key of Object.keys(m.assets)) {
      assert.equal(m.assets[key].sha256, sha('content of ' + key))
      assert.equal(m.assets[key].size, Buffer.byteLength('content of ' + key))
    }
    assert.equal(m.assets['windows-x64'].name, 'Pharness_1.2.3_x64-setup.exe')
    assert.equal(m.assets['macos-arm64'].name, 'Pharness_1.2.3_aarch64.dmg')
    assert.equal(m.assets['linux-x64'].name, 'Pharness_1.2.3_amd64.AppImage')
    const text = render(m)
    assert.ok(text.endsWith('}\n') && !text.includes('\r'))
    assert.equal(text, render(await buildManifest({tag: 'v1.2.3', dir, notes: 'line 1\nline 2', pubDate: '2026-12-27T00:00:00Z'})))
    assert.match(text, /^\{\n {2}"version": "1\.2\.3",\n {2}"pubDate"/)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('release manifest CLI writes latest.json and reads notes from a file', () => {
  const dir = artifacts()
  try {
    const out = join(dir, 'latest.json')
    writeFileSync(join(dir, 'notes.txt'), 'Fixes')
    execFileSync(process.execPath, [script, '--tag', 'v1.2.3', '--dir', dir, '--out', out, '--notes-file', join(dir, 'notes.txt'),
      '--pub-date', '2026-12-27T00:00:00Z'], {stdio: 'pipe'})
    const m = JSON.parse(readFileSync(out, 'utf8'))
    assert.equal(m.notes, 'Fixes')
    assert.equal(m.assets['macos-x64'].sha256, sha('content of macos-x64'))
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('release manifest fails on a missing asset, version mismatch or invalid tag', async () => {
  const missing = artifacts('1.2.3', ['macos-x64'])
  const other = artifacts('1.2.4')
  try {
    await assert.rejects(buildManifest({tag: 'v1.2.3', dir: missing}), /Missing macos-x64/)
    await assert.rejects(buildManifest({tag: 'v1.2.3', dir: other}), /version "1\.2\.4", expected 1\.2\.3/)
    for (const tag of ['1.2.3', 'v1.2', 'v1.2.3-beta', 'vx.y.z', '', undefined]) {
      await assert.rejects(buildManifest({tag, dir: missing}), /Invalid tag/)
    }
    const out = join(missing, 'latest.json')
    const run = spawnSync(process.execPath, [script, '--tag', 'v1.2.3', '--dir', missing, '--out', out], {encoding: 'utf8'})
    assert.notEqual(run.status, 0)
    assert.match(run.stderr, /Missing macos-x64/)
    assert.ok(!existsSync(out), 'no manifest is written on failure')
    const bad = spawnSync(process.execPath, [script, '--tag', 'v1.2.3', '--dir', missing], {encoding: 'utf8'})
    assert.notEqual(bad.status, 0)
    assert.match(bad.stderr, /Missing --out/)
  } finally {
    rmSync(missing, {recursive: true, force: true})
    rmSync(other, {recursive: true, force: true})
  }
})

test('release manifest rejects two different installers for one platform', async () => {
  const dir = artifacts()
  try {
    mkdirSync(join(dir, 'again'))
    writeFileSync(join(dir, 'again', 'Pharness_1.2.3_x64-setup.exe'), 'different bytes')
    await assert.rejects(buildManifest({tag: 'v1.2.3', dir}), /More than one installer for windows-x64/)
  } finally { rmSync(dir, {recursive: true, force: true}) }
})

test('installer names map to platform keys', () => {
  assert.deepEqual(classify('Pharness_0.13.0_x64-setup.exe'), {key: 'windows-x64', version: '0.13.0'})
  assert.deepEqual(classify('Pharness_0.13.0_aarch64.dmg'), {key: 'macos-arm64', version: '0.13.0'})
  assert.deepEqual(classify('Pharness_0.13.0_x64.dmg'), {key: 'macos-x64', version: '0.13.0'})
  assert.deepEqual(classify('Pharness_0.13.0_amd64.AppImage'), {key: 'linux-x64', version: '0.13.0'})
  for (const name of ['Pharness_0.13.0_amd64.deb', 'SHA256SUMS', 'Other_0.13.0_x64.dmg', 'Pharness__x64.dmg']) assert.equal(classify(name), null)
  assert.equal(versionOfTag('v10.0.1'), '10.0.1')
})
