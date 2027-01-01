import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {OPEN_LIMITS,runLoop} from './run.mjs'
import {eventJson} from './events.mjs'
import {createProgressGuard} from './contracts.mjs'
import {createReadTools} from './tools.mjs'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:typeof args==='string'?args:JSON.stringify(args)}})
const says=content=>({message:{content},usage:{prompt_tokens:5,completion_tokens:1}}),wants=(...calls)=>({message:{content:null,tool_calls:calls},usage:{prompt_tokens:5,completion_tokens:1}})
function rig(replies,run=async(name,args)=>({ok:true,code:'',text:name+':'+JSON.stringify(args),source:[args.path??name]})){
 const seen=[],events=[],ran=[]
 return {seen,events,ran,go:(o={})=>runLoop({turn:async(m,tools,{signal})=>{seen.push({messages:structuredClone(m),tools:tools.length});const r=replies[Math.min(seen.length-1,replies.length-1)];if(r instanceof Error)throw r;return typeof r==='function'?r(signal):r},
  tools:{specs:[{name:'read_file',description:'d',parameters:{type:'object'}}],run:async(n,a,c)=>{ran.push([n,a]);return run(n,a,c)}},messages:[{role:'system',content:'s'},{role:'user',content:'q'}],emit:(type,data)=>events.push([type,data]),...o})}
}
test('tool calls run in order, results are paired, and the intent is recorded before execution',async()=>{
 const r=rig([wants(call('a','read_file',{path:'x'}),call('b','read_file',{path:'y'})),says('done')]),out=await r.go()
 assert.deepEqual([out.status,out.text,out.steps,out.sources],['completed','done',2,['x','y']]);assert.deepEqual(out.usage,{input:10,output:2})
 const tail=r.seen[1].messages.slice(2);assert.deepEqual(tail.map(m=>m.role),['assistant','tool','tool']);assert.deepEqual(tail.slice(1).map(m=>m.tool_call_id),['a','b'])
 assert.deepEqual(r.events.map(e=>e[0]),['model_waiting','tool_started','tool_result','tool_started','tool_result','model_waiting'])
})
test('bad JSON, duplicate ids and unknown tools each get one paired failure and never run as something else',async()=>{
 const r=rig([wants(call('a','read_file','{bad'),call('a','read_file',{path:'y'}),call('c','rm',{path:'z'})),says('ok')],async n=>n==='rm'?{ok:false,code:'unknown_tool',text:''}:{ok:true,code:'',text:'t',source:[]})
 await r.go();assert.deepEqual(r.ran,[],'an unknown tool is rejected, not started');assert.deepEqual(r.events.filter(e=>e[0].startsWith('tool_')).map(e=>[e[0],e[1].code]),[['tool_rejected','bad_json'],['tool_rejected','duplicate_id'],['tool_rejected','unknown_tool']])
 const m=r.seen[1].messages.slice(2),ids=m[0].tool_calls.map(c=>c.id);assert.equal(new Set(ids).size,3);assert.deepEqual(m.slice(1).map(x=>x.tool_call_id),ids);assert.match(m[1].content,/bad_json/);assert.match(m[2].content,/duplicate_id/)
})
test('limits and repeated failures end with one tool-free answer instead of an endless loop',async()=>{
 const loop=rig([wants(call('1','read_file',{path:'p1'})),wants(call('2','read_file',{path:'p2'})),says('partial')]),limited=await loop.go({limits:{maxSteps:2}})
 assert.deepEqual([limited.status,limited.reason,limited.text,limited.steps],['completed','steps','partial',2]);assert.equal(loop.seen.at(-1).tools,0)
 const same=rig([wants(call('1','read_file',{path:'q'})),wants(call('2','read_file',{path:'q'})),says('gave up')],async()=>({ok:false,code:'not_found',text:''})),stuck=await same.go();assert.deepEqual([stuck.reason,stuck.text,same.ran.length],['no_progress','gave up',2])
})
test('an empty reply is retried once; provider errors are classified; cancel stops before the next step',async()=>{
 assert.equal((await rig([says(''),says('late')]).go()).text,'late');assert.equal((await rig([says('')]).go()).reason,'invalid_response')
 assert.equal((await rig([Object.assign(Error('HTTP 429'),{status:429})]).go()).reason,'rate_limit')
 const c=new AbortController(),r=rig([wants(call('1','read_file',{path:'a'}),call('2','read_file',{path:'b'}))],async()=>{c.abort();return {ok:true,code:'',text:'',source:[]}}),out=await r.go({signal:c.signal});assert.equal(out.status,'canceled');assert.equal(r.ran.length,1)
})

