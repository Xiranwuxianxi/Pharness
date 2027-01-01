// 离线自测脚本（第二版·独立虚拟键鼠）：验证 macOS (darwin.mjs / mac.js) 与 Linux (linux.mjs) 桌面适配器。
// 不依赖 macOS / Linux 桌面环境，通过注入模拟 exec / which / env 验证，且不修改 package.json。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {EventEmitter} from 'node:events'
import {execFile, execFileSync} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import vm from 'node:vm'

import {
  createAdapter as createDarwinAdapter,
  normalizeMacKey,
  normalizeMacModifiers,
  readPngDimensions,
} from '../apps/projects/desktop/darwin.mjs'

import {
  createAdapter as createLinuxAdapter,
  DEFAULT_ATSPI_SCRIPT,
  DEFAULT_X11_XSEND_SCRIPT,
  detectSession,
  normalizeLinuxKey,
  normalizeLinuxModifiers,
  parseWmctrl,
  toXdotoolKey,
} from '../apps/projects/desktop/linux.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

function makeFakePng(width, height) {
  const buf = Buffer.alloc(33)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32BE(13, 8)
  buf.write('IHDR', 12, 'ascii')
  buf.writeUInt32BE(width, 16)
  buf.writeUInt32BE(height, 20)
  buf[24] = 8
  buf[25] = 6
  return buf
}

