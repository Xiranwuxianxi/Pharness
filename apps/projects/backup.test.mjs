import {test} from 'node:test'
import assert from 'node:assert/strict'
import {DatabaseSync} from 'node:sqlite'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {
  BACKUP_FORMAT, BACKUP_VERSION, BACKUP_MAX_BYTES, BACKUP_FILE_MAX_BYTES, BACKUP_MAX_FILES,
  BACKUP_TABLES, BACKUP_FILE_ROOTS, backupFileName, normalizeBackupPath, buildBackup,
  parseBackup, analyzeConflicts, remapBackup,
} from './backup.mjs'
import {openStore,dispatchHash} from './store.mjs'
import {classify,QUOTA_REASONS} from './classify.mjs'

const now = Date.parse('2026-01-02T04:05:06.789+08:00')
const file = {path: 'notes/例子.md', content: '甲'}
const encoded = {path: 'memory/sub/a', encoding: 'base64', content: 'YQ=='}
const build = options => buildBackup({data: {}, now, ...options})
const json = fields => JSON.stringify({
  format: 'pharness-backup', version: 1, schemaVersion: 4, data: {}, ...fields,
})
const invalid = {message: '导出包内容无效'}

test('M2 backup remaps dispatch roots and charges, clears in-flight attempts and all approval claims',()=>{
 const source=openStore(':memory:'),target=openStore(':memory:')
 try{
   const bot=source.bots.create({name:'Source'}).id,root=source.bots.createItem({bot,title:'Root'})
   const child=source.bots.createItem({bot,parent:root.id,title:'Child'})
   const pkg={title:'Child',brief:'Inspect',materials:[],scene:'ask',isolation:'minimal',root:root.id,depth:1,attempt:3}
   const d={package:pkg,seat:'alpha',scene:'ask',isolation:'minimal',root:root.id,depth:1,attempt:3,state:'dispatched'};d.packageHash=dispatchHash(d)
   source.bots.updateItem(child.id,{dispatch:d,status:'working',review:{dispatchEvidence:'old output'},question:{approved:true}})
   source.bots.addEvent({bot,item:child.id,type:'dispatch.start',data:{root:root.id,charge:1},created:Date.now()})
   const existing=target.bots.create({name:'Existing'}).id
   target.bots.createItem({bot:existing,title:'Keep ids occupied'})
   const backup=parseBackup(JSON.stringify(buildBackup({data:source.exportTables()})))
   target.importTables({data:backup.data})
   const importedBot=target.bots.listSummary().find(b=>b.name==='Source').id
   const imported=target.bots.items(importedBot),r=imported.find(i=>i.title==='Root'),c=imported.find(i=>i.title==='Child')
   assert.notEqual(r.id,root.id);assert.equal(c.parent,r.id)
   assert.equal(c.dispatch.root,r.id);assert.equal(c.dispatch.package.root,r.id)
   assert.equal(c.dispatch.state,'planned');assert.equal(c.dispatch.attempt,0);assert.equal(c.dispatch.package.attempt,1)
   assert.equal(c.dispatch.packageHash,dispatchHash(c.dispatch));assert.notEqual(c.dispatch.packageHash,d.packageHash)
   assert.equal(c.status,'planned');assert.equal(c.paused,1);assert.equal(c.run,null);assert.equal(c.review,null);assert.equal(c.question,null)
   assert.equal(target.bots.dispatchUsed(r.id,Date.now()-86400000),1)
 }finally{source.close();target.close()}
})

test('M1 quota ledger roundtrips with prefs, but import replaces all quota claims with unknown',()=>{
 const source=openStore(':memory:'),target=openStore(':memory:')
 try{
   source.quota.noteResult('seat',classify({text:'quota exceeded resets in 5s',exitCode:1,now:1000}),[],1000)
   const backup=parseBackup(JSON.stringify(buildBackup({data:source.exportTables()})))
   const saved=JSON.parse(backup.data.prefs[0].quota_ledger).seat
   assert.equal(saved.exhausted,true);assert.equal(saved.resetAt,6000)
   const before=Date.now()
   target.importTables({data:backup.data})
   const q=target.quota.ledger().seat
   assert.deepEqual({kind:q.kind,exhausted:q.exhausted,resetAt:q.resetAt,confidence:q.confidence},
     {kind:'unknown',exhausted:false,resetAt:null,confidence:'none'})
   assert.equal(q.reason,QUOTA_REASONS.imported);assert.ok(q.updated>=before)
   assert.equal(q.cooldownUntil,q.updated+30000)
   assert.equal(target.quota.status('seat',[],q.cooldownUntil).probe,true)
 }finally{source.close();target.close()}
})

