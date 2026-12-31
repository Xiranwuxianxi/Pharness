// Pure logic module for Pharness v0.18 work items, review parsing,
// verifiable checks, continuation controller, and read-only git watchdog.
// Zero third-party dependencies; injectable IO; ASCII/English error codes only.
import {execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {createReadStream, lstatSync, realpathSync} from 'node:fs'
import {lstat, open, readdir, stat} from 'node:fs/promises'
import {basename, isAbsolute, join, relative, resolve, sep} from 'node:path'

export const CHECK_TYPES = Object.freeze([
  'path_exists',
  'path_changed',
  'git_clean',
  'file_contains',
])

export const RULE_ACTIONS = Object.freeze([
  'run.continue',
  'notify.im',
  'ask.im',
  'agent.dispatch',
  'memory.lesson',
  'check.review',
])

export const RULE_VALUES = Object.freeze(['allow', 'approve', 'deny'])

export const DEFAULT_RULES = Object.freeze({
  'run.continue': 'approve',
  'notify.im': 'approve',
  'ask.im': 'approve',
  'agent.dispatch': 'approve',
  'memory.lesson': 'approve',
  'check.review': 'approve',
})

export const HARD_DENY = Object.freeze([
  'channel.update',
  'channel.create',
  'channel.delete',
  'permission.write',
  'permission.grant',
  'delete',
  'file.delete',
  'bot.delete',
  'git.push',
  'key.read',
  'secret.read',
  'shell.exec',
])

export const REVIEW_VERDICTS = Object.freeze([
  'done',
  'progress',
  'blocked',
  'no_progress',
])

export const LIMITS = Object.freeze({
  checks: 5,
  checkPath: 200,
  checkText: 200,
  checkBaseline: 128,
  checkDetail: 200,
  reviewJson: 4000,
  evidenceCount: 5,
  evidenceItem: 200,
  lesson: 200,
  nextTitle: 120,
  nextBrief: 1500,
  askQuestion: 500,
  askOptions: 6,
  askOptionItem: 80,
  title: 200,
  note: 4000,
  doneMeans: 2000,
  readMaxBytes: 64 * 1024,
  watchSuggestions: 20,
  watchTitle: 120,
  watchWhy: 300,
})

const CHECK_TYPE_SET = new Set(CHECK_TYPES)
const RULE_ACTION_SET = new Set(RULE_ACTIONS)
const RULE_VALUE_SET = new Set(RULE_VALUES)
const HARD_DENY_SET = new Set(HARD_DENY)
const VERDICT_SET = new Set(REVIEW_VERDICTS)

const CONTROL_CHARS = /[\x00-\x1f\x7f]/
const SENSITIVE_NAME = /^(?:\.env(?:\..*)?|.*\.(?:pem|key|p12|pfx|kdbx)|.*secret.*|.*credential.*|id_rsa.*|id_ed25519.*|\.npmrc|\.pypirc|\.netrc)$/i
const IGNORED_DIRS = new Set([
  '.git',
  'node_modules',
  'target',
  'dist',
  'build',
  '.venv',
  'venv',
  '__pycache__',
  'vendor',
  '.next',
  '.cache',
  'coverage',
])
const GIT_BASE = Object.freeze([
  '--no-optional-locks',
  '-c',
  'core.fsmonitor=false',
  '-c',
  'core.quotePath=false',
])
const CONFLICT_CODES = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const HASH_MAX_FILES = 500
const HASH_MAX_DEPTH = 8
const GIT_TIMEOUT_MS = 3000

const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const charLen = s => Array.from(String(s)).length

function clipChars(text, max) {
  const chars = Array.from(String(text ?? ''))
  if (chars.length <= max) return chars.join('')
  return chars.slice(0, Math.max(0, max)).join('')
}

export function isHardDenied(action) {
  if (typeof action !== 'string') return false
  return HARD_DENY_SET.has(action.trim().toLowerCase())
}

export function isSensitive(rel) {
  return String(rel ?? '')
    .split(/[\\/]+/)
    .filter(Boolean)
    .some(part => SENSITIVE_NAME.test(part))
}

function normalizeRelPath(raw) {
  if (typeof raw !== 'string') return null
  if (CONTROL_CHARS.test(raw)) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  let p = trimmed.replace(/\\/g, '/')
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) return null
  if (p.endsWith('/') && !p.endsWith('//')) p = p.slice(0, -1)
  if (!p) return null
  if (charLen(p) > LIMITS.checkPath) return null
  const segs = p.split('/')
  if (segs.some(seg => seg === '' || seg === '.' || seg === '..')) return null
  return p
}

function validateSingleCheck(item) {
  if (!isPlainObject(item)) return {ok: false, error: 'check_invalid'}
  if (typeof item.type !== 'string' || !CHECK_TYPE_SET.has(item.type)) {
    return {ok: false, error: 'check_type_invalid'}
  }
  const type = item.type
  if (type === 'path_exists') {
    const path = normalizeRelPath(item.path)
    if (!path) return {ok: false, error: 'check_path_invalid'}
    return {ok: true, value: {type, path}}
  }
  if (type === 'file_contains') {
    const path = normalizeRelPath(item.path)
    if (!path) return {ok: false, error: 'check_path_invalid'}
    if (typeof item.text !== 'string' || item.text.includes('\0')) {
      return {ok: false, error: 'check_text_invalid'}
    }
    const len = charLen(item.text)
    if (len < 1 || len > LIMITS.checkText) {
      return {ok: false, error: 'check_text_invalid'}
    }
    return {ok: true, value: {type, path, text: item.text}}
  }
  if (type === 'path_changed') {
    const out = {type}
    if (item.path !== undefined && item.path !== null) {
      const path = normalizeRelPath(item.path)
      if (!path) return {ok: false, error: 'check_path_invalid'}
      out.path = path
    }
    if (item.baseline !== undefined && item.baseline !== null) {
      if (
        typeof item.baseline !== 'string' ||
        CONTROL_CHARS.test(item.baseline) ||
        item.baseline.length < 1 ||
        item.baseline.length > LIMITS.checkBaseline
      ) {
        return {ok: false, error: 'check_baseline_invalid'}
      }
      out.baseline = item.baseline
    }
    return {ok: true, value: out}
  }
  // git_clean
  const out = {type}
  if (item.path !== undefined && item.path !== null) {
    const path = normalizeRelPath(item.path)
    if (!path) return {ok: false, error: 'check_path_invalid'}
    out.path = path
  }
  return {ok: true, value: out}
}