test('静态检查：UTF-8 + LF、mac.js JXA 语法边界、以及全量禁词零命中', () => {
  const darwinSrc = readFileSync(join(root, 'apps/projects/desktop/darwin.mjs'), 'utf8')
  const macSrc = readFileSync(join(root, 'apps/projects/desktop/mac.js'), 'utf8')
  const linuxSrc = readFileSync(join(root, 'apps/projects/desktop/linux.mjs'), 'utf8')

  for (const [name, src] of [
    ['darwin.mjs', darwinSrc],
    ['mac.js', macSrc],
    ['linux.mjs', linuxSrc],
  ]) {
    assert.ok(!src.includes('\r\n'), `${name} 不得包含 CRLF`)
    assert.ok(src.length > 500, `${name} 内容过短`)
  }

  assert.match(macSrc, /\bfunction\s+run\s*\(\s*argv\s*\)/, 'mac.js 必须定义顶层 run(argv)')
  assert.ok(!/\brequire\s*\(/.test(macSrc), 'mac.js 不得使用 CommonJS require()')
  assert.ok(!/\bimport\s+/.test(macSrc), 'mac.js 不得使用 ESM import')
  assert.ok(!/\bprocess\./.test(macSrc), 'mac.js 不得引用 Node process')
  assert.ok(macSrc.includes('CGEventPostToPid'), 'mac.js 应使用 CGEventPostToPid 定向投递')

  // macOS 禁词检查
  const macForbidden = [
    /keystroke/i,
    /key\s+code/i,
    /click\s+at/i,
    /CGEventPost\s*\(/,
    /CGEventPostToPSN/,
    /AXRaise/,
    /frontmost\s*=\s*true/,
    /NSPasteboard/,
  ]
  for (const [name, src] of [['darwin.mjs', darwinSrc], ['mac.js', macSrc]]) {
    for (const re of macForbidden) {
      assert.equal(re.test(src), false, `${name} 不得包含禁词 ${re}`)
    }
  }

  // Linux 禁词检查
  const linuxForbidden = [
    /\bwtype\b/i,
    /\bydotool\b/i,
    /\bwindowactivate\b/i,
    /\bXWarpPointer\b/i,
    /\bXTEST\b/i,
  ]
  for (const re of linuxForbidden) {
    assert.equal(re.test(linuxSrc), false, `linux.mjs 不得包含禁词 ${re}`)
  }

  // 检查 linux.mjs 中不存在不带 --window 的 xdotool 输入调用
  assert.equal(/\['(?:mousemove|click)'/.test(linuxSrc), false, 'linux.mjs 不得使用 xdotool mousemove/click')
  assert.ok(DEFAULT_ATSPI_SCRIPT.includes('Atspi'), 'linux.mjs 应包含 AT-SPI Python 脚本')
  assert.ok(DEFAULT_X11_XSEND_SCRIPT.includes('XSendEvent'), 'linux.mjs 应包含 XSendEvent Python 脚本')
})

test('PNG IHDR 尺寸解析与非法头校验', () => {
  const png = makeFakePng(1440, 900)
  assert.deepEqual(readPngDimensions(png), {width: 1440, height: 900})
  assert.throws(() => readPngDimensions(Buffer.from('not a png')), {code: 'unsupported'})
  assert.throws(() => readPngDimensions(makeFakePng(0, 100)), {code: 'unsupported'})
})

test('darwin.mjs：键名与修饰键标准化及非法参数拦截', () => {
  assert.equal(normalizeMacKey('Return'), 'enter')
  assert.equal(normalizeMacKey('Escape'), 'esc')
  assert.equal(normalizeMacKey('del'), 'delete')
  assert.equal(normalizeMacKey(' '), 'space')
  assert.equal(normalizeMacKey('F12'), 'f12')
  assert.equal(normalizeMacKey('A'), 'a')
  assert.deepEqual(normalizeMacModifiers(['Control', 'Option', 'Win', 'meta', 'shift']), ['ctrl', 'alt', 'cmd', 'shift'])
  assert.throws(() => normalizeMacKey('unknown_key'), {code: 'invalid_args'})
  assert.throws(() => normalizeMacModifiers(['hyper']), {code: 'invalid_args'})
})

test('darwin.mjs：status 缓存与后台能力字段、focus 不激活、key/scroll/click/type 强制 windowId', async () => {
  let statusCalls = 0
  const jxaReqs = []
  let capturedTmpPath = ''

  const adapter = createDarwinAdapter({
    statusCacheMs: 5000,
    which: async () => '/usr/bin/mock',
    exec: async (cmd, args) => {
      if (cmd === 'osascript') {
        if (args[3] === 'status') {
          statusCalls++
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                accessibility: true,
                screenRecording: true,
                secureDesktop: false,
                pidEventSupported: true,
                scrollSupported: true,
              },
            }),
            stderr: '',
          }
        }
        const req = JSON.parse(args[3])
        jxaReqs.push(req)
        if (req.op === 'getTree') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                nodes: [
                  {ref: '0', parent: null, role: 'AXWindow', name: 'App', value: '', password: false, enabled: true, x: 0, y: 0, w: 500, h: 400},
                  {ref: '1', parent: '0', role: 'AXSecureTextField', name: 'Pwd', value: 'LEAK', password: true, enabled: true, x: 10, y: 20, w: 200, h: 30},
                ],
              },
            }),
          }
        }
        if (req.op === 'windowInfo') {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {id: 101, x: 10, y: 20, w: 800, h: 600, screenRecording: true},
            }),
          }
        }
        if (req.op === 'focus') return {stdout: JSON.stringify({ok: true, result: {ok: true}})}
        if (req.op === 'click') return {stdout: JSON.stringify({ok: true, result: {ok: true, via: req.ref ? 'ax' : 'pid'}})}
        if (req.op === 'type') {
          if (req.ref === '1') {
            return {stdout: JSON.stringify({ok: false, error: {code: 'password_field', message: '禁止向密码框输入内容'}})}
          }
          if (req.ref === '9') {
            return {stdout: JSON.stringify({ok: false, error: {code: 'background_unsupported', message: '不支持后台写入'}})}
          }
          return {stdout: JSON.stringify({ok: true, result: {ok: true, via: req.ref ? 'ax' : 'pid'}})}
        }
        if (req.op === 'key') return {stdout: JSON.stringify({ok: true, result: {ok: true, via: 'pid'}})}
        if (req.op === 'scroll') return {stdout: JSON.stringify({ok: true, result: {ok: true, via: 'pid'}})}
      }
      if (cmd === 'screencapture') {
        capturedTmpPath = args[args.length - 1]
        writeFileSync(capturedTmpPath, makeFakePng(800, 600))
        return {stdout: '', stderr: ''}
      }
      throw new Error('unexpected cmd: ' + cmd)
    },
  })

  const st1 = await adapter.status()
  assert.deepEqual({read: st1.read, control: st1.control, tree: st1.tree}, {read: true, control: true, tree: true})
  await adapter.status()
  assert.equal(statusCalls, 1)
  adapter.stop()
  await adapter.status()
  assert.equal(statusCalls, 2)

  // 所有操作类接口必须带 windowId
  await assert.rejects(() => adapter.focus({}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.click({x: 10, y: 20}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.type({text: 'hi'}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.key({key: 'enter'}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.scroll({direction: 'down', amount: 3}), {code: 'invalid_args'})

  assert.deepEqual(await adapter.focus({windowId: 101}), {ok: true})
  assert.deepEqual(await adapter.click({windowId: 101, ref: '0'}), {ok: true, via: 'ax'})
  assert.deepEqual(await adapter.click({windowId: 101, x: 50, y: 60}), {ok: true, via: 'pid'})
  assert.deepEqual(await adapter.type({windowId: 101, text: '你好'}), {ok: true, via: 'pid'})
  assert.deepEqual(await adapter.key({windowId: 101, key: 'Return', modifiers: ['cmd']}), {ok: true, via: 'pid'})
  assert.deepEqual(await adapter.scroll({windowId: 101, direction: 'down', amount: 4, x: 100, y: 200}), {ok: true, via: 'pid'})

  const keyReq = jxaReqs.find(r => r.op === 'key')
  assert.deepEqual(keyReq, {op: 'key', windowId: 101, key: 'enter', modifiers: ['cmd']})
  const scrollReq = jxaReqs.find(r => r.op === 'scroll')
  assert.deepEqual(scrollReq, {op: 'scroll', windowId: 101, direction: 'down', amount: 4, x: 100, y: 200})

  const tree = await adapter.getTree({windowId: 101})
  assert.equal(tree.nodes[1].password, true)
  assert.equal(tree.nodes[1].value, '')

  await assert.rejects(() => adapter.type({windowId: 101, ref: '1', text: 'secret'}), {code: 'password_field'})
  await assert.rejects(() => adapter.type({windowId: 101, ref: '9', text: 'abc'}), {code: 'background_unsupported'})

  const shot = await adapter.screenshot({windowId: 101})
  assert.equal(shot.width, 800)
  assert.equal(existsSync(capturedTmpPath), false)
})

test('linux.mjs：会话检测、wmctrl 解析与 X11 键名映射', () => {
  assert.equal(detectSession({WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0'}), 'wayland')
  assert.equal(detectSession({XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0'}), 'wayland')
  assert.equal(detectSession({DISPLAY: ':0'}), 'x11')
  assert.equal(detectSession({}), 'none')

  const wmctrlSample = [
    '0x03c00007  0 1234   100  200  1280 720  Navigator.firefox      host1 Mozilla Firefox - Docs',
    '0x04000010  0 5678   -10  50   800  600  code.Code              host1 Visual Studio Code',
    '0x04000011  0 9999   0    0    500  500  N/A                    host1    ',
  ].join('\n')
  const parsed = parseWmctrl(wmctrlSample, '62914567')
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].id, '62914567')
  assert.equal(parsed[0].active, true)
  assert.equal(parsed[1].x, -10)

  assert.equal(normalizeLinuxKey('Return'), 'enter')
  assert.equal(normalizeLinuxKey('Escape'), 'esc')
  assert.deepEqual(normalizeLinuxModifiers(['Control', 'Option', 'cmd', 'shift']), ['ctrl', 'alt', 'super', 'shift'])
  assert.equal(toXdotoolKey('enter', ['ctrl', 'shift']), 'ctrl+shift+Return')
  assert.throws(() => normalizeLinuxKey('badkey'), {code: 'invalid_args'})
})

test('linux.mjs：X11 后台定向输入（--window、XSendEvent、focus 不激活、AT-SPI 密码保护）', async () => {
  const calls = []
  let focusedPwd = false
  let editableFallback = false
  let atspiClickAt = 'none'
  let atspiScroll = 'none'
  let tmpPngPath = ''

  const adapter = createLinuxAdapter({
    env: {DISPLAY: ':0'},
    which: async cmd => ['wmctrl', 'xdotool', 'import', 'python3'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'python3' && args.length === 2 && args[1].includes('Atspi')) {
        return {stdout: '', stderr: ''}
      }
      if (cmd === 'python3' && args[0] === '-c' && args.length === 3) {
        const script = args[1]
        const req = JSON.parse(args[2])
        if (script === DEFAULT_X11_XSEND_SCRIPT) {
          return {stdout: JSON.stringify({ok: true}), stderr: ''}
        }
        if (req.op === 'tree') {
          return {
            stdout: JSON.stringify({
              ok: true,
              nodes: [
                {ref: '0', parent: null, role: 'frame', name: 'Browser', value: '', password: false, enabled: true, x: 0, y: 0, w: 1000, h: 700},
                {ref: '1', parent: '0', role: 'password text', name: 'Pwd', value: 'SECRET', password: true, enabled: true, x: 10, y: 10, w: 200, h: 30},
              ],
            }),
          }
        }
        if (req.op === 'window_focused_is_password') {
          return {stdout: JSON.stringify({ok: true, password: focusedPwd})}
        }
        if (req.op === 'type_window_focused') {
          if (focusedPwd) {
            return {stdout: JSON.stringify({ok: false, code: 'password_field', message: '目标窗口当前焦点位于密码框'})}
          }
          return {stdout: JSON.stringify({ok: true, method: editableFallback ? 'none' : 'editable'})}
        }
        if (req.op === 'click_ref') {
          return {stdout: JSON.stringify({ok: true, method: 'action'})}
        }
        if (req.op === 'click_at') {
          if (atspiClickAt === 'not_found') return {stdout: JSON.stringify({ok: false, code: 'not_found', message: 'AT-SPI 未找到匹配窗口'})}
          return {stdout: JSON.stringify({ok: true, method: atspiClickAt})}
        }
        if (req.op === 'scroll') {
          if (atspiScroll === 'not_found') return {stdout: JSON.stringify({ok: false, code: 'not_found', message: 'AT-SPI 未找到匹配窗口'})}
          return {stdout: JSON.stringify({ok: true, method: atspiScroll})}
        }
        if (req.op === 'type_ref') {
          if (req.ref === '1') {
            return {stdout: JSON.stringify({ok: false, code: 'password_field', message: '禁止向密码框输入内容'})}
          }
          return {stdout: JSON.stringify({ok: true, method: 'editable'})}
        }
      }
      if (cmd === 'xdotool' && args[0] === 'getactivewindow') {
        return {stdout: '62914567\n', stderr: ''}
      }
      if (cmd === 'wmctrl') {
        return {stdout: '0x03c00007 0 1234 10 20 1000 700 nav.Firefox host Browser\n', stderr: ''}
      }
      if (cmd === 'import') {
        tmpPngPath = args[2].replace(/^png:/, '')
        writeFileSync(tmpPngPath, makeFakePng(1000, 700))
        return {stdout: '', stderr: ''}
      }
      if (cmd === 'xdotool') {
        // 断言任何 xdotool 输入操作都必须显式携带 --window，绝不允许激活窗口
        assert.notEqual(args[0], 'windowactivate', '绝不能调用 windowactivate')
        if (['type', 'key', 'click', 'mousemove'].includes(args[0])) {
          assert.equal(args[1], '--window', 'xdotool 输入命令必须携带 --window')
        }
        return {stdout: '', stderr: ''}
      }
      throw new Error('unexpected exec: ' + cmd + ' ' + JSON.stringify(args))
    },
  })

  const st = await adapter.status()
  assert.deepEqual({read: st.read, control: st.control, tree: st.tree}, {read: true, control: true, tree: true})

  // focus 不激活窗口
  assert.deepEqual(await adapter.focus({windowId: '62914567'}), {ok: true})
  assert.equal(calls.some(([c, a]) => c === 'xdotool' && a[0] === 'windowactivate'), false)

  // key / scroll / click / type 必须带 windowId
  await assert.rejects(() => adapter.key({key: 'enter'}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.scroll({direction: 'down', amount: 3}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.click({x: 10, y: 20}), {code: 'invalid_args'})
  await assert.rejects(() => adapter.type({text: 'hi'}), {code: 'invalid_args'})

  // click: ref -> AT-SPI；坐标优先 AT-SPI 命中元素，只有 AT-SPI 明确找不到窗口（not_found）时才回退 XSendEvent
  assert.deepEqual(await adapter.click({windowId: '62914567', ref: '0'}), {ok: true, via: 'atspi'})
  atspiClickAt = 'not_found'
  assert.deepEqual(await adapter.click({windowId: '62914567', x: 120, y: 240}), {ok: true, via: 'xsend'})
  const xsendClick = calls.find(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT)
  assert.deepEqual(JSON.parse(xsendClick[1][2]), {op: 'click', windowId: '62914567', button: 1, amount: 1, x: 120, y: 240})
  atspiClickAt = 'action'
  assert.deepEqual(await adapter.click({windowId: '62914567', x: 120, y: 240}), {ok: true, via: 'atspi'})
  // 窗口在 AT-SPI 里但坐标处没有可动作的控件：如实报 background_unsupported，不回退合成事件造成假成功；
  // grab_focus 回退已删除，旧的 focus 结果同样不算成功。
  const xsendBefore = calls.filter(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT).length
  for (const method of ['none', 'focus']) {
    atspiClickAt = method
    await assert.rejects(() => adapter.click({windowId: '62914567', x: 15, y: 20}), {code: 'background_unsupported'})
  }
  assert.equal(calls.filter(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT).length, xsendBefore)
  atspiClickAt = 'none'

  // scroll: 优先 AT-SPI 滚动条数值；AT-SPI 找不到窗口时回退 XSendEvent button 5，窗口里没有可用滚动条时如实报错
  atspiScroll = 'not_found'
  assert.deepEqual(await adapter.scroll({windowId: '62914567', direction: 'down', amount: 4, x: 300, y: 400}), {ok: true, via: 'xsend'})
  atspiScroll = 'none'
  await assert.rejects(() => adapter.scroll({windowId: '62914567', direction: 'down', amount: 4, x: 300, y: 400}), {code: 'background_unsupported'})
  const xsendScroll = calls.filter(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT)[1]
  assert.deepEqual(JSON.parse(xsendScroll[1][2]), {op: 'scroll', windowId: '62914567', button: 5, amount: 4, x: 300, y: 400})
  atspiScroll = 'value'
  assert.deepEqual(await adapter.scroll({windowId: '62914567', direction: 'down', amount: 4}), {ok: true, via: 'atspi'})
  atspiScroll = 'none'

  // type: AT-SPI 优先，不支持时回退 xdotool type --window <id>
  assert.deepEqual(await adapter.type({windowId: '62914567', text: 'via-atspi'}), {ok: true, via: 'atspi'})
  editableFallback = true
  assert.deepEqual(await adapter.type({windowId: '62914567', text: '--flag-safe'}), {ok: true, via: 'xsend'})
  const xdoType = calls.find(([c, a]) => c === 'xdotool' && a[0] === 'type')
  assert.deepEqual(xdoType[1], ['type', '--window', '62914567', '--clearmodifiers', '--delay', '12', '--', '--flag-safe'])

  // key: xdotool key --window <id> + 密码框放行 Esc / Shift+Tab
  assert.deepEqual(await adapter.key({windowId: '62914567', key: 'enter', modifiers: ['ctrl']}), {ok: true, via: 'xsend'})
  const xdoKey = calls.find(([c, a]) => c === 'xdotool' && a[0] === 'key')
  assert.deepEqual(xdoKey[1], ['key', '--window', '62914567', '--clearmodifiers', 'ctrl+Return'])

  focusedPwd = true
  await assert.rejects(() => adapter.key({windowId: '62914567', key: 'a'}), {code: 'password_field'})
  await assert.rejects(() => adapter.type({windowId: '62914567', text: 'secret'}), {code: 'password_field'})
  assert.deepEqual(await adapter.key({windowId: '62914567', key: 'esc'}), {ok: true, via: 'xsend'})
  assert.deepEqual(await adapter.key({windowId: '62914567', key: 'tab', modifiers: ['shift']}), {ok: true, via: 'xsend'})
  focusedPwd = false

  const shot = await adapter.screenshot({windowId: '62914567'})
  assert.equal(shot.width, 1000)
  assert.equal(existsSync(tmpPngPath), false)
})

test('linux.mjs：X11 缺 xdotool 但有 AT-SPI 时 control 仍为 true；两者皆缺时 control 为 false', async () => {
  const withAtspi = createLinuxAdapter({
    env: {DISPLAY: ':0'},
    which: async cmd => ['wmctrl', 'import', 'python3'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async () => ({stdout: '', stderr: ''}),
  })
  const s1 = await withAtspi.status()
  assert.equal(s1.control, true)
  assert.equal(s1.tree, true)
  assert.ok(s1.details.some(d => d.includes('缺少 xdotool')))

  const noControl = createLinuxAdapter({
    env: {DISPLAY: ':0'},
    which: async cmd => ['wmctrl', 'import'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async () => ({stdout: '', stderr: ''}),
  })
  const s2 = await noControl.status()
  assert.equal(s2.read, true)
  assert.equal(s2.control, false)
  assert.equal(s2.tree, false)
  assert.ok(s2.details.some(d => d.includes('缺少 xdotool')))
})

test('linux.mjs：Wayland 仅 AT-SPI 可用时 control=true，不支持能力均抛 unsupported', async () => {
  let grimPath = ''

  // 无 AT-SPI：control 必须为 false
  const waylandNoAtspi = createLinuxAdapter({
    env: {WAYLAND_DISPLAY: 'wayland-0'},
    which: async cmd => (cmd === 'grim' ? '/usr/bin/grim' : null),
    exec: async (cmd, args) => {
      if (cmd === 'grim') {
        grimPath = args[0]
        writeFileSync(grimPath, makeFakePng(1920, 1080))
        return {stdout: '', stderr: ''}
      }
      throw new Error('unexpected: ' + cmd)
    },
  })
  const st0 = await waylandNoAtspi.status()
  assert.deepEqual({read: st0.read, control: st0.control, tree: st0.tree}, {read: true, control: false, tree: false})
  await assert.rejects(() => waylandNoAtspi.listWindows(), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.getTree({windowId: 1}), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.focus({windowId: 1}), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.key({windowId: 1, key: 'enter'}), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.scroll({windowId: 1, direction: 'down', amount: 3}), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.click({ref: '0'}), {code: 'unsupported'})
  await assert.rejects(() => waylandNoAtspi.type({text: 'hi'}), {code: 'unsupported'})
  const shot = await waylandNoAtspi.screenshot({})
  assert.equal(shot.width, 1920)
  assert.equal(existsSync(grimPath), false)

  // 有 AT-SPI：control=true，支持应用级 click/type，其余仍 unsupported
  const waylandWithAtspi = createLinuxAdapter({
    env: {WAYLAND_DISPLAY: 'wayland-0'},
    which: async cmd => ['grim', 'python3'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async (cmd, args) => {
      if (cmd === 'python3' && args.length === 2 && args[1].includes('Atspi')) {
        return {stdout: '', stderr: ''}
      }
      if (cmd === 'python3' && args.length === 3) {
        const req = JSON.parse(args[2])
        if (req.op === 'wayland_click') return {stdout: JSON.stringify({ok: true, method: 'action'})}
        if (req.op === 'wayland_type') {
          if (req.text === 'pwd') {
            return {stdout: JSON.stringify({ok: false, code: 'password_field', message: '禁止向密码框输入内容'})}
          }
          return {stdout: JSON.stringify({ok: true, method: 'editable'})}
        }
      }
      throw new Error('unexpected: ' + cmd)
    },
  })
  const st1 = await waylandWithAtspi.status()
  assert.deepEqual({read: st1.read, control: st1.control, tree: st1.tree}, {read: true, control: true, tree: false})
  assert.deepEqual(await waylandWithAtspi.click({ref: '0'}), {ok: true, via: 'atspi'})
  assert.deepEqual(await waylandWithAtspi.type({text: 'hello wayland'}), {ok: true, via: 'atspi'})
  await assert.rejects(() => waylandWithAtspi.type({text: 'pwd'}), {code: 'password_field'})
  await assert.rejects(() => waylandWithAtspi.click({x: 10, y: 20}), {code: 'unsupported'})
  await assert.rejects(() => waylandWithAtspi.key({windowId: 1, key: 'a'}), {code: 'unsupported'})
  await assert.rejects(() => waylandWithAtspi.scroll({windowId: 1, direction: 'up', amount: 2}), {code: 'unsupported'})
  await assert.rejects(() => waylandWithAtspi.listWindows(), {code: 'unsupported'})

  // 无图形会话
  const headless = createLinuxAdapter({env: {}, which: async () => null})
  const hst = await headless.status()
  assert.deepEqual({read: hst.read, control: hst.control, tree: hst.tree}, {read: false, control: false, tree: false})
  await assert.rejects(() => headless.listWindows(), {code: 'unsupported'})
})

// ---- Linux 坐标点击/滚动：回退条件、超时与 expect 透传（假 exec，不执行 Python）----
function linuxStub({clickAt, scroll, clickRef, wmctrl} = {}) {
  const calls = []
  const adapter = createLinuxAdapter({
    env: {DISPLAY: ':0'},
    which: async cmd => ['wmctrl', 'xdotool', 'import', 'python3'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async (cmd, args) => {
      calls.push([cmd, args])
      if (cmd === 'python3' && args.length === 2) return {stdout: '', stderr: ''}
      if (cmd === 'python3' && args[1] === DEFAULT_X11_XSEND_SCRIPT) return {stdout: JSON.stringify({ok: true})}
      if (cmd === 'python3') {
        const req = JSON.parse(args[2])
        const answer = {click_at: clickAt, scroll, click_ref: clickRef}[req.op]
        if (typeof answer === 'function') return answer(req)
        if (answer) return {stdout: JSON.stringify(answer)}
      }
      if (cmd === 'xdotool') return {stdout: '62914567\n'}
      if (cmd === 'wmctrl') return {stdout: wmctrl ?? '0x03c00007 0 1234 10 20 1000 700 nav.Firefox host Browser\n'}
      throw new Error('unexpected exec: ' + cmd)
    },
  })
  const xsends = () => calls.filter(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT)
  const atspi = op => calls.filter(([c, a]) => c === 'python3' && a.length === 3 && a[1] === DEFAULT_ATSPI_SCRIPT)
    .map(([, a]) => JSON.parse(a[2])).filter(r => r.op === op)
  return {adapter, calls, xsends, atspi}
}
const killed = () => Object.assign(new Error('killed'), {killed: true, signal: 'SIGTERM'})

test('linux.mjs：坐标点击只在 AT-SPI 明确 not_found 时回退，timeout 不重试，none/ambiguous 如实报错', async () => {
  const win = '62914567'
  // timeout：脚本可能已执行动作，只是回包超时；不得再补发 XSendEvent。
  let s = linuxStub({clickAt: () => { throw killed() }})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240}), {code: 'timeout'})
  assert.equal(s.xsends().length, 0)
  // 脚本报告的其他错误保留错误码，不回退。
  s = linuxStub({clickAt: {ok: false, code: 'permission', message: '无权访问辅助功能总线'}})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240}), {code: 'permission', message: '无权访问辅助功能总线'})
  assert.equal(s.xsends().length, 0)
  // 多个可能的窗口：不能当成「没有 AT-SPI」回退。
  s = linuxStub({clickAt: {ok: false, code: 'ambiguous', message: 'AT-SPI 中有多个可能对应的窗口，无法确定目标窗口，已取消操作'}})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240}), {code: 'background_unsupported', message: /多个可能对应的窗口/})
  assert.equal(s.xsends().length, 0)
  // 窗口在 AT-SPI 里但没有命中可动作的控件：background_unsupported，不发合成事件。
  s = linuxStub({clickAt: {ok: true, method: 'none'}})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240}), {code: 'background_unsupported'})
  assert.equal(s.xsends().length, 0)
  // 适配器拒绝 expect 不一致时把 stale_ref 原样交给上层，不执行动作。
  s = linuxStub({clickAt: {ok: false, code: 'stale_ref', message: '界面可能已变化，目标控件与读取界面树时不一致，请重新读取界面树后再操作'}})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240, expect: {role: 'push button', name: '确定'}}), {code: 'stale_ref'})
  assert.equal(s.xsends().length, 0)
  // expect 与 wmctrl 几何透传给脚本；字段不存在与 null 区分开。
  assert.deepEqual(s.atspi('click_at')[0], {op: 'click_at', pid: 1234, title: 'Browser', geom: {x: 10, y: 20, w: 1000, h: 700},
    x: 120, y: 240, expect: {role: 'push button', name: '确定'}, maxDepth: 8, maxNodes: 300})
  s = linuxStub({clickAt: {ok: true, method: 'action'}})
  assert.deepEqual(await s.adapter.click({windowId: win, x: 1, y: 2, expect: null}), {ok: true, via: 'atspi'})
  assert.deepEqual(await s.adapter.click({windowId: win, x: 1, y: 2}), {ok: true, via: 'atspi'})
  assert.deepEqual(s.atspi('click_at').map(r => Object.hasOwn(r, 'expect') ? r.expect : 'absent'), [null, 'absent'])

  // not_found：目标没有 AT-SPI。调用方只确认到窗口本身（或没确认控件）时回退 XSendEvent；
  // 调用方确认的是某个具体控件而适配器已无法核对时拒绝。
  s = linuxStub({clickAt: {ok: false, code: 'not_found', message: 'AT-SPI 未找到匹配窗口'}})
  assert.deepEqual(await s.adapter.click({windowId: win, x: 120, y: 240, expect: {role: 'window', name: 'Browser'}}), {ok: true, via: 'xsend'})
  assert.deepEqual(await s.adapter.click({windowId: win, x: 120, y: 240, expect: null}), {ok: true, via: 'xsend'})
  assert.equal(s.xsends().length, 2)
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240, expect: {role: 'push button', name: '删除全部'}}), {code: 'stale_ref'})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240, expect: {role: 'window', name: '别的窗口'}}), {code: 'stale_ref'})
  assert.equal(s.xsends().length, 2)
  // 窗口已不在 wmctrl 列表：不再盲目回退。
  s = linuxStub({clickAt: {ok: true, method: 'action'}, wmctrl: ''})
  await assert.rejects(() => s.adapter.click({windowId: win, x: 120, y: 240}), {code: 'stale_ref'})
  assert.equal(s.xsends().length + s.atspi('click_at').length, 0)

  // click_ref：expect 透传；元素已知但无动作时按坐标回退仍保留，脚本超时不回退。
  s = linuxStub({clickRef: {ok: true, method: 'coords', x: 50, y: 60}})
  assert.deepEqual(await s.adapter.click({windowId: win, ref: '3', expect: {role: 'push button', name: '确定'}}), {ok: true, via: 'xsend'})
  assert.deepEqual(s.atspi('click_ref')[0].expect, {role: 'push button', name: '确定'})
  assert.deepEqual(JSON.parse(s.xsends()[0][1][2]), {op: 'click', windowId: win, button: 1, amount: 1, x: 50, y: 60})
  s = linuxStub({clickRef: () => { throw killed() }})
  await assert.rejects(() => s.adapter.click({windowId: win, ref: '3'}), {code: 'timeout'})
  assert.equal(s.xsends().length, 0)
})

