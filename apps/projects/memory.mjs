import {DatabaseSync} from 'node:sqlite'
import {lstatSync,realpathSync,readFileSync,readdirSync} from 'node:fs'
import {isAbsolute,join,relative,resolve} from 'node:path'

function directory(p){
 if(!p||!isAbsolute(p)||p.startsWith('\\\\'))throw Error('请指定本机共享记忆目录')
 const path=resolve(p)
 const st=lstatSync(path)
 if(!st.isDirectory()||st.isSymbolicLink()||relative(path,realpathSync.native(path)))throw Error('不支持链接目录')
 return path
}
function check(root){
 const path=directory(root)
 for(const sub of ['10_user','30_tasks','30_tasks/active','00_protocol'])directory(join(path,sub))
 return path
}
function files(path,folder){
 const dir=directory(join(path,folder))
 return readdirSync(dir,{withFileTypes:true}).filter(x=>x.isFile()&&x.name.endsWith('.md')).map(x=>folder+'/'+x.name)
}
export function memory(file,{defaultRoot}={}){
 const db=new DatabaseSync(file)
 db.exec('PRAGMA busy_timeout=4000;CREATE TABLE IF NOT EXISTS ph_memory(id INTEGER PRIMARY KEY,root TEXT NOT NULL)')
 const stored=()=>db.prepare('SELECT root FROM ph_memory WHERE id=1').get()
 const bind=path=>db.prepare('INSERT OR REPLACE INTO ph_memory VALUES(1,?)').run(path)
 if(!stored()&&defaultRoot){try{bind(check(defaultRoot))}catch{}}
 function handle(a){
   if(a.op==='memoryBind'){
     if(typeof a.path!=='string')throw Error('请选择记忆库')
     try{bind(a.path?check(a.path):'')}catch{throw Error('无法访问有效的 AgentsMemory 目录')}
   }
   const path=stored()?.root||''
   let user,tasks
   try{
     check(path)
     user=files(path,'10_user');tasks=files(path,'30_tasks/active')
   }catch{return a.op==='memorySearch'?[]:{connected:false,path,counts:{user:0,tasks:0}}}
   if(a.op!=='memorySearch')return {path,connected:true,counts:{user:user.length,tasks:tasks.length}}
   const query=String(a.query||'').trim().toLowerCase()
   if(!query)return []
   const results=[]
   for(const name of [...user,...tasks]){
     const full=join(path,name)
     let txt
     try{
       const st=lstatSync(full)
       if(st.isSymbolicLink()||!st.isFile()||st.nlink>1||st.size>2097152||relative(full,realpathSync.native(full)))continue
       txt=readFileSync(full,'utf8')
     }catch{continue}
     const lines=txt.split(/\r?\n/)
     for(const [i,line] of lines.entries()){
       if(!line.toLowerCase().includes(query)||/(密钥|密码|口令|身份证号|验证码|私钥|token\s*[:=]|api[ _-]?key\s*[:=]|password\s*[:=]|sk-[\w-]{12,}|bearer\s+\S+)/i.test(line))continue
       results.push({path:name,line:i+1,text:line.slice(0,500)})
       if(results.length===20)return results
     }
   }
   return results
 }
 return {handle,close:()=>db.close()}
}
