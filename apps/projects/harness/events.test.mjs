import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {EVENT_MAX,eventJson} from './events.mjs'
import {parseToolCalls} from './contracts.mjs'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

test('every event is whole JSON within the limit, keeps only listed fields and says what was cut',()=>{
 const loop={};loop.self=loop
 const trap=new Proxy({},{get(){throw Error('x')}})
 for(const [type,data] of [['tool_result',{id:'😀'.repeat(5000),name:'"\\'.repeat(5000),ok:false,code:'x',source:Array(500).fill('路径"'.repeat(200))}],['tool_started',{id:'1',name:'n',args:loop}],['tool_started',{id:'1',name:'n',args:trap}],['tool_started',trap],['nonsense',{secret:'x'}],['tool_started',null]]){
  const json=eventJson(type,data);assert.ok(json.length<=EVENT_MAX,type+json.length);JSON.parse(json);assert.equal(json.isWellFormed(),true)
 }
 const e=JSON.parse(eventJson('tool_started',{id:'1',name:'n'.repeat(5000),args:{path:'a.txt',content:'PRIVATE',query:'my password=hunter2'},extra:'PRIVATE'}))
 assert.deepEqual([e.name.length,e.cut.name,e.args.path],[80,5000,'a.txt']);assert.equal(JSON.stringify(e).includes('PRIVATE'),false);assert.equal(JSON.stringify(e).includes('hunter2'),false)
})
test('oversized names, ids and call counts are rejected at the boundary',()=>{
 const raw=(id,name)=>({id,type:'function',function:{name,arguments:'{}'}}),{calls}=parseToolCalls({tool_calls:[raw('a','n'.repeat(5000)),raw('i'.repeat(5000),'read_file'),...Array.from({length:100},(_,i)=>raw('x'+i,'read_file'))]})
 assert.equal(calls.length,16);assert.deepEqual([calls[0].error,calls[0].name,calls[0].nameLength],['name_too_long','',5000]);assert.ok(calls[1].id.length<40);assert.equal(calls[1].error,'')
})

const fence=(name,v)=>'Text\n```'+name+'\n'+JSON.stringify(v)+'\n```'
async function app(t,ask,options={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-events-')),file=join(root,'t.sqlite'),make=(o={})=>service(undefined,file,{askFirst:true,botAuto:false,secrets:memoryBox(),members:()=>({main:{kind:'claude',provider:'a'},w:{kind:'codex',provider:'b'}}),ask,...options,...o})
 const api=make();let closed=false;const close=async()=>{if(!closed){closed=true;await api.close()}}
 t.after(async()=>{await close();rmSync(root,{recursive:true,force:true})})
 const call=(op,a={})=>api.handle({op,...a}),until=async fn=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout')}
 const settle=chat=>until(async()=>{const m=(await call('state',{scope:'standalone',chat})).messages;return m.length&&!m.some(x=>x.role==='pending')&&m})
 return {call,settle,until,file,close,make}
}
test('a local assistant gets a run with a stable end and no invented steps, from chats and Bots alike',async t=>{
 const f=await app(t,async()=>'hello'),bot=(await f.call('botCreate',{name:'B',model:'main'})).id,chat=await f.call('newStandalone')
 for(const [id,origin,policy] of [[bot,'bot','read'],[chat,'chat','chat']]){
  await f.call('ask',{project:null,chat:id,agent:'main',text:'x'});const m=await f.settle(id),{runs}=await f.call('chatRuns',{chat:id})
  assert.deepEqual(runs.map(r=>[r.origin,r.executor,r.visibility,r.policy,r.status,r.result,r.steps,r.message]),[[origin,'main','boundary_only',policy,'completed','reported',0,m.at(-1).id]])
  const {events}=await f.call('chatRuns',{chat:id,run:runs[0].id});assert.deepEqual(events.map(e=>e.type),['accepted','executor_started','executor_ended']);assert.equal(JSON.stringify(events).includes('hello'),false)
 }
})
test('failures say whether the assistant started; a stop is final and a late reply cannot revive it',async t=>{
 let mode='early',release;const f=await app(t,()=>{if(mode==='early')throw Object.assign(Error('未找到指定助手'),{quotaSkip:true,started:false});if(mode==='late')throw Object.assign(Error('HTTP 500'),{started:true});return new Promise(r=>{release=()=>r('late')})})
 const chat=await f.call('newStandalone'),go=()=>f.call('ask',{project:null,chat,agent:'main',text:'x'}),last=async()=>(await f.call('chatRuns',{chat})).runs[0]
 await go();await f.settle(chat);let r=await last();assert.deepEqual([r.status,r.reason,r.result],['failed','not_started','unknown'])
 mode='late';const other=await f.call('newStandalone');await f.call('ask',{project:null,chat:other,agent:'w',text:'x'});await f.settle(other);r=(await f.call('chatRuns',{chat:other})).runs[0];assert.equal(r.status,'failed');assert.notEqual(r.reason,'not_started')
 mode='hang';const third=await f.call('newStandalone');await f.call('ask',{project:null,chat:third,agent:'pi',text:'x'});await f.until(()=>release);await f.call('stopTurn',{chat:third});release();await f.settle(third)
 r=(await f.call('chatRuns',{chat:third})).runs[0];assert.deepEqual([r.status,r.reason],['canceled','canceled'])
})
test('worker runs belong to their task and stay out of the conversation; old rows still read',async t=>{
 const f=await app(t,async id=>id==='main'?fence('pharness-plan',{tasks:[{key:'a',title:'A',brief:'b',scene:'check',after:[]}]}):fence('pharness-worker',{outcome:'done',summary:'s'}))
 const bot=(await f.call('botCreate',{name:'B',model:'main'})).id,{item}=await f.call('botItemCreate',{bot,title:'G',done_means:'x',kind:'goal'}),crew=async()=>(await f.call('botItem',{id:item.id})).item.crew
 await f.call('crewPlan',{item:item.id});const plan=await f.until(async()=>{const c=await crew();return c?.state==='proposed'&&c});await f.call('crewApprove',{item:item.id,hash:plan.hash});await f.until(async()=>(await crew()).state==='reported')
 const {runs}=await f.call('chatRuns',{chat:bot,item:item.id});assert.deepEqual(runs.map(r=>r.origin),['bot','worker','bot'],'planning, worker and report belong to one goal');assert.deepEqual([runs[1].item,runs[1].status,runs[1].message],[item.id,'completed',null])
 assert.ok((await f.call('chatRuns',{chat:bot})).runs.every(r=>r.origin==='bot'));await assert.rejects(f.call('chatRuns',{chat:bot+99,item:item.id}))
 const db=new DatabaseSync(f.file);try{db.prepare("INSERT INTO harness_runs(chat,message,origin,status,started) VALUES(?,999,'chat','completed',1)").run(bot);assert.equal(db.prepare('SELECT count(*) n FROM harness_events WHERE json_valid(data)=0').get().n,0)}finally{db.close()}
 const old=(await f.call('chatRuns',{chat:bot})).runs.find(r=>r.message===999);assert.deepEqual([old.executor,old.visibility,old.result],['api-auto','native_tools','reported'])
})