test('linux.mjs：滚动只在 not_found 时回退，timeout 不重试，none 报 background_unsupported，坐标透传', async () => {
  const win = '62914567'
  let s = linuxStub({scroll: () => { throw killed() }})
  await assert.rejects(() => s.adapter.scroll({windowId: win, direction: 'down', amount: 2}), {code: 'timeout'})
  assert.equal(s.xsends().length, 0)
  s = linuxStub({scroll: {ok: true, method: 'none'}})
  await assert.rejects(() => s.adapter.scroll({windowId: win, direction: 'down', amount: 2, x: 300, y: 400}), {code: 'background_unsupported', message: /纵向滚动条/})
  await assert.rejects(() => s.adapter.scroll({windowId: win, direction: 'left', amount: 2}), {code: 'background_unsupported', message: /横向滚动条/})
  assert.equal(s.xsends().length, 0)
  assert.deepEqual(s.atspi('scroll')[0], {op: 'scroll', pid: 1234, title: 'Browser', geom: {x: 10, y: 20, w: 1000, h: 700},
    direction: 'down', amount: 2, x: 300, y: 400, maxDepth: 8, maxNodes: 300})
  s = linuxStub({scroll: {ok: false, code: 'ambiguous', message: 'AT-SPI 中有多个可能对应的窗口，无法确定目标窗口，已取消操作'}})
  await assert.rejects(() => s.adapter.scroll({windowId: win, direction: 'down', amount: 2}), {code: 'background_unsupported'})
  assert.equal(s.xsends().length, 0)
  s = linuxStub({scroll: {ok: true, method: 'value', moved: false}})
  assert.deepEqual(await s.adapter.scroll({windowId: win, direction: 'down', amount: 2}), {ok: true, via: 'atspi'})
  s = linuxStub({scroll: {ok: false, code: 'not_found', message: 'AT-SPI 未找到匹配窗口'}})
  assert.deepEqual(await s.adapter.scroll({windowId: win, direction: 'up', amount: 3, x: 5, y: 6}), {ok: true, via: 'xsend'})
  assert.deepEqual(JSON.parse(s.xsends()[0][1][2]), {op: 'scroll', windowId: win, button: 4, amount: 3, x: 5, y: 6})
})

