// agent-cast 输出整理：cleanAnswer 去掉结尾的工具后缀，safeError 把报错脱敏后压缩成简短提示。

const MARKER = /^[ \t]*[\[【](?:接下来|会话\s*ID|session\s*id)\s*(?:[\]】]|[:：])/i
const FENCE_OPEN = /^[ \t]{0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^[ \t]{0,3}(`{3,}|~{3,})[ \t]*$/
const MAX_ERROR = 400
export const WIRE_LIMIT = 256 * 1024 * 1024

export function outputLimit(env = process.env) {
  const mb = Number(env.AGENT_CAST_MAX_OUTPUT_MB)
  return Math.floor((Number.isFinite(mb) && mb > 0 ? Math.min(Math.max(mb, 1), 128) : 64) * 1048576)
}

// 字节上限不能从 UTF-8 字符中间截断。
export function utf8Prefix(text, limit) {
  if (Buffer.byteLength(text) <= limit) return text
  const bytes = Buffer.from(text.slice(0, limit + 1))
  while ((bytes[limit] & 0xc0) === 0x80) limit--
  return bytes.subarray(0, limit).toString('utf8')
}

export const outputWarning = limit => `The answer exceeded the ${limit / 1048576} MB output limit and was truncated.`

export function limitAnswer(answer, env, problems = []) {
  const limit = outputLimit(env), kept = utf8Prefix(answer, limit)
  if (kept !== answer) problems.push(outputWarning(limit))
  return {answer: kept, problems}
}

function toText(value) {
  if (value == null) return ''
  if (typeof value === 'string') return value
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
  return String(value)
}

// 标出每一行是否处于代码块（含围栏行本身）
function codeLines(lines) {
  const flags = []
  let fence = null
  for (const line of lines) {
    if (fence) {
      flags.push(true)
      const m = FENCE_CLOSE.exec(line)
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length) fence = null
    } else {
      const m = FENCE_OPEN.exec(line)
      if (m && !(m[1][0] === '`' && line.slice(line.indexOf(m[1]) + m[1].length).includes('`'))) {
        fence = m[1]
        flags.push(true)
      } else flags.push(false)
    }
  }
  return flags
}

const blank = line => !line.trim()

export function cleanAnswer(stdout) {
  const text = toText(stdout)
  const eol = text.includes('\r\n') ? '\r\n' : '\n'
  const lines = text.split(/\r?\n/)
  const inCode = codeLines(lines)
  let start = 0
  while (start < lines.length && blank(lines[start])) start++
  let end = lines.length
  while (end > start && blank(lines[end - 1])) end--

  // 从末尾按段落（空行分隔）回退；段落首行是后缀标记且不在代码块内才剥掉
  let cut = end
  let i = end
  while (i > start) {
    let s = i
    while (s > start && !blank(lines[s - 1])) s--
    if (!MARKER.test(lines[s]) || inCode.slice(s, i).some(Boolean)) break
    cut = s
    i = s
    while (i > start && blank(lines[i - 1])) i--
  }
  while (cut > start && blank(lines[cut - 1])) cut--
  return lines.slice(start, cut).join(eol)
}

const REDACTED = '[已隐藏]'
const EMAIL = '[邮箱]'
const PATH = '[路径]'
const KEEP_EXT = /\.(?:m?js|cjs|ts|tsx|jsx|py|json|toml|ya?ml|exe|cmd|bat|ps1|sh|txt|md|log|db|sqlite|dll|so|dylib|node|cfg|ini|conf)$/i

function redactPath(match) {
  const tail = /[.,;:)\]}>]+$/.exec(match)?.[0] || ''
  const path = tail ? match.slice(0, -tail.length) : match
  const base = path.split(/[\\/]/).filter(Boolean).pop() || ''
  return (KEEP_EXT.test(base) ? `${PATH}/${base}` : PATH) + tail
}

const TOKEN_PATTERNS = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\bhf_[A-Za-z0-9]{20,}/g,
  /\bglpat-[A-Za-z0-9_-]{16,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g
]
const SECRET_KEY = /\b([\w-]*?(?:api[_-]?key|access[_-]?key|secret|token|password|passwd|pwd|cookie|authorization|credentials?|private[_-]?key)[\w-]*)(\s*[:=]\s*)(["']?)([^\s"',;&]+)\3/gi
const HARMLESS = /^(?:expired|invalid|missing|required|failed|incorrect|denied|null|undefined|none|true|false|empty|not|bearer|basic)$/i

function redact(text) {
  let out = text
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]+(?::[^\s/@]*)?@/gi, `$1${REDACTED}@`)
    .replace(/\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi, `$1 ${REDACTED}`)
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, REDACTED)
  out = out
    .replace(SECRET_KEY, (all, key, sep, quote, value) => (HARMLESS.test(value)||(/^max_tokens$/i.test(key)&&/^\d{1,7}$/.test(value))) ? all : `${key}${sep}${REDACTED}`)
    .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g, EMAIL)
    .replace(/\bfile:\/\/[^\s"'`<>]+/gi, PATH)
    .replace(/(["'`])((?:[A-Za-z]:[\\/]|\\\\|~?\/[^"'`\r\n/]+\/)[^"'`\r\n]*)\1/g, (all, q, path) => q + redactPath(path) + q)
    .replace(/(?<![A-Za-z0-9])[A-Za-z]:[\\/](?:[^\s"'`<>|*?:]|[ ](?=[^\s"'`<>|*?:\\/]+[\\/]))*/g, redactPath)
    .replace(/\\\\[^\s\\"'`]+\\[^\s"'`<>|]*/g, redactPath)
    .replace(/(?<![\w.:/\\~\-\]])~?(?:\/[^\s"'`<>|:*?/\\]+){2,}\/?/g, redactPath)
    .replace(/\b[A-Za-z0-9_-]{40,}\b/g, s => /\d/.test(s) && /[A-Za-z]/.test(s) ? REDACTED : s)
  return out
}

function stripTerminal(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[@-_]/g, '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
}

// 去掉 Python Traceback 帧与 JS 调用栈，只留异常本身
function dropFrames(lines) {
  const out = []
  let traceback = false
  for (const line of lines) {
    if (/^Traceback \(most recent call last\):/.test(line.trim())) { traceback = true; continue }
    if (traceback && /^\s/.test(line)) continue
    traceback = false
    if (/^\s+at\s+\S/.test(line) && /[()]|:\d+/.test(line)) continue
    out.push(line)
  }
  return out
}

const IMPORTANT = /过期|失效|登录|认证|授权|权限|拒绝|超时|额度|配额|限流|expired|login|log in|sign in|unauthori[sz]ed|forbidden|authenticat|permission|denied|EACCES|EPERM|timed? ?out|ETIMEDOUT|timeout|quota|rate.?limit|\b40[13]\b|\b429\b|ENOENT|not found|ECONNREFUSED|ENOTFOUND|network/i

function chars(text) { return Array.from(text) }

function fit(lines) {
  const joined = lines.join('\n')
  if (chars(joined).length <= MAX_ERROR) return joined
  const keep = new Set(lines.map((l, i) => IMPORTANT.test(l) ? i : -1).filter(i => i >= 0))
  keep.add(lines.length - 1)
  const size = set => chars([...set].sort((a, b) => a - b).map(i => lines[i]).join('\n')).length
  for (let i = lines.length - 1; i >= 0; i--) {
    if (keep.has(i)) continue
    const next = new Set(keep).add(i)
    if (size(next) > MAX_ERROR) break
    keep.add(i)
  }
  const picked = chars([...keep].sort((a, b) => a - b).map(i => lines[i]).join('\n'))
  return picked.length <= MAX_ERROR ? picked.join('') : picked.slice(0, MAX_ERROR - 1).join('') + '…'
}

export function safeError(raw) {
  let text = ''
  let timedOut = false
  if (raw && typeof raw === 'object' && !(raw instanceof Uint8Array)) {
    timedOut = raw.killed === true || raw.code === 'ETIMEDOUT'
    text = [raw.stderr, raw.stdout, raw.message].map(toText).find(s => s.trim()) || ''
  } else text = toText(raw)

  const tidy = list => list.map(l => l.replace(/[ \t]+/g, ' ').trim()).filter((l, i, all) => l && l !== all[i - 1])
  const all = redact(stripTerminal(text)).split('\n')
  let lines = tidy(dropFrames(all))
  if (!lines.length) lines = tidy(all)
  if (timedOut && !lines.some(l => /超时|timed? ?out|timeout/i.test(l))) lines.unshift('助手执行超时，进程已被终止')
  return lines.length ? fit(lines) : '未知错误'
}
