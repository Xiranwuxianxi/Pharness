#!/usr/bin/env node
// Builds latest.json for a GitHub Release from the downloaded installer artifacts.
// Usage: node scripts/release-manifest.mjs --tag vX.Y.Z --dir <artifacts> --out <latest.json> [--notes-file <file>] [--pub-date <ISO>]
// Fails (exit 1) when the tag is malformed, a platform installer is missing or ambiguous,
// or an installer name carries a different version than the tag.
import {createHash} from 'node:crypto'
import {createReadStream, readFileSync, readdirSync, statSync, writeFileSync} from 'node:fs'
import {join, resolve, relative} from 'node:path'
import {fileURLToPath} from 'node:url'

// Tauri bundle names: NSIS, two dmg architectures and the AppImage. The deb is uploaded but not listed.
export const TARGETS = [
  {key: 'linux-x64', suffix: '_amd64.AppImage'},
  {key: 'macos-arm64', suffix: '_aarch64.dmg'},
  {key: 'macos-x64', suffix: '_x64.dmg'},
  {key: 'windows-x64', suffix: '_x64-setup.exe'},
]
const PRODUCT = 'Pharness_'
const VERSION = /^\d+\.\d+\.\d+$/

function walk(dir, out = []) {
  for (const entry of readdirSync(dir, {withFileTypes: true})) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) walk(path, out)
    else if (entry.isFile()) out.push(path)
  }
  return out
}

async function sha256(path) {
  const hash = createHash('sha256')
  for await (const block of createReadStream(path)) hash.update(block)
  return hash.digest('hex')
}

/** Splits an installer file name into its target and version, or returns null. */
export function classify(name) {
  if (!name.startsWith(PRODUCT)) return null
  for (const {key, suffix} of TARGETS) {
    if (name.endsWith(suffix) && name.length > PRODUCT.length + suffix.length) {
      return {key, version: name.slice(PRODUCT.length, -suffix.length)}
    }
  }
  return null
}

export function versionOfTag(tag) {
  const m = /^v(\d+\.\d+\.\d+)$/.exec(String(tag ?? ''))
  if (!m) throw Error(`Invalid tag "${tag}": expected vMAJOR.MINOR.PATCH`)
  return m[1]
}

export async function buildManifest({tag, dir, notes = '', pubDate}) {
  const version = versionOfTag(tag)
  if (!dir) throw Error('Missing --dir')
  let files
  try { files = walk(resolve(dir)) } catch (e) { throw Error(`Cannot read artifacts directory ${dir}: ${e.message}`) }
  const found = new Map()
  const problems = []
  for (const path of files.sort()) {
    const name = path.split(/[\\/]/).pop()
    const hit = classify(name)
    if (!hit) continue
    if (hit.version !== version) {
      problems.push(`${relative(resolve(dir), path)} has version "${hit.version}", expected ${version}`)
      continue
    }
    const asset = {name, sha256: await sha256(path), size: statSync(path).size}
    if (asset.size < 1) { problems.push(`${name} is empty`); continue }
    const before = found.get(hit.key)
    // The same installer may appear twice (for example in a re-run); identical copies are fine.
    if (before && (before.name !== asset.name || before.sha256 !== asset.sha256)) {
      problems.push(`More than one installer for ${hit.key}: ${before.name}, ${asset.name}`)
      continue
    }
    found.set(hit.key, asset)
  }
  for (const {key, suffix} of TARGETS) {
    if (!found.has(key)) problems.push(`Missing ${key} installer (${PRODUCT}${version}${suffix})`)
  }
  if (problems.length) throw Error(problems.join('\n'))
  const assets = {}
  for (const {key} of TARGETS) {
    const a = found.get(key)
    assets[key] = {name: a.name, sha256: a.sha256, size: a.size}
  }
  const date = pubDate ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  if (Number.isNaN(Date.parse(date))) throw Error(`Invalid --pub-date "${pubDate}"`)
  return {version, pubDate: date, notes: String(notes).replace(/\r\n?/g, '\n'), assets}
}

export function render(manifest) {
  return JSON.stringify(manifest, null, 2) + '\n'
}

export function parseArgs(argv) {
  const known = new Set(['--tag', '--dir', '--out', '--notes-file', '--pub-date'])
  const args = {}
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]
    if (!known.has(flag)) throw Error(`Unknown argument: ${flag}`)
    const value = argv[++i]
    if (value === undefined || value.startsWith('--')) throw Error(`Missing value for ${flag}`)
    args[flag.slice(2)] = value
  }
  for (const need of ['tag', 'dir', 'out']) if (!args[need]) throw Error(`Missing --${need}`)
  return args
}

export async function main(argv) {
  const args = parseArgs(argv)
  const notes = args['notes-file'] ? readFileSync(args['notes-file'], 'utf8') : ''
  const manifest = await buildManifest({tag: args.tag, dir: args.dir, notes, pubDate: args['pub-date']})
  writeFileSync(args.out, render(manifest))
  return manifest
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  try {
    const manifest = await main(process.argv.slice(2))
    for (const [key, a] of Object.entries(manifest.assets)) console.log(`${key}: ${a.name} ${a.size} ${a.sha256}`)
  } catch (e) {
    console.error('release-manifest: ' + e.message)
    process.exitCode = 1
  }
}
