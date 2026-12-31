#!/usr/bin/env node
// Pharness 命令行入口：与桌面版共用同一个本地数据库、同一套服务层，不另起同步层。
// 终端里直接发起的运行按「有人值守」处理；需要批准的命令或外发确认在终端里问，非交互环境一律拒绝。
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {createContext,hostControl,loadSession,openHost,projectAt,saveSession} from './client.mjs'
import {commandList,ensureChat,findCommand,findShell,parseArgs,runCommand,statusText,table,unavailable} from './commands.mjs'
import {storagePath} from './store.mjs'
import {inLang,usageText} from './cli-text.mjs'
import {localizeChatTitle} from './public/i18n.js'

export const EXIT=Object.freeze({ok:0,failed:1,usage:2,approval:3,notFound:4,canceled:5,timeout:6,unavailable:7})
const CODES={usage:2,bad_args:2,bad_tasks:2,bad_deps:2,project_required:2,no_project:2,no_chat:2,approval_required:3,declined:3,folder_access:3,not_found:4,canceled:5,timeout:6,unavailable:7,host_unreachable:7,host_failed:7,desktop_host:7,no_host:7}
export const JSON_VERSION=1

// 布尔开关不吞掉后面的位置参数：ask --chat 3 --json 你好 仍然把「你好」当正文。
const BOOL_FLAGS=new Set(['json','help','version','stream','read-only','non-interactive','background','follow','local'])
const SHORT={'-h':'--help','-v':'--version','-V':'--version','-p':'--project','-m':'--model','-a':'--agent','-j':'--json'}
function parse(argv){
  const flags={},pos=[]
  for(let i=0;i<argv.length;i++){
    const arg=SHORT[argv[i]]??argv[i]
    // -- 之后全部当正文：任务内容里可以出现以横线开头的词。
    if(arg==='--'){pos.push(...argv.slice(i+1));break}
    if(!arg.startsWith('--')){pos.push(arg);continue}
    const eq=arg.indexOf('=')
    if(eq>0){flags[arg.slice(2,eq)]=arg.slice(eq+1);continue}
    const key=arg.slice(2),next=argv[i+1]
    if(BOOL_FLAGS.has(key)||next===undefined||next.startsWith('--'))flags[key]=true
    else{flags[key]=next;i++}
  }
  return {flags,pos}
}

const intFlag=(flags,name)=>{
  const raw=flags[name]
  if(raw===undefined||raw===true)return null
  const n=Number(raw)
  if(!Number.isSafeInteger(n)||n<1)throw Object.assign(new Error(`--${name} must be a positive integer`),{usage:true})
  return n
}

// 批准可以连续问多次：readline 只建一次，用完由调用方关闭；输入已关闭时直接拒绝，不抛错。
export function makeAsker(interactive,write,{input=process.stdin,output=process.stderr}={}){
  const deny=async question=>{write(question+' (not a terminal: denied)\n');return false}
  if(!interactive)return Object.assign(deny,{close(){}})
  const rl=createInterface({input,output})
  let closed=false,pending=null
  // 输入结束或关闭时，正在等待的那次批准按拒绝处理：不能一直挂着。
  const settle=value=>{const done=pending;pending=null;if(done)done(value)}
  const onClosed=()=>{closed=true;settle(false)}
  const onClose=()=>{rl.off('close',onClose);onClosed()}
  rl.on('close',onClose)
  input.on('end',onClosed)
  input.on('close',onClosed)
  const ask=question=>new Promise(done=>{
    if(closed||pending){write(question+' (input closed: denied)\n');done(false);return}
    pending=done
    rl.question(question,answer=>settle(/^y(es)?$/i.test(String(answer).trim())))
  })
  let closedByUs=false
  // 关闭是幂等的：重复调用不会再次触发或抛错。
  ask.close=()=>{
    if(closedByUs)return
    closedByUs=true
    input.off('end',onClosed)
    input.off('close',onClosed)
    try{rl.close()}catch{}
    onClosed()
  }
  return ask
}

