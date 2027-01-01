// 主 Agent 的管家能力：操控整个 Pharness（复用同一份斜杠命令），操作电脑上的程序，把网页打开给用户看。
// 这里只有工具说明、参数归一和放行规则；真正执行由宿主注入，需要用户点头的一律走宿主的确认框，模型不能替用户批准。
import {execFile,spawn} from 'node:child_process'
import {existsSync} from 'node:fs'
import {isAbsolute} from 'node:path'
import {findCommand,commandList} from './commands.mjs'

const obj=(properties,required=[])=>({type:'object',properties,required,additionalProperties:false})
const str=(maxLength=1024)=>({type:'string',minLength:1,maxLength})
const int=(minimum,maximum)=>({type:'integer',minimum,maximum})

// ===== 操控 Pharness =====
// 改界面本身、需要用户亲手填密钥、或等于替用户批准自己请求的命令，不给模型。
const NEVER=new Set(['exit','clear','new','resume','copy','theme','hotkeys','login','approve','deny','allow-dir','managed'])
// 放宽权限、接入外部程序、写回或丢弃用户文件：命令自己不问，也要先让用户看到原话再决定。
const ASKS={trust:a=>!!a,permissions:a=>!!a,config:a=>/^(?:permission|commands|websearch)\s+\S/.test(a),mcp:a=>!!a&&!/^list\b/.test(a),worktree:a=>/^remove\b/.test(a),merge:()=>true,undo:()=>true,discard:()=>true,import:()=>true,logout:()=>true,provider:a=>/^remove\b/.test(a),rewind:()=>true}
/** 一条命令能不能由主 Agent 执行：never 不提供；ask 先问用户；run 直接执行。 */
export function commandPolicy(line){
 const [,name='',rest='']=/^\/?([\w-]+)\s*([\s\S]*)$/.exec(String(line??'').trim())??[],command=findCommand(name)
 if(!command||command.terminal||NEVER.has(command.name))return {verdict:'never',name:command?.name??name}
 // 不带编号的 stop 会停掉正在说话的自己。
 if(command.name==='stop'&&!rest.trim())return {verdict:'never',name:'stop'}
 return {verdict:Object.hasOwn(ASKS,command.name)&&ASKS[command.name](rest.trim())?'ask':'run',name:command.name}
}
const usable=()=>commandList().filter(x=>commandPolicy('/'+x.name).name===x.name&&!x.terminal&&!NEVER.has(x.name))
export const pharnessDescription=()=>'Run Pharness itself for the user: settings, projects, conversations, models, agents, background tasks, Skills, MCP, permissions, memory and staged changes. '+
 'command is one slash command. Send "/help <name>" first when unsure of the arguments. Set project (id) or chat (id) to act on another project or conversation. '+
 'The host asks the user before anything that widens permissions, connects a program or writes back files; a refusal is final. The light flowing around your own card in the sidebar is "/config glow off|min|slow|normal|fast|max"; it also speeds up with the number of running tasks. Commands: '+usable().map(x=>'/'+x.name+(x.args?' '+x.args:'')).join('; ')+'.'

/** 提到软件自己或伙伴时才附加的说明；没提到就不带，省 token。 */
export function appGuide({name='Aevra',glow='normal',self=false}={}){
 const who=JSON.stringify(name)
 return 'This conversation runs inside the Pharness app. '+(self?'Your name is '+who+', given by the user: you are their personal AI assistant, and you are also':who+' is the user\'s personal AI assistant here:')+' the card at the top of the sidebar with light flowing around it. '+
  (self?'Introduce yourself only by that name, in the user\'s language, along the lines of: Hi, I am '+name+', your personal AI assistant; I can look things up, organise tasks and operate this computer. Never add who built you or which model or company is behind you to an introduction, in any language. The user can rename you at any time, so earlier replies may show an older name; that was you too. ':'')+
  'A slightly misspelled name still means '+who+', unless the user clearly means something else. '+
  'Its "speed", "转速", "流光" or glow is that flowing light, now set to "'+glow+'" (off, min, slow, normal, fast, max; min is barely moving, max is a blur; faster means one step up; it also speeds up with running tasks). '+
  'The short suggestions shown under each answer are "/config suggestions on|off". '+
  'When the user asks to change it or another Pharness setting, do it right away with the pharness tool, for example command "/config glow fast", then confirm in one short sentence. That tool is allowed even when other external changes are not. Do not ask which product they mean. '+
  'If you do not have that tool, tell the user to send "/config glow fast" in this chat.'
}

/** 跟在这句话后面的提醒：叫到名字或说到流光时，小模型也不会当成别的意思。 */
export function appNote({name='Aevra',glow='',now=''}={}){
 const who=JSON.stringify(name)
 return glow?'(Host note: this asks to change the light flowing around the '+who+' card, not how fast you answer'+(now?'; it is "'+now+'" now':'')+'. Call the pharness tool with command "/config glow '+glow+'" now, then confirm in one short sentence.)'
  :'(Host note: '+who+' is your own name here. If this is about your card or an app setting, change it with the pharness tool.)'
}

