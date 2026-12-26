import {test} from 'node:test'
import assert from 'node:assert/strict'
import {
  BACKUP_FORMAT, BACKUP_VERSION, BACKUP_MAX_BYTES, BACKUP_FILE_MAX_BYTES, BACKUP_MAX_FILES,
  BACKUP_TABLES, BACKUP_FILE_ROOTS, backupFileName, normalizeBackupPath, buildBackup,
  parseBackup, analyzeConflicts, remapBackup,
} from './backup.mjs'

const now = Date.parse('2026-01-02T04:05:06.789+08:00')
const file = {path: 'notes/例子.md', content: '甲'}
const encoded = {path: 'memory/sub/a', encoding: 'base64', content: 'YQ=='}
const build = options => buildBackup({data: {}, now, ...options})
const json = fields => JSON.stringify({
  format: 'pharness-backup', version: 1, schemaVersion: 4, data: {}, ...fields,
})
const invalid = {message: '导出包内容无效'}
const invalidFormat = {message: '导出包格式无效'}
const invalidMap = {message: '导入映射无效'}
const tooNew = {message: '导出包版本过高，请升级 Pharness'}
const tooLarge = {message: '导出包文件过大'}

test('导出包常量和 UTC 文件名', () => {
  assert.equal(BACKUP_FORMAT, 'pharness-backup')
  assert.equal(BACKUP_VERSION, 1)
  assert.equal(BACKUP_MAX_BYTES, 200 * 1024 * 1024)
  assert.equal(BACKUP_FILE_MAX_BYTES, 5 * 1024 * 1024)
  assert.equal(BACKUP_MAX_FILES, 5000)
  assert.deepEqual(BACKUP_FILE_ROOTS, ['notes', 'memory'])
  assert.equal(backupFileName(now), 'Pharness-backup-20260101-200506.json')
  assert.equal(backupFileName(0), 'Pharness-backup-19700101-000000.json')
})

test('只接受两个目录下的规范相对路径，保留文件名和内部空格', () => {
  for (const path of ['notes/a', 'memory/分类/a b.md', 'notes/.hidden', 'memory/a..b']) {
    assert.equal(normalizeBackupPath(path), path)
  }
  for (const path of [
    null, 1, '', ' notes/x', 'notes/x ', 'notes', 'memory', 'notes/', 'notes2/a', 'other/a',
    'notes/../x', 'memory/./x', 'notes//x', '/notes/a', 'notes\\a', 'memory/a\\b',
    'D:/notes/x', 'notes/C:/x', 'notes/a:b', 'notes/a./b', 'memory/a /b', 'memory/a.',
    'notes/a\u0000b', 'notes/a\u001fb', 'notes/a\u007fb', 'memory/a\nb',
  ]) {
    assert.throws(() => normalizeBackupPath(path), {message: '导出包文件路径无效'}, JSON.stringify(path))
  }
})

test('构建时只复制指定表并按顺序补空数组，行、嵌套字段和文件与原始数据隔离', () => {
  const data = {tasks: [], projects: [{id: 1, meta: {n: 1}}], pending_jobs: [{}], extra: [{}]}
  const files = [{...file, ignored: true}, {...encoded}]
  const backup = build({data, files, appVersion: 14, includeKeys: true})
  assert.deepEqual(BACKUP_TABLES, [
    'projects', 'chats', 'messages', 'tasks', 'prefs', 'chat_grants', 'desktop_grants',
    'desktop_audit', 'desktop_profile', 'chat_summaries', 'bot_config', 'bot_schedules',
    'bot_channels', 'bot_runs', 'model_connections', 'model_entries', 'kb_items', 'kb_vault',
  ])
  assert.deepEqual(Object.keys(backup.data), BACKUP_TABLES)
  for (const table of BACKUP_TABLES.slice(1)) assert.deepEqual(backup.data[table], [])
  assert.equal(backup.appVersion, '14')
  assert.equal(backup.schemaVersion, 4)
  assert.equal(backup.exportedAt, '2026-01-01T20:05:06.789Z')
  assert.deepEqual(backup.options, {includeKeys: true})
  assert.equal(build({includeKeys: 1}).options.includeKeys, false)
  assert.equal(build().options.includeKeys, false)
  data.projects[0].meta.n++
  data.tasks.push({})
  files[0].content = ''
  assert.deepEqual(backup.data.projects, [{id: 1, meta: {n: 1}}])
  assert.deepEqual(backup.data.tasks, [])
  assert.deepEqual(backup.files, [{...file, encoding: 'utf8'}, encoded])
})

