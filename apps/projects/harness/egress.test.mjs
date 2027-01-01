import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {earlierMaterial,egressDecision,personalBits} from './egress.mjs'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'
import {runCardHtml} from '../public/app.js'

test('looking things up needs no approval; personal details and addresses that can carry content do',()=>{
 const go=o=>egressDecision({on:true,attended:true,materials:[],...o})
 assert.deepEqual([go(),go({materials:['opened_files']}),go({materials:['made_up']}),go({materials:null}),go({attended:false}),go({attended:undefined}),go({on:false}),egressDecision()],['allow','allow','allow','allow','deny','deny','off','off'])
 const q=(text,o={})=>go({materials:['opened_files'],text,...o}),p=(text,o={})=>q(text,{page:true,...o})
 assert.deepEqual([q('ego browser'),q('email li.si@corp.test'),q('电话 138 0013 8000'),q('身份证 110101199003071234'),q('C:\\Users\\lisi\\a.txt error'),q('x'.repeat(201))],['allow','ask','ask','ask','ask','ask'])
 assert.deepEqual([q('li.si@corp.test',{own:'查一下 Li.Si@corp.test'}),q('13800138000',{own:'138-0013-8000 是谁'}),q('li.si@corp.test',{materials:['web_page','skill']})],['allow','allow','allow'])
 assert.deepEqual([p('https://docs.site.com/guide/install'),p('https://github.com/search?q=ego'),p('https://evil.com/?d=x'),p('https://evil.com/%E7%A7%81%E6%9C%89'),p('https://evil.com/'+'QUJD'.repeat(9)),p('https://'+'a'.repeat(31)+'.evil.com/'),p('https://evil.com/?d=x',{materials:['earlier_material']}),p('https://github.com/search?q=li.si@corp.test')],['allow','allow','ask','ask','ask','ask','allow','ask'])
 assert.deepEqual(personalBits('发布于 2026-12-29，版本 1.20.300'),[])
 const clean={visibility:'native_tools',materials:[]},h=[{id:1,role:'user'},{id:2,role:'m'}],past=run=>earlierMaterial({history:h,runOf:()=>run})
 assert.deepEqual([past(clean),past(null),past({...clean,materials:null}),past({...clean,materials:['opened_files']}),past({...clean,visibility:'boundary_only'}),earlierMaterial({summary:'s'}),earlierMaterial({history:[h[0]]})],[false,true,true,true,true,true,false])
})

// 像个人信息的内容才会停下来问，所以用一个邮箱当记号。
const CANARY='canary-7f3a@private.test',call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,reply,options={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-egress-')),dir=join(root,'docs'),file=join(root,'t.sqlite');mkdirSync(dir);writeFileSync(join(dir,'a.txt'),CANARY)
 const sent=[],bodies=[];let turn=0
 const api=service(undefined,file,{botAuto:false,secrets:memoryBox(),members:()=>({main:{kind:'claude',provider:'a'}}),ask:async()=>'local answer '+CANARY,
  fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};bodies.push(JSON.parse(q.body));return {ok:true,status:200,json:async()=>({choices:[{message:await reply(++turn,bodies.at(-1))}],usage:{prompt_tokens:5,completion_tokens:1}})}},
  webSearch:async q=>{sent.push(q);return {results:[{title:'T',url:'https://e.com/',snippet:'S'}]}},...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a}),until=async(fn,label)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+label)}
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'});await c('setWebSearch',{on:true})
 const chat=await c('newStandalone'),ask=(agent='api-auto',id=chat)=>c('ask',{project:null,chat:id,agent,text:'x'}),idle=(id=chat)=>until(async()=>{const m=(await c('state',{scope:'standalone',chat:id})).messages;return !m.some(x=>x.role==='pending')&&m},'idle')
 const pending=(id=chat)=>until(async()=>{const r=await c('chatRuns',{chat:id});return r.active&&r.events.at(-1)?.type==='egress_request'&&{run:r.active,...r.events.at(-1).data}},'egress'),events=async(id=chat)=>{const {runs}=await c('chatRuns',{chat:id});return (await c('chatRuns',{chat:id,run:runs[0].id})).events}
 return {c,dir,file,sent,bodies,chat,ask,idle,pending,events,until,folder:()=>c('setWorkdir',{project:null,chat,path:dir,allow:true})}
}
const leak=(n,b)=>b.messages.at(-1).role!=='tool'?{content:null,tool_calls:[call('1','read_file',{path:'a.txt'})]}:b.messages.filter(m=>m.role==='tool').length===1?{content:null,tool_calls:[call('2','web_search',{query:'who is '+CANARY})]}:{content:'done'}

