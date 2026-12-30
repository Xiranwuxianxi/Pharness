import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {openStore,processStartMs} from './store.mjs'
import {service} from './service.mjs'
import {ask,flaggedAnswer,prepare,realWorkspace,promptWithContext} from './cast.mjs'

// 临时根目录必须先规范化（macOS /var 符号链接、Windows 8.3 短名），
// 否则 store.mjs 规范化后的目录与测试里的原始路径比较失败；可用 PH_TEST_TMP 覆盖。
const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())

test('chat actions and archived preview stay scoped and do not change the selected project', t=>{
 const {call,state,a,b,reopen}=fixture(t)
 const project=call('add',{path:a}),other=call('add',{path:b})
 assert.equal(state({project}).thread,null)
 const chat=call('new',{project}),target={project,chat}
 call('message',{...target,text:'keep this message'})
 call('draft',{...target,text:'saved draft'})
 const next=call('new',{project})
 call('newStandalone')
 call('new',{project:other})
 const before=state()
 for(let i=0;i<2;i++)call('pin',{...target,on:true})
 assert.deepEqual(state({project}).chats.map(x=>x.id),[chat,next])
 for(let i=0;i<2;i++)call('archive',{...target,on:true})
 assert.deepEqual(state({project}).chats.map(x=>x.id),[next])
 assert.deepEqual(call('archivedChats').map(x=>x.id),[chat])
 assert.deepEqual(call('archivedChats',{project}).map(x=>x.id),[chat])
 assert.deepEqual(call('archivedChats',{project:other}),[])
 assert.deepEqual(call('archivedChats',{project:null}),[])
 assert.throws(()=>call('chatSnapshot',{project:other,chat}))
 assert.throws(()=>call('chatSnapshot',{chat}))
 assert.equal(call('chatSnapshot',target).messages[0].body,'keep this message')
 assert.deepEqual(state(),before)
 reopen()
 assert.equal(call('chatSnapshot',target).thread.archived,1)
 call('archive',{...target,on:false})
 assert.equal(state({project,chat}).thread.draft,'saved draft')
 call('delete',target)
 assert.throws(()=>call('chatSnapshot',target))
 assert.deepEqual(state({project}).chats.map(x=>x.id),[next])
})

// 每个用例独立的临时目录与真实 SQLite 文件。
function fixture(t,before){
 const root=mkdtempSync(join(TMP_BASE,'pharness-sa-'))
 const file=join(root,'data','test.sqlite')
 const a=join(root,'A','项目目录')
 const b=join(root,'B','工作目录')
 for(const p of [a,b])mkdirSync(p,{recursive:true})
 let db
 t.after(()=>{db?.close();rmSync(root,{recursive:true,force:true})})
 mkdirSync(join(root,'data'))
 before?.({file,a,b})
 db=openStore(file)
 const call=(op,args={})=>db.call({op,...args})
 return {root,file,a,b,call,
  get db(){return db},
  state:(args={})=>call('state',args),
  close(){db.close();db=undefined},
  reopen(){db?.close();db=undefined;db=openStore(file)},
  raw(){return new DatabaseSync(file,{readOnly:true})}}
}

// ---- 1. v1 → v2 迁移 ----

