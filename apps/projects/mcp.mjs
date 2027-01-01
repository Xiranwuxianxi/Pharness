// MCP（Model Context Protocol）客户端：只支持 stdio 传输，只实现 initialize / tools/list / tools/call。
// 服务器由用户在设置里显式配置，Pharness 不自动安装、不自动启动任何服务器；
// 环境变量只带安全白名单加用户为该服务器显式配置的项，Pharness 自己的密钥不会传出去。
import {spawn as spawnChild} from 'node:child_process'
import {existsSync,statSync} from 'node:fs'
import {isAbsolute,join} from 'node:path'
import {commandEnv,spawnArgv} from './harness/shell.mjs'

export const MCP_PROTOCOL='2024-11-05'
export const MCP_TEXT_MAX=20000
const NAME=/^[a-z0-9][a-z0-9_-]{0,31}$/i
const WIN_UNSAFE=/["%^&|<>!\r\n\0]/
const fail=(code,extra)=>{throw Object.assign(Error(code),{code,...extra})}

export function sanitizeName(value,fallback='tool'){
 const cleaned=String(value??'').toLowerCase().replace(/[^a-z0-9_-]+/g,'_').replace(/^_+|_+$/g,'').slice(0,64)
 return cleaned||fallback
}
/** 模型可见的工具名：mcp__<服务器>__<工具>。 */
export function toolName(server,tool){return 'mcp__'+sanitizeName(server,'server')+'__'+sanitizeName(tool)}
export function parseToolName(name){
 const m=/^mcp__([a-z0-9_-]{1,64})__(.+)$/i.exec(String(name??''))
 return m?{server:m[1].toLowerCase(),tool:m[2]}:null
}

/** 校验服务器配置；env 只接受字符串值。 */
export function validateServer(config){
 if(!config||typeof config!=='object')fail('bad_args')
 const name=String(config.name??'').trim()
 if(!NAME.test(name))fail('bad_args')
 const command=String(config.command??'').trim()
 if(!command||command.length>300||/[\x00-\x1f\x7f]/.test(command))fail('bad_args')
 const args=Array.isArray(config.args)?config.args.map(x=>{
  if(typeof x!=='string'||x.length>2000||/[\x00-\x1f\x7f]/.test(x))fail('bad_args')
  return x
 }):[]
 if(args.length>32)fail('bad_args')
 const env={}
 if(config.env&&typeof config.env==='object'&&!Array.isArray(config.env)){
  for(const [k,v] of Object.entries(config.env)){
   if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k)||typeof v!=='string'||v.length>4000)fail('bad_args')
   env[k]=v
  }
 }
 return {name,command,args,env}
}

