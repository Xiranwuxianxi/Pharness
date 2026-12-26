import {gateway} from './gateway.mjs'
import {learning} from './learning.mjs'
import {assembleContext,buildSummaryMessages,normalizeSummary} from './context.mjs'
import {parseSchedule,nextRun,describeSchedule} from './schedule.mjs'
import {optimizePrompt} from './prompt-optimizer.mjs'
import {webSearch} from './websearch.mjs'
import {openStore,storagePath,secretBox,memoryBox} from './store.mjs'
import {ask,discover} from './cast.mjs'
import {desktop} from './desktop.mjs'
import {createUpdater} from './updater.mjs'
import {BACKUP_TABLES,BACKUP_MAX_FILES,BACKUP_FILE_MAX_BYTES,BACKUP_MAX_BYTES,buildBackup,parseBackup,analyzeConflicts,backupFileName,normalizeBackupPath} from './backup.mjs'
import {existsSync,lstatSync,readdirSync,readFileSync,mkdirSync,writeFileSync,renameSync,rmSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {resolve,dirname,join,relative,isAbsolute,parse,sep,extname} from 'node:path'

const emptyBackupTables=tables=>['projects','chats','messages','tasks','kb_items','model_connections','model_entries'].every(t=>!tables[t].length)
function plainDecisions(value){
 if(value===null||typeof value!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(value)))return {}
 return Object.fromEntries(Object.entries(value).filter(([,v])=>['overwrite','keep','skip'].includes(v)))
}
function fileStat(path){
 try{return lstatSync(path)}catch(e){if(e.code==='ENOENT')return null;throw e}
}
// Check every component, including the root itself, without following directory links.
function backupDirectory(path,create=false){
 const absolute=resolve(path),root=parse(absolute).root
 let current=root
 for(const part of relative(root,absolute).split(sep).filter(Boolean)){
   current=join(current,part)
   let stat=fileStat(current)
   if(!stat&&create){mkdirSync(current,{recursive:true,mode:0o700});stat=lstatSync(current)}
   if(!stat||stat.isSymbolicLink()||!stat.isDirectory())return false
 }
 return true
}
function collectBackupFiles(roots,contents=true){
 const files=[]
 function add(path,disk,stat){
   if(stat.isSymbolicLink()||!stat.isFile())return
   if(files.length>=BACKUP_MAX_FILES)throw Error('导出文件过多')
   path=normalizeBackupPath(path)
   if(!contents){files.push(path);return}
   if(stat.size>BACKUP_FILE_MAX_BYTES)throw Error('导出文件过大')
   const bytes=readFileSync(disk)
   if(bytes.length>BACKUP_FILE_MAX_BYTES)throw Error('导出文件过大')
   const encoding=['.md','.txt','.json'].includes(extname(path).toLowerCase())?'utf8':'base64'
   files.push({path,encoding,content:bytes.toString(encoding)})
 }
 function notes(dir,path){
   for(const name of readdirSync(dir).sort()){
     const disk=join(dir,name),stat=lstatSync(disk)
     if(stat.isSymbolicLink())continue
     if(stat.isDirectory())notes(disk,path+'/'+name)
     else add(path+'/'+name,disk,stat)
   }
 }
 if(roots.notes&&backupDirectory(join(roots.notes,'Pharness')))notes(join(roots.notes,'Pharness'),'notes/Pharness')
 for(const folder of ['00_protocol','10_user','30_tasks/active']){
   if(!roots.memory)break
   const dir=join(roots.memory,folder)
   if(!backupDirectory(dir))continue
   for(const name of readdirSync(dir).sort())if(name.endsWith('.md'))add('memory/'+folder+'/'+name,join(dir,name),lstatSync(join(dir,name)))
 }
 return files
}
function validateTransferFiles(files){
 for(const {path} of files)if(!/^notes\/Pharness\/.+/.test(path)&&!/^memory\/(?:00_protocol|10_user|30_tasks\/active)\/[^/]+\.md$/.test(path))
   throw Error('导出包文件路径无效')
}
function writeBackupFiles(files,roots,dataDir,decisions){
 const result={written:0,overwritten:0,skipped:0},warnings=new Set()
 const usable=path=>{try{return path&&fileStat(path)?.isDirectory()}catch{return false}}
 const targets={}
 for(const kind of ['notes','memory']){
   targets[kind]=usable(roots[kind])?roots[kind]:usable(join(dataDir,kind))?join(dataDir,kind):''
   if(!targets[kind]&&files.some(f=>f.path.startsWith(kind+'/')))warnings.add(kind==='notes'?'笔记目录不可用，已跳过笔记文件':'共享记忆目录不可用，已跳过记忆文件')
 }
 for(const file of files){
   const [kind,...parts]=file.path.split('/'),root=targets[kind]
   if(!root){result.skipped++;continue}
   let temporary
   try{
     const target=resolve(root,...parts),rel=relative(resolve(root),target)
     if(rel.startsWith('..')||isAbsolute(rel)||!backupDirectory(dirname(target),true)){
       warnings.add('文件目标目录不安全，已跳过');result.skipped++;continue
     }
     const old=fileStat(target)
     if(old&&(old.isSymbolicLink()||!old.isFile())){
       warnings.add('文件目标不安全，已跳过');result.skipped++;continue
     }
     if(old&&decisions['file:'+file.path]!=='overwrite'){result.skipped++;continue}
     const bytes=Buffer.from(file.content,file.encoding)
     if(old){
       temporary=join(dirname(target),'.pharness-import-'+randomUUID())
       writeFileSync(temporary,bytes,{mode:0o600,flag:'wx'})
       if(!backupDirectory(dirname(target))||fileStat(target)?.isSymbolicLink())throw Error('文件目标不安全，已跳过')
       renameSync(temporary,target);temporary=undefined;result.overwritten++
     }else{writeFileSync(target,bytes,{mode:0o600,flag:'wx'});result.written++}
   }catch{warnings.add('文件写入失败，已跳过');result.skipped++}
   finally{if(temporary)try{rmSync(temporary)}catch{}}
 }
 return {files:result,warnings:[...warnings]}
}

