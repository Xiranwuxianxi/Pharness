#!/usr/bin/env node
// 无界面后台服务：长期持有同一套服务层，终端断开后任务继续跑。
// 桌面版开着时由它的后台来当这个服务（kind 为 desktop），命令行和网页都连它，三边看到的是同一份实时状态。
// 只监听 127.0.0.1；每次启动换一枚随机令牌，写在仅本人可读的文件里。需要远程使用时走 SSH，不直接对外开端口。
import {createServer} from 'node:http'
import {randomBytes,timingSafeEqual} from 'node:crypto'
import {spawn} from 'node:child_process'
import {closeSync,mkdirSync,openSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {laned,publicError,service} from './service.mjs'
import {storagePath} from './store.mjs'
import {createWeb} from './web.mjs'

const MAX_BODY=9*1024*1024,VERSION=1,WEB_PORT=4860
const sleep=ms=>new Promise(r=>setTimeout(r,ms))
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
/** 传 api 时用现成的服务层（桌面版），停止时只收端口，不关它。 */
export async function startDaemon({db=storagePath(),options={},log=()=>{},onStop=()=>{},api:given=null,kind='daemon',port:want}={}){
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
 const api=given??service(undefined,db,{modelProbe:false,commandAskMs:600000,webAskMs:600000,...options}),run=laned(api),done=async()=>{if(!given)await api.close()},token=randomBytes(32).toString('base64url'),expected=Buffer.from('Bearer '+token),startedAt=Date.now()
 const ours=()=>{try{return readFileSync(lock,'utf8')===String(process.pid)}catch{return false}}
 let port=0,stopping=null,rpcAt=0
 const web=createWeb({dir:dirname(db),run:async m=>{const r=await run(m)??null;return api.resultText?api.resultText(r):JSON.stringify(r)},explain:e=>({error:e?.safe?String(e.message):publicError(e),...(e?.itemReason?{reason:e.itemReason}:{})})})
 const status=async()=>({version:VERSION,kind,...(process.argv.includes('--while-used')?{temporary:true}:{}),web:'http://127.0.0.1:'+port,pid:process.pid,port,startedAt,node:process.version,platform:process.platform,arch:process.arch,memory:process.memoryUsage().rss,tasks:api.taskCounts()})
 const extra=[],answer=async(req,res)=>{
  if(req.url!=='/rpc')return web.handle(req,res)
  res.setHeader('Cache-Control','no-store');res.setHeader('X-Content-Type-Options','nosniff')
  const given=Buffer.from(String(req.headers.authorization??''))
  // 浏览器页面一律拒绝：带 Origin 或 Host 不是本机地址的请求都不是命令行发来的。
  if(req.method!=='POST'||req.headers.origin!==undefined||req.headers.host!=='127.0.0.1:'+port||given.length!==expected.length||!timingSafeEqual(given,expected)){req.resume();res.writeHead(403).end();return}
  rpcAt=Date.now();res.setHeader('Content-Type','application/json')
  // 跑测试、审查等操作可能超过几分钟：定期送一个空白，避免客户端把等待当成断线。
  let body='';const alive=setInterval(()=>res.write(' '),20000);alive.unref?.()
  try{
   req.setEncoding('utf8');for await(const part of req){body+=part;if(body.length>MAX_BODY)throw Object.assign(Error('请求过大'),{safe:true,code:'too_large'})}
   const msg=JSON.parse(body)
   if(typeof msg?.op!=='string')throw Object.assign(Error('请求格式无效'),{safe:true,code:'bad_args'})
   const result=msg.op==='daemonStatus'?await status():msg.op==='daemonStop'?quit():await run(msg)
   res.end(JSON.stringify({result:result??null}))
  }catch(e){res.end(JSON.stringify({error:wireError(e)}))}
  finally{clearInterval(alive)}
 }
 const server=createServer(answer)
 // 应用开着时后台跟着应用走，不能从别处关掉。
 function quit(){
  if(kind==='desktop')throw Object.assign(Error('后台由桌面应用提供，关掉应用就会停'),{safe:true,code:'desktop_host'})
  setImmediate(stop);return {stopping:true}
 }
 function stop(){
  return stopping??=(async()=>{
   api.setHost?.(null);for(const s of [server,...extra]){s.close();s.closeAllConnections?.()}
   try{if(readInfo(db)?.token===token)rmSync(infoPath(db),{force:true})}catch{}
   await done();if(ours())try{rmSync(lock,{force:true})}catch{}
   log('stopped');onStop()
  })()
 }
 const listen=p=>new Promise((ok,no)=>{const bad=e=>{server.off('listening',good);no(e)},good=()=>{server.off('error',bad);ok()};server.once('error',bad);server.once('listening',good);server.listen(p,'127.0.0.1')})
 // 网页地址尽量不变，收藏了还能用；被别的程序占了就换一个。
 const ports=want!=null?[want]:[...(resolve(db)===resolve(storagePath())?[WEB_PORT]:[]),...web.ports.slice(0,1),0]
 try{while(true)try{await listen(ports.shift());break}catch(e){if(!ports.length)throw e;log('port taken: '+e.code)}}catch(e){await done();if(ours())rmSync(lock,{force:true});throw e}
 // 两个进程同时接管同一把旧锁时，只有锁里写着自己的那个继续。
 if(!ours()){server.close();await done();throw Object.assign(Error('后台服务已经在运行'),{safe:true,code:'already_running'})}
 port=server.address().port;web.listening(port)
 // 以前的地址也接着听；被别的程序占了就算了。旧地址只给网页用，命令行的 Host 检查仍只认现在这个。
 for(const p of web.ports.slice(1)){const s=createServer(answer);await new Promise(ok=>{s.once('error',ok);s.listen(p,'127.0.0.1',()=>{extra.push(s);ok()})})}
 api.setHost?.({link:()=>web.link(),view:v=>web.view(v),url:'http://127.0.0.1:'+port,kind})
 const temp=infoPath(db)+'.'+process.pid+'.tmp'
 writeFileSync(temp,JSON.stringify({version:VERSION,kind,pid:process.pid,port,token,startedAt}),{mode:0o600});renameSync(temp,infoPath(db))
 // 外部助手操作电脑要走的入口：没开应用时由这里提供，功能不少一块。
 if(!given)try{await api.startIpc()}catch{}
 log('listening on 127.0.0.1:'+port)
 return {api,port,token,stop,status,link:()=>web.link(),webUsed:()=>web.usedAt(),used:()=>Math.max(web.usedAt(),rpcAt)}
}

/** 别的后台正在退出时等它放手。 */
async function startWhenFree(options,waitMs){
 for(const until=Date.now()+waitMs;;)try{return await startDaemon(options)}catch(e){if(e?.code!=='already_running'||Date.now()>=until)throw e;await sleep(150)}
}
const runningTasks=async api=>{try{return (await api.handle({op:'taskList',status:'running',limit:200})).map(x=>x.id)}catch{return []}}
/** 刚停下的任务可能还没落库，隔一会儿再试。 */
async function resumeTasks(api,ids){for(const id of ids)for(let i=0;i<10;i++)try{await api.handle({op:'taskResume',id,auto:true});break}catch{await sleep(500)}}
/** 桌面版启动后接手后台：命令行原来开着的那个先让位，应用关掉时再还给它。已有另一个桌面版在当后台就不抢。 */
export async function hostDesktop({db,api}){
 const other=await connect(db);let ids=[],back=false
 if(other){
  const s=await other.handle({op:'daemonStatus'});if(s.kind==='desktop')return null
  ids=await runningTasks(other);await other.handle({op:'daemonStop'});back=!s.temporary
 }
 const host=await startWhenFree({db,api,kind:'desktop'},other?15000:0)
 if(ids.length)void resumeTasks(api,ids)
 return {...host,async leave(){
  // 网页正开着时关掉应用，网页不该跟着断：留一个后台接着用，两小时没人用再自己退出。
  const web=Date.now()-host.webUsed()<120000,mine=back||web?await runningTasks(api):[];await host.stop()
  // 隔一层再启动：应用退出时会连带结束自己的子进程。
  if(back||web)spawn(process.execPath,[fileURLToPath(import.meta.url),'--relay',...(back?[]:['--while-used']),'--db',db,'--after',String(process.pid),'--resume',mine.join(',')],{detached:true,windowsHide:true,stdio:'ignore',cwd:dirname(db)}).unref()
 }}
}

/** 连上正在运行的后台服务；返回与本地服务层同样的 handle/close。没有在运行时返回 null。 */
export async function connect(db=storagePath(),{timeoutMs=5000}={}){
 let info=readInfo(db);if(!info)return null
 // 后台可能刚好换到别的进程（打开或关掉应用时）：请求还没送到就等一下，用新的地址再来。
 const call=async(msg,ms)=>{
  for(const until=Date.now()+(ms?0:6000);;){
   const res=await send(msg,ms).catch(e=>{if(e?.cause?.code!=='ECONNREFUSED')throw gone();return null})
   if(res?.ok){const out=await res.json().catch(()=>{throw gone()});if(out.error)throw Object.assign(Error(out.error.message),{safe:true,code:out.error.code});return out.result}
   if(Date.now()>=until||res&&res.status!==403)throw gone()
   await sleep(200);info=readInfo(db)??info
  }
 }
 const gone=()=>Object.assign(Error('连不上后台服务，它可能刚刚停止'),{safe:true,code:'host_unreachable'})
 const send=(msg,ms)=>fetch('http://127.0.0.1:'+info.port+'/rpc',{method:'POST',headers:{authorization:'Bearer '+info.token,'content-type':'application/json'},body:JSON.stringify(msg),...(ms?{signal:AbortSignal.timeout(ms)}:{})})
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
 const resume=process.argv.indexOf('--resume'),ids=resume>0?process.argv[resume+1].split(',').map(Number).filter(n=>Number.isSafeInteger(n)&&n>0):[]
 if(process.argv.includes('--relay')){
  const out=openSync(join(dirname(db),'daemon.log'),'a',0o600)
  spawn(process.execPath,[fileURLToPath(import.meta.url),'--db',db,'--wait','--after',process.argv[process.argv.indexOf('--after')+1],...(process.argv.includes('--while-used')?['--while-used']:[]),...(ids.length?['--resume',ids.join(',')]:[])],{detached:true,windowsHide:true,stdio:['ignore',out,out],cwd:dirname(db)}).unref()
 }else try{
  // 应用还没完全退出时数据库可能锁着，等它走了再开。
  const after=process.argv.indexOf('--after'),last=after>0?Number(process.argv[after+1]):0
  for(let i=0;last>0&&i<200&&exists(last);i++)await sleep(100)
  const d=await startWhenFree({db,log,onStop:()=>process.exit(0)},process.argv.includes('--wait')?20000:0)
  if(ids.length)void resumeTasks(d.api,ids)
  if(process.argv.includes('--while-used')){
   const born=Date.now()
   setInterval(async()=>{if(Date.now()-Math.max(born,d.used())>2*3600_000&&!(await runningTasks(d.api)).length)d.stop()},60000).unref()
  }
  for(const s of ['SIGTERM','SIGINT','SIGHUP'])process.on(s,()=>{if(s==='SIGHUP')return;d.stop()})
  // 单个请求里漏网的异常不该带走整个后台服务；记下来继续跑，任务状态由数据库兜底。
  process.on('unhandledRejection',e=>log('unhandled '+String(e?.message??e).slice(0,300)))
 }catch(e){log(e?.safe?e.message:String(e?.message??e));process.exitCode=1}
}
