import { DatabaseSync } from 'node:sqlite'
import { mkdirSync,realpathSync,statSync,writeFileSync,readFileSync,rmSync,chmodSync } from 'node:fs'
import { join,isAbsolute,basename,dirname } from 'node:path'
import { homedir } from 'node:os'
import { spawn,execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { assembleContext,contextStatus,normalizeSummary,DEFAULT_BUDGET,DEFAULT_MAX_MESSAGES } from './context.mjs'
import { BACKUP_TABLES } from './backup.mjs'

export function storagePath(){
 const base=process.platform==='win32'?process.env.LOCALAPPDATA||join(homedir(),'AppData','Local')
   :process.platform==='darwin'?join(homedir(),'Library','Application Support')
   :process.env.XDG_DATA_HOME||join(homedir(),'.local','share')
 return join(base,'Pharness','projects.sqlite')
}
function required(s,max=120){
 if(typeof s!=='string'||!s.trim()||s.length>max)throw Error('请输入 1 至 '+max+' 个字符')
 return s.trim()
}
function canonical(path){
 if(!isAbsolute(path)) throw Error('请输入绝对目录路径')
 const real=realpathSync.native(path)
 if(!statSync(real).isDirectory())throw Error('请选择文件夹')
 return real
}
// PID 会被操作系统复用：kill(pid,0) 成功不代表进程还是原来的所有者。
// 用进程启动时间辅助判断；取不到（平台不支持、进程已退出、解析失败）一律返回 null，调用方不得猜测。
// 返回值只要求能与同一平台上同一来源的结果相减比较：Linux 为 boot_id 哈希 * 2^40 + 开机后毫秒数
// （不依赖墙上时钟，系统时钟跳变不会改变它；重启后 boot_id 哈希不同，旧记录必然对不上），
// macOS / Windows 为进程创建时间（毫秒时间戳，由系统保留创建时的值，不随之后时钟调整变化）。
const PID_REUSE_TOLERANCE_MS=5000
const LINUX_MS_SPAN=2**40
export function processStartMs(pid){
 if(!Number.isSafeInteger(pid)||pid<=0)return null
 try{
  if(process.platform==='linux'){
   // comm 可能含空格和括号，从最后一个 ')' 之后取字段；rest 从第 3 字段开始，starttime 是第 22 字段。
   const stat=readFileSync('/proc/'+pid+'/stat','utf8')
   const end=stat.lastIndexOf(')')
   if(end<0)return null
   const starttime=Number(stat.slice(end+2).split(' ')[19])
   if(!Number.isFinite(starttime)||starttime<0)return null
   // Linux USER_HZ 恒为 100：starttime 的单位是 10ms。
   const uptimeMs=Math.round(starttime*10)
   if(uptimeMs>=LINUX_MS_SPAN)return null
   const bootId=readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()
   if(!bootId)return null
   let hash=0
   for(let i=0;i<bootId.length;i++)hash=(hash*31+bootId.charCodeAt(i))>>>0
   return (hash%4096)*LINUX_MS_SPAN+uptimeMs
  }
  if(process.platform==='darwin'){
   // 用 UTC 输出并按 UTC 解析，避免本地时区夏令时切换导致同一进程的启动时间被解析成相差一小时。
   const out=execFileSync('ps',['-p',String(pid),'-o','lstart='],{encoding:'utf8',env:{...process.env,LC_ALL:'C',TZ:'UTC'},timeout:2000,windowsHide:true})
   const ms=Date.parse(out.trim()+' UTC')
   return Number.isFinite(ms)?ms:null
  }
  if(process.platform==='win32'){
   // pid 已校验为正整数，拼进命令无注入风险。
   const out=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',
    "(Get-Process -Id "+pid+" -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"],{encoding:'utf8',timeout:3000,windowsHide:true})
   const ms=Date.parse(out.trim())
   return Number.isFinite(ms)?ms:null
  }
  return null
 }catch{return null}
}
// 本进程启动标识按 pidStart 的来源惰性计算：写入 owner_start 与比较本进程自身的 owner_start 用同一个值；
// 同一进程内同一 pidStart 只计算一次，避免 Windows 上每次创建存储都起 PowerShell。
const selfStartCache=new WeakMap()
function selfStart(pidStart,now){
 if(now)return now()
 if(!selfStartCache.has(pidStart)){
  const value=pidStart(process.pid)
  selfStartCache.set(pidStart,value??Math.round(Date.now()-process.uptime()*1000))
 }
 return selfStartCache.get(pidStart)
}
export function openStore(file,initial,options={}){
 const pidStart=options.pidStart??processStartMs
 let ownerStart=null,ownerStartReady=false
 const myStart=()=>{
  if(!ownerStartReady){ownerStart=selfStart(pidStart,options.now);ownerStartReady=true}
  return ownerStart
 }
 if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700})
 const db=new DatabaseSync(file)
 const version=db.prepare('PRAGMA user_version').get().user_version
 if(version>4){db.close();throw Error('数据库版本过高，请升级 Pharness')}
 db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;')
 // v2：项目带目录权限；对话可不属于项目并自带工作目录；prefs 记录全局权限与当前视图。
 const chatsTable=name=>`CREATE TABLE IF NOT EXISTS ${name}(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE,
 title TEXT NOT NULL,draft TEXT DEFAULT '',pin INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,updated INTEGER NOT NULL,workdir TEXT,UNIQUE(project,id));`
 const schema=`CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL,current INTEGER,
 permission TEXT NOT NULL DEFAULT 'full' CHECK(permission IN ('inherit','full','ask','none')));
 ${chatsTable('chats')}
 CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER REFERENCES chats ON DELETE CASCADE NOT NULL,
 role TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS pending_jobs(message INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE, owner_pid INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,
 title TEXT NOT NULL,note TEXT NOT NULL,priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 2),status INTEGER NOT NULL CHECK(status BETWEEN 0 AND 2),
 chat INTEGER REFERENCES chats ON DELETE SET NULL,FOREIGN KEY(project,chat) REFERENCES chats(project,id));
 CREATE TABLE IF NOT EXISTS prefs(id INTEGER PRIMARY KEY,active INTEGER,permission TEXT NOT NULL DEFAULT 'ask',
 view TEXT NOT NULL DEFAULT 'project',standalone INTEGER);
 CREATE TABLE IF NOT EXISTS chat_grants(chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE, path TEXT NOT NULL,
 allowed INTEGER NOT NULL CHECK(allowed IN (0,1)), updated INTEGER NOT NULL, PRIMARY KEY(chat,path));`
 const indexes=`CREATE INDEX IF NOT EXISTS messages_order ON messages(chat,id);
 CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project,status);
 CREATE INDEX IF NOT EXISTS chats_project ON chats(project,archived,pin,updated);
 CREATE INDEX IF NOT EXISTS chats_standalone ON chats(archived,pin,updated) WHERE project IS NULL;`
 // v3：桌面操控的按对话授权、审计与本地资料夹。资料夹的值只在本机使用。
 const desktopTables=`CREATE TABLE IF NOT EXISTS desktop_grants(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 level TEXT NOT NULL CHECK(level IN ('read','control')),updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS desktop_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER,ts INTEGER NOT NULL,op TEXT NOT NULL,
 risk TEXT NOT NULL CHECK(risk IN ('read','control','guard','block')),
 decision TEXT NOT NULL CHECK(decision IN ('allowed','denied','confirmed','cancelled','blocked','failed')),
 target TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '');
 CREATE TABLE IF NOT EXISTS desktop_profile(name TEXT PRIMARY KEY,value TEXT NOT NULL,updated INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS desktop_audit_time ON desktop_audit(id DESC);`
 // v4：常驻 Bot、上下文摘要与调度/通道/运行记录；消息仍复用 chats/messages。
 // chats.kind 为可空列：NULL/'chat' 是普通对话，'bot' 是 Bot 长会话。
 const botTables=`CREATE TABLE IF NOT EXISTS chat_summaries(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 summary TEXT NOT NULL,source INTEGER,source_title TEXT NOT NULL DEFAULT '',updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_config(bot INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 name TEXT NOT NULL,instructions TEXT NOT NULL DEFAULT '',model TEXT NOT NULL DEFAULT 'api-auto',paused INTEGER NOT NULL DEFAULT 0,workdir TEXT,created INTEGER NOT NULL,avatar TEXT);
 CREATE TABLE IF NOT EXISTS bot_schedules(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 label TEXT NOT NULL DEFAULT '',rule TEXT NOT NULL,timezone TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,next_at INTEGER,last_at INTEGER,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_channels(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('in_app','telegram')),name TEXT NOT NULL,config TEXT NOT NULL DEFAULT '{}',secret TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,UNIQUE(bot,kind,name));
 CREATE TABLE IF NOT EXISTS bot_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 schedule INTEGER REFERENCES bot_schedules ON DELETE SET NULL,kind TEXT NOT NULL CHECK(kind IN ('schedule','manual','channel')),
 status TEXT NOT NULL CHECK(status IN ('running','done','failed','skipped','awaiting_human')),started INTEGER NOT NULL,ended INTEGER,
 error TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS bot_schedules_due ON bot_schedules(enabled,next_at);
 CREATE INDEX IF NOT EXISTS bot_runs_bot ON bot_runs(bot,id DESC);`
 if(version<2){
   // v1→v2 在单个事务内完成：重建 chats 并保留全部 id，projects/prefs 只增列，不触碰模型表。
   // 每一步都先看实际列，两个进程同时升级时后到的一方不会重复迁移。
   const has=(table,column)=>db.prepare('PRAGMA table_info('+table+')').all().some(x=>x.name===column)
   db.exec('PRAGMA foreign_keys=OFF')
   db.exec('BEGIN IMMEDIATE')
   try{
     db.exec(schema)
     if(!has('projects','permission'))db.exec("ALTER TABLE projects ADD COLUMN permission TEXT NOT NULL DEFAULT 'full' CHECK(permission IN ('inherit','full','ask','none'))")
     if(!has('chats','workdir')){
       // 保留自增计数：已删除对话的编号不会被新对话重新使用。
       const seq=db.prepare("SELECT seq FROM sqlite_sequence WHERE name='chats'").get()?.seq??0
       db.exec(chatsTable('chats_v2')+`
         INSERT INTO chats_v2(id,project,title,draft,pin,archived,updated) SELECT id,project,title,draft,pin,archived,updated FROM chats;
         DROP TABLE chats;
         ALTER TABLE chats_v2 RENAME TO chats;
         DELETE FROM sqlite_sequence WHERE name='chats';`)
       db.prepare("INSERT INTO sqlite_sequence(name,seq) VALUES('chats',?)").run(seq)
     }
     for(const [column,type] of [['permission',"TEXT NOT NULL DEFAULT 'ask'"],['view',"TEXT NOT NULL DEFAULT 'project'"],['standalone','INTEGER']])
       if(!has('prefs',column))db.exec('ALTER TABLE prefs ADD COLUMN '+column+' '+type)
     db.exec('PRAGMA user_version=2; COMMIT')
   }catch(e){db.exec('ROLLBACK');db.close();throw e}
 }
 if(version<3){
   // v2→v3 单事务：prefs 只增列，其余为新表。逐列检查，重复执行或两个进程同时升级都安全。
   db.exec('BEGIN IMMEDIATE')
   try{
     const columns=db.prepare('PRAGMA table_info(prefs)').all().map(x=>x.name)
     for(const [column,type] of [
       ['desktop',"TEXT NOT NULL DEFAULT 'ask' CHECK(desktop IN ('off','ask','read','control'))"],
       ['desktop_risk',"TEXT NOT NULL DEFAULT 'guard' CHECK(desktop_risk IN ('guard','ask','allow'))"],
       ['desktop_image',"TEXT NOT NULL DEFAULT 'redacted' CHECK(desktop_image IN ('off','redacted','full'))"],
       ['onboarded','INTEGER NOT NULL DEFAULT 0']])
       if(!columns.includes(column))db.exec('ALTER TABLE prefs ADD COLUMN '+column+' '+type)
     db.exec(desktopTables)
     db.exec('PRAGMA user_version=3; COMMIT')
   }catch(e){db.exec('ROLLBACK');db.close();throw e}
 }
 if(version<4){
  // v3→v4 单事务：chats 只增可空列 kind，其余为新表。逐列检查，重复执行或两个进程同时升级都安全。
  db.exec('BEGIN IMMEDIATE')
  try{
   if(!db.prepare('PRAGMA table_info(chats)').all().some(x=>x.name==='kind'))
    db.exec("ALTER TABLE chats ADD COLUMN kind TEXT CHECK(kind IS NULL OR kind IN ('chat','bot'))")
   db.exec(botTables)
   db.exec('PRAGMA user_version=4; COMMIT')
  }catch(e){db.exec('ROLLBACK');db.close();throw e}
 }
 db.exec('PRAGMA foreign_keys=ON;'+schema+indexes+desktopTables+botTables)
 // 向后兼容补列：owner_start 记录所有者进程启动时间（毫秒），prefs.lang 记录界面语言，NULL 表示旧版本写入。
 // 可空列不提升 user_version：旧版本不含此列的 INSERT/SELECT 仍能正常读写。
 // 必须放在所有迁移之后：v1→v2 的 CREATE TABLE IF NOT EXISTS 不会改已有表，这里统一补上。
 // 事务内先查列再补，两个进程同时打开时后到的一方不会重复 ALTER。
 db.exec('BEGIN IMMEDIATE')
 try{
  if(!db.prepare('PRAGMA table_info(pending_jobs)').all().some(x=>x.name==='owner_start'))
   db.exec('ALTER TABLE pending_jobs ADD COLUMN owner_start INTEGER')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='lang'))
   db.exec('ALTER TABLE prefs ADD COLUMN lang TEXT')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_budget'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_budget INTEGER')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_max_messages'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_max_messages INTEGER')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='close_action'))
   db.exec("ALTER TABLE prefs ADD COLUMN close_action TEXT CHECK(close_action IS NULL OR close_action IN ('minimize','quit'))")
  if(!db.prepare('PRAGMA table_info(bot_config)').all().some(x=>x.name==='avatar'))
   db.exec('ALTER TABLE bot_config ADD COLUMN avatar TEXT')
  db.exec('COMMIT')
 }catch(e){db.exec('ROLLBACK');db.close();throw e}
 // 模型目录只新增表，自身不改变 user_version。
 const models=modelCatalog(db)
 const one=(sql,...a)=>db.prepare(sql).get(...a)
 const all=(sql,...a)=>db.prepare(sql).all(...a)
 const run=(sql,...a)=>db.prepare(sql).run(...a)
 function project(id){
   const p=one('SELECT * FROM projects WHERE id=?',id??0)
   if(!p)throw Error('项目不存在')
   return p
 }
 function chat(p,c){
   const item=p==null?one('SELECT * FROM chats WHERE project IS NULL AND id=?',c??0):one('SELECT * FROM chats WHERE project=? AND id=?',p,c??0)
   if(!item)throw Error(p==null?'当前对话不存在':'当前项目没有此对话')
   return item
 }
 // 项目对话先确认项目存在；独立对话（p 为空）只在 project IS NULL 中查找，两侧互不可见。
 function scopedChat(p,c){
   if(p!=null)project(p)
   return chat(p,c)
 }
 // 只更新给出的列，不能重置同一行的其他设置。
 function prefsSet(patch){
   run('INSERT INTO prefs(id) VALUES(1) ON CONFLICT(id) DO NOTHING')
   const keys=Object.keys(patch)
   run('UPDATE prefs SET '+keys.map(k=>k+'=?').join(',')+' WHERE id=1',...Object.values(patch))
 }
 // 上下文预算与条数：存入 prefs，可空；缺失或非法时回到默认值。
 function contextLimits(){
   const row=one('SELECT context_budget,context_max_messages FROM prefs WHERE id=1')
   const budget=Number.isInteger(row?.context_budget)&&row.context_budget>0?row.context_budget:DEFAULT_BUDGET
   const maxMessages=Number.isInteger(row?.context_max_messages)&&row.context_max_messages>0?row.context_max_messages:DEFAULT_MAX_MESSAGES
   return {budget,maxMessages}
 }
 function summaryRow(chatId){
   const row=one('SELECT summary,source,source_title,updated FROM chat_summaries WHERE chat=?',chatId)
   if(!row)return null
   return {summary:row.summary,source:row.source,sourceTitle:row.source_title,updated:row.updated}
 }
 // 界面“本轮上下文”与模型/本机助手共用同一份装配结果（摘要 + 最近消息）。
 function threadContext(messages,summary,limits){
   const prior=messages.filter(m=>m.role!=='pending'&&m.role!=='error')
   const opts={summary:summary?.summary||'',messages:prior,budget:limits.budget,maxMessages:limits.maxMessages}
   const assembled=assembleContext(opts)
   return {summary:assembled.summary,messages:assembled.messages,meta:assembled.meta,status:contextStatus(opts)}
 }
 function select(p){prefsSet({active:p,view:'project'})}
 function add(path){
   const real=canonical(path)
   run('INSERT OR IGNORE INTO projects(path,name) VALUES(?,?)',real,basename(real)||real)
   const id=one('SELECT id FROM projects WHERE path=?',real).id
   select(id);return id
 }
 // 记住当前视图与当前对话，重启后恢复。
 function show(p,c){
   if(p==null){prefsSet({view:'standalone',standalone:c});return}
   run('UPDATE projects SET current=? WHERE id=?',c,p)
   prefsSet({view:'project'})
 }
 // 决定 Pharness 是否把目录交给本机助手。这不是操作系统沙箱。
 function access(p,c){
   const t=scopedChat(p,c),owner=p==null?null:project(p)
   const global=one('SELECT permission FROM prefs WHERE id=1')?.permission||'ask'
   const dir=owner?owner.path:t.workdir||null
   const mode=owner&&owner.permission!=='inherit'?owner.permission:global
   let decision='none'
   if(dir&&mode==='full')decision='allow'
   if(dir&&mode==='ask'){
     const grant=one('SELECT allowed FROM chat_grants WHERE chat=? AND path=?',t.id,dir)
     if(grant)decision=grant.allowed?'allow':'deny'
   }
   return {scope:owner?'project':'standalone',dir,mode,decision}
 }
 function transact(fn){
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }
 // Identifiers come only from the fixed backup list and the local SQLite schema.
 const tableColumns=table=>all('PRAGMA table_info('+table+')')
 function exportTables(){
   return Object.fromEntries(BACKUP_TABLES.map(table=>{
     const columns=tableColumns(table)
     const keys=columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name)
     return [table,columns.length?all('SELECT * FROM '+table+' ORDER BY '+keys.join(',')):[]]
   }))
 }
 function backupRoots(){
   const read=(table,column)=>{try{return one('SELECT '+column+' FROM '+table+' WHERE id=1')?.[column]||''}catch{return ''}}
   return {notes:read('kb_vault','path'),memory:read('ph_memory','root')}
 }
 function importTables({data,decisions={}}){
   return transact(()=>{
     const tables=exportTables()
     const empty=['projects','chats','messages','tasks','kb_items','model_connections','model_entries'].every(t=>!tables[t].length)
     const counterKey=t=>t==='model_connections'?'connections':t==='model_entries'?'entries':t
     const counts=()=>Object.fromEntries([...BACKUP_TABLES,'connections','entries'].map(t=>[t,0]))
     const result={remapped:!empty,imported:counts(),updated:counts(),skipped:counts()}
     const count=(category,table,n=1)=>{
       result[category][table]+=n
       if(counterKey(table)!==table)result[category][counterKey(table)]+=n
     }
     const rows=table=>data[table]||[]
     const maps={projects:new Map(),chats:new Map(),schedules:new Map(),connections:new Map()}
     const mapped=(map,id)=>id==null?null:map.get(String(id))??null
     const overwrite=(kind,key)=>Object.hasOwn(decisions,kind+':'+key)&&decisions[kind+':'+key]==='overwrite'
     const columns=new Map(BACKUP_TABLES.map(t=>[t,tableColumns(t).map(c=>c.name)]))
     function insert(table,row,mode='INSERT',preserveId=empty){
       const keys=columns.get(table).filter(k=>Object.hasOwn(row,k)&&(preserveId||k!=='id'))
       const info=run(mode+' INTO '+table+' ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')',...keys.map(k=>row[k]))
       count(info.changes?'imported':'skipped',table)
       return Number(info.lastInsertRowid)
     }
     const existingProjects=new Map(tables.projects.map(r=>[r.path,r]))
     for(const row of rows('projects')){
       const old=existingProjects.get(row.path)
       if(old){
         if(!overwrite('project',row.path)){count('skipped','projects');continue}
         run('UPDATE projects SET name=?,permission=? WHERE id=?',row.name,row.permission,old.id)
         maps.projects.set(String(row.id),old.id);count('updated','projects')
       }else maps.projects.set(String(row.id),insert('projects',{...row,current:null}))
     }
     for(const row of rows('chats')){
       const project=mapped(maps.projects,row.project)
       if(row.project!=null&&project==null){count('skipped','chats');continue}
       maps.chats.set(String(row.id),insert('chats',{...row,project}))
     }
     for(const row of rows('projects')){
       // Preserve the current selection of an overwritten project.
       if(existingProjects.has(row.path))continue
       const id=mapped(maps.projects,row.id),current=mapped(maps.chats,row.current)
       if(id!=null&&current!=null&&rows('chats').some(c=>String(c.id)===String(row.current)&&String(c.project)===String(row.id)))
         run('UPDATE projects SET current=? WHERE id=?',current,id)
     }
     for(const row of rows('messages')){
       const chat=mapped(maps.chats,row.chat)
       if(chat==null){count('skipped','messages');continue}
       insert('messages',{...row,chat})
     }
     for(const row of rows('tasks')){
       const project=mapped(maps.projects,row.project)
       if(project==null){count('skipped','tasks');continue}
       insert('tasks',{...row,project,chat:mapped(maps.chats,row.chat)})
     }
     for(const table of ['chat_grants','desktop_grants','chat_summaries'])for(const row of rows(table)){
       const chat=mapped(maps.chats,row.chat)
       if(chat==null){count('skipped',table);continue}
       insert(table,{...row,chat,...(table==='chat_summaries'?{source:mapped(maps.chats,row.source)}:{})},'INSERT OR REPLACE')
     }
     for(const row of rows('desktop_audit'))insert('desktop_audit',{...row,chat:mapped(maps.chats,row.chat)})
     for(const table of ['bot_config','bot_schedules','bot_channels','bot_runs'])for(const row of rows(table)){
       const bot=mapped(maps.chats,row.bot)
       if(bot==null){count('skipped',table);continue}
       const id=insert(table,{...row,bot,...(table==='bot_runs'?{schedule:mapped(maps.schedules,row.schedule)}:{})})
       if(table==='bot_schedules')maps.schedules.set(String(row.id),id)
     }
     const existingConnections=new Map(tables.model_connections.map(r=>[r.base,r]))
     const existingEntries=new Map(tables.model_entries.map(r=>[String(r.connection)+' / '+r.name,r]))
     const incomingConnections=new Map(rows('model_connections').map(r=>[String(r.id),r]))
     for(const row of rows('model_connections')){
       const old=existingConnections.get(row.base)
       if(old){
         if(!overwrite('connection',row.base)){count('skipped','model_connections');continue}
         run("UPDATE model_connections SET label=?,updated=?,status='active',secret=? WHERE id=?",row.label,row.updated,row.secret||old.secret,old.id)
         maps.connections.set(String(row.id),old.id);count('updated','model_connections')
       }else maps.connections.set(String(row.id),insert('model_connections',row))
     }
     for(const row of rows('model_entries')){
       const connection=mapped(maps.connections,row.connection)
       if(connection==null){count('skipped','model_entries');continue}
       const base=incomingConnections.get(String(row.connection))?.base
       const oldConnection=existingConnections.get(base)
       const old=oldConnection&&existingEntries.get(String(oldConnection.id)+' / '+row.name)
       if(old){
         if(!overwrite('entry',base+' / '+row.name)){count('skipped','model_entries');continue}
         const keys=['quality','cost','reasoning','vision','tools','source','enabled','edited','updated']
         run('UPDATE model_entries SET '+keys.map(k=>k+'=?').join(',')+' WHERE id=?',...keys.map(k=>row[k]),old.id)
         count('updated','model_entries')
       }else insert('model_entries',{...row,connection})
     }
     if(empty){
       run('DELETE FROM prefs');run('DELETE FROM desktop_profile')
       for(const row of rows('prefs'))insert('prefs',row)
     }else count('skipped','prefs',rows('prefs').length)
     for(const row of rows('desktop_profile'))insert('desktop_profile',row,empty?'INSERT':'INSERT OR IGNORE')
     for(const row of rows('kb_items'))insert('kb_items',row)
     count('skipped','kb_vault',rows('kb_vault').length)
     return result
   })
 }
 function interrupt(message){
   run("UPDATE messages SET role='error',body=? WHERE id=? AND role='pending'",'上次调用已中断，未自动重发。',message)
   run('DELETE FROM pending_jobs WHERE message=?',message)
 }
 // A concurrent desktop or web process may share this file. Only recover dead workers.
 // 恢复判断：先看 PID 是否存活（ESRCH 即中断），再用 owner_start 核对启动时间。
 // 本进程 PID 也要核对 owner_start：旧进程崩溃后它的 PID 可能正好被现在这个进程复用。
 // 相差超过容差才判定 PID 被复用；owner_start 为 NULL（旧库）或取不到启动时间时保留，宁可漏杀不可误杀。
 // OS 启动时间查询可能起子进程，放在写事务之外计算；任何异常都不阻断打开。
 const stale=[]
 const startCache=new Map()
 const lookupStart=pid=>{
   if(!startCache.has(pid))startCache.set(pid,pidStart(pid))
   return startCache.get(pid)
 }
 for(const job of all('SELECT message,owner_pid,owner_start FROM pending_jobs')){
   try{
     if(job.owner_pid===process.pid){
       if(job.owner_start!=null&&Math.abs(job.owner_start-myStart())>PID_REUSE_TOLERANCE_MS)stale.push(job.message)
       continue
     }
     let gone=false
     try{process.kill(job.owner_pid,0)}catch(e){gone=e.code==='ESRCH'}
     if(gone){stale.push(job.message);continue}
     if(job.owner_start==null)continue
     const actual=lookupStart(job.owner_pid)
     if(actual!=null&&Math.abs(actual-job.owner_start)>PID_REUSE_TOLERANCE_MS)stale.push(job.message)
   }catch{}
 }
 transact(()=>{
   for(const message of stale)interrupt(message)
   run('UPDATE projects SET current=NULL WHERE current IS NOT NULL AND NOT EXISTS(SELECT 1 FROM chats WHERE chats.id=projects.current AND chats.project=projects.id)')
 })
 const owned=new Set()
 function begin({project:p,chat:c,agent,text}){
   const id=transact(()=>{
     const t=chat(p,c)
     if(t.archived)throw Error('请先恢复已归档的对话')
     if(typeof agent!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(agent)||['user','pending','error'].includes(agent))throw Error('请选择本机助手')
     if(one("SELECT 1 FROM messages WHERE chat=? AND role='pending'",c))throw Error('这个对话已有助手正在回复，请稍候')
     required(text,16000)
     call({op:'message',project:p,chat:c,text})
     const id=run("INSERT INTO messages(chat,role,body,created) VALUES(?,'pending',?,?)",c,agent,Date.now()).lastInsertRowid
     run('INSERT INTO pending_jobs(message,owner_pid,owner_start) VALUES(?,?,?)',id,process.pid,myStart())
     return id
   })
   owned.add(id)
   return id
 }
 function finish(p,c,id,role,text){
   if(!owned.has(id))return
   transact(()=>{
     // The user may have changed projects or deleted the chat while the agent ran.
     const result=run(`UPDATE messages SET role=?,body=? WHERE id=? AND chat=? AND role='pending'
       AND EXISTS(SELECT 1 FROM chats WHERE id=? AND project IS ?)`,role,text,id,c,c,p??null)
     if(result.changes)run('UPDATE chats SET updated=? WHERE id=? AND project IS ?',Date.now(),c,p??null)
     run('DELETE FROM pending_jobs WHERE message=?',id)
   })
   owned.delete(id)
 }
 function close(){
   if(owned.size)transact(()=>{for(const id of owned)interrupt(id)})
   owned.clear()
   db.close()
 }
 // 首次只登记初始项目，不注入任何示例任务。
 if(initial)transact(()=>{
   if(one('SELECT id FROM projects LIMIT 1'))return
   add(initial)
 })
 // 桌面操控的存取。对话只按编号查找，独立对话与项目对话相同。
 const oneOf=(v,list,message)=>{if(!list.includes(v))throw Error(message);return v}
 function desktopChat(id){
   if(!Number.isSafeInteger(id)||!one('SELECT 1 FROM chats WHERE id=?',id))throw Error('当前对话不存在')
   return id
 }
 const profileNames=()=>all('SELECT name FROM desktop_profile ORDER BY name').map(x=>x.name)
 const botSelect="SELECT c.bot AS id,c.name,t.title,c.instructions,c.model,c.paused,c.workdir,c.created,c.avatar,t.updated FROM bot_config c JOIN chats t ON t.id=c.bot WHERE t.kind='bot'"
 const runColumns='id,schedule,kind,status,started,ended,error,summary'
 function botPatch(input){
   const patch={}
   if(Object.hasOwn(input,'name')){
     if(typeof input.name!=='string'||!input.name.trim()||input.name.trim().length>80)throw Error('Bot 名称需为 1 至 80 个字符')
     patch.name=input.name.trim()
   }
   if(Object.hasOwn(input,'instructions')){
     if(typeof input.instructions!=='string'||input.instructions.length>20000)throw Error('Bot 指令过长')
     patch.instructions=input.instructions
   }
   if(Object.hasOwn(input,'model')){
     const model=input.model===undefined?'api-auto':input.model
     if(typeof model!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(model))throw Error('无效的 Bot 模型')
     patch.model=model
   }
   if(Object.hasOwn(input,'workdir')){
     if(input.workdir!=null&&(typeof input.workdir!=='string'||input.workdir.trim().length>4096))throw Error('工作目录路径无效')
     patch.workdir=input.workdir?.trim()||null
   }
   if(Object.hasOwn(input,'avatar')){
     const v=input.avatar
     if(v==null)patch.avatar=null
     else if(typeof v!=='string')throw Error('无效的 Bot 头像')
     else{
       const raw=v.trim()
       if(raw==='')patch.avatar=null
       else if(/^bot-[1-6]$/.test(raw)||(raw.length<=400000&&/^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/]+=*$/.test(raw)))patch.avatar=raw
       else throw Error('无效的 Bot 头像')
     }
   }
   if(Object.hasOwn(input,'paused'))patch.paused=+!!input.paused
   return patch
 }
 // SQL identifiers come only from fixed allowlists; values are always bound parameters.
 function botWrite(table,id,patch,allowed){
   const keys=allowed.filter(k=>Object.hasOwn(patch,k))
   if(keys.length)run('UPDATE '+table+' SET '+keys.map(k=>k+'=?').join(',')+' WHERE '+(table==='bot_config'?'bot':'id')+'=?',...keys.map(k=>patch[k]),id)
 }
 function requireSchedule(id){
   const row=bots.schedule(id)
   if(!row)throw Error('定时规则不存在')
   return row
 }
 const bots={
   list:()=>all(botSelect+' ORDER BY c.created DESC,c.bot DESC'),
   get(id){const row=one(botSelect+' AND c.bot=?',id??null);if(!row)throw Error('Bot 不存在');return row},
   create({name,instructions='',model='api-auto',workdir=null,avatar=null}){
     const patch=botPatch({name,instructions,model,workdir,avatar}),now=Date.now()
     return transact(()=>{
       const id=Number(run("INSERT INTO chats(project,kind,title,draft,pin,archived,updated,workdir) VALUES(NULL,'bot',?,'',0,0,?,?)",patch.name,now,patch.workdir).lastInsertRowid)
       run('INSERT INTO bot_config(bot,name,instructions,model,paused,workdir,created,avatar) VALUES(?,?,?,?,0,?,?,?)',id,patch.name,patch.instructions,patch.model,patch.workdir,now,patch.avatar??null)
       return {id}
     })
   },
   update(id,input){
     return transact(()=>{
       bots.get(id)
       const patch=botPatch(input)
       botWrite('bot_config',id,patch,['name','instructions','model','workdir','paused','avatar'])
       const chatPatch={updated:Date.now()}
       if(Object.hasOwn(patch,'name'))chatPatch.title=patch.name
       if(Object.hasOwn(patch,'workdir'))chatPatch.workdir=patch.workdir
       botWrite('chats',id,chatPatch,['title','workdir','updated'])
       return {id}
     })
   },
   remove(id){bots.get(id);run('DELETE FROM chats WHERE id=?',id)},
   setPaused(id,paused){bots.get(id);run('UPDATE bot_config SET paused=? WHERE bot=?',+!!paused,id);return {paused:!!paused}},
   listSchedules:bot=>all('SELECT id,bot,label,rule,timezone,enabled,next_at,last_at,created FROM bot_schedules WHERE bot=? ORDER BY id ASC',bot??null),
   schedule:id=>one('SELECT id,bot,label,rule,timezone,enabled,next_at,last_at,created FROM bot_schedules WHERE id=?',id??null)??null,
   addSchedule({bot,label='',rule,timezone='',enabled=true,nextAt=null,created=Date.now()}){
     bots.get(bot)
     return {id:Number(run('INSERT INTO bot_schedules(bot,label,rule,timezone,enabled,next_at,created) VALUES(?,?,?,?,?,?,?)',bot,label,rule,timezone,+!!enabled,nextAt,created).lastInsertRowid)}
   },
   updateSchedule(id,patch){
     requireSchedule(id)
     const values={...patch}
     if(Object.hasOwn(values,'enabled'))values.enabled=+!!values.enabled
     botWrite('bot_schedules',id,values,['label','rule','timezone','enabled','next_at','last_at'])
     return {id}
   },
   removeSchedule(id){requireSchedule(id);run('DELETE FROM bot_schedules WHERE id=?',id)},
   setScheduleNext(id,patch){
     const values={}
     for(const [from,to] of [['nextAt','next_at'],['lastAt','last_at'],['enabled','enabled']])if(Object.hasOwn(patch,from))values[to]=patch[from]
     return bots.updateSchedule(id,values)
   },
   due:now=>all('SELECT s.* FROM bot_schedules s JOIN bot_config c ON c.bot=s.bot WHERE s.enabled=1 AND s.next_at IS NOT NULL AND s.next_at<=? AND c.paused=0 ORDER BY s.next_at ASC,s.id ASC',now),
   runs(bot,limit=20){
     const count=Number.isFinite(limit)?Math.min(100,Math.max(1,Math.trunc(limit))):20
     return all('SELECT '+runColumns+' FROM bot_runs WHERE bot=? ORDER BY id DESC LIMIT ?',bot??null,count)
   },
   lastRun:bot=>one('SELECT '+runColumns+' FROM bot_runs WHERE bot=? ORDER BY id DESC LIMIT 1',bot??null)??null,
   lastScheduledRun:bot=>one("SELECT "+runColumns+" FROM bot_runs WHERE bot=? AND kind='schedule' AND status!='skipped' ORDER BY id DESC LIMIT 1",bot??null)??null,
   startRun({bot,schedule=null,kind,status='running',started,ended=null,error='',summary=''}){
     return {id:Number(run('INSERT INTO bot_runs(bot,schedule,kind,status,started,ended,error,summary) VALUES(?,?,?,?,?,?,?,?)',bot,schedule,kind,status,started,ended,error,summary).lastInsertRowid)}
   },
   recordRun(row){return bots.startRun({...row,ended:row.ended??row.started})},
   finishRun(id,patch){botWrite('bot_runs',id,patch,['status','ended','error','summary'])},
   runsSince:(bot,since)=>Number(one("SELECT count(*) AS n FROM bot_runs WHERE bot=? AND kind='schedule' AND status!='skipped' AND started>=?",bot,since).n),
   language:()=>one('SELECT lang FROM prefs WHERE id=1')?.lang==='zh'?'zh':'en'
 }
 function desktopPrefs(){
   const row=one('SELECT desktop,desktop_risk,desktop_image,onboarded,close_action FROM prefs WHERE id=1')
   return {desktop:row?.desktop??'ask',risk:row?.desktop_risk??'guard',image:row?.desktop_image??'redacted',onboarded:!!row?.onboarded,
     closeAction:row?.close_action==='quit'?'quit':'minimize',
     grants:all('SELECT chat,level,updated FROM desktop_grants ORDER BY chat'),profile:profileNames()}
 }
 const desktopOps={
   desktopPrefs,
   desktopSetPref(a){
     const bad='桌面操控设置无效',patch={}
     if(a.mode!==undefined)patch.desktop=oneOf(a.mode,['off','ask','read','control'],bad)
     if(a.risk!==undefined)patch.desktop_risk=oneOf(a.risk,['guard','ask','allow'],bad)
     if(a.image!==undefined)patch.desktop_image=oneOf(a.image,['off','redacted','full'],bad)
     if(a.onboarded!==undefined)patch.onboarded=+oneOf(a.onboarded,[true,false],bad)
     if(a.closeAction!==undefined)patch.close_action=oneOf(a.closeAction,['minimize','quit'],'关闭行为设置无效')
     if(Object.keys(patch).length)prefsSet(patch)
     return desktopPrefs()
   },
   desktopGrantSet(a){
     const id=desktopChat(a.chat),level=oneOf(a.level,['read','control',null],'桌面授权级别无效')
     if(level===null)run('DELETE FROM desktop_grants WHERE chat=?',id)
     else run(`INSERT INTO desktop_grants(chat,level,updated) VALUES(?,?,?)
       ON CONFLICT(chat) DO UPDATE SET level=excluded.level,updated=excluded.updated`,id,level,Date.now())
     return {chat:id,level}
   },
   desktopGrantGet(a){return {level:one('SELECT level FROM desktop_grants WHERE chat=?',desktopChat(a.chat))?.level??null}},
   // 动作名用 action 传入：op 已是命令名，同一对象里放不下两个。读取时仍以 op 返回。
   desktopAuditAdd(a){
     const bad='桌面审计记录无效',text=(v,max)=>Array.from(String(v??'')).slice(0,max).join('')
     oneOf(a.risk,['read','control','guard','block'],bad)
     oneOf(a.decision,['allowed','denied','confirmed','cancelled','blocked','failed'],bad)
     if(typeof a.action!=='string'||!a.action||a.action.length>40||a.chat!=null&&!Number.isSafeInteger(a.chat))throw Error(bad)
     const id=run('INSERT INTO desktop_audit(chat,ts,op,risk,decision,target,detail) VALUES(?,?,?,?,?,?,?)',
       a.chat??null,Date.now(),a.action,a.risk,a.decision,text(a.target,120),text(a.detail,2000)).lastInsertRowid
     run('DELETE FROM desktop_audit WHERE id NOT IN (SELECT id FROM desktop_audit ORDER BY id DESC LIMIT 1000)')
     return {id:Number(id)}
   },
   desktopAuditList(a){
     const limit=Math.min(1000,Math.max(1,Math.trunc(Number(a.limit??200))||200))
     return {items:all('SELECT id,chat,ts,op,risk,decision,target,detail FROM desktop_audit ORDER BY id DESC LIMIT ?',limit)}
   },
   desktopAuditClear(){return {cleared:Number(run('DELETE FROM desktop_audit').changes)}},
   desktopProfileList(){return {names:profileNames()}},
   desktopProfileSet(a){
     if(typeof a.name!=='string'||!/^[\p{L}\p{N}_-]{1,40}$/u.test(a.name))throw Error('字段名只能包含文字、数字、下划线和短横线，最多 40 字')
     if(typeof a.value!=='string'||a.value.length>2000)throw Error('字段值不能超过 2000 字')
     run(`INSERT INTO desktop_profile(name,value,updated) VALUES(?,?,?)
       ON CONFLICT(name) DO UPDATE SET value=excluded.value,updated=excluded.updated`,a.name,a.value,Date.now())
     return {names:profileNames()}
   },
   desktopProfileDelete(a){run('DELETE FROM desktop_profile WHERE name=?',String(a.name??''));return {names:profileNames()}},
   // 含真实值：只供 desktop.mjs 在本机展开占位符与脱敏，service.handle 会拒绝转发。
   desktopProfileValues(){return {values:Object.fromEntries(all('SELECT name,value FROM desktop_profile ORDER BY name').map(x=>[x.name,x.value]))}}
 }
 function call(a){
   const p=a.project,c=a.chat,now=Date.now()
   if(Object.hasOwn(desktopOps,a.op))return desktopOps[a.op](a)
   if(a.op==='add')return add(required(a.path,4096))
   // 供自动更新判断是否仍有运行中的助手任务。
   if(a.op==='pendingCount')return Number(all('SELECT count(*) AS n FROM pending_jobs')[0].n)
   if(a.op==='setPermission'){
     if(!['full','ask','none'].includes(a.permission))throw Error('全局权限需为 full、ask 或 none')
     prefsSet({permission:a.permission});return
   }
   if(a.op==='setLang'){
     if(a.lang!=='en'&&a.lang!=='zh')throw Error('请选择支持的语言')
     prefsSet({lang:a.lang})
     return {settings:{lang:a.lang}}
   }
   if(a.op==='setContextLimits'){
     const budget=Number(a.budget),maxMessages=Number(a.maxMessages)
     if(!Number.isInteger(budget)||budget<100||budget>200000)throw Error('上下文预算需为 100 至 200000 的整数')
     if(!Number.isInteger(maxMessages)||maxMessages<1||maxMessages>50)throw Error('上下文消息条数需为 1 至 50 的整数')
     prefsSet({context_budget:budget,context_max_messages:maxMessages})
     return {settings:{context:{budget,maxMessages}}}
   }
   if(a.op==='newStandalone'){
     const id=run("INSERT INTO chats(project,title,updated) VALUES(NULL,'新对话',?)",now).lastInsertRowid
     prefsSet({view:'standalone',standalone:id});return id
   }
   // 归档对话集中给设置页查看：不带项目、只列普通对话，最近更新的在前。
   if(a.op==='archivedChats'){
     return all(`SELECT c.id,c.title,c.updated,c.project,p.name AS projectName FROM chats c
       LEFT JOIN projects p ON p.id=c.project
       WHERE c.archived=1 AND (c.kind IS NULL OR c.kind='chat')
       ORDER BY c.updated DESC,c.id DESC`)
   }
   // 独立对话迁入项目：复用已有项目目录或为新目录建项目，消息与设置随对话保留。
   if(a.op==='chatToProject'){
     const item=chat(null,c)
     if(item.kind==='bot')throw Error('Bot 对话不能转为项目对话')
     if(item.archived)throw Error('请先恢复已归档的对话')
     let target
     if(a.project!=null){project(a.project);target=a.project}
     else if(String(a.path??'').trim())target=add(required(a.path,4096))
     else throw Error('请选择项目文件夹')
     run('UPDATE chats SET project=?,workdir=NULL WHERE id=?',target,c)
     run('DELETE FROM chat_grants WHERE chat=?',c)
     run(`UPDATE prefs SET standalone=(SELECT id FROM chats WHERE project IS NULL AND archived=0
       AND (kind IS NULL OR kind='chat') ORDER BY pin DESC,updated DESC,id DESC LIMIT 1) WHERE id=1 AND standalone=?`,c)
     show(target,c)
     return {project:target,chat:c}
   }
   // 项目对话迁回独立对话：目录保留为该对话的工作目录，项目的当前对话指向下一个。
   if(a.op==='chatToStandalone'){
     if(p==null)throw Error('当前对话不在项目中')
     const item=scopedChat(p,c)
     if(item.kind==='bot')throw Error('Bot 对话不能转为普通对话')
     if(item.archived)throw Error('请先恢复已归档的对话')
     const owner=project(p)
     run('UPDATE chats SET project=NULL,workdir=? WHERE id=?',owner.path,c)
     run('DELETE FROM chat_grants WHERE chat=?',c)
     run(`UPDATE projects SET current=(SELECT id FROM chats WHERE project=? AND archived=0
       AND (kind IS NULL OR kind='chat') ORDER BY pin DESC,updated DESC,id DESC LIMIT 1) WHERE id=? AND current=?`,p,p,c)
     show(null,c)
     return {project:null,chat:c}
   }
   // 全页历史搜索：标题或消息正文匹配；空关键词按最近更新列出普通对话。
   if(a.op==='searchChats'){
     const q=String(a.query??'').trim().slice(0,200)
     const rows=all(`SELECT c.id,c.title,c.updated,c.pin,c.project,p.name AS projectName,
       (SELECT body FROM messages m WHERE m.chat=c.id AND instr(lower(m.body),lower(?))>0 ORDER BY m.id LIMIT 1) AS hit
       FROM chats c LEFT JOIN projects p ON p.id=c.project
       WHERE c.archived=0 AND (c.kind IS NULL OR c.kind='chat')
         AND (?='' OR instr(lower(c.title),lower(?)) OR EXISTS(SELECT 1 FROM messages m WHERE m.chat=c.id AND instr(lower(m.body),lower(?))))
       ORDER BY c.pin DESC,c.updated DESC,c.id DESC LIMIT 100`,q,q,q,q)
     const clip=body=>{
       if(!body||!q)return ''
       const text=String(body).replace(/\s+/g,' ').trim()
       const at=text.toLowerCase().indexOf(q.toLowerCase())
       if(at<0)return Array.from(text).length>160?Array.from(text).slice(0,160).join('')+'…':text
       const start=Math.max(0,at-60),end=Math.min(text.length,at+q.length+80)
       return (start>0?'…':'')+text.slice(start,end)+(end<text.length?'…':'')
     }
     return rows.map(r=>({id:r.id,title:r.title,updated:r.updated,pin:r.pin,project:r.project??null,
       projectName:r.projectName??null,snippet:clip(r.hit)}))
   }
   if(a.op==='state'){
     const projects=all('SELECT id,path,name,permission,(SELECT count(*) FROM tasks WHERE project=projects.id AND status!=2) AS pending FROM projects ORDER BY id')
     const prefs=one('SELECT * FROM prefs WHERE id=1')
     const limits=contextLimits()
     const settings={permission:prefs?.permission||'ask',lang:prefs?.lang==='zh'?'zh':'en',langChosen:prefs?.lang==='zh'||prefs?.lang==='en',context:limits}
     const standaloneChats=all("SELECT id,title,pin,archived,updated,workdir FROM chats WHERE project IS NULL AND archived=0 AND (kind IS NULL OR kind='chat') ORDER BY pin DESC,updated DESC,id DESC")
     const view=['project','standalone'].includes(a.scope)?a.scope:(p!=null?'project':prefs?.view||'project')
     const q=String(a.query||'').trim()
     if(view==='standalone'){
       const chats=all(`SELECT id,title,pin,archived,updated,workdir FROM chats WHERE project IS NULL AND archived=?
         AND (kind IS NULL OR kind='chat')
         AND (instr(lower(title),lower(?)) OR EXISTS(SELECT 1 FROM messages WHERE chat=chats.id AND instr(lower(body),lower(?))))
         ORDER BY pin DESC,updated DESC,id DESC`,+!!a.archived,q,q)
       const botChat=id=>one("SELECT id FROM chats WHERE project IS NULL AND kind='bot' AND id=?",id??null)
       const active=botChat(c)??chats.find(x=>x.id===c)??botChat(prefs?.standalone)??chats.find(x=>x.id===prefs?.standalone)??chats[0]
       const thread=active?{...chat(null,active.id),scope:view,access:access(null,active.id)}:null
       const messages=thread?all('SELECT * FROM messages WHERE chat=? ORDER BY id',thread.id):[]
       const summary=thread?summaryRow(thread.id):null
       const context=thread?threadContext(messages,summary,limits):null
       const bot=thread?.kind==='bot'?one('SELECT bot,name,instructions,model,paused,workdir,created,avatar FROM bot_config WHERE bot=?',thread.id)??null:null
       return {projects,current:null,tasks:[],chats,thread,messages,summary,context,settings,view,standaloneChats,bot}
     }
     const id=p??prefs?.active??projects[0]?.id
     if(!id)return {projects,current:null,tasks:[],chats:[],thread:null,messages:[],summary:null,context:null,settings,view,standaloneChats,bot:null}
     const current=project(id)
     const tasks=all('SELECT * FROM tasks WHERE project=? ORDER BY priority DESC,id',id)
     const chats=all(`SELECT id,title,pin,archived,updated FROM chats WHERE project=? AND archived=?
       AND (kind IS NULL OR kind='chat')
       AND (instr(lower(title),lower(?)) OR EXISTS(SELECT 1 FROM messages WHERE chat=chats.id AND instr(lower(body),lower(?))))
       ORDER BY pin DESC,updated DESC,id DESC`,id,+!!a.archived,q,q)
     const active=chats.find(x=>x.id===c)??chats.find(x=>x.id===current.current)??chats[0]
     const thread=active?{...chat(id,active.id),scope:view,access:access(id,active.id)}:null
     const messages=thread?all('SELECT * FROM messages WHERE chat=? ORDER BY id',thread.id):[]
     const summary=thread?summaryRow(thread.id):null
     const context=thread?threadContext(messages,summary,limits):null
     return {projects,current,tasks,chats,thread,messages,summary,context,settings,view,standaloneChats,bot:null}
   }
   if(a.op==='select'){project(p);select(p);return}
   if(a.op==='relink'){
     const old=project(p),real=canonical(required(a.path,4096))
     if(one('SELECT id FROM projects WHERE path=? AND id<>?',real,p))throw Error('该目录已绑定其他项目，请选择其他目录')
     run('UPDATE projects SET path=?,name=? WHERE id=?',real,basename(real)||real,p)
     // 目录变更后，本项目各对话对旧目录的决定一并作废。
     if(real!==old.path)run('DELETE FROM chat_grants WHERE chat IN (SELECT id FROM chats WHERE project=?)',p)
     return
   }
   if(a.op==='projectPermission'){
     project(p)
     if(!['inherit','full','ask','none'].includes(a.permission))throw Error('项目权限需为 inherit、full、ask 或 none')
     run('UPDATE projects SET permission=? WHERE id=?',a.permission,p);return
   }
   if(a.op==='task'){
     project(p)
     if(a.link!=null)chat(p,a.link)
     const v=[required(a.title),String(a.note||'').slice(0,6000),a.priority,a.status,a.link??null]
     if(a.id==null)return run('INSERT INTO tasks(title,note,priority,status,chat,project) VALUES(?,?,?,?,?,?)',...v,p).lastInsertRowid
     if(!run('UPDATE tasks SET title=?,note=?,priority=?,status=?,chat=? WHERE project=? AND id=?',...v,p,a.id).changes)throw Error('任务不存在')
     return
   }
   if(a.op==='removeTask'){project(p);run('DELETE FROM tasks WHERE project=? AND id=?',p,a.id);return}
   if(a.op==='new'){
     project(p)
     const id=run('INSERT INTO chats(project,title,updated) VALUES(?,?,?)',p,'新对话',now).lastInsertRowid
     show(p,id);return id
   }
   if(a.op==='fork'){
     const source=scopedChat(p,c)
     if(!one('SELECT id FROM messages WHERE chat=? AND id=?',c,a.message))throw Error('分支起点不存在')
     // 复制消息前缀与工作目录，不复制目录授权。项目对话的 workdir 恒为 NULL。
     const id=run('INSERT INTO chats(project,title,updated,workdir) VALUES(?,?,?,?)',p??null,'分支 · '+source.title.slice(0,110),now,source.workdir).lastInsertRowid
     run("INSERT INTO messages(chat,role,body,created) SELECT ?,role,body,created FROM messages WHERE chat=? AND id<=? AND role!='pending' ORDER BY id",id,c,a.message)
     show(p,id);return id
   }
   if(a.op==='setWorkdir'){
     if(p!=null)throw Error('项目对话使用项目目录，不能单独设置')
     chat(null,c)
     const path=String(a.path??'').trim()?canonical(required(a.path,4096)):null
     run('UPDATE chats SET workdir=? WHERE id=?',path,c)
     // 设置、更换或清除目录后都要重新授权。
     run('DELETE FROM chat_grants WHERE chat=?',c);return
   }
   if(a.op==='decideDir'){
     const current=access(p,c)
     if(!current.dir||current.mode!=='ask')throw Error('当前对话无需目录授权')
     if(typeof a.allow!=='boolean')throw Error('请选择允许或拒绝')
     // 界面会带上用户看到的目录；若目录已在其他窗口更换，不能把决定记到新目录上。
     if(a.path!=null&&a.path!==current.dir)throw Error('目录已变更，请重新确认')
     run(`INSERT INTO chat_grants(chat,path,allowed,updated) VALUES(?,?,?,?)
       ON CONFLICT(chat,path) DO UPDATE SET allowed=excluded.allowed,updated=excluded.updated`,c,current.dir,+a.allow,now);return
   }
   if(a.op==='revokeDir'){
     scopedChat(p,c)
     run('DELETE FROM chat_grants WHERE chat=?',c);return
   }
   const t=scopedChat(p,c)
   switch(a.op){
     case 'open':show(p,c);break
     case 'saveSummary':{
       const summary=normalizeSummary(a.summary,100000)
       if(!summary)throw Error('摘要内容不能为空')
       let source=null,sourceTitle=''
       if(a.source!=null){
         if(!Number.isSafeInteger(a.source)||a.source<1)throw Error('摘要来源对话无效')
         source=a.source;sourceTitle=String(a.sourceTitle??'').slice(0,200)
       }
       run(`INSERT INTO chat_summaries(chat,summary,source,source_title,updated) VALUES(?,?,?,?,?)
         ON CONFLICT(chat) DO UPDATE SET summary=excluded.summary,source=excluded.source,source_title=excluded.source_title,updated=excluded.updated`,
         c,summary,source,sourceTitle,now)
       return summaryRow(c)
     }
     case 'clearSummary':run('DELETE FROM chat_summaries WHERE chat=?',c);break
     case 'pin':run('UPDATE chats SET pin=1-pin WHERE id=?',c);break
     case 'rename':run('UPDATE chats SET title=? WHERE id=?',required(a.title),c);break
     case 'archive':run('UPDATE chats SET archived=1-archived WHERE id=?',c);break
     case 'delete':
       run('DELETE FROM chats WHERE id=?',c)
       if(p==null)run(`UPDATE prefs SET standalone=(SELECT id FROM chats WHERE project IS NULL AND archived=0
         ORDER BY pin DESC,updated DESC,id DESC LIMIT 1) WHERE id=1 AND standalone=?`,c)
       else run(`UPDATE projects SET current=(SELECT id FROM chats WHERE project=? AND archived=0
         ORDER BY pin DESC,updated DESC,id DESC LIMIT 1) WHERE id=? AND current=?`,p,p,c)
       break
     case 'draft':
     case 'message':{
       if(t.archived)throw Error('请先恢复已归档的对话')
       if(typeof a.text!=='string'||a.text.length>100000)throw Error('消息长度超过限制')
       if(a.op==='draft'){run('UPDATE chats SET draft=? WHERE id=?',a.text,c);break}
       const body=required(a.text,100000)
       const title=t.kind!=='bot'&&t.title==='新对话'?Array.from(body.split('\n')[0]).slice(0,32).join(''):t.title
       run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,'user',body,now)
       run("UPDATE chats SET title=?,draft='',updated=? WHERE id=?",title,now,c);break
     }
     default:throw Error('未知命令')
   }
 }
 return {models,bots,begin,finish,close,access,exportTables,backupRoots,importTables,record:(p,c,role,text)=>transact(()=>{chat(p,c);const now=Date.now();run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,role,text,now);run('UPDATE chats SET updated=? WHERE id=?',now,c)}),call:a=>a.op==='state'?call(a):transact(()=>call(a))}
}

