import {spawn, spawnSync} from 'node:child_process'
import {accessSync, constants, existsSync, readdirSync, statSync, readFileSync, writeFileSync, unlinkSync} from 'node:fs'
import {delimiter, dirname, extname, isAbsolute, join, resolve} from 'node:path'
import {homedir} from 'node:os'
import {safeError} from './cast-output.mjs'
import {classify} from './classify.mjs'
import {readAccess} from './access.mjs'

export const win = process.platform === 'win32'
export const AUTH_RE = /login|sign.?in|authenticat|unauthori[sz]ed|api.?key|not logged in|\u767b\u5f55/i
export const MAX_OUTPUT = 1024 * 1024
export const expandHome = p => String(p).replace(/^~(?=$|[\\/])/, homedir())
function runnable(p) {
  try { if (!statSync(p).isFile()) return false; if (!win) accessSync(p, constants.X_OK); return true } catch { return false }
}
export function which(name, env = process.env) {
  if (!name) return undefined
  const suffixes = win && !extname(name) ? ['', ...(env.PATHEXT || '.EXE;.CMD;.BAT;.COM;.PS1').split(';')] : ['']
  const dirs = isAbsolute(name) || /[\\/]/.test(name) ? [''] : (env.PATH || env.Path || '').split(delimiter).filter(isAbsolute)
  for (const dir of dirs) for (const suffix of suffixes) {
    const p = dir ? join(dir, name + suffix) : name + suffix
    if (runnable(p)) return p
  }
}
export function newest(pattern) {
  const p = expandHome(pattern || '')
  if (!/[*?]/.test(p)) return runnable(p) ? p : undefined
  // Expand the first wildcard directory as well as wildcard executable names.
  const match = /[*?]/.exec(p)
  const slash = Math.max(p.lastIndexOf('/', match.index), p.lastIndexOf('\\', match.index))
  const root = p.slice(0, slash + 1) || '.'
  const segments = p.slice(slash + 1).split(/[\\/]/)
  let paths = [root]
  for (const segment of segments) {
    const re = new RegExp('^' + segment.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', win ? 'i' : '')
    paths = paths.flatMap(dir => {
      try { return readdirSync(dir).filter(n => re.test(n)).map(n => join(dir, n)) } catch { return [] }
    })
  }
  return paths.filter(runnable).sort((a, b) => b.localeCompare(a, 'en', {numeric: true}))[0]
}
export function resolveCommand(cmd, env = process.env) {
  if (!Array.isArray(cmd) || !cmd.length || cmd.some(s => typeof s !== 'string')) throw Error('助手启动命令无效')
  const target = newest(cmd[0]) || which(expandHome(cmd[0]), env)
  if (!target) throw Error('找不到助手程序，请重新扫描本机助手')
  if (/\.[cm]?js$/i.test(target)) return [process.execPath, target, ...cmd.slice(1)]
  if (win && /\.(cmd|bat)$/i.test(target)) {
    // npm shims expose the Node entry point. Bypass cmd.exe where possible.
    const wrapper = readFileSync(target, 'utf8')
    for (const m of wrapper.matchAll(/(?:%~dp0|%dp0%)[\\/]?([^"\r\n]*?\.[cm]?js)/gi)) {
      const script = resolve(dirname(target), m[1])
      if (existsSync(script)) return [process.execPath, script, ...cmd.slice(1)]
    }
  }
  if (win && /\.ps1$/i.test(target)) {
    const sibling = target.slice(0, -4) + '.cmd'
    return existsSync(sibling) ? [sibling, ...cmd.slice(1)] : [join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), '-NoProfile', '-File', target, ...cmd.slice(1)]
  }
  return [target, ...cmd.slice(1)]
}
export function launchSpec(cmd, env) {
  const list = resolveCommand(cmd, env)
  if (win && /\.(cmd|bat)$/i.test(list[0])) {
    // cmd expands these even inside quotes. Prompt bodies go through stdin/files.
    if (list.some(s => /[\r\n"&|<>^%!]/.test(s))) throw Error('启动参数包含批处理不支持的字符')
    return {file: process.env.ComSpec || join(process.env.SystemRoot || 'C:/Windows', 'System32/cmd.exe'), args: ['/d', '/v:off', '/s', '/c', '"' + list.map(s => '"' + s + '"').join(' ') + '"'], verbatim: true}
  }
  return {file: list[0], args: list.slice(1), verbatim: false}
}
const active = new Set()
const taskkill = join(process.env.SystemRoot || 'C:/Windows', 'System32/taskkill.exe')
process.once('exit', () => {
  for (const child of active) {
    if (win) spawnSync(taskkill, ['/T', '/F', '/PID', String(child.pid)], {windowsHide: true, stdio: 'ignore', timeout: 5000})
    else try { process.kill(-child.pid, 'SIGKILL') } catch {}
  }
})
export function startProcess(cmd, {cwd, env}) {
  const spec = launchSpec(cmd, env)
  const child = spawn(spec.file, spec.args, {cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true, detached: !win, windowsVerbatimArguments: spec.verbatim})
  active.add(child)
  child.once('close', () => active.delete(child))
  child.stdin.on('error', () => {})
  return child
}
export async function killTree(child) {
  if (!child?.pid) return
  if (win) {
    await new Promise(done => {
      const killer = spawn(taskkill, ['/T', '/F', '/PID', String(child.pid)], {windowsHide: true, stdio: 'ignore'})
      const timer = setTimeout(() => { killer.kill(); done() }, 5000)
      killer.once('error', () => { clearTimeout(timer); done() })
      killer.once('close', () => { clearTimeout(timer); done() })
    })
  } else try { process.kill(-child.pid, 'SIGKILL') } catch {}
  if (child.exitCode === null && child.signalCode === null) {
    await new Promise(done => {
      const timer = setTimeout(done, 2000)
      child.once('close', () => { clearTimeout(timer); done() })
      try { child.kill('SIGKILL') } catch { clearTimeout(timer); done() }
    })
  }
  child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy()
  active.delete(child)
}
export function timeoutError() { return Object.assign(Error('助手执行超时，进程已被终止'), {code: 'ETIMEDOUT'}) }
export function cancelledError() { return Object.assign(Error('助手调用已取消'), {code: 'ABORT_ERR'}) }
export function runProcess({args, cwd, env, input = '', timeoutMs = 120000, signal}) {
  signal?.throwIfAborted()
  return new Promise((resolve, reject) => {
    const child = startProcess(args, {cwd, env})
    let stdout = '', stderr = '', bytes = 0, stopping = false, settled = false
    const finish = (error, code) => {
      if (settled) return
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort)
      // Operational failures must retain their reason instead of preferring megabytes of stdout.
      if (error) reject(Object.assign(error, {stdout: '', stderr: error.message}))
      else resolve({code: code ?? -1, stdout, stderr})
    }
    const stop = async error => {
      if (stopping || settled) return
      stopping = true
      await killTree(child)
      finish(error)
    }
    const abort = () => { void stop(cancelledError()) }
    const timer = setTimeout(() => { void stop(timeoutError()) }, timeoutMs)
    signal?.addEventListener('abort', abort, {once: true})
    for (const [stream, isError] of [[child.stdout, false], [child.stderr, true]]) {
      stream.setEncoding('utf8')
      stream.on('data', chunk => {
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_OUTPUT) { void stop(Error('助手输出过长，进程已被终止')); return }
        if (isError) stderr = (stderr + chunk).slice(-65536)
        else stdout += chunk
      })
    }
    child.once('error', error => { void stop(error) })
    child.once('close', code => { if (!stopping) finish(null, code) })
    child.stdin.end(input ?? '')
    if (signal?.aborted) abort()
  })
}
export function memberEnv(member, base) {
  const env = {...base}
  for (const key of ['ANTIGRAVITY_AGENT', 'ANTIGRAVITY_CONVERSATION_ID', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CODEX_THREAD_ID', 'CODEX_CI', 'CODEX_SANDBOX']) delete env[key]
  env.AGENT_CAST_ACTIVE = '1'
  if (member.env_file) {
    const text = readFileSync(expandHome(member.env_file), 'utf8')
    for (const line of text.split(/\r?\n/)) {
      const m = /^(?:export\s+)?([A-Za-z_][\w]*)\s*=\s*(.*?)\s*$/.exec(line.trim())
      if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  // Conversation identity must never be inherited from another member's env file.
  env.PHARNESS_CHAT = base.PHARNESS_CHAT; env.PHARNESS_PROJECT = base.PHARNESS_PROJECT
  return env
}
export function extractJsonObject(text) {
  const s = text.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').trim()
  try { const o = JSON.parse(s); if (o && !Array.isArray(o) && typeof o === 'object') return o } catch {}
  for (const line of s.split(/\r?\n/).reverse()) {
    if (!line.trim().startsWith('{')) continue
    try { const o = JSON.parse(line); if (o && !Array.isArray(o)) return o } catch {}
  }
  // Skip braces inside JSON strings and retain the last complete top-level object.
  let result = {}, depth = 0, start = 0, quoted = false, escaped = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) { if (escaped) escaped = false; else if (c === '\\') escaped = true; else if (c === '"') quoted = false; continue }
    if (c === '"' && depth) quoted = true
    else if (c === '{') { if (!depth) start = i; depth++ }
    else if (c === '}' && depth && !--depth) { try { result = JSON.parse(s.slice(start, i + 1)) } catch {} }
  }
  return result
}
export async function callCli({member, cwd, prompt, env, timeoutMs, signal, scratch, quotaClock=Date.now, strict=false, write=false}) {
  const {kind, model = '', effort = '', firm = false} = member
  // Dispatched work never starts an adapter without a verified read-only mode.
  if (strict && readAccess(kind) !== 'enforced') throw Error('该助手没有已验证的只读模式，不能派发')
  const codexSandbox = strict && !write ? 'read-only' : 'workspace-write'
  const cmd = resolveCommand(member.cmd, env)
  const batch = win && /\.(cmd|bat)$/i.test(cmd[0])
  const tomlString = value => batch && !value.includes("'") ? "'" + value + "'" : JSON.stringify(value)
  let args = [...cmd], input = prompt, answerFile = '', promptFile = ''
  let cliPrompt = prompt
  if (['agy', 'zcode'].includes(kind) && (Buffer.byteLength(prompt) > (win ? 20000 : 100000) || (win && /\.(cmd|bat)$/i.test(cmd[0]) && /[\r\n"&|<>^%!]/.test(prompt)))) {
    promptFile = join(scratch, 'cli-prompt.txt'); writeFileSync(promptFile, prompt, {mode: 0o600})
    cliPrompt = 'Read the complete task from this UTF-8 file and follow all its requirements: ' + promptFile
  }
  try {
    if (kind === 'codex') {
      answerFile = join(scratch, 'answer.txt')
      args.push('exec', '--skip-git-repo-check', '-c', 'sandbox_mode=' + tomlString(codexSandbox))
      // Dispatched edits stay inside the isolated copy: no temp folders, no network, no escalation.
      if (strict && write) args.push('-c', 'sandbox_workspace_write.network_access=false', '-c', 'sandbox_workspace_write.exclude_tmpdir_env_var=true', '-c', 'sandbox_workspace_write.exclude_slash_tmp=true', '-c', 'approval_policy=' + tomlString('never'))
      if (model) args.push('-c', 'model=' + tomlString(model))
      if (effort) args.push('-c', 'model_reasoning_effort=' + tomlString(effort))
      args.push('-o', answerFile, '-')
    } else if (kind === 'claude') {
      args.push('-p', '--output-format', 'json')
      if (model) args.push('--model', model)
      if (effort) args.push('--effort', effort)
      if (strict) args.push('--tools', write ? 'Read,Glob,Grep,Edit,Write' : 'Read,Glob,Grep', '--strict-mcp-config', '--permission-mode', write ? 'acceptEdits' : 'manual')
      else if (win) args.push('--permission-mode', 'bypassPermissions')
      else args.push('--permission-mode', 'acceptEdits', '--settings', JSON.stringify({sandbox: {enabled: true, autoAllowBashIfSandboxed: true}}))
    } else if (kind === 'qoder') {
      args.push('-p', '--output-format', 'json', '--no-session-persistence')
      if (model) args.push('-m', model)
      if (effort) args.push('--reasoning-effort', effort)
      args.push('--permission-mode', win ? 'bypass_permissions' : 'accept_edits')
    } else if (kind === 'agy') {
      input = ''; args.push('-p', cliPrompt, '--output-format', 'json', '--print-timeout', Math.max(1, Math.floor(timeoutMs / 60000)) + 'm')
      if (model) args.push('--model', model)
      if (effort && !/-(low|medium|high|xhigh|max)$/.test(model)) args.push('--effort', effort)
      if (win) args.push('--dangerously-skip-permissions')
    } else if (kind === 'zcode') {
      if (model) throw Error('ZCode 的模型请在它自己的设置里选择')
      const builtin = resolve(dirname(member.cmd[0]), '../config/provider/zcode-builtin.json')
      if (!env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE && existsSync(builtin)) env.ZCODE_BUILTIN_PROVIDER_CONFIG_FILE = builtin
      input = ''; args.push('-p', cliPrompt, '--cwd', cwd, '--json')
    } else if (kind === 'openclaw') {
      args.push('agent', 'exec', '--message-file', '-', '--cwd', cwd, '--json')
      if (model) args.push('--model', model)
      if (effort && firm) args.push('--thinking', effort)
    } else throw Error('助手接入方式不支持')
    const result = await runProcess({args, cwd, env, input, timeoutMs, signal})
    const data = extractJsonObject(result.stdout)
    if (kind === 'agy' && /violation of Terms|PERMISSION_DENIED/.test(String(data.error || ''))) throw Error('Antigravity 账号不可用，请检查账号状态后再试')
    let answer = kind === 'codex' ? (existsSync(answerFile) ? readFileSync(answerFile, 'utf8') : '') : ''
    const hasFileAnswer = Boolean(answer.trim())
    if (kind === 'codex' && !hasFileAnswer) answer = result.stdout
    if (kind === 'claude') answer = data.is_error ? '' : data.result
    if (kind === 'qoder') answer = data.is_error || /Not logged in|Please run \/login/i.test(String(data.result ?? '')) ? '' : data.result
    if (kind === 'agy' || kind === 'zcode') answer = data.response
    if (kind === 'openclaw') answer = data.final
    if (typeof answer !== 'string' || !answer.trim() || (kind === 'codex' && result.code !== 0 && !hasFileAnswer)) {
      const qoderResult = kind === 'qoder' && typeof data.result === 'string' && data.result.trim() ? data.result : ''
      const raw = String(qoderResult || result.stderr || data.error?.message || data.error || data.result || result.stdout || '助手未返回有效结果，请检查本机助手状态。')
      const detail = safeError(raw.slice(0, 2048) + (raw.length > 2048 ? '\n' + raw.slice(-2048) : ''))
      throw Object.assign(Error((AUTH_RE.test(detail) ? '助手需要登录，请先在终端登录：' : '助手运行失败：') + detail),
        {quotaResult:classify({text:raw,exitCode:result.code||1,now:quotaClock()})})
    }
    const problems = []
    if (kind === 'codex') for (const [label, want] of [['sandbox', codexSandbox], ['model', model], ['reasoning effort', effort]]) {
      const got = new RegExp('^' + label + ': (\\S+)', 'm').exec(result.stderr)?.[1]
      if (want && got !== want) problems.push('Unexpected ' + label)
    }
    return {answer, problems}
  } finally {
    for (const file of [answerFile, promptFile]) if (file) try { unlinkSync(file) } catch {}
  }
}