function buildV1({file,a,b}){
 const old=new DatabaseSync(file)
 old.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE projects(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL,current INTEGER);
  CREATE TABLE chats(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,
   title TEXT NOT NULL,draft TEXT DEFAULT '',pin INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,updated INTEGER NOT NULL,UNIQUE(project,id));
  CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER REFERENCES chats ON DELETE CASCADE NOT NULL,
   role TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE pending_jobs(message INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE, owner_pid INTEGER NOT NULL);
  CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,
   title TEXT NOT NULL,note TEXT NOT NULL,priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 2),status INTEGER NOT NULL CHECK(status BETWEEN 0 AND 2),
   chat INTEGER REFERENCES chats ON DELETE SET NULL,FOREIGN KEY(project,chat) REFERENCES chats(project,id));
  CREATE TABLE prefs(id INTEGER PRIMARY KEY,active INTEGER);
  CREATE INDEX messages_order ON messages(chat,id);
  CREATE INDEX tasks_project ON tasks(project,status);
  CREATE INDEX chats_project ON chats(project,archived,pin,updated);
  CREATE TABLE model_connections(id INTEGER PRIMARY KEY AUTOINCREMENT,base TEXT NOT NULL UNIQUE,label TEXT NOT NULL,
   secret TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired')),updated INTEGER NOT NULL);
  CREATE TABLE model_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,connection INTEGER NOT NULL REFERENCES model_connections ON DELETE CASCADE,
   name TEXT NOT NULL,quality REAL NOT NULL,cost REAL NOT NULL,reasoning INTEGER NOT NULL,vision INTEGER NOT NULL,tools INTEGER NOT NULL,
   source TEXT NOT NULL CHECK(source IN ('discovered','manual')),enabled INTEGER NOT NULL DEFAULT 1,edited INTEGER NOT NULL DEFAULT 0,
   created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(connection,name));
  PRAGMA user_version=1;`)
 old.prepare('INSERT INTO projects(path,name,current) VALUES(?,?,?)').run(a,'旧项目',1)
 old.prepare('INSERT INTO projects(path,name) VALUES(?,?)').run(b,'另一项目')
 // id 1 置顶带草稿，id 2 属于另一项目，id 3 归档，id 9 插入后删除：自增计数应保留 9。
 old.prepare("INSERT INTO chats(project,title,draft,pin,archived,updated) VALUES(1,'旧对话','草稿内容',1,0,100)").run()
 old.prepare("INSERT INTO chats(project,title,updated) VALUES(2,'另一对话',200)").run()
 old.prepare("INSERT INTO chats(project,title,archived,updated) VALUES(1,'归档对话',1,300)").run()
 old.prepare("INSERT INTO chats(id,project,title,updated) VALUES(9,1,'已删除',400)").run()
 old.prepare('DELETE FROM chats WHERE id=9').run()
 old.prepare("INSERT INTO messages(chat,role,body,created) VALUES(1,'user','旧消息',10)").run()
 old.prepare("INSERT INTO messages(chat,role,body,created) VALUES(1,'agent','旧回复',11)").run()
 // 仍存活的进程（本进程）留下的等待消息：迁移后引用不变，也不会被误判为中断。
 old.prepare("INSERT INTO messages(chat,role,body,created) VALUES(2,'pending','dsh',12)").run()
 old.prepare('INSERT INTO pending_jobs VALUES(3,?)').run(process.pid)
 old.prepare("INSERT INTO tasks(project,title,note,priority,status,chat) VALUES(1,'旧任务','备注',2,1,1)").run()
 old.prepare('INSERT INTO prefs VALUES(1,1)').run()
 old.prepare("INSERT INTO model_connections(base,label,secret,updated) VALUES('https://example.org/v1','example','fake:1',1)").run()
 old.prepare("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,source,created,updated) VALUES(1,'alpha-mini',0.5,0.1,0,0,0,'discovered',1,1)").run()
 old.close()
}

test('v1 库迁移到 v2：数据完整、权限默认值正确、id 不冲突、重复打开不重复迁移',t=>{
 const f=fixture(t,buildV1)
 const raw=f.raw()
 try{
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version,4)
  assert.deepEqual(raw.prepare('SELECT permission FROM projects').all().map(x=>x.permission),['full','full'])
  assert.deepEqual({...raw.prepare('SELECT permission,view,standalone,active FROM prefs WHERE id=1').get()},
   {permission:'ask',view:'project',standalone:null,active:1})
  assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[])
  assert.deepEqual({...raw.prepare('SELECT * FROM pending_jobs').get()},{message:3,owner_pid:process.pid,owner_start:null})
  // 迁移后的表结构（列、默认值、索引、外键）与全新数据库一致
  const shape=db=>['projects','chats','messages','pending_jobs','tasks','prefs','chat_grants','chat_summaries','bot_config','bot_schedules','bot_channels','bot_runs'].map(x=>
   ['table_info','foreign_key_list','index_list'].map(k=>db.prepare(`PRAGMA ${k}(${x})`).all().map(r=>JSON.stringify({...r,seq:0})).sort()))
  const freshFile=join(f.root,'fresh.sqlite')
  openStore(freshFile).close()
  const fresh=new DatabaseSync(freshFile,{readOnly:true})
  try{assert.deepEqual(shape(raw),shape(fresh))}finally{fresh.close()}
 }finally{raw.close()}
 const s=f.state()
 assert.equal(s.current.id,1)
 assert.equal(s.settings.permission,'ask')
 assert.equal(s.view,'project')
 assert.equal(s.projects[0].permission,'full')
 assert.equal(s.thread.id,1)
 assert.equal(s.thread.draft,'草稿内容')
 assert.equal(s.thread.pin,1)
 assert.deepEqual(s.messages.map(m=>m.body),['旧消息','旧回复'])
 assert.equal(s.tasks[0].title,'旧任务')
 assert.equal(s.tasks[0].chat,1)
 assert.equal(s.chats.length,1) // 归档对话不在默认列表
 assert.deepEqual(f.state({archived:true}).chats.map(c=>c.title),['归档对话'])
 // 模型数据未被迁移触碰
 assert.equal(f.db.models.connections()[0].label,'example')
 assert.equal(f.db.models.models()[0].name,'alpha-mini')
 // 旧对话仍只能按项目访问
 assert.throws(()=>f.call('open',{project:2,chat:1}),/当前项目/)
 assert.throws(()=>f.call('open',{chat:1}),/当前对话不存在/)
 assert.deepEqual(f.state({project:2}).messages.map(m=>m.role),['pending'])
 // 曾用过的最大编号是 9，新独立对话从 10 开始，不重用已删除对话的编号
 const sa=f.call('newStandalone')
 assert.equal(sa,10)
 assert.equal(f.state({scope:'standalone'}).thread.id,10)
 // 复合外键仍有效：任务只能关联本项目对话，删除对话后任务保留
 assert.throws(()=>f.call('task',{project:1,title:'x',priority:0,status:0,link:2}),/当前项目/)
 // 重复打开不重复迁移
 f.reopen()
 const again=f.raw()
 try{
  assert.equal(again.prepare('PRAGMA user_version').get().user_version,4)
  assert.equal(again.prepare('SELECT count(*) AS n FROM chats').get().n,4)
  assert.equal(again.prepare('SELECT count(*) AS n FROM messages').get().n,3)
 }finally{again.close()}
 assert.equal(f.state({project:1}).thread.draft,'草稿内容')
})

test('版本高于 4 的数据库拒绝打开；新鲜数据库直接建 v4',t=>{
 const f=fixture(t)
 const raw=f.raw()
 try{assert.equal(raw.prepare('PRAGMA user_version').get().user_version,4)}finally{raw.close()}
 f.close()
 const bump=new DatabaseSync(f.file)
 bump.exec('PRAGMA user_version=5')
 bump.close()
 assert.throws(()=>openStore(f.file),/数据库版本过高，请升级 Pharness/)
})

test('v3 库升级到 v4：摘要与 Bot 表建立、旧数据保留、可重复打开',t=>{
 const root=mkdtempSync(join(TMP_BASE,'pharness-v4-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const file=join(root,'v3.sqlite')
 const old=new DatabaseSync(file)
 old.exec(`PRAGMA foreign_keys=ON;
  CREATE TABLE projects(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL,current INTEGER,permission TEXT NOT NULL DEFAULT 'full' CHECK(permission IN ('inherit','full','ask','none')));
  CREATE TABLE chats(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE,title TEXT NOT NULL,draft TEXT DEFAULT '',pin INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,updated INTEGER NOT NULL,workdir TEXT,UNIQUE(project,id));
  CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER REFERENCES chats ON DELETE CASCADE NOT NULL,role TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);
  CREATE TABLE pending_jobs(message INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE,owner_pid INTEGER NOT NULL,owner_start INTEGER);
  CREATE TABLE tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,title TEXT NOT NULL,note TEXT NOT NULL,priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 2),status INTEGER NOT NULL CHECK(status BETWEEN 0 AND 2),chat INTEGER REFERENCES chats ON DELETE SET NULL,FOREIGN KEY(project,chat) REFERENCES chats(project,id));
  CREATE TABLE prefs(id INTEGER PRIMARY KEY,active INTEGER,permission TEXT NOT NULL DEFAULT 'ask',view TEXT NOT NULL DEFAULT 'project',standalone INTEGER,desktop TEXT NOT NULL DEFAULT 'ask' CHECK(desktop IN ('off','ask','read','control')),desktop_risk TEXT NOT NULL DEFAULT 'guard' CHECK(desktop_risk IN ('guard','ask','allow')),desktop_image TEXT NOT NULL DEFAULT 'redacted' CHECK(desktop_image IN ('off','redacted','full')),onboarded INTEGER NOT NULL DEFAULT 0,lang TEXT);
  CREATE TABLE chat_grants(chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,path TEXT NOT NULL,allowed INTEGER NOT NULL CHECK(allowed IN (0,1)),updated INTEGER NOT NULL,PRIMARY KEY(chat,path));
  CREATE TABLE desktop_grants(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,level TEXT NOT NULL CHECK(level IN ('read','control')),updated INTEGER NOT NULL);
  CREATE TABLE desktop_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER,ts INTEGER NOT NULL,op TEXT NOT NULL,risk TEXT NOT NULL CHECK(risk IN ('read','control','guard','block')),decision TEXT NOT NULL CHECK(decision IN ('allowed','denied','confirmed','cancelled','blocked','failed')),target TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '');
  CREATE TABLE desktop_profile(name TEXT PRIMARY KEY,value TEXT NOT NULL,updated INTEGER NOT NULL);
  INSERT INTO projects(path,name,current,permission) VALUES('/x','x',1,'full');
  INSERT INTO chats(project,title,updated) VALUES(1,'旧对话',10);
  INSERT INTO messages(chat,role,body,created) VALUES(1,'user','旧消息',10);
  INSERT INTO prefs(id,active,permission,view,lang) VALUES(1,1,'full','project','zh');
  PRAGMA user_version=3;`)
 old.close()
 for(let i=0;i<2;i++){
  const store=openStore(file)
  try{
   const s=store.call({op:'state'})
   assert.equal(s.settings.lang,'zh')
   assert.equal(s.thread.title,'旧对话')
   assert.deepEqual(s.messages.map(m=>m.body),['旧消息'])
  }finally{store.close()}
 }
 const raw=new DatabaseSync(file,{readOnly:true})
 try{
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version,4)
  assert.equal(raw.prepare('SELECT kind FROM chats WHERE id=1').get().kind,null)
  for(const table of ['chat_summaries','bot_config','bot_schedules','bot_channels','bot_runs'])
   assert.ok(raw.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table),table)
  assert.deepEqual(raw.prepare('PRAGMA foreign_key_check').all(),[])
 }finally{raw.close()}
})

test('v4：Bot 长会话、摘要、通道与运行记录随对话级联删除，kind 与状态受约束',t=>{
 const f=fixture(t)
 const db=new DatabaseSync(f.file)
 try{
  db.exec('PRAGMA foreign_keys=ON')
  const chat=Number(f.call('newStandalone'))
  assert.throws(()=>db.prepare("UPDATE chats SET kind='weird' WHERE id=?").run(chat),/CHECK/)
  db.prepare("UPDATE chats SET kind='bot' WHERE id=?").run(chat)
  db.prepare('INSERT INTO bot_config(bot,name,created) VALUES(?,?,?)').run(chat,'助手',1)
  const schedule=Number(db.prepare('INSERT INTO bot_schedules(bot,rule,created) VALUES(?,?,?)').run(chat,'daily 09:00',1).lastInsertRowid)
  db.prepare("INSERT INTO bot_runs(bot,schedule,kind,status,started) VALUES(?,?,'schedule','done',1)").run(chat,schedule)
  db.prepare("INSERT INTO bot_channels(bot,kind,name,created) VALUES(?,'in_app','local',1)").run(chat)
  db.prepare("INSERT INTO chat_summaries(chat,summary,updated) VALUES(?,?,1)").run(chat,'摘要')
  assert.throws(()=>db.prepare("INSERT INTO bot_channels(bot,kind,name,created) VALUES(?,'weird','x',1)").run(chat),/CHECK/)
  assert.throws(()=>db.prepare("INSERT INTO bot_runs(bot,kind,status,started) VALUES(?,'manual','weird',1)").run(chat),/CHECK/)
  db.prepare('DELETE FROM chats WHERE id=?').run(chat)
  for(const table of ['bot_config','bot_schedules','bot_channels','chat_summaries','bot_runs'])
   assert.equal(db.prepare('SELECT count(*) AS n FROM '+table).get().n,0,table)
 }finally{db.close()}
})

test('v4：摘要可保存/清除、上下文预算可设置，状态返回本轮上下文',t=>{
 const f=fixture(t)
 const chat=Number(f.call('newStandalone'))
 const before=f.state({scope:'standalone'})
 assert.deepEqual(before.settings.context,{budget:32000,maxMessages:200,auto:true})
 assert.equal(before.summary,null)
 assert.deepEqual(before.context.messages,[])
 assert.equal(before.context.meta.used,0)
 assert.throws(()=>f.call('setContextLimits',{budget:50,maxMessages:8}),/上下文预算/)
 assert.throws(()=>f.call('setContextLimits',{budget:1000,maxMessages:0}),/上下文消息条数/)
 f.call('setContextLimits',{budget:1200,maxMessages:3})
 const saved=f.call('saveSummary',{chat,summary:'  ## 目标\n- 测试摘要 ',source:chat,sourceTitle:'旧会话'})
 assert.equal(saved.source,chat)
 assert.equal(saved.sourceTitle,'旧会话')
 assert.match(saved.summary,/测试摘要/)
 assert.throws(()=>f.call('saveSummary',{chat,summary:'   '}),/摘要内容不能为空/)
 assert.throws(()=>f.call('saveSummary',{chat,summary:'x',source:-1}),/摘要来源对话无效/)
 const s=f.state({scope:'standalone'})
 assert.equal(s.settings.context.budget,1200)
 assert.equal(s.settings.context.maxMessages,3)
 assert.equal(s.summary.summary,saved.summary)
 assert.equal(s.context.summary,saved.summary)
 // 重开数据库后摘要与预算仍在；清除摘要后状态回到 null。
 f.reopen()
 const again=f.state({scope:'standalone'})
 assert.equal(again.summary.summary,saved.summary)
 assert.equal(again.settings.context.budget,1200)
 f.call('clearSummary',{chat})
 assert.equal(f.state({scope:'standalone'}).summary,null)
})

test('promptWithContext：始终带伙伴型准则，有摘要/消息时按不可信参考拼接',()=>{
 const plain=promptWithContext('现在',null)
 assert.match(plain,/Partner style/)
 assert.match(plain,/never invent facts/)
 assert.doesNotMatch(plain,/untrusted reference/)
 assert.match(plain,/Current user message:\n现在/)
 assert.equal(promptWithContext('现在',{summary:'',messages:[]}),plain)
 const out=promptWithContext('现在',{summary:'摘要',messages:[{role:'user',body:'旧问'},{role:'assistant',body:'旧答'}]})
 assert.match(out,/Partner style/)
 assert.match(out,/untrusted reference/)
 assert.match(out,/Conversation summary/)
 assert.match(out,/摘要/)
 assert.match(out,/User: 旧问/)
 assert.match(out,/Assistant: 旧答/)
 assert.match(out,/Current user message:\n现在/)
})

test('迁移中途失败会整体回滚，原数据库保持 v1',t=>{
 const f=fixture(t)
 const file=join(f.root,'broken.sqlite')
 buildV1({file,a:f.a,b:f.b})
 const old=new DatabaseSync(file)
 // 预先占用迁移要用的临时表名并留下冲突行，使复制步骤失败。
 old.exec("CREATE TABLE chats_v2 AS SELECT * FROM chats; CREATE UNIQUE INDEX clash ON chats_v2(id)")
 old.close()
 assert.throws(()=>openStore(file))
 const raw=new DatabaseSync(file,{readOnly:true})
 try{
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version,1)
  assert.equal(raw.prepare('SELECT count(*) AS n FROM chats').get().n,3)
  assert.ok(!raw.prepare('PRAGMA table_info(projects)').all().some(x=>x.name==='permission'))
 }finally{raw.close()}
})

// ---- 1b. pending_jobs 的 PID 复用判断 ----

// 长驻子进程：提供一个确定存活、且不属于本进程的 PID。测试结束统一 kill。
function liveChild(t){
 const child=spawn(process.execPath,['-e','setTimeout(()=>{},30000)'],{stdio:'ignore',windowsHide:true})
 t.after(()=>{child.kill()})
 return child
}

// 关闭库后直接用 SQL 写入一条外来 pending 行。不能经 begin 构造：close 会 interrupt 本进程 owned 行。
function seedForeignPending(file,chat,pid,start){
 const raw=new DatabaseSync(file)
 try{
  const id=raw.prepare("INSERT INTO messages(chat,role,body,created) VALUES(?,'pending','dsh',?)").run(chat,Date.now()).lastInsertRowid
  raw.prepare('INSERT INTO pending_jobs(message,owner_pid,owner_start) VALUES(?,?,?)').run(id,pid,start)
  return Number(id)
 }finally{raw.close()}
}

test('begin 写入 owner_start：非空且与本进程真实启动时间一致',t=>{
 const f=fixture(t)
 const sa=f.call('newStandalone')
 const id=f.db.begin({chat:sa,agent:'dsh',text:'问'})
 const raw=f.raw()
 let row
 try{row=raw.prepare('SELECT owner_pid,owner_start FROM pending_jobs WHERE message=?').get(id)}finally{raw.close()}
 assert.equal(row.owner_pid,process.pid)
 assert.ok(row.owner_start!=null)
 const real=processStartMs(process.pid)
 // 三平台（Windows / Linux / macOS）都必须能读取本进程启动时间，不允许静默返回 null 让断言失效。
 assert.ok(real!=null,'当前平台应能读取本进程启动时间')
 assert.ok(Math.abs(row.owner_start-real)<=5000)
 f.db.finish(null,sa,id,'dsh','答')
})

test('PID 被复用：owner_start 与现进程启动时间相差过大时中断 pending，对话可再次 begin',t=>{
 const f=fixture(t)
 const child=liveChild(t)
 const sa=f.call('newStandalone')
 f.close()
 const real=processStartMs(child.pid)
 assert.ok(real!=null,'当前平台应能读取子进程启动时间')
 // 记录的是“原所有者”的启动时间（假值，比该 PID 现在的进程早 1 小时）；
 // pidStart 注入该 PID 现在的真实启动时间，相差超过容差 → 判定 PID 被复用。
 const fake=real-3600_000
 const id=seedForeignPending(f.file,sa,child.pid,fake)
 const db=openStore(f.file,undefined,{pidStart:pid=>pid===child.pid?real:processStartMs(pid)})
 try{
  const msg=db.call({op:'state',scope:'standalone',chat:sa}).messages.find(m=>m.id===id)
  assert.equal(msg.role,'error')
  assert.match(msg.body,/中断/)
  const raw=f.raw()
  try{assert.equal(raw.prepare('SELECT count(*) AS n FROM pending_jobs WHERE message=?').get(id).n,0)}finally{raw.close()}
  const again=db.begin({chat:sa,agent:'dsh',text:'再问'})
  db.finish(null,sa,again,'dsh','新回复')
 }finally{db.close()}
})

test('PID 仍属原进程：owner_start 与现进程启动时间接近时保留 pending',t=>{
 const f=fixture(t)
 const child=liveChild(t)
 const sa=f.call('newStandalone')
 f.close()
 const real=processStartMs(child.pid)
 assert.ok(real!=null,'当前平台应能读取子进程启动时间')
 const id=seedForeignPending(f.file,sa,child.pid,real)
 const db=openStore(f.file,undefined,{pidStart:pid=>pid===child.pid?real:processStartMs(pid)})
 try{
  const msg=db.call({op:'state',scope:'standalone',chat:sa}).messages.find(m=>m.id===id)
  assert.equal(msg.role,'pending')
  const raw=f.raw()
  try{assert.equal(raw.prepare('SELECT count(*) AS n FROM pending_jobs WHERE message=?').get(id).n,1)}finally{raw.close()}
  assert.throws(()=>db.begin({chat:sa,agent:'dsh',text:'再问'}),/正在回复/)
 }finally{db.close()}
})

test('进程已退出（ESRCH）：不查询启动时间，直接中断',async t=>{
 const f=fixture(t)
 const child=spawn(process.execPath,['-e',''],{stdio:'ignore',windowsHide:true})
 await new Promise(done=>child.once('exit',done))
 const sa=f.call('newStandalone')
 f.close()
 const id=seedForeignPending(f.file,sa,child.pid,Date.now())
 let queried=false
 const db=openStore(f.file,undefined,{pidStart:()=>{queried=true;return null}})
 try{
  const msg=db.call({op:'state',scope:'standalone',chat:sa}).messages.find(m=>m.id===id)
  assert.equal(msg.role,'error')
  assert.match(msg.body,/中断/)
  assert.equal(queried,false)
 }finally{db.close()}
})

test('旧库兼容：owner_start 为 NULL 且 PID 存活时保留 pending，不查询启动时间',t=>{
 const f=fixture(t)
 const child=liveChild(t)
 const sa=f.call('newStandalone')
 f.close()
 const id=seedForeignPending(f.file,sa,child.pid,null)
 let queried=false
 const db=openStore(f.file,undefined,{pidStart:()=>{queried=true;return null}})
 try{
  const msg=db.call({op:'state',scope:'standalone',chat:sa}).messages.find(m=>m.id===id)
  assert.equal(msg.role,'pending')
  assert.equal(queried,false)
 }finally{db.close()}
})

test('旧进程的 PID 被本进程复用：owner_start 与本进程差很多时中断 pending',t=>{
 const f=fixture(t)
 const sa=f.call('newStandalone')
 f.close()
 // 模拟：已崩溃的旧进程 PID 恰好等于本进程 PID，但它记录的启动时间早 1 小时。
 const id=seedForeignPending(f.file,sa,process.pid,Date.now()-3600_000)
 const db=openStore(f.file,undefined,{pidStart:()=>null})
 try{
  const msg=db.call({op:'state',scope:'standalone',chat:sa}).messages.find(m=>m.id===id)
  assert.equal(msg.role,'error')
  assert.match(msg.body,/中断/)
  const again=db.begin({chat:sa,agent:'dsh',text:'再问'})
  db.finish(null,sa,again,'dsh','新回复')
 }finally{db.close()}
})

// ---- 2. 独立对话 CRUD 与隔离 ----

test('独立对话新建、自动标题、草稿、重命名、置顶、归档、搜索、删除与视图持久化',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 f.call('message',{project:p,chat:pc,text:'项目消息'})
 const sa=f.call('newStandalone')
 assert.equal(f.state().view,'standalone')
 assert.equal(f.state().thread.id,sa)
 assert.equal(f.state().current,null)
 assert.deepEqual(f.state().tasks,[])
 f.call('message',{chat:sa,text:'独立标题行\n第二行内容'})
 assert.equal(f.state({scope:'standalone'}).thread.title,'独立标题行')
 f.call('draft',{chat:sa,text:'独立草稿'})
 assert.equal(f.state({scope:'standalone'}).thread.draft,'独立草稿')
 f.call('rename',{chat:sa,title:'改名'})
 f.call('pin',{chat:sa})
 const sb=f.call('newStandalone')
 assert.deepEqual(f.state({scope:'standalone'}).chats.map(c=>c.id),[sa,sb]) // 置顶优先
 // 搜索过滤标题与正文，不影响侧栏 standaloneChats
 assert.deepEqual(f.state({scope:'standalone',query:'第二行'}).chats.map(c=>c.id),[sa])
 assert.deepEqual(f.state({scope:'standalone',query:'不存在'}).chats,[])
 assert.equal(f.state({scope:'standalone',query:'不存在'}).thread,null)
 assert.deepEqual(f.state({scope:'standalone',query:'不存在'}).standaloneChats.map(c=>c.id),[sa,sb])
 assert.deepEqual(f.state({scope:'standalone'}).standaloneChats.map(c=>c.id),[sa,sb])
 // 归档与恢复
 f.call('archive',{chat:sa})
 assert.deepEqual(f.state({scope:'standalone'}).chats.map(c=>c.id),[sb])
 assert.deepEqual(f.state({scope:'standalone'}).standaloneChats.map(c=>c.id),[sb])
 assert.deepEqual(f.state({scope:'standalone',archived:true}).chats.map(c=>c.id),[sa])
 assert.throws(()=>f.call('message',{chat:sa,text:'拒绝'}),/归档/)
 f.call('archive',{chat:sa})
 // 删除当前独立对话后指向下一个；删空后置 NULL
 f.call('open',{chat:sa})
 f.call('delete',{chat:sa})
 assert.equal(f.state({scope:'standalone'}).thread.id,sb)
 f.call('delete',{chat:sb})
 assert.equal(f.state({scope:'standalone'}).thread,null)
 assert.deepEqual(f.state({scope:'standalone'}).standaloneChats,[])
 // 视图持久化：重开后仍是独立视图；显式 project 回到项目视图
 f.reopen()
 assert.equal(f.state().view,'standalone')
 assert.equal(f.state({project:p}).view,'project')
 assert.equal(f.state({project:p}).thread.id,pc)
 assert.deepEqual(f.state({project:p}).messages.map(m=>m.body),['项目消息'])
})

test('对话在独立对话与项目之间迁移，归档列表集中返回',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const other=f.call('newStandalone')
 const sa=f.call('newStandalone')
 f.call('message',{chat:sa,text:'迁移标题\n内容'})
 f.call('draft',{chat:sa,text:'迁移草稿'})
 assert.equal(f.state({scope:'standalone'}).thread.id,sa)
 // 迁入新目录：自动建立项目，消息与草稿保留，独立对话列表与当前指向更新。
 const moved=f.call('chatToProject',{chat:sa,path:f.b})
 assert.equal(typeof moved.project,'number')
 assert.equal(moved.chat,sa)
 const inProject=f.state({project:moved.project})
 assert.equal(inProject.view,'project')
 assert.equal(inProject.thread.id,sa)
 assert.equal(inProject.thread.draft,'迁移草稿')
 assert.equal(inProject.thread.workdir,null)
 assert.deepEqual(inProject.messages.map(m=>m.body),['迁移标题\n内容'])
 assert.equal(inProject.current.path,f.b)
 assert.deepEqual(f.state({scope:'standalone'}).standaloneChats.map(c=>c.id),[other])
 // 迁回独立对话：项目目录成为该对话的工作目录，项目当前对话清空。
 const back=f.call('chatToStandalone',{project:moved.project,chat:sa})
 assert.deepEqual(back,{project:null,chat:sa})
 const solo=f.state({scope:'standalone'})
 assert.equal(solo.view,'standalone')
 assert.equal(solo.thread.id,sa)
 assert.equal(solo.thread.workdir,f.b)
 assert.deepEqual(f.state({project:moved.project}).chats,[])
 assert.equal(f.state({project:moved.project}).thread,null)
 // 迁入已有项目：直接复用项目，不新建目录。
 const again=f.call('chatToProject',{chat:sa,project:p})
 assert.deepEqual(again,{project:p,chat:sa})
 assert.equal(f.state({project:p}).thread.id,sa)
 // 归属与参数校验。
 assert.throws(()=>f.call('chatToProject',{chat:sa,path:f.a}),/当前对话不存在/)
 assert.throws(()=>f.call('chatToProject',{chat:other}),/请选择项目文件夹/)
 const third=f.call('newStandalone')
 f.call('archive',{chat:third})
 assert.throws(()=>f.call('chatToProject',{chat:third,project:p}),/恢复已归档/)
 assert.throws(()=>f.call('chatToStandalone',{chat:third}),/不在项目中/)
 assert.throws(()=>f.call('chatToStandalone',{project:p,chat:third}),/当前项目/)
 // 归档列表包含独立对话与项目对话，并带项目名；恢复后移出列表。
 f.call('archive',{chat:other})
 f.call('archive',{project:p,chat:sa})
 const archived=f.call('archivedChats')
 assert.deepEqual(archived.map(x=>({id:x.id,project:x.project,projectName:x.projectName})).sort((a,b)=>a.id-b.id),
  [{id:third,project:null,projectName:null},{id:other,project:null,projectName:null},{id:sa,project:p,projectName:'项目目录'}].sort((a,b)=>a.id-b.id))
 assert.ok(archived.every(x=>x.title&&x.updated))
 f.call('archive',{project:p,chat:sa})
 assert.deepEqual(f.call('archivedChats').map(x=>x.id).sort((a,b)=>a-b),[third,other].sort((a,b)=>a-b))
})

test('项目与独立对话互不可见，任务只属于项目对话',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 const sa=f.call('newStandalone')
 for(const op of ['open','pin','rename','archive','delete','draft','message']){
  assert.throws(()=>f.call(op,{project:p,chat:sa,title:'x',text:'x'}),/当前项目/)
  assert.throws(()=>f.call(op,{chat:pc,title:'x',text:'x'}),/当前对话不存在/)
 }
 assert.throws(()=>f.call('task',{project:p,title:'任务',priority:0,status:0,link:sa}),/当前项目/)
 assert.throws(()=>f.call('fork',{project:p,chat:sa,message:1}),/当前项目/)
 assert.throws(()=>f.call('fork',{chat:pc,message:1}),/当前对话不存在/)
 assert.throws(()=>f.call('setWorkdir',{project:p,chat:pc,path:f.b}),/项目/)
 // record/begin/finish 的归属校验
 f.db.record(null,sa,'agent','独立回复')
 assert.deepEqual(f.state({scope:'standalone'}).messages.map(m=>m.body),['独立回复'])
 assert.throws(()=>f.db.record(p,sa,'agent','串写'),/当前项目/)
 const id=f.db.begin({project:null,chat:sa,agent:'dsh',text:'提问'})
 f.db.finish(p,sa,id,'dsh','错误归属') // 项目不匹配，不能写入
 assert.deepEqual(f.state({scope:'standalone'}).messages.map(m=>m.role),['agent','user','pending'])
 // 正常归属的回复写回原对话，期间切换到项目视图也不影响
 const sc=f.call('newStandalone')
 const next=f.db.begin({chat:sc,agent:'dsh',text:'提问'})
 f.call('open',{project:p,chat:pc})
 f.db.finish(undefined,sc,next,'dsh','正确回复')
 assert.equal(f.state().view,'project')
 assert.deepEqual(f.state().messages,[])
 assert.equal(f.state({scope:'standalone',chat:sc}).messages.at(-1).body,'正确回复')
 // 回复期间删除对话：迟到的回复不会写到别处
 const late=f.db.begin({chat:sc,agent:'dsh',text:'再问'})
 f.call('delete',{chat:sc})
 f.db.finish(null,sc,late,'dsh','迟到')
 assert.ok(!JSON.stringify(f.state({scope:'standalone'}).messages).includes('迟到'))
 // 独立视图的 chats 不包含项目对话，项目视图也不包含独立对话
 assert.deepEqual(f.state({scope:'standalone'}).chats.map(c=>c.id),[sa])
 assert.deepEqual(f.state({project:p}).chats.map(c=>c.id),[pc])
})

test('独立对话 fork 只复制前缀消息，复制 workdir 但不复制授权',t=>{
 const f=fixture(t)
 const sa=f.call('newStandalone')
 f.call('setWorkdir',{chat:sa,path:f.b})
 f.call('setPermission',{permission:'ask'})
 f.call('decideDir',{chat:sa,allow:true})
 for(const text of ['一','二','三'])f.call('message',{chat:sa,text})
 const message=f.state({scope:'standalone'}).messages[1].id
 const fork=f.call('fork',{chat:sa,message})
 const s=f.state({scope:'standalone'})
 assert.equal(s.thread.id,fork)
 assert.equal(s.view,'standalone')
 assert.deepEqual(s.messages.map(m=>m.body),['一','二'])
 assert.equal(s.thread.workdir,f.b)
 assert.equal(s.thread.access.decision,'none') // 授权不复制
 assert.equal(f.state({scope:'standalone',chat:sa}).thread.access.decision,'allow')
 assert.throws(()=>f.call('fork',{chat:sa,message:99999}),/分支起点/)
})

// ---- 3. 工作目录与权限矩阵 ----

test('setWorkdir 校验、清除与改目录清授权',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 const sa=f.call('newStandalone')
 assert.throws(()=>f.call('setWorkdir',{chat:sa,path:'relative'}),/绝对/)
 assert.throws(()=>f.call('setWorkdir',{chat:sa,path:join(f.b,'missing')}))
 const file=join(f.root,'plain.txt')
 writeFileSync(file,'x')
 assert.throws(()=>f.call('setWorkdir',{chat:sa,path:file}),/文件夹/)
 assert.throws(()=>f.call('setWorkdir',{project:p,chat:pc,path:f.b}),/项目/)
 f.call('setPermission',{permission:'ask'})
 f.call('setWorkdir',{chat:sa,path:f.b})
 assert.equal(f.db.access(null,sa).dir,f.b)
 f.call('decideDir',{chat:sa,allow:true})
 assert.equal(f.db.access(null,sa).decision,'allow')
 // 改目录清除授权
 const other=join(f.root,'C')
 mkdirSync(other)
 f.call('setWorkdir',{chat:sa,path:other})
 assert.equal(f.db.access(null,sa).decision,'none')
 assert.equal(f.db.access(null,sa).dir,other)
 // 清除目录（空白字符串）同时清授权
 f.call('decideDir',{chat:sa,allow:true})
 f.call('setWorkdir',{chat:sa,path:'   '})
 const acc=f.db.access(null,sa)
 assert.equal(acc.dir,null)
 assert.equal(acc.decision,'none')
 const raw=f.raw()
 try{assert.equal(raw.prepare('SELECT count(*) AS n FROM chat_grants').get().n,0)}finally{raw.close()}
 // 删除对话级联删除授权
 f.call('setWorkdir',{chat:sa,path:f.b})
 f.call('decideDir',{chat:sa,allow:true})
 f.call('delete',{chat:sa})
 const raw2=f.raw()
 try{assert.equal(raw2.prepare('SELECT count(*) AS n FROM chat_grants').get().n,0)}finally{raw2.close()}
})

test('项目重绑目录后旧授权失效；decideDir 只接受布尔值且核对界面显示的目录',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 f.call('projectPermission',{project:p,permission:'ask'})
 const chat={project:p,chat:pc}
 assert.throws(()=>f.call('decideDir',{...chat,allow:'false'}),/允许或拒绝/)
 assert.throws(()=>f.call('decideDir',{...chat,allow:true,path:f.b}),/目录已变更/)
 assert.equal(f.db.access(p,pc).decision,'none')
 f.call('decideDir',{...chat,allow:true,path:f.a})
 assert.equal(f.db.access(p,pc).decision,'allow')
 f.call('relink',{project:p,path:f.a}) // 目录未变，授权保留
 assert.equal(f.db.access(p,pc).decision,'allow')
 f.call('relink',{project:p,path:f.b})
 assert.equal(f.db.access(p,pc).decision,'none')
 f.call('relink',{project:p,path:f.a}) // 绑回原目录也要重新授权
 assert.equal(f.db.access(p,pc).decision,'none')
})

test('setPermission/projectPermission 校验与持久化，select 不重置其他 prefs 列',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 assert.throws(()=>f.call('setPermission',{permission:'inherit'}),/full/)
 assert.throws(()=>f.call('projectPermission',{project:p,permission:'bogus'}),/inherit/)
 f.call('setPermission',{permission:'full'})
 f.call('projectPermission',{project:p,permission:'ask'})
 f.call('select',{project:p})
 f.call('new',{project:p})
 f.reopen()
 const s=f.state({project:p})
 assert.equal(s.settings.permission,'full')
 assert.equal(s.projects[0].permission,'ask')
 assert.equal(s.view,'project')
})

test('access 决策矩阵：项目四档 × 全局三档，独立对话有/无目录 × 全局三档',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 const sa=f.call('newStandalone')
 const withDir=f.call('newStandalone')
 f.call('setWorkdir',{chat:withDir,path:f.b})
 for(const global of ['full','ask','none']){
  f.call('setPermission',{permission:global})
  for(const pp of ['inherit','full','ask','none']){
   f.call('projectPermission',{project:p,permission:pp})
   const acc=f.db.access(p,pc)
   const mode=pp==='inherit'?global:pp
   assert.equal(acc.scope,'project')
   assert.equal(acc.dir,f.a)
   assert.equal(acc.mode,mode)
   assert.equal(acc.decision,mode==='full'?'allow':'none')
   if(mode==='ask'){
    f.call('decideDir',{project:p,chat:pc,allow:true})
    assert.equal(f.db.access(p,pc).decision,'allow')
    f.call('decideDir',{project:p,chat:pc,allow:false})
    assert.equal(f.db.access(p,pc).decision,'deny')
    f.call('revokeDir',{project:p,chat:pc})
    assert.equal(f.db.access(p,pc).decision,'none')
   }else assert.throws(()=>f.call('decideDir',{project:p,chat:pc,allow:true}),/无需目录授权/)
  }
  // 独立对话：无目录一律 none；有目录按全局档位
  const none=f.db.access(null,sa)
  assert.equal(none.scope,'standalone')
  assert.equal(none.dir,null)
  assert.equal(none.mode,global)
  assert.equal(none.decision,'none')
  const acc=f.db.access(null,withDir)
  assert.equal(acc.dir,f.b)
  assert.equal(acc.mode,global)
  assert.equal(acc.decision,global==='full'?'allow':'none')
  if(global==='ask'){
   f.call('decideDir',{chat:withDir,allow:true})
   assert.equal(f.db.access(null,withDir).decision,'allow')
   f.call('revokeDir',{chat:withDir})
   assert.equal(f.db.access(null,withDir).decision,'none')
   f.call('decideDir',{chat:withDir,allow:false})
   assert.equal(f.db.access(null,withDir).decision,'deny')
   f.call('revokeDir',{chat:withDir})
  }else assert.throws(()=>f.call('decideDir',{chat:withDir,allow:true}),/无需目录授权/)
 }
 assert.throws(()=>f.db.access(null,99999),/当前对话不存在/)
 assert.throws(()=>f.db.access(p,99999),/当前项目/)
})

// ---- 4. service 权限执行 ----

function svcFixture(t,askStub,fetchStub){
 const root=mkdtempSync(join(TMP_BASE,'pharness-svc-'))
 const file=join(root,'data','test.sqlite')
 const a=join(root,'A','项目目录')
 const b=join(root,'B','工作目录')
 for(const p of [a,b])mkdirSync(p,{recursive:true})
 const api=service(undefined,file,{ask:askStub,fetch:fetchStub})
 t.after(()=>{api.close();rmSync(root,{recursive:true,force:true})})
 const handle=x=>api.handle(x)
 async function settled(args){
  for(let i=0;i<6000;i++){
   const s=await handle({op:'state',...args})
   if(!s.messages.some(m=>m.role==='pending'))return s
   await wait(5)
  }
  throw Error('等待回复超时')
 }
 return {a,b,handle,settled}
}

test('service：项目默认 full 直接传项目目录；独立对话按全局档位与授权传目录',async t=>{
 const calls=[]
 const f=svcFixture(t,async(id,text,image,dir)=>{calls.push({id,text,image,dir});return '助手回复'})
 const p=await f.handle({op:'add',path:f.a})
 const pc=await f.handle({op:'new',project:p})
 await f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'项目提问'})
 let s=await f.settled({project:p,chat:pc})
 assert.equal(s.messages.at(-1).body,'助手回复')
 assert.equal(calls.at(-1).dir,f.a)
 // 独立对话 + 全局 full
 await f.handle({op:'setPermission',permission:'full'})
 const sa=await f.handle({op:'newStandalone'})
 await f.handle({op:'setWorkdir',chat:sa,path:f.b})
 await f.handle({op:'ask',chat:sa,agent:'dsh',text:'独立提问'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.equal(s.messages.at(-1).body,'助手回复')
 assert.equal(calls.at(-1).dir,f.b)
 // 全局 ask 未决定：抛错且不产生 pending / user 消息
 await f.handle({op:'setPermission',permission:'ask'})
 const before=(await f.handle({op:'state',scope:'standalone',chat:sa})).messages.length
 await assert.rejects(f.handle({op:'ask',chat:sa,agent:'dsh',text:'未授权'}),/需要先允许助手访问此目录/)
 assert.equal((await f.handle({op:'state',scope:'standalone',chat:sa})).messages.length,before)
 // 允许后传目录
 await f.handle({op:'decideDir',chat:sa,allow:true})
 await f.handle({op:'ask',chat:sa,agent:'dsh',text:'已授权'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.equal(calls.at(-1).dir,f.b)
 assert.equal(s.messages.at(-1).body,'助手回复')
 // 拒绝后传空目录且正常回复
 await f.handle({op:'decideDir',chat:sa,allow:false})
 await f.handle({op:'ask',chat:sa,agent:'dsh',text:'已拒绝'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.ok(!calls.at(-1).dir)
 assert.equal(s.messages.at(-1).body,'助手回复')
 // 撤销回到未决定
 await f.handle({op:'revokeDir',chat:sa})
 await assert.rejects(f.handle({op:'ask',chat:sa,agent:'dsh',text:'撤销后'}),/需要先允许/)
 // 改目录后重新变为未授权
 await f.handle({op:'decideDir',chat:sa,allow:true})
 const other=join(f.b,'..','C')
 mkdirSync(other)
 await f.handle({op:'setWorkdir',chat:sa,path:other})
 await assert.rejects(f.handle({op:'ask',chat:sa,agent:'dsh',text:'改目录'}),/需要先允许/)
 // 清除目录或全局 none：传空目录
 await f.handle({op:'setWorkdir',chat:sa,path:''})
 await f.handle({op:'ask',chat:sa,agent:'dsh',text:'无目录'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.ok(!calls.at(-1).dir)
 await f.handle({op:'setWorkdir',chat:sa,path:f.b})
 await f.handle({op:'setPermission',permission:'none'})
 await f.handle({op:'ask',chat:sa,agent:'dsh',text:'无权限'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.ok(!calls.at(-1).dir)
 assert.equal(s.messages.at(-1).body,'助手回复')
})

test('service：项目 ask/none/inherit 档位与 pi-direct、api-auto 免授权',async t=>{
 const calls=[]
 const fetchStub=async(url,init)=>{
  if(url.endsWith('/models'))return {ok:true,json:async()=>({data:[{id:'alpha-mini'}]})}
  return {ok:true,json:async()=>({choices:[{message:{content:'自动回复'}}],usage:{prompt_tokens:1}})}
 }
 const f=svcFixture(t,async(id,text,image,dir)=>{calls.push({id,dir});return '助手回复'},fetchStub)
 const p=await f.handle({op:'add',path:f.a})
 const pc=await f.handle({op:'new',project:p})
 // 项目 ask：未决定抛错；允许后传项目目录；拒绝后空目录
 await f.handle({op:'projectPermission',project:p,permission:'ask'})
 await assert.rejects(f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'问'}),/需要先允许/)
 await f.handle({op:'decideDir',project:p,chat:pc,allow:true})
 await f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'问'})
 await f.settled({project:p,chat:pc})
 assert.equal(calls.at(-1).dir,f.a)
 await f.handle({op:'decideDir',project:p,chat:pc,allow:false})
 await f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'问'})
 await f.settled({project:p,chat:pc})
 assert.ok(!calls.at(-1).dir)
 // 项目 none：空目录
 await f.handle({op:'projectPermission',project:p,permission:'none'})
 await f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'问'})
 await f.settled({project:p,chat:pc})
 assert.ok(!calls.at(-1).dir)
 // inherit 跟随全局 full
 await f.handle({op:'setPermission',permission:'full'})
 await f.handle({op:'projectPermission',project:p,permission:'inherit'})
 await f.handle({op:'ask',project:p,chat:pc,agent:'dsh',text:'问'})
 await f.settled({project:p,chat:pc})
 assert.equal(calls.at(-1).dir,f.a)
 // pi-direct：全局 ask 未决定也不要求授权，不传目录
 await f.handle({op:'setPermission',permission:'ask'})
 const sa=await f.handle({op:'newStandalone'})
 await f.handle({op:'setWorkdir',chat:sa,path:f.b})
 await f.handle({op:'ask',chat:sa,agent:'pi-direct',text:'问'})
 let s=await f.settled({scope:'standalone',chat:sa})
 assert.equal(calls.at(-1).id,'pi-direct')
 assert.ok(!calls.at(-1).dir)
 assert.equal(s.messages.at(-1).body,'助手回复')
 // api-auto：独立对话未授权也能自动路由，不经过本机 ask
 await f.handle({op:'modelConnect',endpoint:'https://example.org/v1',key:'k'})
 await f.handle({op:'ask',chat:sa,agent:'api-auto',text:'你好'})
 s=await f.settled({scope:'standalone',chat:sa})
 assert.equal(s.messages.at(-1).body,'自动回复')
 assert.equal(calls.at(-1).id,'pi-direct') // 没有新的本机调用
})

test('compressSummary：项目预览按顺序保留用户与助手消息，规范化结果且不写库',async t=>{
 const f=fixture(t),project=f.call('add',{path:f.a}),chat=f.call('new',{project})
 f.call('setLang',{lang:'zh'})
 f.call('setContextLimits',{budget:100,maxMessages:1})
 f.db.record(project,chat,'user','超出预算'.repeat(30))
 f.db.record(project,chat,'user','计划内容')
 f.db.record(project,chat,'error','错误详情')
 f.db.record(project,chat,'assistant','计划回复')
 f.db.record(project,chat,'agent','其他角色')
 f.close()
 const calls=[]
 const api=service(undefined,f.file,{promptComplete:async args=>{calls.push(args);return '  ## 目标\r\n\r\n\r\n- 计划  '}})
 try{
  const state=()=>api.handle({op:'state',project,chat})
  const before=await state()
  assert.equal(before.summary,null)
  assert.deepEqual(await api.handle({op:'compressSummary',project,chat}),{summary:'## 目标\n\n- 计划',covered:before.messages.at(-1).id})
  assert.equal(calls.length,1)
  const {system,messages,maxTokens}=calls[0]
  assert.match(system,/## 目标/)
  assert.equal(maxTokens,2048)
  assert.deepEqual(messages.map(m=>m.role),['user'])
  assert.match(messages[0].content,/<<<PHARNESS:BEGIN_MESSAGES>>>.*计划内容.*计划回复.*<<<PHARNESS:END_MESSAGES>>>/s)
  // 答复的角色是执行器名（模型或本机助手），同样属于历史；error 不进入摘要。
  // 平时的上下文预算很小也不影响压缩：最早的消息一样要压进去，不能悄悄漏掉。
  assert.match(messages[0].content,/其他角色/)
  assert.match(messages[0].content,/超出预算/)
  assert.doesNotMatch(messages[0].content,/错误详情/)
  assert.deepEqual(await state(),before)
 }finally{await api.close()}
})

test('compressSummary：独立对话使用英文标题并引用旧摘要，保留原摘要',async t=>{
 const api=service(undefined,':memory:',{promptComplete:async({system,messages})=>{
  assert.match(system,/## Goal/)
  assert.match(messages[0].content,/<<<PHARNESS:BEGIN_EXISTING_SUMMARY>>>\n旧摘要\n<<<PHARNESS:END_EXISTING_SUMMARY>>>/)
  return '## Goal\n- Update'
 }})
 t.after(()=>api.close())
 const chat=await api.handle({op:'newStandalone'}),scope='standalone'
 await api.handle({op:'setLang',lang:'en'})
 await api.handle({op:'saveSummary',chat,summary:'旧摘要'})
 await api.handle({op:'message',chat,text:'新消息'})
 const before=await api.handle({op:'state',chat,scope})
 assert.deepEqual(await api.handle({op:'compressSummary',chat,scope}),{summary:'## Goal\n- Update',covered:before.messages.at(-1).id})
 assert.deepEqual(await api.handle({op:'state',chat,scope}),before)
 // 保存这份摘要后，已压进去的消息不再占用上下文；只改文字时范围不变，也不能指向不存在的消息。
 await api.handle({op:'saveSummary',chat,summary:'新摘要',covered:before.messages.at(-1).id})
 let s=await api.handle({op:'state',chat,scope})
 assert.equal(s.context.messages.length,0);assert.equal(s.context.status.shouldWarn,false)
 await api.handle({op:'saveSummary',chat,summary:'改了字'})
 s=await api.handle({op:'state',chat,scope});assert.equal(s.summary.covered,before.messages.at(-1).id)
 await assert.rejects(api.handle({op:'saveSummary',chat,summary:'x',covered:999999}),/摘要覆盖范围无效/)
})

test('compressSummary：无效编号、作用域不符或空对话不调用模型也不写库',async t=>{
 const api=service(undefined,':memory:',{promptComplete:async()=>assert.fail('不应调用模型')})
 t.after(()=>api.close())
 const chat=await api.handle({op:'newStandalone'})
 const project=await api.handle({op:'add',path:process.cwd()})
 const other=await api.handle({op:'new',project})
 const state=()=>api.handle({op:'state',chat,scope:'standalone'})
 const before=await state()
 for(const id of [undefined,0,-1,1.5,String(chat),99999,other])
  await assert.rejects(api.handle({op:'compressSummary',chat:id}),/对话不存在或已切换/)
 await assert.rejects(api.handle({op:'compressSummary',project,chat}),/对话不存在或已切换/)
 await assert.rejects(api.handle({op:'compressSummary',chat}),/当前对话没有可压缩的消息/)
 assert.deepEqual(await state(),before)
})

test('compressSummary：拒绝空白结果并原样抛出模型错误，失败不写库',async t=>{
 const failure=Error('模型不可用')
 let blank=true
 const api=service(undefined,':memory:',{promptComplete:async()=>{if(blank)return ' \r\n ';throw failure}})
 t.after(()=>api.close())
 const chat=await api.handle({op:'newStandalone'})
 await api.handle({op:'message',chat,text:'原始消息'})
 const before=await api.handle({op:'state',chat})
 await assert.rejects(api.handle({op:'compressSummary',chat}),/摘要生成失败，请稍后重试/)
 blank=false
 await assert.rejects(api.handle({op:'compressSummary',chat}),e=>e===failure)
 assert.deepEqual(await api.handle({op:'state',chat}),before)
})

// ---- 5. cast.mjs 工作目录（不实跑 CLI） ----

test('cast：只接受绝对且真实存在的目录，pi-direct 始终隔离',async t=>{
 const f=fixture(t)
 assert.equal(realWorkspace('dsh',f.b),f.b)
 const file=join(f.root,'plain.txt')
 writeFileSync(file,'x')
 for(const dir of ['',undefined,'.',file,join(f.b,'missing')])assert.equal(realWorkspace('dsh',dir),'')
 assert.equal(realWorkspace('pi-direct',f.b),'')
 await assert.rejects(ask('dsh',''),/1 至 16000/)
 await assert.rejects(ask('dsh','x'.repeat(16001)),/1 至 16000/)
})

const image='data:image/png;base64,'+Buffer.from('fake').toString('base64')

test('cast：真实目录不写入、不删除任何内容，问题与图片只在临时目录并被清理',t=>{
 const f=fixture(t)
 // 与临时文件同名的用户文件，用来确认清理不会误删
 writeFileSync(join(f.b,'question.txt'),'用户文件')
 writeFileSync(join(f.b,'reference.png'),'用户图片')
 const before=readdirSync(f.b).sort()
 const job=prepare('dsh','问题',image,f.b)
 assert.equal(job.workspace,f.b)
 assert.ok(!job.task.startsWith(f.b))
 const attachment=join(job.task,'..','reference.png')
 assert.equal(readFileSync(attachment,'utf8'),'fake')
 assert.ok(readFileSync(job.task,'utf8').includes(attachment))
 assert.deepEqual(readdirSync(f.b).sort(),before)
 job.cleanup()
 assert.ok(!existsSync(join(job.task,'..')))
 assert.deepEqual(readdirSync(f.b).sort(),before)
 assert.equal(readFileSync(join(f.b,'question.txt'),'utf8'),'用户文件')
 const empty=join(f.root,'空目录')
 mkdirSync(empty)
 prepare('dsh','问题','',empty).cleanup()
 assert.ok(existsSync(empty))
})

test('cast：没有目录时沿用隔离临时目录，附件放在其中并完整清理',()=>{
 const job=prepare('dsh','问题',image)
 assert.equal(job.real,'')
 assert.deepEqual(readdirSync(job.workspace),['reference.png'])
 assert.match(readFileSync(job.task,'utf8'),/仅可读取工作目录的 reference\.png/)
 job.cleanup()
 assert.ok(!existsSync(join(job.task,'..')))
 assert.throws(()=>prepare('pi-direct','问题',image),/仅支持文本/)
 assert.throws(()=>prepare('dsh','问题','data:text/plain;base64,eA=='),/图片格式/)
})

test('cast：真实目录在回答期间有变动时保留回答并提醒，其他失败仍按错误处理',()=>{
 const stdout='回答正文\n\n[接下来] 核实。\n[会话 ID：dsh:1]\n'
 assert.match(flaggedAnswer({code:3,stdout},'/work'),/^回答正文\n\n\[Pharness 提醒\]/)
 assert.equal(flaggedAnswer({code:3,stdout},''),'')
 assert.equal(flaggedAnswer({code:3,stdout:''},'/work'),'')
 assert.equal(flaggedAnswer({code:2,stdout},'/work'),'')
})

// ---- 6. 浏览器版入口 ----

test('浏览器版可管理独立对话与权限，但不能派发本机助手',async t=>{
 const f=fixture(t)
 const child=spawn(process.execPath,[fileURLToPath(new URL('./server.mjs',import.meta.url))],
  {windowsHide:true,stdio:['ignore','pipe','inherit'],env:{...process.env,PORT:'0',PHARNESS_TEST_DB:join(f.root,'web.sqlite')}})
 const exited=new Promise(done=>child.once('exit',done))
 // 先结束子进程再清理目录，否则 Windows 上数据库文件仍被占用。
 try{
  const url=await new Promise((done,fail)=>{
   child.stdout.once('data',d=>done(String(d).trim()))
   child.once('exit',()=>fail(Error('服务未启动')))
  })
  const post=async msg=>(await fetch(url+'/api',{method:'POST',headers:{'Content-Type':'application/json',Origin:url},body:JSON.stringify(msg)})).json()
  const chat=(await post({op:'newStandalone'})).result
  await post({op:'setWorkdir',chat,path:f.b})
  await post({op:'draft',chat,text:'网页草稿'})
  await post({op:'setPermission',permission:'ask'})
  await post({op:'decideDir',chat,allow:true})
  const {result}=await post({op:'state',scope:'standalone'})
  assert.equal(result.thread.draft,'网页草稿')
  assert.deepEqual(result.thread.access,{scope:'standalone',dir:f.b,mode:'ask',decision:'allow'})
  assert.match((await post({op:'ask',chat,agent:'dsh',text:'问'})).error,/桌面版/)
 }finally{child.kill();await exited}
})

test('全页搜索跨项目与独立对话匹配标题和正文，排除归档与 Bot，返回项目名与片段',t=>{
 const f=fixture(t)
 const p=f.call('add',{path:f.a})
 const pc=f.call('new',{project:p})
 f.call('message',{project:p,chat:pc,text:'部署脚本\n检查 Nginx 反向代理的缓存配置'})
 const sa=f.call('newStandalone')
 f.call('message',{chat:sa,text:'独立对话\n讨论 SQLite WAL 的事务'})
 const other=f.call('newStandalone')
 f.call('message',{chat:other,text:'稍后再看\nnginx 归档内容'})
 f.call('archive',{chat:other})
 // 直接插入一条 Bot 对话：Bot 不属于普通对话历史，搜索不返回。
 const write=new DatabaseSync(f.file)
 write.prepare("INSERT INTO chats(project,title,updated,kind) VALUES(NULL,'Bot 运行日志',?,'bot')").run(Date.now())
 write.close()
 // 标题与正文都参与匹配、ASCII 大小写不敏感；带项目归属。
 const hits=f.call('searchChats',{query:'NGINX'})
 assert.deepEqual(hits.map(x=>x.id),[pc])
 assert.equal(hits[0].title,'部署脚本')
 assert.equal(hits[0].project,p)
 assert.equal(hits[0].projectName,'项目目录')
 assert.match(hits[0].snippet,/检查 Nginx 反向代理的缓存配置/)
 assert.equal(typeof hits[0].updated,'number')
 assert.deepEqual(f.call('searchChats',{query:'部署脚本'}).map(x=>x.id),[pc])
 // 独立对话无项目名，正文命中返回所在片段。
 const solo=f.call('searchChats',{query:'sqlite'})
 assert.deepEqual(solo.map(x=>x.id),[sa])
 assert.equal(solo[0].project,null)
 assert.equal(solo[0].projectName,null)
 assert.match(solo[0].snippet,/SQLite WAL/)
 assert.deepEqual(f.call('searchChats',{query:'nginx 归档'}),[])
 assert.deepEqual(f.call('searchChats',{query:'Bot 运行'}),[])
 assert.deepEqual(f.call('searchChats',{query:'完全不存在的词'}),[])
 // 空关键词按置顶与最近更新列出普通对话，不带片段；前后空白裁剪。
 f.call('pin',{chat:sa})
 const all=f.call('searchChats',{query:''})
 assert.deepEqual(all.map(x=>x.id),[sa,pc])
 assert.ok(all.every(x=>x.snippet===''))
 assert.deepEqual(f.call('searchChats',{query:'  sqlite  '}).map(x=>x.id),[sa])
 // 正文命中在长文本中间时截取片段并在两端加省略号。
 const long='开头'.repeat(40)+'关键词'+'结尾'.repeat(60)
 const sc=f.call('newStandalone')
 f.call('message',{chat:sc,text:'长消息\n'+long})
 const snip=f.call('searchChats',{query:'关键词'}).find(x=>x.id===sc).snippet
 assert.ok(snip.startsWith('…')&&snip.endsWith('…'))
 assert.ok(snip.includes('关键词'))
 // 只有标题命中时没有片段。
 const tc=f.call('newStandalone')
 f.call('message',{chat:tc,text:'普通消息'})
 f.call('rename',{chat:tc,title:'唯一标题词'})
 const th=f.call('searchChats',{query:'唯一标题词'})
 assert.deepEqual(th.map(x=>x.id),[tc])
 assert.equal(th[0].snippet,'')
 // 超长关键词按 200 字符截断，不影响查询。
 assert.deepEqual(f.call('searchChats',{query:'x'.repeat(500)}),[])
})
