#!/usr/bin/env node
// 无界面后台服务：长期持有同一套服务层，终端断开后任务继续跑。
// 只监听 127.0.0.1；每次启动换一枚随机令牌，写在仅本人可读的文件里。需要远程使用时走 SSH，不直接对外开端口。
import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {spawn} from 'node:child_process'
import {closeSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {publicError,service} from './service.mjs'
import {storagePath} from './store.mjs'

const MAX_BODY=9*1024*1024,VERSION=1
export const infoPath=db=>join(dirname(db),'daemon.json')
const exists=pid=>{try{process.kill(pid,0);return true}catch(e){return e.code==='EPERM'}}
export function readInfo(db){
 try{const i=JSON.parse(readFileSync(infoPath(db),'utf8'));return Number.isSafeInteger(i.port)&&typeof i.token==='string'&&exists(i.pid)?i:null}catch{return null}
}
/** 错误只带可以给用户看的话和稳定的代码，不带路径、堆栈或命令输出。 */
export const wireError=e=>({message:e?.safe?String(e.message):publicError(e),code:typeof e?.code==='string'&&/^[a-z_]{2,40}$/.test(e.code)?e.code:'failed'})

/** 记录里的端口还有没有我们的服务在听。连接被拒或答话的不是它，就是残留；只是没回应，按还在处理。 */
async function answers(info){
 try{const r=await fetch('http://127.0.0.1:'+info.port+'/rpc',{method:'POST',headers:{authorization:'Bearer '+info.token,'content-type':'application/json'},body:'{"op":"daemonStatus"}',signal:AbortSignal.timeout(3000)});await r.body?.cancel();return r.ok}
 catch(e){return e?.name==='TimeoutError'}
}
export async function startDaemon({db=storagePath(),options={},log=()=>{},onStop=()=>{}}={}){
 mkdirSync(dirname(db),{recursive:true,mode:0o700})
 const lock=infoPath(db)+'.lock'
 // 同一份数据只允许一个后台服务；上一个异常退出留下的锁，确认进程不在后接管。
 for(let i=0;;i++)try{const fd=openSync(lock,'wx',0o600);writeFileSync(fd,String(process.pid));closeSync(fd);break}
  catch(e){
   if(e.code!=='EEXIST'||i>2)throw e
   let owner=0;try{owner=Number(readFileSync(lock,'utf8'))}catch{}
   // 进程号可能已被别的程序用上：以端口能不能答话为准，刚建的锁再给对方一点启动时间。
   const info=readInfo(db);let age=Infinity;try{age=Date.now()-statSync(lock).mtimeMs}catch{}
   if(owner&&exists(owner)&&(info&&await answers(info)||owner!==process.pid&&age<15000))throw Object.assign(Error('后台服务已经在运行'),{safe:true,code:'already_running'})
   rmSync(lock,{force:true})
  }
 const api=service(undefined,db,{modelProbe:false,commandAskMs:600000,webAskMs:600000,...options}),token=randomBytes(32).toString('base64url'),expected=Buffer.from('Bearer '+token),startedAt=Date.now()
 const ours=()=>{try{return readFileSync(lock,'utf8')===String(process.pid)}catch{return false}}
 let port=0,stopping=null
 const status=async()=>({version:VERSION,pid:process.pid,port,startedAt,node:process.version,platform:process.platform,arch:process.arch,memory:process.memoryUsage().rss,tasks:api.taskCounts()})
 const server=createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff')
  const given=Buffer.from(String(req.headers.authorization??''))
  // 浏览器页面一律拒绝：带 Origin 或 Host 不是本机地址的请求都不是命令行发来的。
  if(req.method!=='POST'||req.url!=='/rpc'||req.headers.origin!==undefined||req.headers.host!=='127.0.0.1:'+port||given.length!==expected.length||!timingSafeEqual(given,expected)){req.resume();res.writeHead(403).end();return}
  res.setHeader('Content-Type','application/json')
  // 跑测试、审查等操作可能超过几分钟：定期送一个空白，避免客户端把等待当成断线。
  let body='';const alive=setInterval(()=>res.write(' '),20000);alive.unref?.()
  try{
   req.setEncoding('utf8');for await(const part of req){body+=part;if(body.length>MAX_BODY)throw Object.assign(Error('请求过大'),{safe:true,code:'too_large'})}
   const msg=JSON.parse(body)
   if(typeof msg?.op!=='string')throw Object.assign(Error('请求格式无效'),{safe:true,code:'bad_args'})
   const result=msg.op==='daemonStatus'?await status():msg.op==='daemonStop'?(setImmediate(stop),{stopping:true}):await api.handle(msg)
   res.end(JSON.stringify({result:result??null}))
  }catch(e){res.end(JSON.stringify({error:wireError(e)}))}
  finally{clearInterval(alive)}
 })
 function stop(){
  return stopping??=(async()=>{
   server.close();server.closeAllConnections?.()
   try{if(readInfo(db)?.token===token)rmSync(infoPath(db),{force:true})}catch{}
   await api.close();if(ours())try{rmSync(lock,{force:true})}catch{}
   log('stopped');onStop()
  })()
 }
 try{await new Promise((ok,no)=>{server.once('error',no);server.listen(0,'127.0.0.1',ok)})}catch(e){await api.close();if(ours())rmSync(lock,{force:true});throw e}
 // 两个进程同时接管同一把旧锁时，只有锁里写着自己的那个继续。
 if(!ours()){server.close();await api.close();throw Object.assign(Error('后台服务已经在运行'),{safe:true,code:'already_running'})}
 port=server.address().port
 const temp=infoPath(db)+'.'+process.pid+'.tmp'
 writeFileSync(temp,JSON.stringify({version:VERSION,pid:process.pid,port,token,startedAt}),{mode:0o600});renameSync(temp,infoPath(db))
 log('listening on 127.0.0.1:'+port)
 return {api,port,token,stop,status}
}

