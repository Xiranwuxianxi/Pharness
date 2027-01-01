import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {isTeamCopy} from './workcopy.mjs'
import {TEAM_TOTAL_MAX,askEveryone,blockGuide,createTeam,helperModes,helperPrompt,normalizeTeamTasks,parseTeamBlock,pickHelper} from './team.mjs'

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

test('发给所有人：并行、原话照发、不换人代答，没回的写明原因',async()=>{
 const P=(id,why)=>({id,label:id.toUpperCase(),helper:why?null:H(id),why}),seen=[],events=[];let live=0,peak=0
 const people=[...Array.from({length:11},(_,i)=>P('a'+i)),P('slow'),P('boom'),P('out','not signed in')]
 const r=await askEveryone({people,message:'新年好',eachMs:40,emit:(type,data)=>events.push([type,data.helper,data.ok]),call:async({helper,prompt})=>{
  seen.push(helper.id);assert.ok(prompt.endsWith('\n新年好'));live++;peak=Math.max(peak,live)
  try{await wait(helper.id==='slow'?300:3);if(helper.id==='boom')throw Error('坏了');return {text:'你好，我是 '+helper.id}}finally{live--}}})
 assert.equal(seen.length,13);assert.ok(peak>1&&peak<=6);assert.equal(r.ok,true)
 assert.match(r.text,/Asked 14, answered 11/);assert.match(r.text,/## A10\n你好，我是 a10/)
 assert.match(r.text,/- SLOW: no answer within/);assert.match(r.text,/- BOOM: 坏了/);assert.match(r.text,/- OUT: not signed in/)
 assert.equal(events.filter(e=>e[0]==='team_started').length,13);assert.equal(events.filter(e=>e[0]==='team_finished').length,13)
 const some=await askEveryone({people,message:'hi',only:['A1','没有这个'],call:async()=>({text:'ok'})})
 assert.match(some.text,/Asked 1, answered 1/);assert.match(some.text,/Not on this computer: 没有这个/)
 const none=await askEveryone({people,message:'hi',only:['没有'],call:async()=>({text:'ok'})});assert.equal(none.ok,false);assert.match(none.text,/A0/)
 const blank=await askEveryone({people,message:' ',call:async()=>({text:'x'})});assert.equal(blank.code,'bad_args');assert.match(blank.text,/empty/)
 let sent=0;for(const only of [['---'],['  ']])assert.equal((await askEveryone({people,message:'hi',only,call:async()=>{sent++;return {text:'x'}}})).ok,false)
 assert.equal(sent,0,'认不出的名单不能变成发给所有人')
 await assert.rejects(askEveryone({people,message:'hi',signal:AbortSignal.abort(Error('早停了')),call:async()=>{sent++;return {text:'x'}}}),/早停了/);assert.equal(sent,0)
 const long=await askEveryone({people:[...Array.from({length:10},(_,i)=>P('b'+i)),...Array.from({length:14},(_,i)=>P('z'+i,'原因'.repeat(90)))],message:'hi',call:async()=>({text:'长'.repeat(5000)})})
 assert.ok(long.text.length<12000);assert.match(long.text,/- Z13: 原因/)
 const c=new AbortController(),p=askEveryone({people,message:'hi',signal:c.signal,call:()=>new Promise(()=>{})});c.abort(Error('stop'));await assert.rejects(p,/stop/)
})
test('主管代码块可以一次问所有人',()=>{
 const b=parseTeamBlock('这就去问。\n```pharness-team\n{"everyone":"新年好"}\n```')
 assert.deepEqual([b.everyone,b.tasks,b.text],['新年好',null,'这就去问。']);assert.deepEqual(parseTeamBlock('```pharness-team\n{"everyone":"hi","only":["Claude"]}\n```').only,['Claude']);assert.match(blockGuide([H('a')]),/"everyone"/)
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

test('一次发给所有助手：不换人代答，结果回到主管手里；群聊建不成时带上原因和可用编号',async t=>{
 const f=await app(t,{script:[[call('1','ask_everyone',{message:'新年好'})],'都问到了'],ask:({id})=>{if(id==='second')throw Object.assign(Error('额度用完了'),{safe:true});return '新年好，我是 '+id}})
 const last=await f.say('给所有助手发一句新年好')
 assert.equal(last.body,'都问到了');assert.deepEqual(f.asks.map(a=>a.id).sort(),['helper','second'])
 const back=f.bodies[1].messages.at(-1);assert.match(back.content,/answered 1/);assert.match(back.content,/新年好，我是 helper/);assert.match(back.content,/Second: 额度用完了/)
 const g=await app(t,{script:[[call('1','group_start',{title:'聊',topic:'新年好',members:Array.from({length:21},(_,i)=>({ref:'m'+i}))})],[call('2','group_start',{title:'聊',topic:'新年好',members:[{ref:'helper'},{ref:'没有的'}]})],'好'],ask:()=>'x'})
 await g.say('拉个群聊聊新年')
 assert.match(g.bodies[1].messages.at(-1).content,/members: Too many items \(at most 20\)/);assert.match(g.bodies[2].messages.at(-1).content,/没有的[\s\S]*seat:helper = Helper/)
})
test('本机助手当主管也能一次问所有人',async t=>{
 let n=0;const f=await app(t,{ask:({id})=>id==='second'?'新年好':n++?'大家都回了':'这就问。\n```pharness-team\n{"everyone":"新年好"}\n```'})
 const last=await f.say('跟所有助手说新年好','helper')
 assert.equal(last.body,'大家都回了');const other=f.asks.filter(a=>a.id==='second');assert.equal(other.length,1);assert.ok(other[0].text.includes('新年好'));assert.match(f.asks.at(-1).text,/## Second/)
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