// ---- 真实服务与存储，只替换网络 ----
async function app(t,reply,{model='gpt-test',...options}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-harness-')),dir=join(root,'docs');mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'第一行\n/api/users 返回 42\n');writeFileSync(join(dir,'.env'),'KEY=1')
 const bodies=[];const fetch=async(url,req)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:model,...(/^plain/.test(model)?{capabilities:{tools:false}}:{})}]})};const body=JSON.parse(req.body);bodies.push(body);const r=await reply(body,bodies.length,req);return r.status?{ok:false,status:r.status,headers:new Headers(r.headers||{}),json:async()=>({error:{message:r.error??'',code:r.code}})}:{ok:true,status:200,json:async()=>({choices:[{message:r.message}],usage:{prompt_tokens:9,completion_tokens:3}})}}
 const file=join(root,'t.sqlite'),make=()=>service(undefined,file,{botAuto:false,secrets:memoryBox(),fetch,webSearch:async()=>({results:[{title:'T',url:'https://example.com/',snippet:'S'}]}),...options});let api=make(),closed=false
 t.after(async()=>{if(!closed)await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a});await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const state=chat=>c('state',{scope:'standalone',chat}),done=async chat=>{for(let i=0;i<6000;i++){const s=await state(chat);if(!s.messages.some(m=>m.role==='pending'))return s;await wait(5)}throw Error('timeout')}
 return {c,dir,bodies,done,state,file,root,close:async()=>{closed=true;await api.close()}}
}
const reading=body=>{const last=body.messages.at(-1);return last.role==='tool'?{message:{content:'答案是 42（a.txt:2）'}}:{message:{content:null,tool_calls:[call('t1','read_file',{path:'a.txt'})]}}}
test('an ordinary chat and a Bot use the same loop, read the chosen folder and record sources',async t=>{
 const f=await app(t,reading),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'a.txt 里返回多少？'});const s=await f.done(chat);assert.match(s.messages.at(-1).body,/42/)
 assert.match(f.bodies[1].messages.at(-1).content,/\/api\/users 返回 42/,'slash-prefixed code is not mistaken for a private path');assert.equal(JSON.stringify(f.bodies).includes(f.root.replaceAll('\\','\\\\')),false,'the absolute folder is never sent')
 const {runs}=await f.c('chatRuns',{chat});assert.deepEqual([runs[0].status,runs[0].steps,runs[0].sources,runs[0].message],['completed',1,['a.txt'],s.messages.at(-1).id])
 const {events}=await f.c('chatRuns',{chat,run:runs[0].id});assert.deepEqual(events.map(e=>e.type),['accepted','context_refs','model_waiting','tool_started','tool_result','model_waiting']);assert.equal(JSON.stringify(events).includes('第一行'),false,'file content is not copied into the log')
 const bot=(await f.c('botCreate',{name:'B',model:'api-auto',workdir:f.dir,allow:true})).id;await f.c('botTask',{bot,brief:'看 a.txt'});await f.done(bot)
 for(let i=0;i<6000&&!(await f.c('chatRuns',{chat:bot})).runs[0]?.ended;i++)await wait(5)
 assert.deepEqual((await f.c('chatRuns',{chat:bot})).runs.map(r=>[r.origin,r.status,r.sources]),[['bot','completed',['a.txt']]])
})
test('without permission there are no project file tools; a model that cannot call tools says so',async t=>{
 // 有没有能派活的 Agent 由测试给定，不看这台机器装了什么。
 const names=async members=>{const f=await app(t,()=>({message:{content:'ok'}}),{members:()=>members}),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir});await f.c('setWebSearch',{on:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});await f.done(chat);return f.bodies[0].tools.map(x=>x.function.name)}
 const alone=await names({});for(const n of ['web_search','open_page','delegate_tasks','show_page'])assert.ok(alone.includes(n),n);for(const n of ['read_file','write_file','more_tools'])assert.ok(!alone.includes(n),n)
 assert.deepEqual(await names({helper:{kind:'codex',short:'Helper'}}),alone)
 const g=await app(t,()=>({message:{content:'ok'}}),{model:'plain-model'}),chat2=await g.c('newStandalone');await g.c('ask',{project:null,chat:chat2,agent:'api-auto',text:'hi'});await g.done(chat2);assert.equal(g.bodies.length,0);assert.match((await g.state(chat2)).messages.at(-1).body,/不支持工具调用/)
})
test('repeated call ids cannot hang the loop',async()=>{
 const r=rig([wants(call('a','read_file',{path:'1'}),call('a_2','read_file',{path:'2'}),call('a','read_file',{path:'3'})),says('ok')]);assert.equal((await r.go()).text,'ok');assert.equal(new Set(r.seen[1].messages[2].tool_calls.map(c=>c.id)).size,3)
})
test('withdrawing permission mid-run stops further reads; web search is on until the user turns it off',async t=>{
 let f;f=await app(t,async(b,n)=>{if(n===1)return {message:{content:null,tool_calls:[call('1','read_file',{path:'a.txt'})]}};if(n===2){await f.c('revokeDir',{project:null,chat});return {message:{content:null,tool_calls:[call('2','read_file',{path:'a.txt',start:1})]}}}return {message:{content:'done'}}})
 const chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat)
 assert.equal(f.bodies[2].messages.at(-1).content,'Tool failed: revoked');assert.equal(f.bodies[0].tools.some(x=>x.function.name==='web_search'),true)
 const g=await app(t,()=>({message:{content:'ok'}})),plain=await g.c('newStandalone');await g.c('setWebSearch',{on:false});await g.c('ask',{project:null,chat:plain,agent:'api-auto',text:'x'});await g.done(plain);assert.ok(!g.bodies[0].tools.some(x=>['web_search','open_page','read_file'].includes(x.function.name)),'no folder and no web: those tools are gone')
})
test('a deliberate refusal survives editing the Bot; an unrelated 400 does not disable tools; stop also covers a model that has not answered yet',async t=>{
 const f=await app(t,b=>({status:400,error:'content policy'})),bot=(await f.c('botCreate',{name:'B',model:'api-auto',workdir:f.dir,allow:true})).id
 await f.c('decideDir',{project:null,chat:bot,allow:false,path:f.dir});await f.c('botUpdate',{id:bot,name:'C',allow:true});assert.equal((await f.state(bot)).thread.access.decision,'deny')
 const chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat)}assert.equal(f.bodies.every(b=>b.tools),true)
 let release;const g=await app(t,()=>new Promise(r=>{release=()=>r({message:{content:'late'}})}),{}),c2=await g.c('newStandalone');await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'x'});for(let i=0;i<6000&&!release;i++)await wait(5);await g.c('stopTurn',{chat:c2});release();assert.equal((await g.done(c2)).messages.at(-1).body,'已停止。')
})
test('a provider that rejects tools ends with the reason, is remembered, and is never asked to chat without tools',async t=>{
 const f=await app(t,()=>({status:400,error:'tools is not supported'})),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
 for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});assert.match((await f.done(chat)).messages.at(-1).body,/不支持工具调用/)}
 assert.deepEqual(f.bodies.map(b=>!!b.tools),[true])
})
test('a provider that only rejects tool_choice keeps its tools; a bad tool schema does not brand the model',async t=>{
 const f=await app(t,b=>b.tool_choice?{status:400,error:"tool_choice 'auto' is not supported"}:{message:{content:'ok'}}),chat=await f.c('newStandalone');await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'})
 assert.equal((await f.done(chat)).messages.at(-1).body,'ok');assert.equal(f.bodies.at(-1).tools.length,f.bodies[0].tools.length)
 const g=await app(t,()=>({status:400,error:'tools[3].function.parameters: unsupported keyword'})),c2=await g.c('newStandalone');await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'hi'});await g.done(c2)
 assert.equal((await g.c('modelInfo')).models[0].tools,true)
})
test('stop ends the run, drops the late reply and leaves the chat usable; injected text cannot widen access',async t=>{
 let release;const f=await app(t,(b,n)=>n===1?new Promise(r=>{release=()=>r({message:{content:'late'}})}):{message:{content:'next'}}),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});for(let i=0;i<6000&&!release;i++)await wait(5)
 assert.equal((await f.c('stopTurn',{chat})).stopped,true);release();const s=await f.done(chat);assert.deepEqual([s.messages.at(-1).role,s.messages.at(-1).body],['error','已停止。']);assert.equal((await f.c('chatRuns',{chat})).runs[0].status,'canceled')
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'again'});assert.equal((await f.done(chat)).messages.at(-1).body,'next')
 const g=await app(t,(b,n)=>n===1?{message:{content:null,tool_calls:[call('1','read_file',{path:'../t.sqlite'}),call('2','read_file',{path:'.env'})]}}:{message:{content:'blocked'}}),c2=await g.c('newStandalone');await g.c('setWorkdir',{project:null,chat:c2,path:g.dir,allow:true});await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'x'});await g.done(c2)
 assert.deepEqual(g.bodies[1].messages.slice(-2).map(m=>m.content),['Tool failed: outside_root','Tool failed: sensitive'])
})
test('closing during a run records an interruption; a restart does not resend it',async t=>{
 const f=await app(t,()=>new Promise(()=>{})),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});for(let i=0;i<6000&&!f.bodies.length;i++)await wait(5);await f.close()
 const next=service(undefined,f.file,{botAuto:false,secrets:memoryBox(),fetch:async()=>assert.fail('must not resend')});try{const r=await next.handle({op:'chatRuns',chat});assert.deepEqual([r.active,r.runs[0].status],[null,'interrupted'])}finally{await next.close()}
})
test('used-up quota is explained with a recovery date, bypassed when another connection works, and never shown raw',async t=>{
 const f=await app(t,(b,n,req)=>req.headers.Authorization==='Bearer k'?{status:429,code:'insufficient_quota',error:'secret plan text',headers:{'retry-after':String(10*86400)}}:{message:{content:'from second'}}),chat=await f.c('newStandalone'),at=new Date(Date.now()+10*86400000)
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});const m=(await f.done(chat)).messages.at(-1);assert.equal(m.role,'error');assert.equal(m.body,'模型服务额度已用完，预计 '+(at.getMonth()+1)+' 月 '+at.getDate()+' 日恢复。请换用本机助手，或连接其他模型服务。')
 await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k2'});for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'again'});assert.equal((await f.done(chat)).messages.at(-1).body,'from second')}
 const g=await app(t,()=>({status:429,error:'slow down'})),c2=await g.c('newStandalone');await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'hi'});assert.equal((await g.done(c2)).messages.at(-1).body,'模型服务请求过于频繁，请稍后再试。')
})