/** 把命令解析成真实可执行文件；找不到抛 mcp_not_found。 */
export function resolveProgram(command,{env=commandEnv(),platform=process.platform}={}){
 const isFile=p=>{try{return statSync(p).isFile()}catch{return false}}
 if(command.includes('/')||command.includes('\\')||isAbsolute(command)){
  if(!isFile(command))fail('mcp_not_found')
  return command
 }
 const pathValue=env.PATH??env.Path??env.path??''
 const dirs=pathValue.split(platform==='win32'?';':':').filter(Boolean)
 const exts=platform==='win32'?String(env.PATHEXT??'.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean):['']
 for(const dir of dirs){
  for(const ext of exts){
   const candidate=join(dir,command+ext)
   if(isFile(candidate))return candidate
  }
  if(platform!=='win32'&&isFile(join(dir,command)))return join(dir,command)
 }
 if(existsSync(command))return command
 fail('mcp_not_found')
}

export function contentText(result,max=MCP_TEXT_MAX){
 const parts=[]
 for(const item of Array.isArray(result?.content)?result.content:[]){
  if(item?.type==='text'&&typeof item.text==='string')parts.push(item.text)
  else if(item?.type==='resource'&&typeof item.resource?.text==='string')parts.push(item.resource.text)
  else if(item?.type)parts.push('('+item.type+' content omitted)')
 }
 if(!parts.length&&result?.structuredContent!==undefined)parts.push(JSON.stringify(result.structuredContent))
 return parts.join('\n').slice(0,max)
}

// npx、uvx 会再开一层子进程：Windows 上只结束外层，里面的服务会一直留着。
function stopTree(child){
 if(!child)return
 const direct=()=>{try{child.kill()}catch{}}
 if(process.platform!=='win32'||!child.pid||child.exitCode!==null){direct();return}
 try{
  const killer=spawnChild(join(process.env.SystemRoot||'C:/Windows','System32/taskkill.exe'),['/T','/F','/PID',String(child.pid)],{windowsHide:true,stdio:'ignore'})
  killer.once('error',direct);killer.once('close',direct);killer.unref?.()
 }catch{direct()}
}

/**
 * 启动一个 stdio MCP 服务器并保持连接。
 * start() 幂等，返回 {tools:[{name,description,inputSchema}]}；close() 立即结束子进程。
 */
export function createMcpClient(config,{spawn=spawnChild,platform=process.platform,timeoutMs=15000,callTimeoutMs=60000,baseEnv=commandEnv()}={}){
 const server=validateServer(config)
 let child=null,closed=false,seq=0,stderr=''
 const pending=new Map()
 let starting=null
 let tools=[]

 function cleanup(reason){
  if(closed)return
  closed=true
  for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(Object.assign(Error(reason),{code:reason}))}
  pending.clear()
  stopTree(child)
  child=null
 }
 function send(message){
  if(!child||closed)fail('mcp_unavailable')
  try{child.stdin.write(JSON.stringify(message)+'\n')}catch{fail('mcp_unavailable')}
 }
 function request(method,params,timeout,signal){
  if(closed)return Promise.reject(Object.assign(Error('mcp_unavailable'),{code:'mcp_unavailable'}))
  const id=++seq
  return new Promise((resolve,reject)=>{
   const entry={resolve,reject}
   entry.timer=setTimeout(()=>{if(pending.delete(id))reject(Object.assign(Error('mcp_timeout'),{code:'mcp_timeout'}))},timeout)
   entry.timer.unref?.()
   pending.set(id,entry)
   if(signal){
    if(signal.aborted){pending.delete(id);clearTimeout(entry.timer);return reject(Object.assign(Error('aborted'),{code:'aborted'}))}
    signal.addEventListener('abort',()=>{if(pending.delete(id)){clearTimeout(entry.timer);reject(Object.assign(Error('aborted'),{code:'aborted'}))}},{once:true})
   }
   try{send({jsonrpc:'2.0',id,method,params})}catch(e){pending.delete(id);clearTimeout(entry.timer);reject(e)}
  })
 }
 function onLine(line){
  if(!line.trim())return
  let msg
  try{msg=JSON.parse(line)}catch{return}
  if(msg&&msg.id!==undefined&&pending.has(msg.id)){
   const entry=pending.get(msg.id)
   pending.delete(msg.id);clearTimeout(entry.timer)
   if(msg.error)entry.reject(Object.assign(Error('mcp_failed'),{code:'mcp_failed',message:String(msg.error?.message??'')}))
   else entry.resolve(msg.result)
   return
  }
  // 服务器发来的请求一律拒绝，避免它等我们回复而卡死。
  if(msg&&msg.id!==undefined&&typeof msg.method==='string'){
   try{send({jsonrpc:'2.0',id:msg.id,error:{code:-32601,message:'method not found'}})}catch{}
  }
 }
 function start(){
  if(starting)return starting
  starting=(async()=>{
   const program=resolveProgram(server.command,{env:{...baseEnv,...server.env},platform})
   const env={...baseEnv,...server.env}
   const needsCmd=platform==='win32'&&/\.(?:cmd|bat)$/i.test(program)
   if(needsCmd&&[server.command,...server.args].some(a=>WIN_UNSAFE.test(a)))fail('mcp_bad_args')
   try{
    child=needsCmd?spawnArgv([program,...server.args],{cwd:process.cwd(),env,platform,spawn,stdio:['pipe','pipe','pipe']})
     :spawn(program,server.args,{cwd:process.cwd(),env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']})
   }catch(e){fail('mcp_unavailable',{message:String(e?.message??'')})}
   let buffer=''
   child.stdout.setEncoding('utf8')
   child.stdout.on('data',chunk=>{
    buffer+=String(chunk)
    let index
    while((index=buffer.indexOf('\n'))>=0){
     const line=buffer.slice(0,index).replace(/\r$/,'')
     buffer=buffer.slice(index+1)
     onLine(line)
    }
    if(buffer.length>1048576)buffer=''
   })
   child.stderr.setEncoding('utf8')
   child.stderr.on('data',chunk=>{if(stderr.length<4000)stderr+=String(chunk)})
   child.on('error',()=>cleanup('mcp_unavailable'))
   child.on('exit',()=>cleanup('mcp_unavailable'))
   await request('initialize',{protocolVersion:MCP_PROTOCOL,capabilities:{},clientInfo:{name:'pharness',version:'1'}},timeoutMs)
   try{send({jsonrpc:'2.0',method:'notifications/initialized',params:{}})}catch{}
   const list=await request('tools/list',{},timeoutMs)
   tools=(Array.isArray(list?.tools)?list.tools:[]).filter(t=>t&&typeof t.name==='string').slice(0,128).map(t=>({
    name:t.name,
    description:String(t.description??'').slice(0,1000),
    inputSchema:t.inputSchema&&typeof t.inputSchema==='object'?t.inputSchema:undefined,
    // 只认只读与破坏性两个标注，用来决定要不要先问用户。
    ...(t.annotations&&typeof t.annotations==='object'?{annotations:{...(typeof t.annotations.readOnlyHint==='boolean'?{readOnlyHint:t.annotations.readOnlyHint}:{}),destructiveHint:t.annotations.destructiveHint===true}}:{})
   }))
   return {tools}
  })().catch(e=>{cleanup(e?.code||'mcp_unavailable');starting=null;throw e})
  return starting
 }
 async function call(tool,args,{signal,timeoutMs:limit=callTimeoutMs}={}){
  await start()
  const result=await request('tools/call',{name:tool,arguments:args&&typeof args==='object'&&!Array.isArray(args)?args:{}},limit,signal)
  return {ok:!result?.isError,text:contentText(result)}
 }
 return {name:server.name,start,call,close:()=>cleanup('mcp_unavailable'),get tools(){return tools},get stderr(){return stderr},get running(){return !closed}}
}
