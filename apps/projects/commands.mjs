// 统一命令注册表：桌面输入框、终端界面、命令行和插件看到的是同一份命令、同一个执行函数。
// 每条命令只调用现有业务接口，不自己存数据；不能用的命令给出原因，不做没有后端的空壳。
import {existsSync,readFileSync,statSync,writeFileSync} from 'node:fs'
import {basename,dirname,isAbsolute,join,resolve} from 'node:path'
import {cpus,totalmem,freemem} from 'node:os'
import {inLang} from './cli-text.mjs'
import {localizeChatTitle} from './public/i18n.js'
import {PROVIDERS,providerById,providerName} from './public/providers.js'

const fail=(message,code='failed')=>{throw Object.assign(Error(message),{safe:true,code})}
const usage=message=>fail(message,'usage')
const REG=[],BY=new Map()
/** args 写法：<id:int> 必填，[level:low|high] 可选且限定取值，<text...> 吃掉剩余全部。 */
function parseSpec(spec){
 return (spec?.match(/[<[][^>\]]+[>\]]/g)??[]).map(x=>{const required=x[0]==='<',rest=x.includes('...'),[name,type='']=x.slice(1,-1).replace('...','').split(':');return {name,required,rest,int:type==='int',values:type&&type!=='int'?type.split('|'):null}})
}
/** 给人看的写法：<id:int> 显示成 <id>，[mode:on|off] 显示成 [on|off]。 */
const plainArgs=args=>args.replace(/:int(?=[>\]])/g,'').replace(/([<[])\w+:/g,'$1')
function cmd(name,group,args,en,zh,run,more={}){
 const c=Object.freeze({name,group,args:plainArgs(args),spec:Object.freeze(parseSpec(args)),en,zh,run,alias:[],shell:[],risk:'read',...more})
 REG.push(c);for(const n of [name,...c.alias]){if(BY.has(n))throw Error('duplicate command '+n);BY.set(n,c)}
}
export const COMMAND_GROUPS=Object.freeze({basic:['Basics','基础'],session:['Conversation','会话'],model:['Models and quota','模型与额度'],project:['Projects and memory','项目与记忆'],task:['Tasks and agents','任务与多 Agent'],code:['Code and checks','编码与验收'],extend:['Extensions and permissions','扩展与权限']})
export const commandList=()=>REG
export const findCommand=name=>BY.get(String(name??'').replace(/^\//,'').toLowerCase())??null
export function findShell(words){
 for(let n=Math.min(3,words.length);n>0;n--){const key=words.slice(0,n).join(' '),c=REG.find(c=>c.shell.includes(key));if(c)return {command:c,rest:words.slice(n)}}
 return null
}
/** 模糊匹配：前缀优先，其次按顺序包含字符。 */
export function matchCommands(query,limit=8){
 const q=String(query).replace(/^\//,'').toLowerCase()
 const score=n=>{if(n===q)return 100;if(n.startsWith(q))return 80-n.length/10;if(n.includes(q))return 50-n.length/10;let i=0;for(const ch of n)if(ch===q[i])i++;return i===q.length&&q.length>1?20-n.length/10:0}
 return REG.map(c=>({c,s:Math.max(score(c.name),...c.alias.map(score))})).filter(x=>x.s>0||!q).sort((a,b)=>b.s-a.s).slice(0,limit).map(x=>x.c)
}
/** 按空白切词，支持成对引号；不解释转义，Windows 路径里的反斜杠原样保留。 */
export function splitWords(text){
 const out=[];for(const m of String(text).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g))out.push(m[1]??m[2]??m[3]);return out
}
export function parseArgs(command,words){
 const out={},left=[...words]
 for(const s of command.spec){
  if(s.rest){const v=left.splice(0).join(' ').trim();if(!v&&s.required)usage('/'+command.name+' '+command.args);if(v)out[s.name]=v;continue}
  const v=left.shift()
  if(v===undefined){if(s.required)usage('/'+command.name+' '+command.args);continue}
  if(s.int){const n=Number(String(v).replace(/^#/,''));if(!Number.isSafeInteger(n)||n<1)usage('/'+command.name+' '+command.args);out[s.name]=n;continue}
  if(s.values&&!s.values.includes(v))usage(s.name+': '+s.values.join(' | '))
  out[s.name]=v
 }
 if(left.length)usage('/'+command.name+' '+command.args)
 return out
}
/** 当前环境能不能用；不能用时返回原因。 */
export const unavailable=(command,ctx)=>command.when?.(ctx)||''
export async function runCommand(command,words,ctx){
 const why=unavailable(command,ctx);if(why)fail(why,'unavailable')
 return await command.run(ctx,parseArgs(command,words))??{}
}
export async function runSlash(line,ctx){
 const [,name,rest='']=/^\/?([\w-]+)\s*([\s\S]*)$/.exec(String(line).trim())??[],command=findCommand(name)
 if(!command)fail(ctx.t('没有这个命令：/','Unknown command: /')+(name??''),'usage')
 // 正文类参数保留原样换行，不拆引号。
 const words=command.spec.length===1&&command.spec[0].rest?(rest.trim()?[rest.trim()]:[]):splitWords(rest)
 return runCommand(command,words,ctx)
}

// ===== 显示 =====
const pad=(s,n)=>{s=String(s);const w=width(s);return w>=n?s:s+' '.repeat(n-w)}
export const width=s=>{let n=0;for(const ch of String(s)){const c=ch.codePointAt(0);if(c<32||c>=0x300&&c<0x370||c===0x200d||c>=0xfe00&&c<=0xfe0f)continue;n+=c>=0x1100&&(c<=0x115f||c>=0x2e80&&c<=0xa4cf||c>=0xac00&&c<=0xd7a3||c>=0xf900&&c<=0xfaff||c>=0xfe30&&c<=0xfe6f||c>=0xff00&&c<=0xff60||c>=0xffe0&&c<=0xffe6||c>=0x1f300&&c<=0x1faff||c>=0x20000&&c<=0x3fffd)?2:1}return n}
export function table(rows,head){
 const all=head?[head,...rows]:rows;if(!all.length)return ''
 const w=all[0].map((_,i)=>Math.max(...all.map(r=>width(r[i]??''))))
 return all.map(r=>r.map((c,i)=>i===r.length-1?String(c??''):pad(c??'',w[i])).join('  ').trimEnd()).join('\n')
}
const one=(s,n)=>{const v=String(s??'').replace(/\s+/g,' ').trim();return Array.from(v).length>n?Array.from(v).slice(0,n-1).join('')+'…':v}
const when=ms=>ms?new Date(ms).toLocaleString('sv-SE').slice(0,16):''
const STATUS={queued:['queued','排队'],running:['running','运行中'],waiting:['waiting for you','等你处理'],paused:['paused','已暂停'],interrupted:['interrupted','已中断'],review:['ready for review','待确认'],done:['done','完成'],failed:['failed','失败'],canceled:['canceled','已取消'],blocked:['blocked','依赖未完成']}
const REASON={folder_access:['needs folder access: /approve','需要文件夹授权，用 /approve'],folder_denied:['folder access is off','文件夹未授权'],round_limit:['round limit reached: /retry continues','达到轮次上限，/retry 可继续'],stalled:['no progress','没有新进展'],no_agent:['no usable agent','没有可用的 Agent'],agents_failed:['every agent failed','换过的 Agent 都失败了'],checks_failed:['checks failed','检查未通过'],owner_gone:['host process ended','执行进程已退出'],host_closed:['host was closed','服务已关闭'],timeout:['timed out','超时'],dependency:['a prerequisite failed','前置任务失败'],quota:['quota used up','额度用完'],rate_limit:['rate limited','请求过频'],auth:['sign-in failed','登录或密钥失效'],network:['network problem','网络不通'],applied:['applied','已采用'],discarded:['discarded','已放弃'],user:['by you','由你操作'],handoff:['handed over','已交接'],recovery_limit:['stopped after repeated interruptions: /retry','反复中断后已停止，可 /retry'],recovery_unsafe:['cannot safely resume automatically','无法安全自动恢复']}
export const statusText=(t,l)=>(STATUS[t.status]?.[l==='zh'?1:0]??t.status)+(t.reason&&REASON[t.reason]?' · '+REASON[t.reason][l==='zh'?1:0]:'')
const taskRow=(t,c)=>['#'+t.id,statusText(t,c.lang),t.usedAgent||t.agent,t.projectName||'-',one(inLang(t.title,c.lang),44)]
const taskTable=(list,c)=>list.length?table(list.map(t=>taskRow(t,c))):c.t('没有任务。','No tasks.')

// ===== 上下文用量 =====
// 顺序固定：后端只给大于 0 的部分，缺的按 0 显示，方便和上限对照。
const PART_LABELS=[['messages','对话','Messages'],['summary','摘要','Summary'],['tools','工具','Tools'],['system','系统提示','System prompt'],['skills','Skill','Skills'],['memory','记忆','Memory']]
const WINDOW_SOURCE={service:['服务返回','the service'],learned:['实测得到','measured usage'],known:['已知上限表','the known table'],default:['默认值','the default']}
const UNIT={k:1e3,m:1e6,'万':1e4}
/** 中文按万、英文按 k/M 缩写，只留一位小数。 */
export function shortTokens(n,lang){
  const v=Number(n);if(!Number.isFinite(v))return '-'
  if(lang==='zh')return Math.abs(v)<1e4?String(Math.round(v)):Math.round(v/1e3)/10+'万'
  if(Math.abs(v)<1e3)return String(Math.round(v))
  return Math.abs(v)<1e6?Math.round(v/1e3)+'k':Math.round(v/1e5)/10+'M'
}
const share=(n,limit)=>limit>0?Math.round(n/limit*100)+'%':'-'
/** 终端画不出方块字符时退回纯字符条。 */
const barCapable=()=>process.env.TERM!=='dumb'&&/utf-?8/i.test(process.stdout?.encoding??'utf8')
/** 占比条：blocks 为真用方块，否则用 # 和 -。 */
export function usageBar(ratio,cells=24,blocks=barCapable()){
  const n=Number.isFinite(ratio)?Math.min(1,Math.max(0,ratio)):0,fill=Math.round(n*cells)
  return blocks?'█'.repeat(fill)+'░'.repeat(cells-fill):'#'.repeat(fill)+'-'.repeat(cells-fill)
}
/** 第一行：已使用 49%  19.4万 / 40万。 */
export function contextHead(v,lang){
  const t=(zh,en)=>lang==='zh'?zh:en,limit=Number(v?.limit)||0,used=Number(v?.used)||0
  return t('已使用 ','Used ')+share(used,limit)+'  '+shortTokens(used,lang)+' / '+shortTokens(limit,lang)
}
/** /context 的正文：占比条、各部分、模型与上限来源、总结时间。 */
export function contextText(v,{lang='en',now=Date.now(),blocks=barCapable()}={}){
  const t=(zh,en)=>lang==='zh'?zh:en,limit=Number(v?.limit)||0,used=Number(v?.used)||0
  const parts=new Map((Array.isArray(v?.parts)?v.parts:[]).map(p=>[p?.key,Number(p?.tokens)||0]))
  const rows=PART_LABELS.map(([key,zh,en])=>{const n=parts.get(key)??0;return [t(zh,en),shortTokens(n,lang),share(n,limit)]})
  const free=Math.max(0,limit-used);rows.push([t('可用空间','Free'),shortTokens(free,lang),share(free,limit)])
  const src=WINDOW_SOURCE[v?.windowSource]??WINDOW_SOURCE.default
  const out=[contextHead(v,lang),usageBar(limit>0?used/limit:0,24,blocks),table(rows)]
  out.push(t('模型 ','Model ')+(v?.model??t('自动选择','automatic'))+' · '+t('上限来源：','limit from ')+t(src[0],src[1]))
  if(v?.compacting)out.push(t('正在自动总结较早的对话','Summarizing the earlier part now'))
  else if(Number.isFinite(v?.compactedAt)&&v.compactedAt>0){
   const s=Math.max(0,Math.floor((now-v.compactedAt)/1000))
   out.push(t('上次总结：','Last summarized ')+(s<60?t('刚刚','just now'):s<3600?Math.floor(s/60)+t(' 分钟前',' min ago'):s<86400?Math.floor(s/3600)+t(' 小时前',' h ago'):Math.floor(s/86400)+t(' 天前',' d ago')))
  }
  return out.join('\n')
}

// ===== 取数 =====
const P=c=>c.session.project??null
const state=(c,more={})=>c.call('state',{project:P(c),chat:c.session.chat,scope:P(c)==null?'standalone':'project',...more})
const needProject=c=>P(c)??fail(c.t('先选一个项目：/projects 看列表，/project <编号> 切换','Choose a project first: /projects, then /project <id>'),'no_project')
/** 还没有对话就建一个；只在真正要发消息或存东西时才建。 */
export async function ensureChat(c){
 if(c.session.chat)return c.session.chat
 const chat=P(c)==null?await c.call('newStandalone',{quiet:true}):await c.call('new',{project:P(c),quiet:true})
 c.set({chat:Number(chat)});return Number(chat)
}
const needChat=c=>c.session.chat??fail(c.t('当前还没有对话，先发一条消息或用 /resume 打开一个','No conversation yet. Send a message or use /resume.'),'no_chat')
async function sure(c,question){if(!await c.confirm(question))fail(c.t('已取消，没有改动任何内容','Canceled. Nothing was changed.'),'declined')}
async function allChats(c){return (await c.call('searchChats',{query:''}))}
async function openChat(c,id){
 const hit=(await allChats(c)).find(x=>x.id===id)
 if(!hit)fail(c.t('没有找到这个会话','That conversation was not found'),'not_found')
 c.set({project:hit.project??null,chat:hit.id});return hit
}
const diffText=d=>(d.files??[]).map(f=>'--- '+f.kind+' '+f.path+(f.binary?' (binary)':'')+'\n'+(f.text??'')).join('\n')
async function activeModels(c){return (await c.call('modelInfo')).models.filter(m=>m.enabled&&m.status!=='expired')}

// ===== 基础 =====
cmd('help','basic','[command]','Commands, arguments and examples','命令帮助、参数与示例',async(c,a)=>{
 if(a.command){
  const x=findCommand(a.command)??fail(c.t('没有这个命令','Unknown command'),'usage'),why=unavailable(x,c)
  return {data:{name:x.name,args:x.args,alias:x.alias,shell:x.shell,available:!why,reason:why},text:'/'+x.name+' '+(x.args??'')+'\n'+c.t(x.zh,x.en)+(x.alias.length?'\n'+c.t('别名：','Also: ')+x.alias.map(n=>'/'+n).join(', '):'')+(x.shell.length?'\n'+c.t('命令行：','Shell: ')+x.shell.map(s=>'pharness '+s).join(', '):'')+(x.example?'\n'+c.t('示例：','Example: ')+x.example:'')+(why?'\n'+c.t('现在不能用：','Not available now: ')+why:'')}
 }
 return {data:REG.map(x=>({name:x.name,args:x.args,group:x.group,description:c.t(x.zh,x.en),shell:x.shell,risk:x.risk,available:!unavailable(x,c),reason:unavailable(x,c)})),
  text:Object.entries(COMMAND_GROUPS).map(([g,[en,zh]])=>c.t(zh,en)+'\n'+table(REG.filter(x=>x.group===g).map(x=>['  /'+x.name+(x.args?' '+x.args:''),c.t(x.zh,x.en)+(unavailable(x,c)?' ['+c.t('不可用','unavailable')+']':'')]))).join('\n\n')}
},{shell:['commands']})
cmd('status','basic','','Project, agent, model, tasks and host','当前项目、Agent、模型、任务与服务',async c=>{
 const [st,m,tasks,host,ap]=await Promise.all([state(c),c.call('modelInfo'),c.call('taskList',{status:'active'}),c.host.status(),c.call('approvals')])
 const ctx=st.context?.status,view=st.context?.view??null,data={project:st.current?{id:st.current.id,name:st.current.name,path:st.current.path}:null,chat:c.session.chat??null,agent:c.session.agent??'auto',model:c.session.model??null,effort:c.session.effort??null,readOnly:!!c.session.readOnly,models:m.count,tasks:tasks.length,approvals:ap.length,context:ctx?{tokens:ctx.used??null,budget:ctx.budget??null}:null,view,host}
 return {data,text:table([[c.t('项目','Project'),data.project?'#'+data.project.id+' '+data.project.name+'  '+data.project.path:c.t('（无，独立对话）','(none, standalone)')],[c.t('会话','Conversation'),data.chat?'#'+data.chat+' '+(st.thread?.id===data.chat?localizeChatTitle(st.thread.title,c.lang):''):c.t('（发消息时新建）','(created when you send)')],
  ['Agent',c.session.agent??'auto'],[c.t('模型','Model'),(c.session.modelName??c.t('自动选择','automatic'))+' · '+m.count+c.t(' 个可用',' available')+(c.session.effort?' · '+c.session.effort:'')],[c.t('上下文','Context'),view?contextHead(view,c.lang):data.context?.tokens!=null?data.context.tokens+' / '+data.context.budget+' tokens':'-'],
  [c.t('任务','Tasks'),tasks.length+c.t(' 个进行中',' active')+(ap.length?' · '+ap.length+c.t(' 项等你批准',' waiting for approval'):'')],[c.t('服务','Host'),host.running?c.t('后台运行 pid ','background, pid ')+host.pid:c.t('仅当前进程','this process only')]])}
})
const CONFIG={
 language:{get:s=>s.lang,set:(c,v)=>c.call('setLang',{lang:v}),values:['en','zh']},
 permission:{get:s=>s.permission,set:(c,v)=>c.call('setPermission',{permission:v}),values:['ask','full','none'],confirm:v=>v==='full'},
 websearch:{get:s=>s.webSearch,set:(c,v)=>c.call('setWebSearch',{on:v==='on'}),values:['on','off']},
 commands:{get:s=>s.tools.shell,set:(c,v)=>c.call('setTools',{shell:v}),values:['off','ask','auto'],confirm:v=>v==='auto'},
 team:{get:s=>s.tools.team,set:(c,v)=>c.call('setTools',{team:v==='on'}),values:['on','off']},
 skills:{get:s=>s.tools.skills,set:(c,v)=>c.call('setTools',{skills:v==='on'}),values:['on','off']},
 memory:{get:s=>s.tools.memory,set:(c,v)=>c.call('setTools',{memory:v==='on'}),values:['on','off']},
 autocompact:{get:s=>s.tools.autoCompact,set:(c,v)=>c.call('setTools',{autoCompact:v==='on'}),values:['on','off']},
 suggestions:{get:s=>s.tools.nextIdeas,set:(c,v)=>c.call('setTools',{nextIdeas:v==='on'}),values:['on','off']},
 // 上限：auto 交给程序按模型窗口决定；数字支持 128k、1m、20万 这类写法，条数一律回到自动。
 context:{get:s=>s.context?.auto?'auto':String(s.context?.budget??''),hint:'auto | 8000-2000000 (128k, 1m)',parse:(c,v)=>parseBudget(c,v),set:(c,budget)=>c.call('setContextLimits',{budget,maxMessages:null})},
 glow:{get:s=>s.tools.glow,set:(c,v)=>c.call('setTools',{glow:v}),values:['off','min','slow','normal','fast','max']},
 browser:{get:s=>s.tools.webOpen,set:(c,v)=>c.call('setTools',{webOpen:v}),values:['builtin','system']},
 concurrency:{host:'concurrency',number:true},heavy:{host:'heavy',number:true},prefer:{host:'prefer',list:true}
}
const shown=v=>v===true?'on':v===false?'off':Array.isArray(v)?v.join(',')||'-':String(v)
/** 上下文上限：auto，或带 k/m/万 的数字；范围与后端 setContextLimits 一致。 */
function parseBudget(c,value){
 const raw=String(value??'').replace(/[,_\s]/g,'')
 if(raw.toLowerCase()==='auto')return null
 const m=/^(\d+(?:\.\d+)?)([km万])?$/i.exec(raw),n=m?Number(m[1])*(UNIT[(m[2]??'').toLowerCase()]??1):NaN
 if(!Number.isSafeInteger(n)||n<8000||n>2000000)usage(c.t('context：写 auto，或 8000 到 2000000 的整数，例如 128k、1m','context: auto, or an integer from 8000 to 2000000, for example 128k, 1m'))
 return n
}
async function readConfig(c){const [{settings:s},h]=await Promise.all([c.call('state',{scope:'standalone'}),c.call('hostConfigGet')]);return Object.fromEntries(Object.entries(CONFIG).map(([k,x])=>[k,x.host?h[x.host]:x.get(s)]))}
async function setConfig(c,key,value){
 const x=CONFIG[key]??usage(c.t('没有这个设置：','Unknown setting: ')+key+'\n'+Object.keys(CONFIG).join(', '))
 if(x.host){const v=x.number?value==='auto'?null:Number(value):value==='auto'?[]:value.split(',').map(s=>s.trim()).filter(Boolean);return c.call('hostConfigSet',{key:x.host,value:v})}
 if(x.parse)return x.set(c,x.parse(c,value))
 if(!x.values.includes(value))usage(key+': '+x.values.join(' | '))
 if(x.confirm?.(value))await sure(c,key==='permission'?c.t('允许所有项目直接访问各自的文件夹，不再逐个询问？','Let every project use its folder without asking each time?'):c.t('测试、构建等白名单内的命令以后不再询问，直接运行？其他命令仍会询问。','Run allowlisted test and build commands without asking? Other commands still ask.'))
 return x.set(c,value)
}
cmd('settings','basic','','All settings with current values','全部设置及当前值',async c=>{const v=await readConfig(c);return {data:v,text:table(Object.entries(v).map(([k,x])=>[k,shown(x),CONFIG[k].values?.join(' | ')??CONFIG[k].hint??(CONFIG[k].list?'agent ids':'1-32 | auto')]))+'\n\n'+c.t('修改：/config <名称> <值>','Change: /config <name> <value>')}})
cmd('config','basic','[key] [value]','Read or change one setting','查看或修改一项设置',async(c,a)=>{
 if(!a.key)return BY.get('settings').run(c,{})
 if(!CONFIG[a.key])usage(c.t('没有这个设置：','Unknown setting: ')+a.key+'\n'+Object.keys(CONFIG).join(', '))
 if(a.value!==undefined)await setConfig(c,a.key,a.value)
 const v=(await readConfig(c))[a.key];return {data:{key:a.key,value:v},text:a.key+' = '+shown(v)}
},{shell:['config get','config set'],risk:'write',example:'/config commands ask'})
cmd('theme','basic','[name]','Terminal colours','终端配色',async(c,a)=>{const list=c.ui.themes();if(!a.name)return {data:list,text:list.join('\n')};if(!list.includes(a.name))usage(list.join(' | '));c.ui.setTheme(a.name);return {text:a.name}},{terminal:true,when:c=>c.ui?'':c.t('只在终端界面里可用','Only in the terminal interface')})
export const HOTKEYS=[['Enter','Send','发送'],['Alt+Enter / Ctrl+J','New line','换行'],['Tab','Complete a command or @file','补全命令或 @文件'],['Up / Down','History, or move in the list','历史记录，或在列表里移动'],['Esc','Interrupt the current run','中断当前执行'],['Ctrl+P','Choose a model','选择模型'],['Ctrl+O','Switch conversation','切换会话'],['Ctrl+G','Choose an agent','选择 Agent'],['Ctrl+T','Show or hide the task panel','显示或隐藏任务面板'],['Ctrl+Y / Ctrl+N','Allow or deny the pending request','批准或拒绝待处理的请求'],['PgUp / PgDn','Scroll','滚动'],['Ctrl+L','Redraw','重绘'],['Ctrl+C twice','Leave; background tasks keep running','退出，后台任务继续']]
cmd('hotkeys','basic','','Keyboard shortcuts','快捷键',c=>({data:HOTKEYS.map(([k,en])=>({key:k,does:en})),text:table(HOTKEYS.map(([k,en,zh])=>[k,c.t(zh,en)]))}))
cmd('doctor','basic','','Check runtime, models, agents and platform','诊断运行环境、模型、Agent 与平台',async c=>{
 const rows=[],add=(name,state,detail)=>rows.push({name,state,detail})
 const major=Number(process.versions.node.split('.')[0]);add('node',major>=24?'ok':'fail',process.version)
 add('platform',['win32','darwin','linux'].includes(process.platform)&&['x64','arm64'].includes(process.arch)?'ok':'warn',process.platform+' '+process.arch)
 add('machine','ok',cpus().length+' cores, '+(totalmem()/2**30).toFixed(1)+' GB, '+(freemem()/2**30).toFixed(1)+' GB free')
 const host=await c.host.status();add('host',host.running?'ok':'info',host.running?'pid '+host.pid:c.t('后台服务未运行；任务只在当前进程活着时推进','background service is not running; tasks advance only while this process lives'))
 const [m,agents,mcp,s]=await Promise.all([c.call('modelInfo'),c.call('taskAgents'),c.call('mcpList').catch(()=>[]),readConfig(c)])
 add('models',m.count?'ok':'fail',m.count?m.count+' / '+m.connections.length+' connections':c.t('没有模型，用 /login 连接一个','no model yet: /login'))
 const tools=m.models.filter(x=>x.enabled&&x.tools).length;add('native agent',tools?'ok':'fail',tools?tools+c.t(' 个模型支持工具，可独立读写与执行',' models support tools'):c.t('没有支持工具的模型，原生执行只能回答文字','no model supports tools; only text answers'))
 add('commands',s.commands==='off'?'warn':'ok',s.commands==='off'?c.t('命令执行已关闭，写完代码不会自动跑测试；/config commands ask 打开','command execution is off, so tests are not run'):s.commands)
 const outside=agents.filter(x=>x.kind==='seat');add('other agents','info',outside.map(x=>x.id+'['+x.modes.join('/')+']').join(', ')||c.t('没有，原生执行不受影响','none; the native agent does not need them'))
 add('mcp','info',String(mcp.length))
 return {data:rows,ok:!rows.some(r=>r.state==='fail'),text:table(rows.map(r=>[{ok:'✓',warn:'!',fail:'✗',info:'·'}[r.state],r.name,r.detail]))}
},{shell:['doctor']})
cmd('web','basic','[action:link]','Open Pharness in your browser; link only prints the address','在浏览器里打开 Pharness；link 只给出地址',async(c,a)=>{
 const r=await c.call('webLink',{open:!a.action});if(!a.action)return {data:{address:r.address},text:c.t('已在浏览器打开：','Opened in your browser: ')+r.address}
 return {data:r,text:c.t('两分钟内打开，只能用一次：','Open within two minutes; works once: ')+r.url}
},{shell:['web']})
cmd('exit','basic','','Leave; background tasks keep running','退出界面，后台任务继续',()=>({effect:'exit'}),{alias:['quit'],terminal:true})

// ===== 会话 =====
cmd('new','session','','Start a new conversation','新建会话',c=>{c.set({chat:null});return {effect:'clear',text:c.t('新会话已准备好','New conversation')}},{risk:'write'})
cmd('clear','session','','Fresh context; saved history and memory stay','开启新上下文，保留历史与记忆',c=>{c.set({chat:null});return {effect:'clear',text:c.t('已换到新上下文，原会话还在 /sessions 里','Fresh context. The earlier conversation is still in /sessions.')}},{risk:'write'})
cmd('resume','session','[id:int]','Open an earlier conversation','恢复历史会话',async(c,a)=>{if(!a.id)return {...await BY.get('sessions').run(c,{}),effect:'pick-session'};const h=await openChat(c,a.id);return {effect:'reload',data:{chat:h.id,project:h.project},text:'#'+h.id+' '+localizeChatTitle(h.title,c.lang)}},{shell:['session resume','resume']})
cmd('rename','session','<name...>','Rename this conversation','重命名当前会话',async(c,a)=>{const title=a.name.slice(0,120);await c.call('rename',{project:P(c),chat:needChat(c),title});return {text:title,literalText:true}},{risk:'write'})
cmd('sessions','session','[query...]','List conversations','会话列表',async(c,a)=>{const list=(await c.call('searchChats',{query:a.query??''})).slice(0,50);return {data:list,text:list.length?table(list.map(x=>[(x.id===c.session.chat?'* ':'  ')+'#'+x.id,when(x.updated),x.projectName??'-',one(localizeChatTitle(x.title,c.lang),50)])):c.t('没有会话','No conversations')}},{shell:['session list']})
cmd('session','session','[id:int]','Details of one conversation','会话详情',async(c,a)=>{
 const id=a.id??needChat(c),hit=(await allChats(c)).find(x=>x.id===id)??fail(c.t('没有找到这个会话','That conversation was not found'),'not_found')
 const [s,r,e]=await Promise.all([c.call('chatSnapshot',{project:hit.project,chat:id}),c.call('chatRuns',{chat:id}),c.call('sessionEdits',{chat:id})])
 return {data:{...hit,messages:s.messages.length,runs:r.runs.length,staged:e?.files.length??0},text:table([['#'+id,localizeChatTitle(hit.title,c.lang)],[c.t('项目','Project'),hit.projectName??'-'],[c.t('消息','Messages'),s.messages.length],[c.t('运行','Runs'),r.runs.length],[c.t('待确认改动','Staged files'),e?.files.length??0],[c.t('更新','Updated'),when(hit.updated)]])}
},{shell:['session show']})
cmd('history','session','[count:int]','Recent messages here','查看最近的消息',async(c,a)=>{const s=await c.call('chatSnapshot',{project:P(c),chat:needChat(c)}),m=s.messages.slice(-(a.count??10));return {data:m.map(({id,role,body,created})=>({id,role,body,created})),text:m.map(x=>'['+x.id+'] '+(x.role==='user'?c.t('你','You'):x.role)+' '+when(x.created)+'\n'+x.body).join('\n\n')}})
cmd('search','session','<query...>','Search every conversation','搜索全部会话',async(c,a)=>{const list=await c.call('searchChats',{query:a.query});return {data:list,text:list.length?list.map(x=>'#'+x.id+' '+localizeChatTitle(x.title,c.lang)+(x.projectName?' ('+x.projectName+')':'')+(x.snippet?'\n   '+x.snippet:'')).join('\n'):c.t('没有匹配的会话','No match')}},{shell:['session search']})
cmd('context','session','','What is in the context and how large','上下文构成与大小',async c=>{
 needChat(c)
 const s=await state(c),x=s.context?.status??{},view=s.context?.view??null,m=s.messages.filter(y=>!['pending','error'].includes(y.role))
 const data={...x,messages:m.length,summary:s.summary?.summary?.length??0,view}
 // 后端还没给 view 时退回 status：只说现状，满了由程序自己总结，不催用户动手。
 if(view)return {data,text:contextText(view,{lang:c.lang})}
 return {data,text:table([[c.t('估算用量','Estimated'),(x.used??'-')+' / '+(x.budget??'-')+' tokens'],[c.t('消息','Messages'),m.length],[c.t('摘要','Summary'),(s.summary?.summary?.length??0)+c.t(' 字',' chars')],[c.t('状态','State'),c.t('满了由程序自动总结','the host summarizes it automatically when it fills up')]])}
})
cmd('compact','session','[instructions...]','Compress the older part of the context','压缩较早的上下文',async(c,a)=>{const chat=needChat(c),r=await c.call('compressSummary',{project:P(c),chat,scope:P(c)==null?'standalone':'project',...(a.instructions?{instructions:a.instructions}:{})});await c.call('saveSummary',{project:P(c),chat,summary:r.summary,...(Number.isSafeInteger(r.covered)?{covered:r.covered}:{})});return {data:{chars:r.summary.length},text:c.t('已压缩为 ','Compressed to ')+r.summary.length+c.t(' 字摘要，原消息仍保留',' characters; the original messages are kept')}},{shell:['session compact'],risk:'write'})
cmd('tree','session','','Conversations and their branches','会话分支树',async c=>{
 const list=await c.call('sessionTree',{project:P(c)}),ids=new Set(list.map(x=>x.id)),out=[]
 const walk=(parent,depth)=>{for(const x of list.filter(y=>(ids.has(y.parent)?y.parent:null)===parent)){out.push('  '.repeat(depth)+(depth?'└ ':'')+'#'+x.id+' '+one(localizeChatTitle(x.title,c.lang),50)+(x.id===c.session.chat?' *':''));walk(x.id,depth+1)}}
 walk(null,0);return {data:list,text:out.join('\n')||c.t('没有会话','No conversations')}
})
cmd('fork','session','[message:int]','Branch from here or from a message','从这里或某条消息分出分支',async(c,a)=>{const r=await c.call('sessionFork',{project:P(c),chat:needChat(c),...(a.message?{message:a.message}:{})});c.set({chat:r.chat});return {effect:'reload',data:r,text:'#'+r.from+' → #'+r.chat}},{alias:['branch'],shell:['fork'],risk:'write'})
cmd('clone','session','','Copy this conversation','复制当前会话',async c=>{const r=await c.call('sessionFork',{project:P(c),chat:needChat(c)});return {data:r,text:c.t('已复制为 #','Copied to #')+r.chat+c.t('，当前会话不变','; you are still in the original')}},{risk:'write'})
cmd('archive','session','[id:int]','Archive; nothing is deleted','归档会话，不删除记录',async(c,a)=>{const id=a.id??needChat(c),hit=(await allChats(c)).find(x=>x.id===id)??fail(c.t('没有找到这个会话','That conversation was not found'),'not_found');await c.call('archive',{project:hit.project,chat:id,on:true});if(id===c.session.chat)c.set({chat:null});return {effect:id===c.session.chat?'clear':undefined,text:c.t('已归档 #','Archived #')+id}},{shell:['session archive'],risk:'write'})
cmd('rewind','session','<checkpoint:int>','Return to a checkpoint in a new branch','查看并确认回到某个检查点',async(c,a)=>{
 const p=await c.call('checkpointGet',{id:a.checkpoint});if(!p.data.message)fail(c.t('这个检查点属于任务，请用 /retry 或 /handoff 接着做','That checkpoint belongs to a task. Use /retry or /handoff.'),'bad_state')
 await sure(c,p.text.slice(0,1200)+'\n\n'+c.t('在新分支里回到这个位置？原会话和已保存的文件都不变。','Return to this point in a new branch? The original conversation and saved files do not change.'))
 const r=await c.call('sessionFork',{project:p.project??null,chat:p.chat,message:p.data.message});c.set({project:p.project??null,chat:r.chat});return {effect:'reload',data:r,text:'#'+r.chat}
},{risk:'confirm'})
cmd('copy','session','','Copy the last answer','复制最近的回答',async c=>{const s=await c.call('chatSnapshot',{project:P(c),chat:needChat(c)}),m=s.messages.filter(x=>!['user','pending','error'].includes(x.role)).at(-1)??fail(c.t('还没有回答','No answer yet'),'not_found');return c.ui?{effect:'copy',copy:m.body,text:c.t('已复制','Copied')}:{data:{text:m.body},text:m.body}})
cmd('export','session','[format:md|json] [path]','Save this conversation as a local file','把会话导出为本地文件',async(c,a)=>{
 const id=needChat(c),s=await c.call('chatSnapshot',{project:P(c),chat:id}),format=a.format??'md',file=resolve(c.cwd,a.path??'pharness-session-'+id+'.'+format)
 if(existsSync(file))fail(c.t('文件已存在，没有覆盖：','That file exists, nothing was overwritten: ')+file,'exists')
 const m=s.messages.filter(x=>x.role!=='pending')
 writeFileSync(file,format==='json'?JSON.stringify({version:1,kind:'pharness-session',title:s.thread.title,messages:m.map(({role,body,created})=>({role,body,created}))},null,2):'# '+s.thread.title+'\n\n'+m.map(x=>'## '+(x.role==='user'?'User':x.role)+' · '+when(x.created)+'\n\n'+x.body).join('\n\n')+'\n',{flag:'wx'})
 return {data:{path:file,messages:m.length},text:file}
},{shell:['session export'],risk:'write'})
cmd('import','session','<path>','Preview and import a session or text file','预览后导入会话或资料',async(c,a)=>{
 const file=resolve(c.cwd,a.path);let size=0;try{size=statSync(file).size}catch{fail(c.t('没有找到这个文件','File not found'),'not_found')}
 if(size>2*1024*1024)fail(c.t('文件超过 2 MB','The file is larger than 2 MB'),'too_large')
 const raw=readFileSync(file,'utf8');let title=basename(file),body=raw
 if(/\.json$/i.test(file)){let j;try{j=JSON.parse(raw)}catch{fail(c.t('不是有效的 JSON','Not valid JSON'),'bad_args')}if(j?.kind!=='pharness-session'||!Array.isArray(j.messages))fail(c.t('不是 Pharness 导出的会话','Not a session exported by Pharness'),'bad_args');title=String(j.title??title);body=j.messages.map(m=>(m.role==='user'?'User':'Assistant')+': '+String(m.body)).join('\n\n')}
 if(body.includes('\0'))fail(c.t('只能导入文字','Only text can be imported'),'bad_args')
 await sure(c,title+' · '+body.length+c.t(' 字','characters')+'\n'+one(body,300)+'\n\n'+c.t('作为参考资料导入到新会话？','Import as reference into a new conversation?'))
 c.set({chat:null});const chat=await ensureChat(c);await c.call('rename',{project:P(c),chat,title:title.slice(0,110)});await c.call('saveSummary',{project:P(c),chat,summary:body.slice(0,100000)});return {effect:'reload',data:{chat},text:'#'+chat+' '+title}
},{risk:'confirm'})

// ===== 模型 =====
cmd('models','model','','Available models','可用模型',async c=>{const list=await activeModels(c);return {data:list.map(({id,name,label,tools,vision,reasoning,quality,cost})=>({id,name,provider:label,tools,vision,reasoning,quality,cost})),text:list.length?table(list.map(m=>[(m.id===c.session.model?'* ':'  ')+m.id,m.name,m.label??'',[m.tools&&'tools',m.vision&&'vision',m.reasoning&&'reasoning'].filter(Boolean).join(',')])):c.t('还没有模型，用 /login 连接','No model yet: /login')}},{shell:['models list','models']})
cmd('model','model','[id]','Choose a model, or auto','选择模型，auto 为自动',async(c,a)=>{
 if(!a.id)return {...await BY.get('models').run(c,{}),effect:'pick-model'}
 if(a.id==='auto'){c.set({model:null,modelName:null});return {text:c.t('自动选择模型','Automatic model choice')}}
 const list=await activeModels(c),m=list.find(x=>String(x.id)===a.id||x.name===a.id)??fail(c.t('没有这个模型','No such model'),'not_found')
 c.set({model:m.id,modelName:m.name,agent:'api-auto'});return {data:{id:m.id,name:m.name},text:m.name}
},{shell:['model set'],risk:'write'})
cmd('provider','model','[action:list|refresh|remove] [id:int]','Model services','管理模型服务',async(c,a)=>{
 if(a.action==='refresh'){await c.call('modelRefresh',{connection:a.id??usage('/provider refresh <id>')})}
 if(a.action==='remove'){const id=a.id??usage('/provider remove <id>');await sure(c,c.t('移除模型服务 #','Remove provider #')+id+c.t('，连同本机保存的 Key？',' and its saved key?'));await c.call('modelDisconnect',{connection:id})}
 const i=await c.call('modelInfo');return {data:i.connections.map(({id,label,status,models})=>({id,label,status,models:Array.isArray(models)?models.length:models})),text:i.connections.length?table(i.connections.map(x=>['#'+x.id,x.label,x.status??'',x.base??x.endpoint??''])):c.t('还没有模型服务，用 /login 连接','None yet: /login')}
},{shell:['provider list'],risk:'confirm'})
cmd('thinking','model','[level:auto|low|medium|high]','Reasoning effort','推理强度',(c,a)=>{if(a.level)c.set({effort:a.level==='auto'?null:a.level});return {data:{effort:c.session.effort??'auto'},text:(c.session.effort??'auto')+c.t('（只对支持推理的模型生效）',' (only for models that support reasoning)')}},{alias:['effort'],risk:'write'})
cmd('fast','model','[mode:on|off]','Prefer a quick, low-cost model','优先用快速低成本的模型',async(c,a)=>{
 const on=a.mode?a.mode==='on':!c.session.fast
 if(!on){c.set({fast:false,model:null,modelName:null,effort:null});return {text:c.t('已关闭，恢复自动选择','Off. Automatic choice again.')}}
 const list=(await activeModels(c)).filter(m=>m.tools).sort((x,y)=>Number(!!x.reasoning)-Number(!!y.reasoning)||x.cost-y.cost),m=list[0]??fail(c.t('没有支持工具的模型','No model with tool support'),'unavailable')
 c.set({fast:true,model:m.id,modelName:m.name,effort:'low',agent:'api-auto'});return {data:{model:m.name},text:m.name}
},{risk:'write'})
cmd('usage','model','[days:int] [scope:project]','Tokens, cache and calls, for everything or one project','Token、缓存与调用统计，可只看当前项目',async(c,a)=>{
 const project=a.scope==='project'?needProject(c):c.namedProject??null,days=a.days??7,s=await c.call('tokenStats',{days,...(project==null?{}:{project})}),n=x=>Number(x??0).toLocaleString('en-US')
 const add=l=>l.reduce((t,x)=>{for(const k of ['inputTokens','cachedTokens','outputTokens','calls'])t[k]=(t[k]??0)+(x[k]??0);return t},{}),t=project==null?add(s.recentDays):s.totals
 const rows=[[c.t('输入','Input'),n(t.inputTokens)],...(project==null?[[c.t('缓存','Cached'),n(t.cachedTokens)]]:[]),[c.t('输出','Output'),n(t.outputTokens)],[c.t('调用','Calls'),n(t.calls)]]
 return {data:s,text:c.t('最近 ','Last ')+days+c.t(' 天',' days')+'\n'+table(rows)+(t.unreportedCalls?'\n'+n(t.unreportedCalls)+c.t(' 次由外部 Agent 执行，没有上报用量',' calls ran in external agents that report no usage'):'')+(s.byModel.length?'\n\n'+(project==null?c.t('累计','All time'):c.t('按模型','By model'))+'\n'+table(s.byModel.slice(0,12).map(m=>[m.model||'-',n(m.totalTokens)])):'')}
},{shell:['usage']})
cmd('quota','model','','Which accounts can be used now','各账户当前额度状态',async c=>{const [seats,m]=await Promise.all([c.call('quotaList'),c.call('modelInfo')]),row=q=>q.available?c.t('可用','available'):c.t('冷却到 ','cooling down until ')+when(q.cooldownUntil??q.resetAt);return {data:{agents:seats.map(s=>({id:s.id,quota:s.quota})),providers:m.connections.map(x=>({id:x.id,label:x.label,status:x.status}))},text:table([...m.connections.map(x=>['API',x.label,x.retired?c.t('已停用','retired'):x.status??'']),...seats.map(s=>['agent',s.id,row(s.quota)])])+'\n\n'+c.t('只显示实际遇到过的限制；提供方没有公开剩余额度时不猜。','Shows limits actually hit. Remaining quota is not guessed when a provider does not publish it.')}},{shell:['quota']})
cmd('route','model','[order...]','Show or set preferred agents for tasks','查看或设置自动分配的偏好顺序',async(c,a)=>{if(a.order)await setConfig(c,'prefer',a.order==='auto'?'auto':a.order.split(/[\s,]+/).join(','));const [h,list]=await Promise.all([c.call('hostConfigGet'),c.call('taskAgents')]);return {data:{prefer:h.prefer,agents:list},text:c.t('偏好：','Preferred: ')+(h.prefer.join(' > ')||c.t('自动','automatic'))+'\n'+table(list.map(x=>[x.id,x.label,x.modes.join('/'),x.shaky?c.t('最近失败，排到最后','failed recently, tried last'):'']))}},{risk:'write',example:'/route claude api-auto'})
cmd('login','model','[provider] [label] [models...]','Connect a model service: a provider name, or any address','连接模型服务：写厂商名，或自己的地址；服务不列模型时在最后写模型名',async(c,a)=>{
 const zh=c.lang==='zh',p=providerById(String(a.provider??'').toLowerCase())
 if(!a.provider)return {data:PROVIDERS.map(x=>({id:x.id,name:x.name,base:x.base})),text:table(PROVIDERS.map(x=>[x.id,providerName(x,zh)]))+'\n\n'+c.t('用 /login 加上面的名字，例如 /login deepseek；也可以写自己的地址，协议自动识别；要点名就写成 anthropic+https://… 或 responses+https://…','Use /login with a name above, such as /login deepseek, or your own address. The protocol is detected; to name it, write anthropic+https://… or responses+https://…')}
 // 自己的地址默认自动认协议；要点名就写在前面，例如 responses+https://…
 const [,wire='',address='']=/^(?:(openai|responses|anthropic|gemini|ollama)\+)?(https?:\/\/.+)$/i.exec(a.provider)??[]
 if(!p&&!address)fail(c.t('没有这个厂商，输入 /login 看全部，或写完整地址','Unknown provider. Run /login to list them, or give a full address'),'not_found')
 const key=await c.secret((p?.keys?c.t('取密钥：','Get a key: ')+p.keys+'\n':'')+c.t('API Key（输入不显示，本地服务可留空；也可以填 $环境变量名）：','API key (hidden; leave empty for a local service, or type $ENV_NAME): '))
 const models=String(a.models??'').split(/[\s,]+/).filter(Boolean)
 let r
 try{r=await c.call('modelConnect',{endpoint:p?.base??address,...(p?{}:{protocol:wire.toLowerCase()||'auto'}),key,label:a.label??(p?providerName(p,zh):undefined),...(models.length?{models}:{})})}
 catch(e){if(e?.code==='model_name_needed')fail(c.t('这个服务不提供模型列表，请在最后写上模型名：/login '+a.provider+' 名称 模型名','This service lists no models. Add model names at the end: /login '+a.provider+' label model-name'),'model_name_needed');throw e}
 return {data:{connection:r.connection,models:r.count},text:c.t('已连接，可用模型 ','Connected. Models: ')+r.count}
},{shell:['provider add'],risk:'write',example:'/login deepseek',when:c=>c.secret?'':c.t('这里不能安全输入密钥，请在终端里运行','A key cannot be typed safely here. Use a terminal.')})
cmd('logout','model','<id:int>','Remove a model service and its key','移除模型服务与它的 Key',(c,a)=>BY.get('provider').run(c,{action:'remove',id:a.id}),{shell:['provider remove'],risk:'confirm'})

// ===== 项目与知识 =====
cmd('projects','project','','Projects and their work','全部项目及进度',async c=>{const [s,t]=await Promise.all([c.call('state',{scope:'standalone'}),c.call('taskList',{status:'active',limit:500})]);return {data:s.projects.map(p=>({...p,activeTasks:t.filter(x=>x.project===p.id).length})),text:s.projects.length?table(s.projects.map(p=>[(p.id===P(c)?'* ':'  ')+'#'+p.id,p.name,t.filter(x=>x.project===p.id).length+c.t(' 个任务',' tasks'),p.permission,p.path])):c.t('还没有项目，用 /add-dir <路径> 添加','No projects yet: /add-dir <path>')}},{shell:['project list']})
cmd('project','project','[id]','Choose a project, or none','选择项目，none 为独立对话',async(c,a)=>{
 if(!a.id)return {...await BY.get('projects').run(c,{}),effect:'pick-project'}
 if(a.id==='none'){c.set({project:null,chat:null});return {effect:'clear',text:c.t('独立对话','Standalone')}}
 const {projects}=await c.call('state',{scope:'standalone'}),p=projects.find(x=>String(x.id)===a.id.replace(/^#/,'')||x.name.toLowerCase()===a.id.toLowerCase())??fail(c.t('没有这个项目','No such project'),'not_found')
 c.set({project:p.id,chat:null});return {effect:'clear',data:p,text:'#'+p.id+' '+p.name+'  '+p.path}
},{shell:['project switch','project show']})
cmd('add-dir','project','<path>','Add a folder as a project','添加工作目录为项目',async(c,a)=>{const path=isAbsolute(a.path)?a.path:resolve(c.cwd,a.path),id=Number(await c.call('add',{path}));c.set({project:id,chat:null});return {effect:'clear',data:{id,path},text:'#'+id+' '+path+'\n'+c.t('加入项目即允许 Agent 读取它；改动先留在隔离副本，合并前不动原文件','Adding a folder lets agents read it. Changes stay in an isolated copy until you merge them')}},{shell:['project add'],risk:'write'})
cmd('trust','project','[mode:full|ask|none]','Folder access for this project','当前项目的文件夹权限',async(c,a)=>{const id=needProject(c);if(a.mode){if(a.mode==='full')await sure(c,c.t('以后这个项目的对话和任务都可以直接读取，并在隔离副本里修改？采用改动仍要你确认。','Let every conversation and task in this project read the folder and edit in an isolated copy without asking? Applying changes still needs you.'));await c.call('projectPermission',{project:id,permission:a.mode})}const s=await state(c);return {data:{permission:s.current.permission},text:s.current.name+': '+s.current.permission}},{shell:['project trust'],risk:'confirm'})
cmd('init','project','','Create AGENTS.md without overwriting','生成项目说明，不覆盖已有文件',async c=>{
 const id=needProject(c),s=await state(c),l=await c.call('wbList',{project:id,path:''});if(!l.ok)fail(c.t('需要先允许访问这个文件夹：/trust full','Allow the folder first: /trust full'),'approval_required')
 const names=l.entries.map(x=>x.name),old=names.find(n=>/^(AGENTS|CLAUDE)\.md$/i.test(n));if(old)return {data:{exists:old},text:c.t('已有 ','Already there: ')+old+c.t('，没有改动','. Nothing was changed.')}
 let scripts=[];if(names.includes('package.json'))try{scripts=Object.entries(JSON.parse((await c.call('wbRead',{project:id,path:'package.json'})).content).scripts??{})}catch{}
 const body='# '+s.current.name+'\n\n## Layout\n\n'+l.entries.filter(x=>!x.name.startsWith('.')).slice(0,40).map(x=>'- `'+x.name+(x.kind==='directory'||x.kind==='dir'?'/':'')+'`').join('\n')+'\n\n## Commands\n\n'+(scripts.length?scripts.map(([k,v])=>'- `npm run '+k+'`: `'+v+'`').join('\n'):'- Not recorded yet.')+'\n\n## Rules for agents\n\n- Change only what the task asks for.\n- Run the tests before reporting the work as done, and say what was not checked.\n- Do not commit, push or publish without approval.\n'
 const r=await c.call('wbCreate',{project:id,path:'AGENTS.md',content:body});if(!r.ok)fail(c.t('没有写入成功','Could not write the file'),r.code);return {data:{path:r.path},text:c.t('已生成 AGENTS.md，请核对并补充','Created AGENTS.md. Please review it.')}
},{risk:'write'})
cmd('files','project','[path]','Browse the project folder','浏览授权目录',async(c,a)=>{const r=await c.call('wbList',{project:needProject(c),path:a.path??''});if(!r.ok)fail(r.code==='not_authorized'?c.t('需要先允许访问这个文件夹：/trust full','Allow the folder first: /trust full'):c.t('读不到这个目录','Cannot read that folder'),r.code);return {data:r.entries,text:r.entries.map(x=>x.name+(x.kind==='file'?'':'/')).join('\n')||c.t('（空）','(empty)')}})
cmd('memory','project','[path]','Shared memory files','共享记忆文件',async(c,a)=>{if(a.path){const [folder,name]=[dirname(a.path).replace(/\\/g,'/'),basename(a.path)],r=await c.call('memoryRead',{folder,name});return {data:r,text:r.content}}const r=await c.call('memoryList');return {data:r.files,text:r.path+'\n'+table((r.files??[]).map(f=>[f.path,f.size+' B',when(f.updated)]))}},{shell:['memory show','memory list']})
cmd('memory-export','project','<path>','Write all shared memory to one Markdown file','把共享记忆导出成一个 Markdown 文件',async(c,a)=>{
 const file=resolve(c.cwd,a.path);if(existsSync(file))fail(c.t('文件已存在，没有覆盖：','The file exists and was not replaced: ')+file,'exists')
 const {files=[]}=await c.call('memoryList'),out=[];for(const f of files){const p=f.path.replace(/\\/g,'/'),r=await c.call('memoryRead',{folder:dirname(p),name:basename(p)});out.push('<!-- '+p+' -->\n'+r.content.trim())}
 writeFileSync(file,out.join('\n\n')+'\n',{mode:0o600});return {data:{path:file,files:files.length},text:files.length+c.t(' 个文件已写入 ',' files written to ')+file}
},{shell:['memory export'],risk:'write'})
cmd('remember','project','<text...>','Save something you say to remember','保存你指定的信息',async(c,a)=>{
 const name='remembered.md',folder='10_user';let old='';try{old=(await c.call('memoryRead',{folder,name})).content}catch{}
 await c.call('memoryWrite',{folder,name,content:(old||'# Remembered\n')+'\n- '+new Date().toLocaleDateString('en-CA')+' '+a.text.replace(/\s*\n\s*/g,' ')+'\n'});return {data:{path:folder+'/'+name},text:c.t('已记到 ','Saved to ')+folder+'/'+name}
},{risk:'write'})
cmd('recall','project','<query...>','Search memory','检索记忆',async(c,a)=>{const r=await c.call('memorySearch',{query:a.query});return {data:r,text:r.length?r.slice(0,30).map(x=>x.path+':'+x.line+'  '+one(x.text,160)).join('\n'):c.t('没有匹配的记忆','No match')}},{shell:['memory search']})
cmd('checkpoint','project','[note...]','Save a hand-over checkpoint','保存交接检查点',async(c,a)=>{const r=await c.call('checkpointCreate',{project:P(c),chat:needChat(c),note:a.note});return {data:{id:r.id},text:c.t('检查点 #','Checkpoint #')+r.id}},{shell:['checkpoint create'],risk:'write'})
cmd('checkpoints','project','[id:int]','List or read checkpoints','查看检查点',async(c,a)=>{if(a.id){const r=await c.call('checkpointGet',{id:a.id});return {data:r,text:r.text}}const r=await c.call('checkpointList',{limit:30});return {data:r,text:r.length?table(r.map(x=>['#'+x.id,x.kind,when(x.created),x.task?'task #'+x.task:'chat #'+x.chat,one([x.data.note,x.data.goal].filter(Boolean).join(' · '),50)])):c.t('没有检查点','No checkpoints')}},{shell:['checkpoint list','checkpoint show']})
cmd('handoff','project','<agent> [task:int]','Hand this conversation or a task to another agent','把会话或任务交接给另一个 Agent',async(c,a)=>{
 if(a.task){const r=await c.call('taskHandoff',{id:a.task,agent:a.agent});return {data:r,text:'#'+a.task+' → '+r.task.agent+c.t('，检查点 #',', checkpoint #')+r.checkpoint}}
 const chat=needChat(c),p=await c.call('checkpointCreate',{project:P(c),chat});await BY.get('agent').run(c,{id:a.agent});return {data:{checkpoint:p.id,agent:c.session.agent},text:c.t('已存检查点 #','Checkpoint #')+p.id+c.t('，接下来由 ','. Next: ')+c.session.agent+c.t(' 接着这个会话做',' continues this conversation')}
},{risk:'write'})

// ===== 任务与多 Agent =====
cmd('agents','task','','Native and external agents','原生与外部 Agent',async c=>{const list=await c.call('taskAgents');return {data:list,effect:c.ui?'pick-agent':undefined,text:table(list.map(x=>[(x.id===c.session.agent?'* ':'  ')+x.id,x.label,x.kind==='native'?c.t('原生','native'):x.kind==='seat'?c.t('外部','external'):c.t('模型','model'),x.modes.join('/')]))+'\n\n'+c.t('只能 think 的助手管不住写入范围，所以不给它文件夹。','Agents limited to think cannot be confined to a folder, so they get no files.')}},{shell:['agent list','agent detect']})
cmd('agent','task','<id>','Choose who answers here, or auto','选择当前会话由谁执行，auto 为原生',async(c,a)=>{
 if(['auto','native','pharness','api-auto'].includes(a.id)){c.set({agent:'api-auto'});return {data:{agent:'api-auto'},text:'Pharness'}}
 const list=await c.call('taskAgents'),x=list.find(y=>y.id===a.id||y.label.toLowerCase()===a.id.toLowerCase())??fail(c.t('没有找到这个 Agent，或它现在不可用','That agent was not found or is not usable now'),'not_found')
 if(x.kind==='model')return BY.get('model').run(c,{id:x.id.replace('model-','')})
 c.set({agent:x.id,model:null,modelName:null});return {data:x,text:x.label+' ['+x.modes.join('/')+']'}
},{shell:['agent show']})
cmd('agent-test','task','<id>','Ask an agent one small question to prove it works','真实问一句，确认 Agent 可用',async(c,a)=>{
 const r=await c.call('taskCreate',{goal:'agent test',tasks:[{key:'t',title:'agent test: '+a.id,brief:'Reply with exactly: OK',mode:'think',agent:a.id,timeoutMs:180000}],source:'test'}),t=await c.wait(r.group)
 const x=t[0];return {ok:x.status==='done',data:{id:a.id,status:x.status,ms:(x.ended??0)-(x.started??0),answer:one(x.result,200)},text:a.id+': '+statusText(x,c.lang)+' '+one(x.result,200)}
},{shell:['agent test'],risk:'write'})
cmd('tasks','task','[filter]','All tasks, or active / a status / a group','全部任务，可按状态筛选',async(c,a)=>{const g=/^g(\d+)$/.exec(a.filter??'')?.[1],list=await c.call('taskList',g?{group:Number(g)}:{status:a.filter});return {data:list,text:taskTable(list,c)}},{shell:['task list']})
cmd('workers','task','','What is running now','查看后台执行者',async c=>{const list=await c.call('taskList',{status:'running'});return {data:list,text:taskTable(list,c)}},{alias:['subagents']})
cmd('queue','task','','Waiting tasks and what they wait for','等待队列与依赖',async c=>{const list=(await c.call('taskList',{status:'active',limit:200})).filter(t=>t.status!=='running').reverse();return {data:list,text:list.length?table(list.map(t=>[...taskRow(t,c),t.after.length?'← '+t.after.map(x=>'#'+x).join(' '):''])):c.t('队列是空的','The queue is empty')}})
cmd('task','task','<id:int>','One task: progress, result and changes','查看指定任务',async(c,a)=>{
 const r=await c.call('taskGet',{id:a.id}),t=r.task
 return {data:r,text:'#'+t.id+' '+t.title+'\n'+table([[c.t('状态','Status'),statusText(t,c.lang)],[c.t('项目','Project'),t.projectName||'-'],['Agent',(t.usedAgent||t.agent)+(t.attempts>1?' · '+c.t('第 '+t.attempts+' 次','attempt '+t.attempts):'')],[c.t('检查','Checks'),t.verified||c.t('未运行','not run')],[c.t('改动','Files'),t.files.length?t.files.map(f=>f.kind[0]+' '+f.path).join(', '):'-']])+(t.result||r.live?'\n\n'+(r.live||t.result):'')+(t.status==='review'?'\n\n/diff '+t.id+'   /merge '+t.id+'   /discard '+t.id:'')}
},{shell:['task show']})
cmd('plan','task','[goal...]','Break a goal into tasks without starting','生成计划，不执行',async(c,a)=>{const goal=a.goal??usage('/plan <goal>'),p=await c.call('taskPlan',{text:goal,project:P(c)});if(!p.tasks.length)return {data:p,text:p.question};const names=new Map((await c.call('state',{scope:'standalone'})).projects.map(x=>[x.id,x.name]));return {data:p,text:p.tasks.map(t=>t.key+'. '+t.title+' ['+[names.get(t.project)??'-',t.mode,t.agent].join(' · ')+']'+(t.after.length?' ← '+t.after.join(', '):'')+'\n   '+one(t.brief,200)).join('\n')+'\n\n'+c.t('执行：/dispatch 加上同一句话','Start it: /dispatch with the same text')}},{shell:['plan']})
cmd('dispatch','task','<goal...>','Split, assign, run and report','自动拆分、分配、执行并汇总',async(c,a)=>{
 let agent,text=a.goal;const m=/^@([\w.-]+)\s+([\s\S]+)$/.exec(text);if(m){agent=m[1];text=m[2]}
 const r=await c.call('taskDispatch',{text,project:P(c),agent,source:c.ui?'tui':'cli',...(c.ui?{chat:await ensureChat(c)}:{})});if(r.question&&!r.tasks.length)return {data:r,text:r.question}
 return {data:r,effect:'tasks',group:r.group,text:c.t('已开始，任务组 g','Started group g')+r.group+'\n'+taskTable(r.tasks,c)}
},{shell:['dispatch'],risk:'write',example:'/dispatch @claude 审查登录模块'})
cmd('parallel','task','<tasks...>','Run several tasks at once, separated by ;;','同时运行多个任务，用 ;; 分隔',async(c,a)=>{const list=a.tasks.split(/\s*;;\s*/).filter(Boolean),id=needProject(c);if(list.length<2)usage('/parallel A ;; B');const r=await c.call('taskCreate',{goal:a.tasks,source:'parallel',tasks:list.map((x,i)=>{const m=/^@([\w.-]+)\s+([\s\S]+)$/.exec(x);return {key:'t'+(i+1),project:id,brief:m?m[2]:x,mode:'write',agent:m?m[1]:'auto'}})});return {data:r,effect:'tasks',group:r.group,text:taskTable(r.tasks,c)}},{risk:'write',example:'/parallel 补测试 ;; @claude 更新文档'})
cmd('background','task','<text...>','Run one task in the background','把一件事放到后台做',async(c,a)=>{const project=P(c),r=await c.call('taskCreate',{goal:a.text,source:'background',tasks:[{key:'t',project,brief:a.text,mode:project==null?'think':c.session.readOnly?'read':'write',agent:c.session.agent??'auto',model:c.session.model??undefined}]});return {data:r,effect:'tasks',group:r.group,text:taskTable(r.tasks,c)}},{risk:'write'})
cmd('goal','task','[text...]','Set a long-running goal or show current ones','建立持续目标或查看当前目标',async(c,a)=>{if(a.text)await c.call('permanentCreate',{project:P(c),chat:await ensureChat(c),title:one(a.text,40),goal:a.text,attended:true});const {jobs}=await c.call('permanentList');return {data:jobs,text:jobs.length?table(jobs.map(j=>['#'+j.id,j.status,j.steps+(j.max_steps?'/'+j.max_steps:''),one(j.goal,60)]))+'\n\n'+c.t('持续目标只读推进；需要改文件请用 /dispatch。','Goals advance read-only. Use /dispatch to change files.'):c.t('没有持续目标','No goals')}},{risk:'write'})
cmd('logs','task','[id:int]','Task log','查看执行日志',async(c,a)=>{const id=a.id??(await c.call('taskList',{limit:1}))[0]?.id??fail(c.t('没有任务','No tasks'),'not_found'),r=await c.call('taskGet',{id});return {data:r.events,text:r.events.map(e=>new Date(e.at).toLocaleTimeString('sv-SE')+'  '+e.type+'  '+Object.entries(e.data).map(([k,v])=>k+'='+(typeof v==='object'?JSON.stringify(v):v)).join(' ')).join('\n')}},{shell:['task logs']})
const control=(name,op,en,zh,more={})=>cmd(name,'task','<id:int>',en,zh,async(c,a)=>{const t=await c.call(op,{id:a.id});return {data:t,text:'#'+t.id+' '+(t.control?c.t('正在处理','in progress'):statusText(t,c.lang))}},{risk:'write',...more})
control('pause','taskPause','Pause a task and keep a checkpoint','暂停任务并留检查点',{shell:['task pause']})
control('continue','taskResume','Continue a paused or interrupted task','继续已暂停或已中断的任务',{shell:['task resume','task run']})
control('retry','taskRetry','Try a failed task again','受控重试任务',{shell:['task retry']})
control('cancel','taskStop','Cancel a task','取消任务')
cmd('stop','task','[id:int]','Stop a task, or the current answer','停止指定任务或当前回答',async(c,a)=>{if(a.id){const t=await c.call('taskStop',{id:a.id});return {data:t,text:'#'+t.id+' '+c.t('正在停止','stopping')}}const r=await c.call('stopTurn',{chat:needChat(c)});return {data:r,text:r.stopped?c.t('正在停止','Stopping'):c.t('没有正在进行的回答','Nothing is running here')}},{shell:['task stop'],risk:'write'})
cmd('concurrency','task','[n]','How many tasks run at once; auto fits this machine','同时运行的任务数，auto 按机器容量',async(c,a)=>{if(a.n)await setConfig(c,'concurrency',a.n);const h=await c.call('hostConfigGet');return {data:{concurrency:h.concurrency,automatic:h.automatic},text:h.concurrency+(h.automatic?' (auto)':'')}},{risk:'write'})

// ===== 编码与验收 =====
async function editsTarget(c,id){
 if(id)return {task:id,...await c.call('taskDiff',{id})}
 const chat=needChat(c),e=await c.call('sessionEdits',{chat})??fail(c.t('没有等待确认的改动','No staged changes'),'no_changes');return {...await c.call('editsDiff',{run:e.run,chat}),run:e.run,chat}
}
cmd('diff','code','[task:int]','Staged changes here or in a task','查看代码变化',async(c,a)=>{const d=await editsTarget(c,a.task);return {data:{hash:d.hash,complete:d.complete,risky:d.risky,files:d.files},text:(d.risky?.length?c.t('请留意敏感文件：','Look closely at: ')+d.risky.join(', ')+'\n':'')+diffText(d)}},{shell:['task diff']})
cmd('merge','code','[task:int]','Review, confirm, then write changes to the folder','查看待合并结果，确认后写入',async(c,a)=>{
 const d=await editsTarget(c,a.task);if(!d.complete)fail(c.t('改动太大，这里显示不完整，请在桌面版查看后再采用','The change is too large to show in full here. Review it in the desktop app.'),'too_large')
 await sure(c,diffText(d)+'\n\n'+(d.risky?.length?c.t('含敏感文件：','Includes sensitive files: ')+d.risky.join(', ')+'\n':'')+c.t('把这 ','Write these ')+d.files.length+c.t(' 个文件写进项目文件夹？',' files into the project folder?')+(d.shared?.length?c.t('（包含任务 ',' (includes tasks ')+d.shared.map(x=>'#'+x).join(' ')+')':''))
 if(a.task)await c.call('taskApply',{id:a.task,hash:d.hash});else await c.call('editsApply',{run:d.run,chat:d.chat,hash:d.hash});return {data:{files:d.files.map(f=>f.path)},text:c.t('已写入 ','Wrote ')+d.files.length+c.t(' 个文件；没有提交到 Git',' files. Nothing was committed to Git.')}
},{shell:['task merge'],risk:'confirm'})
cmd('discard','code','[task:int]','Throw staged changes away','放弃暂存改动',async(c,a)=>{const d=await editsTarget(c,a.task);await sure(c,c.t('放弃这 ','Discard ')+d.files.length+c.t(' 个文件的改动？不能恢复。',' staged files? This cannot be undone.'));if(a.task)await c.call('taskDiscard',{id:a.task});else await c.call('editsDiscard',{run:d.run,chat:d.chat});return {text:c.t('已放弃','Discarded')}},{shell:['task discard'],risk:'confirm'})
cmd('undo','code','[task:int]','Take back applied changes','撤销已采用的改动',async(c,a)=>{
 if(a.task){await sure(c,c.t('把任务 #','Restore the files changed by task #')+a.task+c.t(' 采用的改动撤回？之后又改过的文件不会被覆盖。','? Files changed since then are not overwritten.'));await c.call('taskUndo',{id:a.task});return {text:c.t('已撤销，改动回到待确认','Undone. The changes are staged again.')}}
 const chat=needChat(c),r=(await c.call('chatRuns',{chat})).runs.find(x=>['merged','interrupted'].includes(x.edits?.state))??fail(c.t('没有可以撤销的改动','Nothing to undo'),'no_changes');await sure(c,r.edits.files.map(f=>f.kind+' '+f.path).join('\n')+'\n\n'+c.t('撤销这些文件的改动？','Undo these files?'));await c.call('editsUndo',{run:r.id,chat});return {text:c.t('已撤销','Undone')}
},{shell:['task undo'],risk:'confirm'})
cmd('review','code','[task:int]','Independent read-only review of staged changes','独立审查改动',async(c,a)=>{const d=await editsTarget(c,a.task),chat=d.chat??(await c.call('taskGet',{id:a.task})).task.chat,r=await c.call('editsReview',{run:d.run,chat});if(!r.ok)fail(c.t('没有得到审查意见：','No review: ')+r.reason,'review_failed');return {data:r.review,text:typeof r.review==='string'?r.review:reviewText(r.review)}})
const reviewText=r=>[[r.verdict,r.summary].filter(Boolean).join(' · '),...(r.findings??r.issues??[]).map(f=>'- '+(f.severity?'['+f.severity+'] ':'')+[f.file??f.path,f.line].filter(Boolean).join(':')+' '+(f.message??f.summary??f.text??f.issue??''))].filter(Boolean).join('\n')
cmd('security-review','code','','Review the code for security problems','审查代码安全问题',async c=>{const id=needProject(c),r=await c.call('taskCreate',{goal:'Security review',source:'security',tasks:[{key:'s',project:id,title:c.t('安全审查','Security review'),mode:'read',brief:'Review this project for real security problems: injection, unsafe file or command handling, missing authorization, secrets in the repository, unsafe deserialization, weak cryptography, exposed services. Read the entry points first. Report only findings you can point to: file and line, how it can be abused, how severe, how to fix. Say what you did not look at. Never print the value of a secret you find.'}]});return {data:r,effect:'tasks',group:r.group,text:taskTable(r.tasks,c)}},{risk:'write'})
const check=async(c,more)=>{const chat=await ensureChat(c),r=await c.withApprovals(c.call('sessionCheck',{project:P(c),chat,...more}),x=>x.chat===chat);return {ok:r.ok,exit:!r.checks.some(x=>x.state==='failed')&&r.checks.some(x=>x.state==='not_run')?'approval':undefined,data:r,text:r.checks.map(x=>({passed:'✓ ',failed:'✗ ',not_run:'- '})[x.state]+x.command+(x.state==='passed'?'':'\n'+x.text)).join('\n')}}
cmd('test','code','','Run the project tests','运行项目测试',c=>{needProject(c);return check(c,{})},{risk:'write'})
cmd('check','code','','Types, lint and tests the project defines','统一检查格式、类型与测试',c=>{needProject(c);return check(c,{all:true})},{risk:'write'})
cmd('worktree','code','[action:list|new|remove] [name]','Isolated Git work trees','管理 Git 隔离工作区',async(c,a)=>{needProject(c);const repoDir=(await state(c)).current.path;if(a.action==='new')await c.call('wtCreate',{repoDir,id:a.name??usage('/worktree new <name>')});if(a.action==='remove'){await sure(c,c.t('移除工作区 ','Remove work tree ')+(a.name??'')+'?');await c.call('wtRemove',{repoDir,id:a.name})}const r=await c.call('wtList',{repoDir});return {data:r,text:r.git?table(r.worktrees.map(w=>[w.branch??'-',w.path])):c.t('不是 Git 仓库；Pharness 改用普通隔离副本','Not a Git repository. Pharness uses plain isolated copies.')}},{risk:'confirm'})

// ===== 扩展与权限 =====
cmd('skills','extend','[query...]','Installed Skills','查看已装的 Skill',async(c,a)=>{const v=await c.call('skillsView',{project:P(c)}),q=(a.query??'').toLowerCase(),l=v.active.filter(s=>!q||(s.name+s.description).toLowerCase().includes(q));return {data:l,text:l.length?table(l.map(s=>[s.name,one(inLang(s.description,c.lang),70)])):c.t('没有匹配的 Skill','No match')}},{shell:['skills list']})
cmd('skill','extend','<name> [text...]','Read a Skill, or use it on a request','查看 Skill，或用它处理一句话',async(c,a)=>{const s=await c.call('skillPreview',{project:P(c),name:a.name});return a.text?{effect:'send',send:'Use the Skill "'+s.name+'" for this request (read it first): '+a.text}:{data:s,text:s.name+'\n'+s.description+'\n\n'+s.body}})
cmd('tools','extend','','Native tools and whether they are on','工具能力与开关',async c=>{const [s,m]=await Promise.all([readConfig(c),c.call('mcpList')]),r=[['list/read/search files',c.t('项目文件夹内，需授权','inside the project folder, needs access')],['write/edit/move/delete',c.t('只写隔离副本，采用前要确认','isolated copy only, applied after you confirm')],['run_command',s.commands],['web_search / open_page',shown(s.websearch)],['skills',shown(s.skills)],['memory',shown(s.memory)],['delegate / project_tasks',shown(s.team)],...m.map(x=>['mcp:'+x.name,x.status??(x.enabled?'on':'off')])];return {data:r.map(([name,state])=>({name,state})),text:table(r)}})
cmd('mcp','extend','[action:list|add|remove|on|off|test] [name] [command...]','MCP servers','查看与管理 MCP',async(c,a)=>{
 const name=()=>a.name??usage('/mcp '+a.action+' <name>')
 if(a.action==='add'){const w=splitWords(a.command??usage('/mcp add <name> <command or https url>')),url=/^https:\/\//.test(w[0]);await sure(c,c.t('添加 MCP 服务器 ','Add MCP server ')+name()+': '+a.command+'\n'+(url?'':c.t('启用后会在本机运行这个程序。','This program runs on your computer when enabled.')));await c.call('mcpSave',url?{name:a.name,transport:'http',url:w[0]}:{name:a.name,command:w[0],args:w.slice(1)})}
 if(a.action==='remove'){await sure(c,c.t('移除 MCP 服务器 ','Remove MCP server ')+name()+'?');await c.call('mcpRemove',{name:a.name})}
 if(a.action==='on'||a.action==='off')await c.call('mcpToggle',{name:name(),enabled:a.action==='on'})
 if(a.action==='test'){const r=await c.call('mcpTest',{name:name()});return {data:r,text:JSON.stringify(r,null,2)}}
 const l=await c.call('mcpList');return {data:l,text:l.length?table(l.map(x=>[x.name,x.status??'',x.transport??''])):c.t('没有 MCP 服务器','No MCP servers')}
},{shell:['mcp'],risk:'confirm'})
cmd('plugins','extend','','What extends Pharness here','扩展情况',async c=>{const [v,m,ag]=await Promise.all([c.call('skillsView',{project:P(c)}),c.call('mcpList'),c.call('taskAgents')]);const d={skills:v.active.length,mcp:m.length,agents:ag.filter(x=>x.kind==='seat').length};return {data:d,text:table([['Skill',d.skills],['MCP',d.mcp],['Agent',d.agents]])+'\n\n'+c.t('扩展通过 Skill、MCP 和 Agent 适配器接入。还没有单独的代码插件格式，因此这里没有安装入口。','Extensions come in as Skills, MCP servers and agent adapters. There is no separate code plugin format yet, so nothing to install here.')}},{alias:['extensions'],shell:['plugins list']})
cmd('hooks','extend','','Lifecycle hooks','生命周期钩子',async c=>{const s=await c.call('enterpriseStatus');return {data:s,text:s.active?c.t('宿主注入的审计与策略钩子已生效','Host audit and policy hooks are active'):c.t('没有启用钩子。钩子只能由宿主代码注入，不接受用户脚本，避免绕过审批。','No hooks. They can only be injected by host code, not user scripts, so approval cannot be bypassed.')}},{shell:['hooks list']})
cmd('presets','extend','[name] [text...]','Reusable task prompts','可复用任务提示词',async(c,a)=>{const v=(await c.call('skillsView',{project:P(c)})).active.filter(s=>s.origin?.kind==='builtin');if(!a.name)return {data:v.map(s=>s.name),text:table(v.map(s=>[s.name,one(inLang(s.description,c.lang),70)]))+'\n\n/presets <name> <text>'};return BY.get('skill').run(c,a)})
cmd('permissions','extend','[action:grant|revoke|clear] [key...]','Folder and command permissions','查看、调整目录与命令权限',async(c,a)=>{
 const s=await state(c),chat=c.session.chat;let saved=null
 if(a.action){const op={grant:'permissionGrant',revoke:'permissionRevoke',clear:'permissionClear'}[a.action];if(a.action==='grant')await sure(c,c.t('以后在这个文件夹里直接运行 ','Always run in this folder without asking: ')+(a.key??usage('/permissions grant <command>'))+'?');await c.call(op,{project:P(c),chat:needChat(c),cap:'command',key:a.key})}
 if(chat)try{saved=await c.call('permissionGet',{project:P(c),chat})}catch{}
 return {data:{global:s.settings.permission,project:s.current?.permission??null,folder:s.thread?.id===chat?s.thread?.access??null:null,commands:saved?.allow?.command??[]},text:table([[c.t('全局','Global'),s.settings.permission],[c.t('项目','Project'),s.current?.permission??'-'],[c.t('这个会话','This conversation'),s.thread?.id===chat&&chat?s.thread.access.decision+(s.thread.access.dir?'  '+s.thread.access.dir:''):'-'],[c.t('直接运行的命令','Always allowed commands'),(saved?.allow?.command??[]).join(', ')||'-']])}
},{shell:['permissions list'],risk:'confirm'})
cmd('managed','extend','[mode:on|off]','Fully managed: stop asking at every step, two models check risky steps instead','全托管：不再逐步询问，有风险的步骤改由两个模型互审',async(c,a)=>{
 const chat=await ensureChat(c),at={project:P(c),chat};let s=await c.call('managedGet',at)
 if(a.mode==='on'){
  if(!s.ready)fail(c.t('全托管需要至少两个不同的模型或助手互相审查，请先再连接一个','Fully managed needs at least two different models or agents to check each other. Connect one more first.'))
  await sure(c,c.t('开启后，这个会话里改文件、跑命令、用连接的服务和操作电脑都不再逐步问你；有风险的步骤由 '+s.reviewers.join('、')+' 互审，都同意才做。付款、发布、推送、改权限和大量删除仍然问你。确定开启？','From now on this conversation changes files, runs commands, uses connected services and operates the computer without asking each time. Risky steps run only when '+s.reviewers.join(' and ')+' both agree. Payments, publishing, pushing, permission changes and mass deletion still ask you. Turn it on?'))
  s=await c.call('managedSet',{...at,on:true,confirmed:true})
 }else if(a.mode==='off')s=await c.call('managedSet',{...at,on:false})
 return {data:s,text:s.on?c.t('全托管：开','Fully managed: on'):c.t('全托管：关','Fully managed: off')}
},{alias:['autopilot'],risk:'confirm'})
cmd('sandbox','extend','[mode:on|off]','Sandbox: run commands in a throw-away copy; other files cannot be changed or deleted','沙箱：命令在临时副本里运行，其他文件不会被改动或删除',async(c,a)=>{
 const s=a.mode?await c.call('sandboxSet',{on:a.mode==='on'}):await c.call('sandboxGet')
 const text=s?.ready===false?c.t('沙箱：这台电脑不支持','Sandbox: not available on this computer'):s?.on?c.t('沙箱：开','Sandbox: on'):c.t('沙箱：关','Sandbox: off')
 return {data:s,text:text+(s?.kind?' ('+s.kind+')':'')}
},{risk:'write'})
cmd('allow-dir','extend','[choice:yes|no]','Let this conversation use its folder','允许或拒绝当前会话访问文件夹',async(c,a)=>{const chat=await ensureChat(c);await c.call('decideDir',{project:P(c),chat,allow:a.choice!=='no'});return {text:a.choice==='no'?c.t('已拒绝','Denied'):c.t('已允许','Allowed')}},{risk:'write'})
cmd('approvals','extend','','What waits for your decision','查看等待批准的请求',async c=>{const l=await c.call('approvals');return {data:l,text:l.length?table(l.map(x=>[x.id,x.kind,x.kind==='command'?[x.program,...x.args].join(' '):x.kind==='folder'?x.path+' · '+x.title:x.query])):c.t('没有等待批准的请求','Nothing is waiting')}},{shell:['approvals']})
const decide=(name,allow,en,zh)=>cmd(name,'extend','[id] [scope:always]',en,zh,async(c,a)=>{const l=await c.call('approvals'),id=a.id&&/^\d+$/.test(a.id)?'task-'+a.id:a.id??(l.length===1?l[0].id:l.length?usage(l.map(x=>x.id).join('\n')):fail(c.t('没有等待批准的请求','Nothing is waiting'),'not_found'));await c.call('approvalDecide',{id,allow,always:a.scope==='always'});return {data:{id,allow},text:id+' '+(allow?c.t('已批准','approved'):c.t('已拒绝','denied'))}},{shell:[name],risk:'write'})
decide('approve',true,'Approve one request','批准一个请求')
decide('deny',false,'Deny one request','拒绝一个请求')
cmd('reload','extend','','Rescan agents, Skills and MCP','重新扫描 Agent、Skill 与 MCP',async c=>{const [a,v,m]=await Promise.all([c.call('agents'),c.call('skillsView',{project:P(c)}),c.call('mcpRefresh').catch(()=>null)]);return {data:{agents:a.agents.length,skills:v.active.length,mcp:!!m},text:'Agent '+a.agents.length+' · Skill '+v.active.length+(m?' · MCP ✓':'')}})
Object.freeze(REG)
