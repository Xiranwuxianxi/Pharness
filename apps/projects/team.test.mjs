import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {isTeamCopy} from './workcopy.mjs'
import {TEAM_TOTAL_MAX,blockGuide,createTeam,helperModes,helperPrompt,normalizeTeamTasks,parseTeamBlock,pickHelper} from './team.mjs'

// ---- 规则：谁能干什么、怎么挑、失败怎么办 ----
const H=(id,modes=['think','read','write'])=>({id,label:id.toUpperCase(),modes})
const T=(title,mode='think',extra={})=>({title,brief:'do '+title,mode,...extra})

test('enforced, gated and opt-in HTTP helpers can work with files in collaboration',()=>{
 assert.deepEqual(helperModes('enforced'),['think','read','write'])
 assert.deepEqual(helperModes('gated'),['think','read','write'])
 assert.deepEqual(helperModes('file_tools'),['think','read','write'])
 assert.deepEqual(helperModes('no_tools'),['think'])
 assert.deepEqual(helperModes('unverified'),[])
})
test('任务参数：数量、长度与方式都要合格，标题里的换行被压平',()=>{
 for(const bad of [null,[],Array(5).fill(T('a')),[{brief:''}],[{brief:'x',mode:'admin'}],[{brief:'x'.repeat(6001)}],[{brief:'x',to:3}],['x']])assert.throws(()=>normalizeTeamTasks(bad))
 assert.equal(normalizeTeamTasks([{title:'a\nb',brief:'x'}])[0].title,'a b')
})
test('点名优先，否则轮流派；助手看不到对话，也被要求不再外派',()=>{
 const hs=[H('a'),H('b'),H('c',['think'])]
 assert.equal(pickHelper(hs,{mode:'think',to:'C'}).id,'c')
 assert.equal(pickHelper(hs,{mode:'write',to:'c'}).id,'a')
 assert.equal(pickHelper(hs,{mode:'read'},{used:new Map([['a',1]])}).id,'b')
 assert.equal(pickHelper([H('c',['think'])],{mode:'write'}),null)
 const p=helperPrompt({title:'t',brief:'b',mode:'write'})
 assert.match(p,/do not delegate/);assert.match(p,/Do not commit/)
})
test('一件失败换人再试；写文件的不自动重来；整轮有总量上限',async()=>{
 const calls=[]
 const team=createTeam({helpers:[H('a'),H('b')],call:async({helper,task})=>{calls.push(helper.id+':'+task.title);if(helper.id==='a')throw Error('boom');return {text:'ok '+helper.id}}})
 const r=await team.delegate([T('one')])
 assert.deepEqual(calls,['a:one','b:one']);assert.equal(r.ok,true);assert.match(r.text,/not verified/)
 calls.length=0
 const w=await team.delegate([T('two','write',{to:'a'})])
 assert.deepEqual(calls,['a:two']);assert.equal(w.ok,false);assert.equal(w.code,'team_failed')
 let last;for(let i=0;i<TEAM_TOTAL_MAX;i++)last=await team.delegate([T('x','think',{to:'b'})])
 assert.equal(last.code,'team_limit')
})
test('只读任务失败就换人；刚失败过的排到最后',async()=>{
 const calls=[]
 const team=createTeam({helpers:[H('a'),H('b'),H('c'),H('d')],call:async({helper})=>{calls.push(helper.id);if(helper.id!=='c')throw Error('boom');return {text:'ok'}}})
 assert.equal((await team.delegate([T('one')])).ok,true);assert.deepEqual(calls,['a','b','c'])
 assert.equal(pickHelper([{...H('a'),shaky:true},H('b')],{mode:'think'}).id,'b')
 assert.equal(pickHelper([{...H('a'),shaky:true},H('b')],{mode:'think',to:'a'}).id,'a','点名的仍然照办')
 assert.equal(pickHelper([H('a'),{...H('b')}],{mode:'think'},{used:new Map([['b',3]]),good:new Set(['b'])}).id,'b','换人时先找办成过事的')
})
test('取消会停下，不会换人继续',async()=>{
 const c=new AbortController(),seen=[]
 const team=createTeam({helpers:[H('a'),H('b')],call:async({helper})=>{seen.push(helper.id);c.abort(Error('stop'));throw Error('x')}})
 await assert.rejects(team.delegate([T('one')],{signal:c.signal}))
 assert.deepEqual(seen,['a'])
})
test('本机助手的派活代码块：只认结尾那一个，写入降为只读，损坏时当普通回答',()=>{
 const ok=parseTeamBlock('先拆两块。\n```pharness-team\n{"tasks":[{"brief":"x","mode":"write"}]}\n```')
 assert.equal(ok.text,'先拆两块。');assert.equal(ok.tasks[0].mode,'read')
 assert.equal(parseTeamBlock('```pharness-team\n{"tasks":[{"brief":"x"}]}\n```\n后面还有话').tasks,null)
 assert.deepEqual(parseTeamBlock('hi\n```pharness-team\n{bad\n```'),{tasks:null,text:'hi'})
 assert.doesNotMatch(blockGuide([H('a')]),/think\/read\/write/)
})