async function waitForAnswer(api,{project,chat,timeoutMs,ask}){
  const deadline=Date.now()+timeoutMs
  for(;;){
    const st=await api.handle({op:'state',project,chat,scope:project!=null?'project':'standalone'})
    if(st.thread?.id!==chat)throw new Error('that conversation was not found')
    if(!st.messages.some(m=>m.role==='pending'))return st
    const {active}=await api.handle({op:'chatRuns',chat})
    if(active){
      const detail=await api.handle({op:'chatRuns',chat,run:active})
      if(detail.commandAsk){
        const allow=await ask(`Approve running "${detail.commandAsk.program}" once? (y/N) `)
        await api.handle({op:'commandDecision',chat,run:active,allow})
      }else if(detail.events.some(e=>e.type==='egress_request')&&!detail.events.some(e=>e.type==='egress_decision')){
        const allow=await ask('Approve sending this query to the web once? (y/N) ')
        await api.handle({op:'webDecision',chat,run:active,allow}).catch(()=>{})
      }
    }
    if(Date.now()>deadline)throw new Error('timed out waiting for the answer')
    await new Promise(done=>setTimeout(done,150))
  }
}

// 最早的五条命令：参数与 JSON 形状保持不变。
const LEGACY=new Set(['status','chats','new','ask','permissions'])
export async function runCli(argv,{api,stdout=process.stdout,stderr=process.stderr,interactive=process.stdin.isTTY===true,dbPath='',...rest}={}){
  const write=s=>stdout.write(s)
  let lang=langOf(argv),flags,pos
  const fail=(message,code=1)=>{stderr.write(inLang(String(message),lang)+'\n');return code}
  try{({flags,pos}=parse(argv))}catch(e){return fail(e.message,2)}
  if(flags.lang!==undefined&&!['en','zh'].includes(flags.lang))return fail('--lang: en | zh',2)
  lang??=(await api.handle({op:'state',scope:'standalone'}).catch(()=>null))?.settings?.lang??'en'
  rest.lang=lang
  const command=flags.help===true?'help':pos[0]??'help'
  const json=flags.json===true
  const emit=value=>{write(json?JSON.stringify(value,null,2)+'\n':null);return 0}
  let project,chat
  try{
    // 项目可以写名称或路径：旧命令只认编号，这里先换成编号；找不到时报「未找到」而不是用法错误。
    if(typeof flags.project==='string'&&!/^\d+$/.test(flags.project)&&LEGACY.has(command)){
      const hit=(await api.handle({op:'state',scope:'standalone'})).projects.find(p=>p.name.toLowerCase()===flags.project.toLowerCase()||resolve(p.path)===resolve(flags.project))
      if(!hit)return fail('project not found: '+flags.project,4)
      flags.project=String(hit.id)
    }
    if(LEGACY.has(command)){project=intFlag(flags,'project');chat=intFlag(flags,'chat')}
  }
  catch(e){return fail(e.message,2)} // 用法错误返回 2，运行失败才返回 1
  // 只给了对话编号时自己查它属于哪个项目，不让人再写一遍 --project。
  if(chat!=null&&project==null)project=(await api.handle({op:'searchChats',query:''}).catch(()=>null))?.find?.(x=>x.id===chat)?.project??undefined

  if(command==='help'||command==='--help'){write(usageText(lang));return 0}

  if(command==='status'){
    const st=await api.handle({op:'state'})
    const info=await api.handle({op:'modelInfo'}).catch(()=>null)
    const view={
      database:dbPath||'default',
      projects:st.projects.length,
      standaloneChats:(st.standaloneChats??[]).length,
      modelConnections:Array.isArray(info?.connections)?info.connections.length:0,
      models:Array.isArray(info?.models)?info.models.length:0,
      retiredConnections:Array.isArray(info?.connections)?info.connections.filter(c=>c?.retired).length:0,
      tools:st.settings?.tools??{},
      webSearch:st.settings?.webSearch===true
    }
    if(json)return emit(view)
    write(`database: ${view.database}\nprojects: ${view.projects}\nstandalone chats: ${view.standaloneChats}\n`+
      `model connections: ${view.modelConnections} (retired: ${view.retiredConnections})\nmodels: ${view.models}\n`+
      `web search: ${view.webSearch?'on':'off'}\ntools: ${JSON.stringify(view.tools)}\n`)
    return 0
  }

  if(command==='chats'){
    const st=await api.handle(project!=null?{op:'state',project}:{op:'state',scope:'standalone'})
    const chats=(st.chats??[]).map(c=>({id:c.id,title:c.title,updated:c.updated,workdir:c.workdir??''}))
    if(json)return emit(chats)
    if(!chats.length){write('no conversations\n');return 0}
    for(const c of chats)write(`${c.id}\t${localizeChatTitle(c.title,lang)}\n`)
    return 0
  }

  if(command==='new'){
    const id=project!=null?await api.handle({op:'new',project}):await api.handle({op:'newStandalone'})
    if(json)return emit({chat:id})
    write(String(id)+'\n')
    return 0
  }

  if(command==='ask'){
    if(chat==null)return runNew(argv,{api,stdout,stderr,interactive,dbPath,flags,pos,...rest})
    const text=pos.slice(1).join(' ').trim()
    if(!text)return fail('ask needs the message text',2)
    const agent=typeof flags.agent==='string'?flags.agent:'api-auto'
    const timeoutMs=(intFlag(flags,'timeout')??600)*1000
    await api.handle({op:'ask',project,chat,agent,text})
    const asker=makeAsker(interactive,s=>stderr.write(s))
    let st
    try{st=await waitForAnswer(api,{project,chat,timeoutMs,ask:asker})}finally{asker.close()}
    const last=[...st.messages].reverse().find(m=>m.role!=='user'&&m.role!=='pending')
    const body=last?.body??''
    if(last?.role==='error')return fail(body||'the run failed')
    if(json)return emit({chat,role:last?.role??'',text:body})
    write(body+'\n')
    return 0
  }

  if(command==='permissions'&&!(chat==null&&(pos[1]===undefined||pos[1]==='list'))){
    if(chat==null)return fail('permissions needs --chat <id>',2)
    const action=pos[1]
    if(!action){
      const view=await api.handle({op:'permissionGet',project,chat})
      if(json)return emit(view)
      write(`file: ${view.path}\n`)
      if(view.error)write(`problem: ${view.error}\n`)
      for(const cap of view.caps)write(`${cap}: ${(view.allow?.[cap]??[]).join(', ')||'(none)'}\n`)
      return 0
    }
    if(!['grant','revoke','clear'].includes(action))return fail('permissions takes grant, revoke or clear',2)
    const cap=pos[2]
    if(typeof cap!=='string'||!cap)return fail('permissions needs a capability, for example: command',2)
    const key=pos[3]
    if(action!=='clear'&&(typeof key!=='string'||!key))return fail('permissions grant/revoke needs a key',2)
    const op={grant:'permissionGrant',revoke:'permissionRevoke',clear:'permissionClear'}[action]
    const out=await api.handle({op,project,chat,cap,key})
    if(json)return emit(out)
    write(`file: ${out.path}\n${cap}: ${(out.allow?.[cap]??[]).join(', ')||'(none)'}\n`)
    return 0
  }

  return runNew(argv,{api,stdout,stderr,interactive,dbPath,flags,pos,...rest})
}

