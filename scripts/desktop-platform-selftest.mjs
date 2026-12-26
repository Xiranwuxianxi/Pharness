// 离线自测脚本（第二版·独立虚拟键鼠）：验证 macOS (darwin.mjs / mac.js) 与 Linux (linux.mjs) 桌面适配器。
// 不依赖 macOS / Linux 桌面环境，通过注入模拟 exec / which / env 验证，且不修改 package.json。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync, writeFileSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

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
          return {stdout: JSON.stringify({ok: true, method: atspiClickAt})}
        }
        if (req.op === 'scroll') {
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

  // click: ref -> AT-SPI；坐标优先 AT-SPI 命中元素，目标没有 AT-SPI 时回退 XSendEvent
  assert.deepEqual(await adapter.click({windowId: '62914567', ref: '0'}), {ok: true, via: 'atspi'})
  assert.deepEqual(await adapter.click({windowId: '62914567', x: 120, y: 240}), {ok: true, via: 'xsend'})
  const xsendClick = calls.find(([c, a]) => c === 'python3' && a[1] === DEFAULT_X11_XSEND_SCRIPT)
  assert.deepEqual(JSON.parse(xsendClick[1][2]), {op: 'click', windowId: '62914567', button: 1, amount: 1, x: 120, y: 240})
  atspiClickAt = 'action'
  assert.deepEqual(await adapter.click({windowId: '62914567', x: 120, y: 240}), {ok: true, via: 'atspi'})
  atspiClickAt = 'focus'
  assert.deepEqual(await adapter.click({windowId: '62914567', x: 15, y: 20}), {ok: true, via: 'atspi'})
  atspiClickAt = 'none'

  // scroll: 优先 AT-SPI 滚动条数值，没有可用滚动条时回退 XSendEvent button 5
  assert.deepEqual(await adapter.scroll({windowId: '62914567', direction: 'down', amount: 4, x: 300, y: 400}), {ok: true, via: 'xsend'})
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