const unit=(v,name)=>{
 const n=Number(v)
 if(!Number.isFinite(n)||n<0||n>1)throw Error(name+'需在 0 到 1 之间')
 return Math.round(n*1000)/1000
}
export function modelName(v){
 if(typeof v!=='string'||!v.trim()||v.trim().length>200||/[\u0000-\u001f\u007f]/.test(v))throw Error('模型名需为 1 至 200 个字符')
 return v.trim()
}
// 连接与模型目录。secret 列只保存本文件末尾密钥保护部分生成的密文或钥匙串引用。
export function modelCatalog(db){
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS model_connections(id INTEGER PRIMARY KEY AUTOINCREMENT,base TEXT NOT NULL UNIQUE,label TEXT NOT NULL,
 secret TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired')),updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS model_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,connection INTEGER NOT NULL REFERENCES model_connections ON DELETE CASCADE,
 name TEXT NOT NULL,quality REAL NOT NULL,cost REAL NOT NULL,reasoning INTEGER NOT NULL,vision INTEGER NOT NULL,tools INTEGER NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('discovered','manual')),enabled INTEGER NOT NULL DEFAULT 1,edited INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(connection,name));
 CREATE TABLE IF NOT EXISTS model_usage(id INTEGER PRIMARY KEY,uses INTEGER NOT NULL DEFAULT 0,last INTEGER NOT NULL DEFAULT 0);`)
 const one=(sql,...a)=>db.prepare(sql).get(...a)
 const all=(sql,...a)=>db.prepare(sql).all(...a)
 const run=(sql,...a)=>db.prepare(sql).run(...a)
 function transact(fn){
   if(db.isTransaction)return fn()
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }
 const flags=m=>[unit(m.quality,'质量'),unit(m.cost,'成本'),+!!m.reasoning,+!!m.vision,+!!m.tools]
 function connection(id){
   const c=one('SELECT * FROM model_connections WHERE id=?',Number(id)||0)
   if(!c)throw Error('模型连接不存在')
   return c
 }
 function model(id){
   const m=one('SELECT * FROM model_entries WHERE id=?',Number(id)||0)
   if(!m)throw Error('模型不存在')
   return m
 }
 return {
   connection,model,
   connections:()=>all('SELECT * FROM model_connections ORDER BY id'),
   byBase:base=>one('SELECT * FROM model_connections WHERE base=?',base),
   models:()=>all(`SELECT e.*,c.label,c.base,c.status FROM model_entries e JOIN model_connections c ON c.id=e.connection ORDER BY c.id,e.name,e.id`),
   // 同类模型均衡轮换用的使用记录：只保存次数与最近使用时间，不上传、不导出。
   usage:()=>all('SELECT id,uses,last FROM model_usage ORDER BY id'),
   recordUse(id){
     const now=Date.now()
     run('INSERT INTO model_usage(id,uses,last) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET uses=uses+1,last=excluded.last',Number(id)||0,now)
   },
   // 写入连接并按服务返回的列表对账：消失的自动发现模型删除，手动模型保留。
   save({base,label,secret},list){
     return transact(()=>{
       const now=Date.now(),old=one('SELECT * FROM model_connections WHERE base=?',base)
       const id=old?old.id:run("INSERT INTO model_connections(base,label,secret,status,updated) VALUES(?,?,?,'active',?)",base,label,secret,now).lastInsertRowid
       if(old)run("UPDATE model_connections SET label=?,secret=?,status='active',updated=? WHERE id=?",label,secret,now,id)
       const seen=new Map(list.map(m=>[m.id,m]))
       let added=0,removed=0,updated=0
       for(const row of all('SELECT * FROM model_entries WHERE connection=?',id)){
         const next=seen.get(row.name)
         seen.delete(row.name)
         if(!next){if(row.source==='discovered'){run('DELETE FROM model_entries WHERE id=?',row.id);removed++}continue}
         if(row.source==='discovered'&&!row.edited){run('UPDATE model_entries SET quality=?,cost=?,reasoning=?,vision=?,tools=?,updated=? WHERE id=?',...flags(next),now,row.id);updated++}
       }
       for(const m of seen.values()){
         run("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,source,created,updated) VALUES(?,?,?,?,?,?,?,'discovered',?,?)",id,m.id,...flags(m),now,now)
         added++
       }
       return {id:Number(id),added,removed,updated}
     })
   },
   // 凭据失效：标记过期并清空密钥引用，返回旧引用供调用方删除钥匙串条目。
   expire(id){
     return transact(()=>{
       const c=one('SELECT secret FROM model_connections WHERE id=?',id)
       run("UPDATE model_connections SET status='expired',secret='',updated=? WHERE id=?",Date.now(),id)
       return c?.secret||''
     })
   },
   add(conn,m){
     return transact(()=>{
       connection(conn)
       const name=modelName(m.name)
       if(one('SELECT 1 FROM model_entries WHERE connection=? AND name=?',conn,name))throw Error('该连接已有同名模型')
       const now=Date.now()
       return Number(run("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,source,edited,created,updated) VALUES(?,?,?,?,?,?,?,'manual',1,?,?)",conn,name,...flags(m),now,now).lastInsertRowid)
     })
   },
   update(id,patch){
     return transact(()=>{
       const m=model(id),now=Date.now()
       patch=Object.fromEntries(Object.entries(patch).filter(([,v])=>v!==undefined))
       if(patch.enabled!==undefined)run('UPDATE model_entries SET enabled=?,updated=? WHERE id=?',+!!patch.enabled,now,m.id)
       if(['quality','cost','reasoning','vision','tools'].some(k=>patch[k]!==undefined))
         run('UPDATE model_entries SET quality=?,cost=?,reasoning=?,vision=?,tools=?,edited=1,updated=? WHERE id=?',...flags({...m,...patch}),now,m.id)
     })
   },
   remove(id){
     const removed=run('DELETE FROM model_entries WHERE id=?',Number(id)||0).changes>0
     if(removed)run('DELETE FROM model_usage WHERE id=?',Number(id)||0)
     return removed
   },
   drop(id){
     return transact(()=>{
       const c=one('SELECT secret FROM model_connections WHERE id=?',Number(id)||0)
       if(!c)return null
       run('DELETE FROM model_usage WHERE id IN (SELECT id FROM model_entries WHERE connection=?)',Number(id))
       run('DELETE FROM model_connections WHERE id=?',Number(id))
       return c.secret
     })
   }
 }
}

// ---- API Key 保护（放在本文件中，桌面安装包已包含 store.mjs）----
// API Key 保护。数据库只保存密文或系统钥匙串中的引用，从不保存明文。
// 引用格式：dpapi:<base64> | keychain:<account> | secret-tool:<account> | file:<account> | memory:<account>

const SERVICE='Pharness model key'
const ACCOUNT=/^[0-9a-f-]{36}$/

// 秘密只经 stdin 传入子进程，不出现在命令行参数或环境变量中。
function run(cmd,args,input='',timeout=20000){
 return new Promise((resolve,reject)=>{
   let child
   try{child=spawn(cmd,args,{windowsHide:true,stdio:['pipe','pipe','pipe']})}catch(e){reject(e);return}
   const out=[],timer=setTimeout(()=>{child.kill();reject(Error('密钥存储超时'))},timeout)
   child.stdout.on('data',d=>out.push(d))
   child.stderr.resume()
   child.on('error',e=>{clearTimeout(timer);reject(e)})
   child.on('close',code=>{clearTimeout(timer);code===0?resolve(Buffer.concat(out).toString('utf8')):reject(Object.assign(Error('密钥存储命令失败'),{code}))})
   child.stdin.on('error',()=>{})
   child.stdin.end(input)
 })
}

// Windows DPAPI，当前用户范围。输入输出均为 Base64，避开控制台代码页对中文的影响。
const DPAPI=mode=>'$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;'+
 '$x=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());'+
 '$e=[Text.Encoding]::UTF8.GetBytes("Pharness.model-key.v1");'+
 '$y=[Security.Cryptography.ProtectedData]::'+mode+'($x,$e,[Security.Cryptography.DataProtectionScope]::CurrentUser);'+
 '[Console]::Out.Write([Convert]::ToBase64String($y))'
const powershell=(mode,b64)=>run('powershell.exe',['-NoProfile','-NonInteractive','-Command',DPAPI(mode)],b64)

export function dpapiBox(){
 return {
   kind:'dpapi',
   async seal(plain){return 'dpapi:'+(await powershell('Protect',Buffer.from(plain,'utf8').toString('base64'))).trim()},
   async open(ref){return Buffer.from((await powershell('Unprotect',ref.slice(6))).trim(),'base64').toString('utf8')},
   async remove(){}
 }
}

// macOS：security -i 从 stdin 读取命令，避免密钥出现在进程列表。
const quote=s=>'"'+s.replace(/["\\]/g,'\\$&')+'"'
export function keychainBox(){
 return {
   kind:'keychain',
   async seal(plain){
     if(/[\r\n]/.test(plain))throw Error('密钥包含换行')
     const account=randomUUID()
     await run('security',['-i'],'add-generic-password -U -a '+account+' -s '+quote(SERVICE)+' -w '+quote(plain)+'\n')
     return 'keychain:'+account
   },
   async open(ref){return (await run('security',['find-generic-password','-a',account(ref),'-s',SERVICE,'-w'])).replace(/\n$/,'')},
   async remove(ref){await run('security',['delete-generic-password','-a',account(ref),'-s',SERVICE]).catch(()=>{})}
 }
}

// Linux：libsecret 的 secret-tool 从 stdin 读取密钥。
export function secretToolBox(){
 const attrs=ref=>['service','pharness-model-key','account',account(ref)]
 return {
   kind:'secret-tool',
   async seal(plain){
     const ref='secret-tool:'+randomUUID()
     await run('secret-tool',['store','--label='+SERVICE,...attrs(ref)],plain)
     return ref
   },
   async open(ref){return run('secret-tool',['lookup',...attrs(ref)])},
   async remove(ref){await run('secret-tool',['clear',...attrs(ref)]).catch(()=>{})}
 }
}

// 退化方案：仅当前用户可读（0600）的明文文件。不是加密，见 README 的限制说明。
export function fileBox(dir){
 const path=ref=>join(dir,account(ref))
 return {
   kind:'file',
   async seal(plain){
     mkdirSync(dir,{recursive:true,mode:0o700})
     const ref='file:'+randomUUID()
     writeFileSync(path(ref),plain,{mode:0o600,flag:'wx'})
     try{chmodSync(path(ref),0o600)}catch{}
     return ref
   },
   async open(ref){return readFileSync(path(ref),'utf8')},
   async remove(ref){rmSync(path(ref),{force:true})}
 }
}

// 进程内存储：用于 :memory: 数据库与测试，退出即丢失。
export function memoryBox(){
 const map=new Map()
 return {
   kind:'memory',
   async seal(plain){const ref='memory:'+randomUUID();map.set(ref,plain);return ref},
   async open(ref){if(!map.has(ref))throw Error('密钥不存在');return map.get(ref)},
   async remove(ref){map.delete(ref)}
 }
}

function account(ref){
 const id=String(ref).slice(String(ref).indexOf(':')+1)
 if(!ACCOUNT.test(id))throw Error('无效的密钥引用')
 return id
}

async function available(cmd,args){try{await run(cmd,args,'',5000);return true}catch{return false}}

// 按平台选择；macOS/Linux 首次保存时探测钥匙串命令，不可用则退化为 0600 文件。
// 读取与删除按引用前缀分派，因此切换方案后旧引用仍可读取或清理。
export function secretBox({dir,platform=process.platform}={}){
 const boxes={file:dir?fileBox(dir):null,memory:memoryBox()}
 let preferred
 async function pick(){
   if(preferred)return preferred
   if(platform==='win32')boxes.dpapi=preferred=dpapiBox()
   else if(platform==='darwin'&&await available('security',['help']))boxes.keychain=preferred=keychainBox()
   else if(platform!=='darwin'&&await available('secret-tool',['--version']))boxes['secret-tool']=preferred=secretToolBox()
   else preferred=boxes.file||boxes.memory
   return preferred
 }
 function owner(ref){
   const kind=String(ref).split(':')[0]
   if(!boxes[kind]&&kind==='dpapi')boxes.dpapi=dpapiBox()
   if(!boxes[kind]&&kind==='keychain')boxes.keychain=keychainBox()
   if(!boxes[kind]&&kind==='secret-tool')boxes['secret-tool']=secretToolBox()
   if(!boxes[kind])throw Error('无法识别保存的密钥格式')
   return boxes[kind]
 }
 return {
   async seal(plain){return (await pick()).seal(plain)},
   async open(ref){return owner(ref).open(ref)},
   async remove(ref){if(ref)try{await owner(ref).remove(ref)}catch{}},
   async kind(){return (await pick()).kind}
 }
}