async function pick(){
 const [cmd,args]=process.platform==='win32'?['powershell.exe',['-NoProfile','-STA','-Command',
   '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.FolderBrowserDialog; $f.ShowNewFolderButton=$false; if($f.ShowDialog() -eq "OK"){ [Console]::Write($f.SelectedPath) }']]
   :process.platform==='darwin'?['osascript',['-e','POSIX path of (choose folder)']]:['zenity',['--file-selection','--directory']]
 try{return (await promisify(execFile)(cmd,args,{windowsHide:true,timeout:120000})).stdout.trim()}
 catch(e){if(e.code===1)return '';throw Error('无法启动系统目录选择器，请直接粘贴完整路径')}
}
// Do not save raw CLI stderr: it may include paths, prompts or credentials.
function failure(e){
 const msg=String(e?.message??'')
 if(/EPERM|EACCES|permission denied|拒绝访问|权限/i.test(msg))return '助手没有访问所需文件的权限。'
 if(/401|403|authenticat|登录|API key|OAuth/i.test(msg))return '助手身份验证失败，请检查登录状态或密钥。'
 if(/timeout|timed out|超时/i.test(msg))return '等待助手回复超时。'
 if(/network|ECONN|ENOTFOUND|网络/i.test(msg))return '无法连接助手服务，请检查网络。'
 if(/重新扫描|ENOENT|未发现/i.test(msg))return '未找到指定助手，请重新扫描。'
 return '助手未返回有效结果，请检查本机助手状态。'
}
export function service(initial,file=storagePath(),options={}){
 const store=openStore(file,initial)
 const dataDir=dirname(file===':memory:'?storagePath():file)
 // 启动时不联网、不解密：连接与模型直接从 SQLite 读取，Key 在首次调用时才解密。
 const secrets=options.secrets||(file===':memory:'?memoryBox():secretBox({dir:join(dirname(file),'model-keys')}))
 const models=gateway(options.fetch,{catalog:store.models,secrets})
 // 提示词优化：默认走模型网关的 complete 与 Bing RSS 搜索，测试可注入替换。
 const promptComplete=options.promptComplete||(async args=>(await models.complete(args)).text)
 const promptSearch=options.webSearch||webSearch
 const request=async (id,text,image,dir,meta={})=>{
   if(id!=='api-auto')return (options.ask||ask)(id,text,image,dir,meta)
   if(image)throw Error('自动路由目前只处理文字')
   return (await models.answer(text)).text
 }
 const library=learning(file,initial,request,options)
 const desktopApi=options.desktop||desktop(store,{dataDir:dirname(file===':memory:'?storagePath():file),...options.desktopOptions})
 // 只有 Rust 宿主会传 --desktop；浏览器版 server.mjs 不传，更新器固定 supported:false 且不联网。
 const desktopHost=options.desktopHost??process.argv.includes('--desktop')
 const updater=options.updater||createUpdater({dataDir:dirname(file===':memory:'?storagePath():file),desktopHost,
   busy:()=>store.call({op:'pendingCount'})>0||(desktopApi.pendingCount?.()??0)>0,...options.updaterOptions})
 let closed=false
 const now=()=>typeof options.botClock==='function'?options.botClock():Date.now()
 const botCooldownMs=Number.isFinite(options.botCooldownMs)?options.botCooldownMs:60_000
 const botDailyLimit=Number.isFinite(options.botDailyLimit)?options.botDailyLimit:200
 const running=new Set()
 let ticking=false,botTimer,botImmediate
 async function backupExport(includeKeys=false,now=Date.now()){
   const data=structuredClone(store.exportTables())
   for(const row of data.model_connections){
     try{row.secret=includeKeys&&row.secret?await secrets.open(row.secret):''}catch{row.secret=''}
   }
   if(!includeKeys)for(const row of data.bot_channels)row.secret=''
   const files=backupFiles(true)
   const pkg=buildBackup({data,files,includeKeys,appVersion:options.appVersion??'',schemaVersion:4,now})
   const text=JSON.stringify(pkg,null,2)
   if(Buffer.byteLength(text,'utf8')>BACKUP_MAX_BYTES)throw Error('导出包过大')
   return {filename:backupFileName(now),text}
 }
 function backupAnalysis(backup){
   const tables=store.exportTables()
   const current={projects:tables.projects,chats:tables.chats,connections:tables.model_connections,entries:tables.model_entries,
     files:backupFiles(false)}
   return {...analyzeConflicts({backup,current,exists:p=>existsSync(p)}),empty:emptyBackupTables(tables)}
 }
 function backupFiles(contents){
   try{return collectBackupFiles(store.backupRoots(),contents)}
   catch(e){
     if(['导出文件过多','导出文件过大','导出包文件路径无效'].includes(e.message))throw e
     throw Error('无法读取备份文件')
   }
 }
 async function backupApply(a){
   const backup=parseBackup(String(a.text??''))
   validateTransferFiles(backup.files)
   const decisions=plainDecisions(a.decisions)
   const {missingPaths}=backupAnalysis(backup)
   const before=await backupExport(false)
   let preImportBackup
   try{
     const dir=resolve(dataDir,'backups')
     if(!backupDirectory(dir,true))throw Error('无法创建导入前备份')
     const name=before.filename.replace('Pharness-backup-','pre-import-').slice(0,-5)
     for(let i=0;i<1000;i++){
       const path=join(dir,name+(i?'-'+i:'')+'.json')
       try{writeFileSync(path,before.text,{mode:0o600,flag:'wx'});preImportBackup=path;break}
       catch(e){if(e.code!=='EEXIST')throw e}
     }
     if(!preImportBackup)throw Error('无法创建导入前备份')
   }catch{throw Error('无法创建导入前备份')}
   // Secret storage may be asynchronous; it must finish before the SQLite transaction.
   const sealed=[]
   let result
   try{
     for(const row of backup.data.model_connections){
       if(backup.options.includeKeys&&row.secret){row.secret=await secrets.seal(row.secret);sealed.push(row.secret)}
       else row.secret=''
     }
     if(!backup.options.includeKeys)for(const row of backup.data.bot_channels)row.secret=''
     result=store.importTables({data:backup.data,decisions})
   }catch(e){
     for(const ref of sealed)try{await secrets.remove(ref)}catch{}
     throw e
   }
   // Remove newly sealed keys that were skipped by conflict decisions.
   const used=new Set(store.exportTables().model_connections.map(r=>r.secret))
   for(const ref of sealed)if(!used.has(ref))try{await secrets.remove(ref)}catch{}
   return {preImportBackup,...result,missingPaths,...writeBackupFiles(backup.files,store.backupRoots(),dataDir,decisions)}
 }
 async function executeTurn(id,{project,chat,agent,text},dir,instructions){
   const snap=store.call({op:'state',project,chat,scope:project==null?'standalone':'project'})
   if(snap.thread?.id!==chat)throw Error('对话已切换')
   const at=snap.messages.findIndex(m=>m.id===id)
   if(at<1)throw Error('会话已变更')
   // 上下文只包含当前用户提问之前的消息；pending/error 不进入上下文。
   const limits=snap.settings.context
   const context=assembleContext({summary:snap.summary?.summary||'',
     messages:snap.messages.slice(0,at-1).filter(m=>m.role!=='pending'&&m.role!=='error'),
     budget:limits.budget,maxMessages:limits.maxMessages})
   let role=agent,reply
   if(agent==='api-auto'){
     const result=await models.answer(text,[],{context,...(instructions===undefined?{}:{instructions})})
     role=result.model;reply=result.text
   }else reply=await request(agent,text,'',dir,{chat,project,context:instructions===undefined?context:{...context,instructions}})
   if(typeof reply!=='string'||!reply.trim())throw Error('empty')
   return {role,reply}
 }
 async function dispatch(id,{project,chat,agent,text},dir){
   if(closed)return
   let role=agent,reply
   try{
     const result=await executeTurn(id,{project,chat,agent,text},dir)
     role=result.role;reply=result.reply
   }catch(e){role='error';reply=e?.safe?e.message:failure(e)}
   if(!closed)store.finish(project,chat,id,role,reply)
 }
 const oneLine=(text,max)=>{
   const line=String(text??'').replace(/\s+/g,' ').trim()
   return line.length>max?line.slice(0,max-1)+'…':line
 }
 function scheduleDescription(row){
   try{return describeSchedule(parseSchedule(row.rule,{timezone:row.timezone||undefined}),store.bots.language())}catch{return ''}
 }
 function scheduleState(row){
   return {id:row.id,bot:row.bot,label:row.label,rule:row.rule,timezone:row.timezone,enabled:!!row.enabled,
     nextAt:row.next_at,lastAt:row.last_at,created:row.created,description:scheduleDescription(row)}
 }
 function validateSchedule(row){
   const bad='定时规则或时区无效，请检查后重试'
   if(typeof row.label!=='string'||row.label.trim().length>80||typeof row.rule!=='string'||!row.rule.trim()||row.rule.length>256||
     typeof row.timezone!=='string'||row.timezone.trim().length>64)throw Error(bad)
   const label=row.label.trim(),rule=row.rule.trim(),timezone=row.timezone.trim()
   let parsed
   try{parsed=parseSchedule(rule,{timezone:timezone||undefined})}catch{throw Error(bad)}
   return {label,rule,timezone,parsed,enabled:!!row.enabled}
 }
 function scheduleNext(parsed,timezone,enabled){
   if(!enabled)return null
   let next
   try{next=nextRun(parsed,now(),{timezone:timezone||undefined})}catch{throw Error('定时规则或时区无效，请检查后重试')}
   if(next==null)throw Error('一次性时间已过')
   return next
 }
 async function executeBot(botId,runId,row){
   let pendingId
   try{
     if(closed)return
     const bot=store.bots.get(botId),agent=bot.model||'api-auto'
     let dir=''
     if(agent!=='api-auto'&&agent!=='pi-direct'){
       const access=store.access(null,botId)
       if(access.mode==='ask'&&access.dir&&access.decision==='none'){
         store.bots.finishRun(runId,{status:'failed',ended:now(),error:'Bot 需要先允许访问工作目录，或改用 API 模型',summary:''})
         return
       }
       dir=access.decision==='allow'?access.dir:''
     }
     const trigger=row?'（定时运行：'+(row.label||scheduleDescription(row)||row.rule)+'）':'（手动运行）'
     try{pendingId=store.begin({project:null,chat:botId,agent,text:trigger})}
     catch(e){
       const pending=e?.message==='这个对话已有助手正在回复，请稍候'
       const archived=e?.message==='请先恢复已归档的对话'
       store.bots.finishRun(runId,{status:pending||archived?'skipped':'failed',ended:now(),
         error:pending?'对话正在回复中，已跳过本次运行':publicError(e),summary:''})
       return
     }
     const instructions=bot.instructions.trim().slice(0,8000)
     const {role,reply}=await executeTurn(pendingId,{project:null,chat:botId,agent,text:trigger},dir,instructions)
     if(!closed){
       store.finish(null,botId,pendingId,role,reply)
       store.bots.finishRun(runId,{status:'done',ended:now(),error:'',summary:oneLine(reply,300)})
     }
   }catch(e){
     const msg=publicError(Error(e?.safe?e.message:e?.message==='Bot 不存在'?e.message:failure(e)))
     if(!closed){
       try{if(pendingId!=null)store.finish(null,botId,pendingId,'error',msg)}catch{}
       try{store.bots.finishRun(runId,{status:'failed',ended:now(),error:oneLine(msg,500),summary:''})}catch{}
     }
   }finally{running.delete(botId)}
 }
 function startBot(bot,kind,row=null,started=now()){
   const {id}=store.bots.startRun({bot,schedule:row?.id??null,kind,started})
   running.add(bot)
   setImmediate(()=>executeBot(bot,id,row).catch(()=>{}))
   return id
 }
 async function runDue(){
   const result={started:[],skipped:[]}
   if(closed||ticking)return result
   ticking=true
   try{
     for(const row of store.bots.due(now())){
       try{
         const nowMs=now()
         let next=null
         try{next=nextRun(parseSchedule(row.rule,{timezone:row.timezone||undefined}),nowMs,{timezone:row.timezone||undefined})}catch{}
         store.bots.setScheduleNext(row.id,{nextAt:next,lastAt:nowMs,...(next===null?{enabled:false}:{})})
         let error=''
         if(running.has(row.bot))error='上一次运行尚未结束'
         else if((store.bots.lastScheduledRun(row.bot)?.started??-Infinity)>nowMs-botCooldownMs)error='冷却时间内，已跳过本次运行'
         else if(store.bots.runsSince(row.bot,nowMs-24*3600*1000)>=botDailyLimit)error='已达到每日运行上限，已跳过本次运行'
         if(error){
           const {id}=store.bots.recordRun({bot:row.bot,schedule:row.id,kind:'schedule',status:'skipped',started:nowMs,ended:nowMs,error})
           result.skipped.push(id)
         }else result.started.push(startBot(row.bot,'schedule',row,nowMs))
       }catch{}
     }
   }catch{}finally{ticking=false}
   return result
 }
 if(options.botAuto!==false){
   botImmediate=setImmediate(()=>runDue().catch(()=>{}))
   botTimer=setInterval(()=>runDue().catch(()=>{}),Number.isFinite(options.botInterval)?options.botInterval:15000)
   botTimer.unref()
 }
 return {close(){
   closed=true
   clearInterval(botTimer);clearImmediate(botImmediate)
   updater.close()
   // 桌面模块在返回前已同步取消待确认、写完审计并清理 IPC 文件；返回的 Promise 只等端口释放。
   const done=desktopApi.close()
   library.close();store.close()
   return done
 },startIpc:()=>desktopApi.startIpc(),callDesktop:(chat,op,args)=>desktopApi.call(chat,op,args),async handle(a){
   if(/^kb|^memory/.test(a.op))return library.handle(a)
   if(a.op==='pick')return pick()
   if(a.op==='updateStatus')return updater.status()
   if(a.op==='updateCheck')return updater.check({manual:true})
    // 「立即更新」：用户明确选择更新，即使自动更新关闭也下载并标记退出时安装。
    if(a.op==='updateNow')return updater.check({manual:true,install:true})
   if(a.op==='updateDismiss')return updater.dismiss()
   if(a.op==='updateSetEnabled')return updater.setEnabled(a.enabled===true)
   // Rust 在退出时请求；appBundle 只在 macOS 有值，用于定位要替换的 .app。
   if(a.op==='updateExit')return {install:updater.exitPlan({appBundle:typeof a.appBundle==='string'?a.appBundle:null})}
   if(a.op==='modelInfo')return models.info()
   if(a.op==='modelConnect')return models.connect(a)
   if(a.op==='modelTest')return models.test(a)
   if(a.op==='modelRefresh')return models.refresh(a)
   if(a.op==='modelAdd')return models.add(a)
   if(a.op==='modelUpdate')return models.update(a)
   if(a.op==='modelRemove')return models.remove(a)
   if(a.op==='modelDisconnect')return models.disconnect(a)
   if(a.op==='agents'){
     const result=await discover()
     const list=result.agents.slice()
     if(models.info().count)list.unshift({id:'api-auto',label:'自动路由',mode:'API'})
     return {...result,agents:list}
   }
   if(a.op==='ask'){
     // 先校验目录权限再写入消息，未授权时不留下任何记录。
     // api-auto 与 pi-direct 不使用本机目录，无需授权。
     let dir=''
     if(a.agent!=='api-auto'&&a.agent!=='pi-direct'){
       const access=store.access(a.project,a.chat)
       if(access.mode==='ask'&&access.dir&&access.decision==='none')throw Error('需要先允许助手访问此目录，或拒绝后在隔离目录运行。')
       if(access.decision==='allow')dir=access.dir
     }
     const id=store.begin(a)
     const job={...a}
     setImmediate(()=>dispatch(id,job,dir).catch(()=>console.error('助手消息保存失败，请检查本地数据库。')))
     return {pending:true}
   }
   // 只编辑提示词：不写对话历史、不创建 pending、不派发本机助手；草稿替换由前端走现有 draft op。
   if(a.op==='optimizePrompt')return optimizePrompt({text:a.text,context:a.context,answers:a.answers,mode:a.mode},{complete:promptComplete,search:promptSearch})
   if(a.op==='compressSummary'){
     const chat=a.chat,project=a.project??null
     if(!Number.isSafeInteger(chat)||chat<1)throw Error('对话不存在或已切换')
     const scope=a.scope==='standalone'||project==null?'standalone':'project'
     const snap=store.call({op:'state',project,chat,scope})
     if(snap.thread?.id!==chat)throw Error('对话不存在或已切换')
     const prior=snap.messages.filter(m=>m.role==='user'||m.role==='assistant')
     if(!prior.length)throw Error('当前对话没有可压缩的消息')
     const budget=snap.settings?.context?.budget
     const built=buildSummaryMessages({
       summary:snap.summary?.summary||'',
       messages:prior.map(({role,body,created})=>({role,body,created})),
       ...(budget===undefined?{}:{budget}),
       lang:snap.settings?.lang==='en'?'en':'zh'
     })
     const text=await promptComplete({system:built[0].content,messages:built.slice(1),maxTokens:2048})
     const summary=normalizeSummary(text,100000)
     if(!summary)throw Error('摘要生成失败，请稍后重试')
     return {summary}
   }
   // 只有 desktop 开头的命令在这里等待：其余存储操作必须保持同步，才能按到达顺序执行。
   if(String(a.op).startsWith('desktop')){
     const handled=await desktopApi.handle(a)
     if(handled!==undefined)return handled
     // 资料夹的真实值只在服务端内部使用，不经前端 RPC 返回。
     if(a.op==='desktopProfileValues')throw Error('未知命令')
   }
   if(a.op==='backupExport')return backupExport(a.includeKeys===true)
   if(a.op==='backupPreview'){
     const backup=parseBackup(String(a.text??''))
     return {summary:{tables:Object.fromEntries(BACKUP_TABLES.map(t=>[t,backup.data[t].length])),files:backup.files.length,
       includeKeys:backup.options.includeKeys,exportedAt:backup.exportedAt,appVersion:backup.appVersion},...backupAnalysis(backup)}
   }
   if(a.op==='backupApply')return backupApply(a)
   if(a.op==='botState')return {bots:store.bots.list().map(bot=>({...bot,paused:!!bot.paused,running:running.has(bot.id),
     schedules:store.bots.listSchedules(bot.id).map(scheduleState),lastRun:store.bots.lastRun(bot.id)}))}
   if(a.op==='botCreate')return store.bots.create({name:a.name,instructions:typeof a.instructions==='string'?a.instructions:'',model:a.model,workdir:a.workdir,avatar:a.avatar})
   if(a.op==='botUpdate'){
     const patch=Object.fromEntries(['name','instructions','model','workdir','avatar'].filter(k=>Object.hasOwn(a,k)).map(k=>[k,a[k]]))
     return store.bots.update(a.id,patch)
   }
   if(a.op==='botDelete'){
     const bot=store.bots.get(a.id)
     if(running.has(bot.id))throw Error('Bot 正在运行，请稍候')
     store.bots.remove(bot.id);return {}
   }
   if(a.op==='botPause')return store.bots.setPaused(a.id,a.paused)
   if(a.op==='botScheduleAdd'){
     store.bots.get(a.bot)
     const row=validateSchedule({label:a.label===undefined?'':a.label,rule:a.rule,timezone:a.timezone===undefined?'':a.timezone,enabled:a.enabled!==false})
     const nextAt=scheduleNext(row.parsed,row.timezone,row.enabled)
     const {id}=store.bots.addSchedule({bot:a.bot,label:row.label,rule:row.rule,timezone:row.timezone,enabled:row.enabled,nextAt,created:now()})
     return {id,schedule:scheduleState(store.bots.schedule(id))}
   }
   if(a.op==='botScheduleUpdate'){
     const old=store.bots.schedule(a.id)
     if(!old)throw Error('定时规则不存在')
     const patch=Object.fromEntries(['label','rule','timezone','enabled'].filter(k=>Object.hasOwn(a,k)).map(k=>[k,a[k]]))
     if(Object.hasOwn(patch,'enabled'))patch.enabled=a.enabled!==false
     const row=validateSchedule({...old,...patch})
     const changed=row.rule!==old.rule||row.timezone!==old.timezone||row.enabled!==!!old.enabled
     store.bots.updateSchedule(old.id,{label:row.label,rule:row.rule,timezone:row.timezone,enabled:row.enabled,
       ...(changed?{next_at:scheduleNext(row.parsed,row.timezone,row.enabled)}:{})})
     return {schedule:scheduleState(store.bots.schedule(old.id))}
   }
   if(a.op==='botScheduleRemove'){store.bots.removeSchedule(a.id);return {}}
   if(a.op==='botRunNow'){
     const bot=store.bots.get(a.bot)
     if(running.has(bot.id))throw Error('Bot 正在运行，请稍候')
     return {run:startBot(bot.id,'manual')}
   }
   if(a.op==='botRuns')return {runs:store.bots.runs(a.bot,a.limit)}
   if(a.op==='botTick')return runDue()
   return store.call(a)
 }}
}
// Line-delimited JSON for the desktop host. Requests run concurrently and replies may arrive out of order.
// {"id":1,"msg":{...}} is answered with the same id. A bare {"op":...} keeps the earlier reply shape.
// This lives here because the desktop bundle lists every script by name in tauri.conf.json.
const failures={ENOENT:'找不到指定的文件或目录',ENOTDIR:'请选择有效的文件夹',EACCES:'没有访问所需文件的权限',EPERM:'没有访问所需文件的权限',
 ERR_INVALID_URL:'地址格式不正确',ERR_SQLITE_ERROR:'本地数据库操作失败，请重试'}