// ---- 服务接线 ----
const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,{script=['ok'],ask,members={helper:{kind:'codex',short:'Helper'},second:{kind:'codex',short:'Second'}},team}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-team-')),dir=join(root,'work');mkdirSync(dir)
 writeFileSync(join(dir,'a.txt'),'old a\n');writeFileSync(join(dir,'b.txt'),'old b\n')
 const bodies=[],asks=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,builtinSkills:false,secrets:memoryBox(),members:()=>members,noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  ask:async(id,text,image,cwd,meta)=>{asks.push({id,text,cwd,meta});return ask({id,text,cwd,meta,n:asks.length})},
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body));const step=script[Math.min(turn++,script.length-1)]
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof step==='string'?{content:step}:{content:null,tool_calls:step}}],usage:{prompt_tokens:5,completion_tokens:1}})}
  }})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 if(team===false)await c('setTools',{team:false})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 const say=async(text,agent='api-auto')=>{
  await c('ask',{project:null,chat,agent,text})
  for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m.at(-1);await wait(5)}
  throw Error('timeout')
 }
 const names=n=>(bodies[n].tools??[]).map(x=>x.function.name)
 return {c,dir,say,bodies,asks,chat,names,results:n=>bodies[n].messages.filter(m=>m.role==='tool').map(m=>m.content).join('\n')}
}

test('默认就会协作：主管派活、助手在副本里改，改动进同一份待确认差异，原文件夹不变',async t=>{
 const f=await app(t,{script:[[call('1','delegate_tasks',{tasks:[{title:'改 a',brief:'SECRET-FREE brief',mode:'write'},{title:'看法',brief:'think about it',mode:'think'}]})],'合并好了'],
  ask:({text,cwd,meta})=>{
   if(meta.policy==='copy_edit'){assert.notEqual(cwd,f.dir);assert.equal(readFileSync(join(cwd,'a.txt'),'utf8'),'old a\n');writeFileSync(join(cwd,'a.txt'),'new a\n');return 'changed a'}
   assert.equal(cwd||'','');return 'an opinion'
  }})
 const last=await f.say('实现一个需要两部分配合的功能，请把 a 文件改好并给出设计意见')
 assert.ok(f.names(0).includes('delegate_tasks'))
 assert.match(last.body,/合并好了/)
 assert.match(f.results(1),/changed a/);assert.match(f.results(1),/an opinion/);assert.match(f.results(1),/a\.txt/)
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old a\n','没经用户同意不写进文件夹')
 assert.ok(f.asks.every(a=>!a.text.includes('实现一个需要两部分配合')),'助手拿不到对话原文')
 const edits=(await f.c('chatRuns',{chat:f.chat})).runs.map(r=>r.edits).find(Boolean)
 assert.equal(edits.state,'pending');assert.deepEqual(edits.files.map(x=>x.path),['a.txt'])
})

test('两位助手改了同一个文件：先到的留下，后到的如实报冲突',async t=>{
 let n=0
 const f=await app(t,{script:[[call('1','delegate_tasks',{tasks:[{title:'x',brief:'x',mode:'write',to:'helper'},{title:'y',brief:'y',mode:'write',to:'second'}]})],'done'],
  ask:async({id,cwd})=>{n++;while(n<2)await wait(5);writeFileSync(join(cwd,'b.txt'),'by '+id+'\n');return 'edited '+id}})
 await f.say('把这个项目重构一下，分成几个部分同时进行')
 assert.match(f.results(1),/Not added because you or another helper changed the same file: b\.txt/)
 assert.equal(readFileSync(join(f.dir,'b.txt'),'utf8'),'old b\n')
})