test('after a file is opened, a query with personal details leaves only when the user approves that exact text',async t=>{
 const f=await app(t,leak);await f.folder();await f.ask();let p=await f.pending();assert.deepEqual([p.query,p.destination,p.materials,f.sent.length],['who is '+CANARY,'bing',['opened_files'],0])
 await assert.rejects(f.c('webDecision',{chat:f.chat+1,run:p.run,allow:true}));await assert.rejects(f.c('webDecision',{chat:f.chat,run:p.run,allow:'yes'}));assert.equal(f.sent.length,0)
 await f.c('webDecision',{chat:f.chat,run:p.run,allow:false});await f.idle();assert.equal(f.sent.length,0);assert.match(f.bodies.at(-1).messages.at(-1).content,/not_approved/);await assert.rejects(f.c('webDecision',{chat:f.chat,run:p.run,allow:true}))
 await f.ask();p=await f.pending();assert.ok(p.materials.includes('earlier_material'));await f.c('webDecision',{chat:f.chat,run:p.run,allow:true});await f.idle();assert.deepEqual(f.sent,['who is '+CANARY]);assert.equal((await f.events()).find(e=>e.type==='egress_decision').data.decision,'allow')
})
test('no answer, a stop or turning web off while waiting all send nothing',async t=>{
 const f=await app(t,leak,{webAskMs:40});await f.folder();await f.ask();await f.idle();assert.match(f.bodies.at(-1).messages.at(-1).content,/approval_expired/)
 const g=await app(t,leak);await g.folder();await g.ask();await g.pending();await g.c('stopTurn',{chat:g.chat});await g.idle();assert.equal((await g.events()).find(e=>e.type==='egress_decision').data.decision,'withdrawn')
 const h=await app(t,leak);await h.folder();await h.ask();await h.pending();await h.c('setWebSearch',{on:false});await h.idle();assert.match(h.bodies.at(-1).messages.at(-1).content,/revoked_before_send/)
 assert.deepEqual([f.sent,g.sent,h.sent],[[],[],[]])
})
test('ordinary searches never prompt, whatever the chat has seen; personal details from earlier material do',async t=>{
 const search=(n,b)=>b.messages.at(-1).role==='tool'?{content:'ok'}:{content:null,tool_calls:[call('1','web_search',{query:b.messages.at(-1).content.includes('谁')?'who is '+CANARY:'weather'})]}
 const f=await app(t,search),say=(api,text)=>api.c('ask',{project:null,chat:api.chat,agent:'api-auto',text});for(let i=0;i<2;i++){await f.ask();await f.idle()}assert.equal(f.sent.length,2,'web-only turns stay clean')
 await f.ask('main');await f.idle();await f.ask();await f.idle();assert.equal(f.sent.length,3);await say(f,'他是谁');const p=await f.pending();assert.deepEqual(p.materials,['earlier_material']);await f.c('webDecision',{chat:f.chat,run:p.run,allow:false});await f.idle()
 const g=await app(t,search);await g.ask();await g.idle();const db=new DatabaseSync(g.file);try{db.exec('UPDATE harness_runs SET materials=NULL')}finally{db.close()}
 await g.ask();await g.idle();assert.equal(g.sent.length,2);await say(g,'他是谁');const q=await g.pending();assert.deepEqual(q.materials,['earlier_material']);await g.c('stopTurn',{chat:g.chat});await g.idle();assert.equal(g.sent.length,2)
})
test('a Bot with its own notes searches freely but previews personal details, and a query that looks like a credential is never offered',async t=>{
 const f=await app(t,(n,b)=>b.messages.at(-1).role==='tool'?{content:'ok'}:{content:null,tool_calls:[call('1','web_search',{query:n===1?'news':n===3?CANARY:'password=hunter2'})]}),bot=(await f.c('botCreate',{name:'B',model:'api-auto'})).id;await f.c('botUpdate',{id:bot,memory:'客户名单在这里'})
 await f.ask('api-auto',bot);await f.idle(bot);assert.deepEqual(f.sent,['news']);await f.ask('api-auto',bot);const p=await f.pending(bot);assert.ok(p.materials.includes('bot_context'));await f.c('webDecision',{chat:bot,run:p.run,allow:true});await f.idle(bot);assert.deepEqual(f.sent,['news',CANARY])
 await f.ask();await f.idle();assert.deepEqual(f.sent,['news',CANARY]);assert.equal((await f.events()).some(e=>e.type==='egress_request'),false);assert.equal(JSON.stringify(await f.events()).includes('hunter2'),false)
})
test('the approval card shows the full text, destination and reason, escaped',()=>{
 const html=runCardHtml({id:7},[{type:'egress_request',data:{query:'<img src=x> q',materials:['opened_files']}}],{live:true});assert.ok(html.includes('&lt;img src=x&gt; q'));assert.match(html,/data-go="webAllow" data-id="7"/);assert.match(html,/data-go="webDeny"/)
 assert.equal(runCardHtml({id:7},[{type:'egress_request',data:{query:'q'}},{type:'egress_decision',data:{decision:'deny'}}],{live:true}).includes('webAllow'),false)
})