// ---- 联网撤销：四个时点 ----
const webCall=(id,query='q')=>call(id,'web_search',{query}),toolRows=async(f,chat)=>{const {runs}=await f.c('chatRuns',{chat});return (await f.c('chatRuns',{chat,run:runs[0].id})).events.filter(e=>e.type==='tool_result').map(e=>[e.data.code,e.data.egress??null])}
test('turning web search off stops the next query at every point, and never claims a sent query was recalled',async t=>{
 // 模型已请求、尚未执行；以及同一轮里排队的第二个查询
 let f,hits=0;f=await app(t,async(b,n)=>{if(n===1){await f.c('setWebSearch',{on:false});return {message:{content:null,tool_calls:[webCall('1'),webCall('2')]}}}return {message:{content:'done'}}},{webSearch:async()=>{hits++;return {results:[]}}})
 let chat=await f.c('newStandalone');await f.c('setWebSearch',{on:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat)
 assert.equal(hits,0);assert.deepEqual(await toolRows(f,chat),[['revoked_before_send','none'],['revoked_before_send','none']]);assert.equal((f.bodies[1].tools??[]).some(x=>x.function.name==='web_search'),false,'the tool is no longer offered')
 // 正在请求：立即放弃等待并丢弃结果；排队的那个不再发出
 let g,sent=0,aborted=false;g=await app(t,(b,n)=>({message:n===1?{content:null,tool_calls:[webCall('1'),webCall('2')]}:{content:'done'}}),{webSearch:(q,{signal})=>{sent++;signal.addEventListener('abort',()=>{aborted=true});setTimeout(()=>g.c('setWebSearch',{on:false}),5);return new Promise(()=>{})}})
 chat=await g.c('newStandalone');await g.c('setWebSearch',{on:true});await g.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await g.done(chat)
 assert.deepEqual([sent,aborted],[1,true]);assert.deepEqual(await toolRows(g,chat),[['revoked_after_send','sent'],['revoked_before_send','none']]);assert.match(g.bodies[1].messages.at(-2).content,/revoked_after_send/)
 // 结果已返回、尚未交给模型
 let on=true;const late=createReadTools({search:async()=>{on=false;return {results:[{title:'SECRET',url:'https://e.com/',snippet:''}]}},webAllowed:()=>on}),r=await late.run('web_search',{query:'q'});assert.deepEqual([r.ok,r.code,r.text],[false,'revoked_after_send',''])
})
// ---- 总时限与用量 ----
const slow=()=>new Promise(()=>{}),lim=o=>({maxMs:450,closeMs:300,...o})
test('the deadline ends a call that never returns, keeps time for one closing answer, and drops late replies',async()=>{
 const t0=Date.now(),stuck=await rig([slow]).go({limits:lim()});assert.deepEqual([stuck.status,stuck.reason,stuck.text],['failed','time','']);assert.ok(Date.now()-t0<3000)
 const saved=rig([slow,says('partial')]),out=await saved.go({limits:lim()});assert.deepEqual([out.status,out.reason,out.text],['completed','time','partial']);assert.equal(saved.seen[1].tools,0);assert.ok(saved.events.some(e=>e[0]==='model_timeout'))
 const tool=rig([wants(call('1','read_file',{path:'a'}),call('2','read_file',{path:'b'})),says('ok')],slow),cut=await tool.go({limits:lim()});assert.deepEqual([cut.reason,cut.text,tool.ran.length],['time','ok',1]);assert.deepEqual(tool.seen[1].messages.filter(m=>m.role==='tool').map(m=>m.content),['Tool failed: timeout','Tool failed: not_run'])
 // 时钟在等待中越过总时限：迟到的回答不算完成
 let clock=0;const r=await runLoop({turn:async()=>{clock=1000;return says('late')},tools:{specs:[],run:async()=>{}},messages:[],limits:{maxMs:5},now:()=>clock});assert.deepEqual([r.status,r.reason],['failed','time'])
 const c=new AbortController(),stop=rig([slow]);setTimeout(()=>c.abort(),5);assert.equal((await stop.go({signal:c.signal})).status,'canceled');assert.equal(stop.seen.length,1)
})
test('a timer that fires a moment early still counts as the end of the run',async()=>{
 // 时钟永远比总时限慢一点：到点的是计时器，不是时钟。
 const t0=Date.now(),now=()=>Math.min(Date.now(),t0+149)
 const model=rig([slow,says('partial')]),a=await model.go({now,limits:lim()});assert.deepEqual([a.reason,a.text,model.seen.length],['time','partial',2])
 const tool=rig([wants(call('1','read_file',{path:'a'}),call('2','read_file',{path:'b'})),says('ok')],slow),b=await tool.go({now:()=>Math.min(Date.now(),t0+149),limits:lim()});assert.deepEqual([b.reason,tool.ran.length],['time',1])
})
test('tokens are reserved before each request, settled on real usage, and estimated when the provider gives none',async()=>{
 const cost=()=>({input:100,output:50}),more=n=>({message:wants(call(String(n),'read_file',{path:'p'+n})).message,usage:{prompt_tokens:100,completion_tokens:50}})
 const r=rig([more(1),more(2),more(3),says('end')]),out=await r.go({cost,limits:{maxTokens:600}});assert.deepEqual([out.reason,out.text,r.seen.length],['tokens','end',4]);assert.ok(out.usage.input+out.usage.output<=600);assert.equal(out.usage.estimated,undefined)
 const none=rig([says('x')]);assert.deepEqual([(await none.go({cost,limits:{maxTokens:100}})).reason,none.seen.length],['tokens',0],'nothing is sent when even the answer cannot fit')
 for(const usage of [undefined,{prompt_tokens:-5,completion_tokens:1},{prompt_tokens:'9',completion_tokens:1},{prompt_tokens:NaN}]){const u=(await rig([{message:{content:'a'},usage}]).go({cost})).usage;assert.equal(u.estimated,true);assert.equal(u.input,100)}
})
test('a real run stores its deadline and budget, and a silent provider ends with a clear message',async t=>{
 const f=await app(t,()=>new Promise(()=>{}),{runLimits:{maxMs:3000,closeMs:1500}}),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'})
 const m=(await f.done(chat)).messages.at(-1);assert.match(m.body,/时间上限/);const {runs:[run]}=await f.c('chatRuns',{chat});assert.deepEqual([run.status,run.reason,run.deadline-run.started,run.budget.maxTokens,run.usage.estimated],['failed','time',3000,300000,true]);assert.equal(f.bodies.length,2)
})
test('a refusal of tools ends the turn at once; a tiny budget sends nothing',async t=>{
 const start=async(reply,options)=>{const f=await app(t,reply,options),chat=await f.c('newStandalone');await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat);return {f,run:(await f.c('chatRuns',{chat})).runs[0]}}
 const a=await start(()=>({status:400,error:'tools is not supported'}),{runLimits:{maxMs:3000,closeMs:500}});assert.deepEqual([a.run.status,a.f.bodies.length],['failed',1])
 const c=await start(()=>({message:{content:'ok'}}),{runLimits:{maxTokens:10}});assert.deepEqual([c.run.reason,c.f.bodies.length],['tokens',0])
})
test('an automatic continuation of an API Bot is unattended: no web search is offered',async t=>{
 const f=await app(t,(b,n)=>({message:{content:'x\n```pharness-review\n'+JSON.stringify({verdict:n===1?'progress':'done',evidence:['x'],next:{title:'N',brief:'go'}})+'\n```'}})),bot=(await f.c('botCreate',{name:'B',model:'api-auto',workdir:f.dir,allow:true})).id
 await f.c('setWebSearch',{on:true});await f.c('botRulesUpdate',{bot,rules:{'run.continue':'allow'}});const {item}=await f.c('botItemCreate',{bot,title:'G',done_means:'x',checks:[{type:'path_exists',path:'a.txt'}]});await f.c('botItemRun',{id:item.id})
 for(let i=0;i<6000&&f.bodies.length<2;i++)await wait(5);assert.deepEqual(f.bodies.map(b=>b.tools.some(x=>x.function.name==='web_search')),[true,false])
})


