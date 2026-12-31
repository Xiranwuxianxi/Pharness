// IDE Workbench (v0.54): file tree + code editor + terminal panel.
// Zero dependencies. Every value that reaches innerHTML goes through `esc`.
// All user-facing text goes through `tr`: the injected `t()` first, then the
// local en/zh fallback tables below (the only place Han characters may appear).

import {icon} from './icons.js'

export const WB_OPS = Object.freeze({list: 'wbList', read: 'wbRead', write: 'wbWrite', search: 'wbSearch', create: 'wbCreate', classify: 'wbClassify', exec: 'wbExec'})
export const WB_LOG_LIMIT = 50
export const WB_MAX_DEPTH = 12
export const WB_INDENT = '  '

export const WB_TEXT_EN = Object.freeze({
  'wb.title': 'Workbench',
  'wb.tree.title': 'Files',
  'wb.tree.refresh': 'Refresh',
  'wb.tree.new': 'New file',
  'wb.search.placeholder': 'Search files & text…',
  'wb.search.empty': 'No matches.',
  'wb.create.placeholder': 'src/new-file.js',
  'wb.create.submit': 'Create',
  'wb.tree.empty': 'This folder is empty.',
  'wb.tree.loading': 'Loading…',
  'wb.tree.truncated': 'Truncated: only the first {count} items are shown.',
  'wb.tree.noProject': 'Open a project to browse its files.',
  'wb.editor.empty': 'Pick a file on the left to open it.',
  'wb.editor.save': 'Save',
  'wb.editor.saving': 'Saving…',
  'wb.editor.saved': 'Saved {path}',
  'wb.editor.close': 'Close {path}',
  'wb.editor.unsaved': 'Unsaved changes',
  'wb.editor.closeDirty': '{path} has unsaved changes. Close anyway?',
  'wb.editor.readOnly': 'Read-only',
  'wb.editor.binary': 'Not a text file; open it with an external editor.',
  'wb.editor.tooLarge': 'This file is larger than 512 KiB. Open it with an external editor.',
  'wb.editor.conflict': '{path} changed on disk after you opened it. Your edits are not saved yet.',
  'wb.editor.reload': 'Reload',
  'wb.editor.overwrite': 'Overwrite',
  'wb.editor.lines': '{count} lines',
  'wb.term.title': 'Terminal',
  'wb.term.placeholder': 'Type one command, e.g. npm test',
  'wb.term.run': 'Run',
  'wb.term.clear': 'Clear',
  'wb.term.empty': 'No output yet.',
  'wb.term.running': 'Running…',
  'wb.term.allow': 'Auto-allowed',
  'wb.term.ask': 'Needs approval',
  'wb.term.deny': 'Blocked',
  'wb.term.approve': 'Approve and run',
  'wb.term.cancel': 'Cancel',
  'wb.term.needsApproval': 'Approval needed',
  'wb.term.cancelled': 'Cancelled.',
  'wb.term.denied': 'Blocked: {reason}',
  'wb.term.exit': 'exit {code} · {ms} ms',
  'wb.term.stdout': 'Output',
  'wb.term.stderr': 'Errors',
  'wb.err.not_authorized': 'Allow folder access in project permissions to use the workbench.',
  'wb.editor.imageError': 'Cannot display this image. It may be damaged or unsupported.',
  'wb.editor.imageLarge': 'Preview supports images up to 8 MiB.',
  'wb.editor.source': 'Source',
  'wb.editor.preview': 'Preview',
  'wb.err.generic': 'Something went wrong: {code}',
  'wb.err.bad_root': 'The project folder is not usable.',
  'wb.err.bad_args': 'Invalid request.',
  'wb.err.bad_limits': 'Invalid limits.',
  'wb.err.outside_root': 'That path is outside the project.',
  'wb.err.sensitive': 'That file is protected.',
  'wb.err.excluded': 'That folder is excluded.',
  'wb.err.link': 'Links are not followed.',
  'wb.err.not_found': 'Not found.',
  'wb.err.not_directory': 'Not a folder.',
  'wb.err.not_file': 'Not a file.',
  'wb.err.too_large': 'The file is too large.',
  'wb.err.binary': 'The file is not text.',
  'wb.err.bad_content': 'The content cannot be saved (NUL or invalid characters).',
  'wb.err.bad_hash': 'Invalid file version.',
  'wb.err.conflict': 'The file changed on disk.',
  'wb.err.changed': 'The file changed while being read.',
  'wb.err.max_entries': 'Too many entries.',
  'wb.err.metachar': 'Shell operators such as ; | & > are not allowed.',
  'wb.err.unbalanced_quote': 'Unbalanced quote.',
  'wb.err.empty': 'Empty command.',
  'wb.err.too_long': 'Command is too long.',
  'wb.err.control_char': 'Control characters are not allowed.',
  'wb.err.exists': 'That file or folder already exists.',
  'wb.err.not_empty': 'That folder is not empty.',
})

