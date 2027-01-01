// 导出包的构建、校验和导入预览。调用方负责读取数据、按选项准备密钥和检查落盘位置。
import {eventJson} from './harness/events.mjs'

export const BACKUP_FORMAT = 'pharness-backup'
export const BACKUP_VERSION = 1
export const BACKUP_MAX_BYTES = 200 * 1024 * 1024
export const BACKUP_FILE_MAX_BYTES = 5 * 1024 * 1024
export const BACKUP_MAX_FILES = 5000
export const BACKUP_RUN_LIMIT = 1000
export const BACKUP_EVENT_LIMIT = 10000
export const BACKUP_HISTORY_BYTES = 16 * 1024 * 1024
export const BACKUP_HISTORY_TABLES = Object.freeze(['harness_runs', 'harness_events', 'run_todos', 'permanent_events'])
export const BACKUP_TABLES = Object.freeze([
  'projects', 'chats', 'messages', 'message_images', 'tasks', 'prefs', 'chat_grants', 'desktop_grants',
  'desktop_audit', 'desktop_profile', 'chat_summaries', 'bot_config', 'bot_schedules',
  'bot_channels', 'bot_runs', 'model_connections', 'model_entries', 'kb_items', 'kb_vault',
  'bot_items', 'bot_events', 'mcp_servers',
  // Skill 软状态（启用/暂存/已移除与时间戳）是用户数据；SKILL.md 文件本身不随包走。
  'skill_state',
  // 长期伙伴：入口、索引、报告。放在末尾，导入时对话映射已经建好。
  'companion_state', 'companion_index', 'companion_reports',
  'permanent_jobs', 'desktop_off',
  'group_chats', 'group_members', 'group_messages', ...BACKUP_HISTORY_TABLES,
])
export const BACKUP_FILE_ROOTS = Object.freeze(['notes', 'memory'])

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false
  const proto = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}

const positiveInt = value => Number.isInteger(value) && value > 0

function isoTime(now) {
  try {
    return new Date(now).toISOString()
  } catch {
    throw new Error('导出包内容无效')
  }
}

export function backupFileName(now = Date.now()) {
  const stamp = isoTime(now).slice(0, 19).replace(/[-:]/g, '').replace('T', '-')
  return `Pharness-backup-${stamp}.json`
}

export function normalizeBackupPath(path) {
  if (typeof path !== 'string' || path !== path.trim() || /[\\:\u0000-\u001f\u007f]/.test(path)) {
    throw new Error('导出包文件路径无效')
  }
  const parts = path.split('/')
  if (parts.length < 2 || !BACKUP_FILE_ROOTS.includes(parts[0]) ||
      parts.some(part => !part || part === '.' || part === '..' || /[ .]$/.test(part))) {
    throw new Error('导出包文件路径无效')
  }
  return parts.join('/')
}

function normalizeData(data) {
  if (!isPlainObject(data)) throw new Error('导出包内容无效')
  const tables = {}
  for (const table of BACKUP_TABLES) {
    const rows = Object.hasOwn(data, table) ? data[table] : []
    if (!Array.isArray(rows)) throw new Error('导出包内容无效')
    for (const row of rows) {
      if (!isPlainObject(row)) throw new Error('导出包内容无效')
    }
    tables[table] = rows
  }
  return tables
}

function normalizeFiles(files = [], maxFileBytes = BACKUP_FILE_MAX_BYTES, maxFiles = BACKUP_MAX_FILES) {
  if (!Array.isArray(files)) throw new Error('导出包内容无效')
  if (files.length > maxFiles) throw new Error('导出包文件过大')
  const seen = new Set()
  const result = []
  for (const file of files) {
    if (!isPlainObject(file)) throw new Error('导出包内容无效')
    const path = normalizeBackupPath(file.path)
    if (seen.has(path)) throw new Error('导出包文件路径重复')
    seen.add(path)
    const {encoding = 'utf8', content} = file
    if (typeof content !== 'string' || (encoding !== 'utf8' && encoding !== 'base64')) {
      throw new Error('导出包内容无效')
    }
    const bytes = encoding === 'utf8' ? Buffer.byteLength(content, 'utf8') : Buffer.from(content, 'base64').length
    if (bytes > maxFileBytes) throw new Error('导出包文件过大')
    result.push({path, encoding, content})
  }
  return result
}