// 进展判定：内容或证据版本变了就是新的尝试；内容与版本都没变照旧有界停止。
test('the progress guard counts a repeated call only while nothing new came back',()=>{
 const g=createProgressGuard()
 // 同一路径读三次，每次内容都不同：不是原地打转。
 assert.equal(g.note('read_file',{path:'a.txt'},true,'',{digest:'d1',version:'v1'}),'')
 assert.equal(g.note('read_file',{path:'a.txt'},true,'',{digest:'d2',version:'v1'}),'')
 assert.equal(g.note('read_file',{path:'a.txt'},true,'',{digest:'d3',version:'v1'}),'')
 // 同样的内容再来第三次：停。
 const h=createProgressGuard()
 assert.equal(h.note('read_file',{path:'a.txt'},true,'',{digest:'d1',version:'v1'}),'')
 assert.equal(h.note('read_file',{path:'a.txt'},true,'',{digest:'d1',version:'v1'}),'')
 assert.equal(h.note('read_file',{path:'a.txt'},true,'',{digest:'d1',version:'v1'}),'no_progress')
 // 改动版本变了（修完再测）：重新计数。
 const k=createProgressGuard()
 assert.equal(k.note('run_command',{command:['node','--test']},true,'',{digest:'ok',version:'v1'}),'')
 assert.equal(k.note('run_command',{command:['node','--test']},true,'',{digest:'ok',version:'v1'}),'')
 assert.equal(k.note('run_command',{command:['node','--test']},true,'',{digest:'ok',version:'v2'}),'')
 // 不传证据时行为与从前一致：第三次同样成功即停。
 const old=createProgressGuard()
 assert.equal(old.note('read_file',{path:'a.txt'},true,''),'')
 assert.equal(old.note('read_file',{path:'a.txt'},true,''),'')
 assert.equal(old.note('read_file',{path:'a.txt'},true,''),'no_progress')
})