test('M1 old backups lacking quota_ledger remain compatible and nullable',()=>{
 const source=openStore(':memory:'),target=openStore(':memory:')
 try{
   source.quota.retry('seat')
   const backup=source.exportTables()
   delete backup.prefs[0].quota_ledger
   target.importTables({data:backup})
   assert.deepEqual(target.quota.ledger(),{})
   assert.equal(target.exportTables().prefs[0].quota_ledger,null)
 }finally{source.close();target.close()}
})

test('M1 invalid or oversized imported ledgers roll back all imported prefs',()=>{
 for(const raw of ['{broken','[]',JSON.stringify(Object.fromEntries(Array.from({length:65},(_,i)=>['seat'+i,{}]))),
   JSON.stringify({seat:{reason:'x'.repeat(65536)}})]){
   const source=openStore(':memory:'),target=openStore(':memory:')
   try{
     source.quota.retry('seat')
     const data=source.exportTables()
     data.prefs[0].quota_ledger=raw
     assert.throws(()=>target.importTables({data}),/超过上限/)
     assert.deepEqual(target.quota.ledger(),{})
   }finally{source.close();target.close()}
 }
})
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
    'projects', 'chats', 'messages', 'message_images', 'tasks', 'prefs', 'chat_grants', 'desktop_grants',
    'desktop_audit', 'desktop_profile', 'chat_summaries', 'bot_config', 'bot_schedules',
    'bot_channels', 'bot_runs', 'model_connections', 'model_entries', 'kb_items', 'kb_vault',
    'bot_items', 'bot_events', 'mcp_servers', 'skill_state', 'companion_state', 'companion_index', 'companion_reports', 'permanent_jobs', 'desktop_off',
    'group_chats', 'group_members', 'group_messages', 'harness_runs', 'harness_events', 'run_todos', 'permanent_events',
  ])
  // 长期伙伴入口指向的对话没有映射时置空，索引与报告没有外键，原样保留。
  const remapped = remapBackup({data: {companion_state: [{id: 1, chat: 7, created: 1, updated: 1}]}}, {chats: {7: 9}})
  assert.equal(remapped.data.companion_state[0].chat, 9)
  assert.equal(remapBackup({data: {companion_state: [{id: 1, chat: 7, created: 1, updated: 1}]}}, {chats: {}}).data.companion_state[0].chat, null)
  // 任务清单跟着运行记录一起备份，导入后还能对上原来的对话。
  assert.equal(BACKUP_TABLES.includes('run_todos'), true)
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

