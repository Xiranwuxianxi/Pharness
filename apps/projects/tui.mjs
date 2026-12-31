// 终端界面：输入、状态与定时刷新。画面全部由 tui-view.mjs 生成，业务全部走统一命令与服务接口。
// 默认连接（必要时启动）后台服务：关掉终端或 SSH 断开，已经交代的任务继续跑，再次打开接着看。
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {createContext,loadSession,openHost,projectAt,saveSession} from './client.mjs'
import {spawnDaemon} from './daemon.mjs'
import {ensureChat,findCommand,runCommand,runSlash,unavailable} from './commands.mjs'
import {inLang} from './cli-text.mjs'
import {localizeChatTitle} from './public/i18n.js'
import {THEMES,argHint,clean,painter,render,suggest} from './tui-view.mjs'

const KEYS={'\r':'enter','\n':'newline','\t':'tab','\x7f':'backspace','\b':'backspace','\x1b':'esc','\x1b\r':'newline','\x1b\n':'newline','\x1b[13;2u':'newline','\x1b[27;2;13~':'newline','\x1b[A':'up','\x1b[B':'down','\x1b[C':'right','\x1b[D':'left','\x1bOA':'up','\x1bOB':'down','\x1bOC':'right','\x1bOD':'left','\x1b[H':'home','\x1b[F':'end','\x1bOH':'home','\x1bOF':'end','\x1b[1~':'home','\x1b[4~':'end','\x1b[3~':'delete','\x1b[5~':'pageup','\x1b[6~':'pagedown','\x1b[Z':'shift-tab','\x1b[1;5C':'word-right','\x1b[1;5D':'word-left','\x1bb':'word-left','\x1bf':'word-right','\x17':'delete-word','\x15':'delete-line','\x01':'home','\x05':'end'}
for(const c of 'cdglnoptyr')KEYS[String.fromCharCode(c.charCodeAt(0)-96)]??='ctrl-'+c
/** 把终端送来的字节拆成按键与文字；粘贴整段作为一次输入，里面的换行不会触发发送。 */
export function createDecoder(emit){
 let paste=null,rest=''
 return chunk=>{
  let s=rest+chunk;rest=''
  while(s){
   if(paste!==null){
    const end=s.indexOf('\x1b[201~')
    if(end<0){const keep=/\x1b(\[(2(0(1)?)?)?)?$/.exec(s)?.[0]??'';paste+=s.slice(0,s.length-keep.length);rest=keep;return}
    emit('text',clean(paste+s.slice(0,end)));paste=null;s=s.slice(end+6);continue
   }
   if(s.startsWith('\x1b[200~')){paste='';s=s.slice(6);continue}
   if(s[0]==='\x1b'){
    const m=/^\x1b(?:\[[0-?]*[ -/]*[@-~]|O[A-Z]|[\r\nbf])/.exec(s),seq=m?.[0]??'\x1b'
    // 序列还没收全（跨数据块）就等下一块；单独一个 Esc 立即生效。
    if(!m&&/^\x1b\[[0-?]*$/.test(s)){rest=s;return}
    if(KEYS[seq])emit('key',KEYS[seq]);s=s.slice(seq.length);continue
   }
   if(KEYS[s[0]]){
    // 没有括号粘贴的终端会把多行一次送来：中间的回车当换行。
    if(s[0]==='\r'&&s.length>1&&/^\r\n?[^\x1b\r\n]/.test(s)){emit('key','newline');s=s.replace(/^\r\n?/,'');continue}
    emit('key',KEYS[s[0]]);s=s.slice(1);continue
   }
   const text=/^[^\x00-\x1f\x7f]+/.exec(s)?.[0]
   if(text)emit('text',text);s=s.slice(text?.length||1)
  }
 }
}
const PICK={session:{cmd:'resume',title:['Conversations','会话'],item:(x,lang)=>({label:'#'+x.id+' '+localizeChatTitle(x.title,lang),detail:[x.projectName,new Date(x.updated).toLocaleString('sv-SE').slice(5,16)].filter(Boolean).join(' · '),value:String(x.id)})},
 model:{cmd:'model',title:['Models','模型'],first:{label:'auto',detail:'',value:'auto'},item:x=>({label:x.name,detail:[x.provider,x.tools&&'tools',x.vision&&'vision',x.reasoning&&'reasoning'].filter(Boolean).join(' · '),value:String(x.id)})},
 project:{cmd:'project',title:['Projects','项目'],item:x=>({label:x.name,detail:x.path,value:String(x.id)})},
 agent:{cmd:'agent',title:['Agents','Agent'],first:{label:'auto',detail:'',value:'auto'},item:x=>({label:x.label,detail:x.id+' · '+x.modes.join('/'),value:x.id})}}
const back=(s,i)=>i<=0?0:i-(i>1&&/[\udc00-\udfff]/.test(s[i-1])?2:1),ahead=(s,i)=>i>=s.length?s.length:i+(/[\ud800-\udbff]/.test(s[i])?2:1)

/** 界面控制器：不依赖真实终端，测试可以直接喂按键、取画面。 */
export function createTui({api,db,session={},lang='en',forceLang=null,themeName='aurora',depth,size=()=>({cols:100,rows:30}),write=()=>{},onExit=()=>{},history=[],remember=()=>{},now=Date.now,cwd=process.cwd()}){
 const t=(zh,en)=>s.lang==='zh'?zh:en
 const s={lang,entries:[],live:null,tasks:[],panel:true,input:'',cursor:0,menu:null,ask:null,secret:null,running:null,scroll:0,frame:0,flash:'',queued:0,concurrency:0,host:!!api.remote,projectName:null,chat:null,agent:'auto',modelName:null,effort:null,readOnly:!!session.readOnly,context:null}
 const queue=[],notes=[];let messages=[],files=[],filesOf=null,agents=[],approvals=[],dismissed=false,at=history.length,draft='',quit=0,closed=false,busy=null,modal=null,stopping=false,flashUntil=0,sig='',refreshing=null,skin=painter(themeName,depth)
 const flash=(text,ms=4000)=>{s.flash=inLang(clean(text).split('\n')[0],s.lang);flashUntil=now()+ms}
 const note=(body,role='note',literalText=false)=>{if(body)notes.push({after:messages.at(-1)?.id??0,role,body:literalText?clean(body):inLang(clean(body),s.lang)});rebuild();s.scroll=0}
 const label=role=>agents.find(a=>a.id===role)?.label??(role==='api-auto'?'Pharness':role)
 function rebuild(){
  const out=[],pend=[...notes];const put=id=>{while(pend.length&&pend[0].after<=id)out.push(pend.shift())}
  put(0);for(const m of messages){if(m.role!=='pending')out.push({role:m.role,name:label(m.role),body:m.role==='error'?inLang(m.body,s.lang):m.body});put(m.id)}
  out.push(...pend);s.entries=out
 }
 const ask=question=>new Promise(done=>{modal={text:question,done};sync()})
 const ui={themes:()=>Object.keys(THEMES),setTheme(n){themeName=n;skin=painter(n,depth);save()},changed(patch){if('chat' in patch||'project' in patch){messages=[];sig='';s.context=null}sync();save()}}
 const c=createContext({api,db,session,lang,cwd,ui,confirm:ask,secret:q=>new Promise((done,no)=>{s.secret=clean(q);s.input='';s.cursor=0;s.menu=null;modal={secret:true,done,no}})})
 const save=()=>{if(db&&db!==':memory:')saveSession(db,{...loadSession(db),project:session.project??null,agent:session.agent??null,model:session.model??null,modelName:session.modelName??null,theme:themeName})}
 function sync(){
  Object.assign(s,{agent:session.agent??'auto',modelName:session.modelName??null,effort:session.effort??null,readOnly:!!session.readOnly,chat:session.chat??null,queued:queue.length,host:!!api.remote})
  const a=approvals[0]
  s.ask=modal&&!modal.secret?{text:modal.text,modal:true,count:1}:a?{text:a.kind==='command'?t('运行一次：','Run once: ')+[a.program,...a.args].join(' '):a.kind==='folder'?t('任务「','Task "')+a.title+t('」要访问文件夹 ','" wants to use ')+a.path:t('发送这条查询：','Send this query: ')+a.query,more:a.kind==='command'&&a.cwd?a.cwd:'',count:approvals.length}:null
 }
 // 回合刚交出去、执行还没真正开始时停止不会生效：记住意图，下次刷新再停，直到这一轮结束。
 const stopNow=()=>c.call('stopTurn',{chat:session.chat}).catch(()=>{})
 // ---- 取数：同一时刻只有一次刷新在跑 ----
 const refresh=()=>refreshing??=(async()=>{
  try{
   const [st,list,ap,cfg]=await Promise.all([c.call('state',{project:session.project??null,chat:session.chat??undefined,scope:session.project==null?'standalone':'project'}),c.call('taskList',{limit:60}),c.call('approvals'),c.call('hostConfigGet')])
   if(closed)return
   s.lang=c.lang=forceLang??st.settings.lang;s.projectName=session.project==null?null:st.current?.name??null
   s.concurrency=cfg.concurrency??cfg.effective??0;approvals=ap
   const mark=list.map(x=>x.id+x.status).join();for(const x of list){const old=s.tasks.find(y=>y.id===x.id);if(old&&old.status!==x.status&&['review','done','failed','waiting'].includes(x.status))flash('#'+x.id+' '+x.title+' → '+x.status,8000)}
   s.tasks=list
   if(session.chat&&st.thread?.id===session.chat){const v=st.context?.view;s.context=v?{used:v.used,budget:v.limit}:st.context?.status??null;const next=st.messages,k=session.chat+':'+next.length+':'+(next.at(-1)?.id??0)+(next.at(-1)?.role??'')+mark.length;if(k!==sig){sig=k;messages=next;rebuild()}}
   else if(!session.chat){s.context=null;if(messages.length){messages=[];rebuild()}}
   const last=messages.at(-1)
   if(last?.role==='pending'){
    if(stopping)await stopNow()
    const r=await c.call('chatRuns',{chat:session.chat}),d=r.active?await c.call('chatRuns',{chat:session.chat,run:r.active}):null,e=d?.events?.filter(x=>x.type==='tool_start'||x.type==='tool'||x.name).at(-1)
    s.running={agent:label(last.agent??d?.run?.agent??session.agent??'api-auto'),what:e?[e.name??e.data?.name,e.path??e.data?.path??e.data?.summary].filter(x=>typeof x==='string').join(' '):'',since:last.created??s.running?.since??now()}
    s.live=d?.streamText?{role:'live',name:s.running.agent,body:d.streamText,live:true}:null
   }else{
    stopping=false;s.running=busy?{agent:busy.name,what:'',since:busy.since}:null;s.live=null
    if(!busy&&queue.length&&!modal){const next=queue.shift();void send(next)}
   }
   sync()
  }catch(e){if(!closed)flash(e?.safe?e.message:String(e?.message??e))}
 })().finally(()=>{refreshing=null})
 async function loadFiles(){
  if(session.project==null||filesOf===session.project)return
  filesOf=session.project;files=[]
  try{const root=await c.call('wbList',{project:session.project,path:''});if(!root.ok)return
   const add=(pre,l)=>files.push(...l.map(x=>pre+x.name+(x.kind==='file'?'':'/')));add('',root.entries)
   // 只展开两层：足够补全常用文件，大仓库也不会拖慢输入。
   for(const d of root.entries.filter(x=>x.kind!=='file'&&!/^(node_modules|target|dist|build|\.)/.test(x.name)).slice(0,40)){const r=await c.call('wbList',{project:filesOf,path:d.name});if(r.ok)add(d.name+'/',r.entries.slice(0,200))}
  }catch{}
  suggestNow()
 }
 function suggestNow(){
  if(s.menu?.pick)return
  s.menu=s.secret||dismissed?null:suggest(s.input,s.cursor,c,{files,lang:s.lang})
  if(!s.menu){const h=!s.secret&&argHint(s.input,s.lang);if(h){s.flash=h;flashUntil=now()+15000}}
  if(/(^|\s)@[^\s]*$/.test(s.input.slice(0,s.cursor)))void loadFiles()
 }
 const setInput=(text,cursor=text.length)=>{s.input=text;s.cursor=cursor;dismissed=false;suggestNow()}
 const insert=text=>setInput(s.input.slice(0,s.cursor)+text+s.input.slice(s.cursor),s.cursor+text.length)
 // ---- 选择器 ----
 function openPick(kind,list){
  const k=PICK[kind],items=[...(k.first?[k.first]:[]),...list.map(x=>k.item(x,s.lang))]
  s.menu={kind:'pick',pick:k.cmd,all:items,items,index:0,query:'',base:t(k.title[1],k.title[0]),title:t(k.title[1],k.title[0]),hint:t('输入筛选 · 回车选择 · Esc 关闭','Type to filter · Enter picks · Esc closes')}
 }
 function filterPick(q){const m=s.menu;m.query=q;const low=q.toLowerCase();m.items=m.all.filter(x=>(x.label+' '+x.detail).toLowerCase().includes(low));m.index=0;m.title=m.base+(q?' / '+q:'')}
 // ---- 执行 ----
 async function perform(name,work){
  if(busy){flash(t('上一条命令还在执行','The previous command is still running'));return}
  busy={name,since:now()};s.running={agent:name,what:'',since:now()}
  try{await apply(await work())}
  catch(e){note(e?.safe?e.message:String(e?.message??e).split('\n')[0],e?.code==='declined'?'note':'error')}
  finally{busy=null;s.running=null;sig='';sync();await refresh()}
 }
 async function apply(r){
  const e=r?.effect
  if(e==='exit'){exit();return}
  // 用户在界面里亲自改了语言，就不再受启动参数限制。
  if(r?.data?.key==='language')forceLang=null
  if(e==='clear'||e==='reload'){notes.length=0;messages=[];sig='';rebuild()}
  if(e?.startsWith('pick-')){openPick(e.slice(5),r.data);return}
  if(e==='tasks'){s.panel=true;if(r.group&&!api.remote)api.begin?.(r.group)}
  if(e==='copy'){write('\x1b]52;c;'+Buffer.from(r.copy).toString('base64')+'\x07');flash(r.text);return}
  if(e==='send'){queue.unshift(r.send);sync();return}
  if(e==='clear'){if(r.text)flash(r.text);return}
  if(r?.text)note(r.text,'note',r.literalText)
 }
 async function send(text){
  try{
   const fresh=!session.chat;const chat=await ensureChat(c)
   if(fresh){for(const n of notes)n.after=0;sig=''}
   const st=await c.call('state',{project:session.project??null,chat,scope:session.project==null?'standalone':'project'}),x=st.thread?.id===chat?st.thread.access:null
   if(x?.mode==='ask'&&x.decision==='none'&&x.dir)await c.call('decideDir',{project:session.project??null,chat,allow:await ask(t('允许在这个会话里读取 ','Let this conversation read ')+x.dir+' ?')})
   await c.call('ask',{project:session.project??null,chat,agent:session.agent??'api-auto',text,modelId:session.model??undefined,effort:session.effort??undefined})
   s.scroll=0;sig='';await refreshing;await refresh()
  }catch(e){note(e?.safe?e.message:String(e?.message??e).split('\n')[0],'error')}
 }
 function submit(){
  const text=s.input.trim();if(!text)return
  if(!/^\/login\b/.test(text)&&text!==history.at(-1)){history.push(text);remember(text)}
  at=history.length;draft='';setInput('');s.scroll=0
  if(text.startsWith('/')){notes.push({after:messages.at(-1)?.id??0,role:'user',body:text});rebuild();return perform(text.split(/\s/)[0],()=>runSlash(text,c))}
  if(s.running||queue.length){queue.push(text);sync();flash(t('当前执行结束后发送','Will be sent when the current run ends'));return}
  s.running={agent:label(session.agent??'api-auto'),what:'',since:now()};return send(text)
 }
 function exit(){
  if(closed)return;closed=true
  if(!api.remote&&s.tasks.some(x=>x.status==='running'))s.left='interrupted'
  onExit(s)
 }
 const choose=()=>{
  const m=s.menu,x=m.items[m.index];if(!x)return
  if(m.pick){s.menu=null;return perform('/'+m.pick,()=>runCommand(findCommand(m.pick),[x.value],c))}
  const from=m.from,tail=s.input.slice(s.cursor);setInput(s.input.slice(0,from)+x.insert+tail,from+x.insert.length)
 }
 async function decide(allow){const a=approvals.shift();sync();if(a)try{await c.call('approvalDecide',{id:a.id,allow});flash(allow?t('已批准','Allowed'):t('已拒绝','Denied'))}catch(e){note(e.message,'error')}await refreshing;await refresh()}
 /** 按键处理。返回 Promise 供测试等待；界面本身不等。 */
 function key(name){
  if(closed)return
  if(name!=='ctrl-c')quit=0
  if(modal&&!modal.secret){if(name==='esc'||name==='ctrl-c'){const m=modal;modal=null;m.done(false);sync()}return}
  const m=s.menu
  switch(name){
   case 'enter':
    if(modal?.secret){const v=s.input,x=modal;modal=null;s.secret=null;setInput('');x.done(v.trim());return}
    if(m?.pick)return choose()
    if(m?.kind==='command'){
     const typed=s.input.trim().replace(/^\//,''),exact=findCommand(typed),x=m.items[m.index],cmd=m.index===0&&exact?exact:findCommand(x?.label.split(' ')[0]);if(!cmd)return
     const why=unavailable(cmd,c);if(why){flash(why);return}
     if(cmd.spec.some(y=>y.required)){setInput('/'+cmd.name+' ');return}
     s.input='/'+cmd.name;return submit()
    }
    if(m?.kind==='file')return choose()
    if(s.input.endsWith('\\')){setInput(s.input.slice(0,-1)+'\n');return}
    return submit()
   case 'newline':if(!s.secret&&!m?.pick)insert('\n');return
   case 'tab':if(m)return choose();return
   case 'shift-tab':if(m?.items.length)m.index=(m.index+m.items.length-1)%m.items.length;return
   case 'esc':
    if(modal?.secret){const x=modal;modal=null;s.secret=null;setInput('');x.no(Object.assign(Error(t('已取消','Canceled')),{safe:true,code:'declined'}));return}
    if(m){s.menu=null;dismissed=true;return}
    if(messages.at(-1)?.role==='pending'){queue.length=0;flash(t('正在中断','Stopping'));stopping=true;return stopNow().then(()=>refresh())}
    if(busy)flash(t('这条命令要等它自己结束','This command ends on its own'));return
   case 'up':case 'down':{
    const d=name==='up'?-1:1
    if(m?.items.length){m.index=(m.index+d+m.items.length)%m.items.length;return}
    if(s.input.includes('\n')){const lines=s.input.slice(0,s.cursor).split('\n'),row=lines.length-1,col=lines.at(-1).length,all=s.input.split('\n');if(all[row+d]!==undefined){s.cursor=all.slice(0,row+d).reduce((n,l)=>n+l.length+1,0)+Math.min(col,all[row+d].length);return}}
    if(s.secret||!history.length)return
    if(at===history.length)draft=s.input
    at=Math.max(0,Math.min(history.length,at+d));setInput(at===history.length?draft:history[at]);s.menu=null;dismissed=true;return}
   case 'left':s.cursor=back(s.input,s.cursor);suggestNow();return
   case 'right':s.cursor=ahead(s.input,s.cursor);suggestNow();return
   case 'word-left':s.cursor=s.input.slice(0,s.cursor).replace(/\S+\s*$/,'').length;return
   case 'word-right':s.cursor+=/^\s*\S*/.exec(s.input.slice(s.cursor))[0].length;return
   case 'home':s.cursor=s.input.lastIndexOf('\n',s.cursor-1)+1;return
   case 'end':{const e=s.input.indexOf('\n',s.cursor);s.cursor=e<0?s.input.length:e;return}
   case 'backspace':
    if(m?.pick){filterPick(m.query.slice(0,back(m.query,m.query.length)));return}
    {const b=back(s.input,s.cursor);setInput(s.input.slice(0,b)+s.input.slice(s.cursor),b)}return
   case 'delete':setInput(s.input.slice(0,s.cursor)+s.input.slice(ahead(s.input,s.cursor)),s.cursor);return
   case 'delete-word':{const h=s.input.slice(0,s.cursor).replace(/\S+\s*$/,'');setInput(h+s.input.slice(s.cursor),h.length);return}
   case 'delete-line':setInput(s.input.slice(s.cursor),0);return
   case 'pageup':case 'pagedown':{const step=Math.max(3,size().rows-14);s.scroll=Math.max(0,s.scroll+(name==='pageup'?step:-step));return}
   case 'ctrl-p':return perform('/model',()=>runCommand(findCommand('model'),[],c))
   case 'ctrl-o':return perform('/resume',()=>runCommand(findCommand('resume'),[],c))
   case 'ctrl-g':return perform('/agents',()=>runCommand(findCommand('agents'),[],c))
   case 'ctrl-t':s.panel=!s.panel;return
   case 'ctrl-y':if(approvals.length)return decide(true);return
   case 'ctrl-n':if(approvals.length)return decide(false);return
   case 'ctrl-l':drawn=[];return refresh()
   case 'ctrl-d':if(!s.input)exit();return
   case 'ctrl-c':
    if(modal?.secret||m)return key('esc')
    if(s.input){setInput('');return}
    if(now()-quit<2000){exit();return}
    quit=now();flash(t('再按一次 Ctrl+C 退出','Press Ctrl+C again to leave')+(api.remote?t('，后台任务继续','; background tasks keep running'):''),2000);return
  }
 }
 function text(v){
  if(closed||!v)return
  if(modal&&!modal.secret){if(/^[yn]$/i.test(v)){const m=modal;modal=null;m.done(/y/i.test(v));sync()}return}
  if(s.menu?.pick){filterPick(s.menu.query+v.replace(/\n/g,''));return}
  insert(s.secret?v.replace(/\s/g,''):v)
 }
 // ---- 画面：只改变动过的行 ----
 let drawn=[],shape=''
 function frame(){
  if(closed)return null
  const {cols,rows}=size();Object.assign(s,{cols,rows,now:now()});s.frame++
  if(s.flash&&now()>flashUntil)s.flash=''
  const r=render(s,skin);s.scroll=Math.min(s.scroll,r.maxScroll)
  let out='';if(shape!==cols+'x'+rows){shape=cols+'x'+rows;drawn=[];out+='\x1b[2J'}
  r.lines.forEach((l,i)=>{if(drawn[i]!==l)out+='\x1b['+(i+1)+';1H'+l+'\x1b[K'});drawn=r.lines
  out+=r.cursor?'\x1b['+(r.cursor.row+1)+';'+(r.cursor.col+1)+'H\x1b[?25h':'\x1b[?25l'
  write('\x1b[?2026h\x1b[?25l'+out+'\x1b[?2026l');return r
 }
 async function start(){
  const [info,list,st]=await Promise.all([c.call('modelInfo'),c.call('taskAgents'),c.call('state',{scope:'standalone'})])
  s.modelCount=info.models.filter(m=>m.enabled&&m.status!=='expired').length;agents=list;s.agentCount=list.filter(a=>a.kind!=='model').length;s.lang=c.lang=forceLang??st.settings.lang
  if(session.project!=null&&!st.projects.some(p=>p.id===session.project))session.project=null
  if(session.project==null&&!session.chat)session.project=projectAt(st.projects,cwd)?.id??null
  if(session.model&&!info.models.some(m=>m.id===session.model&&m.enabled)){session.model=null;session.modelName=null}
  if(session.agent&&session.agent!=='api-auto'&&!list.some(a=>a.id===session.agent))session.agent=null
  sync();await refresh()
 }
 return {state:s,context:c,key,text,frame,refresh,start,submit,active:()=>!!(s.running||s.live||queue.length||s.tasks.some(x=>['queued','running'].includes(x.status))),get closed(){return closed}}
}
/** 接上真实终端并运行到退出。 */
export async function runTui({db,session={},local=false,lang=null,input=process.stdin,output=process.stdout,env=process.env}={}){
 if(env.TERM==='dumb')throw Object.assign(Error('this terminal cannot draw the interface; use pharness ask or pharness exec'),{safe:true,code:'unavailable'})
 let inner,why='';output.write('pharness …\r')
 if(!local)try{inner=await spawnDaemon(db)}catch(e){why=e.message}
 inner??=await openHost({db,mode:'local',auto:true})
 // 后台服务中途被重启时自动接上；只有读取会重发，写操作报错由用户决定，避免做两遍。
 const READ=/^(state|taskList|taskGet|taskGroups|taskAgents|approvals|hostConfigGet|chatRuns|chatSnapshot|searchChats|modelInfo|wbList)$/
 const api={get remote(){return inner.remote},begin:g=>inner.begin?.(g),close:()=>inner.close(),handle:async m=>{try{return await inner.handle(m)}catch(e){if(e.code!=='host_unreachable')throw e;inner=await spawnDaemon(db);if(READ.test(m.op))return inner.handle(m);throw e}}}
 const saved=loadSession(db),file=join(dirname(db),'tui-history.jsonl');let history=[]
 try{history=readFileSync(file,'utf8').trim().split('\n').map(l=>JSON.parse(l)).filter(x=>typeof x==='string').slice(-200)}catch{}
 try{writeFileSync(file,history.map(x=>JSON.stringify(x)+'\n').join(''),{mode:0o600})}catch{}
 let finish;const ended=new Promise(r=>{finish=r})
 const tui=createTui({api,db,session,forceLang:lang,themeName:Object.hasOwn(THEMES,saved.theme??'')?saved.theme:'aurora',size:()=>({cols:output.columns||80,rows:output.rows||24}),write:x=>output.write(x),onExit:finish,history,remember:x=>{try{appendFileSync(file,JSON.stringify(x)+'\n')}catch{}}})
 let restored=false;const restore=()=>{if(restored)return;restored=true;try{input.setRawMode?.(false)}catch{}output.write('\x1b[?2004l\x1b[?25h\x1b[0m\x1b[?1049l')}
 process.on('exit',restore)
 const crash=e=>{restore();process.stderr.write(String(e?.stack??e)+'\n');process.exit(1)};process.on('uncaughtException',crash);process.on('unhandledRejection',crash)
 const hangup=()=>finish(tui.state);process.on('SIGHUP',hangup);process.on('SIGTERM',hangup)
 let draw=null,poll=null
 try{
  await tui.start()
  output.write('\x1b[?1049h\x1b[?2004h\x1b]0;Pharness\x07');input.setRawMode(true);input.setEncoding('utf8');input.resume()
  const paint=()=>{try{tui.frame()}catch(e){crash(e)}}
  const step=x=>{Promise.resolve(x).then(paint,crash);paint()}
  const decode=createDecoder((kind,v)=>step(kind==='key'?tui.key(v):tui.text(v)));input.on('data',decode);output.on('resize',paint)
  if(why){tui.state.flash=why}
  // 空闲时几乎不做事：没有执行时每 2 秒刷新一次状态，也不重画动画。
  draw=setInterval(()=>{if(tui.active())paint()},120)
  const loop=async()=>{await tui.refresh();if(tui.closed)return;paint();poll=setTimeout(loop,tui.active()?300:2000)};void loop();paint()
  const left=await ended;input.off('data',decode);output.off('resize',paint)
  restore();const n=left.tasks.filter(x=>['queued','running'].includes(x.status)).length
  if(left.chat)output.write('pharness attach '+left.chat+(n?'   ('+n+(api.remote?' tasks keep running':' tasks were interrupted; pharness task resume <id>')+')':'')+'\n')
  else if(n)output.write(n+(api.remote?' tasks keep running: pharness task list':' tasks were interrupted: pharness task list')+'\n')
  return 0
 }finally{clearInterval(draw);clearTimeout(poll);restore();input.pause();process.off('SIGHUP',hangup);process.off('SIGTERM',hangup);process.off('uncaughtException',crash);process.off('unhandledRejection',crash);await api.close()}
}