export function validateChecks(checks) {
  if (!Array.isArray(checks)) return {ok: false, error: 'checks_invalid'}
  if (checks.length > LIMITS.checks) return {ok: false, error: 'checks_too_many'}
  const out = []
  for (const item of checks) {
    const res = validateSingleCheck(item)
    if (!res.ok) return res
    out.push(res.value)
  }
  return {ok: true, value: out}
}

export function validateReview(obj) {
  if (!isPlainObject(obj)) return {ok: false, error: 'review_invalid'}
  if (typeof obj.verdict !== 'string' || !VERDICT_SET.has(obj.verdict)) {
    return {ok: false, error: 'review_verdict_invalid'}
  }
  const value = {verdict: obj.verdict}

  if (obj.evidence !== undefined && obj.evidence !== null) {
    if (!Array.isArray(obj.evidence)) {
      return {ok: false, error: 'review_evidence_invalid'}
    }
    if (obj.evidence.length > LIMITS.evidenceCount) {
      return {ok: false, error: 'review_evidence_too_many'}
    }
    const list = []
    for (const entry of obj.evidence) {
      if (typeof entry !== 'string') {
        return {ok: false, error: 'review_evidence_invalid'}
      }
      if (charLen(entry) > LIMITS.evidenceItem) {
        return {ok: false, error: 'review_evidence_too_long'}
      }
      const trimmed = entry.trim()
      if (!trimmed) return {ok: false, error: 'review_evidence_invalid'}
      list.push(trimmed)
    }
    value.evidence = list
  }

  if (obj.lesson !== undefined && obj.lesson !== null) {
    if (typeof obj.lesson !== 'string') {
      return {ok: false, error: 'review_lesson_invalid'}
    }
    if (charLen(obj.lesson) > LIMITS.lesson) {
      return {ok: false, error: 'review_lesson_too_long'}
    }
    const trimmed = obj.lesson.trim()
    if (trimmed) value.lesson = trimmed
  }

  if (obj.next !== undefined && obj.next !== null) {
    if (!isPlainObject(obj.next)) {
      return {ok: false, error: 'review_next_invalid'}
    }
    if (typeof obj.next.title !== 'string') {
      return {ok: false, error: 'review_next_title_invalid'}
    }
    if (charLen(obj.next.title) > LIMITS.nextTitle) {
      return {ok: false, error: 'review_next_title_too_long'}
    }
    const title = obj.next.title.trim()
    if (!title) return {ok: false, error: 'review_next_title_invalid'}
    let brief = ''
    if (obj.next.brief !== undefined && obj.next.brief !== null) {
      if (typeof obj.next.brief !== 'string') {
        return {ok: false, error: 'review_next_brief_invalid'}
      }
      if (charLen(obj.next.brief) > LIMITS.nextBrief) {
        return {ok: false, error: 'review_next_brief_too_long'}
      }
      brief = obj.next.brief.trim()
    }
    value.next = {title, brief}
  }

  if (obj.ask !== undefined && obj.ask !== null) {
    if (!isPlainObject(obj.ask)) {
      return {ok: false, error: 'review_ask_invalid'}
    }
    if (typeof obj.ask.question !== 'string') {
      return {ok: false, error: 'review_ask_question_invalid'}
    }
    if (charLen(obj.ask.question) > LIMITS.askQuestion) {
      return {ok: false, error: 'review_ask_question_too_long'}
    }
    const question = obj.ask.question.trim()
    if (!question) return {ok: false, error: 'review_ask_question_invalid'}
    const askOut = {question}
    if (obj.ask.options !== undefined && obj.ask.options !== null) {
      if (!Array.isArray(obj.ask.options)) {
        return {ok: false, error: 'review_ask_options_invalid'}
      }
      if (obj.ask.options.length > LIMITS.askOptions) {
        return {ok: false, error: 'review_ask_options_too_many'}
      }
      const opts = []
      for (const opt of obj.ask.options) {
        if (typeof opt !== 'string') {
          return {ok: false, error: 'review_ask_option_invalid'}
        }
        if (charLen(opt) > LIMITS.askOptionItem) {
          return {ok: false, error: 'review_ask_option_too_long'}
        }
        const t = opt.trim()
        if (!t) return {ok: false, error: 'review_ask_option_invalid'}
        opts.push(t)
      }
      askOut.options = opts
    }
    value.ask = askOut
  }

  let serialized
  try {
    serialized = JSON.stringify(value)
  } catch {
    return {ok: false, error: 'review_invalid'}
  }
  if (serialized.length > LIMITS.reviewJson) {
    return {ok: false, error: 'review_too_large'}
  }
  return {ok: true, value}
}

