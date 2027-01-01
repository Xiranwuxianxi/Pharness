import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {setTimeout as wait} from 'node:timers/promises'
import {estimateTokens,planCompaction,summaryBatch,SUMMARY_MARKERS} from './context.mjs'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const row=(id,body='!'.repeat(100))=>({id,role:'user',body,created:1})
const bodyCost=messages=>messages.reduce((n,m)=>n+estimateTokens(m.content)+4,0)
const word=(id,len)=>'RECORD-'+id+' '+('!'.repeat(len))
const answer=(content='finished')=>Response.json({choices:[{message:{content}}]})
const rejected=(window=8000)=>Response.json({error:{message:'maximum context length is '+window+' tokens'}},{status:400})
const isSummary=body=>body.messages[0].content.startsWith('You compress a chat')

test('plan triggers at 80% and plans to about half, preserving the four most recent',()=>{
 const messages=Array.from({length:20},(_,i)=>row(i+1))
 assert.deepEqual(planCompaction({messages,budget:2601}),[])
 const fold=planCompaction({messages,budget:2600})
 assert.deepEqual(fold.map(m=>m.id),[1,2,3,4,5,6,7,8])
 const tight=planCompaction({messages,budget:400})
 assert.deepEqual(tight,messages.slice(0,-4))
 assert.deepEqual(planCompaction({messages,budget:1300,covered:10}),messages.slice(10,14))
 assert.deepEqual(planCompaction({messages:[{role:'user',body:'x'},...messages],budget:400}),[])
})

test('a small window folds before history stops fitting, and big fixed costs do not summarize every turn',()=>{
 const messages=Array.from({length:12},(_,id)=>({id:id+1,role:'user',body:'a'.repeat(400)}))
 const cost=estimateTokens(messages[0].body)+4,used=12*cost
 assert.deepEqual(planCompaction({messages,budget:used/0.76}),[])
 assert.ok(planCompaction({messages,budget:used/0.76,room:used-1}).length>0)
 const tail=messages.slice(0,5).map(m=>({...m,body:'短'}))
 assert.deepEqual(planCompaction({messages:tail,budget:1000,reserved:850}),[])
 assert.equal(planCompaction({messages:tail,budget:1000,reserved:850,room:850}).length,1)
})
test('a single oversize message is split without gaps or advancing its coverage early',()=>{
 const message=row(17,'0123456789 '.repeat(1000)),messages=[message]
 let start=0,offset=0,reconstructed=''
 const size=900,inputRoom=size-8
 while(start<messages.length){
  const batch=summaryBatch({summary:'already summarized',messages,start,offset,lang:'en',targetTokens:256,inputRoom,
   fits:p=>bodyCost(p)<=size})
  assert.ok(batch)
  const content=batch.prompt[1].content
  const fragment=content.match(/\[#17\][^\n]*\n([\s\S]*)\n\n<<<PHARNESS:END_MESSAGES>>>/)[1]
  reconstructed+=fragment
  if(batch.offset>0)assert.equal(batch.end,0)
  start=batch.end
  offset=batch.offset
 }
 assert.equal(reconstructed,message.body)
})

async function app(t,{window=12000,count=0,length=500,report=window,summaryReport,autoCompact=true,respond=()=>answer(),summaryResponse,
  historicSummary='',working=false}={}){
 const root=mkdtempSync(join(process.env.PH_TEST_TMP||realpathSync.native(tmpdir()),'pharness-compact-'))
 const file=join(root,'t.sqlite'),bodies=[],summaries=[],calls=[]
 const api=service(undefined,file,{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,modelProbe:false,
  memoryRoot:join(root,'memory'),fetch:async(url,q)=>{
   if(!q.body)return Response.json({data:[{id:'fixture-mini',...(report==null?{}:{context_window:report})},
    ...(summaryReport==null?[]:[{id:'fixture-pro',context_window:summaryReport}])]})
   const body=JSON.parse(q.body)
   calls.push(body)
   if(isSummary(body)){
    summaries.push(body)
    return summaryResponse?.(body,summaries.length,q.signal)??answer('## Goal\n- existing fact\n- summary '+summaries.length)
   }
   bodies.push(body)
   return respond(body,bodies.length)
  }})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:50})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 await c('setTools',{autoCompact})
 await c('setLang',{lang:'en'})
 const chat=await c('newStandalone')
 if(working){
  const path=join(root,'work')
  mkdirSync(path)
  await c('setWorkdir',{chat,path,allow:true})
 }
 const db=new DatabaseSync(file)
 try{
  const add=db.prepare("INSERT INTO messages(chat,role,body,created) VALUES(?,'user',?,1)")
  db.exec('BEGIN')
  for(let i=1;i<=count;i++)add.run(chat,word(i,length))
  db.exec('COMMIT')
 }finally{db.close()}
 if(historicSummary)await c('saveSummary',{chat,summary:historicSummary})
 const state=()=>c('state',{scope:'standalone',chat})
 const idle=async()=>{for(let i=0;i<1500;i++){const s=await state();if(!s.messages.some(x=>x.role==='pending'))return s;await wait(5)}throw Error('timeout')}
 return {c,root,chat,bodies,summaries,calls,state,idle,ask:(text='CURRENT-TURN')=>c('ask',{chat,agent:'api-auto',text})}
}

