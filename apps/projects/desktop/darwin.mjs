// Pharness macOS 桌面操控适配器：通过 osascript (JXA) 调用 mac.js 执行应用级后台定向输入，
// 并使用 screencapture -l 后台截屏，不占用本机键鼠或切换前台焦点。
// 本模块可在非 macOS 环境通过注入 options.exec / options.which 进行离线单测。
import {execFile, spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {accessSync, constants as fsConstants} from 'node:fs'
import {readFile, unlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {delimiter, join} from 'node:path'
import {fileURLToPath} from 'node:url'

const SCRIPT_URL = new URL('./mac.js', import.meta.url)

const VALID_ERROR_CODES = new Set([
  'password_field',
  'secure_desktop',
  'permission',
  'unsupported',
  'background_unsupported',
  'timeout',
  'missing_dependency',
  'stale_ref',
  'invalid_args',
])

const KEY_ALIASES = {
  enter: 'enter',
  return: 'enter',
  esc: 'esc',
  escape: 'esc',
  space: 'space',
  ' ': 'space',
  tab: 'tab',
  backspace: 'backspace',
  delete: 'delete',
  del: 'delete',
  up: 'up',
  arrowup: 'up',
  down: 'down',
  arrowdown: 'down',
  left: 'left',
  arrowleft: 'left',
  right: 'right',
  arrowright: 'right',
  home: 'home',
  end: 'end',
  pageup: 'pageup',
  page_up: 'pageup',
  pgup: 'pageup',
  pagedown: 'pagedown',
  page_down: 'pagedown',
  pgdn: 'pagedown',
  f1: 'f1',
  f2: 'f2',
  f3: 'f3',
  f4: 'f4',
  f5: 'f5',
  f6: 'f6',
  f7: 'f7',
  f8: 'f8',
  f9: 'f9',
  f10: 'f10',
  f11: 'f11',
  f12: 'f12',
}

const MOD_ALIASES = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  shift: 'shift',
  cmd: 'cmd',
  command: 'cmd',
  meta: 'cmd',
  win: 'cmd',
  super: 'cmd',
}

const SCROLL_DIRECTIONS = new Set(['up', 'down', 'left', 'right'])
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

function makeError(code, message) {
  const safeCode = VALID_ERROR_CODES.has(code) ? code : 'unsupported'
  return Object.assign(new Error(message), {code: safeCode})
}

function defaultExec(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, {
      timeout: opts.timeout ?? 10000,
      maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024,
      env: opts.env,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) {
        err.stdout = stdout
        err.stderr = stderr
        reject(err)
        return
      }
      resolve({stdout: String(stdout ?? ''), stderr: String(stderr ?? '')})
    })
  })
}

function createDefaultWhich(env, platform) {
  const isWin = platform === 'win32'
  return async function which(cmd) {
    if (!cmd || typeof cmd !== 'string') return null
    const pathEnv = String(env.PATH || env.Path || '')
    const dirs = pathEnv.split(delimiter).filter(Boolean)
    const exts = isWin
      ? String(env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
      : ['']
    for (const dir of dirs) {
      for (const ext of exts) {
        const full = join(dir, cmd + ext)
        try {
          accessSync(full, isWin ? fsConstants.F_OK : fsConstants.X_OK)
          return full
        } catch {
          // continue searching PATH
        }
      }
    }
    return null
  }
}

export function normalizeMacKey(rawKey) {
  if (typeof rawKey !== 'string') throw makeError('invalid_args', '按键名必须是字符串')
  const trimmed = rawKey === ' ' ? ' ' : rawKey.trim().toLowerCase()
  if (!trimmed) throw makeError('invalid_args', '按键名不能为空')
  if (Object.prototype.hasOwnProperty.call(KEY_ALIASES, trimmed)) {
    return KEY_ALIASES[trimmed]
  }
  if (/^[a-z0-9]$/.test(trimmed)) return trimmed
  throw makeError('invalid_args', '不支持的按键名：' + trimmed.slice(0, 32))
}

export function normalizeMacModifiers(rawMods) {
  if (rawMods === undefined || rawMods === null) return []
  if (!Array.isArray(rawMods)) throw makeError('invalid_args', '修饰键必须是数组')
  const out = []
  const seen = new Set()
  for (const item of rawMods) {
    if (typeof item !== 'string') throw makeError('invalid_args', '修饰键必须为字符串')
    const norm = MOD_ALIASES[item.trim().toLowerCase()]
    if (!norm) throw makeError('invalid_args', '不支持的修饰键：' + item.trim().slice(0, 24))
    if (!seen.has(norm)) {
      seen.add(norm)
      out.push(norm)
    }
  }
  return out
}

export function readPngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    throw makeError('unsupported', '截图文件不是有效的 PNG 图像')
  }
  if (!buf.subarray(0, 8).equals(PNG_SIGNATURE) || buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    throw makeError('unsupported', '截图文件缺少有效的 PNG IHDR 头')
  }
  const width = buf.readUInt32BE(16)
  const height = buf.readUInt32BE(20)
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    throw makeError('unsupported', '截图尺寸无效')
  }
  return {width, height}
}

