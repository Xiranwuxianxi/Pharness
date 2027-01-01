import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path'
import {fileURLToPath} from 'node:url'
import {PAGES} from './web.mjs'

// 离线、只读的打包完整性检查：从 service.mjs 递归收集相对导入的本地模块与资源，
// 逐项核对 src-tauri/tauri.conf.json 的 bundle.resources，防止漏配导致安装后“服务已退出”。
const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '../..')
const confPath = join(root, 'src-tauri', 'tauri.conf.json')
const conf = JSON.parse(readFileSync(confPath, 'utf8'))
const resources = conf.bundle?.resources
const tauriDir = dirname(confPath)
const toPosix = p => p.split(sep).join('/')

function specifiers(source) {
  const out = []
  const patterns = [
    /\bfrom\s*['"](\.[^'"]+)['"]/g, // import / export ... from './x.mjs'
    /\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)/g, // 动态 import('./x.mjs')
    /\bnew\s+URL\s*\(\s*['"](\.[^'"]+)['"]\s*,\s*import\.meta\.url\s*\)/g, // new URL('./ocr.ps1', import.meta.url)
  ]
  for (const re of patterns) for (const m of source.matchAll(re)) out.push(m[1])
  return out
}

function collect(entry) {
  const required = new Set()
  const seen = new Set()
  const queue = [entry]
  while (queue.length) {
    const file = queue.pop()
    if (seen.has(file)) continue
    seen.add(file)
    required.add(file)
    if (!/\.(mjs|cjs|js)$/.test(file)) continue // 非模块资源（如 ocr.ps1）只要求存在并被打包
    const source = readFileSync(file, 'utf8')
    for (const spec of specifiers(source)) queue.push(resolve(dirname(file), spec))
  }
  return required
}

// 运行时按 resource_dir 下与仓库一致的相对布局取文件（见 src-tauri/src/main.rs），
// 因此要求每条资源的源文件存在，且目标路径等于其仓库相对路径。
function covered(file) {
  const rel = toPosix(relative(root, file))
  for (const [src, dst] of Object.entries(resources)) {
    const srcAbs = resolve(tauriDir, src)
    if (src.endsWith('/')) {
      const inside = relative(srcAbs, file)
      if (!inside && dst.replace(/\/$/, '') === rel) return true
      if (inside.startsWith('..') || isAbsolute(inside)) continue
      const target = (dst.endsWith('/') ? dst : dst + '/') + toPosix(inside)
      if (target === rel) return true
    } else if (srcAbs === file && dst === rel) {
      return true
    }
  }
  return false
}

test('service.mjs 递归依赖的所有本地模块与资源都在 bundle.resources 中', () => {
  assert.ok(resources && typeof resources === 'object' && !Array.isArray(resources), 'bundle.resources 必须是路径映射对象')
  const required = collect(join(here, 'service.mjs'))
  assert.ok(required.size >= 8, '依赖收集异常：数量过少')
  for (const file of required) {
    const rel = toPosix(relative(root, file))
    assert.ok(existsSync(file), '缺少源文件: ' + rel)
    assert.ok(covered(file), 'bundle.resources 缺少服务端必需文件: ' + rel)
  }
  // 抽查关键依赖确实被收集到，避免解析正则失效时测试空转。
  for (const name of ['gateway.mjs', 'router.mjs', 'learning.mjs', 'knowledge.mjs', 'memory.mjs',
    'store.mjs', 'context.mjs', 'cast.mjs', 'cast-output.mjs', 'cast-fallback.mjs', 'cast-registry.mjs', 'cast-tools.mjs',
    'assistants-process.mjs', 'assistants-acp.mjs', 'assistants-http.mjs', 'evidence.mjs',
    'items.mjs', 'notify.mjs', 'digest.mjs', 'policy.mjs', 'ocr.ps1']) {
    assert.ok(required.has(join(here, name)), '未收集到依赖: ' + name)
  }
})