// ---- 真实 AT-SPI 脚本 + 假 gi.repository.Atspi：验证 Python 端的选取与核对逻辑 ----
// 没有可用的 python3 时跳过（CI 的 Linux 环境都有）。脚本经由适配器的 exec 注入点执行，PYTHONPATH 指向假模块。
const FAKE_ATSPI = String.raw`
import json, os
_tree = json.load(open(os.environ['FAKE_ATSPI_TREE'], encoding='utf-8'))
_log_path = os.environ['FAKE_ATSPI_LOG']
def _log(entry):
    with open(_log_path, 'a', encoding='utf-8') as f:
        f.write(json.dumps(entry, ensure_ascii=False) + '\n')
class _Names:
    def __getattr__(self, name):
        return name
StateType = _Names()
Role = _Names()
CoordType = _Names()
class _Rect:
    def __init__(self, x, y, w, h):
        self.x, self.y, self.width, self.height = x, y, w, h
class _States:
    def __init__(self, names):
        self.names = set(names)
    def contains(self, s):
        return s in self.names
class _Comp:
    def __init__(self, n):
        self.n = n
    def get_extents(self, ct):
        return _Rect(*self.n['rect'])
    def grab_focus(self):
        _log({'grab_focus': self.n.get('id')})
        return True
class _Action:
    def __init__(self, n):
        self.n = n
    def get_n_actions(self):
        return len(self.n['actions'])
    def get_action_name(self, i):
        return self.n['actions'][i]
    def do_action(self, i):
        _log({'do_action': self.n.get('id'), 'index': i})
        return self.n.get('actionResult', True)
class _Value:
    def __init__(self, n):
        self.n = n
    def get_current_value(self):
        return self.n['value']['cur']
    def get_minimum_value(self):
        return self.n['value']['min']
    def get_maximum_value(self):
        return self.n['value']['max']
    def get_minimum_increment(self):
        return self.n['value'].get('step', 1)
    def set_current_value(self, v):
        _log({'set_value': self.n.get('id'), 'value': v})
        return True
class _Editable:
    def __init__(self, n):
        self.n = n
    def set_text_contents(self, text):
        _log({'set_text': self.n.get('id'), 'text': text})
        return True
    def insert_text(self, pos, text, length):
        _log({'insert_text': self.n.get('id'), 'text': text})
        return True
class Accessible:
    def __init__(self, n):
        self.n = n
        self.kids = [Accessible(c) for c in n.get('children', [])]
    def get_child_count(self):
        return len(self.kids)
    def get_child_at_index(self, i):
        return self.kids[i]
    def get_process_id(self):
        return self.n.get('pid', -1)
    def get_name(self):
        return self.n.get('name', '')
    def get_role_name(self):
        return self.n.get('role', '')
    def get_role(self):
        return self.n.get('role', '')
    def get_state_set(self):
        return _States(self.n.get('states', ['ENABLED', 'SHOWING', 'VISIBLE']))
    def get_component_iface(self):
        return _Comp(self.n) if 'rect' in self.n else None
    def get_action_iface(self):
        return _Action(self.n) if 'actions' in self.n else None
    def get_value_iface(self):
        return _Value(self.n) if 'value' in self.n else None
    def get_text_iface(self):
        return None
    def get_editable_text_iface(self):
        return _Editable(self.n) if self.n.get('editable') else None
_desktop = Accessible(_tree)
def get_desktop(i):
    return _desktop
`