function parseWindowId(rawId, required = true) {
  if (rawId === undefined || rawId === null || rawId === '') {
    if (required) throw makeError('invalid_args', '缺少有效的窗口 ID')
    return undefined
  }
  if (typeof rawId === 'number') {
    if (!Number.isInteger(rawId) || rawId <= 0) throw makeError('invalid_args', '窗口 ID 必须为正整数')
    return rawId
  }
  if (typeof rawId === 'string') {
    const s = rawId.trim()
    if (!/^\d+$/.test(s)) throw makeError('invalid_args', '窗口 ID 格式无效')
    const n = Number(s)
    if (!Number.isSafeInteger(n) || n <= 0) throw makeError('invalid_args', '窗口 ID 超出范围')
    return n
  }
  throw makeError('invalid_args', '窗口 ID 类型无效')
}

function parseRef(rawRef) {
  if (rawRef === undefined || rawRef === null || rawRef === '') return undefined
  if (typeof rawRef === 'number') {
    if (!Number.isInteger(rawRef) || rawRef < 0) throw makeError('invalid_args', '元素 ref 必须为非负整数')
    return String(rawRef)
  }
  if (typeof rawRef === 'string') {
    const s = rawRef.trim()
    if (!/^\d+$/.test(s)) throw makeError('invalid_args', '元素 ref 格式无效')
    return s
  }
  throw makeError('invalid_args', '元素 ref 类型无效')
}

// 与 Linux 适配器相同：字段不存在＝不核对；null＝没有确认过控件；{role,name}＝必须是这个控件。
function expectField(args) {
  if (!args || !Object.prototype.hasOwnProperty.call(args, 'expect')) return {}
  const e = args.expect
  if (e === null || typeof e !== 'object') return {expect: null}
  const pick = v => (v === null || v === undefined ? null : String(v))
  return {expect: {role: pick(e.role), name: pick(e.name)}}
}

function parseFiniteCoord(val, label) {
  if (typeof val !== 'number' || !Number.isFinite(val) || Math.abs(val) > 100000) {
    throw makeError('invalid_args', label + ' 坐标必须是有效数字')
  }
  return Math.round(val)
}

function parseBoundInt(val, fallback, min, max, label) {
  if (val === undefined || val === null) return fallback
  const n = Number(val)
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw makeError('invalid_args', `${label} 必须是 ${min}..${max} 之间的整数`)
  }
  return n
}

function parseJxaJson(stdout) {
  const text = String(stdout ?? '').trim()
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean)
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].startsWith('{') && lines[i].endsWith('}')) {
        try {
          return JSON.parse(lines[i])
        } catch {
          // continue upward
        }
      }
    }
    return null
  }
}

function classifyExecError(err, cmdName, fallbackMsg) {
  if (err && VALID_ERROR_CODES.has(err.code)) return err
  if (err?.code === 'ENOENT') {
    return makeError('missing_dependency', `找不到系统命令 ${cmdName}`)
  }
  if (err?.killed || err?.signal === 'SIGTERM' || err?.signal === 'SIGKILL' || err?.code === 'ETIMEDOUT') {
    return makeError('timeout', 'macOS 桌面操作超时')
  }
  const parsed = parseJxaJson(err?.stdout)
  if (parsed && parsed.ok === false && parsed.error) {
    return makeError(parsed.error.code, String(parsed.error.message || fallbackMsg).slice(0, 300))
  }
  const stderr = String(err?.stderr ?? '').slice(0, 500)
  if (/-1743|-1719|-25211|not allowed assistive access|not authorized|screen recording|could not create image/i.test(stderr)) {
    return makeError(
      'permission',
      '缺少 macOS 桌面权限，请在 系统设置 → 隐私与安全性 → 辅助功能 / 屏幕录制 中允许 Pharness（或运行 osascript 的终端）'
    )
  }
  return makeError('unsupported', fallbackMsg)
}

