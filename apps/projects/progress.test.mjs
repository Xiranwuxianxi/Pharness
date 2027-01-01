import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {handoffReference,observeRun} from './progress.mjs'
import {createProgressGuard} from './harness/contracts.mjs'
import {decide} from './items.mjs'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {botItemRunsHtml} from './public/app.js'

test('progress comes from host facts; an invisible assistant is unobserved, not stalled',()=>{
 const native={visibility:'native_tools',policy:'read',sources:['a']},check=pass=>[{type:'path_exists',path:'x',pass}]
 assert.equal(observeRun({run:native}).kind,'new_source');assert.equal(observeRun({run:{...native,sources:[]}}).kind,'baseline','the first run is a baseline')
 assert.equal(observeRun({run:native,seen:['a'],before:[]}).kind,'none');assert.equal(observeRun({run:native,seen:['a'],before:check(false),checks:check(true)}).kind,'check_changed')
 for(const run of [null,{visibility:'boundary_only',policy:'read',sources:[]},{...native,policy:'text',sources:[]}])assert.equal(observeRun({run,before:[]}).kind,'unobserved')
})
test('different arguments with the same result are not new evidence; one new result resets the count',()=>{
 const g=createProgressGuard();assert.deepEqual(['a','a','a','a','a','a'].map(x=>g.fresh(x)),['','stale','stale','narrow','stale','no_progress'])
 const h=createProgressGuard();for(const x of ['a','a','a','a'])h.fresh(x);assert.equal(h.fresh('b'),'');assert.deepEqual([h.fresh('a'),h.fresh('b'),h.fresh('a')],['stale','stale','narrow'])
})
test('a self-reported progress without host evidence follows the stall path and keeps the same limits',()=>{
 const base={runOk:true,rules:{'run.continue':'allow'},review:{verdict:'progress',evidence:['x']}},go=(item,observed)=>decide({...base,item:{chain:0,stall:0,...item},observed})
 assert.deepEqual([go({},'new_source').action,go({},'new_source').updates.stall],['continue',0]);assert.deepEqual([go({},'none').action,go({},'none').reason,go({},'none').updates.chain],['retry_alt','no_new_evidence',1],'changing approach still costs budget')
 assert.equal(go({stall:1},'none').reason,'stall_limit_reached');assert.equal(go({stall:1},'unobserved').action,'continue');assert.equal(go({chain:3},'none').action,'ask')
 assert.equal(decide({...base,review:{verdict:'done',evidence:['x']},checksResult:{passAll:true,results:[{pass:true}]},item:{stall:1},observed:'none'}).action,'accept','passing checks are never held back')
})
test('the handoff lists facts only and never upgrades a report to a verified result',()=>{
 assert.equal(handoffReference({}),'')
 const text=handoffReference({now:'codex',runs:[{executor:'claude',status:'completed',visibility:'boundary_only',steps:0,sources:[]},{executor:'api-auto',model:'m',status:'failed',reason:'time',visibility:'native_tools',steps:3,sources:['a.txt','x\ny']}],checks:[{type:'path_exists',path:'r.txt',pass:false}],copy:true,changes:{state:'pending'}})
 for(const part of [/taking over from another assistant \(claude\)/,/claude: reported; its steps were not visible/,/m: failed \(time\); 3 step/,/path_exists r\.txt = not passed/,/isolated copy \(state: pending\)/,/nothing here was verified/])assert.match(text,part)
 assert.ok(handoffReference({runs:Array(50).fill({executor:'x'.repeat(5000),status:'completed',steps:1,sources:Array(99).fill('y'.repeat(900))})}).length<=2400);assert.equal(handoffReference({now:'claude',runs:[{executor:'claude',status:'completed',steps:0}]}).includes('taking over'),false)
})

