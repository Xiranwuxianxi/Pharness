import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {planCompaction,DEFAULT_KEEP_TAIL} from './context.mjs'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const row=(id,role,body)=>({id,role,body,created:1})
const long=n=>'内容'.repeat(n)

test('nothing is folded while the conversation fits',()=>{
 const messages=[row(1,'user','a'),row(2,'assistant','b'),row(3,'user','c')]
 const plan=planCompaction({messages,budget:32000,maxMessages:8})
 assert.equal(plan.needed,false);assert.equal(plan.reason,'within_budget');assert.deepEqual(plan.fold,[]);assert.equal(plan.nextCovered,0)
})

test('only the oldest prefix is folded and the newest messages stay verbatim',()=>{
 const messages=Array.from({length:12},(_,i)=>row(i+1,i%2?'assistant':'user',long(60)))
 const plan=planCompaction({messages,budget:300,maxMessages:4})
 assert.equal(plan.needed,true);assert.equal(plan.reason,'over_budget')
 assert.deepEqual(plan.fold,[1,2,3,4,5,6,7,8]);assert.equal(plan.nextCovered,8)
 assert.equal(messages.length-plan.fold.length,DEFAULT_KEEP_TAIL)
})

test('folding stops at the message that no longer fits, so nothing is lost',()=>{
 const messages=[row(1,'user',long(400)),row(2,'assistant',long(400)),row(3,'user','短'),row(4,'assistant','短'),row(5,'user','短'),row(6,'assistant','短')]
 const plan=planCompaction({messages,budget:5,maxMessages:2,summaryBudget:1200})
 assert.deepEqual(plan.fold,[1])
 // 放不下的消息一定还留在上下文里
 const kept=messages.filter(m=>!plan.fold.includes(m.id))
 assert.equal(kept.length+plan.fold.length,messages.length)
 assert.equal(plan.nextCovered,1)
})

test('messages already covered by the summary are neither re-sent nor folded twice',()=>{
 const messages=Array.from({length:10},(_,i)=>row(i+1,i%2?'assistant':'user',long(40)))
 const first=planCompaction({messages,budget:200,maxMessages:4})
 const second=planCompaction({messages,budget:200,maxMessages:4,covered:first.nextCovered,summary:'## 目标\n- x'})
 assert.equal(second.live,messages.length-first.fold.length)
 assert.ok(second.fold.every(id=>id>first.nextCovered))
 assert.equal(second.needed,false)
})

test('a message without an id is never folded, because coverage could not be recorded',()=>{
 const messages=[{role:'user',body:long(50)},row(2,'assistant',long(50)),row(3,'user',long(50)),row(4,'assistant',long(50)),row(5,'user',long(50))]
 const plan=planCompaction({messages,budget:100,maxMessages:2})
 assert.equal(plan.needed,false);assert.equal(plan.reason,'nothing_to_fold');assert.deepEqual(plan.fold,[])
})

test('an oversized tail is reported instead of being silently dropped',()=>{
 const messages=Array.from({length:5},(_,i)=>row(i+1,i%2?'assistant':'user',long(2000)))
 const plan=planCompaction({messages,budget:100,maxMessages:2,keepTail:5})
 assert.equal(plan.needed,false);assert.equal(plan.reason,'nothing_to_fold')
})

// ---- 服务层：真的跑一轮，核对发出的内容、摘要落库与失败回退 ----
async function app(t,{compactText='## 目标\n- 之前的事\n\n## 关键事实\n- 一条',compactError=null,autoCompact=true}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-compact-'))
 const bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  promptComplete:async()=>{if(compactError)throw compactError;return compactText},
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   return {ok:true,status:200,json:async()=>({choices:[{message:{content:'答复'+turn++}}],usage:{prompt_tokens:10,completion_tokens:5}})}
  }})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 await c('setTools',{autoCompact})
 const chat=await c('newStandalone')
 const idle=async()=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('timeout')}
 // 先攒一段长对话，再把预算调小，让下一轮必然超阈值。
 for(let i=0;i<8;i++){
  const id=await c('ask',{project:null,chat,agent:'api-auto',text:'第'+i+'轮：'+long(80)})
  await idle()
 }
 await c('setContextLimits',{budget:300,maxMessages:3})
 return {c,chat,idle,bodies,ask:text=>c('ask',{project:null,chat,agent:'api-auto',text})}
}

test('an over-budget turn compresses the oldest messages, keeps the newest and the current input',async t=>{
 const f=await app(t)
 await f.ask('当前这一轮：'+long(20))
 const messages=await f.idle()
 const state=await f.c('state',{scope:'standalone',chat:f.chat})
 assert.ok(state.summary?.summary.includes('之前的事'))
 assert.ok(state.summary.covered>0)
 const body=f.bodies.at(-1)
 const sent=JSON.stringify(body.messages)
 assert.match(sent,/Summary of earlier conversation/)
 assert.match(sent,/当前这一轮/)
 // 最近几条原样保留：最新一条历史消息仍在请求里
 const last=messages.filter(m=>m.role!=='pending'&&m.role!=='error').at(-2)
 assert.ok(sent.includes(last.body.slice(0,20)))
 // 被折进去的旧消息不再重复发送
 const folded=messages.find(m=>m.id<=state.summary.covered&&m.role==='user')
 assert.equal(sent.includes(folded.body.slice(0,20)),false)
})

test('compression failure never blocks the turn and leaves no summary',async t=>{
 const f=await app(t,{compactError:Error('模型不可用')})
 await f.ask('当前这一轮')
 const messages=await f.idle()
 assert.ok(messages.some(m=>m.role!=='user'&&/答复/.test(m.body)))
 const state=await f.c('state',{scope:'standalone',chat:f.chat})
 assert.equal(state.summary,null)
})

test('auto compaction can be turned off',async t=>{
 const f=await app(t,{autoCompact:false})
 await f.ask('当前这一轮')
 await f.idle()
 const state=await f.c('state',{scope:'standalone',chat:f.chat})
 assert.equal(state.summary,null)
})
