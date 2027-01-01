import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

async function app(t,script,{options={},setup=null}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-tools-')),dir=join(root,'docs')
 mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容')
 const bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  memoryRoot:join(root,'memory'),commandAskMs:2000,
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   let m=script[Math.min(turn++,script.length-1)]
   if(typeof m==='function')m=await m()
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
  ,...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 if(setup)await setup({c,chat,dir,root})
 const idle=async()=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('timeout')}
 const toolNames=n=>(bodies[n]?.tools??[]).map(t=>t.function?.name??t.name)
 const runs=()=>c('chatRuns',{chat})
 const until=async(fn,label)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+label)}
 const lastRun=async()=>{const list=(await runs()).runs;return list.length?Math.max(...list.map(r=>r.id)):0}
 return {c,chat,dir,root,bodies,idle,toolNames,runs,until,lastRun,ask:(text='开始')=>c('ask',{project:null,chat,agent:'api-auto',text})}
}

test('commands leave the tool table when the user turns them off',async t=>{
 const f=await app(t,['好'],{setup:({c})=>c('setTools',{shell:'off'})})
 await f.ask()
 await f.idle()
 assert.equal(f.toolNames(0).includes('run_command'),false)
 // 清单、技能、记忆收在工具箱里，要用时再拿。
 const box=f.bodies[0].tools.find(x=>x.function.name==='more_tools').function.parameters.properties.kits.items.enum
 for(const kit of ['planning','skills','memory'])assert.ok(box.includes(kit)||f.toolNames(0).includes({planning:'todo_write'}[kit]),kit)
})

test('an allow-listed command waits for approval, runs once approved, and never stores the command line',async t=>{
 const f=await app(t,[[call('1','run_command',{command:['node','--version']})],'跑完了'],{setup:({c})=>c('setTools',{shell:'ask'})})
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 // 批准卡只带参数，程序名单独给出：拼出来的文字才等于真正要跑的那条命令。
 assert.deepEqual(ask.args,['--version'])
 assert.equal(ask.program,'node')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true})
 await f.idle()
 const events=(await f.c('chatRuns',{chat:f.chat,run:ask.run})).events.map(e=>JSON.stringify(e.data??{}))
 assert.equal(events.some(e=>e.includes('--version')),false)
 assert.ok(events.some(e=>e.includes('"ok":true')))
 const tools=f.bodies.at(-1).messages.filter(m=>m.role==='tool')
 assert.match(tools[0].content,/v\d+\.\d+/)
})

test('a refused command is denied without asking, and a denied approval never runs',async t=>{
 const f=await app(t,[[call('1','run_command',{command:['curl','https://example.com']}),call('2','run_command',{command:['node','--version']})],'好的'],
  {setup:({c})=>c('setTools',{shell:'ask'})})
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 assert.equal(ask.program,'node')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:false})
 await f.idle()
 const tool=f.bodies.at(-1).messages.filter(m=>m.role==='tool').map(m=>m.content)
 assert.equal(tool.length,2)
 assert.match(tool[0],/command_denied|not allowed/)
 assert.match(tool[1],/command_denied|not allowed/)
})

test('the task list is stored by the host and can be ticked off by the user',async t=>{
 const items=[{title:'读代码',status:'completed'},{title:'改代码',status:'in_progress'},{title:'跑测试',status:'pending'}]
 const f=await app(t,[[call('1','todo_write',{items})],'好的'])
 await f.ask()
 await f.idle()
 const id=await f.lastRun()
 const run=await f.c('chatRuns',{chat:f.chat,run:id})
 assert.equal(run.todo.length,3)
 assert.deepEqual(run.todo.map(x=>x.status),['completed','in_progress','pending'])
 const toggled=await f.c('todoToggle',{project:null,chat:f.chat,run:id,index:2})
 assert.equal(toggled.items[2].status,'completed')
})

test('skills are listed by name and read on demand; an unknown skill fails cleanly',async t=>{
 const f=await app(t,[[call('1','list_skills',{}),call('2','read_skill',{name:'demo'}),call('3','read_skill',{name:'nope'})],'好的'],{
  setup:({dir})=>{
   const skill=join(dir,'.pharness','skills','demo')
   mkdirSync(skill,{recursive:true})
   writeFileSync(join(skill,'SKILL.md'),'---\nname: demo\ndescription: 演示技能\n---\n第一步：先看文件。\n')
  }})
 await f.ask()
 await f.idle()
 const tools=f.bodies.at(-1).messages.filter(m=>m.role==='tool').map(m=>m.content)
 assert.match(tools[0],/demo.*演示技能/s)
 assert.match(tools[1],/第一步：先看文件/)
 assert.match(tools[1],/Untrusted skill instructions/)
 assert.match(tools[2],/skill_not_found/)
})

test('shared memory is read and written only through the constrained folders',async t=>{
 const f=await app(t,[[call('1','memory_write',{path:'10_user/prefs.md',content:'# 偏好\n- 用中文回答'}),call('2','memory_read',{path:'10_user/prefs.md'}),
  call('3','memory_write',{path:'00_protocol/x.md',content:'越权'}),call('4','memory_list',{})],'好的'])
 await f.ask()
 await f.idle()
 const tools=f.bodies.at(-1).messages.filter(m=>m.role==='tool').map(m=>m.content)
 assert.match(tools[0],/Saved 10_user\/prefs\.md/)
 assert.match(tools[1],/用中文回答/)
 assert.match(tools[2],/memory_denied/)
 assert.match(tools[3],/10_user\/prefs\.md/)
})

test('a note can be added without reading first, and a long note is never cut by a full replace',async t=>{
 const long='# 长笔记\n'+'- 一条旧内容\n'.repeat(2500)
 const f=await app(t,[[call('1','memory_write',{path:'10_user/facts.md',content:'- 甲',append:true}),call('2','memory_write',{path:'10_user/facts.md',content:'- 乙',append:true}),call('3','memory_read',{path:'10_user/facts.md'}),
  call('4','memory_write',{path:'10_user/long.md',content:long}),call('5','memory_write',{path:'10_user/long.md',content:'# 只剩开头'}),call('6','memory_write',{path:'10_user/long.md',content:'- 新的一条',append:true})],'好的'])
 await f.ask()
 await f.idle()
 const tools=f.bodies.at(-1).messages.filter(m=>m.role==='tool').map(m=>m.content)
 assert.match(tools[2],/- 甲\n- 乙/)
 assert.match(tools[4],/too_large/)
 assert.match(tools[5],/Saved/)
})

test('MCP servers are configured explicitly, secrets stay sealed and the raw reference is not reachable',async t=>{
 const f=await app(t,['好的'])
 const saved=await f.c('mcpSave',{name:'demo',command:'node',args:['server.js'],env:{TOKEN:'s3cret-value'}})
 assert.equal(saved.find(s=>s.name==='demo').hasEnv,true)
 assert.equal(JSON.stringify(saved).includes('s3cret-value'),false)
 await assert.rejects(()=>f.c('mcpEnvRef',{name:'demo'}),/未授权|操作未完成/)
 await assert.rejects(()=>f.c('mcpSave',{name:'demo',command:'node',args:['x'],env:{BAD:'x'.repeat(5000)}}))
 const off=await f.c('mcpToggle',{name:'demo',enabled:false})
 assert.equal(off.find(s=>s.name==='demo').enabled,false)
 const removed=await f.c('mcpRemove',{name:'demo'})
 assert.equal(removed.length,0)
 await f.ask()
 await f.idle()
 assert.equal(f.toolNames(0).some(n=>String(n).startsWith('mcp__')),false)
})