test('v0.18 工作项与事件重映射 bot/item/run/channel/project/task，旧包缺表可重映射', () => {
  const backup = build({data: {
    projects: [{id: 1}],
    chats: [{id: 2}],
    tasks: [{id: 3, project: 1}],
    bot_schedules: [{id: 4, bot: 2}],
    bot_channels: [{id: 5, bot: 2}],
    bot_runs: [{id: 6, bot: 2, schedule: 4, item: 7, channel: 5}],
    bot_items: [
      {id: 7, bot: 2, project: 1, task: 3, parent: null, run: 6},
      {id: 8, bot: 2, project: null, task: null, parent: 7, run: null},
    ],
    bot_events: [{id: 9, bot: 2, item: 7, run: 6, channel: 5, dedupe: 'k'}],
  }})
  const newMaps = {
    projects: {1: 11}, chats: {2: 12}, tasks: {3: 13}, schedules: {4: 14},
    items: {7: 17, 8: 18}, runs: {6: 16}, channels: {5: 15},
  }
  const {data} = remapBackup(backup, newMaps)
  assert.deepEqual(data.bot_runs, [{id: 6, bot: 12, schedule: 14, item: 17, channel: 15}])
  assert.deepEqual(data.bot_items, [
    {id: 7, bot: 12, project: 11, task: 13, parent: null, run: 16},
    {id: 8, bot: 12, project: null, task: null, parent: 17, run: null},
  ])
  assert.deepEqual(data.bot_events, [{id: 9, bot: 12, item: 17, run: 16, channel: 15, dedupe: 'k'}])

  // 可空引用在映射缺失时置空；必填的 bot 仍必须映射。
  const loose = remapBackup(backup, {projects: {1: 11}, chats: {2: 12}}).data
  assert.deepEqual(loose.bot_runs[0], {id: 6, bot: 12, schedule: null, item: null, channel: null})
  assert.deepEqual(loose.bot_items.map(row => [row.project, row.task, row.parent, row.run]),
    [[11, null, null, null], [null, null, null, null]])
  assert.deepEqual(loose.bot_events[0], {id: 9, bot: 12, item: null, run: null, channel: null, dedupe: 'k'})

  const missingBot = structuredClone(backup)
  missingBot.data.bot_items[0].bot = 999
  assert.throws(() => remapBackup(missingBot, newMaps), invalidMap)
  const missingEventBot = structuredClone(backup)
  missingEventBot.data.bot_events[0].bot = 999
  assert.throws(() => remapBackup(missingEventBot, newMaps), invalidMap)

  // 旧包完全没有两张新表时不抛错，也不凭空生成行。
  const old = parseBackup(json({data: {projects: []}}))
  assert.deepEqual(old.data.bot_items, [])
  assert.deepEqual(old.data.bot_events, [])
  assert.deepEqual(remapBackup(old, {}).data.bot_items, [])
  assert.deepEqual(remapBackup(old, {}).data.bot_events, [])
})

test('notify dedupe remaps item and schedule IDs while preserving opaque keys and missing mappings', () => {
  const keys = [
    'notify:7:run.failed:2026-12-27', 'notify:s4:breaker:2026-12-27',
    'notify:999:run.failed:2026-12-27', 'notify:s999:breaker:2026-12-27',
    'opaque-key', 'notify:7:run.failed:not-a-day', 'notify:7:extra:reason:2026-12-27',
    'notify:0:run.failed:2026-12-27', 'notify:7:run.failed:2026-12-27\n', '', null,
  ]
  const backup = build({data: {bot_events: [...keys.map(dedupe => ({bot: 2, dedupe})), {bot: 2}]}})
  const before = structuredClone(backup)
  const result = remapBackup(backup, {chats: {2: 12}, items: {7: 17}, schedules: {4: 14}})
  assert.deepEqual(result.data.bot_events.map(row => row.dedupe), [
    'notify:17:run.failed:2026-12-27', 'notify:s14:breaker:2026-12-27', ...keys.slice(2), undefined,
  ])
  assert.equal(Object.hasOwn(result.data.bot_events.at(-1), 'dedupe'), false)
  assert.deepEqual(backup, before)
})

function tempRoot(t, prefix = 'pharness-v018-') {
  const root = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(root, {recursive: true, force: true}))
  return root
}

test('v0.18 新表与新可空列幂等迁移，user_version 保持 4', t => {
  const root = tempRoot(t)
  const file = join(root, 'store.sqlite')
  let store = openStore(file)
  const bot = store.bots.create({name: 'Legacy'}).id
  store.close()

  const db = new DatabaseSync(file)
  try {
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 4)
    db.exec('DROP TABLE bot_events; DROP TABLE bot_items')
    for (const column of ['item', 'review']) db.exec('ALTER TABLE bot_runs DROP COLUMN ' + column)
    for (const column of ['rules', 'watch', 'watch_dismissed']) db.exec('ALTER TABLE bot_config DROP COLUMN ' + column)
  } finally {
    db.close()
  }

  store = openStore(file)
  try {
    const check = new DatabaseSync(file)
    let version, tables, runColumns, configColumns
    try {
      version = check.prepare('PRAGMA user_version').get().user_version
      tables = check.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('bot_items','bot_events') ORDER BY name").all().map(x => x.name)
      runColumns = check.prepare('PRAGMA table_info(bot_runs)').all().map(x => x.name)
      configColumns = check.prepare('PRAGMA table_info(bot_config)').all().map(x => x.name)
    } finally {
      check.close()
    }
    assert.equal(version, 4)
    assert.deepEqual(tables, ['bot_events', 'bot_items'])
    for (const column of ['item', 'review']) assert.ok(runColumns.includes(column), column)
    for (const column of ['rules', 'watch', 'watch_dismissed']) assert.ok(configColumns.includes(column), column)
    assert.equal(store.bots.get(bot).name, 'Legacy')
    assert.equal(store.bots.createItem({bot, title: 'After migration'}).status, 'planned')
  } finally {
    store.close()
  }
  // 再次启动不会因为重复补列/建表失败。
  store = openStore(file)
  try {
    assert.equal(store.bots.items(bot).length, 1)
  } finally {
    store.close()
  }
})

