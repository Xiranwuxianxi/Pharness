// Read-only local inspection helpers for stdio MCP connectors.
// Never spawns processes, executes binaries, or downloads packages.
import {accessSync, constants, statSync} from 'node:fs'
import {posix as posixPath, win32 as win32Path} from 'node:path'

const REMOTE_SPEC_RE = /^(https?:\/\/|npm:|jsr:)/i

const NPX_VALUE_FLAGS = new Set([
  '-p',
  '--package',
  '-c',
  '--call',
  '--node-options',
  '--cache',
  '--prefix',
  '--registry',
  '--userconfig',
  '--globalconfig',
  '--workspace',
  '--loglevel',
  '--otp',
  '--script-shell',
  '--shell',
])

const UVX_VALUE_FLAGS = new Set([
  '--from',
  '-p',
  '--python',
  '-w',
  '--with',
  '--with-editable',
  '--with-requirements',
  '--index',
  '--default-index',
  '--index-url',
  '--extra-index-url',
  '--find-links',
  '--cache-dir',
  '--config-file',
  '--directory',
  '--project',
  '--refresh-package',
  '--exclude-newer',
])

const DENO_SUBCOMMANDS = new Set([
  'run',
  'serve',
  'cache',
  'compile',
  'check',
  'eval',
  'info',
])

const DENO_VALUE_FLAGS = new Set([
  '-c',
  '--config',
  '--import-map',
  '--lock',
  '--node-modules-dir',
  '--env',
  '--env-file',
  '--ext',
  '--location',
  '--seed',
  '--v8-flags',
  '--cert',
  '--reload',
  '--check',
])

const VALID_HINT_CODES = ['ready', 'missing_launcher', 'may_download', 'not_stdio', 'invalid']

function baseLauncherName(command) {
  const raw = String(command ?? '').trim()
  if (!raw) return ''
  const parts = raw.split(/[\\/]/)
  const leaf = parts[parts.length - 1] || ''
  return leaf.toLowerCase().replace(/\.(cmd|exe|bat|com)$/i, '')
}

function normalizeArgs(args) {
  return Array.isArray(args) ? args.map(a => String(a)) : []
}

function extractPkgFlagValue(arg, nextArg, names) {
  for (const name of names) {
    if (arg === name) return {matched: true, value: nextArg ?? null, consumedNext: true}
    if (arg.startsWith(name + '=')) return {matched: true, value: arg.slice(name.length + 1) || null, consumedNext: false}
  }
  return {matched: false, value: null, consumedNext: false}
}

function parseNpx(args) {
  let flag = null
  let packageName = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break
    if (a === '-y' || a === '--yes' || a === '--yes=true') {
      if (!flag) flag = a
      continue
    }
    if (a === '--yes=false') {
      continue
    }
    const pkgOpt = extractPkgFlagValue(a, args[i + 1], ['-p', '--package'])
    if (pkgOpt.matched) {
      if (!packageName && pkgOpt.value) packageName = pkgOpt.value
      if (pkgOpt.consumedNext) i++
      continue
    }
    if (a.startsWith('-')) {
      if (!a.includes('=') && NPX_VALUE_FLAGS.has(a)) i++
      continue
    }
    if (!packageName) packageName = a
    break
  }
  return {usesAutoDownload: flag !== null, flag, packageName}
}

function parseBunx(args) {
  let packageName = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break
    const pkgOpt = extractPkgFlagValue(a, args[i + 1], ['-p', '--package'])
    if (pkgOpt.matched) {
      if (!packageName && pkgOpt.value) packageName = pkgOpt.value
      if (pkgOpt.consumedNext) i++
      continue
    }
    if (a.startsWith('-')) {
      continue
    }
    packageName = a
    break
  }
  return {usesAutoDownload: true, flag: 'bunx', packageName}
}

function parseUvx(args) {
  let packageName = null
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break
    const fromOpt = extractPkgFlagValue(a, args[i + 1], ['--from'])
    if (fromOpt.matched) {
      if (!packageName && fromOpt.value) packageName = fromOpt.value
      if (fromOpt.consumedNext) i++
      continue
    }
    if (a.startsWith('-')) {
      if (!a.includes('=') && UVX_VALUE_FLAGS.has(a)) i++
      continue
    }
    if (!packageName) packageName = a
    break
  }
  return {usesAutoDownload: true, flag: 'uvx', packageName}
}