test('构建和解析均拒绝非法数据对象、表和文件列表', () => {
  for (const data of [null, [], 1, {projects: {}}, {prefs: null}]) {
    assert.throws(() => build({data}), invalid)
    assert.throws(() => parseBackup(json({data})), invalid)
  }
  assert.throws(() => buildBackup({}), invalid)
  assert.throws(() => build({data: new Date(now)}), invalid)
  assert.throws(() => build({data: {tasks: undefined}}), invalid)
  for (const files of [null, {}, [null], [{...file, content: 1}], [{...file, encoding: 'hex'}],
    [{...file, encoding: null}], [{path: file.path}]]) {
    assert.throws(() => build({files}), invalid)
    assert.throws(() => parseBackup(json({files})), invalid)
  }
})

test('构建和解析均拒绝路径缺失、越界或重复', () => {
  for (const [files, message] of [
    [[{content: ''}], '导出包文件路径无效'],
    [[{...file, path: 'memory/../x'}], '导出包文件路径无效'],
    [[file, {...encoded, path: file.path}], '导出包文件路径重复'],
  ]) {
    assert.throws(() => build({files}), {message})
    assert.throws(() => parseBackup(json({files})), {message})
  }
})

test('构建时限制文件数和单文件大小，允许等于上限', () => {
  const content = 'a'.repeat(BACKUP_FILE_MAX_BYTES)
  assert.equal(build({files: [{...file, content}]}).files[0].content.length, BACKUP_FILE_MAX_BYTES)
  assert.throws(() => build({files: [{...file, content: content + 'a'}]}), tooLarge)
  const files = Array.from({length: BACKUP_MAX_FILES}, (_, i) => ({path: 'notes/' + i, content: ''}))
  assert.equal(build({files}).files.length, BACKUP_MAX_FILES)
  assert.throws(() => build({files: [...files, file]}), tooLarge)
})

test('完整导出包序列化后可无损解析', () => {
  const backup = build({data: {projects: [{id: 2}]}, files: [file, encoded], includeKeys: true, appVersion: '0.14'})
  assert.deepEqual(parseBackup(JSON.stringify(backup)), backup)
})

test('解析拒绝非文本、损坏 JSON、格式和包版本错误', () => {
  for (const text of [null, {}, '', ' ', '{', 'null', '[]', '2', json({format: 'other'})]) {
    assert.throws(() => parseBackup(text), invalidFormat)
  }
  for (const version of [undefined, 0, -1, 1.5, '1']) {
    assert.throws(() => parseBackup(json({version})), invalidFormat)
  }
  assert.throws(() => parseBackup(json({version: 2})), tooNew)
})

test('解析检查数据库版本、表行和缺失的 data', () => {
  for (const schemaVersion of [undefined, null, 0, -1, 2.5, '4']) {
    assert.throws(() => parseBackup(json({schemaVersion})), invalid)
  }
  assert.throws(() => parseBackup(json({schemaVersion: 5})), tooNew)
  assert.throws(() => parseBackup(json(), {maxSchemaVersion: 3}), tooNew)
  assert.equal(parseBackup(json({schemaVersion: 5}), {maxSchemaVersion: 5}).schemaVersion, 5)
  assert.throws(() => parseBackup(json({data: undefined})), invalid)
  for (const row of [null, [], 0, 'text']) {
    assert.throws(() => parseBackup(json({data: {messages: [row]}})), invalid)
  }
})

test('解析丢弃未知字段、未知表和文件元数据，规范化可选字段', () => {
  const expected = {...build(), exportedAt: ''}
  assert.deepEqual(parseBackup(json()), expected)
  for (const options of [null, 1, [], {includeKeys: 'true', other: true}]) {
    const text = json({appVersion: 14, exportedAt: now, options, extra: 1,
      data: {extra: 0, pending_jobs: [{}]}, files: [{...file, ignored: true}]})
    assert.deepEqual(parseBackup(text), {...expected, files: [{...file, encoding: 'utf8'}]})
  }
})