// Pass on messages written for the user. Runtime errors may embed paths, credentials or CLI output.
export function publicError(e){
 const msg=String(e?.message??'')
 // Checked first because an abort error also has a numeric code.
 if(e?.name==='TimeoutError'||e?.name==='AbortError')return '等待服务响应超时，请重试'
 if(e?.code)return Object.hasOwn(failures,e.code)?failures[e.code]:'操作未完成，请重试'
 if(msg==='fetch failed')return '无法连接服务，请检查地址和网络'
 const internal=/[\r\n]|(?<![a-z])[a-z]:[\\/]|\\\\|\/(users|home|root|tmp|var|private|opt|etc|mnt)\/|\bsk-[\w-]{8,}|bearer\s+\S/i
 return /\p{Script=Han}/u.test(msg)&&msg.length<=300&&!internal.test(msg)?msg:'操作未完成，请重试'
}
// node:readline also splits on U+2028 and U+2029, which JSON leaves unescaped inside strings.
async function* lines(input){
 input.setEncoding('utf8')
 let rest=''
 for await(const chunk of input){
   let from=0,end
   while((end=chunk.indexOf('\n',from))>=0){yield rest+chunk.slice(from,end);rest='';from=end+1}
   rest+=chunk.slice(from)
 }
 if(rest)yield rest
}
// Repeats of these must not overlap: a late connect would undo a disconnect, and two pickers would open at once.
const lanes={modelConnect:'model',modelTest:'model',modelDisconnect:'model',agents:'agents',pick:'pick',backupExport:'backup',backupPreview:'backup',backupApply:'backup'}
export async function serve(api,input,output){
 const active=new Set(),tails=new Map()
 function run(msg){
   const lane=Object.hasOwn(lanes,msg.op)?lanes[msg.op]:null
   if(!lane)return api.handle(msg)
   const before=tails.get(lane)
   const job=before?before.then(()=>api.handle(msg)):Promise.resolve(api.handle(msg))
   const tail=job.then(()=>{},()=>{}).then(()=>{if(tails.get(lane)===tail)tails.delete(lane)})
   tails.set(lane,tail)
   return job
 }
 async function answer(line){
   const head={}
   let reply
   try{
     let msg
     try{msg=JSON.parse(line)}catch{throw Error('请求格式无效')}
     if(msg&&typeof msg==='object'&&Object.hasOwn(msg,'msg')&&!Object.hasOwn(msg,'op')){
       head.id=Number.isSafeInteger(msg.id)||typeof msg.id==='string'?msg.id:null
       if(head.id===null)throw Error('请求格式无效')
       msg=msg.msg
     }
     if(typeof msg?.op!=='string')throw Error('请求格式无效')
     // No await before this call, so synchronous storage operations keep their arrival order.
     reply=JSON.stringify({...head,result:await run(msg)??null})
   }catch(e){reply=JSON.stringify({...head,error:publicError(e)})}
   // One write per reply keeps lines whole. The callback also fires when the host has gone away.
   await new Promise(done=>output.write(reply+'\n',()=>done()))
 }
 output.on('error',()=>{})
 try{
   for await(const line of lines(input)){
     const job=answer(line)
     active.add(job)
     job.then(()=>active.delete(job))
   }
 }finally{
   await Promise.all(active)
   await api.close()
 }
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 // --desktop 是宿主标记，不是数据路径；其余位置参数保持原有含义。
 const api=service(process.argv.slice(2).filter(x=>x!=='--desktop')[0])
 // 桌面 MCP 的本机入口只由桌面版启动；启动失败不影响其他功能。
 try{await api.startIpc()}catch{}
 await serve(api,process.stdin,process.stdout)
}