function parseDeno(args) {
  let seenSubcommand = false
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a === '--') break
    if (a.startsWith('-')) {
      if (!a.includes('=') && DENO_VALUE_FLAGS.has(a)) i++
      continue
    }
    if (!seenSubcommand && DENO_SUBCOMMANDS.has(a.toLowerCase())) {
      seenSubcommand = true
      continue
    }
    const match = REMOTE_SPEC_RE.exec(a)
    if (match) {
      return {usesAutoDownload: true, flag: match[1].toLowerCase(), packageName: a}
    }
    break
  }
  return {usesAutoDownload: false, flag: null, packageName: null}
}

/**
 * Detect whether a command/args pair can trigger an implicit package or remote module download.
 * Returns `{usesAutoDownload, flag, packageName}`.
 */
export function detectAutoDownload(command, args = []) {
  const base = baseLauncherName(command)
  const list = normalizeArgs(args)
  if (base === 'npx') return parseNpx(list)
  if (base === 'bunx') return parseBunx(list)
  if (base === 'uvx') return parseUvx(list)
  if (base === 'deno') return parseDeno(list)
  return {usesAutoDownload: false, flag: null, packageName: null}
}

/**
 * Return a copy of `args` with `-y` / `--yes` (and `--yes=true`) stripped for `npx`.
 * Never mutates the input array. Only strips flags before the positional command or `--`.
 */
export function stripAutoDownloadArgs(command, args = []) {
  const list = normalizeArgs(args)
  if (baseLauncherName(command) !== 'npx') return [...list]
  const out = []
  let stop = false
  for (let i = 0; i < list.length; i++) {
    const a = list[i]
    if (stop) {
      out.push(a)
      continue
    }
    if (a === '--') {
      stop = true
      out.push(a)
      continue
    }
    if (a === '-y' || a === '--yes' || a === '--yes=true') {
      continue
    }
    out.push(a)
    if (a.startsWith('-')) {
      if (!a.includes('=') && NPX_VALUE_FLAGS.has(a) && i + 1 < list.length) {
        out.push(list[++i])
      }
      continue
    }
    stop = true
  }
  return out
}

function defaultIsFile(filePath, platform) {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return false
    if (platform !== 'win32' && !(stat.mode & 0o111)) return false
    accessSync(filePath, constants.R_OK)
    return true
  } catch {
    return false
  }
}

function makeFileCheck(isFile, platform) {
  if (typeof isFile === 'function') {
    return filePath => {
      try {
        return Boolean(isFile(filePath))
      } catch {
        return false
      }
    }
  }
  return filePath => defaultIsFile(filePath, platform)
}

function getPathDirs(env, platform) {
  const raw = platform === 'win32'
    ? String(env?.PATH ?? env?.Path ?? '')
    : String(env?.PATH ?? '')
  const sep = platform === 'win32' ? ';' : ':'
  return raw
    .split(sep)
    .map(d => d.trim().replace(/^"(.*)"$/, '$1'))
    .filter(Boolean)
}

function getWinExts(env) {
  const raw = String(env?.PATHEXT ?? env?.pathext ?? '.COM;.EXE;.BAT;.CMD')
  const exts = raw.split(';').map(e => e.trim()).filter(Boolean)
  return exts.length ? exts : ['.COM', '.EXE', '.BAT', '.CMD']
}

function candidateFileNames(name, env, platform) {
  if (platform !== 'win32') return [name]
  const exts = getWinExts(env)
  const lowerName = name.toLowerCase()
  if (exts.some(ext => lowerName.endsWith(ext.toLowerCase()))) return [name]
  const out = []
  for (const ext of exts) {
    out.push(name + ext)
    const lowerExt = ext.toLowerCase()
    if (lowerExt !== ext) out.push(name + lowerExt)
  }
  return out
}

function hasPathSeparator(name) {
  return name.includes('/') || name.includes('\\')
}

function resolveBinary(name, {env, platform, checkFile}) {
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const names = candidateFileNames(name, env, platform)
  if (hasPathSeparator(name) || pathMod.isAbsolute(name)) {
    for (const candidate of names) {
      if (checkFile(candidate)) return candidate
    }
    return null
  }
  const dirs = getPathDirs(env, platform)
  for (const dir of dirs) {
    for (const candidate of names) {
      const full = pathMod.join(dir, candidate)
      if (checkFile(full)) return full
    }
  }
  return null
}