test('工作项默认值、上限、状态排序与 JSON 字段更新', () => {
  const store = openStore(':memory:')
  try {
    const bot = store.bots.create({name: 'B'}).id
    const other = store.bots.create({name: 'C'}).id
    assert.throws(() => store.bots.createItem({bot, title: ''}), /工作项标题/)
    assert.throws(() => store.bots.createItem({bot, title: 'x'.repeat(201)}), /工作项标题/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', note: 'x'.repeat(4001)}), /备注/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', done_means: 'x'.repeat(2001)}), /完成标准/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', kind: 'other'}), /类型/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', checks: [1, 2, 3, 4, 5, 6]}), /5 条/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', checks: {}}), /数组/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', budget: []}), /预算/)
    assert.throws(() => store.bots.createItem({bot, title: 'ok', origin: ''}), /来源/)
    const foreignParent = store.bots.createItem({bot: other, title: 'Other'})
    assert.throws(() => store.bots.createItem({bot, title: 'ok', parent: foreignParent.id}), /父工作项/)

    const planned = store.bots.createItem({bot, title: '  Planned  ', note: 'note', done_means: 'done'})
    assert.deepEqual(
      [planned.bot, planned.kind, planned.title, planned.note, planned.status, planned.origin, planned.done_means,
        planned.checks, planned.budget, planned.review, planned.question, planned.chain, planned.stall, planned.paused,
        planned.run, planned.closed, planned.close_note],
      [bot, 'task', 'Planned', 'note', 'planned', 'user', 'done', [], {}, null, null, 0, 0, 0, null, null, ''])
    const goal = store.bots.createItem({bot, title: 'Goal', kind: 'goal',
      checks: [{name: 'a'}, {name: 'b'}], budget: {tokens: 5}})
    assert.deepEqual(goal.checks, [{name: 'a'}, {name: 'b'}])
    assert.deepEqual(goal.budget, {tokens: 5})

    const working = store.bots.createItem({bot, title: 'Working'})
    store.bots.updateItem(working.id, {status: 'working'})
    const needs = store.bots.createItem({bot, title: 'Needs'})
    store.bots.updateItem(needs.id, {status: 'needs_you'})
    const waiting = store.bots.createItem({bot, title: 'Waiting'})
    store.bots.updateItem(waiting.id, {status: 'waiting'})
    const done = store.bots.createItem({bot, title: 'Done'})
    store.bots.updateItem(done.id, {status: 'done'})
    const canceled = store.bots.createItem({bot, title: 'Canceled'})
    store.bots.updateItem(canceled.id, {status: 'canceled'})
    assert.deepEqual(store.bots.items(bot).map(row => row.status),
      ['needs_you', 'working', 'planned', 'planned', 'waiting', 'done', 'canceled'])
    assert.deepEqual(store.bots.items(other).map(row => row.id), [foreignParent.id])

    const updated = store.bots.updateItem(planned.id, {
      title: ' Renamed ', note: 'n2', status: 'done', done_means: 'd2',
      checks: ['one'], budget: {tokens: 7}, review: {ok: true}, question: null,
      chain: 2, stall: 1, paused: true, run: null, closed: 123, close_note: 'closed',
      parent: goal.id, project: null, task: null, origin: 'ignored',
    })
    assert.deepEqual(
      [updated.title, updated.note, updated.status, updated.done_means, updated.checks, updated.budget,
        updated.review, updated.question, updated.chain, updated.stall, updated.paused, updated.run,
        updated.closed, updated.close_note, updated.parent, updated.project, updated.task, updated.origin],
      ['Renamed', 'n2', 'done', 'd2', ['one'], {tokens: 7}, {ok: true}, null, 2, 1, 1, null,
        123, 'closed', goal.id, null, null, 'user'])
    assert.throws(() => store.bots.updateItem(planned.id, {status: 'nope'}), /状态/)
    assert.throws(() => store.bots.updateItem(planned.id, {checks: [1, 2, 3, 4, 5, 6]}), /5 条/)
    assert.throws(() => store.bots.updateItem(planned.id, {chain: -1}), /链路/)
    assert.throws(() => store.bots.updateItem(planned.id, {close_note: 'x'.repeat(2001)}), /关闭说明/)
    assert.throws(() => store.bots.updateItem(999, {title: 'x'}), /工作项不存在/)
    assert.equal(store.bots.item(999), null)
  } finally {
    store.close()
  }
})

