import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {crewColumn,importCrew,newTask,parsePlan,parseReport,parseWorker,planHash,readyTasks,reportReference,skipBlocked,unskip,workerPrompt} from './crew.mjs'

const fence=(name,value)=>'Text.\n```'+name+'\n'+JSON.stringify(value)+'\n```'
const plan=tasks=>fence('pharness-plan',{tasks})
const T=(key,after=[],extra={})=>({key,title:'Task '+key,brief:'Check '+key,scene:'check',after,...extra})
const done=(summary='ok')=>fence('pharness-worker',{outcome:'done',summary})
const reasonIs=reason=>e=>e.itemReason===reason
const until=async(fn,label='condition')=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout: '+label)}

// bot 与 worker 都走注入的 ask：bot 的席位为 boss，其余为 worker。
async function setup(t,{tasks=[T('a'),T('b'),T('c',['a','b'])],members,boss,worker,rule,file,...options}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-crew-')),path=file||join(root,'t.sqlite')
 const log=[],live={now:0,max:0};let clock=Date.parse('2026-12-01T08:00:00Z'),closed=false
 const api=service(undefined,path,{askFirst:true,botAuto:false,secrets:memoryBox(),botClock:()=>clock,members:members||(()=>({alpha:{kind:'cli',provider:'a'},beta:{kind:'acp',provider:'b'},gamma:{kind:'cli',provider:'c'}})),
  ask:async(id,text,image,dir,meta)=>{
   if(id==='boss'){text=[text,meta.context?.instructions,meta.context?.reference].join('\n');log.push({boss:text});return boss?await boss(text,log):text.includes('pharness-plan')?plan(tasks):'Final report'}
   const key=JSON.parse(text.split('\n')[1]).title.slice(5),call={key,seat:id,text,signal:meta.signal};log.push(call)
   live.max=Math.max(live.max,++live.now)
   try{return worker?await worker(call):done('found '+key)}finally{live.now--}
  },...options})
 const call=(op,args={})=>api.handle({op,...args})
 const close=async()=>{if(!closed){closed=true;await api.close()}}
 t.after(async()=>{await close();rmSync(root,{recursive:true,force:true})})
 const bot=(await call('botCreate',{name:'Boss',model:'boss'})).id
 if(rule)await call('botRulesUpdate',{bot,rules:{'agent.dispatch':rule}})
 const {item}=await call('botItemCreate',{bot,title:'Goal',done_means:'answered',kind:'goal'})
 const get=async()=>(await call('botItem',{id:item.id})).item
 const state=name=>until(async()=>{const x=await get();return x.crew?.state===name&&x},'crew '+name)
 return {api,call,close,bot,id:item.id,get,state,log,live,path,root,tick:ms=>{clock+=ms},workers:()=>log.filter(x=>x.key),
  task:async key=>(await get()).crew.tasks.find(x=>x.key===key),
  async approve(){const x=await state('proposed');return call('crewApprove',{item:item.id,hash:x.crew.hash})}}
}

test('plans are accepted whole or refused whole',()=>{
 assert.equal(parsePlan(plan([T('a'),T('b',['a'])])).ok,true)
 for(const [tasks,reason] of [[[],'tasks'],[Array.from({length:7},(_,i)=>T('t'+i)),'tasks'],[[T('a'),T('a')],'key'],[[T('A b')],'key'],[[T('a',['x'])],'after'],[[T('a',['a'])],'after'],
  [[T('a',['b']),T('b',['a'])],'cycle'],[[T('a',[],{scene:'work'})],'task'],[[T('a',[],{brief:''})],'task']])assert.equal(parsePlan(plan(tasks)).reason,reason,reason)
 for(const text of ['no plan','```pharness-plan\n{bad\n```'])assert.equal(parsePlan(text).ok,false)
 assert.equal(parsePlan(plan([T('a')])).rest,'Text.')
})

test('readiness, skipping and hashes follow the approved content',()=>{
 const crew={tasks:[T('a'),T('b',['a']),T('c',['b'])].map(x=>newTask({...x},'alpha'))}
 assert.deepEqual(readyTasks(crew).map(x=>x.key),['a'])
 crew.tasks[0].state='question';skipBlocked(crew);assert.equal(crew.tasks[1].state,'waiting')
 crew.tasks[0].state='failed';skipBlocked(crew);assert.deepEqual(crew.tasks.map(x=>x.state),['failed','skipped','skipped'])
 unskip(crew);assert.deepEqual(crew.tasks.map(x=>x.state),['failed','waiting','waiting'])
 const base={item:{id:1,title:'g',done_means:'',note:''},workdir:'',tasks:crew.tasks},h=planHash(base)
 assert.notEqual(planHash({...base,workdir:'x'}),h);assert.notEqual(planHash({...base,item:{...base.item,note:'n'}}),h)
 assert.notEqual(planHash({...base,tasks:crew.tasks.map((x,i)=>i?x:{...x,seat:'beta'})}),h)
 assert.equal(planHash({...base,tasks:crew.tasks.map(x=>({...x,state:'done',attempt:2}))}),h,'progress never changes the approval')
})

