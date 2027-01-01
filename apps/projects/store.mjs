import { DatabaseSync } from 'node:sqlite'
import { mkdirSync,realpathSync,rmdirSync,statSync,writeFileSync,readFileSync,rmSync,chmodSync,existsSync } from 'node:fs'
import { join,isAbsolute,basename,dirname,resolve } from 'node:path'
import { homedir } from 'node:os'
import { spawn,execFileSync } from 'node:child_process'
import { randomUUID,createHash } from 'node:crypto'
import { assembleContext,contextLimit,contextView,estimateTokens,normalizeSummary,resolveModelWindow,AUTO_BUDGET,MAX_CONTEXT_MESSAGES } from './context.mjs'
import { BACKUP_TABLES,remapNotifyDedupe,portableEvent } from './backup.mjs'
import { WRITE_FILTER } from './memory.mjs'
import {QUOTA_COOLDOWN_MS,QUOTA_REASONS,quotaReason} from './classify.mjs'
import {validatePackage} from './dispatch.mjs'
import {crewColumn,importCrew} from './crew.mjs'
import {eventJson} from './harness/events.mjs'
import {toggleTodo} from './harness/todo.mjs'
import {normalizeRoster,normalizeGroupText,normalizeModerator,normalizeBody} from './group.mjs'
import {normalizeSpecialties} from './prompts.mjs'

const dispatchStates=new Set(['planned','approved','dispatched','collecting','verified','needs_you','done','canceled'])
function canonicalDispatch(value){
 if(Array.isArray(value))return value.map(canonicalDispatch)
 if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonicalDispatch(value[k])]))
 return value
}
export function dispatchHash(d){
 const {package:pkg,seat,scene,isolation,depth,root}=d
 return createHash('sha256').update(JSON.stringify(canonicalDispatch({package:pkg,seat,scene,isolation,depth,root}))).digest('hex')
}
function dispatchColumn(value){
 if(value==null)return null
 let d=typeof value==='string'?JSON.parse(value):structuredClone(value)
 if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).some(k=>!['package','seat','scene','isolation','state','depth','attempt','root','packageHash'].includes(k))||
   !validatePackage(d.package).ok||!quotaMember(d.seat)||!dispatchStates.has(d.state)||
   d.scene!==d.package.scene||d.isolation!==d.package.isolation||d.depth!==d.package.depth||d.root!==d.package.root||
   !Number.isSafeInteger(d.attempt)||d.attempt<0||d.packageHash!==dispatchHash(d))throw Error('派发任务包无效')
 const text=JSON.stringify(d)
 if(Buffer.byteLength(text,'utf8')>8192)throw Error('派发任务包过大')
 return text
}

const quotaKinds=new Set(['quota','credits','rate_limit','auth','network','unknown'])
const quotaMember=id=>typeof id==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,119}$/.test(id)
const quotaTime=value=>Number.isSafeInteger(value)&&value>=0?value:null
function quotaEntry(row={}){
 const kind=quotaKinds.has(row?.kind)?row.kind:'unknown'
 const confidence=['explicit','inferred','none'].includes(row?.confidence)?row.confidence:'none'
 return {kind,exhausted:['quota','credits'].includes(kind)&&confidence==='explicit'&&row?.exhausted===true,
   resetAt:quotaTime(row?.resetAt),confidence,reason:quotaReason(row?.reason),updated:quotaTime(row?.updated)??0,cooldownUntil:quotaTime(row?.cooldownUntil)}
}
function quotaLedger(raw){
 if(raw==null)return {}
 if(typeof raw!=='string'||Buffer.byteLength(raw)>65536)throw Error('额度账本格式无效或超过上限')
 let value
 try{value=JSON.parse(raw)}catch{throw Error('额度账本格式无效或超过上限')}
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length>64||Object.keys(value).some(id=>!quotaMember(id)))throw Error('额度账本格式无效或超过上限')
 return Object.fromEntries(Object.entries(value).map(([id,row])=>[id,quotaEntry(row)]))
}