/** 隐藏输入：不回显、不进历史。非交互时从环境变量或标准输入取。 */
export async function readSecret(question,{input=process.stdin,output=process.stderr,interactive=true}={}){
  if(process.env.PHARNESS_API_KEY!==undefined&&!interactive)return process.env.PHARNESS_API_KEY
  if(!interactive){let text='';input.setEncoding('utf8');for await(const part of input){text+=part;if(text.length>8192)break}return text.trim()}
  output.write(question);input.setRawMode?.(true);input.resume();input.setEncoding('utf8')
  return new Promise((done,no)=>{
    let text='';const end=v=>{input.off('data',on);input.setRawMode?.(false);input.pause();output.write('\n');v instanceof Error?no(v):done(v)}
    const on=chunk=>{for(const ch of chunk){if(ch==='\r'||ch==='\n')return end(text.trim());if(ch==='\u0003')return end(Object.assign(Error('canceled'),{safe:true,code:'canceled'}));if(ch==='\u007f'||ch==='\b')text=text.slice(0,-1);else if(ch>=' ')text+=ch}}
    input.on('data',on)
  })
}
const failure=(message,code)=>Object.assign(Error(message),{safe:true,code})
const taskExit=list=>list.stopped==='timeout'?6:list.stopped?5:list.some(t=>t.reason==='timeout')?6:list.some(t=>['failed','blocked'].includes(t.status)||t.reason==='checks_failed')?1:list.some(t=>['waiting','paused','interrupted'].includes(t.status))?3:list.some(t=>t.status==='canceled')?5:0
// 这几条命令的第一个参数是会话编号，其余参数照常。
const SHELL_CHAT=new Set(['session export','session compact','session fork','fork'])
const REMEMBER=new Set(['project switch','model set'])

