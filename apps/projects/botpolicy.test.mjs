import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {resolvePolicy} from './access.mjs'

async function setup(t,kind,reply=()=>'ok'){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-policy-')),metas=[],file=join(root,'t.sqlite');let clock=Date.parse('2026-12-01T08:00:00Z')
 const api=service(undefined,file,{askFirst:true,botAuto:false,botCooldownMs:0,secrets:memoryBox(),botClock:()=>clock,members:()=>({main:{kind,provider:'x'}}),
  ask:async(id,text,image,dir,meta)=>{metas.push({policy:meta.policy,attended:meta.attended,dispatch:meta.dispatch,desktop:meta.desktop});return reply(metas.length)}})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const call=(op,args={})=>api.handle({op,...args}),bot=(await call('botCreate',{name:'B',model:'main'})).id
 const settle=async()=>{for(let i=0;i<6000;i++){await wait(5);const m=(await call('state',{scope:'standalone',chat:bot})).messages;if(!m.some(x=>x.role==='pending'))return m}throw Error('timeout')}
 return {api,file,root,call,bot,metas,settle,tick:ms=>{clock+=ms}}
}

test('policy matrix: edits need a real sandbox, unknown is denied, approval-gated assistants need a person',()=>{
 const row=(kind,...a)=>resolvePolicy(kind,...a)
 for(const kind of ['codex','claude']){assert.equal(row(kind,'read',{attended:false}),'allow');assert.equal(row(kind,'copy_edit'),'allow')}
 for(const kind of ['agy','qoder','zcode','openclaw','something-new']){assert.equal(row(kind,'read'),'unsupported');assert.equal(row(kind,'copy_edit'),'unsupported');assert.equal(row(kind,'chat'),'allow')}
 assert.deepEqual([row('acp','read'),row('acp','read',{attended:false}),row('acp','copy_edit')],['allow','needs_human','unsupported'])
 for(const policy of [undefined,null,'','write','READ'])assert.equal(row('codex',policy),'deny')
})

test('a Bot main assistant is read-only from every entry; ordinary chats keep the user mode',async t=>{
 const f=await setup(t,'claude')
 await f.call('ask',{project:null,chat:f.bot,agent:'main',text:'hi'});await f.settle()
 await f.call('botRunNow',{bot:f.bot});await f.settle()
 await f.call('botScheduleAdd',{bot:f.bot,rule:'every 1h'});f.tick(3700000);await f.call('botTick');await f.settle()
 assert.deepEqual(f.metas,[true,true,false].map(attended=>({policy:'read',attended,dispatch:undefined,desktop:false})))
 const made=await f.call('newStandalone'),chat=made?.id??made
 await f.call('ask',{project:null,chat,agent:'main',text:'hi'});for(let i=0;i<6000&&f.metas.length<4;i++)await wait(5)
 assert.equal(f.metas[3].policy,'chat')
})

test('desktop tools need this conversation\'s own grant and never reach a scheduled run',async t=>{
 const f=await setup(t,'claude'),db=new DatabaseSync(f.file)
 try{db.prepare("INSERT INTO desktop_grants(chat,level,updated) VALUES(?,'control',1)").run(f.bot)}finally{db.close()}
 await f.call('ask',{project:null,chat:f.bot,agent:'main',text:'hi'});await f.settle()
 await f.call('botScheduleAdd',{bot:f.bot,rule:'every 1h'});f.tick(3700000);await f.call('botTick');await f.settle()
 assert.deepEqual(f.metas.map(m=>m.desktop),[true,false])
})

test('an assistant without a read-only mode is refused before anything is written',async t=>{
 const f=await setup(t,'agy')
 await assert.rejects(f.call('ask',{project:null,chat:f.bot,agent:'main',text:'hi'}),/只读模式/)
 await assert.rejects(f.call('botRunNow',{bot:f.bot}),/只读模式/)
 assert.equal(f.metas.length,0);assert.equal((await f.call('state',{scope:'standalone',chat:f.bot})).messages.length,0)
})

test('an approval-gated assistant runs when asked, and a scheduled run is skipped with the reason',async t=>{
 const f=await setup(t,'acp')
 await f.call('ask',{project:null,chat:f.bot,agent:'main',text:'hi'});await f.settle();assert.equal(f.metas.length,1)
 await f.call('botScheduleAdd',{bot:f.bot,rule:'every 1h'});f.tick(3700000);await f.call('botTick');await wait(30)
 assert.equal(f.metas.length,1)
 const {runs}=await f.call('botRuns',{id:f.bot,bot:f.bot});assert.equal(runs[0].status,'skipped');assert.match(runs[0].error,/没有人在场/)
})

const fence=(name,v)=>'Text\n```'+name+'\n'+JSON.stringify(v)+'\n```'
const progress=n=>fence('pharness-review',{verdict:n===1?'progress':'done',evidence:['x'],next:{title:'Next',brief:'Go on'}})
const until=async fn=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout')}
const grant=f=>{const db=new DatabaseSync(f.file);try{db.prepare("INSERT INTO desktop_grants(chat,level,updated) VALUES(?,'control',1)").run(f.bot)}finally{db.close()}}

test('an automatic continuation counts as unattended: approval-gated assistants stop, others lose desktop tools',async t=>{
 for(const kind of ['acp','claude']){
  const f=await setup(t,kind,progress);grant(f);await f.call('botRulesUpdate',{bot:f.bot,rules:{'run.continue':'allow'}})
  await f.call('botUpdate',{id:f.bot,workdir:f.root});await f.call('decideDir',{project:null,chat:f.bot,allow:true,path:f.root})
  const {item}=await f.call('botItemCreate',{bot:f.bot,title:'Goal',done_means:'x',checks:[{type:'path_exists',path:'t.sqlite'}]});await f.call('botItemRun',{id:item.id})
  const end=await until(async()=>{const x=(await f.call('botItem',{id:item.id})).item;return x.status==='needs_you'&&x})
  if(kind==='claude'){assert.deepEqual(f.metas.map(m=>[m.attended,m.desktop]),[[true,true],[false,false]]);continue}
  assert.equal(f.metas.length,1);assert.equal(end.question.reason,'continue_blocked');assert.match(end.question.text,/没有人在场/)
  await f.call('botItemAnswer',{id:item.id,answer:['继续一轮']});await until(()=>f.metas.length===2);assert.equal(f.metas[1].attended,true,'a click counts as a person')
 }
})

test('planning and reporting never receive desktop tools, and an approval-gated coordinator does not report by itself',async t=>{
 const f=await setup(t,'acp',n=>n===1?fence('pharness-plan',{tasks:[{key:'a',title:'Read',brief:'Read',scene:'check',after:[]}]}):fence('pharness-worker',{outcome:'done',summary:'ok'}))
 grant(f);const {item}=await f.call('botItemCreate',{bot:f.bot,title:'Goal',done_means:'x',kind:'goal'}),crew=async()=>(await f.call('botItem',{id:item.id})).item.crew
 await f.call('crewPlan',{item:item.id});const plan=await until(async()=>{const c=await crew();return c?.state==='proposed'&&c})
 assert.deepEqual([f.metas[0].attended,f.metas[0].desktop],[true,false])
 await f.call('crewApprove',{item:item.id,hash:plan.hash});const c=await until(async()=>{const x=await crew();return x.state==='reported'&&x})
 assert.equal(c.reason,'report_needs_human');assert.equal(f.metas.length,2,'plan and worker only')
})
