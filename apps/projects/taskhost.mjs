// 任务的宿主侧：把调度器接到现有的对话、授权、隔离副本、模型与本机助手上。
// 所有改动都先留在对话自己的副本里；这里不提交、不推送，也不替用户采用改动。
import {existsSync,readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {createOrchestra,defaultConcurrency,openTasks,checkpointText,recoveryAudit,TASK_MODES} from './tasks.mjs'
import {langHint,SUMMARY_SYSTEM,parsePlanReply,plainSummary,plannerSystem,summaryInput} from './planner.mjs'
import {classifyRunError} from './harness/contracts.mjs'
import {parseCommand} from './harness/shell.mjs'

export const NATIVE='api-auto'
export const TASK_OPS=new Set(['taskPlan','taskDispatch','taskCreate','taskList','taskGet','taskPause','taskResume','taskStop','taskRetry','taskHandoff','taskAllow','taskDiff','taskApply','taskUndo','taskDiscard','taskAgents','taskGroups',
 'sessionFork','sessionTree','sessionCheck','sessionEdits','checkpointCreate','checkpointList','checkpointGet','hostConfigGet','hostConfigSet','approvals','approvalDecide'])
/** 会改状态的操作：浏览器版不开放。 */
export const TASK_WRITES=[...TASK_OPS].filter(x=>!['taskList','taskGet','taskGroups','sessionTree','sessionEdits','checkpointList','checkpointGet','hostConfigGet'].includes(x))
const CONFIG={concurrency:v=>v===null||Number.isSafeInteger(v)&&v>=1&&v<=32,prefer:v=>Array.isArray(v)&&v.length<=12&&v.every(x=>typeof x==='string'&&/^[\w.-]{1,120}$/.test(x)),heavy:v=>v===null||Number.isSafeInteger(v)&&v>=1&&v<=16}
const fail=(message,code)=>{throw Object.assign(Error(message),{safe:true,code})}
const alias=id=>['native','pharness','self'].includes(String(id??'').toLowerCase())?NATIVE:id
const MISSING=/Cannot find (?:module|package)|ERR_MODULE_NOT_FOUND|ModuleNotFoundError|command not found|is not recognized|node_modules missing/i

/** 项目自己写明的测试命令；没有就不猜。 */
export function detectCheck(root){
 try{const s=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))?.scripts?.test;if(s&&!/no test specified/.test(s))return ['npm','test']}catch{}
 if(existsSync(join(root,'Cargo.toml')))return ['cargo','test']
 if(existsSync(join(root,'go.mod')))return ['go','test','./...']
 if(existsSync(join(root,'pytest.ini'))||existsSync(join(root,'tests','conftest.py')))return ['pytest']
 return null
}

/** 统一检查：类型、格式、测试，只跑项目自己写了的。 */
export function checksOf(root){
 const out=[]
 try{const s=JSON.parse(readFileSync(join(root,'package.json'),'utf8'))?.scripts??{};for(const k of ['typecheck','lint','check'])if(s[k])out.push(['npm','run',k])}catch{}
 if(existsSync(join(root,'Cargo.toml')))out.push(['cargo','check'])
 if(existsSync(join(root,'go.mod')))out.push(['go','vet','./...'])
 const test=detectCheck(root);return test?[...out,test]:out
}

