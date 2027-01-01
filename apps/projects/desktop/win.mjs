import {execFile,spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile,rm,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Windows 适配器：首次桌面操作时启动 PowerShell 会话，连续操作复用已编译的类型。
// 标准输入每行一个 JSON 请求，标准输出每行一个 JSON 结果。
// 输入只在后台定向到目标窗口，不占用用户的鼠标键盘，也不切换前台窗口。
// 超时或崩溃后整个会话作废，下一次请求重新启动；设置 PHARNESS_DESKTOP_ONESHOT=1 回到一次一进程。
const script=fileURLToPath(new URL('./win.ps1',import.meta.url))
const fail=(message,code)=>Object.assign(Error(message),{code})
const SHELL='powershell.exe'
const BASE=['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script]
const SESSION_IDLE_MS=30_000

// PowerShell 可能先输出 BOM 或警告，从末尾往前找第一行能解析的 JSON 对象。
export function lastJson(text){
 for(const line of String(text).split(/\r?\n/).reverse()){
   try{const value=JSON.parse(line.replace(/^\uFEFF/,''));if(value&&typeof value==='object')return value}catch{}
 }
}

// 非 ASCII 字符全部转义，输入不受控制台代码页影响。
export function encodeRequest(payload){
 return JSON.stringify(payload).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n'
}

// 低级键盘钩子过滤：只认物理 Esc 按下，排除 LLKHF_INJECTED(0x10) 与 LLKHF_LOWER_IL_INJECTED(0x02)。
export function shouldTriggerWinEsc(message,vkCode,flags){
 return (message===0x0100||message===0x0104)&&vkCode===0x1b&&((flags&0x12)===0)
}

// 按 id 认领结果；进程只有一个，PowerShell 按请求到达顺序处理。
export function createSession({spawnChild=spawn,shell=SHELL,args=BASE,idleMs=SESSION_IDLE_MS,onEvent=null}={}){
 let current=null,seq=0,starts=0,idleTimer=null,watching=false
 const children=new Set()
 const clearIdle=()=>{if(idleTimer){clearTimeout(idleTimer);idleTimer=null}}
 const armIdle=()=>{
  clearIdle()
  if(watching||!Number.isFinite(idleMs)||idleMs<=0||!current||current.dead||current.pending.size>0)return
  idleTimer=setTimeout(()=>{
   idleTimer=null
   if(!watching&&current&&!current.dead&&current.pending.size===0)kill(current,fail('桌面会话已退出','idle'))
  },idleMs)
  idleTimer.unref?.()
 }
 const kill=(d,why)=>{
  if(d.dead)return
  d.dead=true
  for(const p of d.pending.values())p.fail(why)
  d.pending.clear()
  if(current===d){current=null;clearIdle()}
  try{d.child.kill()}catch{}
 }
 const start=()=>{
  const child=spawnChild(shell,[...args,'-Daemon'],{windowsHide:true,stdio:['pipe','pipe','pipe']})
  const d={child,pending:new Map(),buffer:'',dead:false}
  children.add(child);starts++
  child.stdout?.setEncoding?.('utf8')
  child.stdout?.on('data',chunk=>{
   d.buffer+=String(chunk)
   for(;;){
    const i=d.buffer.indexOf('\n')
    if(i<0)break
    const line=d.buffer.slice(0,i);d.buffer=d.buffer.slice(i+1)
    const reply=lastJson(line)
    if(!reply)continue
    if(reply.event){try{onEvent?.(reply)}catch{};continue}
    const p=d.pending.get(reply.id)
    if(p){d.pending.delete(reply.id);p.settle(reply)}
   }
  })
  child.on('error',e=>kill(d,fail(e?.code==='ENOENT'?'未找到 Windows PowerShell':'桌面操作没有返回结果',e?.code==='ENOENT'?'missing_dependency':'failed')))
  child.on('close',()=>kill(d,fail('桌面会话已退出','stopped')))
  child.on('exit',()=>children.delete(child))
  child.stdin?.on('error',()=>{})
  return d
 }
 return {
  ask(op,args2={},timeout=15000){
   clearIdle()
   if(!current||current.dead)current=start()
   const d=current,id=++seq
   return new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>{
     d.pending.delete(id)
     const why=fail('桌面操作超时，请重试','timeout')
     kill(d,why)
     reject(why)
    },timeout)
    d.pending.set(id,{
     settle:reply=>{clearTimeout(timer);if(current===d&&d.pending.size===0)armIdle();reply.error?reject(fail(String(reply.error.message||'桌面操作失败'),String(reply.error.code||'failed'))):resolve(reply)},
     fail:e=>{clearTimeout(timer);if(current===d&&d.pending.size===0)armIdle();reject(e)},
    })
    try{d.child.stdin.write(encodeRequest({...args2,op,id}))}
    catch{
     clearTimeout(timer);d.pending.delete(id)
     const why=fail('桌面操作没有返回结果','failed')
     kill(d,why);reject(why)
    }
   })
  },
  // 停止时中断仍在执行的动作，并清掉自己启动的会话进程。
  stop(){
   watching=false
   clearIdle()
   for(const child of children){child.stopped=true;try{child.kill()}catch{}}
   children.clear()
   if(current)kill(current,fail('桌面操作已中断','stopped'))
   current=null
  },
  setWatching(v){watching=!!v;if(watching)clearIdle();else armIdle()},
  get alive(){return !!current&&!current.dead},
  get starts(){return starts},
 }
}