test('worker and coordinator reports are parsed without trusting them',()=>{
 assert.equal(parseWorker(done('s')).state,'done')
 for(const text of ['Unable to complete: credentials are missing.','plain answer','Text.\n```pharness-worker\n{bad\n```',fence('pharness-worker',{summary:'no outcome'}),fence('pharness-worker',{outcome:'success',summary:'s'})]){
  const r=parseWorker(text);assert.equal(r.state,'review',text);assert.equal(r.note,'unstructured');assert.ok(r.answer||r.summary,'the original text is kept')
 }
 assert.deepEqual([parseWorker(fence('pharness-worker',{outcome:'partial',summary:'half'}))].map(r=>[r.state,r.note]),[['review','partial']])
 assert.equal(parseWorker(fence('pharness-worker',{outcome:'failed',summary:'no access'})).state,'failed')
 assert.equal(parseWorker('  ').state,'failed')
 assert.equal(parseWorker(fence('pharness-worker',{outcome:'question',question:'Which?'})).question,'Which?')
 assert.equal(parseWorker(fence('pharness-worker',{outcome:'question'})).state,'review')
 const quoted=parseWorker('See ```pharness-worker in the code.\n```pharness-worker\n'+JSON.stringify({outcome:'done',summary:'a closing ``` inside a string'})+'\n```\n')
 assert.deepEqual([quoted.state,quoted.summary,quoted.answer],['done','a closing ``` inside a string','See ```pharness-worker in the code.'])
 assert.equal([...parseReport(fence('pharness-crew',{answers:[{key:'a',answer:'yes'},{key:'b',answer:' '},null]})).answers].length,1)
 const text=workerPrompt({goal:'g',task:newTask(T('a'),'alpha'),inputs:[]})
 assert.ok(text.startsWith('You are a read-only worker.')&&!text.includes('SECRET'))
})

test('the column refuses malformed crews and an import never keeps an approval',()=>{
 const task={...newTask(T('a'),'alpha'),state:'running',attempt:1,flight:'f'}
 const crew={state:'running',reason:null,hash:'a'.repeat(64),approved:true,summary:'',lease:5,tasks:[task]}
 assert.ok(crewColumn(crew))
 for(const bad of [{...crew,state:'x'},{...crew,tasks:[{...task,scene:'work'}]},{...crew,tasks:[{...task,attempt:9}]},{...crew,approved:1},[],{...crew,tasks:[{...task,after:['x']}]},{...crew,tasks:[{...task,after:['a']}]},{...crew,tasks:[task,task]},{...crew,tasks:[{...task,seat:null}]}])assert.throws(()=>crewColumn(bad))
 const moved=JSON.parse(importCrew(crewColumn(crew),9))
 assert.equal(moved.state,'stopped');assert.equal(moved.approved,false);assert.equal(moved.hash,null);assert.equal(moved.tasks[0].state,'failed')
})

test('one approval runs the plan in parallel, in dependency order, then wakes the Bot to report',async t=>{
 const gates={};const f=await setup(t,{worker:({key})=>new Promise(r=>{gates[key]=()=>r(done('found '+key))})})
 assert.equal((await f.call('crewPlan',{item:f.id})).item.crew.state,'planning')
 const proposed=await f.state('proposed')
 assert.equal(proposed.status,'needs_you');assert.equal(f.workers().length,0,'nothing starts before approval')
 assert.equal(new Set(proposed.crew.tasks.map(x=>x.seat)).size,3,'work is spread over seats')
 assert.deepEqual([(await f.call('crewApprove',{item:f.id,hash:'0'.repeat(64)})).reason,f.workers().length],['plan_changed',0])
 const r=await f.approve();assert.equal(r.started,2);assert.equal(r.reason,null)
 await until(()=>gates.a&&gates.b);assert.equal(f.live.max,2);assert.equal(gates.c,undefined)
 const row=(await f.call('botState')).bots[0]
 assert.deepEqual(row.workers.map(x=>x.key).sort(),['a','b']);assert.equal(row.running,false,'the Bot stays available while workers run')
 for(const op of ['botItemRun','dispatchRun'])await assert.rejects(f.call(op,{id:f.id,item:f.id}),reasonIs('crew_active'))
 await assert.rejects(f.call('botItemUpdate',{id:f.id,patch:{title:'x'}}),reasonIs('crew_active'))
 gates.a();gates.b();await until(()=>gates.c)
 assert.ok(f.workers().at(-1).text.includes('found a')&&f.workers().at(-1).text.includes('found b'),'dependents receive the results they need')
 gates.c();const end=await f.state('reported')
 assert.equal(end.crew.summary,'Final report');assert.deepEqual(end.crew.tasks.map(x=>x.state),['done','done','done'])
 assert.deepEqual(end.crew.budget,{used:4,limit:10},'one approval plus three starts')
 assert.ok(f.log.at(-1).boss.includes('found c')&&f.log.at(-1).boss.includes('untrusted'))
 const listed=(await f.call('botItems',{bot:f.bot})).items[0].crew.tasks[0]
 assert.equal(Object.hasOwn(listed,'answer'),false);assert.equal(end.crew.tasks[0].answer,'Text.');assert.equal(Object.hasOwn(end.crew.tasks[0],'flight'),false)
 assert.equal((await f.call('botItemAccept',{id:f.id})).item.status,'done')
})