function findPython() {
  for (const bin of ['python3', 'python']) {
    try {
      const out = execFileSync(bin, ['-c', 'import sys;print(sys.version_info[0])'], {encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'ignore']})
      if (out.trim() === '3') return bin
    } catch {}
  }
  return null
}
const PYTHON = findPython()

const btn = (id, name, rect, extra = {}) => ({id, role: 'push button', name, rect, actions: ['click'], ...extra})
const bar = (id, rect, vertical, cur = 50) => ({id, role: 'scroll bar', name: '', rect, value: {cur, min: 0, max: 100, step: 10},
  states: ['ENABLED', 'SHOWING', 'VISIBLE', vertical ? 'VERTICAL' : 'HORIZONTAL']})
const frame = (name, rect, children) => ({role: 'frame', name, rect, children})
const app = (pid, windows) => ({role: 'application', name: 'app', pid, children: windows})
const MAIN_TREE = {role: 'desktop', children: [app(1234, [frame('Browser', [10, 20, 1000, 700], [
  {id: 'panel', role: 'panel', name: '', rect: [10, 20, 1000, 700], children: [
    btn('ok', '确定', [100, 100, 80, 30]),
    // 与「确定」完全重叠但不在显示中（隐藏页）：不得命中。
    btn('hidden', '删除全部', [100, 100, 80, 30], {states: ['ENABLED', 'VISIBLE']}),
    btn('del', '删除全部', [200, 100, 80, 30]),
    {id: 'entry', role: 'text', name: '输入框', rect: [100, 200, 200, 30], actions: ['activate'], editable: true,
      states: ['ENABLED', 'SHOWING', 'VISIBLE', 'EDITABLE', 'FOCUSABLE']},
    // 动作失败的按钮位于一个也带动作的外层控件里：不得升级去点外层。
    {id: 'outer', role: 'filler', name: '外层', rect: [390, 90, 120, 60], actions: ['click'], children: [
      btn('broken', '失灵按钮', [400, 100, 80, 30], {actionResult: false})]},
    {id: 'group', role: 'panel', name: '分组', rect: [590, 90, 120, 60], actions: ['click'], children: [
      btn('disabled', '不可用', [600, 100, 80, 30], {states: ['SHOWING', 'VISIBLE']})]},
    {id: 'side', role: 'scroll pane', name: '侧栏', rect: [10, 300, 200, 400], children: [bar('sideV', [195, 300, 15, 400], true)]},
    {id: 'main', role: 'scroll pane', name: '正文', rect: [220, 300, 780, 400], children: [
      bar('mainV', [985, 300, 15, 400], true), bar('mainH', [220, 685, 765, 15], false)]},
  ]}])])]}

async function withFakeAtspi(t, tree, wmctrl, run) {
  if (!PYTHON) return t.skip('没有可用的 python3，跳过真实 AT-SPI 脚本测试')
  const dir = mkdtempSync(join(tmpdir(), 'pharness-atspi-'))
  t.after(() => rmSync(dir, {recursive: true, force: true}))
  mkdirSync(join(dir, 'gi', 'repository'), {recursive: true})
  writeFileSync(join(dir, 'gi', '__init__.py'), 'def require_version(*a, **k):\n    pass\n')
  writeFileSync(join(dir, 'gi', 'repository', '__init__.py'), '')
  writeFileSync(join(dir, 'gi', 'repository', 'Atspi.py'), FAKE_ATSPI)
  const treeFile = join(dir, 'tree.json'), logFile = join(dir, 'log.jsonl')
  writeFileSync(treeFile, JSON.stringify(tree))
  const xsends = []
  const adapter = createLinuxAdapter({
    env: {DISPLAY: ':0'},
    which: async cmd => ['wmctrl', 'xdotool', 'import', 'python3'].includes(cmd) ? '/usr/bin/' + cmd : null,
    exec: async (cmd, args) => {
      if (cmd === 'python3' && args.length === 2) return {stdout: '', stderr: ''}
      if (cmd === 'python3' && args[1] === DEFAULT_X11_XSEND_SCRIPT) { xsends.push(JSON.parse(args[2])); return {stdout: JSON.stringify({ok: true})} }
      if (cmd === 'python3' && args[1] === DEFAULT_ATSPI_SCRIPT) {
        const env = {...process.env, PYTHONPATH: dir, PYTHONIOENCODING: 'utf-8', FAKE_ATSPI_TREE: treeFile, FAKE_ATSPI_LOG: logFile}
        return await new Promise((done, fail) => execFile(PYTHON, args, {env, encoding: 'utf8', timeout: 20000},
          (err, stdout, stderr) => err ? fail(Object.assign(err, {stdout, stderr})) : done({stdout, stderr})))
      }
      if (cmd === 'xdotool') return {stdout: '\n'}
      if (cmd === 'wmctrl') return {stdout: wmctrl}
      throw new Error('unexpected exec: ' + cmd)
    },
  })
  const log = () => {
    const text = existsSync(logFile) ? readFileSync(logFile, 'utf8') : ''
    writeFileSync(logFile, '')
    return text.split('\n').filter(Boolean).map(line => JSON.parse(line))
  }
  await run({adapter, log, xsends})
}
const BROWSER_WMCTRL = '0x03c00007 0 1234 10 20 1000 700 nav.Firefox host Browser\n'