export function createAdapter({spawnChild}={}){
 const running=new Set()
 const oneshot=process.env.PHARNESS_DESKTOP_ONESHOT==='1'
 let escHandler=null
 const session=createSession({...(spawnChild?{spawnChild}:{}),onEvent:e=>{if(e?.event==='esc')escHandler?.()}})
 function once(op,args={},timeout=15000){
   return new Promise((resolve,reject)=>{
     const child=execFile(SHELL,[...BASE],
       {windowsHide:true,timeout,maxBuffer:16*1024*1024,encoding:'utf8'},(error,stdout)=>{
         running.delete(child)
         const reply=lastJson(stdout)
         if(reply?.error)return reject(fail(String(reply.error.message||'桌面操作失败'),String(reply.error.code||'failed')))
         if(reply&&!error)return resolve(reply)
         if(child.stopped)return reject(fail('桌面操作已中断','stopped'))
         if(error?.killed)return reject(fail('桌面操作超时，请重试','timeout'))
         reject(fail(error?.code==='ENOENT'?'未找到 Windows PowerShell':'桌面操作没有返回结果',error?.code==='ENOENT'?'missing_dependency':'failed'))
       })
     running.add(child)
     child.stdin.on('error',()=>{})
     child.stdin.end(encodeRequest({...args,op}))
   })
 }
 const run=(op,args={},timeout=15000)=>oneshot?once(op,args,timeout):session.ask(op,args,timeout)
 return {
   platform:'win32',
   // 界面启动时也会探测能力。没有活跃会话时，仅加载状态检查需要的程序集。
   status:()=>session.alive?session.ask('status'):once('status'),
   listWindows:()=>run('listWindows'),
   // full：供截图涂黑使用的不限深度扫描，只返回可能需要遮盖的可见节点；超出上限时带 truncated。
   getTree:({windowId,maxDepth,maxNodes,full})=>run('getTree',{windowId,maxDepth,maxNodes,full}),
   async screenshot({windowId}={}){
     const out=join(tmpdir(),'pharness-shot-'+randomUUID()+'.png')
     try{
       const {width,height,title}=await run('screenshot',{windowId,out},20000)
       return {png:await readFile(out),width,height,title}
     }finally{await rm(out,{force:true}).catch(()=>{})}
   },
   // 截图文字识别：只读，返回图像坐标上的词与位置；识别不了就如实报错，由调用方决定要不要继续。
   async ocr({png}){
     const file=join(tmpdir(),'pharness-ocr-'+randomUUID()+'.png')
     try{
       await writeFile(file,png)
       const reply=await run('ocr',{in:file},20000)
       return {words:Array.isArray(reply?.words)?reply.words:[],width:reply?.width,height:reply?.height}
     }finally{await rm(file,{force:true}).catch(()=>{})}
   },
   // 虚拟目标由 desktop.mjs 记录，这里不需要也不允许激活窗口。
   focus:()=>({ok:true}),
   click:({windowId,ref,x,y,expect})=>run('click',{windowId,ref,x,y,expect}),
   // 长文字逐批输入需要时间，按长度放宽时限。
   type:({windowId,ref,text,expect})=>run('type',{windowId,ref,text,expect},15000+text.length*5),
   key:({windowId,key,modifiers})=>run('key',{windowId,key,modifiers}),
   scroll:({windowId,direction,amount,x,y})=>run('scroll',{windowId,direction,amount,x,y}),
   // 被动低级键盘钩子监听物理 Esc，复用现有常驻 PowerShell 进程，不吞按键、排除注入按键。
   async watchEsc(onEsc){
     if(oneshot)return {supported:false,active:false,reason:'oneshot',stop(){}}
     let active=false,stopped=false,early=false,born=0
     const handler=()=>{
       if(stopped)return
       // 钩子刚装好、这边还没收到回复时就按了：先记下，收到回复马上处理。钩子只响一次，丢了就再也听不到。
       if(!active){early=true;return}
       active=false;stopped=true;escHandler=null;session.setWatching(false)
       try{onEsc?.()}catch{}
     }
     escHandler=handler
     const stop=()=>{
       if(stopped)return
       stopped=true;active=false
       if(escHandler===handler)escHandler=null
       session.setWatching(false)
       if(session.alive)session.ask('watchEscStop',{},2000).catch(()=>{})
     }
     const res=await session.ask('watchEscStart',{},5000)
     if(stopped){if(session.alive)session.ask('watchEscStop',{},2000).catch(()=>{});return {supported:true,active:false,stop(){}}}
     if(!res?.active){
       if(escHandler===handler)escHandler=null
       if(session.alive)session.ask('watchEscStop',{},2000).catch(()=>{})
       return {supported:true,active:false,reason:String(res?.reason||'hook_failed'),stop(){}}
     }
     active=true;born=session.starts
     if(early){handler();return {supported:true,active:false,stop(){}}}
     session.setWatching(true)
     // 钩子活在常驻进程里：进程换过就没了。
     return {supported:true,active:true,stop,alive:()=>active&&session.alive&&session.starts===born}
   },
   // 停止时中断仍在执行的动作。
   stop(){escHandler=null;session.setWatching(false);session.stop();for(const child of running){child.stopped=true;child.kill()}},
   session,
 }
}
