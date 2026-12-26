import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cleanAnswer, safeError } from './cast-output.mjs'

test('cleanAnswer 去掉结尾的 [接下来] 与 [会话 ID] 后缀', () => {
  const out = '这是回答。\n第二行。\n\n[接下来] 可以继续追问，或运行 cast run 继续。\n[会话 ID：abc-123]\n'
  assert.equal(cleanAnswer(out), '这是回答。\n第二行。')
})

test('cleanAnswer 支持多段后缀、半角冒号和多行指引', () => {
  const out = '答案\n\n[接下来]\n- 继续提问\n- 或者结束\n\n[会话ID: 9f8e]\n\n'
  assert.equal(cleanAnswer(out), '答案')
})

test('cleanAnswer 支持 CRLF 并保留原换行风格', () => {
  const out = '第一行\r\n第二行\r\n\r\n[接下来] 继续\r\n[会话 ID：x1]\r\n'
  assert.equal(cleanAnswer(out), '第一行\r\n第二行')
})

test('cleanAnswer 只有会话 ID 后缀时也会去掉', () => {
  assert.equal(cleanAnswer('好的\n\n[会话 ID：s-1]'), '好的')
})

test('cleanAnswer 保留代码块，包括代码块里的类似标记', () => {
  const body = '示例：\n\n```text\n输出\n\n[接下来] 这是代码里的内容\n```'
  assert.equal(cleanAnswer(body + '\n\n[接下来] 继续\n[会话 ID：q]'), body)
  assert.equal(cleanAnswer(body), body)
})

test('cleanAnswer 不剥未闭合代码块中的内容', () => {
  const body = '```\ncode\n\n[会话 ID：in-code]'
  assert.equal(cleanAnswer(body), body)
})

test('cleanAnswer 保留正文中间的标记和没有空行分隔的结尾行', () => {
  const middle = '[接下来] 用户自己写的标题\n\n正文继续'
  assert.equal(cleanAnswer(middle), middle)
  const glued = '正文最后一句\n[接下来] 紧贴正文'
  assert.equal(cleanAnswer(glued), glued)
})

test('cleanAnswer 保留缩进与 Markdown，去掉首尾空行', () => {
  const body = '  缩进开头\n\n- 列表\n    代码缩进'
  assert.equal(cleanAnswer('\n\n' + body + '\n\n\n[接下来] x\n'), body)
})

test('cleanAnswer 处理空值、Buffer 和只有后缀的输出', () => {
  assert.equal(cleanAnswer(undefined), '')
  assert.equal(cleanAnswer(''), '')
  assert.equal(cleanAnswer(Buffer.from('答\n\n[会话 ID：b]')), '答')
  assert.equal(cleanAnswer('[接下来] 继续\n[会话 ID：x]'), '')
})

test('safeError 去掉 Windows、UNC、POSIX 与 file:// 绝对路径', () => {
  const raw = [
    'Error: cannot open C:\\Users\\someone\\AppData\\Local\\Temp\\pharness-a1\\work\\question.txt',
    'spawn "C:\\Program Files\\Python 3\\python.exe" failed',
    'see C:\\Program Files\\nodejs\\node.exe now',
    'share \\\\server\\share\\dir\\x.log',
    'unix /home/someone/.config/agent-cast/config.json and ~/secret/notes',
    'uri file:///C:/Users/someone/x.mjs'
  ].join('\n')
  const out = safeError(raw)
  for (const leak of ['Users', 'someone', 'Program Files', 'server', 'home/', '~/secret', 'AppData']) assert.ok(!out.includes(leak), `${leak} 泄露：${out}`)
  assert.match(out, /\[路径\]\/question\.txt/)
  assert.match(out, /\[路径\]\/python\.exe/)
  assert.match(out, /now/)
})

test('safeError 保留路径后的行号与 URL 的主机信息', () => {
  const out = safeError('at D:\\proj\\a.js:12:5 calling https://api.example.com/v1/messages failed')
  assert.match(out, /\[路径\]\/a\.js:12:5/)
  assert.match(out, /https:\/\/api\.example\.com\/v1\/messages/)
})

