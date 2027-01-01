import {createServer} from 'node:http'
import {randomBytes,randomUUID,timingSafeEqual} from 'node:crypto'
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs'
import {mkdir,readFile,readdir,rm,stat,writeFile} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {storagePath} from './store.mjs'
import {outwardName} from './managed.mjs'
// 用双引号：ipc.test.mjs 的依赖收集只认单引号且不支持子目录；此文件由 packaging.test.mjs 按目录映射检查。
import {pngSize,redactRects} from "./desktop/png.mjs"
import {createDesktopCache} from "./desktop/cache.mjs"
import {planFormFill} from "./desktop/forms.mjs"
import {matchReflex} from "./desktop/reflex.mjs"
import {buildMarks,renderMarks} from "./desktop/som.mjs"

// 桌面操控的服务端核心：授权、风险策略、停止、脱敏、截图涂黑、审计都在这里完成，
// 平台适配器只负责执行动作，助手只能拿到这里处理后的结果。
// 输入动作一律在后台定向到指定窗口，不占用用户的鼠标键盘，也不切换前台窗口。
const READ=['status','listWindows','getTree','screenshot','profileList','formPlan','reflex']
const CONTROL=['focus','click','type','key','scroll']
const CAPTURE_ID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const STOPPED='已停止桌面操控，请在 Pharness 中恢复。'
const CANCELLED='用户未确认该桌面操作，已取消。'
const NO_TARGET='没有可操作的目标窗口，请先给出 windowId 或调用 focus_window'
const MAX_TEXT=10000

// ---- 风险判定（纯函数）----
const SENSITIVE_TEXT=/密码|口令|验证码|支付|付款|转账|银行卡|信用卡|身份证|password|passwd|otp|verification code|card number|seed phrase/i
const RISKY_NAME=/删除|卸载|格式化|清空|重置|支付|付款|购买|转账|确认订单|delete|remove|uninstall|format|erase|pay|purchase|reset/i
const RISKY_WINDOW=/设置|Settings|系统偏好|控制面板|注册表|regedit|任务管理器|Task Manager|终端|Terminal|命令提示符|PowerShell|银行|支付|支付宝|微信支付|checkout|UAC|用户账户控制/i
const RISKY_KEYS=['enter','return','delete','backspace']
const MODIFIERS=['ctrl','control','alt','option','cmd','command','meta','win','super']
const NAVIGATION=['tab','esc','escape','up','down','left','right','home','end','pageup','pagedown']
const PLACEHOLDER=/\{\{\s*([\p{L}\p{N}_-]{1,40})\s*\}\}/gu
const lower=v=>String(v??'').trim().toLowerCase()
// 占位符里的字段名（如 {{身份证}}）不是敏感值，判断前先去掉。
const sensitiveText=text=>SENSITIVE_TEXT.test(String(text??'').replace(PLACEHOLDER,''))

export function assessRisk({op,args={},element=null,windowInfo=null}){
 if(!CONTROL.includes(op))return {risk:'read',reason:''}
 // Pharness 自己的窗口里有授权、风险设置和待确认按钮，助手不能替用户点。
 if(windowInfo&&(/^pharness(\.exe)?$/i.test(windowInfo.app||'')||windowInfo.title==='Pharness'))return {risk:'block',reason:'self'}
 if(op==='type'&&element?.password)return {risk:'block',reason:'password'}
 if(op==='type'&&sensitiveText(args.text))return {risk:'guard',reason:'sensitive_text'}
 if(op==='click'&&RISKY_NAME.test(element?.name||''))return {risk:'guard',reason:'risky_target'}
 if(windowInfo&&(RISKY_WINDOW.test(windowInfo.title||'')||RISKY_WINDOW.test(windowInfo.app||'')))return {risk:'guard',reason:'risky_window'}
 if(op==='key'){
   const key=lower(args.key),modified=(args.modifiers||[]).some(m=>MODIFIERS.includes(lower(m)))
   if(RISKY_KEYS.includes(key)||modified&&!NAVIGATION.includes(key))return {risk:'guard',reason:'risky_key'}
 }
 // 没有目标控件时文字按键盘输入，换行等同回车，与 key enter 同样处理。
 if(op==='type'&&args.ref==null&&/[\r\n]/.test(String(args.text??'')))return {risk:'guard',reason:'risky_key'}
 return {risk:'control',reason:''}
}

