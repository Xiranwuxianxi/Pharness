#!/usr/bin/env node
// Pharness 命令行入口：与桌面版共用同一个本地数据库、同一套服务层，不另起同步层。
// 终端里直接发起的运行按「有人值守」处理；需要批准的命令或外发确认在终端里问，非交互环境一律拒绝。
import {createInterface} from 'node:readline'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {service} from './service.mjs'

const USAGE=`pharness — shares the same local data as the desktop app

Usage:
  pharness status [--json]
  pharness chats [--project <id>] [--json]
  pharness new [--project <id>] [--json]
  pharness ask --chat <id> [--project <id>] [--agent <id>] [--timeout <seconds>] [--json] <text...>
  pharness permissions --chat <id> [--project <id>] [--json]
  pharness permissions grant|revoke <cap> <key> --chat <id> [--project <id>]
  pharness permissions clear <cap> --chat <id> [--project <id>]
  pharness help

Notes:
  - Runs started from a terminal are attended; command and outbound approvals are asked here.
  - Without a terminal (pipes, scripts) every approval is denied; nothing is allowed on your behalf.
  - Permanent permissions live in .pharness/permissions.json inside the selected folder.
  - No automatic commit, push, install, publish, privilege escalation, login bypass or local/intranet access.
`

// 布尔开关不吞掉后面的位置参数：ask --chat 3 --json 你好 仍然把「你好」当正文。
const BOOL_FLAGS=new Set(['json','help'])
function parse(argv){
  const flags={},pos=[]
  for(let i=0;i<argv.length;i++){
    const arg=argv[i]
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

export async function runCli(argv,{api,stdout=process.stdout,stderr=process.stderr,interactive=process.stdin.isTTY===true,dbPath=''}={}){
  const write=s=>stdout.write(s)
  const fail=(message,code=1)=>{stderr.write(String(message)+'\n');return code}
  let flags,pos
  try{({flags,pos}=parse(argv))}catch(e){return fail(e.message,2)}
  const command=pos[0]??'help'
  const json=flags.json===true
  const emit=value=>{write(json?JSON.stringify(value,null,2)+'\n':null);return 0}
  let project,chat
  try{project=intFlag(flags,'project');chat=intFlag(flags,'chat')}
  catch(e){return fail(e.message,2)} // 用法错误返回 2，运行失败才返回 1

  if(command==='help'||command==='--help'){write(USAGE);return 0}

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
    for(const c of chats)write(`${c.id}\t${c.title}\n`)
    return 0
  }

  if(command==='new'){
    const id=project!=null?await api.handle({op:'new',project}):await api.handle({op:'newStandalone'})
    if(json)return emit({chat:id})
    write(String(id)+'\n')
    return 0
  }

  if(command==='ask'){
    if(chat==null)return fail('ask needs --chat <id>',2)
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

  if(command==='permissions'){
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

  stderr.write(USAGE)
  return 2
}

if(process.argv[1]&&fileURLToPath(import.meta.url)===resolve(process.argv[1])){
  const argv=process.argv.slice(2)
  const db=argv.includes('--db')?argv[argv.indexOf('--db')+1]:(process.env.PHARNESS_DB||undefined)
  // 命令行不跑 Bot 调度循环（桌面版已经在跑），也不做废弃区试探，保持无副作用。
  const api=service(undefined,db,{botAuto:false,modelProbe:false,permanentAuto:false})
  try{process.exitCode=await runCli(argv.filter((x,i)=>x!=='--db'&&argv[i-1]!=='--db'),{api,dbPath:db??''})}
  catch(e){process.stderr.write(String(e?.message??e)+'\n');process.exitCode=1}
  finally{await api.close()}
}