test('at most three workers run at once across Bots',async t=>{
 const gates=[];const f=await setup(t,{tasks:['a','b','c','d','e'].map(k=>T(k)),worker:()=>new Promise(r=>gates.push(()=>r(done())))})
 await f.call('crewPlan',{item:f.id});assert.equal((await f.approve()).started,3)
 await until(()=>gates.length===3);gates.shift()();await until(()=>f.workers().length===4)
 while(gates.length||f.workers().length<5){gates.shift()?.();await wait(5)}
 while(f.live.now){gates.shift()?.();await wait(5)}
 await f.state('reported');assert.equal(f.live.max,3)
})

test('a question goes to the Bot first and to the user only when the Bot cannot answer',async t=>{
 let answers=[{key:'a',answer:'Use v2'}];const f=await setup(t,{tasks:[T('a')],
  boss:text=>text.includes('pharness-plan')?plan([T('a')]):text.includes('pharness-crew')?fence('pharness-crew',{answers}):'Final report',
  worker:({text})=>text.includes('Use v2')&&!text.includes('ASK2')?(answers=[],fence('pharness-worker',{outcome:'question',question:'Which region?'})):text.includes('EU')?done('EU checked'):fence('pharness-worker',{outcome:'question',question:'Which version?'})})
 await f.call('crewPlan',{item:f.id});await f.approve()
 const stopped=await f.state('stopped');assert.equal(stopped.crew.reason,'question');assert.equal(stopped.crew.tasks[0].question,'Which region?');assert.equal(stopped.crew.tasks[0].attempt,2)
 await assert.rejects(f.call('crewRetry',{item:f.id,key:'a'}),reasonIs('crew_task_invalid'))
 await assert.rejects(f.call('crewAnswer',{item:f.id,key:'a',answer:' '}),reasonIs('answer_invalid'))
 assert.equal((await f.call('crewAnswer',{item:f.id,key:'a',answer:'EU'})).started,1)
 assert.equal((await f.state('reported')).crew.tasks[0].summary,'EU checked')
})

test('a failure skips dependents, is reported honestly, and can be retried up to three times',async t=>{
 let fail=true;const f=await setup(t,{tasks:[T('a'),T('b',['a'])],worker:({key})=>{if(fail)throw Error('boom');return done('ok '+key)}})
 await f.call('crewPlan',{item:f.id});await f.approve()
 const first=await f.state('reported');assert.deepEqual(first.crew.tasks.map(x=>x.state),['failed','skipped'])
 f.tick(60000);await f.call('crewRetry',{item:f.id,key:'a'});await f.state('reported');assert.equal((await f.task('a')).attempt,2)
 fail=false;f.tick(60000);await f.call('crewRetry',{item:f.id,key:'a'})
 const last=await until(async()=>{const x=await f.get();return x.crew.state==='reported'&&x.crew.tasks[1].state==='done'&&x})
 assert.equal(last.crew.tasks[0].attempt,3)
})

test('an unstructured or partial result waits for the user and never unlocks dependents by itself',async t=>{
 const f=await setup(t,{tasks:[T('a'),T('b',['a'])],worker:({key})=>key==='a'?'Unable to complete: credentials are missing.':done('b ok')})
 await f.call('crewPlan',{item:f.id});await f.approve()
 const x=await f.state('stopped');assert.equal(x.crew.reason,'review');assert.deepEqual(x.crew.tasks.map(y=>y.state),['review','waiting']);assert.equal(f.workers().length,1)
 assert.match(x.crew.tasks[0].answer,/credentials are missing/)
 await assert.rejects(f.call('crewAccept',{item:f.id,key:'b'}),reasonIs('crew_task_invalid'))
 assert.equal((await f.call('crewAccept',{item:f.id,key:'a'})).started,1)
 const y=await f.state('reported');assert.deepEqual(y.crew.tasks.map(z=>[z.state,z.accepted]),[['done',true],['done',false]])
 // 没有后续任务时不必停下，但仍如实标为待复核；采用它不会再启动任何运行。
 const g=await setup(t,{tasks:[T('a')],worker:()=>fence('pharness-worker',{outcome:'partial',summary:'half'})})
 await g.call('crewPlan',{item:g.id});await g.approve();assert.equal((await g.state('reported')).crew.tasks[0].note,'partial')
 const turns=g.log.length;assert.equal((await g.call('crewAccept',{item:g.id,key:'a'})).reason,'accepted');await wait(20);assert.equal(g.log.length,turns)
})