async function runNew(argv,{api,stdout,stderr,interactive,dbPath,flags,pos,cwd=process.cwd(),openTui=null,signal=null,lang='en'}){
  const json=flags.json===true,stream=flags.stream===true,say=s=>stdout.write(s),note=s=>{if(!json)stderr.write(s)},db=dbPath||storagePath()
  if(flags['non-interactive']===true)interactive=false
  const line=o=>say(JSON.stringify({v:JSON_VERSION,...o})+'\n')
  let asker=null
  const done=(name,r,code=0)=>{
    if(json)line({type:'result',command:name,ok:code===0,...(r.data!==undefined?{data:r.data}:r.text!==undefined?{data:{text:r.text}}:{})})
    else if(r.text)say((r.literalText?r.text:inLang(r.text,lang)).replace(/\n+$/,'')+'\n')
    return code
  }
  try{
    if(typeof flags.cwd==='string')cwd=resolve(cwd,flags.cwd)
    const {projects}=await api.handle({op:'state',scope:'standalone'}),saved=dbPath===':memory:'?{}:loadSession(db),session={project:null,chat:null,agent:null,model:null,effort:null,readOnly:flags['read-only']===true}
    const named=typeof flags.project==='string'?projects.find(p=>String(p.id)===flags.project||p.name.toLowerCase()===flags.project.toLowerCase()||resolve(p.path)===resolve(cwd,flags.project)):null
    if(flags.project!==undefined&&!named)throw failure('project not found: '+flags.project,'not_found')
    session.project=(named??projectAt(projects,cwd)??projects.find(p=>p.id===saved.project))?.id??null
    const c=createContext({api,db,session,cwd,lang,namedProject:named?.id??null,
      secret:q=>readSecret(q,{interactive}),
      confirm:async q=>{
        if(!interactive)throw failure('this needs your approval; run it in a terminal without --non-interactive','approval_required')
        asker??=makeAsker(true,s=>stderr.write(s));return asker(inLang(q,lang)+' (y/N) ')
      }})
    if(typeof flags.chat==='string'){const id=Number(flags.chat),hit=(await c.call('searchChats',{query:''})).find(x=>x.id===id);if(!hit)throw failure('conversation not found','not_found');Object.assign(session,{chat:id,project:hit.project??null})}
    if(typeof flags.model==='string')await runCommand(findShell(['model','set']).command,[flags.model],c)
    if(typeof flags.agent==='string'&&flags.agent!=='auto'&&pos.slice(0,2).join(' ')!=='task handoff')await runCommand(findShell(['agent','show']).command,[flags.agent],c)
    if(typeof flags.thinking==='string')session.effort=['low','medium','high'].includes(flags.thinking)?flags.thinking:(()=>{throw failure('--thinking: low | medium | high','usage')})()
    const seconds=flags.timeout===undefined?0:Number(flags.timeout);if(!Number.isFinite(seconds)||seconds<0)throw failure('--timeout must be a number of seconds','usage')
    if(flags.concurrency!==undefined){const n=Number(flags.concurrency);if(!Number.isSafeInteger(n)||n<1||n>32)throw failure('--concurrency must be 1 to 32','usage');await c.call('hostConfigSet',{key:'concurrency',value:n})}
    const word=pos[0],two=pos.slice(0,2).join(' '),text=pos.slice(1).join(' ').trim()

    if(word==='server'){
      const host=hostControl(db),action=pos[1]??'status'
      if(!['start','stop','restart','status'].includes(action)||pos.length>2)throw failure('server start | status | stop | restart','usage')
      const r=await host[action]();return done('server '+action,{data:r,text:action==='stop'?r.stopped?'stopped':'not running':r.running===false?'not running':'running, pid '+r.pid+', 127.0.0.1:'+r.port+', '+r.platform+'/'+r.arch+', '+Math.round(r.memory/2**20)+' MB, tasks '+JSON.stringify(r.tasks)},action==='status'&&r.running===false?7:0)
    }
    if(['chat','attach','tui'].includes(word)||two==='session resume'||word==='resume'){
      const id=Number(two==='session resume'?pos[2]:pos[1])
      if(id){const hit=(await c.call('searchChats',{query:''})).find(x=>x.id===id);if(!hit)throw failure('conversation not found','not_found');Object.assign(session,{chat:id,project:hit.project??null})}
      if(!openTui)throw failure('this needs a terminal','unavailable')
      return await openTui({session,db})
    }
    if(word==='ask'){
      if(!text)throw failure('ask needs a question','usage')
      const agent=session.agent??'api-auto'
      if(agent==='api-auto'&&!(await c.call('modelInfo')).models.some(m=>m.enabled&&m.status!=='expired'))throw failure('no model is connected yet: pharness provider add <preset|url>, or choose another agent with --agent (pharness agent list)','unavailable')
      const chat=await ensureChat(c)
      if(agent!=='api-auto'&&session.project!=null){const s=await c.call('state',{project:session.project,chat,scope:'project'});if(s.thread?.id===chat&&s.thread.access.mode==='ask'&&s.thread.access.decision==='none')await c.call('decideDir',{project:session.project,chat,allow:await c.confirm('Let '+agent+' read '+s.thread.access.dir+'?')})}
      await c.call('ask',{project:session.project,chat,agent,text,modelId:session.model??undefined,effort:session.effort??undefined})
      const until=Date.now()+(seconds||900)*1000,seen=new Set();let shown=''
      for(;;){
        const s=await c.call('chatSnapshot',{project:session.project,chat}),last=s.messages.at(-1)
        if(last.role!=='pending'){
          if(last.role==='error')throw failure(last.body,'failed')
          if(stream&&!json){say(last.body.startsWith(shown)?last.body.slice(shown.length)+'\n':'\n'+last.body+'\n');return 0}
          return done('ask',{data:{chat,agent:last.role,text:last.body},text:last.body})
        }
        if(stream){const r=await c.call('chatRuns',{chat}),live=r.active?await c.call('chatRuns',{chat,run:r.active}):null,t=live?.streamText??'';if(t!==shown){if(json)line({type:'text',chat,text:t});else if(t.startsWith(shown))say(t.slice(shown.length));shown=t}}
        await c.settleApprovals(x=>x.chat===chat,seen)
        if(signal?.aborted||Date.now()>until){await c.call('stopTurn',{chat});throw failure(signal?.aborted?'canceled':'timed out',signal?.aborted?'canceled':'timeout')}
        await new Promise(r=>setTimeout(r,200))
      }
    }
    const creating=word==='exec'||two==='task create',goal=word==='exec'?text:pos.slice(2).join(' ').trim()
    if(creating||word==='dispatch'){
      if(!goal&&creating||word==='dispatch'&&!text)throw failure(word+' needs the task text','usage')
      const background=flags.background===true||two==='task create'
      if(background&&!api.remote&&word==='exec')throw failure('the background service is not available','unavailable')
      let made
      if(word==='dispatch')made=await c.call('taskDispatch',{text,readOnly:session.readOnly===true,project:session.project,agent:session.agent??undefined,source:'cli'})
      else{
        const mode=session.project==null?'think':session.readOnly?'read':'write'
        made=await c.call('taskCreate',{goal,source:'cli',tasks:[{key:'t',project:session.project,brief:goal,mode,agent:session.agent??'auto',model:session.model??undefined,timeoutMs:seconds?seconds*1000:undefined}]})
      }
      if(!made.tasks.length)return done(word,{data:made,text:made.question},3)
      if(background)return done(creating&&word!=='exec'?'task create':word,{data:made,text:made.tasks.map(t=>'#'+t.id+' '+t.title).join('\n')+(api.remote?'':'\nqueued; it runs when the desktop app or "pharness server start" is running')})
      api.begin?.(made.group)
      const list=await c.wait(made.group,{signal,timeoutMs:seconds?seconds*1000+5000:0,onChange:t=>{if(json&&stream)line({type:'task',id:t.id,title:t.title,status:t.status,reason:t.reason,agent:t.usedAgent});else note('#'+t.id+' '+statusText(t,lang)+(t.usedAgent?' · '+t.usedAgent:'')+(made.tasks.length>1?' · '+t.title:'')+'\n')}})
      if(list.stopped)for(const t of list)if(['queued','running'].includes(t.status))await c.call('taskStop',{id:t.id}).catch(()=>{})
      const code=taskExit(list),body=list.length>1||word==='dispatch'?list.summary||table(list.map(t=>['#'+t.id,statusText(t,lang),t.title])):list[0].result
      const staged=list.filter(t=>t.status==='review')
      return done(word==='exec'?'exec':word,{data:{group:made.group,status:code===0?'ok':code===3?'waiting':code===5?'canceled':code===6?'timeout':'failed',summary:list.summary??'',tasks:list.map(({brief,...t})=>t)},text:(body||'')+(staged.length?'\n\n'+staged.map(t=>'staged: '+t.files.map(f=>f.path).join(', ')+'\n  pharness task diff '+t.id+'\n  pharness task merge '+t.id).join('\n'):'')+list.filter(t=>t.status==='waiting').map(t=>'\n#'+t.id+' '+statusText(t,lang)+(t.reason==='folder_access'?'\n  pharness approve task-'+t.id:'')).join('')},code)
    }
    if(two==='task logs'&&flags.follow===true){
      const id=Number(pos[2]);let after=0
      for(;;){
        const r=await c.call('taskGet',{id,after});for(const e of r.events){after=e.id;json?line({type:'event',task:id,...e,type:e.type}):say(new Date(e.at).toLocaleTimeString('sv-SE')+'  '+e.type+'  '+JSON.stringify(e.data)+'\n')}
        if(!['queued','running'].includes(r.task.status)||signal?.aborted)return 0
        await new Promise(r=>setTimeout(r,400))
      }
    }
    if(two==='project archive')throw failure('projects cannot be archived yet; conversations can: session archive <id>','unavailable')
    if(two==='session fork')pos.shift()
    if(two==='provider refresh')pos.splice(0,2,'provider','list','refresh')
    // task handoff <编号> --agent <谁>：任务编号在前更顺手，斜杠命令是 /handoff <谁> [编号]。
    if(two==='task handoff'){const id=Number(pos[2]),to=typeof flags.agent==='string'?flags.agent:pos[3];if(!id||!to)throw failure('task handoff <id> --agent <id>','usage');return done('handoff',await runCommand(findCommand('handoff'),[to,String(id)],c))}
    const found=findShell(pos)??(commandList().some(x=>x.name===word)?{command:commandList().find(x=>x.name===word),rest:pos.slice(1)}:null)
    if(!found){stderr.write(json?'':usageText(lang));throw failure('unknown command: '+pos.join(' '),'usage')}
    let {command,rest}=found
    const key=pos.slice(0,pos.length-rest.length).join(' ')
    if(SHELL_CHAT.has(key)&&/^\d+$/.test(rest[0]??'')){const id=Number(rest[0]),hit=(await c.call('searchChats',{query:''})).find(x=>x.id===id);if(!hit)throw failure('conversation not found','not_found');Object.assign(session,{chat:id,project:hit.project??null});rest=rest.slice(1)}
    if(two==='mcp list')rest=['list']
    const why=unavailable(command,c);if(why)throw failure(why,'unavailable')
    // 命令要等的结果可能需要当场批准；在终端里就地问，脚本里保持等待或失败。
    const r=await command.run(c,parseArgs(command,rest))??{}
    if(REMEMBER.has(key)&&dbPath!==':memory:')saveSession(db,{...saved,project:session.project??saved.project,model:session.model,modelName:session.modelName})
    if(r.group&&!api.remote)r.text+='\n(queued; it runs when the desktop app or "pharness server start" is running)'
    return done(command.name,r,r.exit==='approval'?EXIT.approval:r.ok===false?1:0)
  }catch(e){
    const code=CODES[e?.code]??1,message=inLang(e?.safe?String(e.message):String(e?.message??'failed').split('\n')[0].slice(0,300),lang)
    if(json)line({type:'error',ok:false,error:{code:typeof e?.code==='string'?e.code:'failed',message}})
    else stderr.write(message+'\n')
    return code
  }finally{asker?.close()}
}

