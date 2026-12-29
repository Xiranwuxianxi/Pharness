// 接管输入（drive）的 Windows 端适配器：真实移动鼠标、发送物理按键、抢占前台窗口。
// 与 win.mjs 完全分离：默认后台路径不加载本文件，background 依然只有 UI Automation 与窗口消息。
// 只有 desktop.mjs 在「显式开启接管 + 每次确认」之后才会调用这里的 createDriveAdapter()。
import {spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'

const SCRIPT=join(dirname(fileURLToPath(import.meta.url)),'drive-win.ps1')
const BASE=['-NoProfile','-NonInteractive','-Sta','-ExecutionPolicy','Bypass','-File']
const TIMEOUT_MS=20000
const TEXT_MAX=2000

function bad(message,code='bad_args'){return Object.assign(Error(message),{code})}

function parseReply(text){
  const line=String(text||'').split('\n').map(l=>l.trim()).filter(l=>l.startsWith('{')).at(-1)
  if(!line)throw bad('接管输入没有返回结果','no_reply')
  let reply
  try{reply=JSON.parse(line)}catch{throw bad('接管输入返回的结果无法解析','bad_reply')}
  if(reply?.ok===false||reply?.error)throw bad(reply?.error?.message||'接管输入失败',reply?.error?.code||'failed')
  return reply
}

// 只传脚本认识的字段；不把界面树、expect 之类后台核对用的数据带进物理输入路径。
function pick(op,a,keys){
  if(!Number.isSafeInteger(a?.windowId)||a.windowId<=0)throw bad('接管输入需要明确的窗口编号')
  const request={op,windowId:a.windowId}
  for(const key of keys)if(a[key]!==undefined&&a[key]!==null)request[key]=a[key]
  return request
}

export function createDriveAdapter({spawnChild=spawn,platform=process.platform,script=SCRIPT,timeoutMs=TIMEOUT_MS,shell='powershell.exe'}={}){
  // 非 Windows 或脚本缺失时如实返回 null：调用方必须拒绝执行，不能悄悄退回后台路径冒充接管。
  if(platform!=='win32'||!existsSync(script))return null
  let child=null
  const call=request=>new Promise((resolve,reject)=>{
    let out='',err='',settled=false
    const done=(error,value)=>{if(settled)return;settled=true;clearTimeout(timer);child=null;error?reject(error):resolve(value)}
    let timer
    try{child=spawnChild(shell,[...BASE,script],{windowsHide:true,stdio:['pipe','pipe','pipe']})}
    catch(e){return reject(bad('无法启动接管输入脚本：'+(e?.message||e),'missing_dependency'))}
    // 先按超时结算再清理进程：否则子进程的退出事件可能先把这次请求结算成别的错误。
    timer=setTimeout(()=>{const target=child;done(bad('接管输入超时','timeout'));try{target?.kill()}catch{}},timeoutMs)
    child.stdout?.on('data',d=>{out+=d})
    child.stderr?.on('data',d=>{err+=d})
    child.on('error',e=>done(bad('无法启动接管输入脚本：'+(e?.message||e),e?.code==='ENOENT'?'missing_dependency':'failed')))
    child.on('close',code=>{
      // 解析失败也要结算：不能让这次请求永远挂起，更不能让异常逃出事件回调。
      try{
        if(out.trim())return done(null,parseReply(out))
        done(bad('接管输入没有返回结果'+(err.trim()?('：'+err.trim().slice(0,200)):''),code?'failed':'no_reply'))
      }catch(e){done(e)}
    })
    try{child.stdin?.end(JSON.stringify(request))}catch(e){done(bad('无法写入接管输入请求：'+(e?.message||e),'failed'))}
  })
  const run=async request=>{
    const reply=await call(request)
    return {via:'drive',focused:reply?.focused===true}
  }
  return {
    platform:'win32-drive',
    // 一律返回 Promise：参数错误也是拒绝，不会同步抛给调用方。
    click:async a=>run(pick('click',a,['x','y'])),
    type:async a=>{
      if(typeof a?.text!=='string'||!a.text)throw bad('缺少要输入的文字')
      if(a.text.length>TEXT_MAX)throw bad('要输入的文字过长')
      return run(pick('type',a,['x','y','text']))
    },
    key:async a=>{
      if(typeof a?.key!=='string'||!a.key)throw bad('缺少按键')
      return run(pick('key',a,['key','modifiers']))
    },
    scroll:async a=>{
      if(!Number.isSafeInteger(a?.amount)||a.amount<1||a.amount>100)throw bad('滚动格数无效')
      return run(pick('scroll',a,['x','y','direction','amount']))
    },
    // 只清理自己启动的进程，不按名称杀未知进程。
    stop(){
      const target=child
      child=null
      if(target){try{target.kill()}catch{}}
    },
  }
}