test('segments are sized for the summary model and cover every old message exactly once',{timeout:10000},async t=>{
 const waiting=Promise.withResolvers(),release=Promise.withResolvers()
 t.after(()=>release.resolve())
 const f=await app(t,{count:60,length:550,window:32000,summaryReport:8800,historicSummary:'existing fact',
  summaryResponse:async(_body,i)=>{
   if(i===1){waiting.resolve();await release.promise}
   return answer('## Goal\n- existing fact\n- summary '+i)
  }})
 await f.ask()
 await waiting.promise
 const busy=await f.state()
 assert.equal(busy.context.view.compacting,true)
 assert.equal(busy.context.view.compactedAt,busy.summary.updated)
 release.resolve()
 const state=await f.idle()
 assert.ok(f.summaries.length>=3)
 const seen=[]
 for(const [i,b] of f.summaries.entries()){
  assert.equal(b.model,'fixture-pro')
  assert.ok(bodyCost(b.messages)+b.max_tokens+128<=8800)
  const p=b.messages[1].content
  assert.match(p,/existing fact/)
  if(i)assert.match(p,new RegExp('summary '+i+'\\b'))
  assert.doesNotMatch(p,/CURRENT-TURN/)
  const source=p.split(SUMMARY_MARKERS.messagesBegin)[1].split(SUMMARY_MARKERS.messagesEnd)[0]
  seen.push(...Array.from(source.matchAll(/\[#(\d+)\][^\n]*\nRECORD-(\d+) /g),m=>{assert.equal(m[1],m[2]);return Number(m[1])}))
 }
 assert.deepEqual(seen,Array.from({length:state.summary.covered},(_,i)=>i+1))
 assert.equal(state.context.view.compacting,false)
 assert.equal(state.context.view.compactedAt,state.summary.updated)
 assert.equal(f.bodies.length,1)
 const sent=f.bodies[0].messages
 assert.doesNotMatch(sent[0].content,/existing fact/)
 assert.match(sent[1].content,/existing fact/)
 assert.match(sent.at(-1).content,/\n\nCURRENT-TURN$/)
 assert.deepEqual(sent.slice(1,-1).map((m,i)=>i?m.content:m.content.split('\n\n---\n\n').at(-1)).filter(x=>!x.startsWith('Summary of')),Array.from({length:60-state.summary.covered},(_,i)=>word(state.summary.covered+i+1,550)))
 assert.ok(sent.some(m=>m.content===word(60,550)))
 assert.equal(f.bodies[0].model,'fixture-mini')
 assert.ok(bodyCost(sent)<=32000*0.6)
})

for(const mode of ['failure','disabled','edited','truncated']){
 test('the turn finishes safely with compaction state: '+mode,async t=>{
  let f
  f=await app(t,{count:18,window:8000,autoCompact:mode!=='disabled',summaryResponse:async()=>{
   if(mode==='failure')throw Error('fixture error')
   if(mode==='truncated')return Response.json({choices:[{finish_reason:'length',message:{content:'incomplete'}}]})
   await f.c('saveSummary',{chat:f.chat,summary:'manual edit'})
   return answer('automatic draft')
  }})
  await f.ask()
  const state=await f.idle()
  assert.equal(state.messages.at(-1).body,'finished')
  assert.equal(state.summary?.summary,mode==='edited'?'manual edit':undefined)
  assert.equal(f.summaries.length,mode==='disabled'?0:1)
  assert.equal(state.messages.filter(m=>m.body.startsWith('RECORD-')).length,18)
  assert.match(f.bodies[0].messages.at(-1).content,/\n\nCURRENT-TURN$/)
 })
}

test('learned overflow summarizes and retries on the same model',async t=>{
 const f=await app(t,{count:32,report:null,respond:(_body,n)=>n===1?rejected():answer()})
 await f.ask()
 const state=await f.idle()
 assert.equal(state.messages.at(-1).body,'finished')
 assert.equal(state.context.view.window,8000)
 assert.equal(state.context.view.windowSource,'learned')
 assert.equal(f.bodies.length,2)
 assert.ok(f.summaries.length>0)
 assert.equal(f.calls[0],f.bodies[0])
 assert.equal(f.calls.at(-1),f.bodies[1])
 assert.ok(state.summary.covered>0)
 assert.equal(f.bodies[0].messages.length,34)
 assert.ok(f.bodies[1].messages.slice(1).some(m=>/Summary of earlier conversation/.test(m.content)))
 assert.match(f.bodies[1].messages.at(-1).content,/\n\nCURRENT-TURN$/)
})

test('a second rejection ends the turn and still learns the latest explicit window',async t=>{
 const f=await app(t,{count:28,report:null,respond:(_body,n)=>rejected(n===1?10000:9000)})
 await f.ask()
 const state=await f.idle()
 assert.equal(state.messages.at(-1).role,'error')
 assert.equal(state.context.view.window,9000)
 assert.equal(f.bodies.length,2)
})

test('a stream that already emitted text is never retried',async t=>{
 const event=x=>'data: '+JSON.stringify(x)+'\n\n'
 const f=await app(t,{count:20,report:null,respond:()=>new Response(
  event({choices:[{delta:{content:'partial'}}]})+event({error:{code:'context_length_exceeded',max_context_length:9000}}),
  {headers:{'content-type':'text/event-stream'}})})
 await f.ask()
 const state=await f.idle()
 assert.equal(state.messages.at(-1).role,'error')
 assert.equal(state.context.view.window,9000)
 assert.equal(f.bodies.length,1)
 assert.equal(f.summaries.length,0)
})

test('overflow after a side-effecting tool cannot replay it',async t=>{
 const tool={id:'t1',type:'function',function:{name:'todo_write',arguments:JSON.stringify({items:[{title:'only once',status:'pending'}]})}}
 const f=await app(t,{working:true,report:null,respond:(_body,n)=>n===1?Response.json({choices:[{message:{tool_calls:[tool]}}]}):rejected()})
 await f.ask('Implement an example with a task list for this project')
 const state=await f.idle()
 assert.equal(state.messages.at(-1).role,'error')
 assert.equal(f.bodies.length,2)
 assert.equal(f.summaries.length,0)
 assert.ok(f.bodies[1].messages.some(m=>m.role==='tool'&&m.tool_call_id==='t1'&&!m.content.startsWith('Tool failed')))
 const {runs}=await f.c('chatRuns',{chat:f.chat})
 const {events}=await f.c('chatRuns',{chat:f.chat,run:runs.at(-1).id})
 assert.equal(events.filter(e=>e.type==='tool_started'&&e.data.name==='todo_write').length,1)
})

test('state parts use the last sent system and tool costs with model calibration',async t=>{
 const f=await app(t,{working:true,respond:()=>Response.json({
  choices:[{message:{content:'finished'}}],usage:{prompt_tokens:100000,completion_tokens:5}
 })})
 await f.ask('Please work on the project files')
 const state=await f.idle()
 const view=state.context.view,body=f.bodies.at(-1),parts=Object.fromEntries(view.parts.map(p=>[p.key,p.tokens]))
 assert.ok(body.tools?.length)
 assert.equal(parts.system,3*estimateTokens(body.messages[0].content)+4)
 assert.equal(parts.tools,3*estimateTokens(JSON.stringify(body.tools)))
 assert.equal(view.used,Object.values(parts).reduce((sum,v)=>sum+v,0))
 assert.equal(state.context.status.used,view.used)
})

test('state retains 5000 messages and the large-window turn sends the full history',async t=>{
 const f=await app(t,{window:800000,count:5000,length:8})
 const state=await f.state()
 assert.equal(state.context.view.limit,400000)
 assert.equal(state.context.messages.length,5000)
 const samples=[]
 for(let i=0;i<10;i++){
  const before=performance.now()
  await f.state()
  samples.push(performance.now()-before)
 }
 t.diagnostic('5000-message state median: '+samples.sort((a,b)=>a-b)[5].toFixed(1)+' ms')
 await f.ask()
 const after=await f.idle()
 assert.equal(after.messages.at(-1).body,'finished')
 assert.equal(f.bodies[0].messages.length,5002)
 assert.equal(f.summaries.length,0)
})

test('a long conversation can still take many tool steps before it has to wrap up',async t=>{
 const step=n=>({id:'t'+n,type:'function',function:{name:'todo_write',arguments:JSON.stringify({items:[{title:'step '+n,status:'pending'}]})}})
 const f=await app(t,{working:true,window:400000,count:300,length:800,respond:(_body,n)=>Response.json({choices:[{message:n<=6?{tool_calls:[step(n)]}:{content:'finished'}}]})})
 await f.ask('Implement an example with a task list for this project')
 const state=await f.idle(30000)
 assert.equal(state.messages.at(-1).body,'finished')
 assert.equal(f.bodies.length,7);assert.ok(f.bodies.slice(0,6).every(b=>b.tools?.length),'no step was forced to close early')
 assert.ok(estimateTokens(JSON.stringify(f.bodies[0].messages))>150000,'the history really is long')
})

test('a run with a very long history is not cut off by a step count, and still closes when nothing new turns up',async t=>{
 const step=n=>({id:'t'+n,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'f'+n+'.txt'})}})
 const f=await app(t,{working:true,window:400000,autoCompact:false,count:400,length:850,respond:(body,n)=>Response.json({choices:[{message:body.tools?.length?{tool_calls:[step(n)]}:{content:'closing answer'}}]})})
 for(let i=1;i<=40;i++)writeFileSync(join(f.root,'work','f'+i+'.txt'),'file '+i+' '+String(i).repeat(50))
 await f.c('setWebSearch',{on:false});await f.ask('Read the files in this project one by one')
 const state=await f.idle(),{runs}=await f.c('chatRuns',{chat:f.chat})
 assert.match(state.messages.at(-1).body,/closing answer/)
 assert.equal(runs[0].reason,'no_progress');assert.ok(runs[0].steps>40,String(runs[0].steps))
 assert.ok(estimateTokens(JSON.stringify(f.bodies[0].messages))>300000)
})

test('canceling an in-progress summary settles the run without advancing coverage',{timeout:10000},async t=>{
 const entered=Promise.withResolvers()
 const f=await app(t,{count:18,window:8000,summaryResponse:(_body,_n,signal)=>new Promise((resolve,reject)=>{
  entered.resolve()
  signal.addEventListener('abort',()=>reject(signal.reason),{once:true})
 })})
 await f.ask()
 await entered.promise
 await f.c('stopTurn',{chat:f.chat})
 const state=await f.idle()
 const {runs}=await f.c('chatRuns',{chat:f.chat})
 assert.equal(runs[0].status,'canceled')
 assert.equal(state.summary,null)
 assert.equal(state.context.view.compacting,false)
 assert.equal(f.bodies.length,0)
})
