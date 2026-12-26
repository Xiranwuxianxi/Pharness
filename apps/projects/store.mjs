import { DatabaseSync } from 'node:sqlite'
import { mkdirSync,realpathSync,statSync } from 'node:fs'
import { join,isAbsolute,basename,dirname } from 'node:path'
import { homedir } from 'node:os'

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
export function openStore(file,initial){
 if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700})
 const db=new DatabaseSync(file)
 if(db.prepare('PRAGMA user_version').get().user_version>1){db.close();throw Error('数据库版本过高，请升级 Pharness')}
 db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL;
 CREATE TABLE IF NOT EXISTS projects(id INTEGER PRIMARY KEY AUTOINCREMENT,path TEXT NOT NULL UNIQUE,name TEXT NOT NULL,current INTEGER);
 CREATE TABLE IF NOT EXISTS chats(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,
 title TEXT NOT NULL,draft TEXT DEFAULT '',pin INTEGER DEFAULT 0,archived INTEGER DEFAULT 0,updated INTEGER NOT NULL,UNIQUE(project,id));
 CREATE TABLE IF NOT EXISTS messages(id INTEGER PRIMARY KEY AUTOINCREMENT,chat INTEGER REFERENCES chats ON DELETE CASCADE NOT NULL,
 role TEXT NOT NULL,body TEXT NOT NULL,created INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS pending_jobs(message INTEGER PRIMARY KEY REFERENCES messages ON DELETE CASCADE, owner_pid INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY AUTOINCREMENT,project INTEGER REFERENCES projects ON DELETE CASCADE NOT NULL,
 title TEXT NOT NULL,note TEXT NOT NULL,priority INTEGER NOT NULL CHECK(priority BETWEEN 0 AND 2),status INTEGER NOT NULL CHECK(status BETWEEN 0 AND 2),
 chat INTEGER REFERENCES chats ON DELETE SET NULL,FOREIGN KEY(project,chat) REFERENCES chats(project,id));
 CREATE TABLE IF NOT EXISTS prefs(id INTEGER PRIMARY KEY,active INTEGER);
 CREATE INDEX IF NOT EXISTS messages_order ON messages(chat,id);
 CREATE INDEX IF NOT EXISTS tasks_project ON tasks(project,status);
 CREATE INDEX IF NOT EXISTS chats_project ON chats(project,archived,pin,updated);
 PRAGMA user_version=1;`)
 const one=(sql,...a)=>db.prepare(sql).get(...a)
 const all=(sql,...a)=>db.prepare(sql).all(...a)
 const run=(sql,...a)=>db.prepare(sql).run(...a)
 function project(id){
   const p=one('SELECT * FROM projects WHERE id=?',id??0)
   if(!p)throw Error('项目不存在')
   return p
 }
 function chat(p,c){
   const item=one('SELECT * FROM chats WHERE project=? AND id=?',p,c??0)
   if(!item)throw Error('当前项目没有此对话')
   return item
 }
 function select(p){run('INSERT OR REPLACE INTO prefs VALUES(1,?)',p)}
 function add(path){
   const real=canonical(path)
   run('INSERT OR IGNORE INTO projects(path,name) VALUES(?,?)',real,basename(real)||real)
   const id=one('SELECT id FROM projects WHERE path=?',real).id
   select(id);return id
 }
 function transact(fn){
   db.exec('BEGIN IMMEDIATE')
   try{const result=fn();db.exec('COMMIT');return result}catch(e){db.exec('ROLLBACK');throw e}
 }
 function interrupt(message){
   run("UPDATE messages SET role='error',body=? WHERE id=? AND role='pending'",'上次调用已中断，未自动重发。',message)
   run('DELETE FROM pending_jobs WHERE message=?',message)
 }
 // A concurrent desktop or web process may share this file. Only recover dead workers.
 transact(()=>{
   for(const job of all('SELECT message,owner_pid FROM pending_jobs')){
     try{process.kill(job.owner_pid,0)}catch(e){if(e.code==='ESRCH')interrupt(job.message)}
   }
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
     run('INSERT INTO pending_jobs(message,owner_pid) VALUES(?,?)',id,process.pid)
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
       AND EXISTS(SELECT 1 FROM chats WHERE id=? AND project=?)`,role,text,id,c,c,p)
     if(result.changes)run('UPDATE chats SET updated=? WHERE id=? AND project=?',Date.now(),c,p)
     run('DELETE FROM pending_jobs WHERE message=?',id)
   })
   owned.delete(id)
 }
 function close(){
   if(owned.size)transact(()=>{for(const id of owned)interrupt(id)})
   owned.clear()
   db.close()
 }
 if(initial)transact(()=>{
   if(one('SELECT id FROM projects LIMIT 1'))return
   const p=add(initial)
   const items=[
    ['验证自动模型路由','区分简单问答、编码和视觉任务。简单任务不额外调用分类模型。',2],
    ['接入 Cordis、Skills 和 MCP','验证插件生命周期、按需加载和工具授权。',2],
    ['验证多 Agent 任务协作','共享预算，隔离上下文，避免重复修改和抢占桌面。',1],
    ['三平台安装与升级测试','在 Windows、macOS、Linux 分别验证安装、重启和数据迁移。',1]]
   for(const [title,note,rank] of items)run('INSERT INTO tasks(project,title,note,priority,status) VALUES(?,?,?,?,0)',p,title,note,rank)
 })
 function call(a){
   const p=a.project,c=a.chat,now=Date.now()
   if(a.op==='add')return add(required(a.path,4096))
   if(a.op==='state'){
     const projects=all('SELECT id,path,name,(SELECT count(*) FROM tasks WHERE project=projects.id AND status!=2) AS pending FROM projects ORDER BY id')
     const id=p??one('SELECT active FROM prefs WHERE id=1')?.active??projects[0]?.id
     if(!id)return {projects}
     const current=project(id)
     const tasks=all('SELECT * FROM tasks WHERE project=? ORDER BY priority DESC,id',id)
     const q=String(a.query||'').trim()
     const chats=all(`SELECT id,title,pin,archived,updated FROM chats WHERE project=? AND archived=?
       AND (instr(lower(title),lower(?)) OR EXISTS(SELECT 1 FROM messages WHERE chat=chats.id AND instr(lower(body),lower(?))))
       ORDER BY pin DESC,updated DESC,id DESC`,id,+!!a.archived,q,q)
     const active=chats.find(x=>x.id===c)??chats.find(x=>x.id===current.current)??chats[0]
     const thread=active?chat(id,active.id):null
     const messages=thread?all('SELECT * FROM messages WHERE chat=? ORDER BY id',thread.id):[]
     return {projects,current,tasks,chats,thread,messages}
   }
   project(p)
   if(a.op==='select'){select(p);return}
   if(a.op==='relink'){
     const real=canonical(required(a.path,4096))
     if(one('SELECT id FROM projects WHERE path=? AND id<>?',real,p))throw Error('该目录已绑定其他项目，请选择其他目录')
     run('UPDATE projects SET path=?,name=? WHERE id=?',real,basename(real)||real,p);return
   }
   if(a.op==='task'){
     if(a.link!=null)chat(p,a.link)
     const v=[required(a.title),String(a.note||'').slice(0,6000),a.priority,a.status,a.link??null]
     if(a.id==null)return run('INSERT INTO tasks(title,note,priority,status,chat,project) VALUES(?,?,?,?,?,?)',...v,p).lastInsertRowid
     if(!run('UPDATE tasks SET title=?,note=?,priority=?,status=?,chat=? WHERE project=? AND id=?',...v,p,a.id).changes)throw Error('任务不存在')
     return
   }
   if(a.op==='removeTask'){run('DELETE FROM tasks WHERE project=? AND id=?',p,a.id);return}
   if(a.op==='new'||a.op==='fork'){
     const source=a.op==='fork'?chat(p,c):null
     if(source&&!one('SELECT id FROM messages WHERE chat=? AND id=?',c,a.message))throw Error('分支起点不存在')
     const id=run('INSERT INTO chats(project,title,updated) VALUES(?,?,?)',p,source?'分支 · '+source.title.slice(0,110):'新对话',now).lastInsertRowid
     if(source)run("INSERT INTO messages(chat,role,body,created) SELECT ?,role,body,created FROM messages WHERE chat=? AND id<=? AND role!='pending' ORDER BY id",id,c,a.message)
     run('UPDATE projects SET current=? WHERE id=?',id,p);return id
   }
   const t=chat(p,c)
   switch(a.op){
     case 'open':run('UPDATE projects SET current=? WHERE id=?',c,p);break
     case 'pin':run('UPDATE chats SET pin=1-pin WHERE id=?',c);break
     case 'rename':run('UPDATE chats SET title=? WHERE id=?',required(a.title),c);break
     case 'archive':run('UPDATE chats SET archived=1-archived WHERE id=?',c);break
     case 'delete':
       run('DELETE FROM chats WHERE id=?',c)
       run(`UPDATE projects SET current=(SELECT id FROM chats WHERE project=? AND archived=0
         ORDER BY pin DESC,updated DESC,id DESC LIMIT 1) WHERE id=? AND current=?`,p,p,c)
       break
     case 'draft':
     case 'message':{
       if(t.archived)throw Error('请先恢复已归档的对话')
       if(typeof a.text!=='string'||a.text.length>100000)throw Error('消息长度超过限制')
       if(a.op==='draft'){run('UPDATE chats SET draft=? WHERE id=?',a.text,c);break}
       const body=required(a.text,100000)
       const title=t.title==='新对话'?Array.from(body.split('\n')[0]).slice(0,32).join(''):t.title
       run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,'user',body,now)
       run("UPDATE chats SET title=?,draft='',updated=? WHERE id=?",title,now,c);break
     }
     default:throw Error('未知命令')
   }
 }
 return {begin,finish,close,record:(p,c,role,text)=>transact(()=>{chat(p,c);const now=Date.now();run('INSERT INTO messages(chat,role,body,created) VALUES(?,?,?,?)',c,role,text,now);run('UPDATE chats SET updated=? WHERE id=?',now,c)}),call:a=>a.op==='state'?call(a):transact(()=>call(a))}
}