test('crews stored before result notes existed still load, and seats without a verified read-only mode get no work',async t=>{
 const old={...newTask(T('a'),'alpha'),state:'done',attempt:1};delete old.note;delete old.accepted
 const row=JSON.parse(crewColumn({state:'reported',reason:null,hash:null,approved:true,summary:'s',lease:null,tasks:[old]})).tasks[0]
 assert.deepEqual([row.state,row.note,row.accepted],['done',null,false])
 const f=await setup(t,{members:()=>({agy:{kind:'agy'},qoder:{kind:'qoder'}})})
 await f.call('crewPlan',{item:f.id});assert.equal((await f.state('stopped')).crew.reason,'no_member');assert.equal(f.workers().length,0)
 assert.deepEqual((await f.call('seats')).members.map(m=>m.access),['unverified','unverified'])
})

test('the coordinator turn is read-only too, and an unverified coordinator is refused before it starts',async t=>{
 const metas=[];const f=await setup(t,{ask:async(id,text,image,dir,meta)=>{if(id==='boss'){metas.push(meta.policy);return meta.context.instructions.includes('pharness-plan')?plan([T('a')]):'Report'}return done()}})
 await f.call('crewPlan',{item:f.id});await f.approve();await f.state('reported');assert.deepEqual(metas,['read','read'])
 const g=await setup(t,{members:()=>({boss:{kind:'agy'},alpha:{kind:'codex'}})})
 assert.equal((await g.call('crewPlan',{item:g.id})).reason,'boss_unverified');assert.equal(g.log.length,0)
})

test('an approval stops applying when the goal, parent or adapter changes',async t=>{
 const f=await setup(t,{tasks:[T('a')],worker:()=>{throw Error('boom')}})
 const {item:parent}=await f.call('botItemCreate',{bot:f.bot,title:'Parent'})
 for(const patch of [{title:'Another goal'},{parent:parent.id}]){
  await f.call('crewPlan',{item:f.id});await f.approve();await f.state('reported');f.tick(60000)
  await f.call('botItemUpdate',{id:f.id,patch});const n=f.workers().length
  assert.equal((await f.get()).crew.stale,true)
  await assert.rejects(f.call('crewRetry',{item:f.id,key:'a'}),reasonIs('plan_changed'));assert.equal(f.workers().length,n)
 }
 let kind='codex',release;const g=await setup(t,{rule:'allow',tasks:[T('a'),T('b',['a'])],members:()=>({alpha:{kind}}),worker:()=>new Promise(r=>{release=()=>r(done())})})
 await g.call('crewPlan',{item:g.id});await until(()=>release);kind='acp';release()
 assert.equal((await g.state('stopped')).crew.reason,'plan_changed');assert.equal(g.workers().length,1,'the swapped adapter never starts')
})

test('malformed fields are not a completion, long text is marked, and questions reach the coordinator whole',()=>{
 for(const v of [{outcome:'done',summary:{}},{outcome:'done',summary:['x']},{outcome:'done',summary:true},{outcome:'done',summary:' '},{outcome:'done'}])assert.equal(parseWorker('Body.\n```pharness-worker\n'+JSON.stringify(v)+'\n```').state,'review',JSON.stringify(v))
 assert.equal(parseWorker('x'.repeat(5500)+'END\n```pharness-worker\n{"outcome":"done","summary":"s"}\n```').answer.endsWith('END'),true)
 const cutOff=parseWorker('😀'.repeat(13000)).answer;assert.ok(cutOff.endsWith('[… truncated]')&&[...cutOff].length<=12000)
 const tasks=Array.from({length:6},(_,i)=>({...newTask(T('q'+i,[],{title:'t'.repeat(120)}),'alpha'),state:'question',summary:'s'.repeat(600),question:'Q'.repeat(400)+'?END',answer:'a'.repeat(9000)}))
 const text=reportReference({tasks});assert.equal(text.split('?END').length,7);assert.ok(text.length<11500)
 // 六份都到上限也能写入。
 const big=tasks.map(x=>({...x,brief:'字'.repeat(1500),answer:'😀'.repeat(12000),reply:'😀'.repeat(2000)}))
 assert.ok(crewColumn({state:'running',reason:null,hash:null,approved:true,summary:'😀'.repeat(12000),lease:1,tasks:big}))
})

test('a stop from another process prevents a queued worker from calling its assistant',async t=>{
 const f=await setup(t,{tasks:[T('a')]});await f.call('crewPlan',{item:f.id});const x=await f.state('proposed')
 const peer=service(undefined,f.path,{askFirst:true,botAuto:false,secrets:memoryBox(),members:()=>({alpha:{kind:'cli'}}),ask:async()=>assert.fail('peer must not ask')})
 try{
  const approving=f.call('crewApprove',{item:f.id,hash:x.crew.hash}),stopping=peer.handle({op:'crewStop',item:f.id})
  await approving;await stopping;await wait(30)
  assert.equal((await f.get()).crew.state,'stopped');assert.equal(f.workers().length,0)
 }finally{await peer.close()}
})