export function validateRules(rules) {
  if (!isPlainObject(rules)) return {ok: false, error: 'rules_invalid'}
  const out = {...DEFAULT_RULES}
  for (const [key, val] of Object.entries(rules)) {
    if (isHardDenied(key)) return {ok: false, error: 'rule_hard_denied'}
    if (!RULE_ACTION_SET.has(key)) {
      return {ok: false, error: 'rule_action_invalid'}
    }
    if (typeof val !== 'string' || !RULE_VALUE_SET.has(val)) {
      return {ok: false, error: 'rule_value_invalid'}
    }
    out[key] = val
  }
  return {ok: true, value: out}
}

function scanFencedBlocks(text) {
  const blocks = []
  let openBlock = null
  let offset = 0
  const len = text.length

  while (offset <= len) {
    let nl = text.indexOf('\n', offset)
    let lineEnd
    let nextOffset
    if (nl === -1) {
      lineEnd = len
      nextOffset = len + 1
    } else {
      lineEnd = nl > offset && text[nl - 1] === '\r' ? nl - 1 : nl
      nextOffset = nl + 1
    }
    const line = text.slice(offset, lineEnd)

    if (!openBlock) {
      const m = /^[ ]{0,3}(`{3,}|~{3,})([^\r\n]*)$/.exec(line)
      if (m) {
        const fence = m[1]
        const info = m[2]
        // CommonMark: backtick fence info strings cannot contain backticks.
        if (!(fence[0] === '`' && info.includes('`'))) {
          openBlock = {
            startOffset: offset,
            fenceChar: fence[0],
            fenceLen: fence.length,
            info: info.trim(),
            bodyStart: nl === -1 ? len : nl + 1,
          }
        }
      }
    } else {
      const m = /^[ ]{0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
      if (m && m[1][0] === openBlock.fenceChar && m[1].length >= openBlock.fenceLen) {
        blocks.push({
          closed: true,
          startOffset: openBlock.startOffset,
          endOffset: nl === -1 ? len : nl + 1,
          info: openBlock.info,
          content: text.slice(openBlock.bodyStart, offset),
        })
        openBlock = null
      }
    }

    if (nl === -1) break
    offset = nextOffset
  }

  if (openBlock) {
    blocks.push({
      closed: false,
      startOffset: openBlock.startOffset,
      endOffset: len,
      info: openBlock.info,
      content: text.slice(openBlock.bodyStart, len),
    })
  }
  return blocks
}

export function parseReview(text) {
  if (typeof text !== 'string') return {ok: false, stripped: ''}
  try {
    const blocks = scanFencedBlocks(text)
    if (!blocks.length) return {ok: false, stripped: text}
    const last = blocks[blocks.length - 1]
    if (!last.closed || last.info !== 'pharness-review') {
      return {ok: false, stripped: text}
    }
    const raw = last.content.trim()
    if (!raw || raw.length > LIMITS.reviewJson) {
      return {ok: false, stripped: text}
    }
    let parsed
    try {
      parsed = JSON.parse(raw)
    } catch {
      return {ok: false, stripped: text}
    }
    const checked = validateReview(parsed)
    if (!checked.ok) return {ok: false, stripped: text}
    const before = text.slice(0, last.startOffset)
    const after = text.slice(last.endOffset)
    const stripped = (before + after).trim()
    return {ok: true, review: checked.value, stripped}
  } catch {
    return {ok: false, stripped: text}
  }
}

function canonicalRealpath(p) {
  const raw = typeof realpathSync.native === 'function'
    ? realpathSync.native(p)
    : realpathSync(p)
  if (process.platform === 'win32' && raw.startsWith('\\\\?\\') && !raw.startsWith('\\\\?\\UNC\\')) {
    return raw.slice(4)
  }
  return raw
}

function drivePrefix(p) {
  const m = /^([a-zA-Z]:)/.exec(p)
  return m ? m[1] : ''
}

function isInsideDir(realBase, candidate) {
  if (process.platform === 'win32') {
    const bDrive = drivePrefix(realBase)
    const cDrive = drivePrefix(candidate)
    if (bDrive !== cDrive) return false
  }
  const baseWithSep = realBase.endsWith(sep) ? realBase : realBase + sep
  if (candidate !== realBase && !candidate.startsWith(baseWithSep)) return false
  const rel = relative(realBase, candidate)
  if (rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel)) return false
  return true
}

export function safeRelPath(workdir, rel) {
  if (typeof workdir !== 'string' || !workdir.trim() || CONTROL_CHARS.test(workdir)) {
    return null
  }
  const normRel = normalizeRelPath(rel)
  if (!normRel) return null

  let realWorkdir
  try {
    realWorkdir = canonicalRealpath(resolve(workdir))
  } catch {
    return null
  }

  let cur = realWorkdir
  const segs = normRel.split('/')
  for (let i = 0; i < segs.length; i++) {
    cur = join(cur, segs[i])
    let st
    try {
      st = lstatSync(cur)
    } catch (e) {
      if (e && e.code === 'ENOENT') {
        const tail = segs.slice(i + 1)
        const finalPath = tail.length ? join(cur, ...tail) : cur
        return isInsideDir(realWorkdir, finalPath) ? finalPath : null
      }
      return null
    }
    let realCur
    try {
      realCur = canonicalRealpath(cur)
    } catch {
      return null
    }
    if (!isInsideDir(realWorkdir, realCur)) return null
    if (st.isSymbolicLink()) cur = realCur
  }
  return isInsideDir(realWorkdir, cur) ? cur : null
}

function hashFileStream(filePath) {
  return new Promise((resolveHash, rejectHash) => {
    const h = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', chunk => h.update(chunk))
    stream.on('error', rejectHash)
    stream.on('end', () => resolveHash(h.digest('hex')))
  })
}

async function hashDirectory(rootDir, sensitiveFn) {
  const files = []
  async function walk(abs, depth) {
    if (files.length >= HASH_MAX_FILES || depth > HASH_MAX_DEPTH) return
    let entries
    try {
      entries = await readdir(abs, {withFileTypes: true})
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const entry of entries) {
      if (files.length >= HASH_MAX_FILES) return
      const full = join(abs, entry.name)
      let st
      try {
        st = await lstat(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      const rel = relative(rootDir, full).split(sep).join('/')
      if (sensitiveFn(rel)) continue
      if (st.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue
        await walk(full, depth + 1)
      } else if (st.isFile()) {
        files.push([rel, full])
      }
    }
  }
  await walk(rootDir, 0)
  files.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
  const outer = createHash('sha256')
  for (const [rel, full] of files) {
    const fh = await hashFileStream(full)
    outer.update(rel)
    outer.update('\0')
    outer.update(fh)
    outer.update('\n')
  }
  return outer.digest('hex')
}

function execGit(cwd, args, opts = {}) {
  const cmd = opts.git || 'git'
  return new Promise((resolveOut, rejectOut) => {
    execFile(
      cmd,
      [...GIT_BASE, ...args],
      {
        cwd,
        timeout: opts.timeout ?? GIT_TIMEOUT_MS,
        maxBuffer: 512 * 1024,
        windowsHide: true,
        encoding: 'utf8',
        env: {
          ...process.env,
          GIT_OPTIONAL_LOCKS: '0',
          GIT_TERMINAL_PROMPT: '0',
          LC_ALL: 'C',
        },
      },
      (error, stdout) => {
        if (error) rejectOut(error)
        else resolveOut(stdout)
      },
    )
  })
}

export function createDefaultIo(workdir, opts = {}) {
  const customSensitive = typeof opts.sensitive === 'function' ? opts.sensitive : null
  const sensitiveFn = rel => isSensitive(rel) || (customSensitive ? Boolean(customSensitive(rel)) : false)

  function resolveWorkdir() {
    if (typeof workdir !== 'string' || !workdir.trim() || CONTROL_CHARS.test(workdir)) {
      return null
    }
    try {
      return canonicalRealpath(resolve(workdir))
    } catch {
      return null
    }
  }

  return {
    isSensitive: sensitiveFn,
    async exists(rel) {
      const abs = safeRelPath(workdir, rel)
      if (!abs || sensitiveFn(rel)) return false
      try {
        await lstat(abs)
        return true
      } catch {
        return false
      }
    },
    async readText(rel, maxBytes = LIMITS.readMaxBytes) {
      const abs = safeRelPath(workdir, rel)
      if (!abs || sensitiveFn(rel)) return null
      const limit = Math.max(0, Math.min(Number(maxBytes) || LIMITS.readMaxBytes, LIMITS.readMaxBytes))
      let handle
      try {
        const st = await stat(abs)
        if (!st.isFile()) return null
        handle = await open(abs, 'r')
        const toRead = Math.min(st.size, limit)
        const buf = Buffer.alloc(toRead)
        const {bytesRead} = await handle.read(buf, 0, toRead, 0)
        return buf.subarray(0, bytesRead).toString('utf8')
      } catch {
        return null
      } finally {
        await handle?.close().catch(() => {})
      }
    },
    async hash(rel) {
      if (rel === undefined || rel === null || rel === '') {
        const realDir = resolveWorkdir()
        if (!realDir) return null
        try {
          const st = await stat(realDir)
          if (!st.isDirectory()) return null
          return await hashDirectory(realDir, sensitiveFn)
        } catch {
          return null
        }
      }
      if (sensitiveFn(rel)) return null
      const abs = safeRelPath(workdir, rel)
      if (!abs) return null
      try {
        const st = await stat(abs)
        if (st.isFile()) return await hashFileStream(abs)
        if (st.isDirectory()) return await hashDirectory(abs, sensitiveFn)
        return null
      } catch {
        return null
      }
    },
    async gitStatus(paths) {
      const realDir = resolveWorkdir()
      if (!realDir) throw new Error('no_workdir')
      const args = ['status', '--porcelain']
      if (Array.isArray(paths) && paths.length > 0) {
        const safeArgs = []
        for (const p of paths) {
          const norm = normalizeRelPath(p)
          if (!norm) throw new Error('check_path_invalid')
          if (!safeRelPath(workdir, norm)) throw new Error('check_path_invalid')
          safeArgs.push(':(literal)' + norm)
        }
        args.push('--', ...safeArgs)
      }
      return await execGit(realDir, args, opts)
    },
    async gitWorktreeList() {
      const realDir = resolveWorkdir()
      if (!realDir) throw new Error('no_workdir')
      return await execGit(realDir, ['worktree', 'list', '--porcelain'], opts)
    },
  }
}

function makeSensitiveChecker(io, opts) {
  const extra = opts?.sensitive
  const ioFn = typeof io?.isSensitive === 'function' ? io.isSensitive : null
  return rel => {
    if (isSensitive(rel)) return true
    if (ioFn && Boolean(ioFn(rel))) return true
    if (typeof extra === 'function' && Boolean(extra(rel))) return true
    if (extra instanceof RegExp && extra.test(String(rel ?? ''))) return true
    if (Array.isArray(extra)) {
      const s = String(rel ?? '')
      for (const pat of extra) {
        if (typeof pat === 'string' && s.toLowerCase().includes(pat.toLowerCase())) return true
        if (pat instanceof RegExp && pat.test(s)) return true
      }
    }
    return false
  }
}

function parsePorcelainStatus(text) {
  const rawLines = String(text ?? '').split(/\r?\n/).filter(l => l.length > 0)
  const files = []
  const conflicts = []
  let branchHeader = null
  for (const line of rawLines) {
    if (line.startsWith('## ')) {
      branchHeader = line.slice(3)
      continue
    }
    if (line.length < 3) continue
    const code = line.slice(0, 2)
    files.push(line)
    if (CONFLICT_CODES.has(code)) conflicts.push(line)
  }
  return {files, conflicts, branchHeader}
}

export async function evaluateChecks(checks, io, opts = {}) {
  if (!Array.isArray(checks)) {
    return {passAll: false, results: [], checks: []}
  }
  const workdir = opts?.workdir
  const defaultIo = createDefaultIo(workdir, opts)
  const effectiveIo = io && typeof io === 'object' ? {...defaultIo, ...io} : defaultIo
  const sensitiveCheck = makeSensitiveChecker(io, opts)

  const results = []
  const nextChecks = []

  for (let idx = 0; idx < checks.length; idx++) {
    const rawCheck = checks[idx]
    if (idx >= LIMITS.checks) {
      const fallbackType = typeof rawCheck?.type === 'string' ? clipChars(rawCheck.type, 40) : 'unknown'
      results.push({
        type: fallbackType,
        pass: false,
        detail: 'checks_too_many',
      })
      nextChecks.push(isPlainObject(rawCheck) ? {...rawCheck} : rawCheck)
      continue
    }
    const validated = validateSingleCheck(rawCheck)
    if (!validated.ok) {
      const fallbackType = typeof rawCheck?.type === 'string' ? clipChars(rawCheck.type, 40) : 'unknown'
      results.push({
        type: fallbackType,
        pass: false,
        detail: clipChars(validated.error, LIMITS.checkDetail),
      })
      nextChecks.push(isPlainObject(rawCheck) ? {...rawCheck} : rawCheck)
      continue
    }

    const check = validated.value
    let updatedCheck = {...check}
    let pass = false
    let detail = 'failed'

    try {
      if (check.path && sensitiveCheck(check.path)) {
        pass = false
        detail = 'sensitive'
      } else if (check.type === 'path_exists') {
        const ok = Boolean(await effectiveIo.exists(check.path))
        pass = ok
        detail = ok ? 'exists' : 'missing'
      } else if (check.type === 'path_changed') {
        const currentHash = await effectiveIo.hash(check.path ?? '')
        if (typeof currentHash !== 'string' || !currentHash) {
          pass = false
          detail = 'not_found'
        } else if (!check.baseline) {
          updatedCheck = {...check, baseline: currentHash}
          pass = false
          detail = 'baseline_recorded'
        } else {
          pass = currentHash !== check.baseline
          detail = pass ? 'changed' : 'unchanged'
        }
      } else if (check.type === 'git_clean') {
        const rawStatus = await effectiveIo.gitStatus(check.path ? [check.path] : undefined)
        let statusText = null
        if (typeof rawStatus === 'string') {
          statusText = rawStatus
        } else if (isPlainObject(rawStatus)) {
          if (rawStatus.ok === false) {
            pass = false
            detail = clipChars(rawStatus.error || 'git_error', LIMITS.checkDetail)
          } else if (typeof rawStatus.stdout === 'string') {
            statusText = rawStatus.stdout
          } else if (typeof rawStatus.output === 'string') {
            statusText = rawStatus.output
          }
        }
        if (statusText !== null) {
          const parsed = parsePorcelainStatus(statusText)
          if (parsed.conflicts.length > 0) {
            pass = false
            detail = 'git_conflicts:' + parsed.conflicts.length
          } else if (parsed.files.length > 0) {
            pass = false
            detail = 'git_dirty:' + parsed.files.length
          } else {
            pass = true
            detail = 'clean'
          }
        } else if (detail === 'failed') {
          pass = false
          detail = 'git_unavailable'
        }
      } else if (check.type === 'file_contains') {
        const content = await effectiveIo.readText(check.path, LIMITS.readMaxBytes)
        if (typeof content !== 'string') {
          pass = false
          detail = 'unreadable'
        } else {
          const buf = Buffer.from(content, 'utf8')
          const bounded = buf.length > LIMITS.readMaxBytes
            ? buf.subarray(0, LIMITS.readMaxBytes).toString('utf8')
            : content
          pass = bounded.includes(check.text)
          detail = pass ? 'matched' : 'not_found'
        }
      }
    } catch {
      pass = false
      detail = check.type === 'git_clean' ? 'git_unavailable' : 'io_error'
    }

    results.push({
      type: check.type,
      pass,
      detail: clipChars(detail, LIMITS.checkDetail),
    })
    nextChecks.push(updatedCheck)
  }

  return {
    passAll: results.every(r => r.pass),
    results,
    checks: nextChecks,
  }
}

function buildNextRun(validReview, item) {
  if (validReview?.next) {
    return {
      title: validReview.next.title,
      brief: validReview.next.brief,
    }
  }
  const fallbackTitle = typeof item?.title === 'string' && item.title.trim()
    ? clipChars(item.title.trim(), LIMITS.nextTitle)
    : 'Continue work item'
  return {title: fallbackTitle, brief: ''}
}

function buildQuestion(validReview, defaultText, defaultOptions = []) {
  if (validReview?.ask) {
    return {
      text: validReview.ask.question,
      options: Array.isArray(validReview.ask.options) ? [...validReview.ask.options] : [],
    }
  }
  return {
    text: clipChars(defaultText, LIMITS.askQuestion),
    options: [...defaultOptions],
  }
}

export function decide({
  item = {},
  review = null,
  checksResult = null,
  rules = null,
  runOk = false,
  autoRunsToday = 0,
  maxChain = 3,
  maxDailyAuto = 6,
  stallLimit = 2,
  attempts = [],
  error = '',
  hardBoundary = '',
  action = '',
  observed = '',
} = {}) {
  const curChain = Number.isFinite(item?.chain) && item.chain >= 0 ? Math.trunc(item.chain) : 0
  const curStall = Number.isFinite(item?.stall) && item.stall >= 0 ? Math.trunc(item.stall) : 0
  const paused = Boolean(item?.paused)
  const dailyAuto = Number.isFinite(autoRunsToday) && autoRunsToday >= 0 ? Math.trunc(autoRunsToday) : 0
  const chainCap = Number.isFinite(maxChain) && maxChain >= 0 ? Math.trunc(maxChain) : 3
  const dailyCap = Number.isFinite(maxDailyAuto) && maxDailyAuto >= 0 ? Math.trunc(maxDailyAuto) : 6
  const stallCap = Number.isFinite(stallLimit) && stallLimit >= 1 ? Math.trunc(stallLimit) : 2

  const validatedRules = isPlainObject(rules) ? validateRules(rules) : {ok: false}
  const effectiveRules = validatedRules.ok ? validatedRules.value : DEFAULT_RULES

  const history = Array.isArray(attempts) ? attempts : []
  const attemptSummary = history.map((a, i) => `${i + 1}. ${a.reason}: ${a.error || ''}; ${a.approach || ''}`).join('\n')
  function ask(reason, text, options, extra = {}) {
    const question = {text, options, ...(history.length ? {attempts: history} : {})}
    return {action: 'ask', reason, question, updates: {status: 'needs_you', question, ...extra}}
  }
  if (paused) return ask('item_paused', '任务已暂停，请先恢复任务再继续。', ['恢复后继续', '关闭'])
  if (hardBoundary || isHardDenied(action) || validatedRules.error === 'rule_hard_denied') {
    const reason = isHardDenied(action) || validatedRules.error === 'rule_hard_denied' ? 'hard_deny' : hardBoundary
    const messages = {
      hard_deny: '此操作被硬性禁止，请调整目标后继续。',
      workdir_unauthorized: '请在目录授权卡中允许访问工作目录，或调整工作目录后重试。',
      missing_key: '请在「模型与助手」中配置或更新密钥后重试。',
    }
    return ask(reason, messages[reason] || '请检查权限或配置后重试。', ['调整目标', '关闭'])
  }

  const revCheck = review ? validateReview(review) : {ok: false, error: 'review_missing'}
  if (runOk && !revCheck.ok) {
    const reason = review ? 'review_invalid' : 'review_missing'
    const question = {
      text: 'No valid review block was returned. Review the output and choose the next step.',
      options: ['Continue', 'Cancel'],
    }
    return {
      action: 'ask',
      reason,
      question,
      updates: {status: 'needs_you', question},
    }
  }

  const rev = revCheck.ok ? revCheck.value : {}
  const latestResult = clipChars(error || rev.evidence?.join('; ') || rev.ask?.question || '', 200)

  function evaluateContinue(nextStall, overrideReason, defaultAskText, retry = false) {
    const nextRun = buildNextRun(rev, item)
    const canContinue =
      effectiveRules['run.continue'] === 'allow' &&
      !paused &&
      curChain < chainCap &&
      dailyAuto < dailyCap

    if (canContinue) {
      return {
        action: retry ? 'retry_alt' : 'continue',
        reason: overrideReason || 'auto_continue',
        nextRun,
        updates: {
          status: 'working',
          chain: curChain + 1,
          stall: nextStall,
        },
      }
    }

    let blockReason = 'approval_required'
    if (curChain >= chainCap) blockReason = 'max_chain_reached'
    else if (dailyAuto >= dailyCap) blockReason = 'max_daily_auto_reached'
    else if (effectiveRules['run.continue'] === 'deny') blockReason = 'continue_denied'

    if (['max_chain_reached', 'max_daily_auto_reached'].includes(blockReason)) {
      return ask(blockReason, '本轮预算已用完，是否继续？' + (attemptSummary ? '\n' + attemptSummary : '') + (latestResult ? '\nLatest result: '+latestResult : ''), ['继续一轮', '暂停', '关闭'], {stall: nextStall})
    }
    const question = buildQuestion(
      rev,
      defaultAskText || ('Next step ready: ' + nextRun.title + '. Approve to continue.'),
      ['Continue', 'Pause', 'Cancel'],
    )
    return {
      action: 'ask',
      reason: overrideReason || blockReason,
      nextRun,
      question,
      updates: {
        status: 'needs_you',
        stall: nextStall,
        question,
      },
    }
  }

  // 用户 P0 覆盖（docs/design/v0.20.md）：失败在已授权和预算内自动换思路。
  if (!runOk || rev.verdict === 'blocked') {
    const reason = runOk ? 'blocked' : 'run_failed'
    const result = evaluateContinue(curStall, reason, null, true)
    if (result.action === 'retry_alt') result.attempt = {
      reason,
      error: clipChars(error || rev.evidence?.join('; ') || rev.ask?.question || reason, 200),
      approach: 'Change approach: diagnose the cause, decompose the task, try another method or consult references within the existing goal and permissions.',
    }
    return result
  }

  if (rev.verdict === 'done') {
    const checkCount = Array.isArray(checksResult?.results)
      ? checksResult.results.length
      : Array.isArray(checksResult?.checks)
        ? checksResult.checks.length
        : Array.isArray(item?.checks)
          ? item.checks.length
          : 0

    if (Boolean(checksResult?.passAll) && checkCount > 0) {
      const question = buildQuestion(
        rev,
        'All verification checks passed. Please review and accept this work item.',
        ['Accept', 'Continue'],
      )
      return {
        action: 'accept',
        reason: 'checks_passed',
        question,
        updates: {
          status: 'needs_you',
          stall: 0,
          question,
        },
      }
    }

    if (checkCount === 0) {
      const question = buildQuestion(
        rev,
        'The bot reported done, but no verification checks are configured. Please review and accept manually.',
        ['Accept', 'Continue'],
      )
      return {
        action: 'ask',
        reason: 'checks_required',
        question,
        updates: {
          status: 'needs_you',
          stall: 0,
          question,
        },
      }
    }

    // Checks exist and did not all pass: treat as progress with reason='checks_failed'.
    // Unless the host saw nothing change either: then another identical round is not progress.
    if (observed === 'none') return stalled('no_new_evidence')
    return evaluateContinue(
      0,
      'checks_failed',
      'Verification checks did not pass. Review findings and approve the next run.',
    )
  }

  // The model's own "progress" does not count when the host saw no new source and no changed check.
  if (rev.verdict === 'no_progress') return stalled('no_progress')
  if (observed === 'none') return stalled('no_new_evidence')

  function stalled(reason) {
    const nextStall = curStall + 1
    if (nextStall >= stallCap) {
      return ask('stall_limit_reached', '连续运行未取得进展，请选择下一步。' + (attemptSummary ? '\n' + attemptSummary : '') + (latestResult ? '\nLatest result: '+latestResult : ''), ['继续换思路', '调整目标', '关闭'], {stall: nextStall})
    }
    const result = evaluateContinue(
      nextStall,
      reason,
      'No progress was made on the last run. Approve whether to continue.',
      true,
    )
    if (result.action === 'retry_alt') result.attempt = {
      reason,
      error: clipChars(rev.evidence?.join('; ') || 'No progress in the last run.', 200),
      approach: 'Change approach: stop repeating the previous method; decompose the task, try another method or consult references within the existing goal and permissions.',
    }
    return result
  }
  // verdict === 'progress'
  return evaluateContinue(0, null, null)
}

function parseWorktreeList(stdout) {
  const entries = []
  let current = null
  const lines = String(stdout ?? '').split(/\r?\n/)
  for (const line of lines) {
    if (!line.trim()) {
      if (current && current.path) entries.push(current)
      current = null
      continue
    }
    if (line.startsWith('worktree ')) {
      if (current && current.path) entries.push(current)
      current = {
        path: line.slice('worktree '.length).trim(),
        head: '',
        branch: '',
        detached: false,
        bare: false,
      }
    } else if (current) {
      if (line.startsWith('HEAD ')) current.head = line.slice(5).trim()
      else if (line.startsWith('branch ')) {
        current.branch = line.slice(7).trim().replace(/^refs\/heads\//, '')
      } else if (line === 'detached') current.detached = true
      else if (line === 'bare') current.bare = true
    }
  }
  if (current && current.path) entries.push(current)
  return entries
}

function parseAheadBehind(text) {
  if (typeof text !== 'string') return null
  const m = /^\s*(\d+)\s+(\d+)\s*$/.exec(text)
  if (!m) return null
  return {behind: Number(m[1]), ahead: Number(m[2])}
}

function parseBranchHeaderCounts(header) {
  if (typeof header !== 'string') return null
  const bracket = /\[([^\]]+)\]/.exec(header)
  if (!bracket) return null
  const aheadMatch = /ahead\s+(\d+)/.exec(bracket[1])
  const behindMatch = /behind\s+(\d+)/.exec(bracket[1])
  if (!aheadMatch && !behindMatch) return null
  return {
    ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
    behind: behindMatch ? Number(behindMatch[1]) : 0,
  }
}

function shortKey(prefix, parts) {
  const h = createHash('sha256')
  for (const part of parts) {
    h.update(String(part ?? ''))
    h.update('\0')
  }
  return prefix + ':' + h.digest('hex').slice(0, 16)
}

async function runReadOnlyGit(runner, cwd, args) {
  try {
    const res = await runner(cwd, args)
    if (typeof res === 'string') return res
    if (isPlainObject(res) && res.ok !== false && typeof res.stdout === 'string') {
      return res.stdout
    }
    return null
  } catch {
    return null
  }
}

export async function watchSuggestions({roots = [], git} = {}) {
  if (!Array.isArray(roots) || roots.length === 0) return []
  const runner = typeof git === 'function'
    ? git
    : (cwd, args) => execGit(cwd, args, {timeout: GIT_TIMEOUT_MS})

  const rawItems = []
  const seenPaths = new Set()

  for (const root of roots) {
    if (!isPlainObject(root) || typeof root.path !== 'string') continue
    const rootPath = root.path.trim()
    if (!rootPath || CONTROL_CHARS.test(rootPath)) continue
    const label = clipChars(
      typeof root.label === 'string' && root.label.trim()
        ? root.label.trim()
        : basename(rootPath) || 'repo',
      60,
    )

    const wtOut = await runReadOnlyGit(runner, rootPath, ['worktree', 'list', '--porcelain'])
    let worktrees = wtOut !== null ? parseWorktreeList(wtOut) : []
    const noWorktree = worktrees.length === 0
    if (noWorktree) {
      worktrees = [{path: rootPath, head: '', branch: '', detached: false, bare: false}]
    }

    for (const wt of worktrees) {
      if (!wt.path || wt.bare) continue
      const normKey = wt.path.replace(/\\/g, '/').toLowerCase()
      if (seenPaths.has(normKey)) continue
      seenPaths.add(normKey)

      const statusOut = await runReadOnlyGit(runner, wt.path, ['status', '--porcelain'])
      if (statusOut === null) continue
      const parsed = parsePorcelainStatus(statusOut)
      const branchLabel = wt.branch || (wt.detached ? 'detached' : 'HEAD')
      const ref = {label, path: wt.path}

      // 1. Unmerged conflicts (highest priority)
      if (parsed.conflicts.length > 0) {
        const sortedConflicts = [...parsed.conflicts].sort()
        rawItems.push({
          priority: 1,
          suggestion: {
            key: shortKey('wt:conflict', [normKey, branchLabel, ...sortedConflicts]),
            kind: 'worktree',
            title: clipChars(
              'Unmerged conflicts in ' + label + ' (' + parsed.conflicts.length + ')',
              LIMITS.watchTitle,
            ),
            why: clipChars(
              'Worktree ' + branchLabel + ' has ' + parsed.conflicts.length + ' unmerged conflict(s) that need resolution.',
              LIMITS.watchWhy,
            ),
            ref,
          },
        })
      }

      // 2. Non-conflict dirty changes / loose changes without worktree / detached HEAD
      const nonConflictCount = parsed.files.length - parsed.conflicts.length
      const sortedDirty = [...parsed.files]
        .filter(line => !CONFLICT_CODES.has(line.slice(0, 2)))
        .sort()

      if (noWorktree && nonConflictCount > 0) {
        rawItems.push({
          priority: 2,
          suggestion: {
            key: shortKey('wt:loose', [normKey, ...sortedDirty]),
            kind: 'worktree',
            title: clipChars(
              'Loose uncommitted changes without worktree in ' + label + ' (' + nonConflictCount + ')',
              LIMITS.watchTitle,
            ),
            why: clipChars(
              'Directory has ' + nonConflictCount + ' uncommitted change(s) without an active git worktree entry.',
              LIMITS.watchWhy,
            ),
            ref,
          },
        })
      } else if (wt.detached && nonConflictCount > 0) {
        rawItems.push({
          priority: 2,
          suggestion: {
            key: shortKey('wt:detached_dirty', [normKey, wt.head, ...sortedDirty]),
            kind: 'worktree',
            title: clipChars(
              'Detached HEAD with uncommitted changes in ' + label + ' (' + nonConflictCount + ')',
              LIMITS.watchTitle,
            ),
            why: clipChars(
              'Worktree is on detached HEAD with ' + nonConflictCount + ' uncommitted change(s).',
              LIMITS.watchWhy,
            ),
            ref,
          },
        })
      } else if (nonConflictCount > 0) {
        rawItems.push({
          priority: 3,
          suggestion: {
            key: shortKey('wt:dirty', [normKey, branchLabel, ...sortedDirty]),
            kind: 'worktree',
            title: clipChars(
              'Uncommitted changes in ' + label + ' (' + nonConflictCount + ')',
              LIMITS.watchTitle,
            ),
            why: clipChars(
              'Worktree ' + branchLabel + ' has ' + nonConflictCount + ' uncommitted file change(s).',
              LIMITS.watchWhy,
            ),
            ref,
          },
        })
      } else if (wt.detached) {
        const shortHead = wt.head ? wt.head.slice(0, 7) : 'unknown'
        rawItems.push({
          priority: 4,
          suggestion: {
            key: shortKey('wt:detached', [normKey, wt.head]),
            kind: 'worktree',
            title: clipChars('Detached HEAD in ' + label, LIMITS.watchTitle),
            why: clipChars(
              'Worktree is on detached HEAD (' + shortHead + ') without a local branch.',
              LIMITS.watchWhy,
            ),
            ref,
          },
        })
      }

      // 3. Branch ahead / behind divergence
      let counts = null
      if (!wt.detached) {
        const revOut = await runReadOnlyGit(runner, wt.path, [
          'rev-list',
          '--left-right',
          '--count',
          '@{u}...HEAD',
        ])
        counts = parseAheadBehind(revOut) || parseBranchHeaderCounts(parsed.branchHeader)
      }
      if (counts && (counts.ahead > 0 || counts.behind > 0)) {
        const kindTag = counts.ahead > 0 && counts.behind > 0
          ? 'diverged'
          : counts.ahead > 0
            ? 'ahead'
            : 'behind'
        const title = kindTag === 'diverged'
          ? 'Branch diverged in ' + label + ' (+' + counts.ahead + '/-' + counts.behind + ')'
          : kindTag === 'ahead'
            ? 'Unpushed commits in ' + label + ' (+' + counts.ahead + ')'
            : 'Branch behind upstream in ' + label + ' (-' + counts.behind + ')'
        const why = kindTag === 'diverged'
          ? 'Branch ' + branchLabel + ' is ' + counts.ahead + ' commit(s) ahead and ' + counts.behind + ' commit(s) behind upstream.'
          : kindTag === 'ahead'
            ? 'Branch ' + branchLabel + ' is ' + counts.ahead + ' commit(s) ahead of upstream.'
            : 'Branch ' + branchLabel + ' is ' + counts.behind + ' commit(s) behind upstream.'
        rawItems.push({
          priority: kindTag === 'diverged' ? 2 : 4,
          suggestion: {
            key: shortKey('wt:' + kindTag, [normKey, branchLabel, counts.ahead, counts.behind]),
            kind: 'worktree',
            title: clipChars(title, LIMITS.watchTitle),
            why: clipChars(why, LIMITS.watchWhy),
            ref,
          },
        })
      }
    }
  }

  rawItems.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority
    if (a.suggestion.ref.label !== b.suggestion.ref.label) {
      return a.suggestion.ref.label < b.suggestion.ref.label ? -1 : 1
    }
    if (a.suggestion.ref.path !== b.suggestion.ref.path) {
      return a.suggestion.ref.path < b.suggestion.ref.path ? -1 : 1
    }
    return a.suggestion.key < b.suggestion.key ? -1 : a.suggestion.key > b.suggestion.key ? 1 : 0
  })

  return rawItems.slice(0, LIMITS.watchSuggestions).map(x => x.suggestion)
}