export function createTaskHost(d){
 const {store,copies}=d,db=openTasks(d.file,{now:d.now})
 const projects=()=>store.call({op:'state',scope:'standalone'}).projects
 const projectOf=id=>projects().find(p=>p.id===id)??null
 const nameOf=id=>projectOf(id)?.name??''
 const rootOf=(project,chat)=>{const a=store.access(project,chat);return a.decision==='allow'&&a.dir?a.dir:''}
 const staged=chat=>chat==null?null:store.runs.pendingEdits(chat)
 function agents({mode='think',force=false}={}){
  const models=(store.models.models()??[]).filter(m=>m.enabled&&m.status==='active'),out=[]
  if(models.length)out.push({id:NATIVE,label:'Pharness',kind:'native',modes:models.some(m=>m.tools)?[...TASK_MODES]:['think']})
  // 关掉协作时只有原生执行者自动接活；用户点名的助手不受影响。
  for(const h of d.teamHelpers({files:true,force}))out.push(h)
  return out.filter(a=>mode==null||a.modes.includes(mode))
 }
 /** 前后相接、改同一个项目的任务接着用前一个的对话和副本，后一个才看得到前一个的改动。 */
 const sharedChat=(task,deps)=>task.project==null?null:deps.find(x=>x.project===task.project&&x.chat&&staged(x.chat))?.chat??null
 async function carry(task,from,root){
  const source=staged(from.chat);if(!source||source.edits.root!==root)return []
  const run=store.runs.start({chat:task.chat,origin:'project',executor:'host',visibility:'boundary_only',policy:'copy_edit'}),conflicts=[]
  const edits=await d.openEdits({project:task.project,chat:task.chat,run,root})
  const same=(a,b)=>a===b||Buffer.isBuffer(a)&&Buffer.isBuffer(b)&&a.equals(b),now=await edits.files()
  for(const f of (await copies.changes(source.edits.copy)).files){
   const data=f.kind==='deleted'?null:await copies.peek(source.edits.copy,f.path)??null
   if(now.has(f.path)){const mine=now.get(f.path)==='deleted'?null:await edits.peek(f.path)??null;if(!same(mine,data))conflicts.push(f.path);continue}
   await edits.stage(f.path,data)
  }
  await edits.settle();store.runs.finish(run,{status:'completed'})
  // 已经并进后面的任务：这份不再单独等确认，免得同一处改动要点两次。
  if(!conflicts.length)store.runs.edits(source.id,{...source.edits,state:'continued'})
  return conflicts
 }
 const host={
  sharedChat,
  recoverAudit:task=>recoveryAudit(task,store.runs),
  agents:task=>agents({mode:task.mode,force:task.agent!=='auto'}),
  failure:e=>e?.quota?'quota':e?.quotaSkip||e?.started===false?'not_started':classifyRunError(e),
  async open(task,deps){
   let chat=task.chat??sharedChat(task,deps)
   if(!chat){
    chat=store.call(task.project==null?{op:'newStandalone',quiet:true}:{op:'new',project:task.project,quiet:true})
    store.call({op:'rename',project:task.project,chat,title:task.title})
   }
   if(task.project==null)return {chat}
   const access=store.access(task.project,chat)
   if(access.decision!=='allow'){
    // 同一次交代、同一个文件夹，用户允许过一次就不再逐个追问。
    const group=db.group(task.group),peers=[...(group?.chat&&group.project===task.project?[group.chat]:[]),...db.list({group:task.group}).filter(t=>t.id!==task.id&&t.project===task.project&&t.chat).map(t=>t.chat)]
    if(access.mode==='ask'&&access.decision==='none'&&peers.some(c=>rootOf(task.project,c)===access.dir))store.call({op:'decideDir',project:task.project,chat,allow:true})
    else return {chat,wait:access.decision==='none'&&access.mode==='ask'?'folder_access':'folder_denied'}
   }
   const root=rootOf(task.project,chat),mine={...task,chat},conflicts=[]
   for(const x of deps)if(x.project===task.project&&x.chat&&x.chat!==chat)conflicts.push(...await carry(mine,x,root))
   let review=''
   const last=staged(chat)
   if(last&&task.mode!=='write')try{review=(await copies.diff(last.edits.copy,{maxChars:4000})).files.map(f=>'--- '+f.kind+' '+f.path+'\n'+f.text).join('\n')}catch{}
   return {chat,review:(conflicts.length?'Conflicting parallel edits, not merged: '+conflicts.join(', ')+'\n':'')+review}
  },
  async execute({task,agent,prompt,signal}){
   const {project,chat}=task,root=project==null?'':rootOf(project,chat),native=agent.kind!=='seat',who=native?NATIVE:agent.id
   const id=store.begin({project,chat,agent:who,text:prompt}),controller=new AbortController(),abort=()=>controller.abort()
   if(signal.aborted)abort();else signal.addEventListener('abort',abort,{once:true})
   d.turnControllers.set(chat,controller)
   // 检查点和前面任务的结论会带进这次的提示：它们读过私有材料，这次上网前就要照样检查。
   const seen=[chat,...(task.after??[]).map(x=>db.get(x)?.chat)].filter(Boolean).flatMap(c=>store.runs.list(c)).filter(r=>r.message!==id)
   const materials=[...new Set(seen.flatMap(r=>r.materials??['earlier_material']))]
   let out
   try{
    out=native?await d.executeTurn(id,{project,chat,agent:NATIVE,text:prompt},root,{worker:true,history:false,resume:{materials},readOnly:task.mode!=='write',signal:controller.signal,modelId:task.model??agent.ref})
     :await seat({id,project,chat,agent,text:prompt,mode:task.mode,root,signal:controller.signal})
    if(controller.signal.aborted)throw Object.assign(Error('Canceled'),{name:'AbortError'})
    store.finish(project,chat,id,out.role,out.reply)
   }catch(e){
    try{store.finish(project,chat,id,'error',controller.signal.aborted?'已停止。':e?.safe?e.message:d.failure(e))}catch{}
    if(!e?.safe&&!controller.signal.aborted)e=Object.assign(Error(d.failure(e)),{safe:true,cause:e,quota:e?.quota,quotaSkip:e?.quotaSkip,started:e?.started,status:e?.status,httpStatus:e?.httpStatus})
    throw e
   }finally{signal.removeEventListener('abort',abort);if(d.turnControllers.get(chat)===controller)d.turnControllers.delete(chat)}
   const run=store.runs.ofMessage(chat,id),files=staged(chat)?.edits.files??[]
   return {text:out.reply,reason:run?.reason??'',run:run?.id??null,files,progress:JSON.stringify([d.evidenceVersion(chat),run?.sources?.length??0,run?store.runs.todoOf(run.id).filter(x=>x.status==='completed').length:0])}
  },
  async verify({task,files,signal}){
   const root=rootOf(task.project,task.chat),last=staged(task.chat)
   if(!root||!last||!files.length)return {state:''}
   const argv=task.check??detectCheck(root),{hash}=await copies.changes(last.edits.copy)
   // 执行者刚在同一份改动上跑过并通过，不重复跑。
   if(task.run&&store.runs.events(task.run).some(e=>e.type==='command_finished'&&e.data.verify&&e.data.ok&&e.data.copy&&e.data.hash===hash))return {state:'passed',command:'(worker run)',text:''}
   if(!argv)return {state:''}
   let command;try{command=parseCommand(argv)}catch{return {state:'not_run',command:argv.join(' '),text:'invalid command'}}
   const shell=d.shellAdapter({root,chat:task.chat,run:last.id,emit:(type,data)=>store.runs.event(last.id,type,data)})
   if(!shell)return {state:'not_run',command:command.join(' '),text:'commands are turned off'}
   if(await shell.approve(command,{signal})!=='allow')return {state:'not_run',command:command.join(' '),text:'not approved'}
   const r=await shell.run(command,{signal,timeoutMs:600000})
   if(r.ok)return {state:'passed',command:command.join(' '),text:r.text}
   return {state:r.code==='copy_unavailable'||r.code==='canceled'||MISSING.test(r.text)?'not_run':'failed',command:command.join(' '),text:r.text}
  },
  facts(task){
   const p=task.project==null?null:projectOf(task.project),group=db.group(task.group)
   // 没来得及写回 task.run 就被中断时，从该对话最近一次运行里取回未完成的步骤。
   const runId=task.run??(task.chat?store.runs.list(task.chat,1)[0]?.id:null),run=runId?store.runs.get(runId):null
   // 一次交代涉及别的项目时，原话不进这个项目的检查点，免得把别处的内容带过来。
   const own=db.list({group:task.group}).every(t=>t.project===task.project)
   let summary='';try{if(task.chat)summary=store.call({op:'state',project:task.project,chat:task.chat,scope:task.project==null?'standalone':'project'}).summary?.summary??''}catch{}
   return {project:p?{id:p.id,name:p.name,path:p.path}:null,decisions:[own&&group&&group.goal!==task.brief?'Overall request: '+group.goal.slice(0,1500):'',summary.slice(0,3000)].filter(Boolean).join('\n'),progress:task.result.slice(0,4000),
    changes:(staged(task.chat)?.edits.files??[]).slice(0,50),tests:task.verified||'none',next:run?store.runs.todoOf(run.id).filter(x=>x.status!=='completed').map(x=>x.content??x.text??x.title??'').filter(Boolean).slice(0,20):[],agent:task.usedAgent}
  },
  async summarize(group,list){
   const rows=list.map(t=>({...t,projectName:nameOf(t.project)}))
   let text=rows.length===1?rows[0].result:''
   if(!text)try{text=await d.complete({system:SUMMARY_SYSTEM+' '+langHint(group.goal),messages:[{role:'user',content:summaryInput(group.goal,rows)}],maxTokens:1500})}catch{text=plainSummary(rows)}
   if(group.chat)try{store.record(group.project,group.chat,NATIVE,text)}catch{}
   return text
  }
 }
 async function seat({id,project,chat,agent,text,mode,root,signal}){
  const run=store.runs.start({chat,message:id,origin:project!=null?'project':'chat',executor:agent.id,visibility:'boundary_only',policy:mode==='write'?'copy_edit':'read'})
  let copy=''
  try{
   const edits=mode==='write'?await d.openEdits({project,chat,run,root}):null,last=mode==='read'?staged(chat):null
   let dir=root
   // 审查类任务要看到还没采用的改动：给它一份放好改动的副本，不给原文件夹。
   if(last){copy=randomUUID();dir=await copies.create(copy,root);for(const f of (await copies.changes(last.edits.copy)).files)await copies.stage(copy,f.path,f.kind==='deleted'?null:await copies.peek(last.edits.copy,f.path)??null)}
   let out
   try{out=await d.teamCall({chat,project,root:dir,edits},{helper:agent,task:{mode},prompt:text,signal})}
   finally{if(edits)await edits.settle().catch(()=>{})}
   store.runs.finish(run,{status:'completed'})
   return {role:agent.id,reply:out.text+(out.conflicts?.length?'\n\n[Not merged, changed by someone else meanwhile: '+out.conflicts.join(', ')+']':'')}
  }catch(e){store.runs.finish(run,{status:signal.aborted?'canceled':'failed',reason:signal.aborted?'canceled':classifyRunError(e)});throw e}
  finally{if(copy)await copies.remove(copy).catch(()=>{})}
 }
 const orchestra=createOrchestra({store:db,host,now:d.now,everyMs:d.everyMs??1000})
 const taskOf=id=>db.get(Number(id))??fail('没有找到这个任务','not_found')
 const brief=t=>({...t,projectName:nameOf(t.project),brief:undefined,result:t.result.slice(0,400)})
 const known=(agent,mode)=>{
  const id=alias(agent)
  if(!id||id==='auto')return 'auto'
  const found=agents({mode:null,force:true}).find(a=>a.id===id||a.label.toLowerCase()===String(id).toLowerCase())
  if(!found)fail('没有找到这个 Agent，或它现在不可用','bad_agent')
  if(mode&&!found.modes.includes(mode))fail('这个 Agent 不能做这类任务：管不住写入的助手只能思考，不能读写文件夹','bad_agent')
  return found.id
 }
 function create({goal,tasks,chat=null,project=null,source='',agent}){
  for(const t of tasks??[])if(t?.project!=null&&!projectOf(Number(t.project)))fail('项目不存在','not_found')
  const out=db.create({goal:goal||tasks?.[0]?.brief,chat,project,source,tasks:(tasks??[]).map(t=>({...t,agent:known(t?.agent??agent,t?.mode??'write'),candidates:(t?.candidates??[]).map(x=>known(x,null))}))})
  orchestra.pump();return {group:out.group,tasks:out.tasks.map(brief)}
 }
 async function plan({text,project=null,signal}){
  if(typeof text!=='string'||!text.trim()||text.length>16000)fail('请输入 1 至 16000 个字符','bad_args')
  const list=projects().map(({id,name,path})=>({id,name,path})),workers=agents({mode:null})
  const reply=await d.complete({system:plannerSystem({projects:list,agents:workers,project,today:new Date(d.now()).toLocaleDateString('en-CA'),language:langHint(text)}),messages:[{role:'user',content:text}],maxTokens:4000,signal})
  return parsePlanReply(reply,{projects:list,agents:workers})
 }
 const editsOf=t=>{const run=staged(t.chat);return run??fail('这个任务没有等待确认的改动','no_changes')}
 const approvals=()=>[
  ...[...d.commandAsks].map(([run,a])=>({id:'cmd-'+run,kind:'command',chat:a.chat,run,program:a.program,args:a.argv.slice(1)})),
  ...[...d.webAsks].map(([run,a])=>({id:'web-'+run,kind:'web',chat:a.chat,run,query:a.query??''})),
  ...db.list({status:'waiting'}).filter(t=>t.reason==='folder_access').map(t=>({id:'task-'+t.id,kind:'folder',task:t.id,chat:t.chat,title:t.title,path:projectOf(t.project)?.path??''}))]
 function allow(t,ok){
  if(t.reason!=='folder_access')fail('这个任务没有在等文件夹授权','bad_state')
  store.call({op:'decideDir',project:t.project,chat:t.chat,allow:ok})
  if(!ok)return orchestra.stop(t.id)
  const r=orchestra.resume(t.id)
  for(const x of db.list({group:t.group,status:'waiting'}))if(x.reason==='folder_access'&&x.project===t.project)orchestra.resume(x.id)
  return r
 }
 async function handle(a){
  switch(a.op){
   case 'taskAgents':return agents({mode:null,force:true}).map(({ref,...x})=>x)
   case 'taskPlan':return plan(a)
   case 'taskDispatch':{
    const p=await plan(a)
    if(!p.tasks.length)return {question:p.question,tasks:[]}
    // 用户说了只读，计划里的写任务一律降为只看不改。
    const tasks=p.tasks.map(t=>({...t,...(a.agent?{agent:a.agent}:{}),...(a.readOnly===true&&t.mode==='write'?{mode:'read',check:null}:{})}))
    return {...create({goal:a.text,tasks,chat:a.chat??null,project:a.chat!=null?a.project??null:null,source:a.source}),plan:tasks}
   }
   case 'taskCreate':return create(a)
   case 'taskList':return db.list({group:a.group,project:a.project,status:a.status,limit:a.limit}).map(brief)
   case 'taskGroups':return db.groups(a.limit).map(g=>({...g,tasks:db.list({group:g.id}).reverse().map(brief)}))
   case 'taskGet':{
    const t=taskOf(a.id),run=t.status==='running'&&t.chat?store.runs.active(t.chat):null
    return {task:{...t,projectName:nameOf(t.project)},events:db.events(t.id,a.after),run:run?.id??t.run,live:run?d.streamText(run.id):'',activity:run?store.runs.events(run.id).slice(-12):[],group:db.group(t.group)}
   }
   case 'taskPause':return orchestra.pause(taskOf(a.id).id)
   case 'taskStop':return orchestra.stop(taskOf(a.id).id)
   case 'taskResume':{const t=taskOf(a.id);return t.reason==='folder_access'?fail('需要先允许助手访问此目录，或拒绝后在隔离目录运行。','approval_required'):a.auto===true?orchestra.carryOn(t.id):orchestra.resume(t.id)}
   case 'taskRetry':return orchestra.retry(taskOf(a.id).id)
   case 'taskHandoff':{const t=taskOf(a.id);return orchestra.handoff(t.id,known(a.agent,t.mode))}
   case 'taskAllow':return allow(taskOf(a.id),a.allow===true)
   case 'taskDiff':{const t=taskOf(a.id),run=editsOf(t);return {...await d.editsOp({op:'editsDiff',run:run.id,chat:t.chat}),run:run.id,shared:db.list({limit:500}).filter(x=>x.chat===t.chat&&x.id!==t.id&&x.files.length).map(x=>x.id)}}
   case 'taskApply':case 'taskDiscard':{
    const t=taskOf(a.id),run=editsOf(t)
    if(db.running().some(x=>x.chat===t.chat))fail('这份改动还有任务在用，等它结束再处理','bad_state')
    const out=await d.editsOp({op:a.op==='taskApply'?'editsApply':'editsDiscard',run:run.id,chat:t.chat,hash:a.hash})
    // 共用一份副本的前后任务一起有了结论。
    for(const x of db.list({limit:500}))if(x.chat===t.chat&&x.status==='review')db.update(x.id,{status:'done',reason:a.op==='taskApply'?'applied':'discarded'})
    return out
   }
   case 'taskUndo':{
    const t=taskOf(a.id),run=store.runs.withEdits().filter(r=>r.chat===t.chat&&['merged','interrupted'].includes(r.edits.state)).sort((x,y)=>y.id-x.id)[0]
    if(!run)fail('没有可以撤销的改动','no_changes')
    const out=await d.editsOp({op:'editsUndo',run:run.id,chat:t.chat});db.update(t.id,{status:'review',reason:'undone'});return out
   }
   // 分支关系只在这里记一笔，不改对话表；消息前缀的复制沿用原有的 fork。
   case 'sessionFork':{
    const project=a.project??null,all=store.call({op:'chatSnapshot',project,chat:a.chat}).messages.filter(m=>m.role!=='pending'),message=a.message??all.at(-1)?.id
    if(!message)fail('这个对话还没有内容，不能创建分支','no_messages')
    const id=Number(store.call({op:'fork',project,chat:a.chat,message}))
    db.checkpoint({chat:id,project,kind:'fork',data:{from:a.chat,message}});return {chat:id,from:a.chat,message}
   }
   case 'sessionTree':{
    const snap=store.call({op:'state',project:a.project??null,scope:a.project==null?'standalone':'project'}),parent=new Map(db.checkpoints({project:a.project??undefined,limit:500}).filter(c=>c.kind==='fork').map(c=>[c.chat,c.data.from]))
    return snap.chats.map(c=>({id:c.id,title:c.title,updated:c.updated,parent:parent.get(c.id)??null}))
   }
   case 'sessionEdits':{const run=staged(a.chat);return run?{run:run.id,chat:a.chat,files:run.edits.files}:null}
   // 在选定文件夹里跑一次检查：有暂存改动就放进临时副本里跑，规则与模型自己跑命令完全一致。
   case 'sessionCheck':{
    const project=a.project??null,root=rootOf(project,a.chat)
    if(!root)fail('需要先允许助手访问此目录，或拒绝后在隔离目录运行。','approval_required')
    const list=a.argv?[a.argv]:a.all?checksOf(root):[detectCheck(root)].filter(Boolean)
    if(!list.length)fail('这个项目没有写明测试或检查命令','no_check')
    const run=store.runs.start({chat:a.chat,origin:project!=null?'project':'chat',executor:'host',visibility:'boundary_only',policy:'read'}),out=[]
    const shell=d.shellAdapter({root,chat:a.chat,run,emit:(type,data)=>store.runs.event(run,type,data)})
    try{
     if(!shell)fail('命令执行已关闭，请先在设置里打开','commands_off')
     for(const argv of list){
      const cmd=parseCommand(argv),verdict=await shell.approve(cmd,{signal:undefined})
      if(verdict!=='allow'){out.push({command:cmd.join(' '),state:'not_run',text:verdict==='expired'?'approval expired':'not approved'});continue}
      const r=await shell.run(cmd,{timeoutMs:600000});out.push({command:cmd.join(' '),state:r.ok?'passed':'failed',text:r.text})
     }
     return {checks:out,ok:out.every(x=>x.state==='passed')}
    }finally{store.runs.finish(run,{status:'completed'})}
   }
   case 'checkpointCreate':{
    if(a.task!=null)return db.checkpointOf(orchestra.saveCheckpoint(taskOf(a.task),'manual'))
    const snap=store.call({op:'state',project:a.project??null,chat:a.chat,scope:a.project==null?'standalone':'project'})
    if(snap.thread?.id!==a.chat)fail('对话不存在或已切换','not_found')
    const said=snap.messages.filter(m=>!['pending','error'].includes(m.role)),run=store.runs.list(a.chat,1)[0],last=said.at(-1)
    return db.checkpointOf(db.checkpoint({chat:a.chat,project:a.project??null,kind:'manual',data:{goal:said.filter(m=>m.role==='user').slice(-3).map(m=>m.body.slice(0,800)).join('\n---\n'),project:snap.current?{id:snap.current.id,name:snap.current.name,path:snap.current.path}:null,
     decisions:(snap.summary?.summary??'').slice(0,4000),progress:said.filter(m=>m.role!=='user').at(-1)?.body.slice(0,4000)??'',changes:(staged(a.chat)?.edits.files??[]).slice(0,50),next:run?store.runs.todoOf(run.id).filter(x=>x.status!=='completed').map(x=>x.content??x.text??'').filter(Boolean):[],message:last?.id??null,note:String(a.note??'').slice(0,1000)}}))
   }
   case 'checkpointList':return db.checkpoints({task:a.task,chat:a.chat,project:a.project,limit:a.limit}).map(c=>({...c,data:{goal:String(c.data.goal??'').slice(0,160),note:String(c.data.note??'').slice(0,160)}}))
   case 'checkpointGet':{const c=db.checkpointOf(a.id);return c?{...c,text:checkpointText(c)}:fail('没有找到这个检查点','not_found')}
   case 'hostConfigGet':return {concurrency:db.config('concurrency')??defaultConcurrency(),automatic:db.config('concurrency')==null,prefer:db.config('prefer')??[],heavy:db.config('heavy')??defaultHeavy()}
   case 'hostConfigSet':if(!Object.hasOwn(CONFIG,a.key)||!CONFIG[a.key](a.value))fail('这个设置的值无效','bad_args');db.setConfig(a.key,a.key==='prefer'?a.value.map(x=>known(x,null)):a.value);orchestra.pump();return handle({op:'hostConfigGet'})
   case 'approvals':return approvals()
   case 'approvalDecide':{
    const [,kind,n]=/^(cmd|web|task)-(\d+)$/.exec(String(a.id))??[],id=Number(n)
    if(kind==='task')return allow(taskOf(id),a.allow===true)
    const ask=(kind==='cmd'?d.commandAsks:d.webAsks).get(id)
    if(!kind||!ask)fail('没有等待批准的这一项，可能已经过期','not_found')
    ask.settle(a.allow===true?a.always===true&&kind==='cmd'?'allow_always':'allow':'deny');return {ok:true}
   }
  }
 }
 const defaultHeavy=()=>Math.max(1,Math.floor(defaultConcurrency()/2))
 return {handle,orchestra,db,create,plan,agents,projects,heavyLimit:()=>db.config('heavy')??defaultHeavy(),lease:role=>db.lease(role),
  close(){const busy=orchestra.busy(),done=orchestra.close();return {done,busy,end(){db.close()}}}}
}
/** 高占用的本机命令（测试、编译）排队执行；等待期间可取消。 */
export function createGate(limit){
 let used=0;const queue=[]
 const next=()=>{while(queue.length&&used<limit()){used++;queue.shift()()}}
 return async(signal,work)=>{
  await new Promise((resolve,reject)=>{
   const go=()=>{signal?.removeEventListener('abort',drop);resolve()},drop=()=>{const i=queue.indexOf(go);if(i>=0){queue.splice(i,1);reject(Object.assign(Error('Canceled'),{name:'AbortError'}))}}
   if(signal?.aborted)return reject(Object.assign(Error('Canceled'),{name:'AbortError'}))
   signal?.addEventListener('abort',drop,{once:true});queue.push(go);next()
  })
  try{return await work()}finally{used--;next()}
 }
}