test('事件去重、按工作项过滤、每 Bot 最近 1000 条裁剪与坏 JSON 兜底', t => {
  const root = tempRoot(t)
  const file = join(root, 'events.sqlite')
  const store = openStore(file)
  const bot = store.bots.create({name: 'B'}).id
  const other = store.bots.create({name: 'C'}).id
  const item = store.bots.createItem({bot, title: 'I'})
  const first = store.bots.addEvent({bot, item: item.id, type: 'item.status', actor: 'bot',
    data: {from: 'planned', to: 'working'}, dedupe: 'one'})
  assert.ok(first && first.id)
  assert.deepEqual(first.data, {from: 'planned', to: 'working'})
  assert.equal(store.bots.addEvent({bot, item: item.id, type: 'item.status', dedupe: 'one'}), false)
  assert.ok(store.bots.addEvent({bot: other, type: 'item.status', dedupe: 'one'}))
  assert.equal(store.bots.events(bot).length, 1)
  assert.equal(store.bots.events(bot, {item: item.id}).length, 1)
  assert.equal(store.bots.events(bot, {item: 999}).length, 0)
  for (let i = 0; i < 1004; i++) {
    store.bots.addEvent({bot, type: 'tick', data: {i}, dedupe: 'e' + i})
  }
  const latest = store.bots.events(bot, {limit: 1000})
  assert.equal(latest.length, 1000)
  assert.deepEqual(latest[0].data, {i: 1003})
  assert.throws(() => store.bots.addEvent({bot, type: ''}), /事件类型/)
  assert.throws(() => store.bots.addEvent({bot, type: 'x', data: '{'}), /事件数据/)
  store.close()

  let db = new DatabaseSync(file)
  let lastId
  try {
    assert.equal(db.prepare('SELECT count(*) AS n FROM bot_events WHERE bot=?').get(bot).n, 1000)
    lastId = db.prepare('SELECT max(id) AS id FROM bot_events WHERE bot=?').get(bot).id
  } finally {
    db.close()
  }
  db = new DatabaseSync(file)
  try {
    db.prepare("UPDATE bot_events SET data='{' WHERE id=?").run(lastId)
  } finally {
    db.close()
  }
  const reopened = openStore(file)
  try {
    assert.deepEqual(reopened.bots.events(bot).find(row => row.id === lastId).data, {})
  } finally {
    reopened.close()
  }
})

