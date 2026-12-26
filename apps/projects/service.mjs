import {gateway} from './gateway.mjs'
import {learning} from './learning.mjs'
import {openStore,storagePath,secretBox,memoryBox} from './store.mjs'
import {ask,discover} from './cast.mjs'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createInterface} from 'node:readline'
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
 const request=async (id,text,image)=>{
   if(id!=='api-auto')return (options.ask||ask)(id,text,image)
   if(image)throw Error('自动路由目前只处理文字')
   return (await models.answer(text)).text
 }
 const library=learning(file,initial,request,options)
 let closed=false
 async function dispatch(id,{project,chat,agent,text}){
   if(closed)return
   let role=agent,reply
   try{
     if(agent==='api-auto'){
       const snap=store.call({op:'state',project,chat})
       if(snap.thread?.id!==chat)throw Error('对话已切换')
       const at=snap.messages.findIndex(m=>m.id===id)
       if(at<1)throw Error('会话已变更')
       const result=await models.answer(text,snap.messages.slice(0,at-1))
       role=result.model;reply=result.text
     }else reply=await request(agent,text)
     if(typeof reply!=='string'||!reply.trim())throw Error('empty')
   }catch(e){role='error';reply=e?.safe?e.message:failure(e)}
   if(!closed)store.finish(project,chat,id,role,reply)
 }
 return {close(){closed=true;library.close();store.close()},async handle(a){
   if(/^kb|^memory/.test(a.op))return library.handle(a)
   if(a.op==='pick')return pick()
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
     const id=store.begin(a)
     const job={...a}
     setImmediate(()=>dispatch(id,job).catch(()=>console.error('助手消息保存失败，请检查本地数据库。')))
     return {pending:true}
   }
   return store.call(a)
 }}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 const api=service(process.argv[2])
 const reader=createInterface({input:process.stdin,crlfDelay:Infinity})
 for await(const line of reader){
   try{const result=await api.handle(JSON.parse(line));console.log(JSON.stringify({result:result??null}))}
   catch(e){console.log(JSON.stringify({error:e.message}))}
 }
 api.close()
}