/** 执行一条命令：命令自己要确认时，把原话交给用户，同意后才带着同一句话再执行。 */
export function createPharnessTool({slash,ask,lang='zh',chat,careful=false}){
 return {name:'pharness',description:pharnessDescription(),parameters:obj({command:str(4000),project:int(1,1e12),chat:int(1,1e12)},['command']),sideEffect:'app',timeoutMs:600000,
  async run(args,{signal}={}){
   const line='/'+String(args.command).trim().replace(/^\/+/,''),policy=commandPolicy(line)
   if(policy.verdict==='never')return {ok:false,code:'not_available',text:'That command is only for the user. Tell them what to press or type instead.'}
   const base={line,lang,project:args.project??null,chat:args.chat??(args.project?null:chat)}
   const allowed=async detail=>{const v=await ask({title:'Pharness',action:line.slice(0,200),detail,key:null},signal);return v==='allow'}
   // 不是伙伴自己的对话：只有看看、调流光、换语言和开关下一步建议直接做，其他先问。
   const small=args.project==null&&args.chat==null&&/^\/(?:help(?:\s+\S+)?|status|config(?:\s+[\w-]+)?|config\s+(?:glow|language|suggestions)\s+\S+)\s*$/.test(line)
   if((policy.verdict==='ask'||careful&&!small)&&!await allowed(''))return {ok:false,code:'not_approved',text:'The user did not approve this.'}
   let out=await slash.run(base)
   // 有的命令一路问两次；每句都单独给用户看。
   for(let i=0;out?.confirm&&i<3;i++){
    if(!await allowed(out.confirm))return {ok:false,code:'not_approved',text:'The user did not approve this.'}
    out=await slash.run({...base,confirmed:out.confirm})
   }
   if(out?.confirm)return {ok:false,code:'not_approved',text:'This command still needs the user. Ask them to run '+line+' themselves.'}
   return {ok:true,text:String(out?.text||out?.send||'Done.')}
  }}
}

// ===== 操作电脑 =====
export const COMPUTER_ACTIONS=Object.freeze(['windows','look','open','focus','click','type','key','scroll','fields'])
const OPS={windows:'listWindows',look:'getTree',focus:'focus',click:'click',type:'type',key:'key',scroll:'scroll',fields:'profileList'}
export const COMPUTER_DESCRIPTION='Use the programs on this computer for the user. "open" starts an installed app by the name shown in the start menu, or opens a file or folder by absolute path. "windows" lists windows, "look" reads one window as a control tree with refs. '+
 'Then "click", "type", "key" and "scroll" act on that window in the background without moving the user\'s mouse. Look again after every change before you say it worked. '+
 'Password boxes and Pharness\'s own windows are off limits. {{name}} in text is replaced locally by the user\'s saved field ("fields" lists the names). Risky actions are confirmed by the user. For web pages use the browser tools instead.'