test('bot_config 的 rules/watch/watch_dismissed 读写与 botState 不泄露新列', () => {
  const store = openStore(':memory:')
  try {
    const bot = store.bots.create({name: 'B'}).id
    const empty = store.bots.getBotConfig(bot)
    assert.deepEqual([empty.rules, empty.watch, empty.watch_dismissed], [[], {}, {}])
    const saved = store.bots.setBotConfigFields(bot, {
      rules: [{id: 'rule', when: 'daily'}],
      watch: {paths: ['src'], dismiss: true},
      watch_dismissed: {key: 123},
    })
    assert.deepEqual(saved.rules, [{id: 'rule', when: 'daily'}])
    assert.deepEqual(saved.watch, {paths: ['src'], dismiss: true})
    assert.deepEqual(saved.watch_dismissed, {key: 123})
    // 现有列表/详情读取保持原有形状，不把新列带进 botState。
    for (const row of [store.bots.get(bot), ...store.bots.list()]) {
      assert.equal(Object.hasOwn(row, 'rules'), false)
      assert.equal(Object.hasOwn(row, 'watch'), false)
      assert.equal(Object.hasOwn(row, 'watch_dismissed'), false)
    }
    assert.throws(() => store.bots.getBotConfig(999), /Bot 不存在/)
    assert.throws(() => store.bots.setBotConfigFields(999, {rules: []}), /Bot 不存在/)
  } finally {
    store.close()
  }
})

test('itemRunsSince 按工作项和 started 统计，运行行返回 item/review', () => {
  const store = openStore(':memory:')
  try {
    const bot = store.bots.create({name: 'B'}).id
    const item = store.bots.createItem({bot, title: 'I'})
    const first = store.bots.startRun({bot, kind: 'manual', status: 'done', started: 100, ended: 101,
      item: item.id, review: 'first'})
    const second = store.bots.startRun({bot, kind: 'manual', status: 'running', started: 200, item: item.id})
    store.bots.startRun({bot, kind: 'manual', status: 'done', started: 200})
    assert.equal(store.bots.itemRunsSince(item.id, 150), 1)
    assert.equal(store.bots.itemRunsSince(item.id, 0), 2)
    assert.equal(store.bots.itemRunsSince(999, 0), 0)
    assert.equal(store.bots.itemRunsSince(null, 0), 0)
    assert.deepEqual([store.bots.run(first.id).item, store.bots.run(first.id).review], [item.id, 'first'])
    store.bots.finishRun(second.id, {status: 'done', ended: 201, review: 'second'})
    assert.deepEqual([store.bots.run(second.id).item, store.bots.run(second.id).review], [item.id, 'second'])
  } finally {
    store.close()
  }
})

