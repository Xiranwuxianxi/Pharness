import {gateway} from './gateway.mjs'
import {learning} from './learning.mjs'
import {assembleContext,buildSummaryMessages,normalizeSummary} from './context.mjs'
import {optimizePrompt} from './prompt-optimizer.mjs'
import {webSearch} from './websearch.mjs'
import {openStore,storagePath,secretBox,memoryBox} from './store.mjs'
import {ask,discover} from './cast.mjs'
import {desktop} from './desktop.mjs'
import {createUpdater} from './updater.mjs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {resolve,dirname,join} from 'node:path'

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
 async function dispatch(id,{project,chat,agent,text},dir){
   if(closed)return
   let role=agent,reply
   try{
     const snap=store.call({op:'state',project,chat,scope:project==null?'standalone':'project'})
     if(snap.thread?.id!==chat)throw Error('对话已切换')
     const at=snap.messages.findIndex(m=>m.id===id)
     if(at<1)throw Error('会话已变更')
     // 上下文只包含当前用户提问之前的消息；pending/error 不进入上下文。
     const limits=snap.settings.context
     const context=assembleContext({summary:snap.summary?.summary||'',
       messages:snap.messages.slice(0,at-1).filter(m=>m.role!=='pending'&&m.role!=='error'),
       budget:limits.budget,maxMessages:limits.maxMessages})
     if(agent==='api-auto'){
       const result=await models.answer(text,[],{context})
       role=result.model;reply=result.text
     }else reply=await request(agent,text,'',dir,{chat,project,context})
     if(typeof reply!=='string'||!reply.trim())throw Error('empty')
   }catch(e){role='error';reply=e?.safe?e.message:failure(e)}
   if(!closed)store.finish(project,chat,id,role,reply)
 }
 return {close(){
   closed=true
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
   if(a.op==='updateDismiss')return updater.dismiss()
   if(a.op==='updateSetEnabled')return updater.setEnabled(a.enabled===true)
   // Rust 在退出时请求；appBundle 只在 macOS 有值，用于定位要替换的 .app。
   if(a.op==='updateExit')return {install:updater.exitPlan({appBundle:typeof a.appBundle==='string'?a.appBundle:null})}
   if(a.op==='modelInfo')return models.info()
   if(a.op==='modelConnect')return models.connect(a)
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
const lanes={modelConnect:'model',modelDisconnect:'model',agents:'agents',pick:'pick'}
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