export const WB_TEXT_ZH = Object.freeze({
  'wb.title': '工作台',
  'wb.tree.title': '文件',
  'wb.tree.refresh': '刷新',
  'wb.tree.new': '新建文件',
  'wb.search.placeholder': '搜索文件名与内容…',
  'wb.search.empty': '无匹配结果。',
  'wb.create.placeholder': 'src/new-file.js',
  'wb.create.submit': '创建',
  'wb.tree.empty': '此文件夹为空。',
  'wb.tree.loading': '加载中…',
  'wb.tree.truncated': '已截断：只显示前 {count} 项。',
  'wb.tree.noProject': '打开一个项目后即可浏览文件。',
  'wb.editor.empty': '从左侧选择文件打开。',
  'wb.editor.save': '保存',
  'wb.editor.saving': '保存中…',
  'wb.editor.saved': '已保存 {path}',
  'wb.editor.close': '关闭 {path}',
  'wb.editor.unsaved': '有未保存的修改',
  'wb.editor.closeDirty': '{path} 有未保存的修改，仍要关闭吗？',
  'wb.editor.readOnly': '只读',
  'wb.editor.binary': '不是文本文件，请用外部编辑器打开。',
  'wb.editor.tooLarge': '此文件超过 512 KiB，请用外部编辑器打开。',
  'wb.editor.conflict': '{path} 在你打开后被其他程序修改了，你的修改尚未保存。',
  'wb.editor.reload': '重新载入',
  'wb.editor.overwrite': '覆盖保存',
  'wb.editor.lines': '{count} 行',
  'wb.term.title': '终端',
  'wb.term.placeholder': '输入一条命令，例如 npm test',
  'wb.term.run': '运行',
  'wb.term.clear': '清空',
  'wb.term.empty': '暂无输出。',
  'wb.term.running': '运行中…',
  'wb.term.allow': '自动允许',
  'wb.term.ask': '需确认',
  'wb.term.deny': '已禁止',
  'wb.term.approve': '批准并运行',
  'wb.term.cancel': '取消',
  'wb.term.needsApproval': '需批准后运行',
  'wb.term.cancelled': '已取消。',
  'wb.term.denied': '已禁止：{reason}',
  'wb.term.exit': '退出码 {code} · {ms} 毫秒',
  'wb.term.stdout': '输出',
  'wb.term.stderr': '错误',
  'wb.err.not_authorized': '请在项目的目录权限中允许访问，再打开工作台。',
  'wb.editor.imageError': '图片无法显示，请检查文件是否损坏或格式是否受支持。',
  'wb.editor.imageLarge': '图片预览支持最大 8 MiB 的文件。',
  'wb.editor.source': '源码',
  'wb.editor.preview': '预览',
  'wb.err.generic': '出错了：{code}',
  'wb.err.bad_root': '项目目录不可用。',
  'wb.err.bad_args': '请求参数无效。',
  'wb.err.bad_limits': '限制参数无效。',
  'wb.err.outside_root': '路径超出了项目范围。',
  'wb.err.sensitive': '该文件受保护。',
  'wb.err.excluded': '该目录已被排除。',
  'wb.err.link': '不跟随链接。',
  'wb.err.not_found': '未找到。',
  'wb.err.not_directory': '不是文件夹。',
  'wb.err.not_file': '不是文件。',
  'wb.err.too_large': '文件过大。',
  'wb.err.binary': '文件不是文本。',
  'wb.err.bad_content': '内容无法保存（含 NUL 或非法字符）。',
  'wb.err.bad_hash': '文件版本无效。',
  'wb.err.conflict': '文件已在磁盘上被修改。',
  'wb.err.changed': '读取过程中文件发生了变化。',
  'wb.err.max_entries': '条目过多。',
  'wb.err.metachar': '不允许使用 ; | & > 等 shell 操作符。',
  'wb.err.unbalanced_quote': '引号不成对。',
  'wb.err.empty': '命令为空。',
  'wb.err.too_long': '命令过长。',
  'wb.err.control_char': '不允许控制字符。',
  'wb.err.exists': '该文件或目录已存在。',
  'wb.err.not_empty': '该目录非空，无法删除。',
})

const HAN = /\p{Script=Han}/u