test('the progress guard still stops repeated failures, and lets a new version try again',()=>{
 const g=createProgressGuard()
 assert.equal(g.note('run_command',{command:['node','--test']},false,'command_failed',{digest:'f1',version:'v1'}),'')
 assert.equal(g.note('run_command',{command:['node','--test']},false,'command_failed',{digest:'f1',version:'v1'}),'no_progress')
 // 改过之后同样的失败是新的一次尝试。
 const h=createProgressGuard()
 assert.equal(h.note('run_command',{command:['node','--test']},false,'command_failed',{digest:'f1',version:'v1'}),'')
 assert.equal(h.note('run_command',{command:['node','--test']},false,'command_failed',{digest:'f1',version:'v2'}),'')
 assert.equal(h.note('run_command',{command:['node','--test']},false,'command_failed',{digest:'f1',version:'v2'}),'no_progress')
})

// 局部打转：封锁这条调用、要求换路；换路后有进展照常完成，没有进展才收尾。
const LOOP_BLOCKED='Tool failed: loop_blocked\n[Loop guard: this exact tool call already repeated without progress. Stop retrying it—pivot to a different approach, work on remaining tasks, or state the blocker plainly.]'
const missing=async(n,a)=>a.path==='q'?{ok:false,code:'not_found',text:''}:{ok:true,code:'',text:'found '+a.path,source:[a.path]}
test('a repeated dead end is blocked and the agent is told to pivot; the run then completes on another path',async()=>{
 const r=rig([wants(call('1','read_file',{path:'q'})),wants(call('2','read_file',{path:'q'})),wants(call('3','read_file',{path:'q'})),wants(call('4','read_file',{path:'other'})),says('done')],missing),out=await r.go()
 assert.deepEqual([out.status,out.reason,out.text,out.steps,out.sources],['completed','','done',4,['other']])
 assert.deepEqual(r.ran,[['read_file',{path:'q'}],['read_file',{path:'q'}],['read_file',{path:'other'}]],'the blocked retry never reaches the tool')
 assert.deepEqual(r.events.filter(e=>e[0]==='loop_pivot').map(e=>e[1]),[{name:'read_file',steps:2}])
 assert.deepEqual(r.events.filter(e=>e[0]==='tool_rejected').map(e=>[e[1].id,e[1].code]),[['3','loop_blocked']])
 assert.match(r.seen[2].messages.at(-1).content,/^Tool failed: not_found\n\[Loop guard: repeated call detected without new progress\. Do not retry this same action/)
 assert.equal(r.seen[3].messages.at(-1).content,LOOP_BLOCKED)
 assert.ok(r.seen.every(s=>s.tools===1),'tools stay offered after the pivot')
 // 同样的成功结果连续三次也是原地打转：换路，然后照常完成。
 const same=rig([wants(call('1','read_file',{path:'a'})),wants(call('2','read_file',{path:'a'})),wants(call('3','read_file',{path:'a'})),wants(call('4','read_file',{path:'a'})),wants(call('5','read_file',{path:'b'})),says('ok')],async(n,a)=>({ok:true,code:'',text:'same '+a.path,source:[a.path]})),done=await same.go()
 assert.deepEqual([done.reason,done.text,same.ran.length],['','ok',4]);assert.equal(same.events.filter(e=>e[0]==='loop_pivot').length,1)
})
test('an agent that ignores the pivot still ends boundedly with no_progress',async()=>{
 const loop=rig([wants(call('1','read_file',{path:'q'})),wants(call('2','read_file',{path:'q'})),wants(call('3','read_file',{path:'q'})),wants(call('4','read_file',{path:'q'})),says('stuck')],missing),out=await loop.go()
 assert.deepEqual([out.status,out.reason,out.text,out.steps,loop.ran.length],['completed','no_progress','stuck',4,2])
 assert.equal(loop.seen.at(-1).tools,0,'the closing request offers no tools');assert.match(loop.seen.at(-1).messages.at(-1).content,/repeated without progress/)
 assert.deepEqual(loop.events.filter(e=>e[0]==='tool_rejected').map(e=>e[1].code),['loop_blocked','loop_blocked'])
 // 换路后在另一条路上又原地打转：不再换路，直接收尾。
 const again=rig([wants(call('1','read_file',{path:'q'})),wants(call('2','read_file',{path:'q'})),wants(call('3','read_file',{path:'z'})),wants(call('4','read_file',{path:'z'})),says('end')],async()=>({ok:false,code:'not_found',text:''})),end=await again.go()
 assert.deepEqual([end.reason,end.text,again.ran.length,again.seen.length],['no_progress','end',4,5]);assert.equal(again.events.filter(e=>e[0]==='loop_pivot').length,1)
 // 一直原地打转的模型（从不作答）也有界结束。
 const forever=rig([wants(call('1','read_file',{path:'q'}))],missing),stop=await forever.go()
 assert.deepEqual([stop.status,stop.reason,forever.ran.length],['failed','invalid_response',2]);assert.ok(forever.seen.length<=6)
 // 剩余步数不够换路：照旧直接收尾。
 const tight=rig([wants(call('1','read_file',{path:'q'})),wants(call('2','read_file',{path:'q'})),says('short')],missing),cut=await tight.go({limits:{maxSteps:3}})
 assert.deepEqual([cut.reason,tight.seen.at(-1).tools],['no_progress',0]);assert.equal(tight.events.some(e=>e[0]==='loop_pivot'),false)
})
test('a blocked check is allowed again once another tool changes the workspace',async()=>{
 let version=0;const ran=[],events=[],seen=[]
 const replies=[wants(call('1','run_check',{})),wants(call('2','run_check',{})),wants(call('3','run_check',{})),wants(call('4','edit_file',{path:'a'})),wants(call('5','run_check',{})),says('fixed')]
 const out=await runLoop({turn:async(m,t)=>{seen.push(t.length);return replies[seen.length-1]},
  tools:{specs:['run_check','edit_file'].map(name=>({name,description:'d',parameters:{type:'object'}})),evidenceVersion:()=>'v'+version,
   run:async n=>{ran.push(n);if(n==='edit_file'){version++;return {ok:true,code:'',text:'edited',source:['a']}}return version?{ok:true,code:'',text:'pass'}:{ok:false,code:'check_failed',text:'1 failing'}}},
  messages:[{role:'user',content:'q'}],emit:(type,data)=>events.push([type,data])})
 assert.deepEqual([out.status,out.reason,out.text],['completed','','fixed'])
 assert.deepEqual(ran,['run_check','run_check','edit_file','run_check'])
 assert.deepEqual(events.filter(e=>e[0]==='tool_rejected').map(e=>[e[1].id,e[1].code]),[['3','loop_blocked']])
})
test('search candidates are not sources; only opened pages and read files count',async()=>{
 const replies=[wants(call('a','web_search',{query:'q'}),call('b','open_page',{url:'https://x.test/a'})),says('done')]
 const out=await runLoop({turn:async()=>replies.length?replies.shift():says('done'),
  tools:{specs:[{name:'web_search',description:'d',parameters:{type:'object'}},{name:'open_page',description:'d',parameters:{type:'object'}}],
   run:async n=>n==='web_search'
    ?{ok:true,code:'',text:'rows',source:['https://x.test/a','https://x.test/b'],opened:false}
    :{ok:true,code:'',text:'page',source:['https://x.test/a']}},
  messages:[{role:'system',content:'s'},{role:'user',content:'q'}]})
 assert.equal(out.status,'completed')
 assert.deepEqual(out.sources,['https://x.test/a'])
})

test('the diagnostic callback sees full tool arguments and failure text, while the stored event never keeps them',async()=>{
 const r=rig([wants(call('e1','read_file',{path:'a.txt',old:'private old text',new:'private new text'})),says('done')],async()=>({ok:false,code:'no_match',text:'That text is not in the file. Read it again.'}))
 const seen=[]
 const out=await r.go({onTool:e=>seen.push(e)})
 assert.equal(out.status,'completed')
 const asked=seen.find(e=>e.phase==='call'),answered=seen.find(e=>e.phase==='result')
 assert.equal(asked.name,'read_file');assert.deepEqual(asked.args,{path:'a.txt',old:'private old text',new:'private new text'})
 assert.equal(answered.ok,false);assert.equal(answered.code,'no_match');assert.match(answered.text,/not in the file/)
 // 同一个调用进事件时，内容类参数与失败文本都不入库。
 const stored=r.events.map(([type,data])=>eventJson(type,data)).join('\n')
 assert.doesNotMatch(stored,/private old text|private new text|not in the file/)
 assert.ok(stored.includes('read_file'))
 // 观察者出错不影响运行；不传观察者时行为不变。
 const boom=rig([wants(call('e2','read_file',{path:'b.txt'})),says('still done')])
 assert.equal((await boom.go({onTool:()=>{throw Error('observer failed')}})).text,'still done')
 assert.equal((await rig([says('plain')]).go()).text,'plain')
})

test('asking for run_command without being offered it says the command tool is off, runs nothing and stages nothing',async t=>{
 const f=await app(t,(body,n)=>n===1
  ?{message:{content:null,tool_calls:[call('c1','run_command',{command:['node','--version']})]}}
  :{message:{content:'命令执行是关闭的，我不能运行它。'}}),
  chat=await f.c('newStandalone')
 await f.c('setTools',{shell:'off'})
 await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'跑一下 node --version'})
 const s=await f.done(chat)
 // 这一次确实没有提供命令工具。
 assert.equal(f.bodies[0].tools.some(x=>x.function.name==='run_command'),false,'the run must not offer run_command')
 // 模型收到的工具反馈要说清缺的是哪项能力，而不是一个光秃秃的 unknown_tool。
 const reply=f.bodies[1].messages.at(-1)
 assert.equal(reply.role,'tool')
 assert.match(reply.content,/unknown_tool/)
 assert.match(reply.content,/run_command is not available in this run/)
 assert.match(reply.content,/Command execution is off for this conversation/)
 assert.match(reply.content,/Do not write a file with this name to stand in for it/)
 // 没有执行任何命令，也没有产生暂存改动。
 const {runs}=await f.c('chatRuns',{chat});const runId=runs[0].id
 const {events}=await f.c('chatRuns',{chat,run:runId})
 const types=events.map(e=>e.type)
 assert.equal(types.includes('command_started'),false,'no command may start')
 assert.equal(types.includes('command_request'),false,'no command may be requested')
 assert.equal(types.includes('tool_rejected'),true)
 assert.match(JSON.stringify(events),/unknown_tool/)
 assert.equal(runs[0].status,'completed')
 const diff=await f.c('editsDiff',{chat,run:runId}).catch(()=>null)
 assert.equal(diff?.files?.length??0,0,'nothing may be staged')
 assert.match(s.messages.at(-1).body,/命令执行是关闭的/)
})
test('tool results shrink before they overflow the model, keeping only the newest whole',async()=>{
 const seen=[];let n=0
 await runLoop({turn:async m=>{seen.push(structuredClone(m));return ++n<5?{message:{tool_calls:[{id:'c'+n,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'p'+n})}}]}}:{message:{content:'ok'}}},
  tools:{specs:[{name:'read_file',description:'d',parameters:{type:'object'}}],run:async(x,a)=>({ok:true,text:a.path+'x'.repeat(3000)})},messages:[{role:'user',content:'q'}],limits:{maxContext:7000,maxSteps:20},cost:m=>({input:m.reduce((k,x)=>k+(x.content?.length??0),0),output:10})})
 const t=seen.at(-1).filter(m=>m.role==='tool').map(m=>m.content.length)
 assert.equal(t.length,4);assert.ok(t.at(-1)>3000&&t[0]<1000&&t.reduce((a,b)=>a+b)<=7000,t.join())
})
test('tools added halfway count against the model window, so results shrink in time',async()=>{
 const seen=[];let n=0,specs=[{name:'read_file',description:'d',parameters:{type:'object'}}]
 const size=(m,t)=>m.reduce((k,x)=>k+(x.content?.length??0),0)+t.length*1000
 await runLoop({turn:async(m,t)=>{seen.push(size(m,t));return ++n<5?{message:{tool_calls:[{id:'c'+n,type:'function',function:{name:'read_file',arguments:JSON.stringify({path:'p'+n})}}]}}:{message:{content:'ok'}}},
  tools:{get specs(){return specs},available:()=>specs,run:async(x,a)=>{if(specs.length<4)specs=[...specs,{name:'extra'+specs.length,description:'d',parameters:{type:'object'}}];return {ok:true,text:a.path+'x'.repeat(2000)}}},
  messages:[{role:'user',content:'q'}],limits:{maxContext:9000,maxSteps:20},cost:(m,t)=>({input:size(m,t),output:10})})
 assert.equal(seen.length,5);assert.ok(seen.every(x=>x<=9000),seen.join())
})