test('gated helpers get empty think copies, discard read edits and stage write edits',async t=>{
 const tasks=[{title:'read',brief:'inspect a',mode:'read',to:'grok'},{title:'write',brief:'edit b',mode:'write',to:'agy'},
  {title:'think',brief:'propose an interface',mode:'think',to:'qoder'}]
 const f=await app(t,{members:{grok:{kind:'acp'},agy:{kind:'agy'},qoder:{kind:'qoder'},text:{kind:'http'}},
  script:[[call('1','delegate_tasks',{tasks})],'reviewed'],ask:async({id,text,cwd,meta})=>{
   assert.notEqual(cwd,f.dir)
   assert.equal(await isTeamCopy(meta.teamCopy,cwd),true)
   assert.equal(await isTeamCopy(meta.teamCopy,f.dir),false)
   for(const name of ['.git','.env','node_modules'])assert.equal(existsSync(join(cwd,name)),false)
   assert.match(text,/Work only in the current directory/)
   assert.match(text,/Do not commit, push or install anything, and do not delegate/)
   if(id==='qoder'){
    assert.equal(meta.policy,'read');assert.match(text,/you have no project files/)
    assert.equal(existsSync(join(cwd,'a.txt')),false);return 'design result'
   }
   if(id==='grok'){
    assert.equal(meta.policy,'read');assert.match(text,/Do not change anything/)
    writeFileSync(join(cwd,'a.txt'),'discarded');return 'read result'
   }
   assert.equal(id,'agy');assert.equal(meta.policy,'copy_edit')
   writeFileSync(join(cwd,'b.txt'),'staged');return 'write result'
  }})
 writeFileSync(join(f.dir,'.git'),'fixture pointer')
 writeFileSync(join(f.dir,'.env'),'fixture value')
 mkdirSync(join(f.dir,'node_modules'));writeFileSync(join(f.dir,'node_modules','dummy'),'fake dependency')
 await f.say('Inspect a and implement a substantial change in b in parallel')
 assert.equal(f.asks.length,3)
 for(const a of f.asks){assert.equal(existsSync(a.cwd),false);assert.equal(await isTeamCopy(a.meta.teamCopy,a.cwd),false)}
 assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'old a\n')
 assert.equal(readFileSync(join(f.dir,'b.txt'),'utf8'),'old b\n')
 const edits=(await f.c('chatRuns',{chat:f.chat})).runs.map(r=>r.edits).find(Boolean)
 assert.equal(edits.state,'pending');assert.deepEqual(edits.files.map(x=>x.path),['b.txt'])
})

test('a local lead can delegate writes and retain the same pending diff',async t=>{
 const f=await app(t,{members:{lead:{kind:'codex'},grok:{kind:'acp'}},ask:async({id,n,cwd,meta})=>{
  if(id==='lead')return n===1?'Split the work.\n```pharness-team\n{"tasks":[{"brief":"edit b","mode":"write","to":"grok"}]}\n```':'Reviewed the helper change.'
  assert.equal(meta.policy,'copy_edit')
  assert.equal(await isTeamCopy(meta.teamCopy,cwd),true)
  writeFileSync(join(cwd,'b.txt'),'staged by grok');return 'Edited b.'
 }})
 const last=await f.say('Implement the feature across the project and arrange an independent review','lead')
 assert.equal(last.body,'Reviewed the helper change.')
 assert.equal(readFileSync(join(f.dir,'b.txt'),'utf8'),'old b\n')
 const run=(await f.c('chatRuns',{chat:f.chat})).runs.find(r=>r.edits)
 assert.equal(run.edits.state,'pending');assert.deepEqual(run.edits.files.map(x=>x.path),['b.txt'])
})

test('设置里关掉就没有派活工具，也不会叫别的助手；开关会保存',async t=>{
 const f=await app(t,{team:false,script:['ok'],ask:()=>'should not run'})
 await f.say('重构整个项目，分成几块同时做')
 assert.ok(!f.names(0).includes('delegate_tasks'))
 assert.equal(f.asks.length,0)
 assert.equal((await f.c('state')).settings.tools.team,false)
 await f.c('setTools',{team:true})
 assert.equal((await f.c('state')).settings.tools.team,true)
})

test('本机助手当主管：用代码块请宿主派活，拿到汇报后只收尾一次，原始代码块不给用户看',async t=>{
 const f=await app(t,{ask:({id,n})=>id==='helper'?n===1?'分两块。\n```pharness-team\n{"tasks":[{"title":"查","brief":"look","mode":"read"}]}\n```':'最终答案\n```pharness-team\n{"tasks":[{"brief":"again"}]}\n```':'found it'})
 const last=await f.say('全面检查这个项目的结构并给出改进方案','helper')
 assert.equal(last.body,'最终答案')
 assert.deepEqual(f.asks.map(a=>a.id),['helper','second','helper'])
 assert.match(f.asks[0].text+JSON.stringify(f.asks[0].meta),/pharness-team/)
 assert.match(f.asks[2].text,/found it/)
 assert.equal(f.asks[1].meta.policy,'read')
})