test('解析按 UTF-8 字节限制整包和单文件，按解码长度限制 base64，限制文件个数', () => {
  const text = json({files: [file, encoded]})
  const bytes = Buffer.byteLength(text, 'utf8')
  assert.ok(bytes > text.length)
  assert.throws(() => parseBackup(text, {maxBytes: bytes - 1}), {message: '导出包过大'})
  assert.throws(() => parseBackup(text, {maxFileBytes: 2}), tooLarge)
  assert.throws(() => parseBackup(text, {maxFiles: 1}), tooLarge)
  assert.equal(parseBackup(text, {maxBytes: bytes, maxFileBytes: 3, maxFiles: 2}).files.length, 2)
  const binary = json({files: [{...encoded, content: 'YQ==\n'}]})
  assert.equal(parseBackup(binary, {maxFileBytes: 1}).files[0].content, 'YQ==\n')
  assert.throws(() => parseBackup(binary, {maxFileBytes: 0}), tooLarge)
})

const incoming = build({
  data: {
    projects: [{path: '/b', name: 'B'}, {path: '/a', name: 'A'}],
    chats: [{id: 3}, {id: 1}],
    model_connections: [{id: 1, base: 'x'}, {id: 2, base: 'y'}],
    model_entries: [{connection: 1, name: 'M'}, {connection: 2, name: 'M'}],
  },
  files: [file, encoded],
})

test('空库没有冲突，各类计数为零', () => {
  assert.deepEqual(analyzeConflicts({backup: incoming, current: {}}), {
    conflicts: [], missingPaths: [], counts: {projects: 0, chats: 0, connections: 0, entries: 0, files: 0},
  })
})

test('冲突按类别和导入顺序输出，现有行顺序和连接 ID 可不同', () => {
  const current = {
    projects: [{path: '/a'}, {path: '/c'}, {path: '/b'}],
    chats: [{id: 1}, {id: 2}, {id: 3}],
    connections: [{id: 9, base: 'y'}, {id: 8, base: 'x'}, {id: 7, base: 'z'}],
    entries: [{connection: 9, name: 'M'}, {connection: 8, name: 'M'}, {connection: 7, name: 'M'}],
    files: [encoded.path, 'notes/other', file.path],
  }
  assert.deepEqual(analyzeConflicts({backup: incoming, current}), {
    conflicts: [
      {kind: 'project', key: '/b'}, {kind: 'project', key: '/a'},
      {kind: 'connection', key: 'x'}, {kind: 'connection', key: 'y'},
      {kind: 'entry', key: 'x / M'}, {kind: 'entry', key: 'y / M'},
      {kind: 'chat', key: '3'}, {kind: 'chat', key: '1'},
      {kind: 'file', key: file.path}, {kind: 'file', key: encoded.path},
    ],
    missingPaths: [], counts: {projects: 2, chats: 2, connections: 2, entries: 2, files: 2},
  })
})

test('同名模型必须同时匹配连接地址，不能用两库间的 ID 或其他连接的名称判断', () => {
  const current = {
    connections: [{id: 1, base: 'z'}, {id: 3, base: 'x'}],
    entries: [{connection: 1, name: 'M'}, {connection: 3, name: 'other'}],
  }
  assert.deepEqual(analyzeConflicts({backup: incoming, current}).conflicts, [{kind: 'connection', key: 'x'}])
})

test('缺失项目按路径去重并保留首次出现的名称和顺序', () => {
  const projects = [...incoming.data.projects, {path: '/b', name: 'B2'}, {path: '/ok', name: 'OK'}]
  const backup = build({data: {projects}})
  const result = analyzeConflicts({backup, exists: path => path === '/ok'})
  assert.deepEqual(result.missingPaths, incoming.data.projects)
})