export function buildBackup(options = {}) {
  if (!isPlainObject(options)) throw new Error('导出包内容无效')
  const {data, files, appVersion = '', schemaVersion = 4, includeKeys = false, now = Date.now()} = options
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    appVersion: String(appVersion || ''),
    schemaVersion,
    exportedAt: isoTime(now),
    options: {includeKeys: includeKeys === true},
    data: structuredClone(normalizeData(data)),
    files: normalizeFiles(files),
  }
}

export function portableEvent(type, raw) {
  let parsed = {}
  try { parsed = typeof raw === 'string' ? JSON.parse(raw) : raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {} } catch {}
  const clean = JSON.parse(eventJson(type, parsed))
  // 文件夹备份编号只在原电脑上有效，不随包带走。
  if (type === 'backup_saved') delete clean.id
  return JSON.stringify(clean)
}

export function sanitizeBackupHistory(data) {
  if (!data || typeof data !== 'object') return data
  if (Array.isArray(data.harness_runs)) {
    data.harness_runs = data.harness_runs.map(row => ({...row, owner_pid: null, owner_start: null, deadline: null, edits: null}))
  }
  if (Array.isArray(data.harness_events)) {
    data.harness_events = data.harness_events.map(row => ({...row, data: portableEvent(row.type, row.data)}))
  }
  return data
}

export function serializeBackup(backup, maxBytes = BACKUP_MAX_BYTES) {
  const data = sanitizeBackupHistory({...backup.data})
  const harness_runs = data.harness_runs || [], harness_events = data.harness_events || []
  const run_todos = data.run_todos || [], permanent_events = data.permanent_events || []
  const selected = Object.fromEntries(BACKUP_HISTORY_TABLES.map(table => [table, []]))
  const output = {...backup, data: {...data, ...selected}}
  let room = maxBytes - Buffer.byteLength(JSON.stringify(output, null, 2))
  if (room < 0) throw new Error('导出包过大')
  let budget = Math.min(BACKUP_HISTORY_BYTES, room)
  function keep(table, row) {
    const list = selected[table]
    const bytes = Buffer.byteLength(JSON.stringify(row)) + (list.length ? 1 : 0)
    if (bytes > budget) return false
    budget -= bytes
    room -= bytes
    list.push(row)
    return true
  }
  const todos = new Map(run_todos.map(row => [row.run, row]))
  const events = new Map()
  for (const row of harness_events) {
    if (!events.has(row.run)) events.set(row.run, [])
    events.get(row.run).push(row)
  }
  // 最多 1000 次运行、10000 条事件、历史合计 16MB；先留最新运行，单次运行里留最近的步骤。
  let stopEvents = false
  for (const row of [...harness_runs].sort((a, b) => b.started - a.started || b.id - a.id)) {
    if (selected.harness_runs.length >= BACKUP_RUN_LIMIT) break
    if (!keep('harness_runs', row)) break
    if (todos.has(row.id)) keep('run_todos', todos.get(row.id))
    if (stopEvents) continue
    for (const event of [...(events.get(row.id) ?? [])].sort((a, b) => b.seq - a.seq)) {
      if (selected.harness_events.length >= BACKUP_EVENT_LIMIT || !keep('harness_events', event)) { stopEvents = true; break }
    }
  }
  selected.harness_runs.sort((a, b) => a.id - b.id)
  selected.harness_events.sort((a, b) => a.run - b.run || a.seq - b.seq)
  selected.run_todos.sort((a, b) => a.run - b.run)
  budget = Math.min(BACKUP_HISTORY_BYTES, room)
  for (const row of [...permanent_events].sort((a, b) => b.at - a.at || b.seq - a.seq || b.job - a.job)) {
    if (selected.permanent_events.length >= BACKUP_EVENT_LIMIT || !keep('permanent_events', row)) break
  }
  selected.permanent_events.sort((a, b) => a.job - b.job || a.seq - b.seq)
  const text = JSON.stringify(output, null, 2)
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('导出包过大')
  return text
}