test('AT-SPI 脚本：坐标点击先核对 expect，只动作选中的那一个控件，文本框与隐藏/不可用控件按规则处理', async t => {
  await withFakeAtspi(t, MAIN_TREE, BROWSER_WMCTRL, async ({adapter, log, xsends}) => {
    const W = '62914567'
    // expect 一致：只对命中的最小可见控件（不是重叠的隐藏按钮）执行一次动作。
    assert.deepEqual(await adapter.click({windowId: W, x: 120, y: 110, expect: {role: 'push button', name: '确定'}}), {ok: true, via: 'atspi'})
    assert.deepEqual(log(), [{do_action: 'ok', index: 0}])
    // expect 不一致（界面已变化）：拒绝且不执行任何动作。
    await assert.rejects(() => adapter.click({windowId: W, x: 220, y: 110, expect: {role: 'push button', name: '确定'}}), {code: 'stale_ref', message: /重新读取界面树/})
    // expect 为 null（调用方没有确认过控件）而坐标处有具体控件：拒绝。
    await assert.rejects(() => adapter.click({windowId: W, x: 220, y: 110, expect: null}), {code: 'stale_ref'})
    assert.deepEqual(log(), [])
    // 文本框：不调用 activate，也不用 grab_focus。
    await assert.rejects(() => adapter.click({windowId: W, x: 150, y: 210, expect: {role: 'text', name: '输入框'}}), {code: 'background_unsupported', message: /控件编号/})
    assert.deepEqual(log(), [])
    // 动作失败：不升级到外层控件，如实报错。
    await assert.rejects(() => adapter.click({windowId: W, x: 420, y: 110, expect: {role: 'push button', name: '失灵按钮'}}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [{do_action: 'broken', index: 0}])
    // 不可用的按钮不作候选，命中它所在的分组（desktop.mjs 也按同一规则得出 expect）。
    assert.deepEqual(await adapter.click({windowId: W, x: 620, y: 110, expect: {role: 'panel', name: '分组'}}), {ok: true, via: 'atspi'})
    assert.deepEqual(log(), [{do_action: 'group', index: 0}])
    // 坐标处只有没有动作的容器：none → background_unsupported，不发合成事件。
    await assert.rejects(() => adapter.click({windowId: W, x: 900, y: 150, expect: {role: 'panel', name: ''}}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [])
    assert.equal(xsends.length, 0)
    // 界面树带上可见性，供 desktop.mjs 用同一规则判断命中。
    const {nodes} = await adapter.getTree({windowId: W})
    assert.equal(nodes.find(n => n.name === '删除全部' && n.visible === false)?.x, 100)
    assert.equal(nodes.find(n => n.name === '确定').visible, true)
  })
})

test('AT-SPI 脚本：click_ref/type_ref 同样核对 expect；按 ref 点文本框不调用 activate', async t => {
  await withFakeAtspi(t, MAIN_TREE, BROWSER_WMCTRL, async ({adapter, log}) => {
    const W = '62914567'
    const {nodes} = await adapter.getTree({windowId: W})
    const ref = name => nodes.find(n => n.name === name && n.visible).ref
    await assert.rejects(() => adapter.click({windowId: W, ref: ref('确定'), expect: {role: 'push button', name: '删除全部'}}), {code: 'stale_ref'})
    await assert.rejects(() => adapter.type({windowId: W, ref: ref('输入框'), text: 'hi', expect: {role: 'text', name: '别的框'}}), {code: 'stale_ref'})
    assert.deepEqual(log(), [])
    assert.deepEqual(await adapter.click({windowId: W, ref: ref('确定'), expect: {role: 'push button', name: '确定'}}), {ok: true, via: 'atspi'})
    assert.deepEqual(await adapter.type({windowId: W, ref: ref('输入框'), text: 'hi', expect: {role: 'text', name: '输入框'}}), {ok: true, via: 'atspi'})
    // 不带 expect 的旧调用方式保持可用。
    assert.deepEqual(await adapter.click({windowId: W, ref: ref('删除全部')}), {ok: true, via: 'atspi'})
    assert.deepEqual(log(), [{do_action: 'ok', index: 0}, {set_text: 'entry', text: 'hi'}, {do_action: 'del', index: 0}])
    await assert.rejects(() => adapter.click({windowId: W, ref: ref('输入框')}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [])
  })
})

test('AT-SPI 脚本：滚动只滚一个滚动条，按坐标选区域，纵横不互相替代', async t => {
  await withFakeAtspi(t, MAIN_TREE, BROWSER_WMCTRL, async ({adapter, log, xsends}) => {
    const W = '62914567'
    await adapter.scroll({windowId: W, direction: 'down', amount: 2, x: 500, y: 400})
    assert.deepEqual(log(), [{set_value: 'mainV', value: 70}])
    await adapter.scroll({windowId: W, direction: 'up', amount: 1, x: 100, y: 400})
    assert.deepEqual(log(), [{set_value: 'sideV', value: 40}])
    // 没有坐标：只滚区域最大的（正文）一个。
    await adapter.scroll({windowId: W, direction: 'down', amount: 1})
    assert.deepEqual(log(), [{set_value: 'mainV', value: 60}])
    await adapter.scroll({windowId: W, direction: 'right', amount: 1, x: 500, y: 400})
    assert.deepEqual(log(), [{set_value: 'mainH', value: 60}])
    assert.equal(xsends.length, 0)
  })
  // 只有横向滚动条的窗口：向下滚不会改去拖横向滚动条。
  const onlyH = {role: 'desktop', children: [app(1234, [frame('Browser', [10, 20, 1000, 700], [bar('h', [10, 700, 1000, 15], false)])])]}
  await withFakeAtspi(t, onlyH, BROWSER_WMCTRL, async ({adapter, log, xsends}) => {
    await assert.rejects(() => adapter.scroll({windowId: '62914567', direction: 'down', amount: 1}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [])
    assert.equal(xsends.length, 0)
  })
})

test('AT-SPI 脚本：窗口匹配——pid 为 0 要求标题唯一，同 pid 多窗口按 wmctrl 几何挑选，挑不出则拒绝', async t => {
  const twoSameTitle = {role: 'desktop', children: [
    app(-1, [frame('文档', [0, 0, 800, 600], [btn('a', '甲', [10, 10, 50, 20])])]),
    app(-1, [frame('文档', [900, 0, 800, 600], [btn('b', '乙', [910, 10, 50, 20])])])]}
  await withFakeAtspi(t, twoSameTitle, '0x01 0 0 0 0 800 600 x.X host 文档\n', async ({adapter, log, xsends}) => {
    await assert.rejects(() => adapter.click({windowId: '1', x: 20, y: 15}), {code: 'background_unsupported', message: /多个可能对应的窗口/})
    await assert.rejects(() => adapter.getTree({windowId: '1'}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [])
    assert.equal(xsends.length, 0)
  })
  // pid 为 0 时标题只是包含关系不算匹配：视为目标没有 AT-SPI，按 not_found 回退。
  const partial = {role: 'desktop', children: [app(-1, [frame('文档 - 编辑器', [0, 0, 800, 600], [btn('a', '甲', [10, 10, 50, 20])])])]}
  await withFakeAtspi(t, partial, '0x01 0 0 0 0 800 600 x.X host 文档\n', async ({adapter, log, xsends}) => {
    assert.deepEqual(await adapter.click({windowId: '1', x: 20, y: 15}), {ok: true, via: 'xsend'})
    assert.deepEqual(log(), [])
    assert.equal(xsends.length, 1)
  })
  // 同一进程的主窗口与同名对话框：按 wmctrl 几何选中对话框，点击落在对话框的按钮上而不是背后的主窗口。
  const dialog = {role: 'desktop', children: [app(4321, [
    frame('编辑器', [0, 0, 800, 600], [btn('mainBtn', '主窗口按钮', [250, 200, 200, 100])]),
    frame('编辑器', [200, 150, 300, 200], [btn('dlgBtn', '对话框按钮', [260, 210, 100, 40])])])]}
  await withFakeAtspi(t, dialog, '0x02 0 4321 205 160 300 200 x.X host 编辑器\n', async ({adapter, log}) => {
    assert.deepEqual(await adapter.click({windowId: '2', x: 300, y: 230, expect: {role: 'push button', name: '对话框按钮'}}), {ok: true, via: 'atspi'})
    assert.deepEqual(log(), [{do_action: 'dlgBtn', index: 0}])
  })
  // 几何也分不出来（两个窗口叠在同一位置）：拒绝，不取第一个。
  const stacked = {role: 'desktop', children: [app(4321, [
    frame('编辑器', [0, 0, 800, 600], [btn('x1', '一', [10, 10, 50, 20])]),
    frame('编辑器', [0, 0, 800, 600], [btn('x2', '二', [10, 10, 50, 20])])])]}
  await withFakeAtspi(t, stacked, '0x02 0 4321 0 0 800 600 x.X host 编辑器\n', async ({adapter, log, xsends}) => {
    await assert.rejects(() => adapter.click({windowId: '2', x: 20, y: 15}), {code: 'background_unsupported'})
    assert.deepEqual(log(), [])
    assert.equal(xsends.length, 0)
  })
})

test('AT-SPI 脚本：密码框焦点检测覆盖同一进程的全部窗口', async t => {
  const tree = {role: 'desktop', children: [app(4321, [
    frame('编辑器', [0, 0, 800, 600], [btn('m', '主', [10, 10, 50, 20])]),
    frame('编辑器', [0, 0, 800, 600], [{id: 'p', role: 'password text', name: '口令', rect: [10, 10, 100, 20],
      states: ['ENABLED', 'SHOWING', 'VISIBLE', 'FOCUSED']}])])]}
  await withFakeAtspi(t, tree, '0x02 0 4321 0 0 800 600 x.X host 编辑器\n', async ({adapter}) => {
    await assert.rejects(() => adapter.key({windowId: '2', key: 'a'}), {code: 'password_field'})
    // 无法唯一定位窗口时，文字输入回退前同样补查密码框。
    await assert.rejects(() => adapter.type({windowId: '2', text: 'secret'}), {code: 'password_field'})
  })
})

// ---- macOS expect 核对：darwin 假执行器透传 + Node 直接跑 mac.js ----
function darwinExpectStub() {
  const jxaReqs = []
  const adapter = createDarwinAdapter({
    which: async () => '/usr/bin/mock',
    exec: async (cmd, args) => {
      if (cmd !== 'osascript') throw new Error('unexpected cmd: ' + cmd)
      const req = JSON.parse(args[3])
      jxaReqs.push(req)
      return {stdout: JSON.stringify({ok: true, result: {ok: true, via: req.ref ? 'ax' : 'pid'}}), stderr: ''}
    },
  })
  return {adapter, jxaReqs}
}

test('darwin.mjs：click/type 把 expect 传给 mac.js，key/scroll 不传，缺字段与 null 区分开', async () => {
  const s = darwinExpectStub()
  await s.adapter.click({windowId: 101, ref: '1', expect: {role: 'AXButton', name: '确定'}})
  await s.adapter.click({windowId: 101, x: 120, y: 110, expect: {role: 'AXButton', name: '确定'}})
  await s.adapter.click({windowId: 101, x: 10, y: 10, expect: null})
  await s.adapter.click({windowId: 101, x: 10, y: 10})
  await s.adapter.type({windowId: 101, ref: '2', text: 'hi', expect: {role: 'AXTextField', name: '输入'}})
  await s.adapter.type({windowId: 101, text: 'hi'})
  await s.adapter.key({windowId: 101, key: 'enter', expect: {role: 'AXButton', name: '确定'}})
  await s.adapter.scroll({windowId: 101, direction: 'down', amount: 2, expect: {role: 'AXButton', name: '确定'}})

  const clicks = s.jxaReqs.filter(r => r.op === 'click')
  assert.deepEqual(clicks[0].expect, {role: 'AXButton', name: '确定'})
  assert.deepEqual(clicks[1].expect, {role: 'AXButton', name: '确定'})
  assert.equal(clicks[2].expect, null)
  assert.equal(Object.hasOwn(clicks[2], 'expect'), true)
  assert.equal(Object.hasOwn(clicks[3], 'expect'), false)
  const types = s.jxaReqs.filter(r => r.op === 'type')
  assert.deepEqual(types[0].expect, {role: 'AXTextField', name: '输入'})
  assert.equal(Object.hasOwn(types[1], 'expect'), false)
  assert.equal(Object.hasOwn(s.jxaReqs.find(r => r.op === 'key'), 'expect'), false)
  assert.equal(Object.hasOwn(s.jxaReqs.find(r => r.op === 'scroll'), 'expect'), false)
})

function macEl(spec, log) {
  const children = (spec.children || []).map(c => macEl(c, log))
  const el = {
    role: () => spec.role || '',
    subrole: () => spec.subrole || '',
    title: () => spec.title || spec.name || '',
    name: () => spec.name || '',
    description: () => spec.description || '',
    enabled: () => spec.enabled !== false,
    position: () => [spec.x || 0, spec.y || 0],
    size: () => [spec.w || 0, spec.h || 0],
    uiElements: () => children,
    value: spec.value,
    actions: {
      byName: name => ({
        perform: () => {
          if (spec.ax && spec.ax.includes(name)) {
            log.push({act: name, name: spec.name || spec.title || ''})
            return
          }
          throw new Error('no action ' + name)
        },
      }),
    },
    attributes: {
      byName: attr => {
        if (attr === 'AXParent') return {value: () => spec.parent || null}
        if (attr === 'AXValue') return {
          get value() { return spec.value },
          set value(v) { spec.value = v; log.push({act: 'set', name: spec.name || '', text: v}) },
        }
        if (attr === 'AXFocusedUIElement') return {value: () => spec.focused || el}
        return null
      },
    },
  }
  Object.defineProperty(el, 'value', {
    get: () => spec.value,
    set: v => { spec.value = v; log.push({act: 'set', name: spec.name || '', text: v}) },
  })
  for (const child of children) child._parent = el
  return el
}

function loadMac(tree, opts = {}) {
  const log = []
  const winSpec = tree
  const winEl = macEl(winSpec, log)
  const proc = {
    unixId: () => 55,
    windows: () => [winEl],
    attributes: {byName: attr => attr === 'AXFocusedUIElement' ? {value: () => winEl} : null},
  }
  const se = {
    applicationProcesses: Object.assign(() => [proc], {
      whose: q => (q.unixId === 55 || q.frontmost) ? [proc] : [],
    }),
  }
  const cgWin = {
    kCGWindowNumber: 101,
    kCGWindowOwnerPID: 55,
    kCGWindowOwnerName: 'App',
    kCGWindowName: winSpec.title || winSpec.name || 'Doc',
    kCGWindowLayer: 0,
    kCGWindowIsOnscreen: true,
    kCGWindowBounds: {X: winSpec.x || 0, Y: winSpec.y || 0, Width: winSpec.w || 500, Height: winSpec.h || 400},
  }
  const $ = function () { return {dataUsingEncoding: () => ({bytes: []})} }
  $.AXIsProcessTrusted = () => true
  $.CGPreflightScreenCaptureAccess = () => true
  $.CGSessionCopyCurrentDictionary = () => null
  $.CGWindowListCopyWindowInfo = () => [cgWin]
  $.CGEventPostToPid = (pid, ev) => { log.push({act: 'pid', pid, kind: ev && ev.kind}) }
  $.CGEventCreateMouseEvent = (src, type) => ({kind: 'mouse', type})
  $.CGEventCreateKeyboardEvent = () => ({kind: 'key'})
  $.CGEventCreateScrollWheelEvent2 = () => ({kind: 'scroll'})
  $.CGEventSetFlags = () => {}
  $.CGEventKeyboardSetUnicodeString = () => {}
  $.CGEventSetLocation = () => {}
  $.CGPointMake = (x, y) => ({x, y})
  $.NSUTF16LittleEndianStringEncoding = 0x94000100
  const sandbox = {
    Application: () => se,
    ObjC: {import: () => {}, deepUnwrap: x => x},
    $,
    delay: () => {},
    Date, Math, Number, String, Boolean, Array, Object, Error, RegExp, JSON,
    Infinity, NaN, isFinite, parseInt, parseFloat,
  }
  if (opts.noTree) proc.windows = () => []
  vm.createContext(sandbox)
  vm.runInContext(readFileSync(join(root, 'apps/projects/desktop/mac.js'), 'utf8'), sandbox)
  const call = req => JSON.parse(sandbox.run([JSON.stringify(req)]))
  return {call, log, sandbox, winSpec}
}

const MAC_TREE = {
  role: 'AXWindow', title: 'Doc', name: 'Doc', x: 0, y: 0, w: 500, h: 400,
  children: [
    {role: 'AXButton', name: '确定', title: '确定', x: 100, y: 100, w: 80, h: 30, ax: ['AXPress']},
    {role: 'AXButton', name: '取消', title: '取消', x: 200, y: 100, w: 80, h: 30, ax: ['AXPress']},
    {role: 'AXTextField', name: '输入', title: '输入', x: 100, y: 200, w: 200, h: 30, value: ''},
  ],
}

test('mac.js 纯函数：expect 协议与界面树 role/name 格式一致', () => {
  const {sandbox} = loadMac(MAC_TREE)
  assert.equal(typeof sandbox.matchesExpect, 'function')
  assert.equal(typeof sandbox.hitAtNodes, 'function')
  assert.equal(sandbox.matchesExpect({role: 'AXButton', name: '确定'}, undefined), true)
  assert.equal(sandbox.matchesExpect({role: 'AXButton', name: '确定'}, {role: 'AXButton', name: '确定'}), true)
  assert.equal(sandbox.matchesExpect({role: 'AXButton', name: '取消'}, {role: 'AXButton', name: '确定'}), false)
  assert.equal(sandbox.matchesExpect({role: 'AXTextField', name: '确定'}, {role: 'AXButton', name: '确定'}), false)
  assert.equal(sandbox.matchesExpect({role: 'AXButton', name: '取消'}, {role: null, name: '取消'}), true)
  assert.equal(sandbox.matchesExpect({role: 'AXTextField', name: '确定'}, {role: 'AXTextField', name: null}), true)
  assert.equal(sandbox.matchesExpect({role: 'AXButton', name: '确定'}, null), false)
  const nodes = [
    {ref: '0', parent: null, role: 'AXWindow', name: 'Doc', enabled: true, x: 0, y: 0, w: 500, h: 400},
    {ref: '1', parent: '0', role: 'AXButton', name: '确定', enabled: true, x: 100, y: 100, w: 80, h: 30},
  ]
  assert.equal(sandbox.hitAtNodes(nodes, 120, 110).name, '确定')
  assert.equal(sandbox.hitAtNodes(nodes, 10, 10).name, 'Doc')
  const info = sandbox.readElementInfo({
    role: () => 'AXButton', subrole: () => '', title: () => '确定', name: () => 'other',
    description: () => '', enabled: () => true, position: () => [1, 2], size: () => [3, 4], value: () => '',
  }, '1', '0', '')
  assert.equal(info.role, 'AXButton')
  assert.equal(info.name, '确定')
})

test('mac.js：匹配则执行，名称或 role 变了则拒绝且没有执行动作', () => {
  let m = loadMac(MAC_TREE)
  let res = m.call({op: 'click', windowId: 101, ref: '1', expect: {role: 'AXButton', name: '确定'}})
  assert.equal(res.ok, true)
  assert.deepEqual(m.log, [{act: 'AXPress', name: '确定'}])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, ref: '1', expect: {role: 'AXButton', name: '删除全部'}})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.match(res.error.message, /重新读取界面树/)
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, ref: '1', expect: {role: 'AXTextField', name: '确定'}})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'type', windowId: 101, ref: '3', text: 'hi', expect: {role: 'AXTextField', name: '别的框'}})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'type', windowId: 101, ref: '3', text: 'hi', expect: {role: 'AXTextField', name: '输入'}})
  assert.equal(res.ok, true)
  assert.deepEqual(m.log, [{act: 'set', name: '输入', text: 'hi'}])
})

