import {execFile} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

// Windows 适配器：每个动作启动一次 win.ps1，标准输入传一行 JSON，标准输出取最后一行 JSON。
// 输入只在后台定向到目标窗口，不占用用户的鼠标键盘，也不切换前台窗口。
const script=fileURLToPath(new URL('./win.ps1',import.meta.url))
const fail=(message,code)=>Object.assign(Error(message),{code})

// PowerShell 可能先输出 BOM 或警告，从末尾往前找第一行能解析的 JSON 对象。
export function lastJson(text){
 for(const line of String(text).split(/\r?\n/).reverse()){
   try{const value=JSON.parse(line.replace(/^\uFEFF/,''));if(value&&typeof value==='object')return value}catch{}
 }
}

export function createAdapter(){
 const running=new Set()
 function run(op,args={},timeout=15000){
   return new Promise((resolve,reject)=>{
     const child=execFile('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',script],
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
     // 非 ASCII 字符全部转义，输入不受控制台代码页影响。
     child.stdin.end(JSON.stringify({...args,op}).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'))+'\n')
   })
 }
 return {
   platform:'win32',
   status:()=>run('status'),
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
   // 虚拟目标由 desktop.mjs 记录，这里不需要也不允许激活窗口。
   focus:()=>({ok:true}),
   click:({windowId,ref,x,y,expect})=>run('click',{windowId,ref,x,y,expect}),
   // 长文字逐批输入需要时间，按长度放宽时限。
   type:({windowId,ref,text,expect})=>run('type',{windowId,ref,text,expect},15000+text.length*5),
   key:({windowId,key,modifiers})=>run('key',{windowId,key,modifiers}),
   scroll:({windowId,direction,amount,x,y})=>run('scroll',{windowId,direction,amount,x,y}),
   // 停止时中断仍在执行的动作。
   stop(){for(const child of running){child.stopped=true;child.kill()}}
 }
}