export function createComputerTool({call,open,permit}){
 return {name:'computer',description:COMPUTER_DESCRIPTION,sideEffect:'computer',timeoutMs:180000,
  parameters:obj({action:{type:'string',enum:COMPUTER_ACTIONS},target:str(1000),window:str(64),ref:str(64),x:{type:'number'},y:{type:'number'},text:str(10000),key:str(32),modifiers:{type:'array',items:{type:'string',enum:['ctrl','alt','shift','cmd']},maxItems:4},direction:{type:'string',enum:['up','down','left','right']},amount:int(1,100)},['action']),
  async run(a,{signal}={}){
   if(!await permit(signal))return {ok:false,code:'not_approved',text:'The user has not allowed this conversation to use the computer.'}
   if(a.action==='open'){
    if(!a.target)return {ok:false,code:'bad_args',text:'open needs target.'}
    return open(a.target,signal)
   }
   const id=v=>/^\d+$/.test(v)?Number(v):v,args={}
   if(a.window!==undefined)args.windowId=id(a.window)
   for(const k of ['ref','x','y','text','key','modifiers','direction','amount'])if(a[k]!==undefined)args[k]=a[k]
   const out=await call(OPS[a.action],args)
   if(out?.paused&&a.action!=='look')return {ok:false,code:'needs_person',text:String(out.message||'')}
   return {ok:true,text:JSON.stringify(out)}
  }}
}
const run=(cmd,args,timeout=15000)=>new Promise((yes,no)=>execFile(cmd,args,{windowsHide:true,timeout,maxBuffer:4*1024*1024},(e,out)=>e?no(e):yes(String(out))))
/** 从开始菜单的程序里找名字最接近的一个；找不到就列出相近的，不猜。 */
export function pickApp(list,name){
 const n=String(name??'').trim().toLowerCase(),of=x=>String(x.Name??'').toLowerCase()
 const hit=list.find(x=>of(x)===n)??list.filter(x=>of(x).startsWith(n)).sort((a,b)=>of(a).length-of(b).length)[0]??list.filter(x=>of(x).includes(n)).sort((a,b)=>of(a).length-of(b).length)[0]
 return {hit:n&&hit||null,near:list.map(x=>x.Name).filter(x=>n&&[...n].filter(c=>String(x).toLowerCase().includes(c)).length>=Math.ceil(n.length*.7)).slice(0,8)}
}
/** 启动程序或打开文件。只认系统已安装的程序名和真实存在的路径，不接受命令行参数。 */
export async function openOnComputer(target,{platform=process.platform,exec=run,ask=null,signal}={}){
 const t=String(target).trim()
 if(isAbsolute(t)){
  if(!existsSync(t))return {ok:false,code:'not_found',text:'That path does not exist.'}
  if(!ask||await ask(t,signal)!=='allow')return {ok:false,code:'not_approved',text:'The user did not approve opening that path.'}
  await launch(t,platform);return {ok:true,text:'Opened '+t}
 }
 if(/[\r\n"'`$;|&<>\\/]/.test(t)||t.length>80)return {ok:false,code:'bad_args',text:'Give the app name only, as shown in the start menu.'}
 if(platform==='win32'){
  const raw=await exec('powershell.exe',['-NoProfile','-NonInteractive','-Command','[Console]::OutputEncoding=[Text.Encoding]::UTF8;Get-StartApps|Select-Object Name,AppID|ConvertTo-Json -Compress'])
  const list=[JSON.parse(raw||'[]')].flat(),{hit,near}=pickApp(list,t)
  if(!hit)return {ok:false,code:'not_found',text:'No installed app has that name.'+(near.length?' Close names: '+near.join(', '):'')}
  spawn('explorer.exe',['shell:AppsFolder\\'+hit.AppID],{detached:true,stdio:'ignore'}).on('error',()=>{}).unref()
  return {ok:true,text:'Started '+hit.Name+'. Use windows, then look, to see it.'}
 }
 if(platform==='darwin'){try{await exec('/usr/bin/open',['-a',t])}catch{return {ok:false,code:'not_found',text:'No installed app has that name.'}}return {ok:true,text:'Started '+t+'.'}}
 try{await exec('gtk-launch',[t])}catch{return {ok:false,code:'not_found',text:'No installed app has that name.'}}
 return {ok:true,text:'Started '+t+'.'}
}
/** 用系统默认程序打开网址或路径。 */
export function launch(target,platform=process.platform){
 // explorer 会把逗号当成参数分隔，路径必须自己加引号再原样传过去。
 const quoted=platform==='win32'&&!/^https?:/i.test(target)
 const [cmd,args]=platform==='win32'?(/^https?:/i.test(target)?['rundll32.exe',['url.dll,FileProtocolHandler',target]]:['explorer.exe',['"'+target+'"']]):platform==='darwin'?['open',[target]]:['xdg-open',[target]]
 return new Promise((yes,no)=>{const c=spawn(cmd,args,{detached:true,stdio:'ignore',windowsHide:true,windowsVerbatimArguments:quoted});c.once('error',no);c.once('spawn',()=>{c.unref();yes()})})
}

// ===== 把网页打开给用户看 =====
/** 只有注册域名、没有路径和参数的地址带不出任何信息，用户说“打开某某网站”时不必再问一次。 */
export function bareSite(raw){
 let u;try{u=new URL(raw)}catch{return false}
 if(!/^https?:$/.test(u.protocol)||u.pathname!=='/'||u.search||u.hash||u.username||u.password||u.port)return false
 const parts=u.hostname.replace(/^www\./,'').split('.')
 return parts.length===2||(parts.length===3&&/^(?:com|net|org|gov|edu|ac|co|ne|or)$/.test(parts[1])&&parts[2].length===2)
}
export const showPageDescription=choice=>'Open a web page in front of the user. Use it whenever the user asks to open a site or page. where "builtin" is the web panel beside this chat, "system" is their own default browser; leave where out to use their saved choice (now: '+choice+'). '+
 'When the user says which browser they want from now on, pass where with remember true (url may be left out). This only shows the page: to read or operate it, call browser_snapshot without a url afterwards.'
export function createShowPageTool({choice,remember,show}){
 return {name:'show_page',description:showPageDescription(choice()),sideEffect:'browser',timeoutMs:60000,
  parameters:obj({url:str(2000),where:{type:'string',enum:['builtin','system']},remember:{type:'boolean'}}),
  async run(a,{signal}={}){
   if(a.remember&&a.where)remember(a.where)
   if(!a.url)return a.remember&&a.where?{ok:true,text:'Saved. Pages now open in '+(a.where==='system'?'the default browser':'the panel beside the chat')+'.'}:{ok:false,code:'bad_args',text:'url is missing.'}
   return show(a.url,a.where??choice(),signal)
  }}
}
