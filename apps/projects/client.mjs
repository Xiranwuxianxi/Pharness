// 命令行与终端界面的共同底座：连上后台服务，或在本进程里打开同一套服务层；命令看到的上下文只在这里组装。
import {existsSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve,sep} from 'node:path'
import {service} from './service.mjs'
import {storagePath} from './store.mjs'
import {connect,readInfo,spawnDaemon} from './daemon.mjs'

/** mode: auto 有后台服务就连，没有就本进程打开；daemon 没有就启动；local 只用本进程。 */
export async function openHost({db=storagePath(),mode='auto',auto=false}={}){
 if(mode!=='local'){const api=mode==='daemon'?await spawnDaemon(db):await connect(db);if(api)return api}
 const api=service(undefined,db,{botAuto:false,modelProbe:false,permanentAuto:false,taskAuto:auto})
 return {remote:false,handle:m=>api.handle(m),close:()=>api.close(),begin:group=>api.tasks.orchestra.begin(group)}
}
export const hostControl=db=>({
 async status(){const api=await connect(db);return api?{running:true,...await api.handle({op:'daemonStatus'})}:{running:false}},
 async start(){const api=await spawnDaemon(db);return api.handle({op:'daemonStatus'})},
 async stop(){
  const api=await connect(db),info=readInfo(db);if(!api)return {stopped:false}
  await api.handle({op:'daemonStop'})
  for(let i=0;i<100;i++){try{process.kill(info.pid,0)}catch{break}await new Promise(r=>setTimeout(r,100))}
  return {stopped:true}
 },
 // 重启只接着做因为这次重启而中断的任务；之前就停着的保持原样。
 async restart(){
  const api=await connect(db),mine=api?(await api.handle({op:'taskList',status:'running',limit:200})).map(t=>t.id):[]
  await this.stop();const next=await spawnDaemon(db)
  for(const id of mine)try{await next.handle({op:'taskResume',id,auto:true})}catch{}
  return next.handle({op:'daemonStatus'})
 }
})
const sessionFile=db=>join(dirname(db),'cli-session.json')
export function loadSession(db){try{const s=JSON.parse(readFileSync(sessionFile(db),'utf8'));return {project:Number.isSafeInteger(s.project)?s.project:null,agent:typeof s.agent==='string'?s.agent:null,model:Number.isSafeInteger(s.model)?s.model:null,modelName:typeof s.modelName==='string'?s.modelName:null,theme:typeof s.theme==='string'?s.theme:null}}catch{return {}}}
export function saveSession(db,s){try{mkdirSync(dirname(db),{recursive:true});writeFileSync(sessionFile(db),JSON.stringify({project:s.project??null,agent:s.agent??null,model:s.model??null,modelName:s.modelName??null,theme:s.theme??null}),{mode:0o600})}catch{}}
/** 当前目录属于哪个项目：取最深的那个。 */
export function projectAt(projects,cwd){
 let here;try{here=realpathSync.native(cwd)}catch{return null}
 const norm=p=>process.platform==='win32'?p.toLowerCase():p,inside=p=>{const a=norm(resolve(p)),b=norm(here);return b===a||b.startsWith(a.endsWith(sep)?a:a+sep)}
 return projects.filter(p=>existsSync(p.path)&&inside(p.path)).sort((a,b)=>b.path.length-a.path.length)[0]??null
}
const SETTLED=['review','done','failed','canceled','blocked'],HELD=['waiting','paused','interrupted']
export function createContext({api,db,session,lang='en',cwd=process.cwd(),confirm,secret=null,ui=null,namedProject=null,pollMs=250}){
 const c={
  api,session,lang,cwd,ui,secret,confirm,namedProject,host:hostControl(db),t:(zh,en)=>lang==='zh'?zh:en,
  call:(op,args={})=>api.handle({op,...args}),set(patch){Object.assign(session,patch);ui?.changed?.(patch)},
  /** 等结果的同时把需要用户决定的请求拿出来问；seen 保证同一项只问一次。 */
  async withApprovals(work,match=()=>true){
   let done=false;const finished=Promise.resolve(work).finally(()=>{done=true}),seen=new Set();finished.catch(()=>{})
   while(!done){
    await Promise.race([finished.catch(()=>{}),new Promise(r=>setTimeout(r,pollMs))]);if(done)break
    await c.settleApprovals(match,seen)
   }
   return finished
  },
  async settleApprovals(match=()=>true,seen=new Set()){
   if(ui)return // 终端界面自己画批准条
   for(const x of await c.call('approvals').catch(()=>[])){
    if(seen.has(x.id)||!match(x))continue
    seen.add(x.id);let ok=false
    try{ok=await confirm(x.kind==='command'?c.t('允许运行一次 ','Run once: ')+[x.program,...x.args].join(' ')+' ?':x.kind==='folder'?c.t('允许任务「','Let the task "')+x.title+c.t('」访问 ','" use ')+x.path+' ?':c.t('允许发送这条查询 ','Send this query: ')+x.query+' ?')}
    catch(e){if(e?.code!=='approval_required')throw e;if(x.kind==='folder')continue}
    await c.call('approvalDecide',{id:x.id,allow:ok}).catch(()=>{})
   }
  },
  /** 等一组任务都有结论，或停在需要用户处理的状态。onChange 收到状态变化，供流式输出。 */
  async wait(group,{onChange=()=>{},signal=null,timeoutMs=0}={}){
   const seen=new Map(),asked=new Set(),until=timeoutMs?Date.now()+timeoutMs:Infinity
   for(;;){
    const list=(await c.call('taskList',{group,limit:50})).reverse(),ids=new Set(list.map(t=>t.id)),chats=new Set(list.map(t=>t.chat).filter(Boolean))
    for(const t of list){const mark=t.status+t.reason+t.usedAgent+t.rounds;if(seen.get(t.id)!==mark){seen.set(t.id,mark);onChange(t)}}
    await c.settleApprovals(x=>x.task?ids.has(x.task):chats.has(x.chat),asked)
    const fresh=(await c.call('taskList',{group,limit:50})).reverse()
    if(fresh.every(t=>SETTLED.includes(t.status)||HELD.includes(t.status))){
     const g=(await c.call('taskGroups',{limit:50})).find(x=>x.id===group)
     // 全部有结论时再等汇总写完；停在等用户处理的状态就直接返回。
     if(!fresh.every(t=>SETTLED.includes(t.status))||!g||g.status==='done'){for(const t of fresh)if(seen.get(t.id)!==t.status+t.reason+t.usedAgent+t.rounds)onChange(t);const out=await Promise.all(fresh.map(async t=>(await c.call('taskGet',{id:t.id})).task));out.summary=g?.summary??'';return out}
    }
    if(signal?.aborted||Date.now()>until){const out=fresh;out.stopped=signal?.aborted?'canceled':'timeout';return out}
    await new Promise(r=>setTimeout(r,pollMs))
   }
  }
 }
 return c
}