// Windows PowerShell 找命令时会按顺序扫描模块目录；装了 Azure 这类大模块的电脑会卡十几秒。先找系统自带的。
export const PS_SYSTEM_FIRST='$env:PSModulePath="$PSHOME\\Modules;$env:PSModulePath";'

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
// v0.47 长期伙伴名字：默认 Aevra，用户可改。空值回退默认；非文字、控制字符、超长拒绝。
export const COMPANION_DEFAULT_NAME='Aevra'
export const COMPANION_NAME_MAX=40
export function companionNameInput(input){
 if(input==null)return COMPANION_DEFAULT_NAME
 if(typeof input!=='string')throw Error('伙伴名字必须是文字')
 if(/[\u0000-\u001f\u007f]/.test(input))throw Error('伙伴名字不能包含控制字符')
 const name=input.replace(/\s+/g,' ').trim()
 if(!name)return COMPANION_DEFAULT_NAME
 // 整句字面量（不拼接）：英文界面靠 BACKEND_EN 精确匹配才能翻出来。改上限时两处一起改。
 if(name.length>COMPANION_NAME_MAX)throw Error('伙伴名字不能超过 40 个字符')
 return name
}
export const companionNameOf=row=>{const n=String(row?.name??'').trim();return n||COMPANION_DEFAULT_NAME}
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
    PS_SYSTEM_FIRST+"(Get-Process -Id "+pid+" -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')"],{encoding:'utf8',timeout:3000,windowsHide:true})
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
// Statements are retained only after a successful execution. SQL text is the sole key.
export function createStatementCache(db,onWrite=()=>{}){
 const statements=new Map()
 function execute(method,sql,args){
   try{
     const stmt=statements.get(sql)||db.prepare(sql)
     const value=stmt[method](...args)
     if(!statements.has(sql)){
       if(statements.size>=200)statements.delete(statements.keys().next().value)
       statements.set(sql,stmt)
     }
     if(method==='run'&&Number(value.changes)>0)onWrite()
     return value
   }catch(e){statements.delete(sql);throw e}
 }
 return {one:(sql,...args)=>execute('get',sql,args),all:(sql,...args)=>execute('all',sql,args),
   run:(sql,...args)=>execute('run',sql,args),clear:()=>statements.clear(),
   close(){statements.clear();db.close()},get size(){return statements.size}}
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
 db.exec('PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA cache_size=-8000; PRAGMA wal_autocheckpoint=1000;')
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
 // desktop_off 单独记“明确不允许”的对话：旧版本打开同一份数据时不会把它误读成已授权。
 const desktopTables=`CREATE TABLE IF NOT EXISTS desktop_grants(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 level TEXT NOT NULL CHECK(level IN ('read','control')),updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS desktop_off(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS desktop_audit(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER,ts INTEGER NOT NULL,op TEXT NOT NULL,
 risk TEXT NOT NULL CHECK(risk IN ('read','control','guard','block')),
 decision TEXT NOT NULL CHECK(decision IN ('allowed','denied','confirmed','cancelled','blocked','failed')),
 target TEXT NOT NULL DEFAULT '',detail TEXT NOT NULL DEFAULT '');
 CREATE TABLE IF NOT EXISTS desktop_profile(name TEXT PRIMARY KEY,value TEXT NOT NULL,updated INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS desktop_audit_time ON desktop_audit(id DESC);`
 // v4：常驻 Bot、上下文摘要与调度/通道/运行记录；消息仍复用 chats/messages。
 // chats.kind 为可空列：NULL/'chat' 是普通对话，'bot' 是 Bot 长会话。
 const botTables=`CREATE TABLE IF NOT EXISTS chat_summaries(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 summary TEXT NOT NULL,source INTEGER,source_title TEXT NOT NULL DEFAULT '',covered INTEGER NOT NULL DEFAULT 0,updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_config(bot INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,
 name TEXT NOT NULL,instructions TEXT NOT NULL DEFAULT '',model TEXT NOT NULL DEFAULT 'api-auto',paused INTEGER NOT NULL DEFAULT 0,workdir TEXT,created INTEGER NOT NULL,avatar TEXT,
 rules TEXT,watch TEXT,watch_dismissed TEXT,notify TEXT,notify_secret TEXT);
 CREATE TABLE IF NOT EXISTS bot_schedules(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 label TEXT NOT NULL DEFAULT '',rule TEXT NOT NULL,timezone TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 1,next_at INTEGER,last_at INTEGER,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS bot_channels(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 kind TEXT NOT NULL CHECK(kind IN ('in_app','telegram')),name TEXT NOT NULL,config TEXT NOT NULL DEFAULT '{}',secret TEXT NOT NULL DEFAULT '',enabled INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,UNIQUE(bot,kind,name));
 CREATE TABLE IF NOT EXISTS bot_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 schedule INTEGER REFERENCES bot_schedules ON DELETE SET NULL,kind TEXT NOT NULL CHECK(kind IN ('schedule','manual','channel')),
 status TEXT NOT NULL CHECK(status IN ('running','done','failed','skipped','awaiting_human')),started INTEGER NOT NULL,ended INTEGER,
 error TEXT NOT NULL DEFAULT '',summary TEXT NOT NULL DEFAULT '',item INTEGER,review TEXT);
 CREATE INDEX IF NOT EXISTS bot_schedules_due ON bot_schedules(enabled,next_at);
 CREATE INDEX IF NOT EXISTS bot_runs_bot ON bot_runs(bot,id DESC);`
  // v0.18：工作项与统一事件流水。可空引用不做外键，备份导入时按表单独重映射。
  const itemTables=`CREATE TABLE IF NOT EXISTS bot_items(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 project INTEGER,task INTEGER,parent INTEGER,kind TEXT NOT NULL DEFAULT 'task' CHECK(kind IN ('goal','task')),title TEXT NOT NULL,
 note TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'planned' CHECK(status IN ('planned','working','waiting','needs_you','done','canceled')),
 origin TEXT NOT NULL DEFAULT 'user',done_means TEXT NOT NULL DEFAULT '',checks TEXT NOT NULL DEFAULT '[]',budget TEXT NOT NULL DEFAULT '{}',
 review TEXT,question TEXT,chain INTEGER NOT NULL DEFAULT 0,stall INTEGER NOT NULL DEFAULT 0,paused INTEGER NOT NULL DEFAULT 0,run INTEGER,
 created INTEGER NOT NULL,updated INTEGER NOT NULL,closed INTEGER,close_note TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS bot_items_status ON bot_items(bot,status,updated DESC);
 CREATE INDEX IF NOT EXISTS bot_items_bot ON bot_items(bot,id DESC);
 CREATE INDEX IF NOT EXISTS bot_items_parent ON bot_items(bot,parent);
 CREATE TABLE IF NOT EXISTS bot_events(id INTEGER PRIMARY KEY AUTOINCREMENT,bot INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,
 item INTEGER,channel INTEGER,run INTEGER,type TEXT NOT NULL,actor TEXT NOT NULL DEFAULT 'system',data TEXT NOT NULL DEFAULT '{}',dedupe TEXT,created INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS bot_events_bot ON bot_events(bot,id DESC);
 CREATE UNIQUE INDEX IF NOT EXISTS bot_events_dedupe ON bot_events(bot,dedupe) WHERE dedupe IS NOT NULL;`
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
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='quota_ledger'))
   db.exec('ALTER TABLE prefs ADD COLUMN quota_ledger TEXT')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_budget'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_budget INTEGER')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_budget_unit'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_budget_unit TEXT')
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_max_messages'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_max_messages INTEGER')
 if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='context_budget_explicit'))
   db.exec('ALTER TABLE prefs ADD COLUMN context_budget_explicit INTEGER')
  // 接管输入：默认关闭；审计 via 记录这次操作走的是后台还是真实鼠标键盘。
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='desktop_drive'))
   db.exec("ALTER TABLE prefs ADD COLUMN desktop_drive TEXT CHECK(desktop_drive IS NULL OR desktop_drive IN ('off','on'))")
  if(!db.prepare('PRAGMA table_info(desktop_audit)').all().some(x=>x.name==='via'))
   db.exec("ALTER TABLE desktop_audit ADD COLUMN via TEXT NOT NULL DEFAULT ''")
  if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='close_action'))
   db.exec("ALTER TABLE prefs ADD COLUMN close_action TEXT CHECK(close_action IS NULL OR close_action IN ('minimize','quit'))")
   if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='project_root'))
    db.exec('ALTER TABLE prefs ADD COLUMN project_root TEXT')
  if(!db.prepare('PRAGMA table_info(bot_config)').all().some(x=>x.name==='avatar'))
   db.exec('ALTER TABLE bot_config ADD COLUMN avatar TEXT')
  // v0.17 Bot 2.0：角色、长期笔记（含可撤销账本）、变化门控与路径盯梢、值班回执、熔断、提议闸门、运行来源/标题/交办正文/证据/已阅，均为可空列。
   for(const [table,column,type] of [['prefs','bot_templates','TEXT'],['bot_config','notify','TEXT'],['bot_config','notify_secret','TEXT'],
    ['bot_config','role','TEXT'],['bot_config','memory','TEXT'],['bot_config','memory_log','TEXT'],
    ['bot_config','rules','TEXT'],['bot_config','watch','TEXT'],['bot_config','watch_dismissed','TEXT'],
    ['bot_schedules','gate','TEXT'],['bot_schedules','snapshot','TEXT'],['bot_schedules','last_checked','INTEGER'],
    ['bot_schedules','paths','TEXT'],['bot_schedules','last_result','TEXT'],['bot_schedules','fails','INTEGER'],
    ['bot_schedules','propose','TEXT'],['bot_schedules','proposal','TEXT'],['bot_schedules','proposal_snapshot','TEXT'],
    ['bot_runs','reason','TEXT'],['bot_runs','title','TEXT'],['bot_runs','brief','TEXT'],['bot_runs','evidence','TEXT'],['bot_runs','reviewed','INTEGER'],
    ['bot_runs','item','INTEGER'],['bot_runs','review','TEXT'],
    ['bot_schedules','brief','TEXT'],['bot_schedules','project','INTEGER'],['bot_config','host_for','TEXT'],['messages','cards','TEXT']])
    if(!db.prepare('PRAGMA table_info('+table+')').all().some(x=>x.name===column))db.exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+type)
   // 新表也放在同一事务内，失败时与补列一起回滚；IF NOT EXISTS 保证重复启动安全。
   db.exec(itemTables)
   if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name==='web_search'))db.exec('ALTER TABLE prefs ADD COLUMN web_search INTEGER')
   // v0.28 运行记录：只保存步骤与来源，不保存工具原文；随对话删除，并随备份带走。
   db.exec(`CREATE TABLE IF NOT EXISTS harness_runs(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,message INTEGER,bot_run INTEGER,
     origin TEXT NOT NULL,model TEXT NOT NULL DEFAULT '',status TEXT NOT NULL,reason TEXT NOT NULL DEFAULT '',steps INTEGER NOT NULL DEFAULT 0,sources TEXT NOT NULL DEFAULT '[]',
     usage TEXT,owner_pid INTEGER,owner_start INTEGER,started INTEGER NOT NULL,ended INTEGER);
    CREATE TABLE IF NOT EXISTS web_trust(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS harness_runs_chat ON harness_runs(chat,id);
    CREATE TABLE IF NOT EXISTS harness_events(run INTEGER NOT NULL REFERENCES harness_runs ON DELETE CASCADE,seq INTEGER NOT NULL,type TEXT NOT NULL,data TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(run,seq));`)
   for(const [name,type] of [['deadline','INTEGER'],['budget','TEXT'],['executor','TEXT'],['visibility','TEXT'],['policy','TEXT'],['item','INTEGER'],['materials','TEXT'],['edits','TEXT']])if(!db.prepare('PRAGMA table_info(harness_runs)').all().some(x=>x.name===name))db.exec('ALTER TABLE harness_runs ADD COLUMN '+name+' '+type)
   if(!db.prepare('PRAGMA table_info(bot_items)').all().some(x=>x.name==='dispatch'))
    db.exec('ALTER TABLE bot_items ADD COLUMN dispatch TEXT')
   if(!db.prepare('PRAGMA table_info(bot_items)').all().some(x=>x.name==='crew'))
    db.exec('ALTER TABLE bot_items ADD COLUMN crew TEXT')
   // 用户拖进对话的文件和文件夹：只读，随对话删除。
   db.exec('CREATE TABLE IF NOT EXISTS chat_paths(chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,path TEXT NOT NULL,dir INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,PRIMARY KEY(chat,path))')
  // 在本机点过同意的文件夹授权，记的是授权文件内容的摘要。
  db.exec('CREATE TABLE IF NOT EXISTS folder_seals(path TEXT PRIMARY KEY,seal TEXT NOT NULL)')
  // 全托管只由用户亲手开关：chat 为 0 是默认，其余是单个对话的选择。
  db.exec('CREATE TABLE IF NOT EXISTS managed(chat INTEGER PRIMARY KEY,enabled INTEGER NOT NULL,updated INTEGER NOT NULL)')
  // 对话编号删掉后可能被新对话用到，不能把全托管带过去。
  db.exec('CREATE TRIGGER IF NOT EXISTS managed_gone AFTER DELETE ON chats BEGIN DELETE FROM managed WHERE chat=old.id; END')
  db.exec('CREATE TABLE IF NOT EXISTS managed_desktop(chat INTEGER PRIMARY KEY REFERENCES chats ON DELETE CASCADE)')
   // v0.33：消息图片、运行任务清单、MCP 服务器配置，以及命令/浏览器/压缩等工具开关。
   db.exec(`CREATE TABLE IF NOT EXISTS message_images(id INTEGER PRIMARY KEY AUTOINCREMENT,message INTEGER NOT NULL REFERENCES messages ON DELETE CASCADE,
     name TEXT NOT NULL DEFAULT '',mime TEXT NOT NULL,data BLOB NOT NULL,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS message_images_message ON message_images(message);
    CREATE TABLE IF NOT EXISTS run_todos(run INTEGER PRIMARY KEY REFERENCES harness_runs ON DELETE CASCADE,chat INTEGER NOT NULL,items TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS mcp_servers(name TEXT PRIMARY KEY,command TEXT NOT NULL,args TEXT NOT NULL DEFAULT '[]',env TEXT NOT NULL DEFAULT '',
     transport TEXT NOT NULL DEFAULT 'stdio',url TEXT NOT NULL DEFAULT '',spec TEXT NOT NULL DEFAULT '',
     enabled INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS connector_secrets(slug TEXT PRIMARY KEY,entry TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS oauth_meta(slug TEXT PRIMARY KEY,config TEXT NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS skill_state(key TEXT PRIMARY KEY,entry TEXT NOT NULL,updated INTEGER NOT NULL);`)
   if(!db.prepare('PRAGMA table_info(chat_summaries)').all().some(x=>x.name==='covered'))db.exec('ALTER TABLE chat_summaries ADD COLUMN covered INTEGER NOT NULL DEFAULT 0')
   // 远程 MCP 连接器：已有库补上传输方式与地址两列，旧行一律是本机 stdio。
   const mcpColumns=db.prepare('PRAGMA table_info(mcp_servers)').all().map(x=>x.name)
   if(!mcpColumns.includes('transport'))db.exec("ALTER TABLE mcp_servers ADD COLUMN transport TEXT NOT NULL DEFAULT 'stdio'")
   if(!mcpColumns.includes('url'))db.exec("ALTER TABLE mcp_servers ADD COLUMN url TEXT NOT NULL DEFAULT ''")
   // 一句话接入：spec 是带 ${变量} 的模板，真实值加密放在 env；请求单里同样没有真实值。
   if(!mcpColumns.includes('spec'))db.exec("ALTER TABLE mcp_servers ADD COLUMN spec TEXT NOT NULL DEFAULT ''")
   db.exec(`CREATE TABLE IF NOT EXISTS connect_requests(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER REFERENCES chats ON DELETE CASCADE,
     spec TEXT NOT NULL,status TEXT NOT NULL DEFAULT 'open',tools INTEGER NOT NULL DEFAULT 0,created INTEGER NOT NULL,updated INTEGER NOT NULL)`)
   // v0.35 群聊：由主 agent 创建，成员、主持人与发言都落库；随对话一起删除。
   db.exec(`CREATE TABLE IF NOT EXISTS group_chats(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE,
     chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,title TEXT NOT NULL,topic TEXT NOT NULL DEFAULT '',moderator TEXT NOT NULL DEFAULT 'host',
     status TEXT NOT NULL DEFAULT 'open',created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS group_chats_chat ON group_chats(chat,id);
    CREATE TABLE IF NOT EXISTS group_members(grp INTEGER NOT NULL REFERENCES group_chats ON DELETE CASCADE,seat INTEGER NOT NULL,
     kind TEXT NOT NULL,ref TEXT NOT NULL,name TEXT NOT NULL,avatar TEXT NOT NULL,created INTEGER NOT NULL,PRIMARY KEY(grp,seat));
    CREATE TABLE IF NOT EXISTS group_messages(id INTEGER PRIMARY KEY AUTOINCREMENT,grp INTEGER NOT NULL REFERENCES group_chats ON DELETE CASCADE,
     speaker TEXT NOT NULL,name TEXT NOT NULL DEFAULT '',avatar TEXT NOT NULL DEFAULT '',body TEXT NOT NULL,created INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS group_messages_group ON group_messages(grp,id);
    -- v0.41 companion: persistent entry, host index and reports.
    CREATE TABLE IF NOT EXISTS companion_state(id INTEGER PRIMARY KEY CHECK(id=1),chat INTEGER REFERENCES chats ON DELETE SET NULL,
      created INTEGER NOT NULL,updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS companion_index(id INTEGER PRIMARY KEY AUTOINCREMENT,kind TEXT NOT NULL CHECK(kind IN ('run','task','note')),
      ref TEXT NOT NULL,title TEXT NOT NULL,summary TEXT NOT NULL,at INTEGER NOT NULL,UNIQUE(kind,ref));
    CREATE INDEX IF NOT EXISTS companion_index_at ON companion_index(at DESC);
    CREATE INDEX IF NOT EXISTS messages_said ON messages(id DESC) WHERE role='user';
    CREATE TABLE IF NOT EXISTS companion_reports(id INTEGER PRIMARY KEY AUTOINCREMENT,title TEXT NOT NULL,body TEXT NOT NULL,
      ref TEXT NOT NULL DEFAULT '',at INTEGER NOT NULL,seen INTEGER NOT NULL DEFAULT 0);
    -- v0.42 permanent: host-owned durable queue. One row per long job, one row per step event.
    CREATE TABLE IF NOT EXISTS permanent_jobs(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE,
      chat INTEGER NOT NULL REFERENCES chats ON DELETE CASCADE,title TEXT NOT NULL,goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','paused','blocked','done','stopped')),
      budget INTEGER NOT NULL DEFAULT 0,budget_spent INTEGER NOT NULL DEFAULT 0,steps INTEGER NOT NULL DEFAULT 0,idle_streak INTEGER NOT NULL DEFAULT 0,
      max_steps INTEGER NOT NULL DEFAULT 0,fail_streak INTEGER NOT NULL DEFAULT 0,checkpoint TEXT NOT NULL DEFAULT '',next_at INTEGER NOT NULL,running INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',last_message INTEGER,created INTEGER NOT NULL,updated INTEGER NOT NULL,
      epoch INTEGER NOT NULL DEFAULT 0,owner_pid INTEGER NOT NULL DEFAULT 0,owner_start INTEGER,lease_until INTEGER NOT NULL DEFAULT 0);
    CREATE INDEX IF NOT EXISTS permanent_jobs_due ON permanent_jobs(status,next_at);
    CREATE TABLE IF NOT EXISTS permanent_events(job INTEGER NOT NULL REFERENCES permanent_jobs ON DELETE CASCADE,seq INTEGER NOT NULL,
      type TEXT NOT NULL,data TEXT NOT NULL,at INTEGER NOT NULL,PRIMARY KEY(job,seq));`)
   // v0.47 伙伴名字：可改、可持久、可备份；旧库与旧备份没有这一列时按默认名读取。
   // 索引记下来自哪个对话：运行记录会按条数清理，只靠它就认不出该忘掉哪些。
   if(!db.prepare('PRAGMA table_info(companion_index)').all().some(x=>x.name==='chat'))db.exec("ALTER TABLE companion_index ADD COLUMN chat INTEGER; UPDATE companion_index SET chat=(SELECT chat FROM harness_runs WHERE CAST(id AS TEXT)=companion_index.ref) WHERE kind='run'")
   db.exec("CREATE TRIGGER IF NOT EXISTS companion_index_forget BEFORE DELETE ON chats BEGIN DELETE FROM companion_index WHERE kind='run' AND chat=OLD.id; END")
   if(!db.prepare('PRAGMA table_info(companion_state)').all().some(x=>x.name==='name'))db.exec('ALTER TABLE companion_state ADD COLUMN name TEXT')
   // v0.43：认领者、租约与代次。旧库补列，旧数据视为无主。
   const permanentColumns=new Set(db.prepare('PRAGMA table_info(permanent_jobs)').all().map(x=>x.name))
   for(const [column,type] of [['epoch','INTEGER NOT NULL DEFAULT 0'],['owner_pid','INTEGER NOT NULL DEFAULT 0'],['owner_start','INTEGER'],['lease_until','INTEGER NOT NULL DEFAULT 0']]){
     if(!permanentColumns.has(column))db.exec('ALTER TABLE permanent_jobs ADD COLUMN '+column+' '+type)
   }
   // v0.84：预算和步数写 0 表示不限。以前统一填的 20 步、2 万 token 不是用户定的，一并改成不限；已经停下的等用户点恢复。
   if(!permanentColumns.has('fail_streak')){
     db.exec('ALTER TABLE permanent_jobs ADD COLUMN fail_streak INTEGER NOT NULL DEFAULT 0')
     db.exec('UPDATE permanent_jobs SET budget=0,max_steps=0 WHERE budget=20000 AND max_steps=20')
   }
   for(const [name,type] of [['shell_mode',"TEXT CHECK(shell_mode IS NULL OR shell_mode IN ('off','ask','auto'))"],
    ['browser_profile',"TEXT CHECK(browser_profile IS NULL OR browser_profile IN ('isolated','shared'))"],
    ['auto_compact','INTEGER'],['skills_on','INTEGER'],['memory_on','INTEGER'],['team_on','INTEGER'],['web_open','TEXT'],['sandbox','INTEGER'],['glow','TEXT'],['ideas','TEXT'],['next_ideas','INTEGER']])
    if(!db.prepare('PRAGMA table_info(prefs)').all().some(x=>x.name===name))db.exec('ALTER TABLE prefs ADD COLUMN '+name+' '+type)
   db.exec('COMMIT')
 }catch(e){db.exec('ROLLBACK');db.close();throw e}
 // 模型目录只新增表，自身不改变 user_version。
 let dataVersion=0
 const statements=createStatementCache(db,()=>{dataVersion++})
 const {one,all,run}=statements
 const models=modelCatalog(db,statements)
 let externalVersion=one('PRAGMA data_version').data_version
 function currentVersion(){
   // Other connections include the knowledge library and an externally imported database.
   const next=one('PRAGMA data_version').data_version
   if(next!==externalVersion){externalVersion=next;dataVersion++}
   return dataVersion
 }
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
 const readQuota=()=>quotaLedger(one('SELECT quota_ledger FROM prefs WHERE id=1')?.quota_ledger)
 function saveQuota(ledger){
   const text=JSON.stringify(ledger)
   if(Object.keys(ledger).length>64||Buffer.byteLength(text)>65536)throw Error('额度账本格式无效或超过上限')
   prefsSet({quota_ledger:text})
 }
 function quotaIds(member,peers=[]){
   if(!quotaMember(member)||!Array.isArray(peers)||peers.some(id=>!quotaMember(id)))throw Error('席位不存在')
   const ids=[...new Set([member,...peers])]
   if(ids.length>64)throw Error('额度账本格式无效或超过上限')
   return ids
 }
 function quotaSnapshot(ledger,ids,at){
   // Combine domain constraints, including records made before another seat was added.
   const entries=ids.map(id=>Object.hasOwn(ledger,id)?ledger[id]:null).filter(Boolean)
   const manual=entries.find(q=>q.exhausted&&q.resetAt===null)
   const blocked=entries.filter(q=>q.exhausted).sort((a,b)=>(b.resetAt??0)-(a.resetAt??0))[0]
   const latest=entries.slice().sort((a,b)=>b.updated-a.updated)[0]
   const q={...quotaEntry(manual||blocked||latest)}
   q.cooldownUntil=entries.reduce((max,q)=>q.cooldownUntil!==null?Math.max(max??0,q.cooldownUntil):max,null)
   q.available=!manual&&!(q.exhausted&&q.resetAt>at)&&!(q.cooldownUntil>at)
   q.probe=q.available&&entries.some(q=>q.exhausted||q.cooldownUntil!==null||q.reason)
   return q
 }
 const quotaToken=(ledger,ids)=>JSON.stringify(ids.map(id=>Object.hasOwn(ledger,id)?ledger[id]:null))
 const quota={
   ledger:()=>readQuota(),
   status(member,peers=[],at=Date.now()){return quotaSnapshot(readQuota(),quotaIds(member,peers),at)},
   begin(member,peers=[],at=Date.now(),leaseMs=125000){
     return transact(()=>{
       const ledger=readQuota(),ids=quotaIds(member,peers),q=quotaSnapshot(ledger,ids,at)
       if(new Set([...Object.keys(ledger),...ids]).size>64)throw Error('额度账本格式无效或超过上限')
       if(!q.available)throw Error(q.exhausted&&q.resetAt===null?'席位额度待核，请重试此席位后探测':'席位正在冷却，请稍后重试')
       if(q.probe){
         const lease=Number.isFinite(leaseMs)?Math.min(2147488647,Math.max(125000,leaseMs)):125000
         for(const id of ids)Object.defineProperty(ledger,id,{value:quotaEntry({...q,updated:at,cooldownUntil:at+lease}),enumerable:true,writable:true,configurable:true})
         saveQuota(ledger)
       }
       return Object.defineProperty({probe:q.probe},'token',{value:quotaToken(ledger,ids)})
     })
   },
   noteResult(member,result,peers=[],at=Date.now(),expected){
     return transact(()=>{
       const ledger=readQuota(),ids=quotaIds(member,peers),entry=quotaEntry({...result,updated:at})
       const success=entry.kind==='unknown'&&!entry.reason&&!entry.exhausted
       // An older in-flight answer cannot clear a newer failure or manual retry.
       if(success&&expected!==undefined&&quotaToken(ledger,ids)!==expected)return quotaSnapshot(ledger,ids,at)
       entry.cooldownUntil=success?null:entry.exhausted?entry.resetAt:
         at+Math.min(QUOTA_COOLDOWN_MS,Math.max(1000,(entry.resetAt??at+QUOTA_COOLDOWN_MS)-at))
       for(const id of ids)Object.defineProperty(ledger,id,{value:{...entry},enumerable:true,writable:true,configurable:true})
       saveQuota(ledger)
       return quotaSnapshot(ledger,ids,at)
     })
   },
   retry(member,peers=[],at=Date.now()){
     return transact(()=>{
       const ledger=readQuota(),ids=quotaIds(member,peers)
       for(const id of ids)Object.defineProperty(ledger,id,{value:quotaEntry({reason:QUOTA_REASONS.manual,updated:at}),enumerable:true,writable:true,configurable:true})
       saveQuota(ledger)
       return quotaSnapshot(ledger,ids,at)
     })
   }
 }
 // 上下文预算与条数：存入 prefs，可空；缺失或非法时回到默认值。
 function contextLimits(){
   const row=one('SELECT context_budget,context_budget_unit,context_budget_explicit FROM prefs WHERE id=1')
   let budget=row?.context_budget
   if(budget===32000&&!row.context_budget_explicit)budget=null
   else if(row?.context_budget_unit!=='tokens'&&Number.isInteger(budget)&&budget>0&&budget<100000)
     budget=Math.max(1,Math.floor(budget/3))
   if(row&&(budget!==row.context_budget||row.context_budget_unit!=='tokens'))
     prefsSet({context_budget:budget,context_budget_unit:'tokens'})
   return {budget:budget>0?budget:AUTO_BUDGET,maxMessages:MAX_CONTEXT_MESSAGES,auto:!(budget>0)}
 }
 function summaryRow(chatId){
   const row=one('SELECT summary,source,source_title,covered,updated FROM chat_summaries WHERE chat=?',chatId)
   if(!row)return null
   return {summary:row.summary,source:row.source,sourceTitle:row.source_title,covered:row.covered??0,updated:row.updated}
 }
 // 界面“本轮上下文”与模型/本机助手共用同一份装配结果（摘要 + 最近消息）。
 function threadContext(messages,summary,limits){
   // 已被摘要覆盖的消息不再重复进入上下文：它们的内容已经在摘要里。
   const covered=Number.isSafeInteger(summary?.covered)?summary.covered:0
   const prior=messages.filter(m=>m.role!=='pending'&&m.role!=='error'&&!(covered>0&&Number.isSafeInteger(m.id)&&m.id<=covered))
   const view=contextLimit(resolveModelWindow(),limits)
   const assembled=assembleContext({summary:summary?.summary,messages:prior,budget:view.limit,
     maxMessages:Number.MAX_SAFE_INTEGER,includeStatus:true,summaryMaxChars:100000,keepTail:4})
   return {...assembled,view:contextView(view,{messages:assembled.meta.used-estimateTokens(assembled.summary),
     summary:estimateTokens(assembled.summary)},{compactedAt:summary?.updated??null})}
 }
 function select(p){prefsSet({active:p,view:'project'})}
 function add(path){
   const real=canonical(path)
   run('INSERT OR IGNORE INTO projects(path,name) VALUES(?,?)',real,basename(real)||real)
   const id=one('SELECT id FROM projects WHERE path=?',real).id
   select(id);return id
 }
 // 新建项目的默认目录：主目录下的 PharnessProjects，可在设置里改。只读查询不创建任何目录。
 const DEFAULT_PROJECT_ROOT='PharnessProjects'
 const PROJECT_NAME_RE=/^[^\\/:*?"<>|\u0000-\u001f]{1,64}$/
 const RESERVED_PROJECT_NAMES=/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
 const SYSTEM_ROOT_LEAVES=['windows','program files','program files (x86)','system volume information','$recycle.bin']
 function savedProjectRoot(){
   const v=one('SELECT project_root FROM prefs WHERE id=1')?.project_root
   return v&&String(v).trim()?String(v):null
 }
 function projectRoot(){return savedProjectRoot()??join(homedir(),DEFAULT_PROJECT_ROOT)}
 function safeProjectRoot(path){
   const abs=resolve(path)
   if(dirname(abs)===abs)throw Error('不能把磁盘根目录设为默认项目目录')
   if(SYSTEM_ROOT_LEAVES.includes(basename(abs).toLowerCase()))throw Error('这个目录不能用作默认项目目录')
   return abs
 }
 function projectFolderName(name){
   const s=required(name,64)
   if(!PROJECT_NAME_RE.test(s)||s==='.'||s==='..'||/[. ]$/.test(s)||RESERVED_PROJECT_NAMES.test(s))
     throw Error('项目名称不能包含 \\ / : * ? " < > | ，不能以点或空格结尾，也不能用系统保留名')
   return s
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
   if(db.isTransaction)return fn()
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }
 // Identifiers come only from the fixed backup list and the local SQLite schema.
 const tableColumns=table=>all('PRAGMA table_info('+table+')')
 function exportTables(){
   return Object.fromEntries(BACKUP_TABLES.map(table=>{
     const columns=tableColumns(table)
     const keys=columns.filter(c=>c.pk).sort((a,b)=>a.pk-b.pk).map(c=>c.name)
     const list=columns.length?all('SELECT * FROM '+table+' ORDER BY '+keys.join(',')):[]
     // 图片是二进制：导出时转成 base64，否则 JSON 会把它写成下标对象，导入后无法还原。
     return [table,table==='message_images'?list.map(row=>({...row,data:Buffer.from(row.data??new Uint8Array()).toString('base64')})):list]
   }))
 }
 function backupRoots(){
   const read=(table,column)=>{try{return one('SELECT '+column+' FROM '+table+' WHERE id=1')?.[column]||''}catch{return ''}}
   return {notes:read('kb_vault','path'),memory:read('ph_memory','root')}
 }
 function importTables({data,decisions={}}){
   return transact(()=>{
     const importedAt=Date.now()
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
      const maps={projects:new Map(),chats:new Map(),messages:new Map(),tasks:new Map(),schedules:new Map(),connections:new Map(),
        items:new Map(),runs:new Map(),channels:new Map(),entries:new Map(),groups:new Map(),harness:new Map(),jobs:new Map(),index:new Map()}
      // 用户选了保留本机的连接：只用来对上原有模型的编号，不往里加东西。
      const keptConnections=new Set()
     const mapped=(map,id)=>id==null?null:map.get(String(id))??null
     const overwrite=(kind,key)=>Object.hasOwn(decisions,kind+':'+key)&&decisions[kind+':'+key]==='overwrite'
     const columns=new Map(BACKUP_TABLES.map(t=>[t,tableColumns(t).map(c=>c.name)]))
     function insert(table,row,mode='INSERT',preserveId=empty){
       const keys=columns.get(table).filter(k=>Object.hasOwn(row,k)&&(preserveId||k!=='id'))
       const info=run(mode+' INTO '+table+' ('+keys.join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')',...keys.map(k=>row[k]))
       count(info.changes?'imported':'skipped',table)
       // 没写进去时 lastInsertRowid 是上一次别的写入留下的，不能当成这一行的编号。
       return info.changes?Number(info.lastInsertRowid):null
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
       maps.messages.set(String(row.id),insert('messages',{...row,cards:null,chat,...(row.role==='pending'?{role:'error',body:'上次调用已中断，未自动重发。'}:{})}))
     }
     // 附件跟着消息走：找不到对应消息的图片直接丢弃，不留孤儿行。
     for(const row of rows('message_images')){
       const message=mapped(maps.messages,row.message)
       if(message==null){count('skipped','message_images');continue}
       const data=Buffer.from(typeof row.data==='string'?row.data:'', 'base64')
       if(!data.length){count('skipped','message_images');continue}
       insert('message_images',{...row,message,data})
     }
      for(const row of rows('tasks')){
        const project=mapped(maps.projects,row.project)
        if(project==null){count('skipped','tasks');continue}
        maps.tasks.set(String(row.id),insert('tasks',{...row,project,chat:mapped(maps.chats,row.chat)}))
     }
     for(const table of ['chat_grants','desktop_grants','desktop_off','chat_summaries'])for(const row of rows(table)){
       const chat=mapped(maps.chats,row.chat)
       if(chat==null){count('skipped',table);continue}
       insert(table,{...row,chat,...(table==='chat_summaries'?{source:mapped(maps.chats,row.source)}:{})},'INSERT OR REPLACE')
     }
     for(const row of rows('desktop_audit'))insert('desktop_audit',{...row,chat:mapped(maps.chats,row.chat)})
     for(const table of ['bot_config','bot_schedules','bot_channels','bot_runs'])for(const row of rows(table)){
       const bot=mapped(maps.chats,row.bot)
       if(bot==null){count('skipped',table);continue}
       // 另一台机器的目录快照与待批准提议不能作为本机基线：导入定时规则时清空快照、检查回执与提议，保留 gate/paths/propose。
       // 旧备份包没有新列时 insert 只写实际给出的键，缺列按 NULL/0 处理。
        const id=insert(table,{...row,bot,...(table==='bot_runs'?{schedule:mapped(maps.schedules,row.schedule),item:null,
          ...(row.status==='running'?{status:'failed',ended:importedAt,error:'import_interrupted'}:{})}:{}),
          ...(table==='bot_schedules'?{snapshot:null,last_checked:null,last_result:null,proposal:null,proposal_snapshot:null,fails:0,project:mapped(maps.projects,row.project)??null}:{}),
          ...(table==='bot_config'?{host_for:null,memory_log:staleMemoryLog(row.memory_log)}:{})})
        if(table==='bot_schedules')maps.schedules.set(String(row.id),id)
        if(table==='bot_channels')maps.channels.set(String(row.id),id)
        if(table==='bot_runs')maps.runs.set(String(row.id),id)
      }
      // 工作项：在途状态（working）导入后转为待办并暂停，避免在另一台机器上自动续跑；
      // chain/stall/run 是上一台机器的自治状态，不随包迁移，其余字段保留。
      for(const row of rows('bot_items')){
        const bot=mapped(maps.chats,row.bot)
        if(bot==null){count('skipped','bot_items');continue}
        if(one('SELECT count(*) AS n FROM bot_items WHERE bot=?',bot).n>=500)throw Object.assign(Error('工作项已达到 500 条上限'),{code:'item_limit',itemReason:'item_limit'})
        const checks=jsonValue(row.checks,[])
        const portableChecks=Array.isArray(checks)?checks.map(c=>{
          if(!c||typeof c!=='object'||Array.isArray(c))return c
          const {baseline,last,...check}=c;return check
        }):[]
        const working=row.status==='working',hasDispatch=row.dispatch!=null
        if(hasDispatch)dispatchColumn(row.dispatch)
        const id=insert('bot_items',{...row,bot,checks:JSON.stringify(portableChecks),
          project:mapped(maps.projects,row.project),
          task:mapped(maps.tasks,row.task),
          parent:null,
          run:working?null:mapped(maps.runs,row.run),
          ...(working||hasDispatch?{status:'planned',paused:1,chain:0,stall:0,run:null,question:null,review:null}:{}),dispatch:null,crew:row.crew==null?null:importCrew(row.crew,Date.now())})
        maps.items.set(String(row.id),id)
      }
      // 父项可能在数组里排在子项之后，全部插入后再按映射补一次。
      for(const row of rows('bot_items')){
        const id=mapped(maps.items,row.id)
        if(id!=null)run('UPDATE bot_items SET parent=? WHERE id=?',mapped(maps.items,row.parent),id)
        if(id!=null&&row.dispatch!=null){
          const d=JSON.parse(dispatchColumn(row.dispatch)),root=mapped(maps.items,d.root)
          if(root==null||one('SELECT bot FROM bot_items WHERE id=?',root)?.bot!==one('SELECT bot FROM bot_items WHERE id=?',id)?.bot)throw Error('派发任务包无效')
          d.root=root;d.package.root=root;d.state='planned';d.attempt=0;d.package.attempt=1;d.packageHash=dispatchHash(d)
          run('UPDATE bot_items SET dispatch=? WHERE id=?',dispatchColumn(d),id)
        }
      }
      // bot_runs.item 在插入运行时还不知道新工作项编号，工作项导入完成后回填。
      for(const row of rows('bot_runs')){
        if(row.item==null)continue
        const id=mapped(maps.runs,row.id)
        if(id!=null)run('UPDATE bot_runs SET item=? WHERE id=?',mapped(maps.items,row.item),id)
      }
      // 事件只重映射引用，不改变 created/type/actor/data；同 bot 的 dedupe 冲突按已存在处理。
      for(const row of rows('bot_events')){
        const bot=mapped(maps.chats,row.bot)
        if(bot==null){count('skipped','bot_events');continue}
        let eventData=row.data
        if(row.type?.startsWith('dispatch.')){
          const payload=jsonValue(row.data,{})
          const {flight,leaseUntil,released,...history}=payload
          eventData=JSON.stringify({...history,...(payload.root!=null?{root:mapped(maps.items,payload.root)}:{})})
        }
        insert('bot_events',{...row,bot,data:eventData,...(Object.hasOwn(row,'dedupe')?{dedupe:remapNotifyDedupe(row.dedupe,(kind,id)=>mapped(maps[kind],id))}:{}),item:mapped(maps.items,row.item),
          channel:mapped(maps.channels,row.channel),run:mapped(maps.runs,row.run)},'INSERT OR IGNORE')
      }
      const existingConnections=new Map(tables.model_connections.map(r=>[r.base,r]))
     const existingEntries=new Map(tables.model_entries.map(r=>[String(r.connection)+' / '+r.name,r]))
     const incomingConnections=new Map(rows('model_connections').map(r=>[String(r.id),r]))
     for(const row of rows('model_connections')){
       const old=existingConnections.get(row.base)
       if(old){
         if(!overwrite('connection',row.base)){maps.connections.set(String(row.id),old.id);keptConnections.add(String(row.id));count('skipped','model_connections');continue}
         run("UPDATE model_connections SET label=?,updated=?,status='active',secret=?,protocol=? WHERE id=?",row.label,row.updated,row.secret||old.secret,row.protocol||(row.secret?'openai':old.protocol),old.id)
         maps.connections.set(String(row.id),old.id);count('updated','model_connections')
       }else maps.connections.set(String(row.id),insert('model_connections',row))
     }
     for(const row of rows('model_entries')){
       const connection=mapped(maps.connections,row.connection)
       if(connection==null){count('skipped','model_entries');continue}
       const base=incomingConnections.get(String(row.connection))?.base,kept=keptConnections.has(String(row.connection))
       const oldConnection=existingConnections.get(base)
       const old=oldConnection&&existingEntries.get(String(oldConnection.id)+' / '+row.name)
       if(old){
         maps.entries.set(String(row.id),old.id)
         if(kept||!overwrite('entry',base+' / '+row.name)){count('skipped','model_entries');continue}
         const keys=['quality','cost','reasoning','vision','tools','source','enabled','edited','updated',
           ...['context_window','learned_window'].filter(k=>Object.hasOwn(row,k))]
         run('UPDATE model_entries SET '+keys.map(k=>k+'=?').join(',')+' WHERE id=?',...keys.map(k=>row[k]),old.id)
         count('updated','model_entries')
       }else if(kept)count('skipped','model_entries')
       else maps.entries.set(String(row.id),insert('model_entries',{...row,connection}))
     }
     if(empty){
       run('DELETE FROM prefs');run('DELETE FROM desktop_profile')
       for(const row of rows('prefs')){
         const ledger=quotaLedger(row.quota_ledger)
         for(const id of Object.keys(ledger))ledger[id]=quotaEntry({reason:QUOTA_REASONS.imported,updated:importedAt,cooldownUntil:importedAt+QUOTA_COOLDOWN_MS})
         insert('prefs',{...row,quota_ledger:row.quota_ledger==null?null:JSON.stringify(ledger)})
       }
     }else count('skipped','prefs',rows('prefs').length)
     for(const row of rows('desktop_profile'))insert('desktop_profile',row,empty?'INSERT':'INSERT OR IGNORE')
     // MCP 的环境变量在本机加密，导出包里的密文拿到别的机器上打不开：只带走启动方式，密钥要重新填。
     for(const row of rows('mcp_servers'))insert('mcp_servers',{...row,env:''},'INSERT OR REPLACE')
     // Skill 软状态按 key 合并：冲突时保留本机更新时间不早于备份的那一行，绝不覆盖更新的状态。
     for(const row of rows('skill_state')){
       const key=String(row.key??'')
       if(!key){count('skipped','skill_state');continue}
       const old=one('SELECT updated FROM skill_state WHERE key=?',key)
       if(old&&Number(old.updated)>=Number(row.updated??0)){count('skipped','skill_state');continue}
       insert('skill_state',{key,entry:row.entry,updated:row.updated},'INSERT OR REPLACE')
     }
     for(const row of rows('kb_items'))insert('kb_items',row)
     count('skipped','kb_vault',rows('kb_vault').length)
     // 长期伙伴：入口是本机单例，非空库不覆盖；索引按引用合并；报告不带原编号，也不当作新提醒。
     if(empty){for(const row of rows('companion_state'))insert('companion_state',{...row,chat:mapped(maps.chats,row.chat)},'INSERT OR REPLACE')}
     else count('skipped','companion_state',rows('companion_state').length)
     for(const row of rows('companion_reports')){const {id:_drop,...rest}=row;insert('companion_reports',{...rest,seen:1})}
     // 长期任务：对话映射不到就跳过；运行标记清零。正在进行的先暂停，由用户点继续，不在另一台电脑上自己跑起来。
     for(const row of rows('permanent_jobs')){
       const chatId=mapped(maps.chats,row.chat)
       if(chatId==null){count('skipped','permanent_jobs');continue}
       // 旧备份里统一填的 20 步、2 万 token 不是用户定的，按不限导入。
       const open=row.fail_streak===undefined&&Number(row.budget)===20000&&Number(row.max_steps)===20?{budget:0,max_steps:0}:{}
       const id=insert('permanent_jobs',{...row,...open,chat:chatId,project:mapped(maps.projects,row.project),last_message:mapped(maps.messages,row.last_message),running:0,owner_pid:0,owner_start:null,lease_until:0,next_at:Math.max(Number(row.next_at)||0,importedAt),...(!row.status||row.status==='active'?{status:'paused',last_error:'从备份导入，先暂停。确认后点继续。'}:{})},'INSERT OR IGNORE')
       if(id!=null)maps.jobs.set(String(row.id),id)
     }
     const mapModelRef=ref=>{
       const text=String(ref??'')
       if(!/^[1-9]\d*$/.test(text))return text
       const id=mapped(maps.entries,text)
       return id==null?null:String(id)
     }
     const mapSpeaker=speaker=>{
       const match=/^model:([1-9]\d*)$/.exec(String(speaker??''))
       if(!match)return speaker
       const id=mapped(maps.entries,match[1])
       return id==null?'model:imported':'model:'+id
     }
     const mapModerator=value=>{
       const key=String(value??'').trim()
       if(!key||key==='host')return 'host'
       const match=/^model:([1-9]\d*)$/.exec(key)
       if(!match)return key
       const id=mapped(maps.entries,match[1])
       return id==null?'host':'model:'+id
     }
     // 群聊导入后一律结束，避免在另一台机器上自动接着发言。
     for(const row of rows('group_chats')){
       const chat=mapped(maps.chats,row.chat)
       if(chat==null){count('skipped','group_chats');continue}
       maps.groups.set(String(row.id),insert('group_chats',{...row,chat,project:mapped(maps.projects,row.project),moderator:mapModerator(row.moderator),status:'closed'}))
     }
     for(const row of rows('group_members')){
       const grp=mapped(maps.groups,row.grp)
       if(grp==null){count('skipped','group_members');continue}
       const ref=row.kind==='model'?mapModelRef(row.ref):row.ref
       if(ref==null||ref===''){count('skipped','group_members');continue}
       insert('group_members',{...row,grp,ref})
     }
     for(const row of rows('group_messages')){
       const grp=mapped(maps.groups,row.grp)
       if(grp==null){count('skipped','group_messages');continue}
       insert('group_messages',{...row,grp,speaker:mapSpeaker(row.speaker)})
     }
     for(const row of rows('harness_runs')){
       const chat=mapped(maps.chats,row.chat)
       if(chat==null){count('skipped','harness_runs');continue}
       const running=row.status==='running'
       maps.harness.set(String(row.id),insert('harness_runs',{...row,chat,message:mapped(maps.messages,row.message),bot_run:mapped(maps.runs,row.bot_run),
         item:mapped(maps.items,row.item),...(running?{status:'interrupted',reason:row.reason||'interrupted',ended:row.ended||importedAt}:{}),
         owner_pid:null,owner_start:null,deadline:null,edits:null}))
     }
     // 往事索引在运行记录之后导入：编号直接换成新的。记录没带过来的保留文字，编号换成不会撞上本机记录的。
     for(const row of rows('companion_index')){
       const ref=row.kind==='run'?String(mapped(maps.harness,row.ref)??'imported:'+importedAt+':'+row.ref):row.ref
       const id=insert('companion_index',{...row,ref,chat:mapped(maps.chats,row.chat)},'INSERT OR IGNORE')
       if(id!=null)maps.index.set(String(row.id),id)
     }
     for(const row of rows('harness_events')){
       const runId=mapped(maps.harness,row.run)
       if(runId==null){count('skipped','harness_events');continue}
       let parsed={}
       try{parsed=typeof row.data==='string'?JSON.parse(row.data):row.data&&typeof row.data==='object'?row.data:{}}catch{}
       if(row.type==='context_refs'&&Array.isArray(parsed.recall)){
         parsed={...parsed,recall:parsed.recall.map(item=>{
           if(!item||typeof item!=='object')return null
           const id=Number(item.id)
           if(!Number.isSafeInteger(id))return null
           if(id>=0){const next=mapped(maps.index,id);return next==null?null:{...item,id:next}}
           const next=mapped(maps.messages,-id)
           return next==null?null:{...item,id:-next}
         }).filter(Boolean)}
       }
       insert('harness_events',{...row,run:runId,data:portableEvent(row.type,parsed)})
     }
     for(const row of rows('run_todos')){
       const runId=mapped(maps.harness,row.run),chat=mapped(maps.chats,row.chat)
       if(runId==null||chat==null){count('skipped','run_todos');continue}
       insert('run_todos',{...row,run:runId,chat})
     }
     for(const row of rows('permanent_events')){
       const job=mapped(maps.jobs,row.job)
       if(job==null){count('skipped','permanent_events');continue}
       insert('permanent_events',{...row,job})
     }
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
 const ownerAlive=({owner_pid:pid,owner_start:start})=>{
   if(pid===process.pid)return start==null||Math.abs(start-myStart())<=PID_REUSE_TOLERANCE_MS
   try{process.kill(pid,0)}catch(e){if(e.code==='ESRCH')return false}
   if(start==null)return true
   const actual=pidStart(pid)
   return actual==null||Math.abs(actual-start)<=PID_REUSE_TOLERANCE_MS
 }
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
 // 图片：只收四种格式，按文件头核对类型，单张 2 MB、单条消息最多 4 张共 6 MB。
 const IMAGE_MIME=new Set(['image/png','image/jpeg','image/webp','image/gif'])
 const IMAGE_MAX=2*1024*1024,IMAGES_MAX=4,IMAGES_TOTAL=6*1024*1024
 function parseImages(list){
  if(list==null)return []
  if(!Array.isArray(list)||list.length>IMAGES_MAX)throw Error('最多附加 4 张图片')
  let total=0
  return list.map(item=>{
   if(!item||typeof item!=='object'||!IMAGE_MIME.has(item.mime)||typeof item.data!=='string')throw Error('只支持 PNG、JPEG、WebP 或 GIF 图片')
   const clean=item.data.replace(/\s+/g,'')
   if(!/^[A-Za-z0-9+/]*={0,2}$/.test(clean)||clean.length%4===1)throw Error('图片数据无效')
   const data=Buffer.from(clean,'base64')
   if(!data.length||data.length>IMAGE_MAX||data.toString('base64').replace(/=+$/,'')!==clean.replace(/=+$/,''))throw Error('图片数据无效或超过 2 MB')
   const head=data.subarray(0,12)
   const kind=head.subarray(0,8).equals(Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]))?'image/png'
    :head[0]===0xff&&head[1]===0xd8&&head[2]===0xff?'image/jpeg'
    :head.subarray(0,4).toString('latin1')==='GIF8'?'image/gif'
    :head.subarray(0,4).toString('latin1')==='RIFF'&&head.subarray(8,12).toString('latin1')==='WEBP'?'image/webp':''
   if(kind!==item.mime)throw Error('图片内容与格式不符')
   total+=data.length
   if(total>IMAGES_TOTAL)throw Error('图片总大小超过 6 MB')
   return {name:typeof item.name==='string'?item.name.replace(/[\u0000-\u001f\u007f]/g,'').slice(0,200):'',mime:item.mime,data}
  })
 }
 // 没选过时：有人在场的对话先问再跑；没人盯着的任务当作关闭，不停在那里等批准。
 const shellMode=(unset='ask')=>one('SELECT shell_mode FROM prefs WHERE id=1')?.shell_mode??unset
 // 沙箱默认开；一个开关管开和关。
 const sandboxOn=()=>(one('SELECT sandbox FROM prefs WHERE id=1')?.sandbox??1)===1
 const lang=()=>one('SELECT lang FROM prefs WHERE id=1')?.lang==='zh'?'zh':'en'
 const browserProfile=()=>one('SELECT browser_profile FROM prefs WHERE id=1')?.browser_profile??'isolated'
 // 伙伴卡片边上那圈流光：关、极慢、慢、标准、快、极快。
 const GLOWS=['off','min','slow','normal','fast','max']
 const toolsSettings=()=>{const row=one('SELECT shell_mode,browser_profile,auto_compact,skills_on,memory_on,team_on,web_open,glow,next_ideas FROM prefs WHERE id=1')??{}
  return {shell:row.shell_mode??'ask',browserProfile:row.browser_profile??'isolated',autoCompact:(row.auto_compact??1)===1,skills:(row.skills_on??1)===1,memory:(row.memory_on??1)===1,team:(row.team_on??1)===1,nextIdeas:(row.next_ideas??1)===1,webOpen:row.web_open==='system'?'system':'builtin',glow:GLOWS.includes(row.glow)?row.glow:'normal'}}
 // 主 Agent 执行命令默认是“每次先问”；只有用户亲手关掉过才算关。
 /** 标题取用户自己写的第一行，开头引用的那段话不算。 */
 const titleLine=body=>{const l=body.split('\n');return (l.find(x=>x.trim()&&!/^> ?/.test(x))??l[0]).trim()}
 // 英文不在单词中间截断；中文照字数截。
 const shortTitle=line=>{const c=Array.from(line),cut=c.slice(0,32).join('');return c.length>32&&/\w/.test(c[31])&&/\w/.test(c[32])&&cut.lastIndexOf(' ')>12?cut.slice(0,cut.lastIndexOf(' ')):cut}
 /** 重发：最后一句用户的话后面没有回答（只有失败提示）时，才能换个助手再答一次。 */
 function unanswered(c,message){
   const m=Number.isSafeInteger(message)?one("SELECT id,body FROM messages WHERE id=? AND chat=? AND role='user'",message,c):null
   if(!m)throw Error('消息不存在')
   if(one("SELECT 1 FROM messages WHERE chat=? AND id>? AND role!='error'",c,m.id))throw Error('这句话后面已经有新内容，不能重发')
   return m
 }
 function begin({project:p,chat:c,agent,text,images,resend}){
   const id=transact(()=>{
     const t=chat(p,c)
     if(t.archived)throw Error('请先恢复已归档的对话')
     if(typeof agent!=='string'||!/^[a-zA-Z0-9_-]{1,64}$/.test(agent)||['user','pending','error'].includes(agent))throw Error('请选择本机助手')
     if(one("SELECT 1 FROM messages WHERE chat=? AND role='pending'",c))throw Error('这个对话已有助手正在回复，请稍候')
     // 重发沿用原来那句话和它的图片，去掉上次的失败提示，不多出一条一样的消息。
     if(resend!=null){
       const m=unanswered(c,resend)
       required(m.body,16000)
       run("DELETE FROM messages WHERE chat=? AND id>? AND role='error'",c,m.id)
     }else{
       required(text,16000)
       const pictures=parseImages(images)
       const userId=call({op:'message',project:p,chat:c,text})
       for(const image of pictures)run('INSERT INTO message_images(message,name,mime,data,created) VALUES(?,?,?,?,?)',userId,image.name,image.mime,image.data,Date.now())
     }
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
 const webSearchOn=()=>(one('SELECT web_search FROM prefs WHERE id=1')?.web_search??1)===1
 // ===== v0.28 共享执行内核的运行记录 =====
 const RUN_KEEP=1000
 // result 只说明结果的可信程度：运行结束仅代表助手交了答复，不代表已核验。
 const runRow=r=>r?{...r,executor:r.executor??'api-auto',visibility:r.visibility??'native_tools',result:r.status==='completed'?'reported':'unknown',sources:jsonValue(r.sources,[]),usage:jsonValue(r.usage,null),budget:jsonValue(r.budget,null),materials:jsonValue(r.materials,null),edits:jsonValue(r.edits,null),owner_pid:undefined,owner_start:undefined}:null
 // 只读，不占写锁。
 const READS=new Set(['ideas','state','said','saidText','saidReply','companionIndex'])
 const runs={
   start({chat,message=null,botRun=null,origin,model='',budget=null,executor='api-auto',visibility='native_tools',policy=null,item=null,materials=null}){
     return transact(()=>{
       const started=Date.now()
       const id=Number(run('INSERT INTO harness_runs(chat,message,bot_run,origin,model,status,owner_pid,owner_start,started,deadline,budget,executor,visibility,policy,item,materials) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',chat,message,botRun,origin,model,'running',process.pid,myStart(),started,Number.isFinite(budget?.maxMs)&&budget.maxMs>0?started+budget.maxMs:null,budget?JSON.stringify(budget):null,executor,visibility,policy,item,materials?JSON.stringify(materials):null).lastInsertRowid)
       run('DELETE FROM harness_runs WHERE status!=? AND id<=(SELECT max(id) FROM harness_runs)-?','running',RUN_KEEP)
       return id
     })
   },
   ofMessage:(chat,message)=>runRow(one('SELECT * FROM harness_runs WHERE chat=? AND message=? ORDER BY id DESC LIMIT 1',chat,message)),
   // 一条消息可能换过几次模型，每次运行花掉的都要算进来。
   usageOfMessage(chat,message){let input=0,output=0;for(const r of all('SELECT usage FROM harness_runs WHERE chat=? AND message=?',chat,message)){const u=jsonValue(r.usage,null);input+=Number(u?.input)||0;output+=Number(u?.output)||0}return {input,output}},
   edits(id,value){run('UPDATE harness_runs SET edits=? WHERE id=?',value?JSON.stringify(value):null,id)},
   trusted:chat=>!!one('SELECT 1 FROM web_trust WHERE chat=?',chat),
   trust(chat){run('INSERT OR IGNORE INTO web_trust(chat,created) VALUES(?,?)',chat,Date.now())},
   /** 一个项目的 Token 用量，按保留的运行记录统计；外部助手不报用量，只计次数。 */
   usageOf(project,since){
    const by=new Map()
    for(const r of all('SELECT h.model,h.usage,h.executor FROM harness_runs h JOIN chats c ON c.id=h.chat WHERE c.project=? AND h.started>=?',project,since)){
     let u=null;try{u=JSON.parse(r.usage)}catch{}
     const key=r.model||r.executor||'',x=by.get(key)??{model:key,inputTokens:0,outputTokens:0,totalTokens:0,calls:0,unreported:0}
     x.calls++;if(!u)x.unreported++
     x.inputTokens+=Number(u?.input)||0;x.outputTokens+=Number(u?.output)||0;x.totalTokens=x.inputTokens+x.outputTokens;by.set(key,x)
    }
    return [...by.values()].sort((a,b)=>b.totalTokens-a.totalTokens||b.calls-a.calls)
   },
   projectOf:chat=>one('SELECT project FROM chats WHERE id=?',chat)?.project??null,
   withEdits:()=>all('SELECT * FROM harness_runs WHERE edits IS NOT NULL').map(runRow),
   pendingEdits:chat=>all('SELECT * FROM harness_runs WHERE chat=? AND edits IS NOT NULL ORDER BY id DESC LIMIT 20',chat).map(runRow).find(r=>r.edits?.state==='pending')??null,
   materials(id,labels){run('UPDATE harness_runs SET materials=? WHERE id=?',JSON.stringify(labels),id)},
   // 任务清单按运行保存；模型整份重写，用户在界面上勾选也走这里。
   todo(id,chat,items){run('INSERT INTO run_todos(run,chat,items,updated) VALUES(?,?,?,?) ON CONFLICT(run) DO UPDATE SET items=excluded.items,updated=excluded.updated',id,chat,JSON.stringify(items),Date.now())},
   todoOf:id=>jsonValue(one('SELECT items FROM run_todos WHERE run=?',id)?.items,[]),
   event(id,type,data={}){
     run('INSERT INTO harness_events(run,seq,type,data,created) SELECT ?,coalesce(max(seq),0)+1,?,?,? FROM harness_events WHERE run=?',id,type,eventJson(type,data),Date.now(),id)
   },
   // 终态只写一次：迟到的结果不能改写已结束的运行。
   finish(id,{status,reason='',steps=0,sources=[],usage=null}){
     return Number(run("UPDATE harness_runs SET status=?,reason=?,steps=?,sources=?,usage=?,ended=? WHERE id=? AND status='running'",status,reason,steps,JSON.stringify(sources),usage?JSON.stringify(usage):null,Date.now(),id).changes)>0
   },
   get:id=>runRow(one('SELECT * FROM harness_runs WHERE id=?',id)),
   list:(chat,limit=100)=>all('SELECT * FROM harness_runs WHERE chat=? AND message IS NOT NULL ORDER BY id DESC LIMIT ?',chat,limit).map(runRow),
   // 同一目标的全部尝试：主助手的运行经 bot_runs 关联，worker 的直接带任务编号。
   ofItem:(item,limit=100)=>all('SELECT * FROM harness_runs WHERE item=? OR bot_run IN (SELECT id FROM bot_runs WHERE item=?) ORDER BY id DESC LIMIT ?',item,item,limit).map(runRow),
   active:chat=>runRow(one("SELECT * FROM harness_runs WHERE chat=? AND message IS NOT NULL AND status='running' ORDER BY id DESC LIMIT 1",chat)),
   events:(id,after=0)=>all('SELECT seq,type,data,created FROM harness_events WHERE run=? AND seq>? ORDER BY seq LIMIT 500',id,after).map(e=>({...e,data:jsonValue(e.data,{})})),
   // 启动时：所有者进程已不在的运行标为中断，不自动重跑。
   recover(){
     let n=0
     for(const r of all("SELECT id,owner_pid,owner_start FROM harness_runs WHERE status='running'"))if(!ownerAlive(r))n+=Number(run("UPDATE harness_runs SET status='interrupted',reason='interrupted',ended=? WHERE id=? AND status='running'",Date.now(),r.id).changes)
     return n
   },
   interruptMine(){run("UPDATE harness_runs SET status='interrupted',reason='interrupted',ended=? WHERE status='running' AND owner_pid=? AND owner_start IS ?",Date.now(),process.pid,myStart())}
 }
 function close(){
   try{runs.interruptMine()}catch{}
   if(owned.size)transact(()=>{for(const id of owned)interrupt(id)})
   owned.clear()
   statements.close()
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
 const botSelect="SELECT c.bot AS id,c.name,t.title,c.instructions,c.model,c.paused,c.workdir,c.created,c.avatar,c.role,c.memory,t.updated FROM bot_config c JOIN chats t ON t.id=c.bot WHERE t.kind='bot'"
 // 列表不含证据正文（evidence 只在单条 run 查询里返回）与笔记账本（memory_log 只在 botMemoryHistory 返回）。NULL 统一成默认值。
  const runColumns="id,bot,schedule,kind,status,started,ended,error,summary,coalesce(title,'') AS title,coalesce(brief,'') AS brief,coalesce(reviewed,0) AS reviewed,coalesce(reason,'') AS reason,item,review"
  const scheduleColumns="id,bot,label,rule,timezone,enabled,next_at,last_at,created,coalesce(gate,'') AS gate,snapshot,last_checked,coalesce(paths,'') AS paths,coalesce(last_result,'') AS last_result,coalesce(fails,0) AS fails,coalesce(propose,'') AS propose,proposal,proposal_snapshot,coalesce(brief,'') AS brief,project"
  const BOT_ROLE_MAX=200,BOT_MEMORY_MAX=4000,BOT_MEMORY_LOG_MAX=10,BOT_MEMORY_LOG_CHARS=20000
  const ITEM_STATUSES=['planned','working','waiting','needs_you','done','canceled']
  const ITEM_TITLE_MAX=200,ITEM_NOTE_MAX=4000,ITEM_DONE_MEANS_MAX=2000,ITEM_CHECKS_MAX=5,ITEM_JSON_MAX=8000,ITEM_CLOSE_NOTE_MAX=2000
  // 可空 JSON 列：坏 JSON/旧包空值一律回退，不因历史损坏阻断读取。
  function jsonValue(text,fallback){
    if(typeof text!=='string'||!text)return fallback
    try{return JSON.parse(text)}catch{return fallback}
  }
  function jsonColumn(value,fallback,label,max=ITEM_JSON_MAX){
    if(value===undefined)value=fallback
    let text
    try{text=JSON.stringify(value)}catch{throw Error(label+'格式无效')}
    if(typeof text!=='string'||text.length>max)throw Error(label+'过长')
    return text
  }
  function itemChecks(value){
    if(value===undefined)return '[]'
    let list=value
    if(typeof value==='string'){
      try{list=JSON.parse(value)}catch{throw Error('检查项格式无效')}
    }
    if(!Array.isArray(list))throw Error('检查项需为数组')
    if(list.length>ITEM_CHECKS_MAX)throw Error('检查项不能超过 5 条')
    return jsonColumn(list,[],'检查项')
  }
  function itemBudget(value){
    if(value===undefined)return '{}'
    let data=value
    if(typeof value==='string'){
      try{data=JSON.parse(value)}catch{throw Error('预算格式无效')}
    }
    if(data===null||typeof data!=='object'||Array.isArray(data))throw Error('预算需为对象')
    return jsonColumn(data,{},'预算')
  }
  function itemRow(row){
    if(!row)return null
    const checks=jsonValue(row.checks,[]),budget=jsonValue(row.budget,{}),review=jsonValue(row.review,null)
    return {...row,
      checks:Array.isArray(checks)?checks:[],
      budget:budget&&typeof budget==='object'&&!Array.isArray(budget)?budget:{},
      review,question:jsonValue(row.question,null),dispatch:jsonValue(row.dispatch,null),crew:jsonValue(row.crew,null)}
  }
  function eventRow(row){
    return row?{...row,data:jsonValue(row.data,{})}:null
  }
  function itemRef(value,label){
    if(value==null)return null
    if(!Number.isSafeInteger(value)||value<1)throw Error(label+'无效')
    return value
  }
  function botConfigRow(row){
    if(!row)return null
    const rules=jsonValue(row.rules,[]),watch=jsonValue(row.watch,{}),dismissed=jsonValue(row.watch_dismissed,{})
    return {...row,notify:notifyMetadata(row.notify),
      rules:Array.isArray(rules)?rules:[],
      watch:watch&&typeof watch==='object'&&!Array.isArray(watch)?watch:{},
      watch_dismissed:dismissed&&typeof dismissed==='object'&&!Array.isArray(dismissed)?dismissed:{}}
  }
  function notifyMetadata(text){
    const value=jsonValue(text,null)
    return text?.length<=1000&&value&&['feishu','dingtalk','wecom'].includes(value.provider)&&typeof value.name==='string'&&value.name.trim().length>=1&&value.name.length<=80&&
      typeof value.enabled==='boolean'&&Object.keys(value).every(k=>['provider','name','enabled'].includes(k))?value:null
  }
 function botMemoryText(v){
   if(typeof v!=='string'||v.length>BOT_MEMORY_MAX)throw Error('Bot 笔记过长')
   if(WRITE_FILTER.test(v))throw Error('Bot 笔记包含疑似密钥，请删除后再保存')
   return v.trim()?v:null
 }
 // 笔记账本：JSON 数组 [{at,run,stale?,text}]，at 严格递增。坏 JSON/坏条目按空处理，不因历史损坏阻断笔记读写。
 function parseMemoryLog(v){
   if(typeof v!=='string'||!v)return []
   let list
   try{list=JSON.parse(v)}catch{return []}
   if(!Array.isArray(list))return []
   const out=[]
   for(const item of list){
     if(!item||typeof item!=='object'||!Number.isSafeInteger(item.at)||typeof item.text!=='string'||item.text.length>BOT_MEMORY_MAX)continue
     const run=Number.isSafeInteger(item.run)?item.run:null
     out.push({at:item.at,run,text:item.text,...(item.stale===true?{stale:true}:{})})
   }
   return out.sort((a,b)=>a.at-b.at)
 }
 function packMemoryLog(list){
   while(list.length&&(list.length>BOT_MEMORY_LOG_MAX||JSON.stringify(list).length>BOT_MEMORY_LOG_CHARS))list.shift()
   if(!list.length)return null
   return JSON.stringify(list.map(x=>({at:x.at,run:x.run??null,text:x.text,...(x.stale===true?{stale:true}:{})})))
 }
 // 追加一条历史：若账本为空而旧笔记非空，先补一条基线（来源未知，run=null），避免首次修改丢失原文。
 function appendLog(logText,oldMemory,nextText,{run=null,at=Date.now()}={}){
   const list=parseMemoryLog(logText)
   let stamp=at
   if(!list.length&&oldMemory)list.push({at:Math.max(0,stamp-1),run:null,text:oldMemory})
   const lastAt=list.length?list.at(-1).at:0
   stamp=Math.max(stamp,lastAt+1)
   list.push({at:stamp,run:Number.isSafeInteger(run)?run:null,text:nextText??''})
   return packMemoryLog(list)
 }
 // 导入另一台机器的备份：run 编号会重新分配，全部标记为来源失效（stale），坏 JSON 置 NULL；仍满足 10 条/20000 字上限。
 function staleMemoryLog(v){
   if(typeof v!=='string'||!v)return null
   let list
   try{list=JSON.parse(v)}catch{return null}
   if(!Array.isArray(list))return null
   const out=[]
   for(const item of list){
     if(!item||typeof item!=='object'||!Number.isSafeInteger(item.at)||typeof item.text!=='string')continue
     out.push({at:item.at,run:null,text:item.text.slice(0,BOT_MEMORY_MAX),stale:true})
   }
   return packMemoryLog(out.sort((a,b)=>a.at-b.at))
 }
 function memoryLogOf(botId){
   const row=one('SELECT memory_log FROM bot_config WHERE bot=?',botId)
   return row?.memory_log??null
 }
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
     // 与 setWorkdir 一致：规范化为真实目录后再存，授权按精确路径匹配。
     patch.workdir=input.workdir?.trim()?canonical(input.workdir.trim()):null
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
   if(Object.hasOwn(input,'role')&&input.role!==undefined){
     if(input.role!==null&&(typeof input.role!=='string'||input.role.trim().length>BOT_ROLE_MAX))throw Error('Bot 定位过长')
     patch.role=input.role?.trim()||null
   }
   if(Object.hasOwn(input,'memory')&&input.memory!==undefined)patch.memory=input.memory===null?null:botMemoryText(input.memory)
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
 const clip=(v,max)=>{const s=String(v??'');return s.length>max?s.slice(0,max):s}
 const bots={
   list:()=>all(botSelect+' ORDER BY c.created DESC,c.bot DESC'),
   listSummary:()=>all(botSelect.replace('c.instructions','substr(c.instructions,1,600) AS instructions')
     .replace('c.avatar',"CASE WHEN c.avatar LIKE 'bot-_' THEN c.avatar ELSE NULL END AS avatar,c.avatar IS NOT NULL AS hasAvatar")
     .replace(',c.memory','')+' ORDER BY c.created DESC,c.bot DESC'),
   configFields:bot=>one('SELECT rules,watch,watch_dismissed FROM bot_config WHERE bot=?',bot)??{},
   projectPlace:id=>one('SELECT name,path FROM projects WHERE id=?',id)??null,
   hasProject:id=>!!one('SELECT 1 FROM projects WHERE id=?',id),
   hasTask:(id,project)=>!!one('SELECT 1 FROM tasks WHERE id=? AND (? IS NULL OR project=?)',id,project??null,project??null),
   channelSecrets:bot=>all('SELECT secret FROM bot_channels WHERE bot=?',bot).map(row=>row.secret),
   dailyRuns:(bot,since)=>Number(one("SELECT count(*) AS n FROM bot_runs WHERE bot=? AND status!='skipped' AND started>=?",bot,since).n),
   activeItemRun:(item,unfinished=false)=>!!one("SELECT 1 FROM bot_runs WHERE item=? AND (status='running' OR (? AND ended IS NULL)) LIMIT 1",item,+unfinished),
   liveItemRuns:item=>all("SELECT id FROM bot_runs WHERE item=? AND status IN ('running','awaiting_human')",item),
   runningRun:bot=>!!one("SELECT 1 FROM bot_runs WHERE bot=? AND status='running' LIMIT 1",bot),
   itemRound:item=>Number(one("SELECT coalesce(max(id),0) AS id FROM bot_runs WHERE item=? AND reason IN ('item.run','answer')",item).id),
   countsByStatus(bot){
     const counts={planned:0,working:0,waiting:0,needsYou:0,done:0,canceled:0}
     for(const row of all('SELECT status,count(*) AS n FROM bot_items WHERE bot=? GROUP BY status',bot??null))
       counts[row.status==='needs_you'?'needsYou':row.status]=Number(row.n)
     return counts
   },
   get(id){const row=one(botSelect+' AND c.bot=?',id??null);if(!row)throw Error('Bot 不存在');return row},
   create({name,instructions='',model='api-auto',workdir=null,avatar=null,role,memory}){
     const patch=botPatch({name,instructions,model,workdir,avatar,role,memory}),now=Date.now()
     return transact(()=>{
       const id=Number(run("INSERT INTO chats(project,kind,title,draft,pin,archived,updated,workdir) VALUES(NULL,'bot',?,'',0,0,?,?)",patch.name,now,patch.workdir).lastInsertRowid)
       const log=patch.memory?JSON.stringify([{at:now,run:null,text:patch.memory}]):null
       run('INSERT INTO bot_config(bot,name,instructions,model,paused,workdir,created,avatar,role,memory,memory_log) VALUES(?,?,?,?,0,?,?,?,?,?,?)',id,patch.name,patch.instructions,patch.model,patch.workdir,now,patch.avatar??null,patch.role??null,patch.memory??null,log)
       return {id}
     })
   },
   update(id,input){
     return transact(()=>{
       const old=bots.get(id)
       const patch=botPatch(input)
       const updated=Date.now()
       // 笔记实际变化才记账；未变化不追加历史（清空留一条空文本历史，可恢复）。
       if(Object.hasOwn(patch,'memory')&&patch.memory!==(old.memory??null)){
         const log=appendLog(memoryLogOf(id),old.memory??null,patch.memory??'',{at:updated})
         run('UPDATE bot_config SET memory=?,memory_log=? WHERE bot=?',patch.memory??null,log,id)
         delete patch.memory
       }
       botWrite('bot_config',id,patch,['name','instructions','model','workdir','paused','avatar','role','memory'])
       const chatPatch={updated}
       if(Object.hasOwn(patch,'name'))chatPatch.title=patch.name
       if(Object.hasOwn(patch,'workdir'))chatPatch.workdir=patch.workdir
       botWrite('chats',id,chatPatch,['title','workdir','updated'])
       // 换目录：旧授权、旧基线与未处理的提议一律作废；清空目录时门控、路径与提议模式一并关闭；未处理的等待卡片一并取消。
       if(Object.hasOwn(patch,'workdir')&&patch.workdir!==old.workdir){
         run('DELETE FROM chat_grants WHERE chat=?',id)
         run('UPDATE bot_schedules SET snapshot=NULL,last_checked=NULL,last_result=NULL,proposal=NULL,proposal_snapshot=NULL,fails=0 WHERE bot=?',id)
         if(!patch.workdir)run("UPDATE bot_schedules SET gate='',paths=NULL,propose=NULL WHERE bot=?",id)
         run("UPDATE bot_runs SET status='failed',ended=?,error=? WHERE bot=? AND status='awaiting_human'",updated,'工作目录已变更，原等待已取消',id)
       }
       return {id}
     })
   },
   appendMemory(id,text,{run:runId=null}={}){
     return transact(()=>{
       const old=bots.get(id)
       if(typeof text!=='string'||!text.trim())throw Error('笔记内容不能为空')
       if(runId!=null){
         const row=Number.isSafeInteger(runId)?one('SELECT bot FROM bot_runs WHERE id=?',runId):null
         if(!row||row.bot!==id)throw Error('运行记录不存在或不属于此 Bot')
       }
       const add=text.trim(),merged=old.memory?old.memory.replace(/\s+$/,'')+'\n\n'+add:add
       if(merged.length>BOT_MEMORY_MAX)throw Error('Bot 笔记已达 4000 字上限，请先精简')
       const memory=botMemoryText(merged)
       const log=appendLog(memoryLogOf(id),old.memory??null,memory??'',{run:runId,at:Date.now()})
       run('UPDATE bot_config SET memory=?,memory_log=? WHERE bot=?',memory,log,id)
       return {memory}
     })
   },
   // 历史版本列表：只读校验每条来源是否仍属于本 Bot；悬空的 run 标 stale 并隐藏编号（不跳到别的运行）。
   memoryHistory(id){
     bots.get(id)
     const list=parseMemoryLog(memoryLogOf(id))
     return list.map(item=>{
       let stale=item.stale===true
       let title=''
       if(item.run!=null){
         const row=one('SELECT bot,coalesce(title,\'\') AS title FROM bot_runs WHERE id=?',item.run)
         if(!row||row.bot!==id){stale=true;title=''}else title=row.title||''
       }
       return {at:item.at,run:stale&&item.run!=null?null:item.run,stale,title,text:item.text}
     })
   },
   // 恢复到指定历史版本：生成一条新历史（文本精确，可再恢复），同样经过密钥与长度校验；空文本归一为 NULL。
   restoreMemory(id,at){
     return transact(()=>{
       const old=bots.get(id)
       const target=parseMemoryLog(memoryLogOf(id)).find(x=>x.at===at)
       if(!target)throw Error('历史版本不存在或已被清理')
       if(typeof target.text!=='string'||target.text.length>BOT_MEMORY_MAX)throw Error('Bot 笔记过长')
       if(WRITE_FILTER.test(target.text))throw Error('Bot 笔记包含疑似密钥，请删除后再保存')
       const memory=target.text.trim()?target.text:null,stamp=Date.now()
       const log=appendLog(memoryLogOf(id),old.memory??null,memory??'',{at:stamp})
       const last=parseMemoryLog(log).at(-1)
       run('UPDATE bot_config SET memory=?,memory_log=? WHERE bot=?',memory,log,id)
       return {memory,at:last?.at??stamp}
     })
   },
   remove(id){bots.get(id);run('DELETE FROM chats WHERE id=?',id)},
   setPaused(id,paused){bots.get(id);run('UPDATE bot_config SET paused=? WHERE bot=?',+!!paused,id);return {paused:!!paused}},
   // 项目或普通对话里建的定时任务由宿主代管的 Bot 执行：同一来源只用一个。
   hostBot:key=>one('SELECT bot FROM bot_config WHERE host_for=? ORDER BY bot LIMIT 1',String(key))?.bot??null,
   setHost(id,key){bots.get(id);run('UPDATE bot_config SET host_for=? WHERE bot=?',String(key),id)},
   // 消息下面的任务卡片：只记指向哪一条，内容每次现取，删掉了就如实显示已删除。
   addCard(message,card){
     const row=one('SELECT cards FROM messages WHERE id=?',message)
     if(!row)return
     let list=[];try{list=JSON.parse(row.cards||'[]')}catch{}
     if(!Array.isArray(list))list=[]
     list=[...list.filter(c=>c?.kind!==card.kind||c?.id!==card.id),{kind:card.kind,id:card.id,title:String(card.title??'').slice(0,80)}].slice(-12)
     run('UPDATE messages SET cards=? WHERE id=?',JSON.stringify(list),message)
   },
   listSchedules:bot=>all('SELECT '+scheduleColumns+' FROM bot_schedules WHERE bot=? ORDER BY id ASC',bot??null),
   schedule:id=>one('SELECT '+scheduleColumns+' FROM bot_schedules WHERE id=?',id??null)??null,
   addSchedule({bot,label='',rule,timezone='',enabled=true,nextAt=null,created=Date.now(),gate='',paths='',propose='',brief='',project=null}){
     bots.get(bot)
     return {id:Number(run('INSERT INTO bot_schedules(bot,label,rule,timezone,enabled,next_at,created,gate,paths,propose,brief,project) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',bot,label,rule,timezone,+!!enabled,nextAt,created,gate||'',paths||'',propose||'',brief||'',project??null).lastInsertRowid)}
   },
   updateSchedule(id,patch){
     requireSchedule(id)
     const values={...patch}
     if(Object.hasOwn(values,'enabled'))values.enabled=+!!values.enabled
     botWrite('bot_schedules',id,values,['label','rule','timezone','enabled','next_at','last_at','gate','snapshot','last_checked',
       'paths','last_result','fails','propose','proposal','proposal_snapshot','brief'])
     return {id}
   },
   removeSchedule(id){requireSchedule(id);run('DELETE FROM bot_schedules WHERE id=?',id)},
   setScheduleNext(id,patch){
     const values={}
     for(const [from,to] of [['nextAt','next_at'],['lastAt','last_at'],['enabled','enabled'],['lastChecked','last_checked'],['snapshot','snapshot'],
       ['lastResult','last_result'],['fails','fails'],['proposal','proposal'],['proposalSnapshot','proposal_snapshot'],['propose','propose'],['paths','paths']])
       if(Object.hasOwn(patch,from))values[to]=patch[from]
     return bots.updateSchedule(id,values)
   },
   due:now=>all('SELECT s.* FROM bot_schedules s JOIN bot_config c ON c.bot=s.bot WHERE s.enabled=1 AND s.next_at IS NOT NULL AND s.next_at<=? AND c.paused=0 ORDER BY s.next_at ASC,s.id ASC',now),
   // 启动与恢复暂停时用于“不补跑”：已过期的启用规则（含暂停的 Bot），可按 Bot 过滤。
   overdue:(now,bot=null)=>all('SELECT '+scheduleColumns+' FROM bot_schedules WHERE enabled=1 AND next_at IS NOT NULL AND next_at<? AND (? IS NULL OR bot=?) ORDER BY id',now,bot,bot),
   runs(bot,limit=20){
     const count=Number.isFinite(limit)?Math.min(100,Math.max(1,Math.trunc(limit))):20
     return all('SELECT '+runColumns+' FROM bot_runs WHERE bot=? ORDER BY id DESC LIMIT ?',bot??null,count)
   },
   run:id=>one('SELECT '+runColumns+",coalesce(evidence,'') AS evidence FROM bot_runs WHERE id=?",id??null)??null,
   lastRun:bot=>one('SELECT '+runColumns+' FROM bot_runs WHERE bot=? ORDER BY id DESC LIMIT 1',bot??null)??null,
   lastScheduledRun:bot=>one("SELECT "+runColumns+" FROM bot_runs WHERE bot=? AND kind='schedule' AND status!='skipped' ORDER BY id DESC LIMIT 1",bot??null)??null,
   awaiting:bot=>one("SELECT "+runColumns+" FROM bot_runs WHERE bot=? AND status='awaiting_human' ORDER BY id DESC LIMIT 1",bot??null)??null,
   counts:bot=>one(`SELECT coalesce(sum(CASE WHEN coalesce(reviewed,0)=0 AND status IN ('done','failed','awaiting_human') THEN 1 ELSE 0 END),0) AS unread,
     coalesce(sum(CASE WHEN status='awaiting_human' THEN 1 ELSE 0 END),0) AS awaiting FROM bot_runs WHERE bot=?`,bot??null),
   // 最近已完成运行的标题与结论，供触发运行的参考层使用。
   priorRuns:(bot,exclude=null,limit=2)=>all("SELECT id,kind,coalesce(title,'') AS title,summary,ended FROM bot_runs WHERE bot=? AND status='done' AND summary!='' AND id IS NOT ? ORDER BY id DESC LIMIT ?",bot??null,exclude,limit),
    startRun({bot,schedule=null,kind,status='running',started,ended=null,error='',summary='',title='',brief='',evidence='',reason='',item:itemId=null,review=null}){
      return {id:Number(run('INSERT INTO bot_runs(bot,schedule,kind,status,started,ended,error,summary,title,brief,evidence,reviewed,reason,item,review) VALUES(?,?,?,?,?,?,?,?,?,?,?,0,?,?,?)',
        bot,schedule,kind,status,started,ended,error,summary,clip(title,200),clip(brief,4000),clip(evidence,6000),clip(reason,40),
        itemRef(itemId,'工作项'),review??null).lastInsertRowid)}
   },
   recordRun(row){return bots.startRun({...row,ended:row.ended??row.started})},
   finishRun(id,patch){
     const values={...patch}
     if(Object.hasOwn(values,'evidence'))values.evidence=clip(values.evidence,6000)
     if(Object.hasOwn(values,'reviewed'))values.reviewed=+!!values.reviewed
     if(Object.hasOwn(values,'reason'))values.reason=clip(values.reason,40)
      if(Object.hasOwn(values,'item'))values.item=itemRef(values.item,'工作项')
      botWrite('bot_runs',id,values,['status','ended','error','summary','evidence','reviewed','reason','item','review'])
    },
    runsSince:(bot,since)=>Number(one("SELECT count(*) AS n FROM bot_runs WHERE bot=? AND kind='schedule' AND status!='skipped' AND started>=?",bot,since).n),
    // 每项每日运行上限：按 bot_runs.item 统计（含所有来源，调用方自行决定窗口）。
    itemRunsSince(itemId,since){
      if(!Number.isSafeInteger(itemId))return 0
      return Number(one('SELECT count(*) AS n FROM bot_runs WHERE item=? AND started>=?',itemId,Number.isFinite(since)?since:0).n)
    },
    items(botId){
      return all(`SELECT * FROM bot_items WHERE bot=? ORDER BY CASE status
        WHEN 'needs_you' THEN 0 WHEN 'working' THEN 1 WHEN 'planned' THEN 2
        WHEN 'waiting' THEN 3 WHEN 'done' THEN 4 WHEN 'canceled' THEN 5 ELSE 6 END,
        updated DESC,id DESC`,botId??null).map(itemRow)
    },
    item:id=>itemRow(one('SELECT * FROM bot_items WHERE id=?',id??null)),
    dispatchAtomic:fn=>transact(fn),
    dispatchPending:bot=>Number(one("SELECT count(*) AS n FROM bot_items WHERE bot=? AND status='needs_you' AND json_valid(dispatch) AND json_extract(dispatch,'$.state')='planned'",bot).n),
    dispatchActive:at=>all(`SELECT id FROM bot_items WHERE json_valid(dispatch) AND json_extract(dispatch,'$.state') IN ('dispatched','collecting') AND paused=0 AND status NOT IN ('done','canceled')
      UNION ALL SELECT s.item AS id FROM bot_events s WHERE s.type='dispatch.start' AND json_valid(s.data)
      AND json_extract(s.data,'$.leaseUntil')>? AND json_extract(s.data,'$.flight') IS NOT NULL
      AND NOT EXISTS(SELECT 1 FROM bot_events e WHERE e.type='dispatch.route' AND json_valid(e.data)
        AND json_extract(e.data,'$.released')=1 AND json_extract(e.data,'$.flight')=json_extract(s.data,'$.flight'))`,at),
    withCopies:()=>all("SELECT id FROM bot_items WHERE crew IS NOT NULL AND json_valid(crew) AND json_extract(crew,'$.copy') IS NOT NULL"),
    crewActive:()=>all("SELECT id FROM bot_items WHERE crew IS NOT NULL AND json_valid(crew) AND json_extract(crew,'$.state') IN ('planning','running','reporting')").map(r=>r.id),
    dispatchUsed(root,since){
      return Number(one("SELECT count(*) AS n FROM bot_events WHERE type IN ('dispatch.start','dispatch.route') AND created>=? AND json_valid(data) AND json_extract(data,'$.charge')=1 AND json_extract(data,'$.root')=?",since,root).n)
    },
    createItem({bot,title,note='',done_means='',checks,budget,kind='task',parent=null,project=null,task=null,origin='user'}={}){
      if(!Number.isSafeInteger(bot))throw Error('Bot 不存在')
      bots.get(bot)
      if(typeof title!=='string'||!title.trim()||title.trim().length>ITEM_TITLE_MAX)throw Error('工作项标题需为 1 至 200 个字符')
      if(typeof note!=='string'||note.length>ITEM_NOTE_MAX)throw Error('工作项备注不能超过 4000 字')
      if(typeof done_means!=='string'||done_means.length>ITEM_DONE_MEANS_MAX)throw Error('完成标准不能超过 2000 字')
      if(typeof kind!=='string'||!['goal','task'].includes(kind))throw Error('工作项类型无效')
      if(typeof origin!=='string'||!origin.trim()||origin.trim().length>40)throw Error('工作项来源无效')
      const parentId=itemRef(parent,'父工作项'),projectId=itemRef(project,'项目'),taskId=itemRef(task,'任务')
      if(parentId!=null){
        const row=one('SELECT bot FROM bot_items WHERE id=?',parentId)
        if(!row||row.bot!==bot)throw Error('父工作项不存在或不属于此 Bot')
      }
      const checksText=itemChecks(checks),budgetText=itemBudget(budget),now=Date.now()
      return transact(()=>{
        if(one('SELECT count(*) AS n FROM bot_items WHERE bot=?',bot).n>=500)throw Object.assign(Error('工作项已达到 500 条上限'),{code:'item_limit',itemReason:'item_limit'})
        const id=Number(run(`INSERT INTO bot_items(bot,project,task,parent,kind,title,note,status,origin,done_means,checks,budget,created,updated)
          VALUES(?,?,?,?,?,?,?,'planned',?,?,?,?,?,?)`,bot,projectId,taskId,parentId,kind,title.trim(),note,origin.trim(),done_means,checksText,budgetText,now,now).lastInsertRowid)
        return bots.item(id)
      })
    },
    updateItem(id,patch={}){
      if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('工作项更新无效')
      return transact(()=>{
        if(!itemRef(id,'工作项')||!one('SELECT 1 FROM bot_items WHERE id=?',id))throw Error('工作项不存在')
        const values={}
        if(Object.hasOwn(patch,'dispatch'))values.dispatch=dispatchColumn(patch.dispatch)
        if(Object.hasOwn(patch,'crew'))values.crew=crewColumn(patch.crew)
        if(Object.hasOwn(patch,'kind')){
          if(!['goal','task'].includes(patch.kind))throw Error('工作项类型无效')
          values.kind=patch.kind
        }
        if(Object.hasOwn(patch,'title')){
          if(typeof patch.title!=='string'||!patch.title.trim()||patch.title.trim().length>ITEM_TITLE_MAX)throw Error('工作项标题需为 1 至 200 个字符')
          values.title=patch.title.trim()
        }
        if(Object.hasOwn(patch,'note')){
          if(typeof patch.note!=='string'||patch.note.length>ITEM_NOTE_MAX)throw Error('工作项备注不能超过 4000 字')
          values.note=patch.note
        }
        if(Object.hasOwn(patch,'status')){
          if(!ITEM_STATUSES.includes(patch.status))throw Error('工作项状态无效')
          values.status=patch.status
        }
        if(Object.hasOwn(patch,'done_means')){
          if(typeof patch.done_means!=='string'||patch.done_means.length>ITEM_DONE_MEANS_MAX)throw Error('完成标准不能超过 2000 字')
          values.done_means=patch.done_means
        }
        if(Object.hasOwn(patch,'checks'))values.checks=itemChecks(patch.checks)
        if(Object.hasOwn(patch,'budget'))values.budget=itemBudget(patch.budget)
        for(const key of ['review','question']){
          if(!Object.hasOwn(patch,key))continue
          values[key]=patch[key]==null?null:jsonColumn(patch[key],null,key==='review'?'复核结果':'问题')
        }
        for(const key of ['chain','stall']){
          if(!Object.hasOwn(patch,key))continue
          if(!Number.isSafeInteger(patch[key])||patch[key]<0)throw Error(key==='chain'?'链路深度无效':'停滞计数无效')
          values[key]=patch[key]
        }
        if(Object.hasOwn(patch,'paused'))values.paused=+!!patch.paused
        for(const [key,label] of [['run','关联运行'],['closed','关闭时间'],['parent','父工作项'],['project','项目'],['task','任务']]){
          if(Object.hasOwn(patch,key))values[key]=itemRef(patch[key],label)
        }
        if(Object.hasOwn(patch,'close_note')){
          if(typeof patch.close_note!=='string'||patch.close_note.length>ITEM_CLOSE_NOTE_MAX)throw Error('关闭说明不能超过 2000 字')
          values.close_note=patch.close_note
        }
        values.updated=Date.now()
        const keys=Object.keys(values)
        run('UPDATE bot_items SET '+keys.map(k=>k+'=?').join(',')+' WHERE id=?',...keys.map(k=>values[k]),id)
        return bots.item(id)
      })
    },
    addEvent({bot,item:itemId=null,channel=null,run:runId=null,type,actor='system',data={},dedupe=null,created=Date.now()}={}){
      if(!Number.isSafeInteger(bot))throw Error('Bot 不存在')
      bots.get(bot)
      if(typeof type!=='string'||!type.trim()||type.trim().length>80)throw Error('事件类型无效')
      if(typeof actor!=='string'||!actor.trim()||actor.trim().length>40)throw Error('事件来源无效')
      let payload
      if(typeof data==='string'){
        try{payload=JSON.stringify(JSON.parse(data))}catch{throw Error('事件数据格式无效')}
      }else{
        try{payload=JSON.stringify(data)}catch{throw Error('事件数据格式无效')}
      }
      if(typeof payload!=='string'||payload.length>4000)throw Error('事件数据过长')
      let dedupeValue=null
      if(dedupe!=null){
        if(typeof dedupe!=='string'||dedupe.length>200)throw Error('事件去重键无效')
        dedupeValue=dedupe.trim()||null
      }
      const itemValue=itemRef(itemId,'工作项'),channelValue=itemRef(channel,'通道'),runValue=itemRef(runId,'运行')
      return transact(()=>{
        const info=run('INSERT OR IGNORE INTO bot_events(bot,item,channel,run,type,actor,data,dedupe,created) VALUES(?,?,?,?,?,?,?,?,?)',
          bot,itemValue,channelValue,runValue,type.trim(),actor.trim(),payload,dedupeValue,created)
        if(!info.changes)return false
        // Keep sent receipts for quotas and UTC-day dedupe even when ordinary events are noisy.
        run(`DELETE FROM bot_events WHERE bot=? AND id NOT IN
          (SELECT id FROM bot_events WHERE bot=? ORDER BY id DESC LIMIT 1000)
          AND NOT(type='notify' AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='sent' ELSE 0 END AND created>=?)
          AND NOT(type IN ('dispatch.start','dispatch.route') AND CASE WHEN json_valid(data) THEN json_extract(data,'$.charge')=1 OR json_extract(data,'$.released')=1 ELSE 0 END AND created>=?)`,bot,bot,created-31*86400000,created-86400000)
        return eventRow(one('SELECT * FROM bot_events WHERE id=?',info.lastInsertRowid))
      })
    },
    events(botId,options={}){
      const {limit=500,item:itemId,type}={...options}
      const requested=Number(limit)
      const count=Number.isFinite(requested)?Math.min(1000,Math.max(1,Math.trunc(requested))):500
      let sql='SELECT * FROM bot_events WHERE bot=?',params=[botId??null]
      if(itemId!=null){
        if(!Number.isSafeInteger(itemId)||itemId<1)throw Error('工作项无效')
        sql+=' AND item=?';params.push(itemId)
      }
      if(type!=null){sql+=' AND type=?';params.push(String(type))}
      return all(sql+' ORDER BY id DESC LIMIT ?',...params,count).map(eventRow)
    },
    notifyCount(bot,since){
      return Number(one(`SELECT count(*) AS n FROM bot_events WHERE bot=? AND type='notify' AND created>=?
        AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='sent' ELSE 0 END`,bot,since).n)
    },
    notifyLast(bot,sent=false){
      return eventRow(one(`SELECT * FROM bot_events WHERE bot=? AND type='notify'
        ${sent?"AND CASE WHEN json_valid(data) THEN json_extract(data,'$.status')='sent' ELSE 0 END":''}
        ORDER BY created DESC,id DESC LIMIT 1`,bot))
    },
    seenDedupe:(bot,key)=>!!one('SELECT 1 FROM bot_events WHERE bot=? AND dedupe=?',bot,key),
    reportData(bot,since){
      bots.get(bot)
      const runs=all('SELECT item,status,started,ended FROM bot_runs WHERE bot=? AND coalesce(ended,started)>=? ORDER BY coalesce(ended,started) DESC,id DESC LIMIT 1001',bot,since)
      const events=all('SELECT type,data,created FROM bot_events WHERE bot=? AND created>=? ORDER BY created DESC,id DESC LIMIT 1001',bot,since)
      // Exactly 1000 runs are complete; 1000 events may already have lost older rows to retention.
      return {runs:runs.slice(0,1000),events:events.slice(0,1000),truncated:runs.length>1000||events.length>=1000}
    },
    templates:()=>jsonValue(one('SELECT bot_templates FROM prefs WHERE id=1')?.bot_templates,[]),
    setTemplates(templates){prefsSet({bot_templates:jsonColumn(templates,[],'Bot 配置',20000)})},
    getBotConfig(botId){
      bots.get(botId)
      return botConfigRow(one(`SELECT bot,name,instructions,model,paused,workdir,created,avatar,role,memory,rules,watch,watch_dismissed,notify,notify_secret
        FROM bot_config WHERE bot=?`,botId))
    },
    setBotConfigFields(botId,patch={}){
      bots.get(botId)
      if(!patch||typeof patch!=='object'||Array.isArray(patch))throw Error('Bot 配置无效')
      const values={}
      if(Object.hasOwn(patch,'notify')){
        values.notify=patch.notify===null?null:jsonColumn(patch.notify,null,'Bot 配置',1000)
        if(values.notify!==null&&!notifyMetadata(values.notify))throw Error('Bot 配置无效')
      }
      if(Object.hasOwn(patch,'notify_secret')){
        if(patch.notify_secret!==null&&typeof patch.notify_secret!=='string')throw Error('Bot 配置无效')
        values.notify_secret=patch.notify_secret
      }
      for(const key of ['rules','watch','watch_dismissed']){
        if(!Object.hasOwn(patch,key)||patch[key]===undefined)continue
        values[key]=patch[key]===null?null:jsonColumn(patch[key],key==='rules'?[]:{},'Bot 配置',20000)
      }
      if(Object.keys(values).length){
        const keys=Object.keys(values)
        run('UPDATE bot_config SET '+keys.map(k=>k+'=?').join(',')+' WHERE bot=?',...keys.map(k=>values[k]),botId)
      }
      return bots.getBotConfig(botId)
    },
    // 只恢复已退出进程遗留的运行：会话里仍有 pending 消息（可能属于其他活进程）或本进程启动后开始的运行都不动。
   recoverRuns(before,ended,error){
     return transact(()=>{
       const changed=Number(run(`UPDATE bot_runs SET status='failed',ended=?,error=? WHERE status='running' AND started<?
         AND NOT EXISTS(SELECT 1 FROM messages WHERE chat=bot_runs.bot AND role='pending')
         AND NOT EXISTS(SELECT 1 FROM bot_events e WHERE e.item=bot_runs.item AND e.type='dispatch.start'
           AND json_valid(e.data) AND json_extract(e.data,'$.leaseUntil')>?)`,ended,error,before,ended).changes)
       for(const row of all(`SELECT i.* FROM bot_items i JOIN bot_runs r ON r.id=i.run WHERE r.reason='dispatch' AND r.status='failed'
         AND r.error=? AND json_valid(i.dispatch) AND json_extract(i.dispatch,'$.state') IN ('dispatched','collecting')`,error)){
         const d=JSON.parse(row.dispatch);d.state='planned';d.attempt=0;d.package.attempt=1;d.packageHash=dispatchHash(d)
         run("UPDATE bot_items SET dispatch=?,status='planned',paused=1,run=NULL,question=NULL,review=NULL WHERE id=?",dispatchColumn(d),row.id)
       }
       return changed
     })
   },
   language:()=>one('SELECT lang FROM prefs WHERE id=1')?.lang==='zh'?'zh':'en'
 }
 function desktopPrefs(){
   const row=one('SELECT desktop,desktop_risk,desktop_image,desktop_drive,onboarded,close_action FROM prefs WHERE id=1')
   return {desktop:row?.desktop??'ask',risk:row?.desktop_risk??'guard',image:row?.desktop_image??'redacted',drive:row?.desktop_drive==='on'?'on':'off',onboarded:!!row?.onboarded,
     closeAction:row?.close_action==='quit'?'quit':'minimize',
     grants:all("SELECT chat,level,updated FROM desktop_grants UNION ALL SELECT chat,'none',updated FROM desktop_off ORDER BY chat"),profile:profileNames()}
 }
 const desktopOps={
   desktopPrefs,
   desktopSetPref(a){
     const bad='桌面操控设置无效',patch={}
     if(a.mode!==undefined)patch.desktop=oneOf(a.mode,['off','ask','read','control'],bad)
     if(a.risk!==undefined)patch.desktop_risk=oneOf(a.risk,['guard','ask','allow'],bad)
     if(a.image!==undefined)patch.desktop_image=oneOf(a.image,['off','redacted','full'],bad)
     if(a.drive!==undefined)patch.desktop_drive=oneOf(a.drive,['off','on'],bad)
     if(a.onboarded!==undefined)patch.onboarded=+oneOf(a.onboarded,[true,false],bad)
     if(a.closeAction!==undefined)patch.close_action=oneOf(a.closeAction,['minimize','quit'],'关闭行为设置无效')
     if(Object.keys(patch).length)prefsSet(patch)
     return desktopPrefs()
   },
   desktopGrantSet(a){
     const id=desktopChat(a.chat),level=oneOf(a.level,['read','control','none',null],'桌面授权级别无效')
     transact(()=>{
       run('DELETE FROM desktop_grants WHERE chat=?',id);run('DELETE FROM desktop_off WHERE chat=?',id)
       if(level==='none')run('INSERT INTO desktop_off(chat,updated) VALUES(?,?)',id,Date.now())
       else if(level)run('INSERT INTO desktop_grants(chat,level,updated) VALUES(?,?,?)',id,level,Date.now())
     })
     return {chat:id,level}
   },
   desktopGrantGet(a){const id=desktopChat(a.chat);return {level:one('SELECT 1 FROM desktop_off WHERE chat=?',id)?'none':one('SELECT level FROM desktop_grants WHERE chat=?',id)?.level??null}},
   // 动作名用 action 传入：op 已是命令名，同一对象里放不下两个。读取时仍以 op 返回。
   desktopAuditAdd(a){
     const bad='桌面审计记录无效',text=(v,max)=>Array.from(String(v??'')).slice(0,max).join('')
     oneOf(a.risk,['read','control','guard','block'],bad)
     oneOf(a.decision,['allowed','denied','confirmed','cancelled','blocked','failed'],bad)
     if(typeof a.action!=='string'||!a.action||a.action.length>40||a.chat!=null&&!Number.isSafeInteger(a.chat))throw Error(bad)
     oneOf(a.via??'',['','background','drive'],bad)
     const id=run('INSERT INTO desktop_audit(chat,ts,op,risk,decision,target,detail,via) VALUES(?,?,?,?,?,?,?,?)',
       a.chat??null,Date.now(),a.action,a.risk,a.decision,text(a.target,120),text(a.detail,2000),a.via??'').lastInsertRowid
     run('DELETE FROM desktop_audit WHERE id NOT IN (SELECT id FROM desktop_audit ORDER BY id DESC LIMIT 1000)')
     return {id:Number(id)}
   },
   desktopAuditList(a){
     const limit=Math.min(1000,Math.max(1,Math.trunc(Number(a.limit??200))||200))
     return {items:all('SELECT id,chat,ts,op,risk,decision,target,detail,via FROM desktop_audit ORDER BY id DESC LIMIT ?',limit)}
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
 // 旧版在额度切换前就生成报告。仅过滤同一对话、同一消息随后成功的旧提醒，原记录保留。
 const UNSEEN_REPORTS=`seen=0 AND NOT (body='quota' AND EXISTS (
   SELECT 1 FROM harness_runs failed JOIN harness_runs retry
     ON retry.chat=failed.chat AND retry.message=failed.message AND retry.id>failed.id
   WHERE failed.id=CAST(substr(companion_reports.ref,5) AS INTEGER)
     AND companion_reports.ref='run:'||failed.id AND failed.reason='quota'
     AND failed.status='failed' AND retry.status='completed'
 ))`
 const MESSAGE_QUERY='SELECT messages.*,(SELECT count(*) FROM message_images WHERE message=messages.id) AS images FROM messages WHERE chat=? ORDER BY id'
 // 全局工具设置与 MCP 服务器配置不绑定对话。
 function toolOps(a){
  const now=Date.now()
  if(a.op==='setTools'){
   const bad='工具设置无效',patch={}
   if(a.shell!==undefined)patch.shell_mode=oneOf(a.shell,['off','ask','auto'],bad)
   if(a.browserProfile!==undefined)patch.browser_profile=oneOf(a.browserProfile,['isolated','shared'],bad)
   for(const [key,column] of [['autoCompact','auto_compact'],['skills','skills_on'],['memory','memory_on'],['team','team_on'],['nextIdeas','next_ideas']])
    if(a[key]!==undefined)patch[column]=+oneOf(a[key],[true,false],bad)
   if(a.webOpen!==undefined)patch.web_open=oneOf(a.webOpen,['builtin','system'],bad)
   if(a.glow!==undefined)patch.glow=oneOf(a.glow,GLOWS,bad)
   if(a.sandbox!==undefined)patch.sandbox=+oneOf(a.sandbox,[true,false],bad)
   if(!Object.keys(patch).length)throw Error(bad)
   prefsSet(patch)
   return {settings:{tools:toolsSettings()}}
  }
  // 只给服务层用：取出本机加密后的环境变量密文引用（明文永远不经过这里）。调用方必须自己把关。
  if(a.op==='mcpEnvRef')return one('SELECT env FROM mcp_servers WHERE name=?',String(a.name??''))?.env??''
  if(a.op==='mcpServers')
   return all('SELECT name,command,args,env,transport,url,spec,enabled,created,updated FROM mcp_servers ORDER BY name').map(r=>({name:r.name,command:r.command,args:jsonValue(r.args,[]),hasEnv:!!r.env,transport:r.transport==='http'?'http':'stdio',url:r.url||'',spec:jsonValue(r.spec||'null',null),enabled:!!r.enabled,created:r.created,updated:r.updated}))
  if(a.op==='mcpSave'){
   const name=String(a.name??'').trim()
   if(!/^[a-z0-9][a-z0-9_-]{0,31}$/i.test(name))throw Error('服务器名称需为字母、数字、下划线或连字符')
   // 远程连接器只存地址；令牌不进这张表，由服务层放进加密的连接器保险箱。
   const transport=a.transport==='http'?'http':'stdio'
   const url=transport==='http'?required(a.url,500):''
   const command=transport==='http'?'':required(a.command,300)
   const args=Array.isArray(a.args)?a.args.map(x=>{if(typeof x!=='string'||x.length>2000)throw Error('启动参数无效');return x}):[]
   if(args.length>32)throw Error('启动参数过多')
   // env 由服务层加密后传入；留空表示沿用已保存的值。
   const env=typeof a.env==='string'?a.env.slice(0,60000):''
   const spec=a.spec&&typeof a.spec==='object'?JSON.stringify(a.spec).slice(0,40000):''
   run(`INSERT INTO mcp_servers(name,command,args,env,transport,url,spec,enabled,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(name) DO UPDATE SET command=excluded.command,args=excluded.args,env=CASE WHEN excluded.env='' AND excluded.spec=mcp_servers.spec THEN mcp_servers.env ELSE excluded.env END,
     transport=excluded.transport,url=excluded.url,spec=excluded.spec,updated=excluded.updated`,
     name,command,JSON.stringify(args),env,transport,url,spec,a.enabled===false?0:1,now,now)
   return
  }
  // 远程连接器的令牌：整张表读写，只给服务层用；密文与本机绑定，不进备份。
  // 登录过的连接器用哪个地址续期：没有令牌，只有公开地址与登记编号；和令牌一样只留在本机。
  if(a.op==='oauthMetaGet'){try{return JSON.parse(one('SELECT config FROM oauth_meta WHERE slug=?',a.slug)?.config??'null')??undefined}catch{return undefined}}
  if(a.op==='oauthMetaSet'){run('INSERT OR REPLACE INTO oauth_meta(slug,config,updated) VALUES(?,?,?)',a.slug,JSON.stringify(a.config),now);return true}
  if(a.op==='oauthMetaDelete')return run('DELETE FROM oauth_meta WHERE slug=?',a.slug).changes>0
  if(a.op==='connectorSecretsLoad'){
   const out={}
   for(const r of all('SELECT slug,entry FROM connector_secrets')){
    try{const entry=JSON.parse(r.entry);if(entry&&typeof entry==='object'&&!Array.isArray(entry))out[r.slug]=entry}catch{throw Error('连接器密钥记录已损坏')}
   }
   return out
  }
  if(a.op==='connectorSecretsSave'){
   const entries=a.entries&&typeof a.entries==='object'&&!Array.isArray(a.entries)?a.entries:{}
   run('DELETE FROM connector_secrets')
   for(const [slug,entry] of Object.entries(entries)){
    if(typeof slug!=='string'||!slug)throw Error('连接器标识无效')
    run('INSERT INTO connector_secrets(slug,entry,updated) VALUES(?,?,?)',slug,JSON.stringify(entry??{}),now)
   }
   return
  }
  // Skill 软状态：整张表读写，只给服务层用。一行一个技能的状态与时间戳，不含 SKILL.md 正文。
  if(a.op==='skillStateLoad'){
   const out={}
   for(const r of all('SELECT key,entry FROM skill_state')){
    try{const row=JSON.parse(r.entry);if(row&&typeof row==='object'&&!Array.isArray(row))out[r.key]=row}catch{throw Error('技能状态记录已损坏')}
   }
   return out
  }
  if(a.op==='skillStateSave'){
   const entries=a.entries&&typeof a.entries==='object'&&!Array.isArray(a.entries)?a.entries:{}
   run('DELETE FROM skill_state')
   for(const [key,row] of Object.entries(entries)){
    if(typeof key!=='string'||!key)throw Error('技能标识无效')
    run('INSERT INTO skill_state(key,entry,updated) VALUES(?,?,?)',key,JSON.stringify(row??{}),now)
   }
   return
  }
  // 能力中心只看已登记的项目；不给项目编号就用默认项目根。
  if(a.op==='skillProjectRoot'){
   const id=a.project==null?null:Number(a.project)
   if(id==null)return {root:projectRoot()}
   if(!Number.isInteger(id)||id<=0)throw Error('项目编号无效')
   const row=one('SELECT path FROM projects WHERE id=?',id)
   if(!row)throw Error('项目不存在')
   return {root:row.path}
  }
  if(a.op==='connectAdd')return {id:Number(run('INSERT INTO connect_requests(chat,spec,created,updated) VALUES(?,?,?,?)',a.chat??null,JSON.stringify(a.spec),now,now).lastInsertRowid)}
  if(a.op==='connectGet'){const r=one('SELECT * FROM connect_requests WHERE id=?',a.id??null);return r?{...r,spec:jsonValue(r.spec,null)}:null}
  if(a.op==='connectSet'){run('UPDATE connect_requests SET status=?,tools=?,updated=? WHERE id=?',a.status,a.tools||0,now,a.id);return}
  // 没有对话归属的请求来自设置页，关掉就没用了；只留最近的。
  if(a.op==='connectTidy'){run("DELETE FROM connect_requests WHERE chat IS NULL AND updated<?",now-86400000);return}
  if(a.op==='mcpRemove'){run('DELETE FROM mcp_servers WHERE name=?',String(a.name??''));return}
  if(typeof a.enabled!=='boolean')throw Error('开关设置无效')
  if(!run('UPDATE mcp_servers SET enabled=?,updated=? WHERE name=?',+a.enabled,now,String(a.name??'')).changes)throw Error('服务器不存在')
  return
 }
 // 群聊只能在本对话内读写：编号不属于这个对话就当作不存在。
 function groupOf(chatId,group){
   const g=Number.isSafeInteger(group)?one('SELECT * FROM group_chats WHERE id=? AND chat=?',group,chatId):null
   if(!g)throw Error('群聊不存在')
   return g
 }
 const PERMANENT_STEP_MS=60000,PERMANENT_IDLE_MS=1800000,PERMANENT_REST_AFTER=3
 const PERMANENT_TURN='[换方向] 上一条路没有新进展，下一步换一个明显不同的做法'
 function permanentJob(id){
  const job=Number.isSafeInteger(Number(id))?one('SELECT * FROM permanent_jobs WHERE id=?',Number(id)):null
  if(!job)throw Error('长期任务不存在')
  return job
 }
 function permanentEvent(job,type,data){
  const seq=Number(one('SELECT coalesce(max(seq),0)+1 AS n FROM permanent_events WHERE job=?',job)?.n??1)
  run('INSERT INTO permanent_events(job,seq,type,data,at) VALUES(?,?,?,?,?)',job,seq,type,JSON.stringify(data??{}),Date.now())
 }
 // 检查点只留最近几条短结论，不留工具原文。
 function appendCheckpoint(old,text){
  const lines=String(old??'').split('\n').filter(Boolean)
  if(text)lines.push(String(text).replace(/\s+/g,' ').slice(0,300))
  return lines.slice(-6).join('\n').slice(0,2400)
 }
 function call(a,{skipContext=false,expectedSummary}={}){
   const p=a.project,c=a.chat,now=Date.now()
   if(Object.hasOwn(desktopOps,a.op))return desktopOps[a.op](a)
   if(a.op==='add')return add(required(a.path,4096))
   if(a.op==='projectRoot'){
      const root=projectRoot()
      return {root,custom:savedProjectRoot()!=null,default:join(homedir(),DEFAULT_PROJECT_ROOT),exists:existsSync(root)}
    }
   if(a.op==='setProjectRoot'){
      const raw=a.path==null?'':String(a.path).trim()
      let value=null
      if(raw){
        // 用户明确指定的目录：不存在就建出来，再按真实路径保存。
        if(!existsSync(raw))mkdirSync(raw,{recursive:true})
        value=safeProjectRoot(canonical(raw))
      }
      prefsSet({project_root:value})
      return {root:projectRoot(),custom:value!=null}
    }
   if(a.op==='projectCreate'){
      const name=projectFolderName(a.name)
      const root=safeProjectRoot(projectRoot())
      mkdirSync(root,{recursive:true})
      const target=join(root,name)
      // 已有同名文件夹就停下：不覆盖、不接管、不往里写任何东西。
      if(existsSync(target))throw Error('这个文件夹已经存在，没有覆盖或接管它：'+target)
      // 只建一个空目录：不放模板、不装依赖、不复制任何已有项目。
      mkdirSync(target)
      let id
      try{ id=add(target) }
      catch(e){
        // 登记失败就把刚建的空目录收回去，不留一个没登记的假项目。只删空目录，绝不碰任何内容。
        try{rmdirSync(target)}catch{}
        throw e
      }
      return {id,path:canonical(target),name,root}
    }
   // 供自动更新判断是否仍有运行中的助手任务。
   if(a.op==='pendingCount')return Number(all('SELECT count(*) AS n FROM pending_jobs')[0].n)
   if(a.op==='setPermission'){
     if(!['full','ask','none'].includes(a.permission))throw Error('全局权限需为 full、ask 或 none')
     prefsSet({permission:a.permission});return
   }
   if(a.op==='setWebSearch'){
     if(typeof a.on!=='boolean')throw Error('请选择支持的选项')
     // 关闭联网时，之前“本对话都允许”的选择一并作废。
     prefsSet({web_search:+a.on});if(!a.on)run('DELETE FROM web_trust');return
   }
   if(a.op==='setLang'){
     if(a.lang!=='en'&&a.lang!=='zh')throw Error('请选择支持的语言')
     prefsSet({lang:a.lang})
     return {settings:{lang:a.lang}}
   }
   if(a.op==='setContextLimits'){
     const {budget}=a
     if(budget!==null&&(!Number.isInteger(budget)||budget<8000||budget>2000000))throw Error('Context budget must be an integer from 8000 to 2000000')
     if(a.maxMessages!==null)throw Error('Context message count must be automatic')
     prefsSet({context_budget:budget,context_budget_unit:'tokens',context_budget_explicit:1,context_max_messages:null})
     return {settings:{context:contextLimits()}}
   }
   if(a.op==='companionState'){
    const row=one('SELECT chat,name FROM companion_state WHERE id=1')
    const chat=row?.chat??null
    const alive=chat!=null&&!!one('SELECT id FROM chats WHERE id=?',chat)
    return {chat:alive?chat:null,name:companionNameOf(row),indexed:Number(one('SELECT count(*) AS n FROM companion_index')?.n??0),
      unseen:Number(one('SELECT count(*) AS n FROM companion_reports WHERE '+UNSEEN_REPORTS)?.n??0)}
  }
   if(a.op==='companionRename'){
    // 空值（null/空串/纯空白）回退默认名；非文字、控制字符、超长一律拒绝，不写库。
    const name=companionNameInput(a.name)
    run('INSERT INTO companion_state(id,name,created,updated) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,updated=excluded.updated',name,now,now)
    return {ok:true,name}
  }
  if(a.op==='companionOpen'){
    // 入口是持久的：已有专用对话就直接回去，不新建、不抢占当前视图。
    const cur=one('SELECT chat FROM companion_state WHERE id=1')?.chat??null
    if(cur!=null&&one('SELECT id FROM chats WHERE id=?',cur))return {chat:cur,created:false}
    const id=Number(run("INSERT INTO chats(project,title,updated) VALUES(NULL,'长期伙伴',?)",now).lastInsertRowid)
    run('INSERT INTO companion_state(id,chat,created,updated) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET chat=excluded.chat,updated=excluded.updated',id,now,now)
    return {chat:id,created:true}
  }
  if(a.op==='companionIndexAdd'){
    const kind=['run','task','note'].includes(a.kind)?a.kind:'note'
    const ref=String(a.ref??'').slice(0,120),title=String(a.title??'').replace(/\s+/g,' ').trim().slice(0,200),summary=String(a.summary??'').trim().slice(0,600)
    if(!ref||!title)throw Error('索引条目需要标题和引用')
    const from=Number(a.chat)||null
    // 回答途中对话已被删掉：不再为它留任何东西。
    if(from&&!one('SELECT id FROM chats WHERE id=?',from))return {ok:false}
    run(`INSERT INTO companion_index(kind,ref,title,summary,at,chat) VALUES(?,?,?,?,?,?)
      ON CONFLICT(kind,ref) DO UPDATE SET title=excluded.title,summary=excluded.summary,at=excluded.at,chat=excluded.chat`,kind,ref,title,summary,now,from)
    return {ok:true}
  }
  // 三处共用的记忆：直接读其他对话里用户自己说过的话，删掉对话就自然忘掉。
  if(a.op==='said')return all(`SELECT m.id,substr(m.body,1,600) AS body,m.created AS at,m.chat,p.id AS projectId,p.name AS project FROM messages m
    JOIN chats c ON c.id=m.chat LEFT JOIN projects p ON p.id=c.project
    WHERE m.role='user' AND m.chat<>? AND (c.kind IS NULL OR c.kind='chat') ORDER BY m.id DESC LIMIT 2000`,Number(a.chat)||0)
  if(a.op==='ideas')return jsonValue(one('SELECT ideas FROM prefs WHERE id=1')?.ideas||'null',null)??{}
  if(a.op==='ideasSave'){prefsSet({ideas:JSON.stringify(a.ideas)});return {ok:true}}
  if(a.op==='saidText')return one("SELECT substr(body,1,600) AS body FROM messages WHERE id=? AND role='user'",Number(a.id)||0)?.body??''
  if(a.op==='saidReply'){
    const said=one('SELECT id,chat FROM messages WHERE id=?',Number(a.id)||0),next=said&&one("SELECT role,substr(body,1,600) AS body FROM messages WHERE chat=? AND id>? ORDER BY id LIMIT 1",said.chat,said.id)
    return next&&!['user','pending','error'].includes(next.role)?next.body:''
  }
  if(a.op==='companionIndex'){
    const q=String(a.query??'').trim().slice(0,200),limit=Math.min(50,Math.max(1,Number(a.limit)||20))
    const kind=['run','task','note'].includes(a.kind)?a.kind:null
    const items=q
      ?all('SELECT i.id,i.kind,i.ref,i.title,i.summary,i.at,i.chat,c.project,p.name AS "where" FROM companion_index i LEFT JOIN chats c ON c.id=i.chat LEFT JOIN projects p ON p.id=c.project WHERE (i.kind=? OR ? IS NULL) AND (i.title LIKE ? OR i.summary LIKE ?) ORDER BY i.at DESC LIMIT ?',kind,kind,'%'+q+'%','%'+q+'%',limit)
      :all('SELECT i.id,i.kind,i.ref,i.title,i.summary,i.at,i.chat,c.project,p.name AS "where" FROM companion_index i LEFT JOIN chats c ON c.id=i.chat LEFT JOIN projects p ON p.id=c.project WHERE (i.kind=? OR ? IS NULL) ORDER BY i.at DESC LIMIT ?',kind,kind,limit)
    return {items}
  }
  if(a.op==='companionReport'){
    const title=String(a.title??'').replace(/\s+/g,' ').trim().slice(0,200),body=String(a.body??'').trim().slice(0,2000)
    if(!title)throw Error('报告需要标题')
    const id=Number(run('INSERT INTO companion_reports(title,body,ref,at,seen) VALUES(?,?,?,?,0)',title,body,String(a.ref??'').slice(0,120),now).lastInsertRowid)
    return {id}
  }
  if(a.op==='companionReports'){
    const rows=a.unseen?all('SELECT id,title,body,ref,at FROM companion_reports WHERE '+UNSEEN_REPORTS+' ORDER BY id DESC LIMIT 50')
      :all('SELECT id,title,body,ref,at,seen FROM companion_reports ORDER BY id DESC LIMIT 50')
    return {reports:rows}
  }
  if(a.op==='companionSeen'){
    if(a.id!=null)run('UPDATE companion_reports SET seen=1 WHERE id=?',Number(a.id))
    else run('UPDATE companion_reports SET seen=1 WHERE seen=0')
    return {ok:true}
  }
  // ===== 长期任务（permanent）：宿主队列、事件流水、预算与检查点。不在这里发起任何运行。 =====
  if(a.op==='permanentCreate'){
    const title=String(a.title??'').replace(/\s+/g,' ').trim().slice(0,120)
    const goal=String(a.goal??'').trim().slice(0,2000)
    const budget=Math.floor(Number(a.budget)||0),maxSteps=Math.floor(Number(a.maxSteps)||0)
    if(!title||!goal)throw Error('长期任务需要标题和目标')
    // 0 表示不限，也是默认。
    if(budget!==0&&!(budget>=1000&&budget<=1e9))throw Error('长期任务的 token 上限至少 1000；不限就留空')
    if(!(maxSteps>=0&&maxSteps<=1e6))throw Error('长期任务的步数上限不正确；不限就留空')
    scopedChat(a.project??null,a.chat)
    const id=Number(run("INSERT INTO permanent_jobs(project,chat,title,goal,status,budget,max_steps,next_at,created,updated) VALUES(?,?,?,?,'active',?,?,?,?,?)",
      a.project??null,a.chat,title,goal,budget,maxSteps,now,now,now).lastInsertRowid)
    permanentEvent(id,'created',{title,budget,maxSteps})
    return {id}
  }
  if(a.op==='permanentList'){
    return {jobs:all('SELECT id,project,chat,title,goal,status,budget,budget_spent,steps,idle_streak,max_steps,next_at,running,epoch,last_error,created,updated FROM permanent_jobs ORDER BY id DESC LIMIT 100')}
  }
  if(a.op==='permanentGet'){
    const job=permanentJob(a.job)
    return {job,events:all('SELECT seq,type,data,at FROM permanent_events WHERE job=? ORDER BY seq DESC LIMIT 200',job.id).reverse()}
  }
  if(a.op==='permanentDue'){
    // 租约过期的持有者视为已放弃：可以被重新认领，不至于永久卡住。
    return {jobs:all("SELECT * FROM permanent_jobs WHERE status='active' AND next_at<=? AND (running=0 OR (lease_until>0 AND lease_until<=?)) ORDER BY next_at LIMIT 20",now,now)}
  }
  if(a.op==='permanentMark'){
    // 运维/测试用：不带所有者，视为遗留标记。
    const job=permanentJob(a.job)
    run('UPDATE permanent_jobs SET running=?,owner_pid=0,owner_start=NULL,lease_until=0,updated=? WHERE id=?',a.running?1:0,now,job.id)
    return {ok:true}
  }
  if(a.op==='permanentClaim'){
    // 原子认领：只有没人持有、或持有者的租约已过期时才能拿到。拿到即独占，别人不能再推进这一步。
    const job=permanentJob(a.job)
    if(job.status!=='active')return {claimed:false,reason:'status'}
    if(job.budget&&job.budget_spent>=job.budget)return {claimed:false,reason:'budget'}
    if(job.max_steps&&job.steps>=job.max_steps)return {claimed:false,reason:'steps'}
    const pid=Number.isSafeInteger(a.pid)&&a.pid>0?a.pid:process.pid,lease=Math.max(1000,Math.floor(Number(a.leaseMs)||0)||900000)
    const r=run("UPDATE permanent_jobs SET running=1,owner_pid=?,owner_start=?,lease_until=?,updated=? WHERE id=? AND status='active' AND (running=0 OR (lease_until>0 AND lease_until<=?))",pid,myStart(),now+lease,now,job.id,now)
    if(!r.changes)return {claimed:false,reason:'running'}
    const cur=permanentJob(job.id)
    const remaining=cur.budget?cur.budget-cur.budget_spent:null
    permanentEvent(job.id,'claimed',{pid,epoch:cur.epoch,remaining})
    return {claimed:true,epoch:cur.epoch,remaining}
  }
  if(a.op==='permanentLease'){
    const job=permanentJob(a.job)
    const pid=Number.isSafeInteger(a.pid)&&a.pid>0?a.pid:process.pid,lease=Math.max(1000,Math.floor(Number(a.leaseMs)||0)||900000)
    const r=run('UPDATE permanent_jobs SET lease_until=?,updated=? WHERE id=? AND running=1 AND owner_pid=? AND owner_start IS ?',now+lease,now,job.id,pid,myStart())
    return {ok:r.changes>0}
  }
  if(a.op==='permanentRelease'){
    const job=permanentJob(a.job)
    run('UPDATE permanent_jobs SET running=0,owner_pid=0,owner_start=NULL,lease_until=0,updated=? WHERE id=? AND owner_pid=? AND owner_start IS ?',now,job.id,Number.isSafeInteger(a.pid)&&a.pid>0?a.pid:process.pid,myStart())
    return {ok:true}
  }
  if(a.op==='permanentReleaseMine'){
    const r=run('UPDATE permanent_jobs SET running=0,owner_pid=0,owner_start=NULL,lease_until=0,updated=? WHERE running=1 AND owner_pid=? AND owner_start IS ?',now,process.pid,myStart())
    return {released:r.changes}
  }
  if(a.op==='permanentNote'){
    const job=permanentJob(a.job)
    const note=String(a.note??'').trim().slice(0,400)
    if(!note)throw Error('补充说明不能为空')
    run('UPDATE permanent_jobs SET checkpoint=?,idle_streak=0,next_at=?,updated=? WHERE id=?',appendCheckpoint(job.checkpoint,'[用户要求] '+note),now,now,job.id)
    permanentEvent(job.id,'note',{note})
    return {ok:true}
  }
  if(a.op==='permanentPause'||a.op==='permanentResume'||a.op==='permanentStop'){
    const job=permanentJob(a.job)
    if(job.status==='stopped'||job.status==='done')throw Error('这个长期任务已经结束')
    const to=a.op==='permanentPause'?'paused':a.op==='permanentResume'?'active':'stopped'
    if(a.op==='permanentResume'&&job.status==='active')return {status:'active'}
    // 代次 +1：已经发出去的那一步回来时只会结账，不会覆盖这次决定。
    run('UPDATE permanent_jobs SET status=?,next_at=?,idle_streak=?,last_error=?,epoch=epoch+1,running=0,owner_pid=0,owner_start=NULL,lease_until=0,updated=? WHERE id=?',to,now,to==='active'?0:job.idle_streak,to==='active'?'':job.last_error,now,job.id)
    // 碰到用户自己定的上限后点恢复，就再给一份同样的额度；否则一恢复又会马上停下。
    if(to==='active'){
      const first=JSON.parse(one("SELECT data FROM permanent_events WHERE job=? AND type='created' ORDER BY seq LIMIT 1",job.id)?.data??'{}')
      if(job.budget&&job.budget_spent>=job.budget)run('UPDATE permanent_jobs SET budget=? WHERE id=?',job.budget_spent+(first.budget||job.budget),job.id)
      if(job.max_steps&&job.steps>=job.max_steps)run('UPDATE permanent_jobs SET max_steps=? WHERE id=?',job.steps+(first.maxSteps||job.max_steps),job.id)
    }
    permanentEvent(job.id,'status',{from:job.status,to,reason:'user'})
    return {status:to}
  }
  if(a.op==='permanentBlock'){
    const job=permanentJob(a.job)
    if(job.status!=='active')return {status:job.status}
    const reason=['budget','steps','quota'].includes(a.reason)?a.reason:'budget'
    run("UPDATE permanent_jobs SET status='blocked',last_error=?,running=0,owner_pid=0,owner_start=NULL,lease_until=0,updated=? WHERE id=?",reason,now,job.id)
    permanentEvent(job.id,'status',{from:job.status,to:'blocked',reason})
    return {status:'blocked',reason}
  }
  if(a.op==='permanentStep'){
    const job=permanentJob(a.job)
    let kind=['progress','idle','done','failed','again'].includes(a.kind)?a.kind:'failed'
    // 自称有进展，内容却和最近某一步一字不差：算空转。
    const said=String(a.text??'').replace(/STEP:\s*\w+\s*$/i,'').replace(/\s+/g,' ').trim().slice(0,300)
    if(kind==='progress'&&said&&String(job.checkpoint).split('\n').some(x=>x===said))kind='idle'
    const usage=a.usage&&typeof a.usage==='object'?a.usage:{}
    // 无论这一步是否被采纳，已经花掉的 token 都要记账：失败、取消和被丢弃的尝试同样计费。
    const spent=job.budget_spent+Math.max(0,Math.floor(Number(usage.input)||0))+Math.max(0,Math.floor(Number(usage.output)||0))
    // again：换模型重来，这次不算一步。
    const steps=job.steps+(kind==='again'?0:1),fails=kind==='failed'?job.fail_streak+1:0,text=String(a.text??'').trim().slice(0,1200)
    const epoch=Number.isSafeInteger(a.epoch)?a.epoch:job.epoch
    const pid=Number.isSafeInteger(a.pid)&&a.pid>0?a.pid:process.pid
    const mine=a.pid!=null&&job.owner_pid===pid&&job.owner_start===myStart()
    // 迟到的一步：用户改过状态、代次已变，或认领已经转给别人。只结账，不动状态。
    if(job.status!=='active'||epoch!==job.epoch||(a.pid!=null&&!mine)){
      const reason=job.status!=='active'?'status':epoch!==job.epoch?'epoch':'owner'
      if(mine)run('UPDATE permanent_jobs SET budget_spent=?,running=0,owner_pid=0,owner_start=NULL,lease_until=0,last_message=?,updated=? WHERE id=?',spent,a.message??null,now,job.id)
      else run('UPDATE permanent_jobs SET budget_spent=?,last_message=?,updated=? WHERE id=?',spent,a.message??null,now,job.id)
      permanentEvent(job.id,'step_discarded',{kind,epoch,reason,spent})
      return {id:job.id,status:job.status,discarded:true,budget_spent:spent}
    }
    let status=job.status,next=now,idle=job.idle_streak,checkpoint=job.checkpoint,error=''
    if(kind==='progress'||kind==='done'){idle=0;checkpoint=appendCheckpoint(job.checkpoint,said);next=now+PERMANENT_STEP_MS;if(kind==='done')status='done'}
    // 空转不停任务：记下来，下一步换方向；连着几次都没有新东西，就隔久一点再看。
    else if(kind==='idle'){
      idle=job.idle_streak+1;next=now+(idle>=PERMANENT_REST_AFTER?PERMANENT_IDLE_MS:PERMANENT_STEP_MS)
      if(!checkpoint.endsWith(PERMANENT_TURN))checkpoint=appendCheckpoint(checkpoint,PERMANENT_TURN)
    }
    else if(kind==='again')next=now
    else{error=String(a.error??'这一步没有完成').slice(0,400);next=now+Math.min(1800000,60000*2**Math.min(fails-1,5))}
    let reason=''
    if(status==='active'){
      if(job.budget&&spent>=job.budget){status='blocked';reason='budget';error='budget'}
      else if(job.max_steps&&steps>=job.max_steps){status='blocked';reason='steps';error='steps'}
    }
    run('UPDATE permanent_jobs SET status=?,budget_spent=?,steps=?,idle_streak=?,fail_streak=?,checkpoint=?,next_at=?,running=0,owner_pid=0,owner_start=NULL,lease_until=0,last_error=?,last_message=?,updated=? WHERE id=?',
      status,spent,steps,idle,fails,checkpoint,next,error,a.message??null,now,job.id)
    permanentEvent(job.id,kind,{steps,spent,text:text.slice(0,400),error})
    if(status!==job.status)permanentEvent(job.id,'status',{from:job.status,to:status,reason})
    return {id:job.id,status,steps,budget_spent:spent,idle_streak:idle,next_at:next}
  }
  if(a.op==='permanentRecover'){
    // 启动时只回收「持有者已经不在了」或「租约已经过期」的标记；另一个进程正在跑的步骤不能被清掉。
    const rows=all('SELECT id,owner_pid,owner_start,lease_until FROM permanent_jobs WHERE running=1')
    let recovered=0
    for(const row of rows){
      if(row.lease_until>now&&ownerAlive(row))continue
      const r=run('UPDATE permanent_jobs SET running=0,owner_pid=0,owner_start=NULL,lease_until=0,next_at=?,updated=? WHERE id=? AND running=1 AND owner_pid IS ? AND owner_start IS ?',now,now,row.id,row.owner_pid,row.owner_start)
      if(r.changes){permanentEvent(row.id,'recovered',{reason:row.lease_until<=now?'lease':'owner'});recovered++}
    }
    return {recovered,kept:rows.length-recovered}
  }
  // Only the UI requests a first conversation. Check and insert in the same transaction.
  if(a.op==='ensureChat'){
    if(p!=null)project(p)
    const existing=one(`SELECT id FROM chats WHERE project IS ? AND archived=0
      AND (kind IS NULL OR kind='chat') AND id NOT IN (SELECT chat FROM companion_state WHERE chat IS NOT NULL)
      ORDER BY pin DESC,updated DESC,id DESC LIMIT 1`,p??null)
    return existing?.id??call(p==null?{op:'newStandalone'}:{op:'new',project:p})
  }
  if(a.op==='newStandalone'){
     const id=run("INSERT INTO chats(project,title,updated) VALUES(NULL,'新对话',?)",now).lastInsertRowid
     // quiet：后台任务建的对话不抢走用户正在看的那个。
     if(!a.quiet)prefsSet({view:'standalone',standalone:id});return id
   }
   // 设置页汇总全部归档，侧栏明确传项目 id 或 null（独立对话）。
   if(a.op==='archivedChats'){
     return all(`SELECT c.id,c.title,c.updated,c.project,p.name AS projectName FROM chats c
       LEFT JOIN projects p ON p.id=c.project
       WHERE c.archived=1 AND (c.kind IS NULL OR c.kind='chat')
       AND (? OR c.project IS ?) ORDER BY c.updated DESC,c.id DESC`,+(a.project===undefined),p??null)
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
     const settings={webSearch:webSearchOn(),permission:prefs?.permission||'ask',lang:prefs?.lang==='zh'?'zh':'en',langChosen:prefs?.lang==='zh'||prefs?.lang==='en',context:limits,tools:toolsSettings()}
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
       const messages=thread?all(MESSAGE_QUERY,thread.id):[]
       const summary=thread?summaryRow(thread.id):null
       const context=thread&&!skipContext?threadContext(messages,summary,limits):null
       const bot=thread?.kind==='bot'?one('SELECT bot,name,instructions,model,paused,workdir,created,avatar,role,memory FROM bot_config WHERE bot=?',thread.id)??null:null
       return {projects,current:null,tasks:[],chats,thread,messages,summary,context,settings,view,standaloneChats,bot,companion:one('SELECT chat FROM companion_state WHERE id=1')?.chat??null}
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
     const messages=thread?all(MESSAGE_QUERY,thread.id):[]
     const summary=thread?summaryRow(thread.id):null
     const context=thread&&!skipContext?threadContext(messages,summary,limits):null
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
     if(!a.quiet)show(p,id);return id
   }
   if(a.op==='fork'){
     const source=scopedChat(p,c)
     if(!one('SELECT id FROM messages WHERE chat=? AND id=?',c,a.message))throw Error('分支起点不存在')
     // 复制消息前缀与工作目录，不复制目录授权。项目对话的 workdir 恒为 NULL。
     const id=run('INSERT INTO chats(project,title,updated,workdir) VALUES(?,?,?,?)',p??null,'分支 · '+source.title.slice(0,110),now,source.workdir).lastInsertRowid
     run("INSERT INTO messages(chat,role,body,created) SELECT ?,role,body,created FROM messages WHERE chat=? AND id<=? AND role!='pending' ORDER BY id",id,c,a.message)
     run('INSERT INTO chat_paths(chat,path,dir,created) SELECT ?,path,dir,created FROM chat_paths WHERE chat=?',id,c)
     // 分支带着图片走：新旧消息按顺序一一对应。
     const from=all("SELECT id FROM messages WHERE chat=? AND id<=? AND role!='pending' ORDER BY id",c,a.message)
     const to=all('SELECT id FROM messages WHERE chat=? ORDER BY id',id)
     for(const [i,source] of from.entries()){
      if(!to[i])break
      run('INSERT INTO message_images(message,name,mime,data,created) SELECT ?,name,mime,data,created FROM message_images WHERE message=?',to[i].id,source.id)
     }
     show(p,id);return id
   }
   if(a.op==='setWorkdir'){
     if(p!=null)throw Error('项目对话使用项目目录，不能单独设置')
     if(chat(null,c).kind==='bot')throw Error('Bot 的工作目录只能在 Bot 设置中修改')
     const path=String(a.path??'').trim()?canonical(required(a.path,4096)):null
     run('UPDATE chats SET workdir=? WHERE id=?',path,c)
     // 更换或清除目录后旧授权作废；用户在界面上亲手选定的目录直接记为允许。
     run('DELETE FROM chat_grants WHERE chat=?',c)
     if(path&&a.allow===true)run('INSERT INTO chat_grants(chat,path,allowed,updated) VALUES(?,?,1,?)',c,path,now)
     return
   }
   if(a.op==='pathAdd'){
     if(chat(p,c).archived)throw Error('请先恢复已归档的对话')
     if(one('SELECT count(*) AS n FROM chat_paths WHERE chat=?',c).n>=200)throw Error('这个对话附加的文件太多了，请新建对话')
     run('INSERT OR IGNORE INTO chat_paths(chat,path,dir,created) VALUES(?,?,?,?)',c,required(a.path,4096),a.dir?1:0,now);return
   }
   if(a.op==='pathDrop'){scopedChat(p,c);if(one('SELECT 1 FROM messages WHERE chat=? AND instr(body,?)',c,String(a.path??'')))return;run('DELETE FROM chat_paths WHERE chat=? AND path=?',c,String(a.path??''));return}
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
   if(['setTools','mcpServers','mcpEnvRef','mcpSave','mcpRemove','mcpToggle','connectAdd','connectGet','connectSet','connectTidy','connectorSecretsLoad','connectorSecretsSave','oauthMetaGet','oauthMetaSet','oauthMetaDelete','skillStateLoad','skillStateSave','skillProjectRoot'].includes(a.op))return toolOps(a)
   const t=scopedChat(p,c)
   switch(a.op){
     case 'open':show(p,c);break
     case 'chatSnapshot':return {thread:{id:c,title:t.title,archived:t.archived},messages:all(MESSAGE_QUERY,c)}
     case 'saveSummary':{
       if(expectedSummary!==undefined){
         const current=summaryRow(c)
         if(JSON.stringify(current)!==JSON.stringify(expectedSummary))return null
       }
       const summary=normalizeSummary(a.summary,100000)
       if(!summary)throw Error('摘要内容不能为空')
       let source=null,sourceTitle=''
       if(a.source!=null){
         if(!Number.isSafeInteger(a.source)||a.source<1)throw Error('摘要来源对话无效')
         source=a.source;sourceTitle=String(a.sourceTitle??'').slice(0,200)
       }
       // covered：摘要已经包含到哪一条消息。自动压缩和手动压缩都会推进它；只改摘要文字时不传，范围不变。
       // 只能指向本对话里真实存在的消息，避免写大了把后面的消息也当成已覆盖。
       const covered=a.covered===undefined?null:Number(a.covered)
       if(covered!==null&&(!Number.isSafeInteger(covered)||covered<0))throw Error('摘要覆盖范围无效')
       if(covered>0&&!one('SELECT 1 FROM messages WHERE id=? AND chat=?',covered,c))throw Error('摘要覆盖范围无效')
       run(`INSERT INTO chat_summaries(chat,summary,source,source_title,covered,updated) VALUES(?,?,?,?,?,?)
         ON CONFLICT(chat) DO UPDATE SET summary=excluded.summary,source=excluded.source,source_title=excluded.source_title,
         covered=CASE WHEN ? IS NULL THEN chat_summaries.covered ELSE excluded.covered END,updated=excluded.updated`,
         c,summary,source,sourceTitle,covered??0,now,covered)
       return summaryRow(c)
     }
     case 'clearSummary':run('DELETE FROM chat_summaries WHERE chat=?',c);break
     case 'pin':run('UPDATE chats SET pin=? WHERE id=?',typeof a.on==='boolean'?+a.on:1-t.pin,c);break
     case 'rename':run('UPDATE chats SET title=? WHERE id=?',required(a.title),c);break
     case 'archive':run('UPDATE chats SET archived=? WHERE id=?',typeof a.on==='boolean'?+a.on:1-t.archived,c);break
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
       const title=t.kind!=='bot'&&t.title==='新对话'?shortTitle(titleLine(body)):t.title
       const id=Number(run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,'user',body,now).lastInsertRowid)
       run("UPDATE chats SET title=?,draft='',updated=? WHERE id=?",title,now,c)
       return id
     }
     case 'messageImages':{
       if(!Number.isSafeInteger(a.message)||!one('SELECT 1 FROM messages WHERE id=? AND chat=?',a.message,c))throw Error('消息不存在')
       return all('SELECT id,name,mime,data FROM message_images WHERE message=? ORDER BY id',a.message).map(r=>({id:r.id,name:r.name,mime:r.mime,data:Buffer.from(r.data).toString('base64')}))
     }
     case 'todoToggle':{
       const row=Number.isSafeInteger(a.run)?one('SELECT id,chat FROM harness_runs WHERE id=?',a.run):null
       if(!row||row.chat!==c)throw Error('运行记录不存在')
       const items=toggleTodo(jsonValue(one('SELECT items FROM run_todos WHERE run=?',a.run)?.items,[]),a.index)
       run('UPDATE run_todos SET items=?,updated=? WHERE run=?',JSON.stringify(items),now,a.run)
       return {items}
     }
     // 群聊只在当前对话里可见：group 编号必须属于这个对话，不能跨对话读写。
     case 'groupCreate':{
       const {title,topic}=normalizeGroupText(a.title,a.topic)
       const members=normalizeRoster(a.members)
       const moderator=normalizeModerator(a.moderator,members)
       const id=Number(run("INSERT INTO group_chats(project,chat,title,topic,moderator,status,created,updated) VALUES(?,?,?,?,?,'open',?,?)",
         p??null,c,title,topic,moderator,now,now).lastInsertRowid)
       for(const [seat,m] of members.entries())
         run('INSERT INTO group_members(grp,seat,kind,ref,name,avatar,created) VALUES(?,?,?,?,?,?,?)',id,seat,m.kind,m.ref,m.name,m.avatar,now)
       return id
     }
     case 'groupList':{
       scopedChat(p,c)
       return all(`SELECT g.*,(SELECT count(*) FROM group_members WHERE grp=g.id) AS members,
         (SELECT count(*) FROM group_messages WHERE grp=g.id) AS messages FROM group_chats g WHERE g.chat=? ORDER BY g.id`,c)
     }
     case 'groupGet':{
       const g=groupOf(c,a.group)
       return {group:g,members:all('SELECT seat,kind,ref,name,avatar FROM group_members WHERE grp=? ORDER BY seat',g.id),
         messages:all('SELECT id,speaker,name,avatar,body,created FROM group_messages WHERE grp=? ORDER BY id',g.id)}
     }
     case 'groupSay':{
       const g=groupOf(c,a.group)
       if(g.status!=='open')throw Error('群聊已结束')
       const body=normalizeBody(a.body)
       const id=Number(run('INSERT INTO group_messages(grp,speaker,name,avatar,body,created) VALUES(?,?,?,?,?,?)',
         g.id,String(a.speaker??'owner').slice(0,120),String(a.name??'').slice(0,60),String(a.avatar??'').slice(0,40),body,now).lastInsertRowid)
       run('UPDATE group_chats SET updated=? WHERE id=?',now,g.id)
       return id
     }
     case 'groupModerator':{
       const g=groupOf(c,a.group)
       const members=normalizeRoster(all('SELECT kind,ref,name,avatar FROM group_members WHERE grp=? ORDER BY seat',g.id))
       const moderator=normalizeModerator(a.moderator,members)
       run('UPDATE group_chats SET moderator=?,updated=? WHERE id=?',moderator,now,g.id)
       return moderator
     }
     case 'groupClose':{
       const g=groupOf(c,a.group)
       run("UPDATE group_chats SET status='closed',updated=? WHERE id=?",now,g.id)
       return g.id
     }
     default:throw Error('未知命令')
   }
 }
 // 回合开始时取当前这条用户消息的附件：只按对话归属取，不接受外部传入的消息编号。
 const imagesFor=(chatId,messageId)=>{
  if(!Number.isSafeInteger(messageId)||!one('SELECT 1 FROM messages WHERE id=? AND chat=?',messageId,chatId))return []
  return all('SELECT id,name,mime,data FROM message_images WHERE message=? ORDER BY id',messageId).map(r=>({id:r.id,name:r.name,mime:r.mime,data:Buffer.from(r.data).toString('base64')}))
 }
 const chatPaths=c=>all('SELECT path,dir FROM chat_paths WHERE chat=? ORDER BY created,rowid',c).map(r=>({path:r.path,dir:!!r.dir})),allPaths=()=>all('SELECT DISTINCT path FROM chat_paths').map(r=>r.path)
 const folderSeals={get:path=>one('SELECT seal FROM folder_seals WHERE path=?',path)?.seal??null,set:(path,seal)=>run('INSERT INTO folder_seals(path,seal) VALUES(?,?) ON CONFLICT(path) DO UPDATE SET seal=excluded.seal',path,seal)}
 const managed={lend:c=>run('INSERT OR IGNORE INTO managed_desktop(chat) VALUES(?)',c),lent:()=>all('SELECT chat FROM managed_desktop').map(r=>r.chat),back:c=>run('DELETE FROM managed_desktop WHERE chat=?',c),
  of:c=>one('SELECT enabled FROM managed WHERE chat IN (?,0) ORDER BY chat DESC LIMIT 1',c??0)?.enabled===1,own:c=>{const r=one('SELECT enabled FROM managed WHERE chat=?',c);return r?r.enabled===1:null},
  set:(c,on)=>on===null?run('DELETE FROM managed WHERE chat=?',c):run('INSERT INTO managed(chat,enabled,updated) VALUES(?,?,?) ON CONFLICT(chat) DO UPDATE SET enabled=excluded.enabled,updated=excluded.updated',c,on?1:0,Date.now())}
 return {chatSummary:summaryRow,chatPaths,allPaths,folderSeals,managed,models,bots,quota,runs,webSearchOn,lang,shellMode,sandboxOn,browserProfile,toolsSettings,unanswered,begin,finish,close,access,exportTables,backupRoots,importTables,imagesFor,dataVersion:currentVersion,record:(p,c,role,text)=>transact(()=>{chat(p,c);const now=Date.now();run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,role,text,now);run('UPDATE chats SET updated=? WHERE id=?',now,c)}),call:(a,options)=>READS.has(a.op)?call(a,options):transact(()=>call(a,options))}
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
export function modelCatalog(db,statements=createStatementCache(db)){
 db.exec(`PRAGMA foreign_keys=ON;
 CREATE TABLE IF NOT EXISTS model_connections(id INTEGER PRIMARY KEY AUTOINCREMENT,base TEXT NOT NULL UNIQUE,label TEXT NOT NULL,
 secret TEXT NOT NULL DEFAULT '',status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','expired')),updated INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS model_entries(id INTEGER PRIMARY KEY AUTOINCREMENT,connection INTEGER NOT NULL REFERENCES model_connections ON DELETE CASCADE,
 name TEXT NOT NULL,quality REAL NOT NULL,cost REAL NOT NULL,reasoning INTEGER NOT NULL,vision INTEGER NOT NULL,tools INTEGER NOT NULL,
 source TEXT NOT NULL CHECK(source IN ('discovered','manual')),enabled INTEGER NOT NULL DEFAULT 1,edited INTEGER NOT NULL DEFAULT 0,
 created INTEGER NOT NULL,updated INTEGER NOT NULL,UNIQUE(connection,name));
 CREATE TABLE IF NOT EXISTS model_usage(id INTEGER PRIMARY KEY,uses INTEGER NOT NULL DEFAULT 0,last INTEGER NOT NULL DEFAULT 0);

 CREATE TABLE IF NOT EXISTS model_retired(connection INTEGER PRIMARY KEY REFERENCES model_connections ON DELETE CASCADE,
 reason TEXT NOT NULL DEFAULT 'key',at INTEGER NOT NULL DEFAULT 0,retry_at INTEGER NOT NULL DEFAULT 0,
 dismissed INTEGER NOT NULL DEFAULT 0,ready_at INTEGER NOT NULL DEFAULT 0);`)
 const {one,all,run}=statements
 // 旧库补列：pick_all=0 表示用户只导入了所选模型，刷新时不再自动加回其他模型。
 if(!all('PRAGMA table_info(model_connections)').some(r=>r.name==='pick_all'))
  db.exec('ALTER TABLE model_connections ADD COLUMN pick_all INTEGER NOT NULL DEFAULT 1')
 // 旧连接都是 OpenAI 对话格式。
 if(!all('PRAGMA table_info(model_connections)').some(r=>r.name==='protocol'))
  db.exec("ALTER TABLE model_connections ADD COLUMN protocol TEXT NOT NULL DEFAULT 'openai'")
 if(!all('PRAGMA table_info(model_entries)').some(r=>r.name==='specialties'))
  db.exec("ALTER TABLE model_entries ADD COLUMN specialties TEXT NOT NULL DEFAULT '[]'")
 for(const name of ['context_window','learned_window']){
  if(!all('PRAGMA table_info(model_entries)').some(r=>r.name===name))
   db.exec('ALTER TABLE model_entries ADD COLUMN '+name+' INTEGER')
 }
 function transact(fn){
   if(db.isTransaction)return fn()
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }
 const flags=m=>[unit(m.quality,'质量'),unit(m.cost,'成本'),+!!m.reasoning,+!!m.vision,+!!m.tools,JSON.stringify(normalizeSpecialties(m.specialties,{strict:true}))]
 const modelView=m=>{
   if(!m)return m
   let specialties=[];try{specialties=JSON.parse(m.specialties??'[]')}catch{}
   return {...m,specialties:normalizeSpecialties(specialties)}
 }
 function connection(id){
   const c=one('SELECT * FROM model_connections WHERE id=?',Number(id)||0)
   if(!c)throw Error('模型连接不存在')
   return c
 }
 function model(id){
   const m=one('SELECT * FROM model_entries WHERE id=?',Number(id)||0)
   if(!m)throw Error('模型不存在')
   return modelView(m)
 }
 // 请求发起时的连接快照：写入前比对。等待期间连接被删除、被恢复或被改过都算过时，
 // 迟到的结果一律作废，不能写库、更不能把已删除的连接重建出来。
 const retiredOf=id=>one('SELECT reason,at,retry_at,dismissed,ready_at FROM model_retired WHERE connection=?',id)
 const fingerprintOf=(c,r)=>[c.id,c.base,c.label,c.secret,c.status,c.pick_all,c.updated,
   r?.reason||'',r?.at||0,r?.retry_at||0,r?.dismissed||0,r?.ready_at||0].join('\u0001')
 const staleError=()=>Object.assign(new Error('模型连接已变更或已删除'),{stale:true})
 return {
   connection,model,
   fingerprint(id){
     const c=one('SELECT * FROM model_connections WHERE id=?',Number(id)||0)
     return c?fingerprintOf(c,retiredOf(c.id)):''
   },
   connections:()=>all(`SELECT c.*,COALESCE(r.reason,'') AS retired_reason,COALESCE(r.at,0) AS retired_at,
     COALESCE(r.retry_at,0) AS retired_retry_at,COALESCE(r.dismissed,0) AS retired_dismissed,COALESCE(r.ready_at,0) AS retired_ready_at
     FROM model_connections c LEFT JOIN model_retired r ON r.connection=c.id ORDER BY c.id`),
   byBase:base=>one('SELECT * FROM model_connections WHERE base=?',base),
   learnWindow(id,size,expect){
     return transact(()=>{
       const row=one('SELECT e.*,c.id AS owner FROM model_entries e JOIN model_connections c ON c.id=e.connection WHERE e.id=?',id)
       if(!row||this.fingerprint(row.owner)!==expect)return false
       run('UPDATE model_entries SET learned_window=? WHERE id=?',size,id)
       return true
     })
   },
   models:()=>all(`SELECT e.*,c.label,c.base,c.status FROM model_entries e JOIN model_connections c ON c.id=e.connection ORDER BY c.id,e.name,e.id`).map(modelView),
   // 同类模型均衡轮换用的使用记录：只保存次数与最近使用时间，不上传、不导出。
   usage:()=>all('SELECT id,uses,last FROM model_usage ORDER BY id'),
   recordUse(id){
     const now=Date.now()
     run('INSERT INTO model_usage(id,uses,last) VALUES(?,1,?) ON CONFLICT(id) DO UPDATE SET uses=uses+1,last=excluded.last',Number(id)||0,now)
   },
   // 写入连接并按服务返回的列表对账：消失的自动发现模型删除，手动模型保留。
   // pickAll=false 记下“只导入了所选模型”，之后的刷新不会把没选过的模型加回来。
   save({base,label,secret,pickAll,expect,protocol},list){
     return transact(()=>{
       const now=Date.now(),old=one('SELECT * FROM model_connections WHERE base=?',base)
       // 带快照的写入只允许落在发起请求时的同一条连接上；连接已删或已变，整体作废。
       if(expect!==undefined&&(!old||fingerprintOf(old,retiredOf(old.id))!==expect))throw staleError()
       const pick=old?(pickAll===undefined?old.pick_all:(pickAll?1:0)):(pickAll===false?0:1)
       const id=old?old.id:run("INSERT INTO model_connections(base,label,secret,status,pick_all,updated,protocol) VALUES(?,?,?,'active',?,?,?)",base,label,secret,pick,now,protocol??'openai').lastInsertRowid
       // 写入即复活：状态回到可用，废弃记录一并清掉。
       if(old)run("UPDATE model_connections SET label=?,secret=?,status='active',pick_all=?,updated=?,protocol=? WHERE id=?",label,secret,pick,now,protocol??old.protocol,id)
       run('DELETE FROM model_retired WHERE connection=?',id)
       const seen=new Map(list.map(m=>[m.id,m]))
       let added=0,removed=0,updated=0
       for(const row of all('SELECT * FROM model_entries WHERE connection=?',id)){
         const next=seen.get(row.name)
         seen.delete(row.name)
         if(!next){if(row.source==='discovered'){run('DELETE FROM model_entries WHERE id=?',row.id);removed++}continue}
         if(next.contextWindow!=null)run('UPDATE model_entries SET learned_window=CASE WHEN context_window IS ? THEN learned_window END,context_window=? WHERE id=?',next.contextWindow,next.contextWindow,row.id)
         if(row.source==='discovered'&&!row.edited){run('UPDATE model_entries SET quality=?,cost=?,reasoning=?,vision=?,tools=?,specialties=?,updated=? WHERE id=?',...flags(next),now,row.id);updated++}
       }
       for(const m of seen.values()){
         run("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,specialties,source,created,updated,context_window) VALUES(?,?,?,?,?,?,?,?,'discovered',?,?,?)",id,m.id,...flags(m),now,now,m.contextWindow??null)
         added++
       }
       return {id:Number(id),added,removed,updated}
     })
   },
   // 整组停用并移入等待区：密钥保留（否则无法一键恢复），原因与下次试探时间一并记下。
   expire(id,{reason='key',retryAt=0,dismissed=0,keepAt=false,expect}={}){
     return transact(()=>{
       const c=one('SELECT * FROM model_connections WHERE id=?',id)
       // 没写任何东西时返回 null：连接已删，或快照已过时。
       if(!c)return null
       if(expect!==undefined&&fingerprintOf(c,retiredOf(c.id))!==expect)return null
       const now=Date.now()
       run("UPDATE model_connections SET status='expired',updated=? WHERE id=?",now,id)
       // keepAt：只是试探失败后的续期，不改“什么时候停用的”。
       const tail=keepAt?'reason=excluded.reason,retry_at=excluded.retry_at,dismissed=excluded.dismissed,ready_at=0'
         :'reason=excluded.reason,at=excluded.at,retry_at=excluded.retry_at,dismissed=excluded.dismissed,ready_at=0'
       run(`INSERT INTO model_retired(connection,reason,at,retry_at,dismissed,ready_at) VALUES(?,?,?,?,?,0)
        ON CONFLICT(connection) DO UPDATE SET ${tail}`,
        id,reason==='quota'?'quota':'key',now,Number.isFinite(retryAt)&&retryAt>0?Math.floor(retryAt):0,dismissed?1:0)
       return c.secret||''
     })
   },
   // 试探成功：只记下“可以恢复了”，是否恢复由用户点。
   markReady(id,readyAt=Date.now(),{expect}={}){
     return transact(()=>{
       const c=one('SELECT * FROM model_connections WHERE id=?',id)
       if(!c)return false
       if(expect!==undefined&&fingerprintOf(c,retiredOf(c.id))!==expect)return false
       run('UPDATE model_retired SET ready_at=?,retry_at=0 WHERE connection=?',Math.floor(readyAt),id)
       return true
     })
   },
   // 不再询问：不再提示也不再试探，直到用户自己去等待区恢复。
   dismissRetired(id){
     return transact(()=>{
       const changed=run('UPDATE model_retired SET dismissed=1,ready_at=0 WHERE connection=?',Number(id)||0).changes>0
       return changed
     })
   },
   add(conn,m){
     return transact(()=>{
       connection(conn)
       const name=modelName(m.name)
       if(one('SELECT 1 FROM model_entries WHERE connection=? AND name=?',conn,name))throw Error('该连接已有同名模型')
       const now=Date.now()
       return Number(run("INSERT INTO model_entries(connection,name,quality,cost,reasoning,vision,tools,specialties,source,edited,created,updated) VALUES(?,?,?,?,?,?,?,?,'manual',1,?,?)",conn,name,...flags(m),now,now).lastInsertRowid)
     })
   },
   update(id,patch){
     return transact(()=>{
       const m=model(id),now=Date.now()
       patch=Object.fromEntries(Object.entries(patch).filter(([,v])=>v!==undefined))
       if(patch.enabled!==undefined)run('UPDATE model_entries SET enabled=?,updated=? WHERE id=?',+!!patch.enabled,now,m.id)
       if(['quality','cost','reasoning','vision','tools','specialties'].some(k=>patch[k]!==undefined))
         run('UPDATE model_entries SET quality=?,cost=?,reasoning=?,vision=?,tools=?,specialties=?,edited=1,updated=? WHERE id=?',...flags({...m,...patch}),now,m.id)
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
const DPAPI=mode=>PS_SYSTEM_FIRST+'$ErrorActionPreference="Stop";Add-Type -AssemblyName System.Security;'+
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