export function parseBackup(text, {
  maxBytes = BACKUP_MAX_BYTES, maxFileBytes = BACKUP_FILE_MAX_BYTES,
  maxFiles = BACKUP_MAX_FILES, maxSchemaVersion = 4,
} = {}) {
  if (typeof text !== 'string' || !text) throw new Error('导出包格式无效')
  if (Buffer.byteLength(text, 'utf8') > maxBytes) throw new Error('导出包过大')
  let raw
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error('导出包格式无效')
  }
  if (!isPlainObject(raw) || raw.format !== BACKUP_FORMAT || !positiveInt(raw.version)) {
    throw new Error('导出包格式无效')
  }
  const {format, version, schemaVersion, exportedAt, appVersion, options} = raw
  if (version > BACKUP_VERSION) throw new Error('导出包版本过高，请升级 Pharness')
  if (version !== BACKUP_VERSION) throw new Error('导出包格式无效')
  if (!positiveInt(schemaVersion)) throw new Error('导出包内容无效')
  if (schemaVersion > maxSchemaVersion) throw new Error('导出包版本过高，请升级 Pharness')
  return {
    format,
    version,
    appVersion: typeof appVersion === 'string' ? appVersion : '',
    schemaVersion,
    exportedAt: typeof exportedAt === 'string' ? exportedAt : '',
    options: {includeKeys: isPlainObject(options) && options.includeKeys === true},
    data: normalizeData(raw.data),
    files: normalizeFiles(raw.files, maxFileBytes, maxFiles),
  }
}

export function analyzeConflicts({backup, current = {}, exists = () => true} = {}) {
  if (!isPlainObject(current) || !Array.isArray(backup?.files) ||
      !backup.files.every(isPlainObject) || typeof exists !== 'function') {
    throw new Error('导出包内容无效')
  }
  const data = normalizeData(backup.data)
  const {projects = [], chats = [], connections = [], entries = [], files = []} = current
  for (const rows of [projects, chats, connections, entries]) {
    if (!Array.isArray(rows) || !rows.every(isPlainObject)) throw new Error('导出包内容无效')
  }
  if (!Array.isArray(files)) throw new Error('导出包内容无效')

  const conflicts = []
  const missingPaths = []
  const counts = {projects: 0, chats: 0, connections: 0, entries: 0, files: 0}
  function add(kind, key) {
    conflicts.push({kind, key})
    counts[kind === 'entry' ? 'entries' : kind + 's']++
  }

  const paths = new Set(projects.map(row => row.path))
  const checked = new Set()
  for (const {path, name} of data.projects) {
    if (paths.has(path)) add('project', path)
    if (checked.has(path)) continue
    checked.add(path)
    if (exists(path) === false) missingPaths.push({path, name})
  }

  // 两边的连接 ID 互不关联。先各自解析到 base，再按 base 和模型名匹配。
  const currentBases = new Map(connections.map(row => [row.id, row.base]))
  const namesByBase = new Map(connections.map(row => [row.base, new Set()]))
  for (const {connection, name} of entries) {
    if (currentBases.has(connection)) namesByBase.get(currentBases.get(connection)).add(name)
  }
  const incomingBases = new Map()
  for (const {id, base} of data.model_connections) {
    incomingBases.set(id, base)
    if (namesByBase.has(base)) add('connection', base)
  }
  for (const {connection, name} of data.model_entries) {
    if (!incomingBases.has(connection)) continue
    const base = incomingBases.get(connection)
    if (namesByBase.get(base)?.has(name)) add('entry', base + ' / ' + name)
  }

  const chatIds = new Set(chats.map(row => row.id))
  for (const {id} of data.chats) {
    if (chatIds.has(id)) add('chat', String(id))
  }
  const filePaths = new Set(files)
  for (const {path} of backup.files) {
    if (filePaths.has(path)) add('file', path)
  }
  return {conflicts, missingPaths, counts}
}