export function createAdapter(options = {}) {
  const env = options.env ?? process.env
  const hostPlatform = options.platform ?? process.platform
  const exec = options.exec ?? defaultExec
  const spawnChild = options.spawn ?? spawn
  const which = options.which ?? createDefaultWhich(env, hostPlatform)
  const scriptPath = options.scriptPath ?? fileURLToPath(SCRIPT_URL)
  const statusCacheMs = options.statusCacheMs ?? 5000
  const timeoutMs = options.timeoutMs ?? 10000
  const screenshotTimeoutMs = options.screenshotTimeoutMs ?? 15000
  const captureTmpDir = options.tmpDir ?? tmpdir()

  let statusCache = null
  const escWatchers = new Set()

  async function hasCmd(cmd) {
    try {
      return Boolean(await which(cmd))
    } catch {
      return false
    }
  }

  async function runJxa(payload, customTimeout) {
    if (!(await hasCmd('osascript'))) {
      throw makeError('missing_dependency', '找不到系统命令 osascript，无法执行 macOS 桌面操控')
    }
    const arg = typeof payload === 'string' ? payload : JSON.stringify(payload)
    let stdout
    try {
      const res = await exec('osascript', ['-l', 'JavaScript', scriptPath, arg], {
        timeout: customTimeout ?? timeoutMs,
        env,
      })
      stdout = res?.stdout ?? ''
    } catch (err) {
      throw classifyExecError(err, 'osascript', 'macOS 桌面脚本执行失败')
    }

    const parsed = parseJxaJson(stdout)
    if (!parsed || typeof parsed !== 'object') {
      throw makeError('unsupported', 'macOS 桌面脚本返回了无法解析的结果')
    }
    if (parsed.ok === false) {
      const errInfo = parsed.error || {}
      throw makeError(errInfo.code, String(errInfo.message || 'macOS 桌面操作失败').slice(0, 300))
    }
    return parsed.result
  }

  async function status() {
    const now = Date.now()
    if (statusCache && statusCacheMs > 0 && now - statusCache.ts < statusCacheMs) {
      return {
        ...statusCache.value,
        details: [...statusCache.value.details],
      }
    }

    const [hasOsascript, hasScreencapture] = await Promise.all([
      hasCmd('osascript'),
      hasCmd('screencapture'),
    ])

    const details = []
    if (!hasOsascript) {
      const value = {
        read: false,
        control: false,
        tree: false,
        accessibility: false,
        screenRecording: false,
        details: ['缺少 osascript 命令，无法访问 macOS 桌面接口'],
      }
      statusCache = {ts: now, value}
      return {...value, details: [...value.details]}
    }

    let jxaStatus = null
    try {
      jxaStatus = await runJxa('status', Math.min(timeoutMs, 8000))
    } catch (err) {
      const value = {
        read: false,
        control: false,
        tree: false,
        accessibility: false,
        screenRecording: false,
        details: [err.message || '无法检测 macOS 桌面权限状态'],
      }
      statusCache = {ts: now, value}
      return {...value, details: [...value.details]}
    }

    const accessibility = Boolean(jxaStatus?.accessibility)
    const screenRecording = Boolean(jxaStatus?.screenRecording)
    const secureDesktop = Boolean(jxaStatus?.secureDesktop)
    const pidEventSupported = jxaStatus?.pidEventSupported !== false
    const scrollSupported = jxaStatus?.scrollSupported !== false

    if (!accessibility) {
      details.push('缺少辅助功能权限：请在 系统设置 → 隐私与安全性 → 辅助功能 中允许 Pharness（或运行 osascript 的终端）')
    }
    if (!screenRecording) {
      details.push('缺少屏幕录制权限：请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 Pharness（或运行 osascript 的终端）')
    }
    if (!hasScreencapture) {
      details.push('缺少 screencapture 命令，无法截取窗口画面')
    }
    if (secureDesktop) {
      details.push('当前处于锁屏或安全桌面状态，无法执行操作')
    }
    if (accessibility && !pidEventSupported) {
      details.push('当前 macOS JXA 环境不支持进程级后台事件（CGEventPostToPid），仅支持辅助功能元素动作与属性写入')
    } else if (accessibility && !scrollSupported) {
      details.push('当前 macOS 环境不支持进程级后台滚轮事件（CGEventCreateScrollWheelEvent2），滚动操作将返回 unsupported')
    }

    const canScreenshot = hasScreencapture && screenRecording
    const value = {
      accessibility,
      screenRecording,
      read: Boolean(accessibility || canScreenshot),
      control: Boolean(accessibility && !secureDesktop),
      tree: Boolean(accessibility && !secureDesktop),
      details,
    }
    statusCache = {ts: now, value}
    return {...value, details: [...value.details]}
  }

  async function listWindows() {
    const res = await runJxa({op: 'listWindows'})
    const raw = Array.isArray(res?.windows) ? res.windows : []
    const windows = []
    for (const item of raw) {
      if (!item || typeof item !== 'object') continue
      const title = String(item.title ?? '').trim()
      if (!title) continue
      const id = Number(item.id)
      if (!Number.isSafeInteger(id) || id <= 0) continue
      windows.push({
        id,
        title: title.slice(0, 300),
        app: String(item.app ?? '').trim().slice(0, 200),
        pid: Math.max(0, Math.round(Number(item.pid) || 0)),
        x: Math.round(Number(item.x) || 0),
        y: Math.round(Number(item.y) || 0),
        w: Math.max(0, Math.round(Number(item.w) || 0)),
        h: Math.max(0, Math.round(Number(item.h) || 0)),
        active: Boolean(item.active),
      })
      if (windows.length >= 100) break
    }
    return {windows}
  }

  async function getTree(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    const maxDepth = parseBoundInt(args?.maxDepth, 6, 1, 20, 'maxDepth')
    const maxNodes = parseBoundInt(args?.maxNodes, 200, 1, 500, 'maxNodes')
    const res = await runJxa({op: 'getTree', windowId, maxDepth, maxNodes})
    const raw = Array.isArray(res?.nodes) ? res.nodes : []
    const nodes = raw.slice(0, maxNodes).map((n, idx) => {
      const isPassword = Boolean(n?.password) || n?.role === 'AXSecureTextField'
      return {
        ref: String(n?.ref ?? idx),
        parent: n?.parent === null || n?.parent === undefined ? null : String(n.parent),
        role: String(n?.role ?? 'AXUnknown').slice(0, 120),
        name: String(n?.name ?? '').slice(0, 200),
        value: isPassword ? '' : String(n?.value ?? '').slice(0, 500),
        password: isPassword,
        enabled: n?.enabled !== false,
        x: Math.round(Number(n?.x) || 0),
        y: Math.round(Number(n?.y) || 0),
        w: Math.max(0, Math.round(Number(n?.w) || 0)),
        h: Math.max(0, Math.round(Number(n?.h) || 0)),
      }
    })
    return {nodes}
  }

  async function screenshot(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    if (!(await hasCmd('screencapture'))) {
      throw makeError('missing_dependency', '找不到系统命令 screencapture，无法截图')
    }
    const info = await runJxa({op: 'windowInfo', windowId})
    if (info?.screenRecording === false) {
      throw makeError(
        'permission',
        '缺少屏幕录制权限，请在 系统设置 → 隐私与安全性 → 屏幕录制 中允许 Pharness（或运行 osascript 的终端）'
      )
    }

    const tmpFile = join(captureTmpDir, `pharness-mac-${process.pid}-${randomUUID()}.png`)
    const tryCapture = async capArgs => {
      await exec('screencapture', capArgs, {timeout: screenshotTimeoutMs, env})
      const buf = await readFile(tmpFile)
      const dims = readPngDimensions(buf)
      return {png: buf, width: dims.width, height: dims.height}
    }

    try {
      try {
        return await tryCapture(['-l', String(info.id ?? windowId), '-x', '-t', 'png', tmpFile])
      } catch (firstErr) {
        const w = Math.round(Number(info?.w) || 0)
        const h = Math.round(Number(info?.h) || 0)
        if (w > 0 && h > 0 && firstErr?.code !== 'timeout') {
          const x = Math.round(Number(info?.x) || 0)
          const y = Math.round(Number(info?.y) || 0)
          try {
            return await tryCapture(['-R', `${x},${y},${w},${h}`, '-x', '-t', 'png', tmpFile])
          } catch (secondErr) {
            throw classifyExecError(secondErr, 'screencapture', 'macOS 窗口截图失败，请检查屏幕录制权限')
          }
        }
        throw classifyExecError(firstErr, 'screencapture', 'macOS 窗口截图失败，请检查屏幕录制权限')
      }
    } finally {
      await unlink(tmpFile).catch(() => {})
    }
  }

  async function focus(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    await runJxa({op: 'focus', windowId})
    return {ok: true}
  }

  async function click(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    const ref = parseRef(args?.ref)
    const expected = expectField(args)
    if (ref !== undefined) {
      const res = await runJxa({op: 'click', windowId, ref, ...expected})
      return res?.via ? {ok: true, via: String(res.via)} : {ok: true}
    }
    const x = parseFiniteCoord(args?.x, 'x')
    const y = parseFiniteCoord(args?.y, 'y')
    const res = await runJxa({op: 'click', windowId, x, y, ...expected})
    return res?.via ? {ok: true, via: String(res.via)} : {ok: true}
  }

  async function type(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    const text = args?.text
    if (typeof text !== 'string' || text.length === 0 || text.length > 10000) {
      throw makeError('invalid_args', '输入文本必须为 1..10000 字的非空字符串')
    }
    const ref = parseRef(args?.ref)
    const res = await runJxa({op: 'type', windowId, ref, text, ...expectField(args)})
    return res?.via ? {ok: true, via: String(res.via)} : {ok: true}
  }

  async function key(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    const normKey = normalizeMacKey(args?.key)
    const normMods = normalizeMacModifiers(args?.modifiers)
    const res = await runJxa({op: 'key', windowId, key: normKey, modifiers: normMods})
    return res?.via ? {ok: true, via: String(res.via)} : {ok: true}
  }

  async function scroll(args = {}) {
    const windowId = parseWindowId(args?.windowId, true)
    const rawDir = typeof args?.direction === 'string' ? args.direction.trim().toLowerCase() : ''
    if (!SCROLL_DIRECTIONS.has(rawDir)) {
      throw makeError('invalid_args', '滚动方向必须是 up / down / left / right')
    }
    const amount = parseBoundInt(args?.amount, 3, 1, 100, 'amount')
    const hasX = args?.x !== undefined && args?.x !== null
    const hasY = args?.y !== undefined && args?.y !== null
    if (hasX !== hasY) {
      throw makeError('invalid_args', '滚动坐标 x 与 y 必须同时提供或同时省略')
    }
    const x = hasX ? parseFiniteCoord(args.x, 'x') : undefined
    const y = hasY ? parseFiniteCoord(args.y, 'y') : undefined
    const res = await runJxa({op: 'scroll', windowId, direction: rawDir, amount, x, y})
    return res?.via ? {ok: true, via: String(res.via)} : {ok: true}
  }

  // 仅看硬件 Esc 按键状态（CGEventSourceKeyState + HIDSystemState），不申请额外权限、不吞按键。
  async function watchEsc(onEsc) {
    if (!(await hasCmd('osascript'))) {
      return {supported: false, active: false, reason: 'missing_dependency', stop() {}}
    }
    let active = true
    let child = null
    const stop = () => {
      if (!active) return
      active = false
      escWatchers.delete(handle)
      const c = child
      child = null
      if (c) {
        try { c.kill() } catch {}
      }
    }
    // 换下一段的空当里可能正好按着 Esc：接续的那一段开始时就按着也算。一段尽量长，空当才少。
    const startSlice = (follow = false) => {
      if (!active) return
      let out = ''
      let c
      try {
        c = spawnChild('osascript', ['-l', 'JavaScript', scriptPath, JSON.stringify({op: 'watchEsc', intervalMs: 40, maxMs: 120000, follow})], {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      } catch {
        stop()
        return
      }
      child = c
      c.stdout?.on('data', d => { out += String(d) })
      c.on('error', () => {
        if (child === c) child = null
        stop()
      })
      c.on('close', () => {
        if (child === c) child = null
        if (!active) return
        const parsed = parseJxaJson(out)
        if (parsed?.ok && parsed.result?.pressed) {
          stop()
          try { onEsc?.() } catch {}
          return
        }
        if (parsed?.ok && parsed.result?.timeout) {
          startSlice(true)
          return
        }
        stop()
      })
    }
    const handle = {supported: true, active: true, stop, alive: () => active}
    escWatchers.add(handle)
    startSlice()
    if (!active) {
      return {supported: true, active: false, reason: 'watch_failed', stop() {}}
    }
    return handle
  }

  function stop() {
    statusCache = null
    for (const w of [...escWatchers]) w.stop()
  }

  return {
    platform: 'darwin',
    status,
    listWindows,
    getTree,
    screenshot,
    focus,
    click,
    type,
    key,
    scroll,
    watchEsc,
    stop,
  }
}