test('by default a task is not cut off by steps: it runs until the model finishes',async()=>{
 const r=rig([...Array.from({length:80},(_,i)=>wants(call('c'+i,'read_file',{path:'p'+i}))),says('all read')]),out=await r.go({limits:OPEN_LIMITS})
 assert.deepEqual([out.status,out.reason,out.text,out.steps],['completed','','all read',80]);assert.ok(r.seen.every(s=>s.tools===1))
})
test('spinning makes the run change direction and go on; a new result clears the count',async()=>{
 const dead=n=>wants(call('d'+n,'read_file',{path:'gone'+n})),files=async(_n,a)=>a.path.startsWith('gone')?{ok:false,code:'not_found',text:''}:{ok:true,text:'found '+a.path}
 const r=rig([...[1,2,3,4,5,6].map(dead),wants(call('x','read_file',{path:'other'})),says('done another way')],files),out=await r.go({limits:OPEN_LIMITS})
 assert.deepEqual([out.status,out.reason,out.text],['completed','','done another way'])
 assert.deepEqual(r.events.filter(e=>e[0]==='loop_redirect').map(e=>e[1]),[{count:1,steps:6}])
 const turned=r.seen[6].messages.at(-1);assert.equal(turned.role,'user');assert.match(turned.content,/pick a clearly different approach/);assert.equal(r.seen[6].tools,1,'tools stay available')
})
test('only a run that finds nothing new in any direction closes, and it does close',async()=>{
 const r=rig([()=>wants(call('s'+r.seen.length,'read_file',{path:'gone'+r.seen.length}))],async()=>({ok:false,code:'not_found',text:''}))
 const out=await r.go({limits:{...OPEN_LIMITS,redirects:2}});assert.equal(out.reason,'invalid_response','a model that still asks for tools at the end gives no answer')
 assert.equal(r.events.filter(e=>e[0]==='loop_redirect').length,2);assert.equal(r.seen.at(-1).tools,0)
})
test('one slow request is tried again before the run closes',async()=>{
 const r=rig([slow,says('second try')]),out=await r.go({limits:{...OPEN_LIMITS,turnMs:60}});assert.deepEqual([out.status,out.reason,out.text],['completed','','second try'])
})
test('a very long task folds its oldest steps, keeps the request, and every call stays paired',async()=>{
 const size=m=>JSON.stringify(m).length,r=rig([...Array.from({length:60},(_,i)=>wants(call('c'+i,'read_file',{path:'file-'+i}))),says('end')],async(_n,a)=>({ok:true,text:a.path+' '+'x'.repeat(600)}))
 const out=await r.go({limits:{...OPEN_LIMITS,maxContext:()=>9000},cost:(m,t)=>({input:size(m)+size(t),output:10})})
 assert.deepEqual([out.status,out.text,out.steps],['completed','end',60])
 for(const {messages} of r.seen){
  assert.ok(size(messages)<9500,String(size(messages)));assert.equal(messages[1].content,'q')
  const asked=messages.flatMap(m=>m.tool_calls?.map(c=>c.id)??[]),answered=messages.filter(m=>m.role==='tool').map(m=>m.tool_call_id);assert.deepEqual(asked,answered)
 }
 assert.match(JSON.stringify(r.seen.at(-1).messages),/Earlier steps were shortened.*file-50/)
})