// 改文件：worker 用注入的 ask 直接写它拿到的目录，其余全部走真实服务与文件系统。
async function editing(t,{worker,tasks=[T('e',[],{scene:'edit'}),T('r',['e'])],...o}={}){
 const seen=[],f=await setup(t,{tasks,members:()=>({alpha:{kind:'codex'},beta:{kind:'claude'},gamma:{kind:'acp'}}),...o,ask:async(id,text,image,dir,meta)=>{
  if(id==='boss')return meta.context.instructions.includes('pharness-plan')?plan(tasks):'Final report'
  const key=JSON.parse(text.split('\n')[1]).title.slice(5);seen.push({key,seat:id,dir,write:meta.write===true,dispatch:meta.dispatch});return worker({key,dir,text})}})
 const project=join(f.root,'project');mkdirSync(project);writeFileSync(join(project,'a.txt'),'one\n');writeFileSync(join(project,'.env'),'K=1')
 await f.call('botUpdate',{id:f.bot,workdir:project});await f.call('decideDir',{project:null,chat:f.bot,allow:true,path:project})
 return Object.assign(f,{project,seen,file:p=>readFileSync(join(project,p),'utf8')})
}
const editWorker=({key,dir})=>{if(key==='e'){writeFileSync(join(dir,'a.txt'),'two\n');writeFileSync(join(dir,'n.txt'),'new\n')}else assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'two\n','the reviewer sees the edited copy');return done()}

test('an edit changes only the copy; the project changes after the user reviews and merges, and undo restores it',async t=>{
 const f=await editing(t,{worker:editWorker});await f.call('crewPlan',{item:f.id})
 const p=await f.state('proposed');assert.ok(['alpha','beta'].includes(p.crew.tasks[0].seat),'only adapters that confine writes may edit')
 await f.approve();const x=await f.state('reported')
 assert.deepEqual(f.seen.map(s=>[s.key,s.write,s.dispatch]),[['e',true,true],['r',false,true]]);assert.ok(f.seen.every(s=>s.dir!==f.project&&s.dir.includes('worker-copies')))
 assert.equal(f.file('a.txt'),'one\n');assert.deepEqual(x.crew.changes.files,[{path:'a.txt',kind:'modified'},{path:'n.txt',kind:'added'}]);assert.equal(x.crew.changes.state,'pending')
 await assert.rejects(f.call('botItemAccept',{id:f.id}),reasonIs('changes_pending'))
 assert.equal((await f.call('crewPlan',{item:f.id})).reason,'changes_pending')
 assert.equal((await f.call('crewMerge',{item:f.id,hash:'0'.repeat(64)})).reason,'diff_changed');assert.equal(f.file('a.txt'),'one\n')
 const d=await f.call('crewDiff',{item:f.id});assert.match(d.files[0].text,/-one\n\+two/)
 const m=await f.call('crewMerge',{item:f.id,hash:d.hash});assert.equal(m.reason,'merged');assert.equal(f.file('a.txt'),'two\n');assert.equal(f.file('n.txt'),'new\n');assert.equal(f.file('.env'),'K=1')
 await assert.rejects(f.call('crewMerge',{item:f.id,hash:d.hash}),reasonIs('crew_active'))
 assert.equal((await f.call('crewUndo',{item:f.id})).reason,'undone');assert.equal(f.file('a.txt'),'one\n')
 assert.equal((await f.call('crewMerge',{item:f.id,hash:d.hash})).reason,'merged')
 assert.equal((await f.call('botItemAccept',{id:f.id})).item.status,'done');assert.equal((await f.call('crewUndo',{item:f.id})).reason,'undone')
})

test('merging refuses when the project moved on; discarding removes the copy',async t=>{
 const f=await editing(t,{worker:editWorker});await f.call('crewPlan',{item:f.id});await f.approve();const x=await f.state('reported')
 writeFileSync(join(f.project,'a.txt'),'mine\n')
 assert.equal((await f.call('crewMerge',{item:f.id,hash:x.crew.changes.hash})).reason,'not_viewed');await f.call('crewDiff',{item:f.id})
 const r=await f.call('crewMerge',{item:f.id,hash:x.crew.changes.hash});assert.equal(r.reason,'conflict');assert.deepEqual(r.conflicts,['a.txt']);assert.equal(f.file('a.txt'),'mine\n');assert.equal(existsSync(join(f.project,'n.txt')),false)
 assert.equal(r.item.crew.changes.state,'pending')
 assert.equal((await f.call('crewDiscard',{item:f.id})).reason,'discarded');assert.deepEqual(readdirSync(join(f.root,'worker-copies')),[])
 await assert.rejects(f.call('crewDiff',{item:f.id}),reasonIs('no_copy'))
})