const original = build({
  data: {
    projects: [{id: 1}],
    chats: [{id: 2, project: 1}, {id: 3, project: null}, {id: 4}],
    messages: [{id: 1, chat: 2}],
    tasks: [{id: 5, project: 1, chat: 2}],
    prefs: [{id: 1, active: 1}],
    chat_grants: [{chat: 2, path: '/p'}],
    desktop_grants: [{chat: 2}],
    desktop_audit: [{id: 1, chat: 2}],
    desktop_profile: [{name: 'profile', value: {nested: true}}],
    chat_summaries: [{chat: 2, source: 3}],
    bot_config: [{bot: 3}],
    bot_schedules: [{id: 6, bot: 3}],
    bot_channels: [{id: 7, bot: 3}],
    bot_runs: [{id: 8, bot: 3, schedule: 6}],
    model_connections: [{id: 9, base: 'x'}],
    model_entries: [{id: 10, connection: 9}],
  },
  files: [file],
})
const maps = {projects: {1: 11}, chats: {'2': 12, 3: 13}, tasks: {5: 15}, schedules: {6: 16}, connections: {9: 19}}

test('重映射全部外键，保留主键、独立对话和其他字段，不改变原包', () => {
  const before = structuredClone(original)
  const remapped = remapBackup(original, maps)
  assert.deepEqual(remapped, {...before, data: {
    ...before.data,
    chats: [{id: 2, project: 11}, {id: 3, project: null}, {id: 4}],
    messages: [{id: 1, chat: 12}],
    tasks: [{id: 5, project: 11, chat: 12}],
    chat_grants: [{chat: 12, path: '/p'}],
    desktop_grants: [{chat: 12}],
    desktop_audit: [{id: 1, chat: 12}],
    chat_summaries: [{chat: 12, source: 13}],
    bot_config: [{bot: 13}],
    bot_schedules: [{id: 6, bot: 13}],
    bot_channels: [{id: 7, bot: 13}],
    bot_runs: [{id: 8, bot: 13, schedule: 16}],
    model_entries: [{id: 10, connection: 19}],
  }})
  remapped.data.desktop_profile[0].value.nested = false
  remapped.files[0].content = ''
  assert.deepEqual(original, before)
})

test('每个必需外键都拒绝缺失映射', () => {
  for (const [table, field] of [
    ['chats', 'project'], ['tasks', 'project'], ['messages', 'chat'], ['chat_grants', 'chat'],
    ['desktop_grants', 'chat'], ['chat_summaries', 'chat'], ['bot_config', 'bot'],
    ['bot_schedules', 'bot'], ['bot_channels', 'bot'], ['bot_runs', 'bot'], ['model_entries', 'connection'],
  ]) {
    const backup = structuredClone(original)
    backup.data[table][0][field] = 999
    assert.throws(() => remapBackup(backup, maps), invalidMap, table + '.' + field)
  }
  for (const chat of ['constructor', null, [2], {toString: null}]) {
    assert.throws(() => remapBackup(build({data: {messages: [{chat}]}}), maps), invalidMap)
  }
})

test('可删除的关联缺失时置空，保留已有空值和历史记录', () => {
  const backup = build({data: {
    chat_summaries: [{chat: 2, source: 999}],
    bot_runs: [{bot: 3, schedule: 999}],
    tasks: [{project: 1, chat: 999}, {project: 1, chat: null}],
    desktop_audit: [{chat: 999}, {chat: null}],
  }})
  const {data} = remapBackup(backup, {projects: maps.projects, chats: maps.chats})
  assert.deepEqual(data.chat_summaries, [{chat: 12, source: null}])
  assert.deepEqual(data.bot_runs, [{bot: 13, schedule: null}])
  assert.deepEqual(data.tasks, [{project: 11, chat: null}, {project: 11, chat: null}])
  assert.deepEqual(data.desktop_audit, [{chat: null}, {chat: null}])
})

test('映射值必须是正整数，含可空外键和预留的任务映射', () => {
  for (const value of [0, -1, 1.5, '1', null, undefined, NaN, Infinity]) {
    assert.throws(() => remapBackup(original, {...maps, chats: {2: value, 3: 13}}), invalidMap)
    assert.throws(() => remapBackup(original, {...maps, schedules: {6: value}}), invalidMap)
    assert.throws(() => remapBackup(original, {...maps, tasks: {5: value}}), invalidMap)
  }
})