function stripPackageVersion(spec) {
  let clean = String(spec ?? '').trim()
  if (!clean) return ''
  clean = clean.replace(/^(npm:|jsr:)/i, '')
  if (clean.startsWith('@')) {
    const verIdx = clean.indexOf('@', 1)
    if (verIdx > 0) clean = clean.slice(0, verIdx)
  } else {
    const verIdx = clean.indexOf('@')
    if (verIdx > 0) clean = clean.slice(0, verIdx)
  }
  return clean
}

function candidateBinNames(packageName) {
  if (!packageName || /^https?:\/\//i.test(packageName)) return []
  const clean = stripPackageVersion(packageName)
  if (!clean) return []
  const slashIdx = clean.lastIndexOf('/')
  const base = slashIdx >= 0 ? clean.slice(slashIdx + 1) : clean
  if (!base) return []
  const names = [base]
  if (clean.startsWith('@modelcontextprotocol/server-') && !base.startsWith('mcp-')) {
    names.push('mcp-' + base)
  }
  return names
}

function findLocalPackageBin(packageName, {env, platform, checkFile, localBinDirs}) {
  const bins = candidateBinNames(packageName)
  if (!bins.length) return null
  const pathMod = platform === 'win32' ? win32Path : posixPath
  const extraDirs = Array.isArray(localBinDirs)
    ? localBinDirs.filter(d => typeof d === 'string' && d.trim()).map(d => d.trim())
    : []
  const dirs = [...extraDirs, ...getPathDirs(env, platform)]
  for (const dir of dirs) {
    for (const bin of bins) {
      const names = candidateFileNames(bin, env, platform)
      for (const candidate of names) {
        const full = pathMod.join(dir, candidate)
        if (checkFile(full)) return full
      }
    }
  }
  return null
}

/**
 * Inspect a connector catalog entry without executing or downloading anything.
 * Returns `{slug, transport, launcher, launcherFound, resolvedLauncher,
 *   usesAutoDownload, packageName, needsDownload, hintCode}`.
 */
export function inspectStdioConnector(
  entry,
  {env = process.env, platform = process.platform, isFile, localBinDirs = []} = {},
) {
  const slug = entry && typeof entry === 'object' && typeof entry.slug === 'string' && entry.slug.trim()
    ? entry.slug.trim()
    : null
  const transport = entry && typeof entry === 'object' && typeof entry.transport === 'string' && entry.transport.trim()
    ? entry.transport.trim()
    : null

  const base = {
    slug,
    transport,
    launcher: null,
    launcherFound: false,
    resolvedLauncher: null,
    usesAutoDownload: false,
    packageName: null,
    needsDownload: false,
    hintCode: 'invalid',
  }

  if (!slug || !transport) return base
  if (transport !== 'stdio') return {...base, hintCode: 'not_stdio'}

  const launcher = typeof entry.command === 'string' ? entry.command.trim() : ''
  if (!launcher) return base
  if (entry.args !== undefined && (!Array.isArray(entry.args) || entry.args.some(a => typeof a !== 'string'))) {
    return {...base, launcher}
  }
  const args = Array.isArray(entry.args) ? entry.args : []

  const auto = detectAutoDownload(launcher, args)
  const checkFile = makeFileCheck(isFile, platform)
  const resolvedLauncher = resolveBinary(launcher, {env, platform, checkFile})
  const launcherFound = resolvedLauncher !== null

  let localPkgBin = null
  if (auto.usesAutoDownload && auto.packageName) {
    localPkgBin = findLocalPackageBin(auto.packageName, {env, platform, checkFile, localBinDirs})
  }
  const needsDownload = auto.usesAutoDownload && !localPkgBin

  let hintCode
  if (!launcherFound) {
    hintCode = 'missing_launcher'
  } else if (needsDownload) {
    hintCode = 'may_download'
  } else {
    hintCode = 'ready'
  }

  return {
    slug,
    transport,
    launcher,
    launcherFound,
    resolvedLauncher,
    usesAutoDownload: auto.usesAutoDownload,
    packageName: auto.packageName,
    needsDownload,
    hintCode,
  }
}

export {VALID_HINT_CODES}