test('mac.js：某项为 null 不核对；expect 为 null 不得对具体控件动作；没有 expect 字段行为不变', () => {
  let m = loadMac(MAC_TREE)
  let res = m.call({op: 'click', windowId: 101, ref: '1', expect: {role: null, name: '确定'}})
  assert.equal(res.ok, true)
  assert.deepEqual(m.log, [{act: 'AXPress', name: '确定'}])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, ref: '1', expect: {role: 'AXButton', name: null}})
  assert.equal(res.ok, true)

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, x: 120, y: 110, expect: {role: 'AXButton', name: '确定'}})
  assert.equal(res.ok, true)
  assert.equal(m.log.some(x => x.act === 'pid'), true)

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, x: 220, y: 110, expect: {role: 'AXButton', name: '确定'}})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, x: 120, y: 110, expect: null})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, ref: '1', expect: null})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, ref: '1'})
  assert.equal(res.ok, true)
  assert.deepEqual(m.log, [{act: 'AXPress', name: '确定'}])

  m = loadMac(MAC_TREE)
  res = m.call({op: 'click', windowId: 101, x: 120, y: 110})
  assert.equal(res.ok, true)
  assert.equal(m.log.some(x => x.act === 'pid'), true)

  m = loadMac(MAC_TREE)
  res = m.call({op: 'key', windowId: 101, key: 'enter', modifiers: []})
  assert.equal(res.ok, true)
  m = loadMac(MAC_TREE)
  res = m.call({op: 'scroll', windowId: 101, direction: 'down', amount: 2})
  assert.equal(res.ok, true)
})