test('stopping an edit waits for it, keeps what it changed, and never lets a new plan delete it',async t=>{
 let finish;const f=await editing(t,{tasks:[T('e',[],{scene:'edit'})],worker:({dir})=>{writeFileSync(join(dir,'a.txt'),'half\n');return new Promise(r=>{finish=()=>r(done())})}})
 await f.call('crewPlan',{item:f.id});await f.approve();await until(()=>finish);await f.call('crewStop',{item:f.id})
 assert.equal((await f.call('crewPlan',{item:f.id})).reason,'copy_busy');for(const op of ['crewDiff','crewDiscard'])await assert.rejects(f.call(op,{item:f.id}),reasonIs('copy_busy'))
 await assert.rejects(f.call('crewRetry',{item:f.id,key:'e'}),reasonIs('copy_busy'))
 finish();const x=await until(async()=>{const y=await f.get();return y.crew.changes&&y});assert.equal(x.crew.state,'stopped');assert.equal(x.crew.changes.total,1)
 assert.equal((await f.call('crewPlan',{item:f.id})).reason,'changes_pending');assert.equal(f.file('a.txt'),'one\n')
})

test('a merged copy cannot be continued, and another live process cannot take over a merge',async t=>{
 const f=await editing(t,{tasks:[T('e',[],{scene:'edit'}),T('g',['e'],{scene:'edit'})],worker:({dir})=>{writeFileSync(join(dir,'a.txt'),'two\n');return fence('pharness-worker',{outcome:'partial',summary:'half'})}})
 await f.call('crewPlan',{item:f.id});await f.approve();await f.state('stopped');const d=await f.call('crewDiff',{item:f.id});await f.call('crewMerge',{item:f.id,hash:d.hash})
 for(const op of ['crewAccept','crewRetry'])await assert.rejects(f.call(op,{item:f.id,key:'e'}),reasonIs('changes_merged'))
 assert.equal((await f.get()).crew.changes.state,'merged')
 const set=(owner,until)=>{const db=new DatabaseSync(f.path),crew=JSON.parse(db.prepare('SELECT crew FROM bot_items WHERE id=?').get(f.id).crew);Object.assign(crew.changes,{state:'merging',owner,until});db.prepare('UPDATE bot_items SET crew=? WHERE id=?').run(JSON.stringify(crew),f.id);db.close()}
 const peer=async()=>{const p=service(undefined,f.path,{askFirst:true,botAuto:false,secrets:memoryBox()});try{return (await p.handle({op:'botItem',id:f.id})).item.crew.changes.state}finally{await p.close()}}
 set(process.ppid,Date.now()+60000);assert.equal(await peer(),'merging');await assert.rejects(f.call('crewUndo',{item:f.id}),reasonIs('crew_active'))
 set(process.ppid,Date.now()-1);assert.equal(await peer(),'interrupted')
})

test('automatic edits touch only the copy, never overlap, and need a working directory and a confined adapter',async t=>{
 const tasks=[T('e',[],{scene:'edit'}),T('g',[],{scene:'edit'}),T('q')];let live=0,max=0
 const f=await editing(t,{tasks,rule:'allow',worker:async({key,dir})=>{if(key!=='q'){max=Math.max(max,++live);await wait(15);writeFileSync(join(dir,key+'.txt'),key);live--}return done()}})
 await f.call('crewPlan',{item:f.id});const x=await f.state('reported');assert.equal(existsSync(join(f.project,'e.txt')),false,'the project changes only when the user merges');assert.equal(max,1);assert.equal(x.crew.changes.total,2)
 assert.equal(f.seen.find(s=>s.key==='q').dir,f.project,'unrelated readers keep the project')
 const g=await editing(t,{worker:editWorker,members:()=>({gamma:{kind:'acp'},web:{kind:'http'}})});await g.call('crewPlan',{item:g.id});assert.equal((await g.state('stopped')).crew.reason,'no_member')
 const h=await setup(t,{tasks:[T('e',[],{scene:'edit'})],members:()=>({alpha:{kind:'codex'}})});await h.call('crewPlan',{item:h.id});assert.equal((await h.state('stopped')).crew.reason,'no_member')
})

test('a failed edit still shows what it left behind, and an interrupted merge is reported after restart',async t=>{
 const f=await editing(t,{tasks:[T('e',[],{scene:'edit'})],worker:({dir})=>{writeFileSync(join(dir,'a.txt'),'half\n');throw Error('boom')}})
 await f.call('crewPlan',{item:f.id});await f.approve();const x=await f.state('reported')
 assert.equal(x.crew.tasks[0].state,'failed');assert.equal(x.crew.changes.total,1);assert.equal(f.file('a.txt'),'one\n')
 await f.close();writeFileSync(join(f.project,'a.txt'),'half\n')
 const db=new DatabaseSync(f.path),crew=JSON.parse(db.prepare('SELECT crew FROM bot_items WHERE id=?').get(f.id).crew);crew.changes.state='merging';db.prepare('UPDATE bot_items SET crew=? WHERE id=?').run(JSON.stringify(crew),f.id);db.close()
 const next=service(undefined,f.path,{askFirst:true,botAuto:false,secrets:memoryBox(),members:()=>({alpha:{kind:'codex'}}),ask:async()=>'x'})
 try{
  assert.equal((await next.handle({op:'botItem',id:f.id})).item.crew.changes.state,'interrupted')
  assert.equal((await next.handle({op:'crewUndo',item:f.id})).reason,'undone');assert.equal(f.file('a.txt'),'one\n')
 }finally{await next.close()}
})