/** 连上正在运行的后台服务；返回与本地服务层同样的 handle/close。没有在运行时返回 null。 */
export async function connect(db=storagePath(),{timeoutMs=5000}={}){
 const info=readInfo(db);if(!info)return null
 const call=async(msg,ms)=>{
  let res
  try{res=await fetch('http://127.0.0.1:'+info.port+'/rpc',{method:'POST',headers:{authorization:'Bearer '+info.token,'content-type':'application/json'},body:JSON.stringify(msg),...(ms?{signal:AbortSignal.timeout(ms)}:{})})}
  catch{throw Object.assign(Error('连不上后台服务，它可能刚刚停止'),{safe:true,code:'host_unreachable'})}
  if(!res.ok)throw Object.assign(Error('连不上后台服务，它可能刚刚停止'),{safe:true,code:'host_unreachable'})
  const out=await res.json()
  if(out.error)throw Object.assign(Error(out.error.message),{safe:true,code:out.error.code})
  return out.result
 }
 try{await call({op:'daemonStatus'},timeoutMs)}catch{return null}
 return {remote:true,info:{pid:info.pid,port:info.port,startedAt:info.startedAt},handle:msg=>call(msg),close:async()=>{}}
}
/** 在后台启动服务并等它就绪；和当前终端脱离，关掉终端或断开 SSH 不影响它。 */
export async function spawnDaemon(db=storagePath(),{waitMs=20000,env=process.env}={}){
 const running=await connect(db);if(running)return running
 mkdirSync(dirname(db),{recursive:true,mode:0o700})
 const out=openSync(join(dirname(db),'daemon.log'),'a',0o600)
 const child=spawn(process.execPath,[fileURLToPath(import.meta.url),'--db',db],{detached:true,windowsHide:true,stdio:['ignore',out,out],env,cwd:dirname(db)})
 let ended=false;child.on('error',()=>{ended=true});child.on('exit',()=>{ended=true});child.unref();closeSync(out)
 for(const until=Date.now()+waitMs;Date.now()<until;){
  const api=await connect(db);if(api)return api
  if(ended)break
  await new Promise(r=>setTimeout(r,120))
 }
 throw Object.assign(Error('后台服务没有启动成功，请查看数据目录里的 daemon.log'),{safe:true,code:'host_failed'})
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
 const at=process.argv.indexOf('--db'),db=at>0?resolve(process.argv[at+1]):process.env.PHARNESS_DB||storagePath(),log=s=>console.log(new Date().toISOString()+' '+s)
 try{
  const d=await startDaemon({db,log,onStop:()=>process.exit(0)})
  for(const s of ['SIGTERM','SIGINT','SIGHUP'])process.on(s,()=>{if(s==='SIGHUP')return;d.stop()})
  // 单个请求里漏网的异常不该带走整个后台服务；记下来继续跑，任务状态由数据库兜底。
  process.on('unhandledRejection',e=>log('unhandled '+String(e?.message??e).slice(0,300)))
 }catch(e){log(e?.safe?e.message:String(e?.message??e));process.exitCode=1}
}
