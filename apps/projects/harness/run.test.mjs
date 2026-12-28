import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {runLoop} from './run.mjs'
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
 await r.go();assert.deepEqual(r.ran.map(x=>x[0]),['rm'])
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
 const bodies=[];const fetch=async(url,req)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:model}]})};const body=JSON.parse(req.body);bodies.push(body);const r=await reply(body,bodies.length,req);return r.status?{ok:false,status:r.status,headers:new Headers(r.headers||{}),json:async()=>({error:{message:r.error??'',code:r.code}})}:{ok:true,status:200,json:async()=>({choices:[{message:r.message}],usage:{prompt_tokens:9,completion_tokens:3}})}}
 const file=join(root,'t.sqlite'),make=()=>service(undefined,file,{botAuto:false,secrets:memoryBox(),fetch,webSearch:async()=>({results:[{title:'T',url:'https://example.com/',snippet:'S'}]}),...options});let api=make(),closed=false
 t.after(async()=>{if(!closed)await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a});await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const state=chat=>c('state',{scope:'standalone',chat}),done=async chat=>{for(let i=0;i<300;i++){const s=await state(chat);if(!s.messages.some(m=>m.role==='pending'))return s;await wait(5)}throw Error('timeout')}
 return {c,dir,bodies,done,state,file,root,close:async()=>{closed=true;await api.close()}}
}
const reading=body=>{const last=body.messages.at(-1);return last.role==='tool'?{message:{content:'答案是 42（a.txt:2）'}}:{message:{content:null,tool_calls:[call('t1','read_file',{path:'a.txt'})]}}}
test('an ordinary chat and a Bot use the same loop, read the chosen folder and record sources',async t=>{
 const f=await app(t,reading),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'a.txt 里返回多少？'});const s=await f.done(chat);assert.match(s.messages.at(-1).body,/42/)
 assert.match(f.bodies[1].messages.at(-1).content,/\/api\/users 返回 42/,'slash-prefixed code is not mistaken for a private path');assert.equal(JSON.stringify(f.bodies).includes(f.root.replaceAll('\\','\\\\')),false,'the absolute folder is never sent')
 const {runs}=await f.c('chatRuns',{chat});assert.deepEqual([runs[0].status,runs[0].steps,runs[0].sources,runs[0].message],['completed',1,['a.txt'],s.messages.at(-1).id])
 const {events}=await f.c('chatRuns',{chat,run:runs[0].id});assert.deepEqual(events.map(e=>e.type),['accepted','model_waiting','tool_started','tool_result','model_waiting']);assert.equal(JSON.stringify(events).includes('第一行'),false,'file content is not copied into the log')
 const bot=(await f.c('botCreate',{name:'B',model:'api-auto',workdir:f.dir,allow:true})).id;await f.c('botTask',{bot,brief:'看 a.txt'});await f.done(bot)
 for(let i=0;i<100&&!(await f.c('chatRuns',{chat:bot})).runs[0]?.ended;i++)await wait(5)
 assert.deepEqual((await f.c('chatRuns',{chat:bot})).runs.map(r=>[r.origin,r.status,r.sources]),[['bot','completed',['a.txt']]])
})
test('without permission there are no file tools; a text-only model answers exactly as before',async t=>{
 const f=await app(t,()=>({message:{content:'ok'}})),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir});await f.c('setWebSearch',{on:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});await f.done(chat)
 assert.deepEqual(f.bodies[0].tools.map(x=>x.function.name),['web_search'])
 const g=await app(t,()=>({message:{content:'ok'}}),{model:'plain-model'}),chat2=await g.c('newStandalone');await g.c('ask',{project:null,chat:chat2,agent:'api-auto',text:'hi'});await g.done(chat2);assert.equal(g.bodies[0].tools,undefined);assert.equal((await g.c('chatRuns',{chat:chat2})).runs.length,0)
})
test('repeated call ids cannot hang the loop',async()=>{
 const r=rig([wants(call('a','read_file',{path:'1'}),call('a_2','read_file',{path:'2'}),call('a','read_file',{path:'3'})),says('ok')]);assert.equal((await r.go()).text,'ok');assert.equal(new Set(r.seen[1].messages[2].tool_calls.map(c=>c.id)).size,3)
})
test('withdrawing permission mid-run stops further reads; web search is opt-in and never used unattended',async t=>{
 let f;f=await app(t,async(b,n)=>{if(n===1)return {message:{content:null,tool_calls:[call('1','read_file',{path:'a.txt'})]}};if(n===2){await f.c('revokeDir',{project:null,chat});return {message:{content:null,tool_calls:[call('2','read_file',{path:'a.txt',start:1})]}}}return {message:{content:'done'}}})
 const chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat)
 assert.equal(f.bodies[2].messages.at(-1).content,'Tool failed: revoked');assert.equal(f.bodies[0].tools.some(x=>x.function.name==='web_search'),false)
 const g=await app(t,()=>({message:{content:'ok'}})),plain=await g.c('newStandalone');await g.c('ask',{project:null,chat:plain,agent:'api-auto',text:'x'});await g.done(plain);assert.equal(g.bodies[0].tools,undefined,'no folder and no web: nothing changes')
})
test('a deliberate refusal survives editing the Bot; an unrelated 400 does not disable tools; stop also covers plain models',async t=>{
 const f=await app(t,b=>({status:400,error:'content policy'})),bot=(await f.c('botCreate',{name:'B',model:'api-auto',workdir:f.dir,allow:true})).id
 await f.c('decideDir',{project:null,chat:bot,allow:false,path:f.dir});await f.c('botUpdate',{id:bot,name:'C',allow:true});assert.equal((await f.state(bot)).thread.access.decision,'deny')
 const chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'});await f.done(chat)}assert.equal(f.bodies.every(b=>b.tools),true)
 let release;const g=await app(t,()=>new Promise(r=>{release=()=>r({message:{content:'late'}})}),{model:'plain'}),c2=await g.c('newStandalone');await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'x'});for(let i=0;i<100&&!release;i++)await wait(5);await g.c('stopTurn',{chat:c2});release();assert.equal((await g.done(c2)).messages.at(-1).body,'已停止。')
})
test('a provider that rejects tools falls back to a plain answer, says so and remembers it',async t=>{
 const f=await app(t,body=>body.tools?{status:400,error:'tools is not supported'}:{message:{content:'plain'}}),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
 for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});assert.equal((await f.done(chat)).messages.at(-1).body,'plain')}
 assert.deepEqual(f.bodies.map(b=>!!b.tools),[true,false,false]);assert.equal((await f.c('chatRuns',{chat})).runs[0].reason,'tools_unsupported')
})
test('stop ends the run, drops the late reply and leaves the chat usable; injected text cannot widen access',async t=>{
 let release;const f=await app(t,(b,n)=>n===1?new Promise(r=>{release=()=>r({message:{content:'late'}})}):{message:{content:'next'}}),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});for(let i=0;i<100&&!release;i++)await wait(5)
 assert.equal((await f.c('stopTurn',{chat})).stopped,true);release();const s=await f.done(chat);assert.deepEqual([s.messages.at(-1).role,s.messages.at(-1).body],['error','已停止。']);assert.equal((await f.c('chatRuns',{chat})).runs[0].status,'canceled')
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'again'});assert.equal((await f.done(chat)).messages.at(-1).body,'next')
 const g=await app(t,(b,n)=>n===1?{message:{content:null,tool_calls:[call('1','read_file',{path:'../t.sqlite'}),call('2','read_file',{path:'.env'})]}}:{message:{content:'blocked'}}),c2=await g.c('newStandalone');await g.c('setWorkdir',{project:null,chat:c2,path:g.dir,allow:true});await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'x'});await g.done(c2)
 assert.deepEqual(g.bodies[1].messages.slice(-2).map(m=>m.content),['Tool failed: outside_root','Tool failed: sensitive'])
})
test('closing during a run records an interruption; a restart does not resend it',async t=>{
 const f=await app(t,()=>new Promise(()=>{})),chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});for(let i=0;i<100&&!f.bodies.length;i++)await wait(5);await f.close()
 const next=service(undefined,f.file,{botAuto:false,secrets:memoryBox(),fetch:async()=>assert.fail('must not resend')});try{const r=await next.handle({op:'chatRuns',chat});assert.deepEqual([r.active,r.runs[0].status],[null,'interrupted'])}finally{await next.close()}
})
test('used-up quota is explained with a recovery date, bypassed when another connection works, and never shown raw',async t=>{
 const f=await app(t,(b,n,req)=>req.headers.Authorization==='Bearer k'?{status:429,code:'insufficient_quota',error:'secret plan text',headers:{'retry-after':String(10*86400)}}:{message:{content:'from second'}}),chat=await f.c('newStandalone'),at=new Date(Date.now()+10*86400000)
 await f.c('ask',{project:null,chat,agent:'api-auto',text:'hi'});const m=(await f.done(chat)).messages.at(-1);assert.equal(m.role,'error');assert.equal(m.body,'模型服务额度已用完，预计 '+(at.getMonth()+1)+' 月 '+at.getDate()+' 日恢复。请换用本机助手，或连接其他模型服务。')
 await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k2'});for(let i=0;i<2;i++){await f.c('ask',{project:null,chat,agent:'api-auto',text:'again'});assert.equal((await f.done(chat)).messages.at(-1).body,'from second')}
 const g=await app(t,()=>({status:429,error:'slow down'})),c2=await g.c('newStandalone');await g.c('ask',{project:null,chat:c2,agent:'api-auto',text:'hi'});assert.equal((await g.done(c2)).messages.at(-1).body,'模型服务请求过于频繁，请稍后再试。')
})