test('mac.js：expect 为 null 时坐标点在窗口本身可点；读不到树时只有窗口级 expect 才允许坐标退路', () => {
  let m = loadMac(MAC_TREE)
  let res = m.call({op: 'click', windowId: 101, x: 10, y: 10, expect: null})
  assert.equal(res.ok, true)
  assert.equal(m.log.some(x => x.act === 'pid'), true)

  m = loadMac(MAC_TREE, {noTree: true})
  res = m.call({op: 'click', windowId: 101, x: 120, y: 110, expect: {role: 'AXButton', name: '确定'}})
  assert.equal(res.ok, false)
  assert.equal(res.error.code, 'stale_ref')
  assert.deepEqual(m.log, [])

  m = loadMac(MAC_TREE, {noTree: true})
  res = m.call({op: 'click', windowId: 101, x: 120, y: 110, expect: null})
  assert.equal(res.ok, true)
  assert.equal(m.log.some(x => x.act === 'pid'), true)
})

test('macOS Esc 监听：用 CGEventSourceKeyState 读硬件状态，不额外申权，停时清理子进程', async () => {
  const macSrc = readFileSync(join(root, 'apps/projects/desktop/mac.js'), 'utf8')
  assert.ok(macSrc.includes('CGEventSourceKeyState'), 'mac.js 应使用 CGEventSourceKeyState')
  assert.ok(macSrc.includes('kCGEventSourceStateHIDSystemState'), 'mac.js 应读取硬件 HID 状态，不因注入按键误触')

  const spawned = []
  const makeChild = () => {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.killed = false
    child.kill = () => { child.killed = true }
    return child
  }
  const adapter = createDarwinAdapter({
    which: async () => '/usr/bin/osascript',
    spawn: (cmd, args) => {
      const c = makeChild()
      spawned.push({cmd, args, child: c})
      return c
    },
  })
  let hits = 0
  const w = await adapter.watchEsc(() => { hits++ })
  assert.equal(w.supported, true)
  assert.equal(w.active, true)
  assert.equal(spawned.length, 1)
  assert.equal(spawned[0].cmd, 'osascript')
  assert.equal(JSON.parse(spawned[0].args[3]).op, 'watchEsc')
  spawned[0].child.stdout.emit('data', JSON.stringify({ok: true, result: {pressed: true}}) + '\n')
  spawned[0].child.emit('close', 0)
  assert.equal(hits, 1)

  // 主动停止时立刻清理子进程，之后不再回调。
  const w2 = await adapter.watchEsc(() => { hits++ })
  w2.stop()
  assert.equal(spawned[1].child.killed, true)
  spawned[1].child.stdout.emit('data', JSON.stringify({ok: true, result: {pressed: true}}) + '\n')
  spawned[1].child.emit('close', 0)
  assert.equal(hits, 1)
})

test('Linux Esc 监听：如实返回不支持', async () => {
  const adapter = createLinuxAdapter({env: {DISPLAY: ':0'}, which: async () => null})
  const w = await adapter.watchEsc(() => {})
  assert.equal(w.supported, false)
  assert.equal(w.active, false)
  assert.equal(w.reason, 'unsupported')
  assert.equal(typeof w.stop, 'function')
})