// ---- 登录、密码、两步验证与人机验证识别（纯函数）----
// 规则：只看当前目标窗口标题、密码框角色与可见控件文字；不读正文（Document/Paragraph/长段文字/输入框值），
// 普通页面右上角单个“登录”按钮或编辑器文档标题提到“密码”不触发。
const BODY_ROLE=/document|paragraph|article|webarea|scrollarea|rich/i
const PWD_ROLE=/^(?:axsecuretextfield|password\s*text|passwordbox)$/i
const EDIT_ROLE=/^(?:edit|axtextfield|entry|textbox|text\s*box|editbar|input)$/i
const BTN_ROLE=/^(?:button|push\s*button|axbutton|hyperlink|link|axlink|submit)$/i
const CHECK_ROLE=/^(?:checkbox|check\s*box|axcheckbox)$/i
const DOC_TITLE=/\.(?:md|txt|docx?|pdf|json|ya?ml|js|ts|py)\b|记事本|notepad|文档|笔记|教程|指南|说明|博客|帮助中心/i
const CAPTCHA_TITLE=/\b(?:re?captcha|hcaptcha|turnstile)\b|人机验证|安全验证|行为验证|滑动验证|滑块验证|拼图验证|图形验证码|请解决以下难题|verify (?:you are|that you are) (?:a )?human|are you a robot|i['’]?m not a robot|unusual traffic|just a moment\.\.\.|human verification/i
const CAPTCHA_CTRL=/\b(?:re?captcha|hcaptcha|turnstile)\b|人机验证|安全验证|行为验证|滑动验证|滑块验证|向右滑动|拖动滑块|拼图验证|图形验证码|点选文字|我不是机器人|verify (?:you are|that you are) (?:a )?human|i['’]?m not a robot|are you a robot|human verification|click to verify|slide to verify|press and hold/i
const CAPTCHA_INPUT=/图形验证码|图片验证码|图形码|\bcaptcha\b/i
const CAPTCHA_REFRESH=/换一张|刷新验证码|看不清|reload captcha|new captcha/i
const TFA_TITLE=/两步验证|双重验证|二次验证|身份验证|手机验证|短信验证|邮箱验证|安全校验|two[- ]factor|2[- ]?step verification|multi[- ]factor|\b(?:2fa|mfa|otp|totp)\b|authenticator|verify your identity|enter (?:verification |security )?code/i
const TFA_INPUT=/短信验证码|动态码|动态口令|安全码|校验码|一次性密码|验证码|(?:verification|security|auth(?:entication)?|sms|email|one[- ]time|6[- ]digit|confirm(?:ation)?)\s*code|\b(?:otp|totp|2fa|mfa|passcode)\b/i
const TFA_CTRL=/两步验证|双重验证|二次验证|获取验证码|发送验证码|重新发送验证码|身份验证器|two[- ]factor|2[- ]?step verification|authenticator app|send (?:verification )?code|resend code|verify your identity/i
const LOGIN_TITLE=/(?:^|[\s\-·—|()【】\[\]])(?:账号登录|用户登录|扫码登录|快捷登录|密码登录|安全登录|登录|登入|注册并登录)(?:$|[\s\-·—|()【】\[\]])|(?:账号|用户|扫码|微信|手机|邮箱|快捷|安全)登录$|\b(?:sign\s*in|log\s*in|login|authentication\s+required)\b/i
const LOGIN_WORD=/(?:账号|帐号|用户|扫码|微信|手机|邮箱|快捷|密码|安全)?(?:登录|登入)|sign\s*in|log\s*in|login|authentication\s+required/i
const PWD_TITLE=/输入密码|请输入密码|密码验证|解锁|enter\s+(?:your\s+)?password|unlock\s+(?:vault|keyring|safe)|passphrase/i
const ACCOUNT_INPUT=/账号|帐号|用户名|登录名|手机号|手机|邮箱|电子邮件|\b(?:account|username|user\s*name|user\s*id|login|email|e-?mail|phone|mobile)\b/i
const LOGIN_BTN=/^(?:登录|登入|立即登录|安全登录|确认登录|下一步|继续登录|sign\s*in|log\s*in|login|continue|next)$/i
const LOGIN_STRONG_BTN=/^(?:登录|登入|立即登录|安全登录|确认登录|账号登录|扫码登录|密码登录|sign\s*in|log\s*in|login)$/i
const QR_LOGIN=/扫码登录|二维码登录|微信扫码|scan\s+(?:qr\s*)?code\s+to\s+(?:sign|log)\s*in|qr\s*code\s*login/i
const HANDOFF_LABEL={captcha:'人机验证',two_factor:'两步验证',login:'登录',password:'输入密码'}
const handoffMessage=(reason,title)=>'目标窗口「'+(title||'当前窗口')+'」正在'+(HANDOFF_LABEL[reason]||'验证')+'，已暂停操作，请你来完成。完成后请点击「继续」。'

// 标题或小标签几乎就是这几个字才算；“Login issue #12”“身份验证流程设计”这类提到而已的不算。
const MENTION=/流程|设计|需求|文档|方案|讨论|测试|说明|记录|问题|教程|报告|代码|改版|\b(?:issues?|bugs?|tests?|docs?|flows?|specs?|guides?|design|logs?)\b|\.(?:[cm]?[jt]sx?|py|md|html?|css|json|go|rs|java|php|vue|txt|docx?|pdf)\b/i
const mostly=(text,re)=>String(text??'').split(/\s*[-–—|·【】\[\]()（）]\s*/).some(s=>re.test(s)&&!MENTION.test(s)&&
 s.replace(new RegExp(re.source,re.flags.includes('g')?re.flags:re.flags+'g'),'').replace(/\b(?:to|with|at)\b.*$/i,'').replace(/authentication|required|\b(?:page|please|your|the)\b|页面|请|一下|您的|你的/gi,'').replace(/[\s:：,，.。!！?？…]/g,'').length<=4)
export function detectDesktopHandoff({windowInfo=null,nodes=[]}={}){
 const title=String(windowInfo?.title??'').trim()
 const docTitle=DOC_TITLE.test(title)
 const list=Array.isArray(nodes)?nodes:[]
 const pwdBoxes=[],edits=[],offscreenEdits=[],buttons=[],checks=[],labels=[]
 for(const n of list){
  if(!n)continue
  const role=String(n.role??'').trim(),name=String(n.name??'').trim()
  const enabled=n.enabled!==false
  const isPwd=enabled&&(Boolean(n.password)||PWD_ROLE.test(role))
  const isEdit=isPwd||enabled&&(EDIT_ROLE.test(role)||role==='text')
  if(n.visible===false){
   // 滚动出视口的普通输入框仍带有效尺寸，不属于“全窗只有密码框”的解锁弹窗；若滚出的是账号框，反而仍是登录页。
   if(isEdit&&!isPwd&&n.w>0&&n.h>0)offscreenEdits.push({n,name,isPwd:false})
   continue
  }
  if(isPwd)pwdBoxes.push({n,name})
  if(isEdit)edits.push({n,name,isPwd})
  if(enabled&&BTN_ROLE.test(role))buttons.push({n,name})
  if(enabled&&CHECK_ROLE.test(role))checks.push({n,name})
  if(!BODY_ROLE.test(role)&&name&&name.length<=60&&!/[。！？]/.test(name.slice(0,-1)))labels.push({n,name})
 }
 // 按钮和勾选框上的字直接算；普通文字要几乎就是那句话，网页小标题提到“人机验证”不算。
 const ctrlTexts=[...checks,...buttons].map(x=>x.name),shown=re=>ctrlTexts.some(t=>re.test(t))||labels.some(l=>mostly(l.name,re))
 if(!docTitle&&CAPTCHA_TITLE.test(title))return {reason:'captcha'}
 if(shown(CAPTCHA_CTRL))return {reason:'captcha'}
 if(edits.some(e=>CAPTCHA_INPUT.test(e.name)))return {reason:'captcha'}
 if(edits.some(e=>/验证码|校验码|verification code|security code/i.test(e.name))&&[...ctrlTexts,...labels.map(l=>l.name)].some(t=>CAPTCHA_REFRESH.test(t)))return {reason:'captcha'}
 if(!docTitle&&mostly(title,TFA_TITLE))return {reason:'two_factor'}
 if(edits.some(e=>TFA_INPUT.test(e.name)))return {reason:'two_factor'}
 if(shown(TFA_CTRL)&&(edits.length>0||shown(/两步验证|双重验证|二次验证|two[- ]factor|2[- ]?step verification|verify your identity/i)))return {reason:'two_factor'}
 const hasAccount=edits.some(e=>!e.isPwd&&ACCOUNT_INPUT.test(e.name))
 if(pwdBoxes.length>0){
  if(hasAccount||offscreenEdits.some(e=>ACCOUNT_INPUT.test(e.name))||buttons.some(b=>LOGIN_BTN.test(b.name))||(!docTitle&&LOGIN_TITLE.test(title))||labels.some(l=>/登录|登入|sign\s*in|log\s*in|login/i.test(l.name)))return {reason:'login'}
  if(edits.every(e=>e.isPwd)&&!offscreenEdits.length||(!docTitle&&PWD_TITLE.test(title))||labels.some(l=>/请输入密码|输入密码|解锁|enter.*password|unlock/i.test(l.name)))return {reason:'password'}
 }
 if(hasAccount&&buttons.some(b=>LOGIN_STRONG_BTN.test(b.name)))return {reason:'login'}
 if(!docTitle&&mostly(title,LOGIN_WORD))return {reason:'login'}
 if(labels.some(l=>QR_LOGIN.test(l.name))&&!docTitle)return {reason:'login'}
 if(!docTitle&&mostly(title,PWD_TITLE))return {reason:'password'}
 return null
}

// ---- 脱敏（纯函数）----
// 单字值不参与比对，否则会把普通文本大面积遮住。多行值同时比对不同换行写法。
function needles(values){
 const list=Array.isArray(values)?values:Object.values(values??{})
 const out=new Set()
 for(const value of list){
   if(typeof value!=='string')continue
   for(const v of [value,value.trim(),...['\n','\r\n','\r'].map(eol=>value.replace(/\r\n|\r|\n/g,eol))])if(v.trim().length>=2)out.add(v)
 }
 return [...out].sort((a,b)=>b.length-a.length)
}
export function sanitizeText(text,profileValues=[]){
 if(typeof text!=='string'||!text)return text
 for(const value of needles(profileValues))text=text.split(value).join('•••')
 return text
   .replace(/(?<![0-9])\d{17}[\dXx](?![0-9])/g,s=>'•'.repeat(s.length-4)+s.slice(-4))
   // 16 至 19 位卡号，可按四位一组用空格或短横线分隔。
   .replace(/(?<![0-9])(?:\d{4}[ -]?){3}\d{4}(?:[ -]?\d{1,3})?(?![0-9])/g,s=>'••••'+s.replace(/\D/g,'').slice(-4))
   .replace(/(?<![0-9])1[3-9]\d{9}(?![0-9])/g,s=>s.slice(0,3)+'••••'+s.slice(-4))
   .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g,s=>s[0]+'•••'+s.slice(s.indexOf('@')))
}
export function expandPlaceholders(text,values={}){
 let count=0
 return text.replace(PLACEHOLDER,(_,name)=>{
   if(++count>20)throw Error('占位符过多')
   if(!Object.hasOwn(values,name))throw Error('本地资料夹中没有字段：'+name)
   return values[name]
 })
}

const clip=(v,max)=>{const s=Array.from(String(v??''));return s.length>max?s.slice(0,max).join(''):s.join('')}
const invalid=()=>Error('参数无效')
// 只放行写给用户看的中文消息，路径、堆栈和命令输出一律不外传。
function publicMessage(e,fallback){
 const text=typeof e?.message==='string'?e.message:''
 return /\p{Script=Han}/u.test(text)&&text.length<=120&&!/[\r\n]|(?<![a-z])[a-z]:[\\/]|\\\\|\/(users|home|root|tmp|var|private|opt|etc|mnt)\//i.test(text)?text:fallback
}
// 携带审计结论的拒绝，统一在 call 的出口写入审计。
const refuse=(message,decision,extra={})=>Object.assign(Error(message),{audit:{decision,...extra}})

const METHODS=['status','listWindows','getTree','screenshot','focus','click','type','key','scroll']
const unsupported={platform:process.platform,status:()=>({read:false,control:false,tree:false,details:['当前平台桌面适配不可用']}),watchEsc:()=>({supported:false,active:false,reason:'unsupported',stop(){}})}
for(const name of METHODS.slice(1))unsupported[name]=()=>{throw Object.assign(Error('当前平台桌面适配不可用'),{code:'unsupported'})}
const usable=x=>x&&METHODS.every(name=>typeof x[name]==='function')
async function loadAdapter(){
 const name=process.platform==='win32'?'win':process.platform==='darwin'?'darwin':'linux'
 // 路径必须拼接：打包检查按字面量收集依赖，不能要求其他平台的文件存在。
 try{
   const made=(await import(new URL('./desktop/'+name+'.mjs',import.meta.url))).createAdapter({})
   if(usable(made))return made
 }catch{}
 return unsupported
}

export function desktop(store,options={}){
 const dataDir=join(options.dataDir||dirname(storagePath()),'desktop')
 const capturesDir=options.capturesDir||join(dataDir,'captures')
 const confirmTimeoutMs=options.confirmTimeoutMs??60000
 const maxCaptures=options.maxCaptures??200
 const pad=options.redactPad??4
 const now=options.now||Date.now
 // targets：每个对话用 focus 选定的虚拟目标窗口，与系统的前台窗口无关。
 const pending=new Map(),trees=new Map(),targets=new Map(),handoffs=new Map(),handoffAck=new Map()
 let stopped=false,stoppedBy='',closed=false,loading,loadedAdapter=null,windowCache=null,statusCache=null,server=null,ipcToken='',queue=Promise.resolve()
 let activeOps=0,escWatcher=null,escStarting=null,lastOpAt=0,lastChat=null,lingerTimer=null
 // 两步之间模型在想下一步时也算“正在操作”，不然那几秒按 Esc 没有反应：这一轮回答没结束就继续听，最多等两分钟；认不出是哪一轮的只多听几秒。
 const ESC_TURN_MS=options.escTurnMs??120000,ESC_TAIL_MS=options.escTailMs??5000
 const operating=()=>activeOps>0||!!lastOpAt&&now()-lastOpAt<(options.turnActive?.(lastChat)?ESC_TURN_MS:ESC_TAIL_MS)
 function linger(){
   clearTimeout(lingerTimer);lingerTimer=null
   if(activeOps>0||closed||stopped)return
   if(!operating()){stopEscWatch();return}
   lingerTimer=setTimeout(linger,Math.min(1000,ESC_TAIL_MS));lingerTimer.unref?.()
 }
 let escState={supported:false,active:false,available:false,reason:''}

 const adapter=()=>loading??=(options.adapter?Promise.resolve(usable(options.adapter)?options.adapter:unsupported):loadAdapter()).then(x=>(loadedAdapter=x))
 // 接管输入的适配器与后台适配器分开加载：后台路径不导入 drive-win.mjs。
 let driveLoading,loadedDrive=null
 const driveApi=()=>driveLoading??=(options.driveAdapter!==undefined
   ?Promise.resolve(options.driveAdapter||null)
   :import('./desktop/drive-win.mjs').then(m=>m.createDriveAdapter()).catch(()=>null)).then(x=>(loadedDrive=x))
 // 返回 true 表示不需要坐标；返回 null 表示无法确定位置，必须拒绝执行。
 function drivePoint(op,plan){
   if(op==='key')return true
   const send=plan.send
   if(Number.isSafeInteger(send.x)&&Number.isSafeInteger(send.y))return true
   const w=plan.window
   const base=w&&Number.isSafeInteger(w.x)&&Number.isSafeInteger(w.y)?w:null
   if(!base)return null
   if((op==='click'||op==='type')&&send.ref!=null){
     const e=plan.element
     if(!e||!Number.isFinite(e.x)||!Number.isFinite(e.y))return null
     return {x:Math.round(base.x+e.x+(Number.isFinite(e.w)?e.w:0)/2),y:Math.round(base.y+e.y+(Number.isFinite(e.h)?e.h:0)/2)}
   }
   if(op==='click')return null
   if(!Number.isFinite(w.w)||!Number.isFinite(w.h))return null
   return {x:Math.round(base.x+w.w/2),y:Math.round(base.y+w.h/2)}
 }
 function prefs(){const p=store.call({op:'desktopPrefs'});return {mode:p.desktop,risk:p.risk,image:p.image,drive:p.drive,onboarded:p.onboarded,closeAction:p.closeAction}}
 const profileValues=()=>store.call({op:'desktopProfileValues'}).values
 // 对话不存在时由存储层抛出「当前对话不存在」。
 function levelOf(chat,mode){
   const {level}=store.call({op:'desktopGrantGet',chat})
   return mode==='off'||level==='none'?null:level??(mode==='ask'?null:mode)
 }
 // 动作已经发生时，审计写入失败不能反过来让调用报错；关闭后的迟到写入同样忽略。
 function audit(chat,{op,risk,decision,target='',detail='',via=''}){
   try{store.call({op:'desktopAuditAdd',chat,action:clip(op||'unknown',40),risk,decision,target,detail,via})}catch{}
 }

 // 状态查询在 Windows 上要启动一次进程，短时间内的重复查询共用结果。
 function capabilities(){
   if(statusCache&&now()-statusCache.at<5000)return statusCache.value
   const value=(async()=>{
     try{
       const s=await (await adapter()).status()
       return {read:!!s.read,control:!!s.control,tree:!!s.tree,details:Array.isArray(s.details)?s.details.map(String):[]}
     }catch{return {read:false,control:false,tree:false,details:['桌面适配不可用']}}
   })()
   statusCache={at:now(),value}
   return value
 }

 // ---- 窗口与界面树缓存（保存未脱敏的原始信息，只在本机使用）----
 async function refreshWindows(){
   const result=await (await adapter()).listWindows()
   windowCache={at:now(),list:Array.isArray(result?.windows)?result.windows:[]}
   return windowCache.list
 }
 // 窗口的标题与位置随时会变，因此缓存只在很短时间内有效；刷新失败时退回旧结果。
 async function windows(force=false){
   if(!force&&windowCache&&now()-windowCache.at<2000)return windowCache.list
   try{return await refreshWindows()}
   catch(e){if(e?.code==='secure_desktop')throw e;return windowCache?.list||[]}
 }
 const sameId=(a,b)=>a!=null&&b!=null&&String(a)===String(b)
 // 指定的窗口不在缓存里时再刷新一次，可能是刚打开的。
 async function windowsFor(windowId){
   const list=await windows()
   return windowId==null||list.some(w=>sameId(w.id,windowId))?list:windows(true)
 }
 const inside=(r,x,y)=>x>=r.x&&y>=r.y&&x<r.x+r.w&&y<r.y+r.h
 // 坐标处的命中控件：可用、未隐藏、范围包含该点的最小控件；面积相同取树中靠后（更深）的，与适配器的选取规则一致。
 function hitAt(tree,x,y){
   let best=null,area=Infinity
   for(const e of tree?.elements.values()||[]){
     if(!e.enabled||!e.visible||!(e.w>0&&e.h>0)||!inside(e,x,y))continue
     if(e.w*e.h<=area){area=e.w*e.h;best=e}
   }
   return best
 }
 function rememberTree(chat,windowId,nodes){
   const mine=trees.get(chat)||new Map()
   trees.delete(chat);trees.set(chat,mine)
   mine.delete(String(windowId))
   mine.set(String(windowId),{windowId,elements:new Map(nodes.map(n=>[String(n.ref),
     {password:!!n.password,role:String(n.role??''),name:String(n.name??''),enabled:n.enabled!==false,visible:n.visible!==false,x:n.x,y:n.y,w:n.w,h:n.h}]))})
   while(mine.size>4)mine.delete(mine.keys().next().value)
   while(trees.size>50)trees.delete(trees.keys().next().value)
 }
 const treeOf=(chat,windowId)=>trees.get(chat)?.get(String(windowId))
 // 同一窗口、同一位置、同一参数下的界面树短时间内复用；任何输入动作之后立即作废。
 // 截图涂黑不走这里：它每次都重新读取，不拿缓存当依据。
 const treeCache=createDesktopCache({maxEntries:8})
 async function readTree(chat,args,{fresh=false}={}){
   const list=fresh?await windows(true):await windowsFor(args.windowId)
   const win=list.find(w=>sameId(w.id,args.windowId))
   const rect=win?{x:win.x,y:win.y,w:win.w,h:win.h}:undefined
   const key=String(args.windowId)+'|'+JSON.stringify([args.maxDepth??null,args.maxNodes??null])
   const cached=fresh?null:treeCache.getTree(key,{rect})
   const result=cached??await (await adapter()).getTree(args)
   if(!cached)treeCache.setTree(key,result,{rect})
   const nodes=Array.isArray(result?.nodes)?result.nodes:[]
   rememberTree(chat,args.windowId,nodes)
   return nodes
 }
 const ACK_MS=options.handoffAckMs??300000
 // 判定登录/密码/两步验证/人机验证；界面已无特征时自动解除，用户点“继续”后仅对同一原因放行。
 function checkHandoff(chat,windowInfo,nodes,windowId,values){
   const hit=detectDesktopHandoff({windowInfo,nodes})
   const key=chat+':'+String(windowId)
   if(!hit){
     handoffAck.delete(key)
     if(handoffs.has(chat)&&sameId(handoffs.get(chat).windowId,windowId))handoffs.delete(chat)
     return null
   }
   // “继续”是对眼前这个界面说的：一段时间没用到就失效，以后再出现登录页重新暂停。
   const ack=handoffAck.get(key)
   if(ack?.reason===hit.reason&&now()-ack.at<ACK_MS){ack.at=now();return null}
   handoffAck.delete(key)
   const windowTitle=sanitizeText(String(windowInfo?.title??''),values)
   const info={windowId,windowTitle,reason:hit.reason,detectedAt:now(),message:handoffMessage(hit.reason,windowTitle)}
   handoffs.set(chat,info)
   return info
 }
 function cleanNode(node,values){
   const text=v=>clip(sanitizeText(String(v??''),values),2000)
   return {...node,name:text(node.name),value:node.password?'':text(node.value)}
 }
 function isSensitive(node,values){
   if(node.password)return true
   const value=String(node.value??'')
   if([String(node.name??''),value].some(v=>sanitizeText(v,values)!==v))return true
   return value!==''&&/edit|textfield|document/.test(lower(node.role))
 }

 // ---- 参数准备 ----
 const id=v=>{if(Number.isSafeInteger(v)||typeof v==='string'&&v&&v.length<=64)return v;throw invalid()}
 const count=(v,max)=>{if(!Number.isSafeInteger(v)||v<1)throw invalid();return Math.min(v,max)}
 function point(a){
   if(a.x==null&&a.y==null)return {}
   if(!Number.isFinite(a.x)||!Number.isFinite(a.y))throw invalid()
   return {x:a.x,y:a.y}
 }
 // 审计与确认只记录未展开的原文；命中敏感词时只留开头。
 const preview=text=>sensitiveText(text)?clip(text,40)+'…':text

 async function prepare(chat,op,a,values){
   // 准备动作时一律重新读取界面树：缓存只服务连续的只读查询。
   if(CONTROL.includes(op))treeCache.invalidate()
   const send={},plan={send,element:null,window:null,target:'',detail:'',summary:'',textPreview:''}
   if(a.windowId!=null)send.windowId=id(a.windowId)
   if(op==='getTree'){
     if(send.windowId==null)throw invalid()
     // 上限与适配器解析 ref 时的遍历范围一致，超出后编号会对不上。
     if(a.maxDepth!=null)send.maxDepth=count(a.maxDepth,6)
     if(a.maxNodes!=null)send.maxNodes=count(a.maxNodes,200)
   }
   if(op==='screenshot'&&a.markImage!=null)send.markImage=a.markImage===true
   if(op==='formPlan'&&send.windowId==null)throw invalid()
   if(op==='reflex'){
     if(typeof a.input!=='string'||!a.input.trim()||a.input.length>40)throw invalid()
     plan.detail=clip(a.input,60)
     send.input=a.input
   }
   if(op==='screenshot'||op==='getTree'||op==='formPlan'){
     // 选定过目标的对话默认截取目标窗口，而不是用户正在用的前台窗口。
     if(op==='screenshot'&&send.windowId==null&&targets.has(chat))send.windowId=targets.get(chat)
     const list=op==='getTree'?windowCache?.list||[]:await windowsFor(send.windowId)
     plan.window=list.find(w=>send.windowId==null?w.active:sameId(w.id,send.windowId))||null
     if(send.windowId==null&&plan.window)send.windowId=plan.window.id
     plan.target=sanitizeText(plan.window?.title||'',values)
   }
   if(!CONTROL.includes(op))return plan

   if(op==='focus'&&send.windowId==null)throw invalid()
   if(op==='type'){
     if(typeof a.text!=='string'||!a.text||a.text.length>MAX_TEXT)throw invalid()
     plan.detail=preview(a.text);plan.textPreview=clip(plan.detail,200)
     send.text=expandPlaceholders(a.text,values)
     if(!send.text||send.text.length>MAX_TEXT)throw invalid()
   }
   if(op==='key'){
     if(typeof a.key!=='string'||!a.key.trim()||a.key.length>32)throw invalid()
     if(a.modifiers!=null&&(!Array.isArray(a.modifiers)||a.modifiers.length>8||a.modifiers.some(m=>typeof m!=='string'||m.length>16)))throw invalid()
     send.key=lower(a.key);send.modifiers=(a.modifiers||[]).map(lower)
     plan.detail='按键 '+[...send.modifiers,send.key].join('+')
   }
   if(op==='scroll'){
     if(!['up','down','left','right'].includes(a.direction)||!Number.isSafeInteger(a.amount)||a.amount<1||a.amount>100)throw invalid()
     Object.assign(send,{direction:a.direction,amount:a.amount},point(a))
     plan.detail='滚动 '+a.direction+' '+a.amount
   }
   if(op==='click')Object.assign(send,point(a))
   if((op==='click'||op==='type')&&a.ref!=null)send.ref=String(id(a.ref))
   if(op==='click'&&send.ref==null&&send.x==null)throw invalid()

   // 确定目标窗口。控件编号只在它所属的树里有意义，因此带 ref 时先看最近读取的树；其余先看 focus 选定的窗口。
   // 都没有时报错，不会落到用户正在用的前台窗口。
   const latest=[...trees.get(chat)?.values()||[]].at(-1)?.windowId
   send.windowId??=send.ref!=null?latest??targets.get(chat):targets.get(chat)??latest
   if(send.windowId==null)throw Error(NO_TARGET)
   // 动手前都重新看一眼窗口：网页能在同一个窗口里换成登录页，之前读到的说明不了现在。滚动只在已经暂停时才重看。
   const needFresh=['click','type','key'].includes(op)||op==='scroll'&&handoffs.has(chat)
   const list=needFresh?await windows(true):await windowsFor(send.windowId)
   plan.window=list.find(w=>sameId(w.id,send.windowId))||null
   // 列表可用却找不到该窗口时无法判断风险，不执行。
   if(!plan.window&&list.length)throw Error('窗口不存在或已关闭，请重新列出窗口')
   if(send.ref!=null){
     // 助手是按它上次读到的树选的编号，不能拿新树里同编号的控件顶替；对不上由适配器按 expect 拒绝。
     if(!treeOf(chat,send.windowId)?.elements.has(send.ref))try{await readTree(chat,{windowId:send.windowId},{fresh:needFresh})}catch(e){if(e?.code==='secure_desktop')throw e}
     plan.element=treeOf(chat,send.windowId)?.elements.get(send.ref)||null
     // 让适配器核对目标仍是判断过的那个控件，避免界面变化后点到别处。
     if(plan.element)send.expect={role:plan.element.role,name:plan.element.name}
   }
   if(op==='click'&&send.ref==null){
     // 坐标点击：缓存的树可能早于界面变化或根本没读过，因此每次重新读取，只用这次读到的结果判断命中控件。
     // 读取失败时不退回旧缓存，只按窗口标题判断风险。
     let fresh=null
     try{plan.nodes=await readTree(chat,{windowId:send.windowId},{fresh:true});fresh=treeOf(chat,send.windowId)}catch(e){if(e?.code==='secure_desktop')throw e}
     plan.element=hitAt(fresh,send.x,send.y)
     // expect 协议（适配器据此核对实际要点的控件，不一致即拒绝且不执行动作）：
     //   {role,name}：调用方按该控件判断过风险，适配器选中的必须是它；
     //   null：调用方没有确认过任何控件（读树失败或坐标处没有控件），只按窗口判断过风险，适配器不得对具体控件执行动作；
     //   字段不存在：不要求核对（只出现在按 ref 操作且树里找不到该控件时，沿用原有行为）。
     send.expect=plan.element?{role:plan.element.role,name:plan.element.name}:null
   }
   if(needFresh&&!(op==='click'&&send.ref==null)){
     try{
       const res=await (await adapter()).getTree({windowId:send.windowId})
       plan.nodes=Array.isArray(res?.nodes)?res.nodes:[]
     }catch(e){
       if(e?.code==='secure_desktop')throw e
       // 之前读得到、现在读不到：不能拿旧内容当现状去按键打字。忘掉旧的，让助手重新读一次。
       if(send.ref==null&&trees.get(chat)?.delete(String(send.windowId)))throw Error('窗口内容刚才没有读到，请重新读取后再操作')
     }
   }

   const title=sanitizeText(plan.window?.title||'',values),name=sanitizeText(plan.element?.name||'',values)
   const where=send.x!=null?'坐标 ('+send.x+', '+send.y+')':''
   plan.target=[title,name||where].filter(Boolean).join(' · ')
   if(op==='click')plan.detail=[send.ref!=null?'控件 '+send.ref:'',where].filter(Boolean).join(' ')
   plan.summary=clip({focus:'选定目标窗口「'+title+'」',click:'点击'+(name?'「'+name+'」':where||'控件'),
     type:'在'+(title?'「'+clip(title,30)+'」':'目标窗口')+'输入文字',key:plan.detail.replace('按键','按下'),scroll:plan.detail}[op],80)
   plan.title=title
   return plan
 }

 // ---- 待确认 ----
 function settle(item,allow){
   if(!pending.delete(item.id))return
   clearTimeout(item.timer)
   // 取消时立即写审计，关闭服务时数据库随后就会关闭。
   if(!allow)audit(item.chat,{...item.record,risk:'guard',decision:'cancelled'})
   item.resolve(allow)
 }
 const cancelAll=()=>{for(const item of [...pending.values()])settle(item,false)}
 function confirm(chat,op,plan,record){
   return new Promise(resolve=>{
     const createdAt=now()
     const item={id:randomUUID(),chat,kind:'action',op,summary:plan.summary,detail:clip(plan.detail,2000),textPreview:plan.textPreview,
       windowTitle:plan.title,via:record.via||'',createdAt,expiresAt:createdAt+confirmTimeoutMs,resolve,record}
     item.timer=setTimeout(()=>settle(item,false),confirmTimeoutMs)
     pending.set(item.id,item)
   })
 }
 // 监听可能自己断掉（进程被重启、系统拒绝）：不能还说“正在听”，下一步操作时重新装上。
 const escDead=()=>!!escWatcher&&escWatcher.alive?.()===false
 function stopEscWatch(){
   const w=escWatcher;escWatcher=null
   if(escState.active)escState={...escState,active:false}
   try{w?.stop?.()}catch{}
 }
 // 只在 AI 正在操作电脑的这一轮里监听物理 Esc（两步之间也算）；监听失败不阻断动作，如实记为 Esc 不可用。
 async function startEscWatch(){
   if(escDead())stopEscWatch()
   if(escWatcher||closed||stopped||!operating())return
   if(escStarting){await escStarting;return}
   escStarting=(async()=>{
     try{
       const a=await adapter()
       if(typeof a.watchEsc!=='function'){escState={supported:false,active:false,available:false,reason:'unsupported'};return}
       const res=await a.watchEsc(()=>{
         if(!operating()||stopped||closed)return
         stop({by:'esc'})
         audit(null,{op:'stop',risk:'read',decision:'allowed',detail:'按 Esc 收回控制'})
       })
       if(!operating()||stopped||closed){try{res?.stop?.()}catch{};return}
       if(res?.supported===false){escState={supported:false,active:false,available:false,reason:String(res.reason||'unsupported')};return}
       if(res?.active){escWatcher=res;escState={supported:true,active:true,available:true,reason:''};return}
       try{res?.stop?.()}catch{}
       escState={supported:true,active:false,available:false,reason:String(res?.reason||'failed')}
     }catch{
       escState={supported:true,active:false,available:false,reason:'failed'}
     }
   })()
   try{await escStarting}finally{escStarting=null}
 }
 function stop({by='user'}={}){
   stopped=true
   stoppedBy=by
   clearTimeout(lingerTimer);lastOpAt=0
   stopEscWatch()
   cancelAll()
   // 让适配器立即中断仍在执行的动作。
   if(loadedAdapter)try{loadedAdapter.stop?.()}catch{}
   else if(loading)loading.then(x=>x.stop?.()).catch(()=>{})
   if(loadedDrive)try{loadedDrive.stop?.()}catch{}
   else if(driveLoading)driveLoading.then(x=>x?.stop?.()).catch(()=>{})
   return {stopped}
 }

 // ---- 截图 ----
 async function saveCapture(png){
   const captureId=randomUUID(),file=captureId+'.png'
   await mkdir(capturesDir,{recursive:true,mode:0o700})
   await writeFile(join(capturesDir,file),png,{mode:0o600})
   const others=[]
   for(const name of await readdir(capturesDir)){
     if(name===file||!name.endsWith('.png')||!CAPTURE_ID.test(name.slice(0,-4)))continue
     try{others.push({name,time:(await stat(join(capturesDir,name))).mtimeMs})}catch{}
   }
   others.sort((a,b)=>b.time-a.time)
   for(const old of others.slice(Math.max(0,maxCaptures-1)))await rm(join(capturesDir,old.name),{force:true}).catch(()=>{})
   return captureId
 }
 // 文字识别只是补充来源：界面树看不到的画布文字（图片里的卡号、手机号）同样要涂黑。
 // 只做并集：没有语言包、识别失败或没有敏感词时照旧按界面树结果处理，不因此拒绝发图，也不减少涂黑。
 async function ocrWords(png,values){
  let recognized
  try{recognized=await (await adapter()).ocr?.({png})}catch{return {sensitive:[],all:[]}}
  if(!Array.isArray(recognized?.words))return {sensitive:[],all:[]}
  const sensitive=[],all=[]
  for(const word of recognized.words){
   const text=String(word?.text??'')
   if(!text.trim())continue
   if(![word.x,word.y,word.w,word.h].every(Number.isFinite)||!(word.w>0&&word.h>0))continue
   all.push(word)
   // 同一套判定：掩码后发生变化（资料夹值或内置敏感格式），或命中敏感词。
   if(sanitizeText(text,values)!==text||sensitiveText(text))sensitive.push(word)
  }
  return {sensitive,all}
 }
 // 找不到敏感区域的位置就返回说明文字，由调用方决定不发图；绝不退回原图。
 async function redact(windowId,shot,values){
   const lost={note:'无法定位敏感区域，截图未发送给助手'}
   if(windowId==null||!(await capabilities()).tree)return lost
   let list,tree
   try{
     // 每次都重新读取：先前的树可能早于刚输入的内容、滚动或窗口移动。full 请求不限深度的扫描，适配器可忽略。
     [list,tree]=await Promise.all([windows(true),(await adapter()).getTree({windowId,full:true})])
   }catch{return lost}
   const win=list.find(w=>sameId(w.id,windowId))
   if(!win||!(win.w>0&&win.h>0)||!Array.isArray(tree?.nodes)||!tree.nodes.length||tree.truncated)return lost
   const found=tree.nodes.filter(n=>isSensitive(n,values))
   if(found.some(n=>![n.x,n.y,n.w,n.h].every(Number.isFinite)))return lost
   try{
     const size=pngSize(shot.png),sx=size.width/win.w,sy=size.height/win.h
     const rects=found.filter(n=>n.w>0&&n.h>0).map(n=>({x:Math.floor((n.x-win.x)*sx)-pad,y:Math.floor((n.y-win.y)*sy)-pad,
       w:Math.ceil(n.w*sx)+pad*2,h:Math.ceil(n.h*sy)+pad*2}))
     const {sensitive,all}=await ocrWords(shot.png,values)
     // 识别出的词已经在图像坐标上，直接并入。
     for(const word of sensitive)rects.push({x:Math.floor(word.x)-pad,y:Math.floor(word.y)-pad,w:Math.ceil(word.w)+pad*2,h:Math.ceil(word.h)+pad*2})
     const done=redactRects(shot.png,rects)
     // 编号用：界面树全部节点、识别出的全部词；敏感词已涂黑，编号会避开涂黑区域。
     return {...done,rects,nodes:tree.nodes,words:all,width:size.width,height:size.height,win,sx,sy}
   }catch{return {note:'截图格式无法脱敏，未发送给助手'}}
 }
 async function takeScreenshot(plan,image,values,record){
   const {windowId}=plan.send
   const shot=await (await adapter()).screenshot({windowId})
   if(!Buffer.isBuffer(shot?.png)||!shot.png.length)throw Error('截图失败，没有得到图像')
   const captureId=await saveCapture(shot.png)
   const windowTitle=sanitizeText(String(shot.title||plan.window?.title||''),values)
   const base={captureId,width:shot.width,height:shot.height,windowTitle}
   const picture=png=>({mime:'image/png',data:png.toString('base64')})
   let result
   if(image==='full')result={...base,sent:true,redacted:false,image:picture(shot.png),warning:'原图发送，包含全部画面内容'}
   else if(image==='redacted'){
     const done=await redact(windowId,shot,values)
     if(!done.png)result={...base,sent:false,redacted:false,note:done.note}
     else{
       // 可点控件编号：界面树与文字识别各出一批，涂黑区域不编号；编号画在脱敏后的图上。
       const {win,sx,sy}=done
       const marks=buildMarks({nodes:done.nodes,width:done.width,height:done.height,redactedRects:done.rects,
         windowRect:{x:win.x,y:win.y,w:win.w,h:win.h},
         ocr:done.words.map(o=>({text:o.text,x:win.x+o.x/sx,y:win.y+o.y/sy,w:o.w/sx,h:o.h/sy}))})
       // 编号图按需生成：默认发出的仍是未加标注的脱敏图。
       result={...base,sent:true,redacted:true,redactions:done.redactions,image:picture(plan.send.markImage?renderMarks(done.png,marks):done.png),
         marks:marks.map(m=>({id:m.id,source:m.source,ref:m.ref,role:m.role,label:sanitizeText(m.label,values)}))}
     }
   }else result={...base,sent:false,redacted:false}
   record.target=windowTitle
   record.detail=[shot.png.length+' 字节',shot.width+'x'+shot.height,result.redacted?'涂黑 '+result.redactions+' 处，标记 '+(result.marks?.length||0)+' 个':result.sent?'发送原图':'未发送图像'].join('，')
   return result
 }

 async function execute(chat,op,plan,state,level,values,record){
   if(op==='status')return {level,capabilities:await capabilities()}
   if(op==='profileList')return store.call({op:'desktopProfileList'})
   if(op==='listWindows'){
     const list=await refreshWindows()
     record.target=clip(sanitizeText(list.find(w=>w.active)?.title||'',values),120)
     record.detail='共 '+list.length+' 个窗口'
     return {windows:list.map(w=>({...w,title:sanitizeText(String(w.title??''),values)}))}
   }
   if(op==='getTree'){
     const nodes=await readTree(chat,plan.send,{fresh:handoffs.has(chat)||handoffAck.has(chat+':'+String(plan.send.windowId))})
     const win=windowCache?.list?.find(w=>sameId(w.id,plan.send.windowId))||plan.window
     record.detail='共 '+nodes.length+' 个节点'
     const paused=checkHandoff(chat,win,nodes,plan.send.windowId,values)
     const out={nodes:nodes.map(n=>cleanNode(n,values))}
     if(paused)Object.assign(out,{paused:true,needsHuman:true,handoff:paused})
     return out
   }
   if(op==='formPlan'){
     const nodes=await readTree(chat,plan.send)
     const names=store.call({op:'desktopProfileList'}).names
     const {plan:fill,skipped}=planFormFill(nodes,Array.isArray(names)?names:[])
     const text=v=>sanitizeText(String(v??''),values)
     record.detail='可填 '+fill.length+' 项，跳过 '+skipped.length+' 项'
     // 只给占位符，不给真实值；密码与验证码类字段列在 skipped 里。
     return {plan:fill.map(p=>({...p,label:text(p.label)})),skipped:skipped.map(s=>({...s,label:text(s.label)}))}
   }
   if(op==='reflex'){
     const hit=matchReflex(plan.send.input)
     // 只解析不执行：真正执行仍要经过授权、风险判定和审计。
     if(!hit)return {fast:false,reason:'no_match'}
     if(!READ.includes(hit.op)&&!CONTROL.includes(hit.op))return {fast:false,reason:'unsupported',op:hit.op}
     return {fast:true,op:hit.op,args:hit.args}
   }
   if(op==='screenshot')return takeScreenshot(plan,state.image,values,record)
   return enqueue(async()=>{
     activeOps++;lastChat=chat
     try{
       // 排队期间可能已停止、撤销授权或删除对话。
       const {refusal}=gate(chat,op)
       if(refusal)throw refuse(refusal,'denied')
       const api=plan.send.mode==='drive'?(await driveApi()):await adapter()
       if(plan.send.mode==='drive'&&!api)
         throw refuse('当前平台没有接管输入的实现，本次操作未执行。','failed')
       await startEscWatch()
       // 启动监听期间用户可能已按停止或 Esc。
       const afterWatch=gate(chat,op).refusal
       if(afterWatch)throw refuse(afterWatch,'denied')
       // 动作可能改变窗口标题或打开新窗口，之后重新读取。
       try{
         const done=await api[op](plan.send)
         if(op==='focus'){targets.delete(chat);targets.set(chat,plan.send.windowId);if(targets.size>200)targets.delete(targets.keys().next().value)}
         const via=typeof done?.via==='string'?done.via:plan.send.mode==='drive'?'drive':null
         return via?{ok:true,via}:{ok:true}
       }finally{windowCache=null;treeCache.invalidate()}
     }finally{
       activeOps=Math.max(0,activeOps-1)
       if(activeOps===0&&!stopped){lastOpAt=now();linger()}
     }
   })
 }
 // 只有一套虚拟输入：所有对话的操作排成一队，同一时刻最多执行一个。等待用户确认时不占用队列。
 function enqueue(run){
   const job=queue.then(run)
   queue=job.catch(()=>{})
   return job
 }

 // 返回拒绝原因；允许时为空串。执行前与用户确认后各检查一次。
 function gate(chat,op){
   const state=prefs()
   const level=levelOf(chat,state.mode)
   const refusal=stopped?STOPPED:state.mode==='off'?'桌面操控已关闭，请在 Pharness 的权限设置中开启。'
     :!level?'当前对话尚未授权桌面访问，请在 Pharness 中允许。'
     :level==='read'&&CONTROL.includes(op)?'当前对话只有只读权限，不能执行桌面操作。':''
   return {state,level,refusal}
 }

 // confirmRisky：主 Agent 的有风险动作不直接拦死，而是弹出确认由用户决定。
 async function call(chat,op,args={},{confirmRisky=false,vouch=null}={}){
   if(closed)throw Error('桌面服务已关闭')
   store.call({op:'desktopGrantGet',chat})
   if(op==='stop'){
     stop({by:'agent'})
     audit(chat,{op,risk:'read',decision:'allowed'})
     return {stopped:true}
   }
   const known=READ.includes(op)||CONTROL.includes(op)
   const record={op:typeof op==='string'?op:'unknown',risk:READ.includes(op)?'read':'control',target:'',detail:''}
   let decision='allowed'
   try{
     const {state,level,refusal}=gate(chat,op)
     if(confirmRisky&&state.risk==='guard')state.risk='ask'
     if(refusal)throw refuse(refusal,'denied')
     if(!known)throw refuse('未知桌面操作','failed')
     if(!args||typeof args!=='object'||Array.isArray(args))throw invalid()
     const values=profileValues()
     const plan=await prepare(chat,op,args,values)
     Object.assign(record,{target:clip(plan.target,120),detail:plan.detail})
     // 判断用原文，不用展开后的真实值。
     let {risk,reason}=assessRisk({op,args:{...plan.send,text:args.text},element:plan.element,windowInfo:plan.window})
     // 全托管时没人逐步看着：点“发布、发送、付款”这类按钮要用户本人确认。
     if(vouch&&risk==='control'&&op==='click'&&outwardName(plan.element?.name)){risk='guard';reason='outward';state.risk='ask'}
     record.risk=risk
     // 接管输入会移动真实指针并抢占前台：只在显式开启时启用，并且每次都要人在场确认。
     const drive=state.drive==='on'&&CONTROL.includes(op)&&op!=='focus'
     if(drive)plan.send.mode='drive'
     if(risk==='block'){
       if(op==='type')record.detail=''
       throw refuse(reason==='self'?'不能操作 Pharness 自己的窗口，请由用户本人处理。':'密码框不允许自动输入。','blocked')
     }
     // 点击、输入、按键前：目标窗口处在登录、输入密码、两步验证或人机验证时暂停并交给用户。
     if(['click','type','key'].includes(op)||op==='scroll'&&handoffs.has(chat)){
       const nodes=plan.nodes??[...(treeOf(chat,plan.send.windowId)?.elements.values()||[])]
       const paused=checkHandoff(chat,plan.window,nodes,plan.send.windowId,values)
       if(paused){
         audit(chat,{...record,risk:'guard',decision:'blocked',detail:paused.message})
         return {ok:false,paused:true,needsHuman:true,...paused}
       }
     }
     if(risk==='guard'&&state.risk==='guard')
       throw refuse('该操作被本地安全策略拦截，如需执行请在 Pharness 的桌面设置中调整风险处理方式。','blocked')
     if(drive){
       // 没有接管实现时直接拒绝：绝不退回后台路径冒充接管，也不先问用户再失败。
       if(!(await driveApi()))throw refuse('当前平台没有接管输入的实现，本次操作未执行。','failed')
       // 物理输入没有 ref 解析能力：先在这里把控件换算成屏幕坐标，换算不出来就拒绝，不猜位置。
       const point=drivePoint(op,plan)
       if(point===null)throw refuse('接管输入需要明确的屏幕坐标，无法确定目标位置，本次操作未执行。','failed')
       if(point!==true)Object.assign(plan.send,point)
       record.via='drive'
     }
     if(drive||(risk==='guard'&&state.risk==='ask')){
       // 全托管时，按回车这类操作交给互审；付款、删除按钮和系统设置窗口仍要用户本人点。
       const vouched=!drive&&reason==='risky_key'&&!!vouch&&await vouch({op,target:record.target,detail:record.detail,keys:clip([...(args.modifiers??[]),args.key??''].join('+'),60)})
       if(!vouched&&!await confirm(chat,op,plan,record))throw refuse(CANCELLED,'cancelled',{logged:true})
       // 等待期间可能已停止、关闭、撤销授权或删除对话。
       let after
       try{after=gate(chat,op).refusal}catch{after='gone'}
       if(after||closed)throw refuse(CANCELLED,'cancelled')
       decision='confirmed'
     }
     const result=await execute(chat,op,plan,state,level,values,record)
     // 读取期间用户按了停止：结果不再交给助手。
     if(stopped&&READ.includes(op))throw refuse(STOPPED,'denied')
     audit(chat,{...record,decision})
     return result
   }catch(e){
     let failure=e
     if(!e?.audit){
       if(stopped)failure=refuse(STOPPED,'cancelled')
       else if(e?.code==='password_field'){record.detail='';failure=refuse('密码框不允许自动输入，已阻止。','blocked',{risk:'block'})}
       else if(e?.code==='secure_desktop')failure=refuse('当前无法操作系统安全桌面。','blocked',{risk:'block'})
       else failure=refuse(publicMessage(e,'桌面操作失败。'),'failed')
     }
     const {logged,...outcome}=failure.audit
     if(!logged)audit(chat,{...record,...outcome})
     throw Error(failure.message)
   }
 }

 // ---- 前端 RPC：返回 undefined 的 op 由 service 交给 store ----
 const publicPrefs=p=>({mode:p.desktop,risk:p.risk,image:p.image,drive:p.drive,onboarded:p.onboarded,closeAction:p.closeAction})
 const ops={
   async desktopState(a){
     const state=prefs()
     let level=null
     if(a.chat!=null)try{level=levelOf(a.chat,state.mode)}catch{}
     const waiting=[...pending.values()].filter(x=>a.chat==null||x.chat===a.chat).length
     const handoff=a.chat!=null&&handoffs.has(a.chat)?{...handoffs.get(a.chat)}:null
     return {platform:process.platform,...state,level,stopped,stoppedBy,operating:operating(),esc:{...escState,...(escDead()?{active:false,available:false,reason:'failed'}:{})},handoff,capabilities:await capabilities(),pending:waiting}
   },
   desktopSetPref:a=>publicPrefs(store.call({op:'desktopSetPref',mode:a.mode,risk:a.risk,image:a.image,drive:a.drive,onboarded:a.onboarded,closeAction:a.closeAction})),
   desktopGrant:a=>store.call({op:'desktopGrantSet',chat:a.chat,level:a.level}),
   desktopStop:()=>stop({by:'user'}),
   desktopResume(){stopped=false;stoppedBy='';return {stopped}},
   async desktopContinue(a){
     treeCache.invalidate()
     for(const [c,cur] of a.chat!=null?[[a.chat,handoffs.get(a.chat)]]:[...handoffs]){
       if(!cur)continue
       // 当场再看一眼：已经登录好的不留放行，下次再出现登录页照样暂停；仍停在那一页才算用户让它接着做。
       let still=true,timer
       try{
         const look=(async()=>{
           const list=await windows(true),win=list.find(w=>sameId(w.id,cur.windowId));if(!win)return false
           const res=await (await adapter()).getTree({windowId:cur.windowId})
           return !!detectDesktopHandoff({windowInfo:win,nodes:Array.isArray(res?.nodes)?res.nodes:[]})
         })()
         look.catch(()=>{})
         still=await Promise.race([look,new Promise(r=>{timer=setTimeout(r,3000,true)})])
       }catch{}finally{clearTimeout(timer)}
       const key=c+':'+String(cur.windowId)
       if(still)handoffAck.set(key,{reason:cur.reason,at:now()});else handoffAck.delete(key)
       if(handoffs.get(c)===cur)handoffs.delete(c)
     }
     return {ok:true,handoff:null}
   },
   desktopPending(a){
     store.call({op:'desktopGrantGet',chat:a.chat})
     return {items:[...pending.values()].filter(x=>x.chat===a.chat).map(({id,kind,op,summary,detail,textPreview,windowTitle,via,createdAt})=>
       ({id,kind,op,summary,detail,textPreview,windowTitle,via,createdAt}))}
   },
   desktopDecide(a){
     if(typeof a.allow!=='boolean')throw invalid()
     const item=pending.get(a.id)
     if(!item)throw Error('待确认操作已失效')
     settle(item,a.allow)
     return {ok:true}
   },
   desktopAudit:a=>store.call({op:'desktopAuditList',limit:a.limit}),
   desktopAuditClear:()=>store.call({op:'desktopAuditClear'}),
   async desktopCapture(a){
     if(typeof a.id!=='string'||!CAPTURE_ID.test(a.id))throw Error('截图编号无效')
     let png
     try{png=await readFile(join(capturesDir,a.id+'.png'))}catch{throw Error('截图不存在或已清理')}
     let size
     try{size=pngSize(png)}catch{throw Error('截图文件已损坏')}
     return {id:a.id,...size,dataUrl:'data:image/png;base64,'+png.toString('base64')}
   },
   desktopProfileList:()=>store.call({op:'desktopProfileList'}),
   desktopProfileSet:a=>store.call({op:'desktopProfileSet',name:a.name,value:a.value}),
   desktopProfileDelete:a=>store.call({op:'desktopProfileDelete',name:a.name})
 }
 async function handle(a){return Object.hasOwn(ops,a.op)?ops[a.op](a):undefined}

 // ---- 供 MCP 进程调用的本机入口 ----
 const ipcFile=join(dataDir,'ipc.json')
 function authorized(req){
   const given=Buffer.from(String(req.headers.authorization||'')),want=Buffer.from('Bearer '+ipcToken)
   return given.length===want.length&&timingSafeEqual(given,want)
 }
 async function respond(req,res){
   const send=(status,body)=>{
     res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store',...(status===413?{Connection:'close'}:{})})
     res.end(JSON.stringify(body))
   }
   if(req.url!=='/desktop')return send(404,{error:'地址不存在'})
   if(req.method!=='POST')return send(405,{error:'只接受 POST 请求'})
   if(!authorized(req))return send(401,{error:'桌面服务校验失败'})
   if(!/^application\/json\b/i.test(req.headers['content-type']||''))return send(415,{error:'请求格式无效'})
   const parts=[];let size=0
   for await(const part of req){
     size+=part.length
     if(size>200*1024)return send(413,{error:'请求过大'})
     parts.push(part)
   }
   let body
   try{body=JSON.parse(Buffer.concat(parts).toString('utf8'))}catch{}
   if(!body||typeof body!=='object'||typeof body.op!=='string')return send(400,{error:'请求格式无效'})
   const chat=Number(req.headers['x-pharness-chat'])
   if(!Number.isSafeInteger(chat)||chat<1)return send(400,{error:'缺少对话编号，请从 Pharness 对话中启动助手'})
   try{send(200,{result:await call(chat,body.op,body.args??{})})}
   catch(e){send(200,{error:e?.code?'桌面操作失败':publicMessage(e,'桌面操作失败')})}
 }
 async function startIpc(){
   if(server)return {port:server.address().port}
   const next=createServer((req,res)=>{respond(req,res).catch(()=>res.destroy())})
   await new Promise((done,fail)=>{next.once('error',fail);next.listen(0,'127.0.0.1',done)})
   const {port}=next.address()
   ipcToken=randomBytes(24).toString('hex')
   try{
     mkdirSync(dataDir,{recursive:true,mode:0o700})
     // 先写临时文件再改名：读取方不会看到半个文件，权限也不受旧文件影响。
     const temp=ipcFile+'.'+process.pid+'.tmp'
     rmSync(temp,{force:true})
     writeFileSync(temp,JSON.stringify({port,token:ipcToken,pid:process.pid}),{mode:0o600})
     renameSync(temp,ipcFile)
   }catch(e){next.close();throw e}
   server=next
   return {port}
 }
 // 取消、审计和清理文件都在返回前同步完成；Promise 只等端口释放。
 function close(){
   closed=true
   clearTimeout(lingerTimer)
   stopEscWatch()
   cancelAll()
   if(loadedAdapter)try{loadedAdapter.stop?.()}catch{}
   else if(loading)loading.then(x=>x.stop?.()).catch(()=>{})
   if(loadedDrive)try{loadedDrive.stop?.()}catch{}
   else if(driveLoading)driveLoading.then(x=>x?.stop?.()).catch(()=>{})
   if(!server)return Promise.resolve()
   const old=server
   server=null
   try{if(JSON.parse(readFileSync(ipcFile,'utf8')).pid===process.pid)rmSync(ipcFile,{force:true})}catch{}
   return new Promise(done=>{old.close(()=>done());old.closeAllConnections()})
 }
 return {handle,call,startIpc,close,pendingCount:()=>pending.size}
}