const review=(verdict)=>'x\n```pharness-review\n'+JSON.stringify({verdict,evidence:['says so'],next:{title:'N',brief:'go'}})+'\n```'
const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,{reply,ask}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-progress-')),dir=join(root,'docs');mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'one');writeFileSync(join(dir,'b.txt'),'two')
 const bodies=[],asks=[],api=service(undefined,join(root,'t.sqlite'),{askFirst:true,botAuto:false,botCooldownMs:0,secrets:memoryBox(),members:()=>({one:{kind:'claude',provider:'a'},two:{kind:'codex',provider:'b'}}),
  fetch:async(url,q)=>url.endsWith('/models')?{ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}:(bodies.push(JSON.parse(q.body)),{ok:true,status:200,json:async()=>({choices:[{message:reply(bodies.length,bodies.at(-1))}],usage:{prompt_tokens:5,completion_tokens:1}})}),
  ask:async(id,text,i,d,meta)=>{asks.push({id,reference:meta.context?.reference??''});return ask(asks.length,id)}})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a}),until=async(fn,label)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+label)}
 const goal=async(model,checks=[{type:'path_exists',path:'missing.txt'}])=>{const bot=(await c('botCreate',{name:'B',model,workdir:dir,allow:true})).id;await c('botRulesUpdate',{bot,rules:{'run.continue':'allow'}});return {bot,id:(await c('botItemCreate',{bot,title:'G',done_means:'x',checks})).item.id}}
 return {c,dir,bodies,asks,until,goal,item:async id=>(await c('botItem',{id})).item,rest:id=>until(async()=>{const x=(await c('botItem',{id})).item;return ['needs_you','done'].includes(x.status)&&x},'rest')}
}
test('an API Bot that keeps reopening the same file is stopped by evidence, not by its own claim',async t=>{
 // 每次运行：读同一文件，再自称有进展
 const f=await app(t,{reply:(n,b)=>b.messages.at(-1).role==='tool'?{content:review('progress')}:{content:null,tool_calls:[call('1','read_file',{path:'a.txt'})]}});await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const {id,bot}=await f.goal('api-auto');await f.c('botItemRun',{id});const end=await f.rest(id);assert.equal(end.question.reason,'stall_limit_reached')
 const {events}=await f.c('botItem',{id});assert.deepEqual(events.filter(e=>e.type==='progress').map(e=>e.data.kind),['none','none','new_source']);assert.equal(end.review.observed.kind,'none')
 const {runs}=await f.c('chatRuns',{chat:bot,item:id});assert.equal(runs.length,3);assert.ok(f.bodies[2].messages.some(m=>m.role==='user'&&m.content.includes('Host-recorded handoff')))
})
test('inside one run, steps with nothing new change direction several times before the run closes',async t=>{
 const f=await app(t,{reply:(n,b)=>b.tools?{content:null,tool_calls:[call('c'+n,'read_file',{path:'none'+n+'.txt'})]}:{content:'gave up'}});await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await f.c('newStandalone');await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true});await f.c('ask',{project:null,chat,agent:'api-auto',text:'x'})
 const run=await f.until(async()=>{const r=(await f.c('chatRuns',{chat})).runs[0];return r?.ended&&r},'run');assert.deepEqual([run.reason,run.steps],['no_progress',31]);assert.equal(JSON.stringify(f.bodies.at(-1)).split('pick a clearly different approach').length-1,5)
})
test('switching the main assistant keeps the goal and its budget and hands over recorded facts',async t=>{
 const f=await app(t,{ask:(n)=>{if(n===1)throw Error('HTTP 500');return review('progress')}}),{id,bot}=await f.goal('one');await f.c('botRulesUpdate',{bot,rules:{'run.continue':'approve'}})
 await f.c('botItemRun',{id});await f.rest(id);const before=await f.item(id);await f.c('botUpdate',{id:bot,model:'two'});const after=await f.item(id);assert.deepEqual([after.chain,after.stall,after.budget],[before.chain,before.stall,before.budget])
 await f.c('botItemAnswer',{id,answer:'go on'});await f.until(()=>f.asks.length===2,'second');await f.rest(id);assert.match(f.asks[1].reference,/taking over from another assistant \(one\)/);assert.match(f.asks[1].reference,/one: failed/);assert.equal(f.asks[0].reference.includes('handoff'),false)
 const {runs}=await f.c('chatRuns',{chat:bot,item:id});assert.deepEqual(runs.map(r=>r.executor),['two','one']);const html=botItemRunsHtml([{...runs[0],executor:'<x>'}]);assert.equal(html.includes('<x>'),false);assert.equal(botItemRunsHtml([]),'')
 assert.equal((await f.item(id)).review.observed.kind,'baseline')
})