export const wbEscape = v => String(v ?? '').replace(/[&<>"']/g, ch => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[ch]))

function fill(str, vars) {
  if (!vars) return str
  return str.replace(/\{([a-zA-Z0-9_]+)\}/g, (m, k) => (Object.hasOwn(vars, k) && vars[k] != null ? String(vars[k]) : m))
}

/** Build a translator: injected t() wins; a miss (t returns the key) falls back to the local tables. */
export function wbTranslator(t, lang) {
  const pickLang = () => {
    const v = typeof lang === 'function' ? lang() : lang
    if (v === 'zh' || v === 'en') return v
    if (typeof t === 'function') { try { return HAN.test(String(t('common.cancel'))) ? 'zh' : 'en' } catch {} }
    return 'en'
  }
  return (key, vars) => {
    if (typeof t === 'function') {
      try { const s = t(key, vars); if (typeof s === 'string' && s && s !== key) return s } catch {}
    }
    const table = pickLang() === 'zh' ? WB_TEXT_ZH : WB_TEXT_EN
    return fill(table[key] ?? WB_TEXT_EN[key] ?? key, vars)
  }
}

/** Extract a stable error code from an RPC error. */
export function wbErrorCode(err) {
  if (!err) return 'unknown'
  if (typeof err === 'string') return err
  const raw = err.code || err.data?.code || err.message || 'unknown'
  const m = String(raw).match(/^[a-z][a-z_]*$/) || String(raw).match(/\b(conflict|changed|binary|too_large|not_found|sensitive|excluded|outside_root|link|bad_content|bad_hash)\b/)
  return m ? m[1] || m[0] : String(raw)
}

export function wbErrorText(tr, err) {
  const code = wbErrorCode(err)
  const key = 'wb.err.' + code
  const s = tr(key)
  return s === key ? tr('wb.err.generic', {code}) : s
}

// Client-side defense in depth: the backend already drops these, but never render them.
const HIDDEN_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', '.ssh', '.gnupg', '.aws', '.pharness'])
const HIDDEN_FILE = /^(\.env(\..*)?|\.npmrc|\.pypirc|\.netrc|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)(\.pub)?|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$|\.(pem|key|p12|pfx|keystore|jks)$/i

export function wbVisibleEntry(entry) {
  if (!entry || typeof entry !== 'object') return false
  if (entry.sensitive || entry.excluded || entry.hidden) return false
  const name = String(entry.name ?? '')
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) return false
  if (entry.kind === 'dir' ? HIDDEN_DIRS.has(name.toLowerCase()) : HIDDEN_FILE.test(name)) return false
  return true
}

const EXT_ICON = {
  js: 'JS', mjs: 'JS', cjs: 'JS', jsx: 'JSX', ts: 'TS', tsx: 'TSX', json: '{}', md: 'MD', css: 'CSS', html: '<>', htm: '<>',
  py: 'PY', rs: 'RS', go: 'GO', java: 'JV', sh: 'SH', ps1: 'PS', yml: 'YML', yaml: 'YML', toml: 'TML', txt: 'TXT', svg: 'SVG',
}

export function wbFileBadge(name, kind) {
  if (kind === 'dir') return {cls: 'dir', label: ''}
  const ext = (String(name).match(/\.([A-Za-z0-9]+)$/)?.[1] || '').toLowerCase()
  return {cls: ext ? 'ext-' + ext.replace(/[^a-z0-9]/g, '') : 'ext-none', label: EXT_ICON[ext] || (ext ? ext.slice(0, 3).toUpperCase() : '·')}
}

/** Tab / Shift+Tab on a textarea selection. Pure, so it is testable without a DOM. */
export function wbIndent(value, start, end, outdent = false) {
  value = String(value); start = Math.max(0, start | 0); end = Math.max(start, end | 0)
  const multi = value.slice(start, end).includes('\n')
  if (!multi && !outdent) {
    return {value: value.slice(0, start) + WB_INDENT + value.slice(end), start: start + WB_INDENT.length, end: start + WB_INDENT.length}
  }
  const lineStart = value.lastIndexOf('\n', start - 1) + 1
  const block = value.slice(lineStart, end)
  let firstDelta = 0, total = 0
  const lines = block.split('\n').map((line, i) => {
    if (!outdent) { if (i === 0) firstDelta = WB_INDENT.length; total += WB_INDENT.length; return WB_INDENT + line }
    const cut = line.startsWith(WB_INDENT) ? WB_INDENT.length : line.startsWith(' ') || line.startsWith('\t') ? 1 : 0
    if (i === 0) firstDelta = -Math.min(cut, start - lineStart)
    total -= cut
    return line.slice(cut)
  })
  return {value: value.slice(0, lineStart) + lines.join('\n') + value.slice(end), start: Math.max(lineStart, start + firstDelta), end: Math.max(lineStart, end + total)}
}

export const wbLineCount = text => String(text ?? '').split('\n').length

export function wbGutterText(count) {
  let out = ''
  for (let i = 1; i <= count; i++) out += i + '\n'
  return out
}

export function wbActionKey(action) {
  return action === 'allow' ? 'allow' : action === 'deny' ? 'deny' : action === 'ask' ? 'ask' : ''
}

const clip = (s, n = 200000) => { s = String(s ?? ''); return s.length > n ? s.slice(-n) : s }
const depthCls = d => 'wb-d' + Math.min(d, WB_MAX_DEPTH)

// ---------- HTML renderers (pure: state in, string out) ----------

export function wbTreeHtml(state, tr, esc = wbEscape) {
  const head = '<header class="wb-pane-head"><strong>' + esc(tr('wb.tree.title')) + '</strong>' +
    '<span><button type="button" class="wb-icon-btn" data-wb="newtoggle" title="' + esc(tr('wb.tree.new')) + '" aria-label="' + esc(tr('wb.tree.new')) + '"' + (state.project ? '' : ' disabled') + '>' + icon('plus') + '</button>' +
    '<button type="button" class="wb-icon-btn" data-wb="refresh" title="' + esc(tr('wb.tree.refresh')) + '" aria-label="' + esc(tr('wb.tree.refresh')) + '"' + (state.project ? '' : ' disabled') + '>' + icon('refresh') + '</button></span></header>'
  if (!state.project) return head + '<p class="wb-empty">' + esc(tr('wb.tree.noProject')) + '</p>'
  const tools = '<form class="wb-searchform" data-wb-searchform><input data-wb-search autocomplete="off" spellcheck="false" maxlength="200" placeholder="' + esc(tr('wb.search.placeholder')) + '" aria-label="' + esc(tr('wb.search.placeholder')) + '" value="' + esc(state.searchQuery || '') + '"></form>' +
    (state.creating ? '<form class="wb-newform" data-wb-newform><input data-wb-newpath autocomplete="off" spellcheck="false" maxlength="300" placeholder="' + esc(tr('wb.create.placeholder')) + '" aria-label="' + esc(tr('wb.create.placeholder')) + '" value="' + esc(state.newPath || '') + '"><button type="submit" class="primary">' + esc(tr('wb.create.submit')) + '</button></form>' : '') +
    (Array.isArray(state.searchHits) ? (state.searchHits.length ? '<ul class="wb-tree wb-search-hits">' + state.searchHits.map(m =>
      '<li><button type="button" class="wb-node wb-d0" data-wb="open" data-path="' + esc(m.path) + '" title="' + esc(m.preview || m.path) + '"><span class="wb-name">' + esc(m.path) + (m.line ? ':' + esc(m.line) : '') + '</span></button></li>').join('') + '</ul>'
      : '<p class="wb-note wb-d0">' + esc(tr('wb.search.empty')) + '</p>') : '')
  const level = (dir, depth) => {
    const node = state.tree.get(dir)
    if (!node || node.loading) return '<li class="wb-note ' + depthCls(depth) + '">' + esc(tr('wb.tree.loading')) + '</li>'
    if (node.error) return '<li class="wb-note wb-err ' + depthCls(depth) + '" role="alert">' + esc(node.error) + '</li>'
    const items = node.entries
    if (!items.length) return '<li class="wb-note ' + depthCls(depth) + '">' + esc(tr('wb.tree.empty')) + '</li>'
    let html = ''
    for (const it of items) {
      const isDir = it.kind === 'dir', open = isDir && state.expanded.has(it.path)
      const badge = wbFileBadge(it.name, it.kind)
      const active = !isDir && state.active === it.path
      html += '<li role="treeitem"' + (isDir ? ' aria-expanded="' + open + '"' : '') + (active ? ' aria-selected="true"' : '') + '>' +
        '<button type="button" class="wb-node ' + depthCls(depth) + (active ? ' on' : '') + '" data-wb="' + (isDir ? 'toggle' : 'open') + '" data-path="' + esc(it.path) + '" title="' + esc(it.path) + '">' +
        (isDir ? '<span class="wb-caret' + (open ? ' open' : '') + '" aria-hidden="true">' + icon('chevron') + '</span><span class="wb-ico dir" aria-hidden="true"></span>'
          : '<span class="wb-caret" aria-hidden="true"></span><span class="wb-ico ' + esc(badge.cls) + '" aria-hidden="true">' + esc(badge.label) + '</span>') +
        '<span class="wb-name">' + esc(it.name) + '</span></button>' +
        (open ? '<ul role="group">' + level(it.path, depth + 1) + '</ul>' : '') + '</li>'
    }
    if (node.truncated) html += '<li class="wb-note ' + depthCls(depth) + '">' + esc(tr('wb.tree.truncated', {count: items.length})) + '</li>'
    return html
  }
  return head + tools + '<ul class="wb-tree" role="tree">' + level('', 0) + '</ul>'
}

export function wbTabDirty(tab) {
  return !!tab && !tab.readOnly && tab.content !== tab.saved
}

export function wbEditorHtml(state, tr, esc = wbEscape) {
  const tabs = state.tabs
  if (!tabs.length) return '<div class="wb-tabs" role="tablist"></div><p class="wb-empty wb-editor-empty">' + esc(tr('wb.editor.empty')) + '</p>'
  const bar = '<div class="wb-tabs" role="tablist">' + tabs.map(tab => {
    const on = tab.path === state.active, dirty = wbTabDirty(tab)
    const name = tab.path.split('/').pop()
    return '<div class="wb-tab' + (on ? ' on' : '') + (dirty ? ' dirty' : '') + '" role="tab" aria-selected="' + on + '">' +
      '<button type="button" class="wb-tab-name" data-wb="tab" data-path="' + esc(tab.path) + '" title="' + esc(tab.path) + '">' + esc(name) +
      (dirty ? '<span class="wb-dot" role="img" aria-label="' + esc(tr('wb.editor.unsaved')) + '"></span>' : '') + '</button>' +
      '<button type="button" class="wb-tab-x" data-wb="close" data-path="' + esc(tab.path) + '" aria-label="' + esc(tr('wb.editor.close', {path: tab.path})) + '">' + icon('close') + '</button></div>'
  }).join('') + '</div>'
  const tab = tabs.find(x => x.path === state.active) || tabs[0]
  const dirty = wbTabDirty(tab)
  let body = ''
  if (tab.conflict) {
    body += '<div class="wb-banner wb-conflict" role="alert"><span>' + esc(tr('wb.editor.conflict', {path: tab.path})) + '</span>' +
      '<button type="button" data-wb="reload">' + esc(tr('wb.editor.reload')) + '</button>' +
      '<button type="button" class="danger" data-wb="overwrite">' + esc(tr('wb.editor.overwrite')) + '</button></div>'
  }
  if (tab.notice) body += '<div class="wb-banner wb-readonly" role="note">' + esc(tab.notice) + '</div>'
  const svg = /\.svg$/i.test(tab.path) && !tab.readOnly
  if (svg) body += '<button class="wb-source" type="button" data-wb="source">' + esc(tr(tab.source ? 'wb.editor.preview' : 'wb.editor.source')) + '</button>'
  if (tab.image || (svg && !tab.source)) {
    // SVG is decoded in image mode only. Never insert project markup into the DOM.
    const src = tab.image || 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(tab.content.toWellFormed())
    return bar + body + '<div class="wb-preview"><img data-wb-preview alt="' + esc(tab.path) + '" src="' + esc(src) + '"></div>' +
      '<footer class="wb-status"><span class="wb-path">' + esc(tab.path) + '</span><small>' + esc(Math.ceil((tab.size || 0) / 1024)) + ' KiB</small></footer>'
  }
  const lines = wbLineCount(tab.content)
  body += '<div class="wb-code">' +
    '<pre class="wb-gutter" aria-hidden="true">' + wbGutterText(lines) + '</pre>' +
    '<textarea class="wb-text" data-wb-text spellcheck="false" autocomplete="off" autocapitalize="off" wrap="off" aria-label="' + esc(tab.path) + '"' +
    (tab.readOnly ? ' readonly' : '') + '>' + esc(tab.content) + '</textarea></div>'
  body += '<footer class="wb-status"><span class="wb-path">' + esc(tab.path) + '</span>' +
    (tab.language ? '<b>' + esc(tab.language) + '</b>' : '') +
    '<small data-wb-lines>' + esc(tr('wb.editor.lines', {count: lines})) + '</small>' +
    (tab.readOnly ? '<b class="wb-ro">' + esc(tr('wb.editor.readOnly')) + '</b>'
      : '<button type="button" class="primary wb-save" data-wb="save"' + (dirty && !tab.saving ? '' : ' disabled') + '>' + esc(tr(tab.saving ? 'wb.editor.saving' : 'wb.editor.save')) + '</button>') +
    '</footer>'
  return bar + body
}

export function wbBadgeHtml(classification, tr, esc = wbEscape) {
  const key = wbActionKey(classification?.action)
  if (!key) return '<span class="wb-badge none" data-wb-badge></span>'
  const reason = key === 'deny' && classification.reason ? ' title="' + esc(wbReasonText(tr, classification.reason)) + '"' : ''
  return '<span class="wb-badge ' + key + '" data-wb-badge' + reason + '>' + esc(tr('wb.term.' + key)) + '</span>'
}

function wbReasonText(tr, reason) {
  const key = 'wb.err.' + reason
  const s = tr(key)
  return s === key ? String(reason) : s
}

export function wbLogEntryHtml(entry, tr, esc = wbEscape) {
  let html = '<article class="wb-run wb-' + esc(entry.status) + '" data-run="' + esc(entry.id) + '"><div class="wb-cmd"><span class="wb-prompt" aria-hidden="true">$</span><code>' + esc(entry.command) + '</code>'
  if (entry.status === 'done') html += '<small class="wb-exit' + (entry.exitCode === 0 ? ' ok' : ' bad') + '">' + esc(tr('wb.term.exit', {code: entry.exitCode ?? '?', ms: entry.ms ?? '?'})) + '</small>'
  html += '</div>'
  if (entry.status === 'pending') {
    html += '<div class="wb-approve" role="alert"><span>' + esc(tr('wb.term.needsApproval')) + '</span>' +
      '<button type="button" class="primary" data-wb="approve" data-run="' + esc(entry.id) + '">' + esc(tr('wb.term.approve')) + '</button>' +
      '<button type="button" data-wb="reject" data-run="' + esc(entry.id) + '">' + esc(tr('wb.term.cancel')) + '</button></div>'
  } else if (entry.status === 'running') {
    html += '<small class="wb-muted">' + esc(tr('wb.term.running')) + '</small>'
  } else if (entry.status === 'cancelled') {
    html += '<small class="wb-muted">' + esc(tr('wb.term.cancelled')) + '</small>'
  } else if (entry.status === 'denied') {
    html += '<pre class="wb-err-out">' + esc(tr('wb.term.denied', {reason: wbReasonText(tr, entry.reason || 'deny')})) + '</pre>'
  } else if (entry.status === 'error') {
    html += '<pre class="wb-err-out">' + esc(entry.error) + '</pre>'
  }
  if (entry.stdout) html += '<pre class="wb-out" aria-label="' + esc(tr('wb.term.stdout')) + '">' + esc(entry.stdout) + '</pre>'
  if (entry.stderr) html += '<pre class="wb-err-out" aria-label="' + esc(tr('wb.term.stderr')) + '">' + esc(entry.stderr) + '</pre>'
  return html + '</article>'
}

export function wbTerminalHtml(state, tr, esc = wbEscape) {
  const term = state.term
  const blocked = !state.project || !term.input.trim() || term.classification?.action === 'deny'
  return '<header class="wb-pane-head"><button type="button" data-wb="terminal" aria-expanded="' + !!term.expanded + '">' +
    '<span class="wb-caret' + (term.expanded ? ' open' : '') + '" aria-hidden="true">' + icon('chevron') + '</span>' + esc(tr('wb.term.title')) + '</button>' +
    '<button type="button" class="wb-icon-btn" data-wb="clear"' + (term.log.length ? '' : ' disabled') + '>' + esc(tr('wb.term.clear')) + '</button></header>' +
    '<div class="wb-log" data-wb-log aria-live="polite">' + (term.log.length ? term.log.map(x => wbLogEntryHtml(x, tr, esc)).join('') : '<p class="wb-empty">' + esc(tr('wb.term.empty')) + '</p>') + '</div>' +
    '<form class="wb-cmdline" data-wb-form><span class="wb-prompt" aria-hidden="true">$</span>' +
    '<input data-wb-input autocomplete="off" spellcheck="false" maxlength="4096" placeholder="' + esc(tr('wb.term.placeholder')) + '" aria-label="' + esc(tr('wb.term.placeholder')) + '" value="' + esc(term.input) + '"' + (state.project ? '' : ' disabled') + '>' +
    wbBadgeHtml(term.classification, tr, esc) +
    '<button type="submit" class="primary" data-wb-run' + (blocked ? ' disabled' : '') + '>' + esc(tr('wb.term.run')) + '</button></form>'
}

export function wbLayoutHtml(state, tr, esc = wbEscape) {
  return '<div class="wb" data-wb-root>' +
    '<nav class="wb-pane wb-left" data-wb-pane="tree" aria-label="' + esc(tr('wb.tree.title')) + '">' + wbTreeHtml(state, tr, esc) + '</nav>' +
    '<section class="wb-pane wb-center" data-wb-pane="editor">' + wbEditorHtml(state, tr, esc) + '</section>' +
    '<section class="wb-pane wb-bottom" data-wb-pane="term" aria-label="' + esc(tr('wb.term.title')) + '">' + wbTerminalHtml(state, tr, esc) + '</section>' +
    '</div>'
}

// ---------- controller ----------

export function createWorkbenchController({rpc, t, escapeHtml, onStatus, lang, confirmClose, classifyDelay = 150} = {}) {
  if (typeof rpc !== 'function') throw new TypeError('rpc is required')
  const esc = typeof escapeHtml === 'function' ? escapeHtml : wbEscape
  const tr = wbTranslator(t, lang)
  const status = (msg, kind = 'info') => { try { onStatus?.(msg, kind) } catch {} }
  const askClose = typeof confirmClose === 'function' ? confirmClose : msg => (typeof globalThis.confirm === 'function' ? globalThis.confirm(msg) : true)

  const state = {
    project: null,
    tree: new Map(), // dir path -> {entries, truncated, loading, error}
    expanded: new Set(),
    tabs: [], // {path, content, saved, hash, readOnly, notice, conflict, language, saving}
    active: null,
    creating: false,
    newPath: '',
    searchQuery: '',
    searchHits: null,
    term: {expanded: false, input: '', classification: null, log: [], seq: 0},
  }
  let root = null, serial = 0, classifyTimer = null, classifySeq = 0, runSeq = 0, disposed = false
  const handlers = {}

  const tabOf = path => state.tabs.find(x => x.path === path)
  const activeTab = () => tabOf(state.active)
  const call = async req => {
    const res = await rpc({...req, project: state.project})
    // Execution can legitimately return a non-zero exit code or need approval.
    if (res?.ok === false && !res.needsApproval && res.action !== 'deny' && typeof res.code !== 'number') {
      throw Object.assign(new Error(res.code || 'unknown'), {code: res.code})
    }
    return res
  }
  const q = sel => root?.querySelector(sel)

  // ----- painting -----
  function paint(part) {
    if (!root || disposed) return
    if (!part) { root.innerHTML = wbLayoutHtml(state, tr, esc); afterEditorPaint(); return }
    const pane = q('[data-wb-pane="' + part + '"]')
    if (!pane) return paint()
    if (part === 'tree') { const st = pane.scrollTop; pane.innerHTML = wbTreeHtml(state, tr, esc); pane.scrollTop = st }
    if (part === 'editor') {
      const ta = q('[data-wb-text]'), keep = ta && ta.getAttribute('aria-label') === state.active
        ? {s: ta.selectionStart, e: ta.selectionEnd, top: ta.scrollTop, left: ta.scrollLeft, focus: ta.ownerDocument?.activeElement === ta} : null
      pane.innerHTML = wbEditorHtml(state, tr, esc)
      afterEditorPaint(keep)
    }
    if (part === 'term') {
      const input = q('[data-wb-input]'), focus = input && input.ownerDocument?.activeElement === input, caret = input?.selectionStart
      pane.innerHTML = wbTerminalHtml(state, tr, esc)
      const log = q('[data-wb-log]'); if (log) log.scrollTop = log.scrollHeight
      if (focus) { const n = q('[data-wb-input]'); n?.focus(); if (n && caret != null) n.setSelectionRange(caret, caret) }
    }
  }
  function afterEditorPaint(keep) {
    const img = q('[data-wb-preview]')
    if (img) img.onerror = () => { img.parentElement.textContent = tr('wb.editor.imageError') }
    const ta = q('[data-wb-text]')
    const tab = activeTab()
    if (!ta || !tab) return
    if (keep) {
      ta.scrollTop = keep.top; ta.scrollLeft = keep.left
      if (keep.focus) { ta.focus(); ta.setSelectionRange(keep.s, keep.e) }
    } else if (tab.scrollTop) ta.scrollTop = tab.scrollTop
    syncGutter()
  }
  function syncGutter() {
    const ta = q('[data-wb-text]'), g = q('.wb-gutter')
    if (ta && g) g.scrollTop = ta.scrollTop
  }
  // Cheap update while typing: never rebuild the textarea.
  function paintDirty() {
    const tab = activeTab(); if (!root || !tab) return
    const dirty = wbTabDirty(tab)
    const lines = wbLineCount(tab.content)
    const g = q('.wb-gutter')
    if (g && g.dataset.n !== String(lines)) { g.textContent = wbGutterText(lines); g.dataset.n = String(lines); syncGutter() }
    const l = q('[data-wb-lines]'); if (l) l.textContent = tr('wb.editor.lines', {count: lines})
    const save = q('[data-wb="save"]'); if (save) save.disabled = !dirty || !!tab.saving
    for (const el of root.querySelectorAll('.wb-tab')) {
      const name = el.querySelector('[data-wb="tab"]')
      if (!name || name.dataset.path !== tab.path) continue
      if (dirty === el.classList.contains('dirty')) break
      el.classList.toggle('dirty', dirty)
      const dot = name.querySelector('.wb-dot')
      if (dirty && !dot) name.insertAdjacentHTML('beforeend', '<span class="wb-dot" role="img" aria-label="' + esc(tr('wb.editor.unsaved')) + '"></span>')
      if (!dirty && dot) dot.remove()
      break
    }
  }

  // ----- tree -----
  async function loadDir(dir) {
    const token = serial
    state.tree.set(dir, {entries: [], truncated: false, loading: true, error: ''})
    paint('tree')
    let res, error = ''
    try { res = await call({op: WB_OPS.list, path: dir}) } catch (err) { error = wbErrorText(tr, err) }
    if (token !== serial) return
    const raw = Array.isArray(res) ? res : Array.isArray(res?.entries) ? res.entries : []
    const entries = raw.filter(wbVisibleEntry).map(x => ({name: String(x.name), path: String(x.path ?? (dir ? dir + '/' + x.name : x.name)), kind: x.kind === 'dir' ? 'dir' : 'file', size: x.size, ext: x.ext}))
    entries.sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name, undefined, {sensitivity: 'base'}) : a.kind === 'dir' ? -1 : 1))
    state.tree.set(dir, {entries, truncated: !!(res?.truncated), loading: false, error})
    if (error) status(error, 'error')
    paint('tree')
  }
  async function toggleDir(path) {
    if (state.expanded.has(path)) { state.expanded.delete(path); return paint('tree') }
    state.expanded.add(path)
    if (!state.tree.get(path) || state.tree.get(path).error) return loadDir(path)
    paint('tree')
  }
  async function refresh() {
    if (!state.project) return
    const dirs = ['', ...state.expanded]
    state.tree.clear()
    await Promise.all(dirs.map(loadDir))
  }
  async function searchFiles(query) {
    const qStr = String(query ?? '').trim()
    state.searchQuery = qStr
    if (!state.project || !qStr) { state.searchHits = null; paint('tree'); return [] }
    const token = serial
    try {
      const res = await call({op: WB_OPS.search, query: qStr})
      if (token !== serial) return []
      state.searchHits = Array.isArray(res?.matches) ? res.matches : []
      paint('tree')
      return state.searchHits
    } catch (err) {
      if (token === serial) status(wbErrorText(tr, err), 'error')
      return []
    }
  }
  async function createFile(relPath, content = '') {
    const clean = String(relPath ?? '').trim()
    if (!state.project || !clean) return null
    const token = serial
    try {
      const res = await call({op: WB_OPS.create, path: clean, kind: 'file', content})
      if (token !== serial) return null
      state.creating = false; state.newPath = ''
      await refresh()
      return await openFile(res?.path || clean)
    } catch (err) {
      if (token === serial) status(wbErrorText(tr, err), 'error')
      return null
    }
  }

  // ----- editor -----
  function tabFromRead(path, res) {
    const image = typeof res.image === 'string' && /^data:image\/(?:png|jpeg|gif|webp|avif|bmp|x-icon);base64,/.test(res.image) ? res.image : ''
    return {path, image, size: res.size, source: false, content: String(res.content ?? ''), saved: String(res.content ?? ''), hash: res.hash ?? null, readOnly: !!image || !!res.binary || !!res.truncated, notice: res.binary ? tr('wb.editor.binary') : res.truncated ? tr('wb.editor.tooLarge') : '', conflict: false, language: res.language || '', saving: false}
  }
  async function openFile(path) {
    path = String(path)
    if (tabOf(path)) { rememberScroll(); state.active = path; paint('editor'); paint('tree'); return tabOf(path) }
    const token = serial
    let tab
    try {
      tab = tabFromRead(path, await call({op: WB_OPS.read, path}))
    } catch (err) {
      const code = wbErrorCode(err)
      if (code !== 'binary' && code !== 'too_large') { if (token === serial) status(wbErrorText(tr, err), 'error'); return null }
      tab = {path, content: '', saved: '', hash: null, readOnly: true, notice: tr(code === 'binary' ? 'wb.editor.binary' : /\.(png|jpe?g|gif|webp|bmp|avif|ico)$/i.test(path) ? 'wb.editor.imageLarge' : 'wb.editor.tooLarge'), conflict: false, language: '', saving: false}
    }
    if (token !== serial) return null
    if (tabOf(path)) return tabOf(path)
    rememberScroll()
    state.tabs.push(tab); state.active = path
    paint('editor'); paint('tree')
    return tab
  }
  function rememberScroll() {
    const tab = activeTab(), ta = q('[data-wb-text]')
    if (tab && ta) tab.scrollTop = ta.scrollTop
  }
  function setContent(content, path = state.active) {
    const tab = tabOf(path)
    if (!tab || tab.readOnly) return
    tab.content = String(content)
    if (path === state.active) paintDirty()
  }
  function closeTab(path) {
    const tab = tabOf(path); if (!tab) return true
    if (wbTabDirty(tab) && !askClose(tr('wb.editor.closeDirty', {path}))) return false
    const i = state.tabs.indexOf(tab)
    state.tabs.splice(i, 1)
    if (state.active === path) state.active = state.tabs[Math.min(i, state.tabs.length - 1)]?.path ?? null
    paint('editor'); paint('tree')
    return true
  }
  async function save(path = state.active, {overwrite = false} = {}) {
    const tab = tabOf(path)
    if (!tab || tab.readOnly || tab.saving) return false
    if (!overwrite && !wbTabDirty(tab) && !tab.conflict) return false
    const token = serial
    tab.saving = true; paint('editor')
    let expectedHash = tab.hash
    try {
      if (overwrite) expectedHash = (await call({op: WB_OPS.read, path})).hash ?? null
      const content = tab.content
      const res = await call({op: WB_OPS.write, path, content, expectedHash})
      if (token !== serial) return false
      tab.saved = content; tab.hash = res?.hash ?? tab.hash; tab.conflict = false
      status(tr('wb.editor.saved', {path}), 'ok')
      return true
    } catch (err) {
      if (token !== serial) return false
      const code = wbErrorCode(err)
      if (code === 'conflict' || code === 'changed') tab.conflict = true
      else status(wbErrorText(tr, err), 'error')
      return false
    } finally {
      tab.saving = false
      if (token === serial && path === state.active) paint('editor')
    }
  }
  async function reload(path = state.active) {
    const tab = tabOf(path); if (!tab) return false
    const token = serial
    try {
      const fresh = tabFromRead(path, await call({op: WB_OPS.read, path}))
      if (token !== serial) return false
      Object.assign(tab, fresh)
      if (path === state.active) paint('editor')
      return true
    } catch (err) { if (token === serial) status(wbErrorText(tr, err), 'error'); return false }
  }

  // ----- terminal -----
  function setInput(value) {
    state.term.input = String(value ?? '')
    clearTimeout(classifyTimer)
    if (!state.term.input.trim()) { state.term.classification = null; paintBadge(); return Promise.resolve(null) }
    return new Promise(resolve => { classifyTimer = setTimeout(() => resolve(classifyNow()), classifyDelay) })
  }
  async function classifyNow(line = state.term.input) {
    const id = ++classifySeq
    let res
    try { res = await call({op: WB_OPS.classify, command: line}) } catch (err) { res = {action: 'deny', reason: wbErrorCode(err)} }
    if (id !== classifySeq || line !== state.term.input) return null
    state.term.classification = res && typeof res === 'object' ? {action: res.action, reason: res.reason || '', argv: res.argv} : null
    paintBadge()
    return state.term.classification
  }
  function paintBadge() {
    const old = q('[data-wb-badge]')
    if (old) old.outerHTML = wbBadgeHtml(state.term.classification, tr, esc)
    const btn = q('[data-wb-run]')
    if (btn) btn.disabled = !state.project || !state.term.input.trim() || state.term.classification?.action === 'deny'
  }
  function pushLog(entry) {
    state.term.log.push(entry)
    if (state.term.log.length > WB_LOG_LIMIT) state.term.log.splice(0, state.term.log.length - WB_LOG_LIMIT)
    return entry
  }
  function applyExec(entry, res) {
    if (res?.needsApproval) { entry.status = 'pending'; entry.approvalId = res.approvalId ?? res.id ?? null; return }
    if (res?.denied || res?.action === 'deny') { entry.status = 'denied'; entry.reason = res.reason || 'deny'; return }
    entry.status = 'done'
    entry.stdout = clip(res?.stdout); entry.stderr = clip(res?.stderr)
    entry.exitCode = res?.exitCode ?? res?.code ?? null
    entry.ms = res?.ms ?? res?.durationMs ?? null
  }
  async function run(line = state.term.input) {
    const command = String(line ?? '').trim()
    if (!state.project || !command) return null
    const token = serial
    clearTimeout(classifyTimer)
    const cls = command === state.term.input.trim() && state.term.classification ? state.term.classification : await classifyNow(command).catch(() => null)
    const entry = pushLog({id: 'r' + (++runSeq), command, status: 'running', stdout: '', stderr: '', exitCode: null, ms: null})
    if (cls?.action === 'deny') { entry.status = 'denied'; entry.reason = cls.reason || 'deny'; paint('term'); return entry }
    state.term.input = ''; state.term.classification = null
    paint('term')
    try { applyExec(entry, await call({op: WB_OPS.exec, command})) }
    catch (err) { const code = wbErrorCode(err); if (code === 'deny') { entry.status = 'denied'; entry.reason = 'deny' } else { entry.status = 'error'; entry.error = wbErrorText(tr, err) } }
    if (token === serial) paint('term')
    return entry
  }
  async function approve(id) {
    const entry = state.term.log.find(x => x.id === id && x.status === 'pending')
    if (!entry) return null
    const token = serial
    entry.status = 'running'; paint('term')
    try { applyExec(entry, await call({op: WB_OPS.exec, command: entry.command, approved: true, approvalId: entry.approvalId})) }
    catch (err) { entry.status = 'error'; entry.error = wbErrorText(tr, err) }
    // A second approval prompt for the same command is treated as a refusal, never a loop.
    if (entry.status === 'pending') { entry.status = 'denied'; entry.reason = 'deny' }
    if (token === serial) paint('term')
    return entry
  }
  function reject(id) {
    const entry = state.term.log.find(x => x.id === id && x.status === 'pending')
    if (!entry) return null
    entry.status = 'cancelled'; paint('term')
    return entry
  }
  function clearLog() {
    state.term.log = state.term.log.filter(x => x.status === 'running')
    paint('term')
  }

  // ----- events -----
  handlers.click = ev => {
    const b = ev.target.closest?.('[data-wb]'); if (!b || b.disabled) return
    const path = b.dataset.path, kind = b.dataset.wb
    if (kind === 'toggle') toggleDir(path)
    else if (kind === 'terminal') {
      state.term.expanded = !state.term.expanded
      paint('term')
      q(state.term.expanded ? '[data-wb-input]' : '[data-wb="terminal"]')?.focus()
    }
    else if (kind === 'source' && activeTab()) {
      activeTab().source = !activeTab().source
      paint('editor')
    }
    else if (kind === 'open') openFile(path)
    else if (kind === 'tab') { rememberScroll(); state.active = path; paint('editor'); paint('tree') }
    else if (kind === 'close') closeTab(path)
    else if (kind === 'save') save()
    else if (kind === 'reload') reload()
    else if (kind === 'overwrite') save(state.active, {overwrite: true})
    else if (kind === 'refresh') refresh()
    else if (kind === 'newtoggle') { state.creating = !state.creating; paint('tree') }
    else if (kind === 'clear') clearLog()
    else if (kind === 'approve') approve(b.dataset.run)
    else if (kind === 'reject') reject(b.dataset.run)
  }
  handlers.input = ev => {
    if (ev.target.matches?.('[data-wb-text]')) setContent(ev.target.value)
    else if (ev.target.matches?.('[data-wb-input]')) setInput(ev.target.value)
    else if (ev.target.matches?.('[data-wb-newpath]')) state.newPath = ev.target.value
    else if (ev.target.matches?.('[data-wb-search]')) {
      state.searchQuery = ev.target.value
      if (!ev.target.value.trim()) { state.searchHits = null; paint('tree') }
    }
  }
  handlers.keydown = ev => {
    const ta = ev.target.matches?.('[data-wb-text]') ? ev.target : null
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey && String(ev.key).toLowerCase() === 's' && root?.contains(ev.target)) {
      ev.preventDefault(); save(); return
    }
    if (ta && ev.key === 'Tab' && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ta.readOnly && !ev.isComposing) {
      ev.preventDefault()
      const r = wbIndent(ta.value, ta.selectionStart, ta.selectionEnd, ev.shiftKey)
      ta.value = r.value; ta.setSelectionRange(r.start, r.end)
      setContent(r.value)
    }
  }
  handlers.submit = ev => {
    if (ev.target.matches?.('[data-wb-searchform]')) {
      ev.preventDefault()
      searchFiles(q('[data-wb-search]')?.value ?? state.searchQuery)
      return
    }
    if (ev.target.matches?.('[data-wb-newform]')) {
      ev.preventDefault()
      createFile(q('[data-wb-newpath]')?.value ?? state.newPath)
      return
    }
    if (!ev.target.matches?.('[data-wb-form]')) return
    ev.preventDefault()
    const btn = q('[data-wb-run]'); if (btn?.disabled) return
    run(q('[data-wb-input]')?.value ?? state.term.input)
  }
  handlers.scroll = ev => { if (ev.target.matches?.('[data-wb-text]')) syncGutter() }

  return {
    state,
    render: () => wbLayoutHtml(state, tr, esc),
    mount(el) {
      if (root) for (const [k, fn] of Object.entries(handlers)) root.removeEventListener(k, fn, k === 'scroll')
      root = el; disposed = false
      for (const [k, fn] of Object.entries(handlers)) root.addEventListener(k, fn, k === 'scroll')
      paint()
      return this
    },
    async openProject(project) {
      serial++
      clearTimeout(classifyTimer); classifySeq++
      state.project = project ?? null
      state.tree = new Map(); state.expanded = new Set(); state.tabs = []; state.active = null
      state.creating = false; state.newPath = ''; state.searchQuery = ''; state.searchHits = null
      state.term = {expanded: false, input: '', classification: null, log: [], seq: 0}
      paint()
      if (state.project) await loadDir('')
    },
    dispose() {
      disposed = true; serial++; classifySeq++
      clearTimeout(classifyTimer)
      if (root) { for (const [k, fn] of Object.entries(handlers)) root.removeEventListener(k, fn, k === 'scroll'); root.innerHTML = '' }
      root = null
    },
    hasUnsaved: () => state.tabs.some(wbTabDirty),
    // Actions (also used by tests and by app.js shortcuts).
    openFile, setContent, save, reload, closeTab, toggleDir, refresh, searchFiles, createFile,
    setInput, classify: classifyNow, run, approve, reject, clearLog,
  }
}