test('新表导出导入往返、导入清理在途工作项并兼容旧包/坏 JSON', () => {
  const source = openStore(':memory:')
  const bot = source.bots.create({name: 'B'}).id
  const working = source.bots.createItem({bot, title: 'Working',
    checks: [{name: 'a'}], budget: {tokens: 3}})
  source.bots.updateItem(working.id, {status: 'working', chain: 2, stall: 3})
  const done = source.bots.createItem({bot, title: 'Done'})
  source.bots.updateItem(done.id, {status: 'done', closed: 42, close_note: 'ok'})
  const workRun = source.bots.startRun({bot, kind: 'manual', status: 'done', started: 10, ended: 11,
    item: working.id, review: 'review'})
  source.bots.updateItem(working.id, {run: workRun.id})
  const doneRun = source.bots.startRun({bot, kind: 'manual', status: 'done', started: 20, ended: 21, item: done.id})
  source.bots.updateItem(done.id, {run: doneRun.id})
  source.bots.addEvent({bot, item: working.id, run: workRun.id, type: 'item.status', actor: 'bot',
    data: {from: 'planned', to: 'working'}, dedupe: 'evt'})
  const data = structuredClone(source.exportTables())
  source.close()

  assert.deepEqual(Object.keys(data), BACKUP_TABLES)
  assert.equal(data.bot_items.length, 2)
  assert.equal(data.bot_events.length, 1)
  const target = openStore(':memory:')
  try {
    const result = target.importTables({data})
    assert.equal(result.imported.bot_items, 2)
    assert.equal(result.imported.bot_events, 1)
    assert.equal(result.imported.bot_runs, 2)
    const targetBot = target.bots.list()[0].id
    assert.equal(targetBot, bot)
    const importedWorking = target.bots.item(working.id)
    assert.deepEqual(
      [importedWorking.status, importedWorking.paused, importedWorking.chain, importedWorking.stall, importedWorking.run],
      ['planned', 1, 0, 0, null])
    assert.deepEqual([importedWorking.title, importedWorking.checks, importedWorking.budget],
      ['Working', [{name: 'a'}], {tokens: 3}])
    const importedDone = target.bots.item(done.id)
    assert.deepEqual([importedDone.status, importedDone.run, importedDone.closed, importedDone.close_note],
      ['done', doneRun.id, 42, 'ok'])
    assert.deepEqual([target.bots.run(workRun.id).item, target.bots.run(workRun.id).review], [working.id, 'review'])
    assert.equal(target.bots.run(doneRun.id).item, done.id)
    assert.deepEqual(target.bots.events(bot, {item: working.id})[0].data, {from: 'planned', to: 'working'})
    assert.equal(target.bots.events(bot, {item: working.id})[0].run, workRun.id)
  } finally {
    target.close()
  }

  // v0.17 旧包没有两张新表，也没有新列：按空数组/缺列导入，不阻断其余数据。
  const old = structuredClone(data)
  delete old.bot_items
  delete old.bot_events
  for (const row of old.bot_runs) {
    delete row.item
    delete row.review
  }
  for (const row of old.bot_config) {
    delete row.rules
    delete row.watch
    delete row.watch_dismissed
  }
  const oldTarget = openStore(':memory:')
  try {
    assert.doesNotThrow(() => oldTarget.importTables({data: old}))
    assert.deepEqual(oldTarget.bots.items(bot), [])
    assert.deepEqual(oldTarget.bots.events(bot), [])
    assert.equal(oldTarget.bots.run(doneRun.id).item, null)
    assert.equal(oldTarget.bots.run(doneRun.id).review, null)
  } finally {
    oldTarget.close()
  }

  // 导入包里的坏 JSON 不阻断导入，读取时按默认值回退。
  const bad = structuredClone(data)
  bad.bot_items = [{id: 77, bot, title: 'Bad', status: 'planned', checks: 'not json',
    budget: '{', review: '{', question: 'nope', created: 1, updated: 2}]
  bad.bot_events = [{id: 78, bot, item: 77, type: 'tick', data: '{', created: 1}]
  const badTarget = openStore(':memory:')
  try {
    badTarget.importTables({data: bad})
    const row = badTarget.bots.item(77)
    assert.deepEqual([row.checks, row.budget, row.review, row.question], [[], {}, null, null])
    assert.deepEqual(badTarget.bots.events(bot)[0].data, {})
  } finally {
    badTarget.close()
  }
})

test('非空库导入时新表引用按目标编号重映射，父项/运行/事件保持一致', () => {
  const source = openStore(':memory:')
  const bot = source.bots.create({name: 'Imported'}).id
  const parent = source.bots.createItem({bot, title: 'Parent'})
  const child = source.bots.createItem({bot, title: 'Child', parent: parent.id})
  const run = source.bots.startRun({bot, kind: 'manual', status: 'done', started: 1, ended: 2, item: child.id})
  source.bots.addEvent({bot, item: child.id, run: run.id, type: 'tick', data: {ok: true}, dedupe: 'd'})
  const data = structuredClone(source.exportTables())
  source.close()

  const target = openStore(':memory:')
  try {
    const localBot = target.bots.create({name: 'Local'}).id
    const localItem = target.bots.createItem({bot: localBot, title: 'Local item'})
    target.importTables({data})
    const imported = target.bots.list().find(row => row.name === 'Imported')
    assert.ok(imported)
    assert.notEqual(imported.id, bot)
    const items = target.bots.items(imported.id)
    const childRow = items.find(row => row.title === 'Child')
    const parentRow = items.find(row => row.title === 'Parent')
    assert.ok(childRow && parentRow)
    assert.notEqual(childRow.id, child.id)
    assert.equal(childRow.parent, parentRow.id)
    const importedRun = target.bots.runs(imported.id)[0]
    assert.equal(importedRun.item, childRow.id)
    const event = target.bots.events(imported.id)[0]
    assert.deepEqual([event.item, event.run, event.data], [childRow.id, importedRun.id, {ok: true}])
    assert.equal(target.bots.items(localBot)[0].id, localItem.id)
  } finally {
    target.close()
  }
})