export function remapNotifyDedupe(key, mapped) {
  if (typeof key !== 'string') return key
  const match = /^notify:(s?)([1-9]\d*):([^:\r\n]+):(\d{4}-\d{2}-\d{2})$/.exec(key)
  if (!match || match[0] !== key) return key
  const [, prefix, source, reason, day] = match
  const id = mapped(prefix ? 'schedules' : 'items', source)
  return id == null ? key : `notify:${prefix}${id}:${reason}:${day}`
}

export function remapBackup(backup, maps = {}) {
  if (!isPlainObject(maps)) throw new Error('导入映射无效')
  // 主键由调用方写入时分配。当前没有引用任务的外键，tasks 只校验映射值。
  const {
    projects = {}, chats = {}, tasks = {}, schedules = {}, connections = {},
    items = {}, runs = {}, channels = {},
  } = maps
  for (const map of [projects, chats, tasks, schedules, connections, items, runs, channels]) {
    if (!isPlainObject(map) || !Object.values(map).every(positiveInt)) throw new Error('导入映射无效')
  }
  const result = structuredClone(backup)
  const {data} = result
  function rewrite(table, field, map, mode = 'required') {
    // 旧包的 data 可能没有这张表（例如 v0.17 的 bot_items/bot_events），按空数组兼容。
    for (const row of data[table] || []) {
      const old = row[field]
      if (mode !== 'required' && old == null) continue
      if (typeof old !== 'number' && typeof old !== 'string') throw new Error('导入映射无效')
      if (Object.hasOwn(map, old)) row[field] = map[old]
      else if (mode === 'setNull') row[field] = null
      else throw new Error('导入映射无效')
    }
  }
  rewrite('chats', 'project', projects, 'nullable')
  rewrite('tasks', 'project', projects)
  rewrite('model_entries', 'connection', connections)
  for (const table of ['messages', 'chat_grants', 'desktop_grants', 'desktop_off', 'chat_summaries']) {
    rewrite(table, 'chat', chats)
  }
  for (const table of ['bot_config', 'bot_schedules', 'bot_channels', 'bot_runs']) {
    rewrite(table, 'bot', chats)
  }
  // 已删除的关联记录不阻断导入。
  rewrite('chat_summaries', 'source', chats, 'setNull')
  rewrite('bot_runs', 'schedule', schedules, 'setNull')
  rewrite('bot_runs', 'item', items, 'setNull')
  rewrite('bot_runs', 'channel', channels, 'setNull')
  rewrite('tasks', 'chat', chats, 'setNull')
  rewrite('desktop_audit', 'chat', chats, 'setNull')
  // 伙伴入口指向的对话在目标库里可能不存在：置空后由本机重新建立，不阻断导入。
  rewrite('companion_state', 'chat', chats, 'setNull')
  // v0.18 工作项与事件：bot 必须映射；项目/任务按现有先例；父项、运行、通道可因已删除而置空。
  rewrite('bot_items', 'bot', chats)
  rewrite('bot_items', 'project', projects, 'nullable')
  rewrite('bot_items', 'task', tasks, 'setNull')
  rewrite('bot_items', 'parent', items, 'setNull')
  rewrite('bot_items', 'run', runs, 'setNull')
  rewrite('bot_events', 'bot', chats)
  rewrite('bot_events', 'item', items, 'setNull')
  rewrite('bot_events', 'run', runs, 'setNull')
  rewrite('bot_events', 'channel', channels, 'setNull')
  for (const row of data.bot_events || []) {
    if (Object.hasOwn(row, 'dedupe')) row.dedupe = remapNotifyDedupe(row.dedupe, (kind, id) => {
      const map = kind === 'items' ? items : schedules
      return Object.hasOwn(map, id) ? map[id] : null
    })
  }
  return result
}