test('the page offers merge only for the diff on screen, escapes it, and follows the real outcome',async t=>{
 const {botActions,botWorkItemsHtml}=await import('./public/app.js'),{setLangValue}=await import('./public/i18n.js')
 setLangValue('en');t.after(()=>setLangValue('en'))
 const f=await editing(t,{worker:({key,dir})=>{if(key==='e')writeFileSync(join(dir,'a.txt'),'<img src=x>\n');return done()}}),told=[]
 await f.call('crewPlan',{item:f.id});await f.approve();await f.state('reported')
 const ui=botActions({rpc:m=>f.api.handle(m),tell:m=>told.push(m),ask:async()=>true,dialog:()=>null,refresh:async()=>{},pageBot:()=>f.bot,timer:{set:()=>0,clear:()=>{}}})
 const html=async()=>{await ui.reload();return botWorkItemsHtml(f.bot,ui.itemsOf(f.bot),ui.view(f.bot))}
 const press=async act=>{const tag=(await html()).match(new RegExp('<button[^>]*data-bot="'+act+'"[^>]*>'));assert.ok(tag&&!tag[0].includes(' disabled'),act);const dataset={};for(const [,k,v] of tag[0].matchAll(/data-([a-z]+)="([^"]*)"/g))dataset[k]=v;return ui.click({dataset})}
 await ui.load();const first=await html();for(const act of ['crewMerge','itemAccept','crewPlan'])assert.equal(first.includes('data-bot="'+act+'"'),false,act+' waits for the changes')
 await press('crewDiff');const seen=await html();assert.ok(seen.includes('+&lt;img src=x&gt;')&&!seen.includes('<img src=x>')&&seen.includes('data-bot="crewMerge"'))
 await press('crewMerge');assert.match(told.at(-1),/Merged into the project/);assert.equal(f.file('a.txt'),'<img src=x>\n')
 await press('crewUndo');assert.match(told.at(-1),/undone/);assert.equal(f.file('a.txt'),'one\n')
 writeFileSync(join(f.project,'a.txt'),'mine\n');await press('crewMerge');assert.match(told.at(-1),/a\.txt/);assert.equal(f.file('a.txt'),'mine\n')
})

test('three failed attempts stop retries',async t=>{
 const f=await setup(t,{tasks:[T('a')],worker:()=>{throw Error('boom')}})
 await f.call('crewPlan',{item:f.id});await f.approve();await f.state('reported')
 for(let i=0;i<2;i++){f.tick(60000);await f.call('crewRetry',{item:f.id,key:'a'});await f.state('reported')}
 f.tick(60000);await assert.rejects(f.call('crewRetry',{item:f.id,key:'a'}),reasonIs('attempt_limit'));assert.equal(f.workers().length,3)
})

test('stop, pause and close abort workers and drop late results',async t=>{
 for(const [op,args,reason] of [['crewStop',f=>({item:f.id}),'canceled'],['botItemPause',f=>({id:f.id,paused:true}),'paused'],['botPause',f=>({id:f.bot,paused:true}),'paused'],['botItemClose',f=>({id:f.id}),'canceled']]){
  let release;const f=await setup(t,{tasks:[T('a'),T('b',['a'])],worker:()=>new Promise(r=>{release=()=>r(done('late'))})})
  await f.call('crewPlan',{item:f.id});await f.approve();await until(()=>release)
  await f.call(op,args(f))
  const x=await f.get();assert.equal(x.crew.state,'stopped',op);assert.equal(x.crew.reason,reason);assert.equal(f.workers()[0].signal.aborted,true)
  release();await wait(20)
  const later=await f.get();assert.deepEqual(later.crew.tasks.map(y=>[y.state,y.answer]),[['failed',''],['waiting','']],op);assert.equal(f.workers().length,1)
  assert.deepEqual((await f.call('botState')).bots[0].workers,[])
 }
})

test('rules decide: deny never plans, allow starts without a separate approval, an unapproved plan cannot be retried in',async t=>{
 const deny=await setup(t,{rule:'deny'});assert.equal((await deny.call('crewPlan',{item:deny.id})).reason,'deny');assert.equal(deny.log.length,0)
 // 有不能强制只读的席位（ACP）时，允许规则也要等用户批准。
 const gated=await setup(t,{rule:'allow',members:()=>({beta:{kind:'acp',provider:'b'}})});await gated.call('crewPlan',{item:gated.id});const held0=await gated.state('proposed');assert.ok(held0.crew.tasks.some(x=>x.seat==='beta'));await wait(20);assert.equal(gated.workers().length,0)
 const allow=await setup(t,{rule:'allow',members:()=>({alpha:{kind:'codex'},gamma:{kind:'claude'}})});await allow.call('crewPlan',{item:allow.id});assert.equal((await allow.state('reported')).crew.budget.used,3)
 const held=await setup(t);await held.call('crewPlan',{item:held.id});await held.state('proposed');await held.call('crewStop',{item:held.id})
 for(const op of ['crewRetry','crewAnswer'])await assert.rejects(held.call(op,{item:held.id,key:'a',answer:'x'}),reasonIs('crew_task_invalid'))
 assert.equal(held.workers().length,0)
})

test('an unusable plan or a failed report ends in a usable state',async t=>{
 const bad=await setup(t,{boss:()=>'I will just do it myself.'});await bad.call('crewPlan',{item:bad.id})
 const x=await bad.state('stopped');assert.equal(x.crew.reason,'plan_invalid');assert.equal(x.status,'needs_you')
 const f=await setup(t,{boss:text=>{if(text.includes('pharness-plan'))return plan([T('a')]);throw Error('boom')}})
 await f.call('crewPlan',{item:f.id});await f.approve();const y=await f.state('reported')
 assert.equal(y.crew.reason,'report_failed');assert.ok(y.crew.summary.includes('found a'))
})

test('the shared 24-hour budget stops extra starts without hiding them',async t=>{
 const f=await setup(t,{tasks:[T('a')]})
 for(let i=0;i<5;i++){await f.call('crewPlan',{item:f.id});assert.equal((await f.approve()).started,1);await f.state('reported')}
 await f.call('crewPlan',{item:f.id}).catch(()=>{})
 const x=await f.get();if(x.crew.state!=='reported'){const y=await f.state('proposed');assert.equal((await f.call('crewApprove',{item:f.id,hash:y.crew.hash})).reason,'budget_limit')}
 assert.equal(f.workers().length,5)
})

test('closing the app interrupts honestly; the crew is retryable after restart',async t=>{
 const f=await setup(t,{tasks:[T('a')],worker:()=>new Promise(()=>{})})
 await f.call('crewPlan',{item:f.id});await f.approve();await until(()=>f.workers().length)
 await f.close()
 const next=service(undefined,f.path,{askFirst:true,botAuto:false,secrets:memoryBox(),members:()=>({alpha:{kind:'cli'}}),ask:async id=>id==='boss'?'Final report':done('again')})
 try{
  const get=async()=>(await next.handle({op:'botItem',id:f.id})).item
  assert.deepEqual([(await get()).crew.state,(await get()).crew.reason],['stopped','interrupted'])
  await next.handle({op:'crewRetry',item:f.id,key:'a'})
  await until(async()=>(await get()).crew.state==='reported');assert.equal((await get()).crew.tasks[0].summary,'again')
 }finally{await next.close()}
})

test('the page drives the whole loop against the real service and shows only accepted actions',async t=>{
 const {botActions,botWorkItemsHtml}=await import('./public/app.js'),{setLangValue}=await import('./public/i18n.js')
 setLangValue('en');t.after(()=>setLangValue('en'))
 let release;const f=await setup(t,{tasks:[T('a')],worker:()=>new Promise(r=>{release=()=>r(done('<b>found</b>'))})}),told=[]
 const ui=botActions({rpc:m=>f.api.handle(m),tell:m=>told.push(m),ask:async()=>true,dialog:()=>null,refresh:async()=>{},pageBot:()=>f.bot,timer:{set:()=>0,clear:()=>{}}})
 const html=async()=>{await ui.reload();return botWorkItemsHtml(f.bot,ui.itemsOf(f.bot),{itemEvents:ui.view(f.bot).itemEvents})}
 const press=async act=>{
  const page=await html(),tag=page.match(new RegExp('<button[^>]*data-bot="'+act+'"[^>]*>'))
  assert.ok(tag&&!tag[0].includes(' disabled'),act+' is offered')
  const dataset={};for(const [,k,v] of tag[0].matchAll(/data-([a-z]+)="([^"]*)"/g))dataset[k]=v
  return ui.click({dataset})
 }
 await ui.load();assert.ok(!(await html()).includes('data-bot="crewPlan"'),'splitting is not a manual choice');await f.call('crewPlan',{item:f.id});await f.state('proposed')
 assert.ok((await html()).includes('Check a'),'the full brief is shown before approval')
 await press('crewStop');assert.equal((await f.get()).crew.state,'stopped')
 await press('crewPlan');await f.state('proposed');assert.equal(await press('crewApprove'),true,told.join('|'));assert.match(told.at(-1),/1 workers? started/)
 await until(()=>release);const running=await html()
 assert.ok(!running.includes('data-bot="itemRun"')&&!running.includes('data-bot="itemEdit"')&&running.includes('data-bot="crewStop"'))
 release();await f.state('reported');const last=await html()
 assert.ok(last.includes('Final report')&&last.includes('&lt;b&gt;found')&&!last.includes('<b>found</b>'))
 await press('itemAccept');assert.equal((await f.get()).status,'done',told.join('|'))
})