/** 语言：--lang 优先，其次 PHARNESS_LANG；都没有时用应用里的设置。 */
export function langOf(argv,env=process.env){
  const at=argv.indexOf('--lang'),v=at>=0?argv[at+1]:argv.find(x=>x.startsWith('--lang='))?.slice(7)??env.PHARNESS_LANG
  return ['en','zh'].includes(v)?v:null
}
export async function main(argv=process.argv.slice(2)){
  const at=argv.indexOf('--db'),db=at>=0?resolve(argv[at+1]):process.env.PHARNESS_DB?resolve(process.env.PHARNESS_DB):storagePath()
  argv=argv.filter((x,i)=>x!=='--db'&&argv[i-1]!=='--db')
  if(['--version','-v','-V'].includes(argv[0])){const {readFileSync}=await import('node:fs');let v='';try{v=JSON.parse(readFileSync(new URL('../../package.json',import.meta.url),'utf8')).version}catch{}process.stdout.write('pharness '+(v||'dev')+' ('+process.platform+'-'+process.arch+', node '+process.versions.node+')\n');return 0}
  const bare=argv.filter((x,i)=>x!=='--lang'&&argv[i-1]!=='--lang'&&!x.startsWith('--lang='))
  if(['help','--help','-h'].includes(bare[0])&&langOf(argv)){process.stdout.write(usageText(langOf(argv)));return 0}
  const tty=process.stdin.isTTY===true&&process.stdout.isTTY===true
  if(!bare.length&&!tty)argv=['help',...argv]
  const openTui=tty?async({session,db})=>{const {runTui}=await import('./tui.mjs');return runTui({db,session:{...loadSession(db),...Object.fromEntries(Object.entries(session).filter(([,v])=>v!=null))},local:argv.includes('--local'),lang:langOf(argv)})}:null
  // 直接敲 pharness：打开终端界面。先不开服务层，由界面去连或启动后台服务。
  if(!bare.length||bare.every(x=>x==='--local')){return openTui({session:{},db})}
  // 网页要有后台撑着：没开应用时就起一个。
  const background=argv.includes('--background')&&argv.includes('exec')||bare.find(x=>!x.startsWith('-'))==='web'
  const api=await openHost({db,mode:argv.includes('--local')?'local':background?'daemon':'auto'})
  const stop=new AbortController(),onInt=()=>{if(stop.signal.aborted)process.exit(130);stop.abort()}
  process.on('SIGINT',onInt)
  try{return await runCli(argv,{api,dbPath:db,interactive:process.stdin.isTTY===true&&!argv.includes('--non-interactive'),openTui,signal:stop.signal})}
  finally{process.off('SIGINT',onInt);await api.close()}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  // 管道另一头提前关闭（例如 | head）不算错误。
  process.stdout.on('error',e=>{if(e.code==='EPIPE')process.exit(0)})
  try{process.exitCode=await main()}catch(e){process.stderr.write(String(e?.safe?e.message:e?.message??e)+'\n');process.exitCode=1}
}