test('safeError 去掉密钥、令牌和 URL 中的账号密码', () => {
  const raw = [
    'ANTHROPIC_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123',
    'Authorization: Bearer abcdefghijklmnop.qrstu',
    'token: ghp_abcdefghijklmnopqrstuvwxyz0123456789',
    'password="hunter2pass"',
    'proxy http://user:pa55word@proxy.local:8080',
    'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0In0.c2lnbmF0dXJlLXRlc3Q',
    'hf hf_abcdefghijklmnopqrstuvwxyzABCD',
    'aws AKIAABCDEFGHIJKLMNOP'
  ].join('\n')
  const out = safeError(raw)
  for (const leak of ['sk-ant', 'abcdefghijklmnop', 'ghp_', 'hunter2', 'pa55word', 'user:', 'eyJ', 'hf_', 'AKIA']) assert.ok(!out.includes(leak), `${leak} 泄露：${out}`)
  assert.match(out, /\[已隐藏\]/)
  assert.match(out, /Authorization: Bearer \[已隐藏\]/)
  assert.match(out, /proxy\.local:8080/)
  assert.equal(safeError('max_tokens=4096, token expired'), 'max_tokens=4096, token expired')
})

test('safeError 去掉邮箱', () => {
  const out = safeError('account someone.name+tag@example.co.uk is not allowed')
  assert.equal(out, 'account [邮箱] is not allowed')
})

test('safeError 去掉终端颜色和控制字符', () => {
  const out = safeError('\x1b[31mError:\x1b[0m \x1b[1mlogin expired\x1b[22m \x1b]8;;http://x\x07link\x1b]8;;\x07\x07')
  assert.equal(out, 'Error: login expired link')
})

test('safeError 保留身份过期、超时、权限错误等关键信息', () => {
  assert.match(safeError('401 Unauthorized: token expired, please log in again'), /401 Unauthorized: token expired, please log in again/)
  assert.match(safeError('Error: EACCES: permission denied, open \'/root/x/y.txt\''), /EACCES: permission denied/)
  assert.match(safeError('认证已过期，请重新登录'), /认证已过期/)
  assert.match(safeError('request timed out after 120s'), /timed out/)
})

test('safeError 识别被终止的子进程并提示超时', () => {
  const e = Object.assign(new Error('Command failed: C:\\Python\\python.exe C:\\x\\cast.py run'), { killed: true, signal: 'SIGTERM', stderr: '' })
  const out = safeError(e)
  assert.match(out, /超时/)
  assert.ok(!out.includes('C:\\'))
})

test('safeError 优先使用 stderr，并去掉调用栈与 Traceback 帧', () => {
  const e = Object.assign(new Error('Command failed'), {
    stderr: 'Traceback (most recent call last):\n  File "/opt/vendor/cast.py", line 10, in <module>\n    main()\nPermissionError: [Errno 13] Permission denied\n'
  })
  assert.equal(safeError(e), 'PermissionError: [Errno 13] Permission denied')
  const js = 'TypeError: boom\n    at run (D:\\a\\b.js:1:2)\n    at node:internal/main:3:4'
  assert.equal(safeError(js), 'TypeError: boom')
  assert.equal(safeError('    at only (x.js:1:1)'), 'at only (x.js:1:1)')
})

test('safeError 结果最多 400 字，过长时保留关键行', () => {
  const noise = Array.from({ length: 60 }, (_, i) => `debug line ${i} ${'x'.repeat(30)}`)
  const raw = ['session token expired, please sign in again', ...noise, 'fatal: request failed'].join('\n')
  const out = safeError(raw)
  assert.ok(Array.from(out).length <= 400, `长度 ${Array.from(out).length}`)
  assert.match(out, /token expired/)
  assert.match(out, /fatal: request failed/)
  const single = safeError('错'.repeat(1000))
  assert.equal(Array.from(single).length, 400)
  assert.ok(single.endsWith('…'))
})

test('safeError 处理空值与非字符串', () => {
  assert.equal(safeError(undefined), '未知错误')
  assert.equal(safeError(''), '未知错误')
  assert.equal(safeError('\x1b[0m  \n '), '未知错误')
  assert.equal(safeError(Buffer.from('boom')), 'boom')
  assert.equal(safeError(new Error('简单错误')), '简单错误')
})