test('Node assistant modules are required by the desktop launcher and never served as pages', () => {
  const desktop = readFileSync(join(root, 'src-tauri/src/main.rs'), 'utf8')
  for (const name of ['assistants-process.mjs', 'assistants-acp.mjs']) {
    assert.ok(desktop.includes('"apps/projects/' + name + '"'))
    assert.ok(covered(join(here, name)))
    assert.ok(!PAGES.includes(name))
  }
  const cast = readFileSync(join(here, 'cast.mjs'), 'utf8')
  assert.doesNotMatch(cast, /cast\.py|vendor\/agent-cast|\bpython\b/i)
})

test('网页版要用的页面全部随安装包分发', () => {
  for (const name of PAGES) assert.ok(covered(join(here, 'public', name)), 'bundle.resources 缺少页面: ' + name)
})

test('项目许可证和名称图标说明随包分发，各处写的许可证一致', () => {
  for (const name of ['LICENSE', 'TRADEMARKS.md']) assert.ok(covered(join(root, name)), 'bundle.resources 未覆盖 ' + name)
  assert.match(readFileSync(join(root, 'LICENSE'), 'utf8'), /^\s*GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3, 19 November 2007/)
  assert.equal(JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).license, 'AGPL-3.0-only')
  assert.match(readFileSync(join(tauriDir, 'Cargo.toml'), 'utf8'), /^license = "AGPL-3\.0-only"\r?$/m)
  for (const name of ['README.md', 'README.zh-CN.md']) {
    const text = readFileSync(join(root, name), 'utf8')
    assert.match(text, /AGPL-3\.0-only/)
    assert.ok(text.includes('](LICENSE)') && text.includes('](TRADEMARKS.md)'), name + ' 缺少许可证链接')
  }
})

test('vendor/agent-cast 仅保留 LICENSE 与 NOTICE 并随包分发', () => {
  for (const name of ['LICENSE', 'NOTICE']) {
    const file = join(root, 'vendor', 'agent-cast', name)
    assert.ok(existsSync(file), '缺少 vendor/agent-cast/' + name)
    assert.ok(covered(file), 'bundle.resources 未覆盖 vendor/agent-cast/' + name)
  }
  const castPy = join(root, 'vendor', 'agent-cast', 'cast.py')
  assert.ok(!existsSync(castPy), '不应再保留未使用的 vendor/agent-cast/cast.py')
  assert.ok(!covered(castPy), 'bundle.resources 不应再覆盖 vendor/agent-cast/cast.py')
})

test('bundle.resources 的每条映射都指向真实文件，目标路径不越界', () => {
  const stagedRuntime = join(tauriDir, 'runtime')
  for (const [src, dst] of Object.entries(resources)) {
    const srcAbs = resolve(tauriDir, src)
    // runtime/ 由 scripts/prepare.mjs 在构建时暂存，源码仓库中允许不存在。
    if (srcAbs === stagedRuntime || srcAbs.startsWith(stagedRuntime + sep)) continue
    assert.ok(existsSync(srcAbs), '资源映射指向不存在的源: ' + src)
    assert.ok(typeof dst === 'string' && dst && !isAbsolute(dst) && !dst.split('/').includes('..'),
      '资源目标路径不合法: ' + dst)
  }
})

test('命令行入口：package.json 的 bin 指向真实文件，并随桌面资源一起打包', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const entry = pkg.bin?.pharness
  assert.ok(entry, 'package.json 缺少 bin.pharness')
  const abs = resolve(root, entry)
  assert.ok(existsSync(abs), '命令行入口不存在: ' + entry)
  assert.ok(covered(abs), 'bundle.resources 未覆盖命令行入口: ' + entry)
  const source = readFileSync(abs, 'utf8')
  assert.match(source, /^#!/, '命令行入口需要 shebang')
  assert.match(source, /from '\.\/client\.mjs'/)
  assert.match(readFileSync(resolve(dirname(abs), 'client.mjs'), 'utf8'), /from '\.\/service\.mjs'/, '命令行必须与桌面共用同一套服务层')
})
