import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {spawn} from 'node:child_process'
import {DatabaseSync} from 'node:sqlite'
import {service} from './service.mjs'
import {memoryBox,openStore} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
const step=kind=>'检查过了。\nSTEP: '+kind

function make(root,db,script,opts={}){
  const bodies=[];let turn=0
  const api=service(undefined,db,{botAuto:false,permanentAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,...opts,
    memoryRoot:join(root,'memory'),modelProbe:false,commandAskMs:2000,
    fetch:opts.fetch??(async(url,q)=>{
      if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
      bodies.push(JSON.parse(q.body))
      const m=script[Math.min(turn++,script.length-1)]
      if(typeof m==='function')return m(url,q)
      return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}})
  })
  const c=(op,a={})=>api.handle({op,...a})
  return {api,c,bodies}
}

async function boot(t,{script=[step('progress')],opts={}}={}){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-permanent-')),dir=join(root,'docs'),db=join(root,'t.sqlite')
  mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容\n')
  const f=make(root,db,script,opts)
  t.after(async()=>{try{await f.api.close()}catch{};try{rmSync(root,{recursive:true,force:true})}catch{}})
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:dir,allow:true})
  await f.c('setTools',{shell:'ask'})
  // 预算要能覆盖一次请求的估算：覆盖不了的额度在发起前就会被拒绝（见下一个测试）。
  const create=(over={})=>f.c('permanentCreate',{project:null,chat,title:'保持文档与代码一致',goal:'检查 a.txt 与说明是否一致',budget:20000,maxSteps:10,attended:true,...over})
  const get=async id=>(await f.c('permanentGet',{job:id}))
  return {...f,root,dir,db,chat,create,get}
}

test('a permanent job is created only while someone is present, and its limits are checked',async t=>{
  const f=await boot(t)
  await assert.rejects(f.c('permanentCreate',{project:null,chat:f.chat,title:'x',goal:'y',budget:5000}),/有人在场/)
  await assert.rejects(f.create({budget:10}),/至少 1000/)
  await assert.rejects(f.create({maxSteps:-1}),/步数上限不正确/)
  await assert.rejects(f.create({title:'  '}),/标题和目标/)
  const {id}=await f.create()
  const {job,events}=await f.get(id)
  assert.equal(job.status,'active')
  assert.equal(job.steps,0)
  assert.equal(job.budget_spent,0)
  assert.equal(events.at(-1).type,'created')
  assert.equal((await f.c('permanentList')).jobs.length,1)
})

test('one step is a read-only check that records evidence and schedules the next step',async t=>{
  const f=await boot(t,{script:[[call('1','read_file',{path:'a.txt'})],step('progress')]})
  const {id}=await f.create()
  assert.deepEqual(await f.c('permanentTick',{job:id}),{stepped:[id]})
  const {job,events}=await f.get(id)
  assert.equal(job.steps,1)
  assert.equal(job.status,'active')
  assert.match(job.checkpoint,/检查过了/)
  assert.ok(job.next_at>Date.now(),'the next step is not due immediately')
  assert.ok(events.some(e=>e.type==='progress'))
  const names=(f.bodies.at(-1).tools??[]).map(x=>x.function?.name)
  for(const gone of ['run_command','write_file','edit_file','move_file','delete_file','web_search','open_page'])assert.ok(!names.includes(gone),gone+' is not offered to an unattended step')
  assert.ok(names.includes('read_file'))
  const runs=(await f.c('chatRuns',{chat:f.chat})).runs
  assert.equal(runs.at(-1).origin,'permanent')
  assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'内容\n','the real folder is untouched')
})

test('idle steps change direction and keep going, resting longer only after several in a row',async t=>{
  const f=await boot(t,{script:[step('idle')]})
  const {id}=await f.create()
  await f.c('permanentTick',{job:id})
  await f.c('permanentTick',{job:id})
  let {job}=await f.get(id)
  assert.equal(job.idle_streak,2)
  assert.equal(job.checkpoint.split('[换方向]').length-1,1,'the change of direction is recorded once')
  assert.match(JSON.stringify(f.bodies.at(-1)),/最近 1 步没有新进展/)
  assert.equal(job.status,'active')
  assert.ok(job.next_at<Date.now()+120000,'the next direction is tried soon')
  await f.c('permanentTick',{job:id})
  ;({job}=await f.get(id))
  assert.equal(job.status,'active','idle steps never stop the job')
  assert.ok(job.next_at>Date.now()+600000,'after several idle steps it looks less often')
  const before=f.bodies.length
  await f.c('permanentTick',{job:id})
  assert.ok(f.bodies.length>before)
})

test('a failed step backs off, and the job blocks when the step limit is reached',async t=>{
  const f=await boot(t,{script:[()=>({ok:false,status:500,json:async()=>({error:{message:'boom'}})})]})
  const {id}=await f.create({maxSteps:2})
  await f.c('permanentTick',{job:id})
  let {job,events}=await f.get(id)
  assert.equal(job.steps,1)
  assert.equal(job.status,'active')
  assert.ok(job.last_error.length>0)
  assert.ok(job.next_at>Date.now())
  assert.ok(events.some(e=>e.type==='failed'))
  await f.c('permanentTick',{job:id})
  ;({job,events}=await f.get(id))
  assert.equal(job.status,'blocked')
  assert.equal(job.last_error,'steps')
  assert.ok(events.some(e=>e.type==='status'&&JSON.parse(e.data).reason==='steps'))
})

test('an exhausted token budget blocks the job and no further step is started',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create({budget:1000})
  await f.c('permanentStep',{job:id,kind:'progress',text:'已经用掉预算',usage:{input:1200,output:0}})
  const before=f.bodies.length
  await f.c('permanentTick',{job:id})
  const {job,events}=await f.get(id)
  assert.equal(job.status,'blocked')
  assert.equal(job.last_error,'budget')
  assert.equal(job.budget_spent,1200)
  assert.equal(f.bodies.length,before,'no model call is made once the budget is gone')
  assert.ok(events.some(e=>e.type==='status'&&JSON.parse(e.data).reason==='budget'))
})

test('a step the remaining budget cannot cover is never sent, and the job stops with the reason',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create({budget:1000})
  const before=f.bodies.length
  await f.c('permanentTick',{job:id})
  const {job,events}=await f.get(id)
  assert.equal(f.bodies.length,before,'no request is sent when the remaining budget cannot cover it')
  assert.equal(job.budget_spent,0)
  assert.equal(job.status,'blocked')
  assert.equal(job.last_error,'budget')
  assert.ok(events.some(e=>e.type==='status'&&JSON.parse(e.data).reason==='budget'))
})

test('a failed attempt is billed from the run ledger instead of being free',async t=>{
  const f=await boot(t,{script:[()=>({ok:false,status:500,json:async()=>({error:{message:'boom'}})})]})
  const {id}=await f.create()
  await f.c('permanentTick',{job:id})
  const {job}=await f.get(id)
  assert.equal(job.steps,1)
  assert.ok(job.budget_spent>0,'a failed attempt still costs tokens')
  const runs=(await f.c('chatRuns',{chat:f.chat})).runs
  assert.ok((runs.at(-1).usage?.input??0)+(runs.at(-1).usage?.output??0)>0)
})

test('a claim held by a live process survives a restart; a dead owner is recovered',async t=>{
  const f=await boot(t)
  const {id}=await f.create()
  const storeUrl=new URL('./store.mjs',import.meta.url).href
  const file=join(f.root,'claim.mjs')
  writeFileSync(file,`import {openStore} from ${JSON.stringify(storeUrl)}\nconst st=openStore(${JSON.stringify(f.db)})\nconst r=st.call({op:'permanentClaim',job:${id}})\nprocess.stdout.write(JSON.stringify(r)+'\\n')\nsetTimeout(()=>{},120000)\n`)
  const child=spawn(process.execPath,[file],{stdio:['ignore','pipe','pipe']})
  t.after(()=>{try{child.kill()}catch{}})
  const line=await new Promise((res,rej)=>{
    let buf=''
    child.stdout.on('data',d=>{buf+=d;if(buf.includes('\n'))res(buf.trim())})
    child.on('error',rej)
    setTimeout(()=>rej(Error('the claiming process did not answer')),30000)
  })
  assert.equal(JSON.parse(line).claimed,true)
  const kept=await f.c('permanentRecover')
  assert.equal(kept.recovered,0,'a live owner keeps its claim')
  assert.equal((await f.get(id)).job.running,1)
  child.kill()
  await new Promise(r=>child.once('exit',r))
  const after=await f.c('permanentRecover')
  assert.equal(after.recovered,1,'a dead owner is recovered')
  assert.equal((await f.get(id)).job.running,0)
})

test('pause, resume and stop are user decisions that a late step cannot overwrite',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create()
  assert.equal((await f.c('permanentPause',{job:id})).status,'paused')
  assert.equal((await f.c('permanentResume',{job:id})).status,'active')
  await f.c('permanentMark',{job:id,running:1})
  await f.c('permanentPause',{job:id})
  const late=await f.c('permanentStep',{job:id,kind:'progress',text:'迟到的一步'})
  assert.equal(late.discarded,true)
  assert.equal((await f.get(id)).job.status,'paused')
  assert.equal((await f.get(id)).job.running,0)
  const other=await f.create({title:'第二个任务'})
  assert.equal((await f.c('permanentStop',{job:other.id})).status,'stopped')
  await assert.rejects(f.c('permanentResume',{job:other.id}),/已经结束/)
})

test('a note from the user joins the checkpoint without changing the status',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create()
  await f.c('permanentNote',{job:id,note:'先看 README'})
  const {job,events}=await f.get(id)
  assert.match(job.checkpoint,/\[用户要求\] 先看 README/)
  assert.equal(job.status,'active')
  assert.ok(events.some(e=>e.type==='note'))
  await assert.rejects(f.c('permanentNote',{job:id,note:'   '}),/不能为空/)
})

test('a job left running by a crashed process is recovered on the next start',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create()
  await f.c('permanentMark',{job:id,running:1})
  await f.api.close()
  const g=make(f.root,f.db,[step('progress')],{permanentAuto:true})
  t.after(async()=>{try{await g.api.close()}catch{}})
  const {job,events}=await g.c('permanentGet',{job:id})
  assert.equal(job.running,0)
  assert.ok(events.some(e=>e.type==='recovered'))
  assert.deepEqual(await g.c('permanentTick',{job:id}),{stepped:[id]})
  assert.equal((await g.c('permanentGet',{job:id})).job.steps,1)
})

test('the scheduler steps only due jobs, and never two steps at once',async t=>{
  const f=await boot(t,{script:[step('progress')]})
  const {id}=await f.create()
  // 新建即可推进；推进一步后下次时间在未来，无参数推进不会再碰它。
  assert.deepEqual(await f.c('permanentTick',{job:id}),{stepped:[id]})
  const before=f.bodies.length
  assert.deepEqual(await f.c('permanentTick'),{stepped:[]},'a job that is not due yet is left alone')
  assert.equal(f.bodies.length,before)
  await f.c('permanentNote',{job:id,note:'现在检查一次'})
  assert.deepEqual(await f.c('permanentTick'),{stepped:[id]})
  await f.c('permanentMark',{job:id,running:1})
  assert.deepEqual(await f.c('permanentTick'),{stepped:[]},'a job that is already running is not started twice')
  assert.equal((await f.get(id)).job.steps,2)
})

test('an enabled scheduler steps due jobs on its own and stops when the service closes',async t=>{
  const f=await boot(t,{script:[step('progress')],opts:{permanentAuto:true,permanentInterval:20}})
  const {id}=await f.create()
  await f.c('permanentNote',{job:id,note:'开始'})
  for(let i=0;i<3000&&(await f.get(id)).job.steps<1;i++)await new Promise(r=>setTimeout(r,10))
  assert.equal((await f.get(id)).job.steps,1,'the background scheduler ran the due step')
  await f.api.close()
  const after=f.bodies.length
  await new Promise(r=>setTimeout(r,120))
  assert.equal(f.bodies.length,after,'a closed service makes no further model call')
})

test('a permanent job travels with a backup, paused until the user continues it',()=>{
  const source=openStore(':memory:'),target=openStore(':memory:')
  try{
    const chat=source.call({op:'newStandalone'})
    const {id}=source.call({op:'permanentCreate',project:null,chat,title:'一致性',goal:'检查',budget:5000,maxSteps:5})
    source.call({op:'permanentMark',job:id,running:1})
    const data=source.exportTables()
    assert.equal(data.permanent_jobs.length,1)
    assert.ok(data.permanent_events.length>=1,'the event trail travels with the job')
    target.importTables({data})
    const jobs=target.call({op:'permanentList'}).jobs
    assert.equal(jobs.length,1)
    assert.equal(jobs[0].running,0)
    assert.equal(jobs[0].status,'paused','it waits for the user instead of starting by itself on this computer')
    assert.equal(jobs[0].title,'一致性')
    target.call({op:'permanentResume',job:jobs[0].id})
    assert.equal(target.call({op:'permanentList'}).jobs[0].status,'active')
  }finally{source.close();target.close()}
})

test('an unattended run can look up the weather for where the computer is, and nowhere the task did not name',async t=>{
  const asked=[],weather={forecast:async o=>{asked.push(o.place);return {ok:true,text:'晴 20°C'}}}
  const f=await boot(t,{script:[[call('1','weather',{place:'火星'})],[call('2','weather',{})],step('progress')],opts:{weather}})
  const {id}=await f.create({goal:'每天早上播报天气'})
  await f.c('permanentTick',{job:id})
  const names=f.bodies[0].tools.map(x=>x.function.name)
  assert.ok(names.includes('weather'));assert.ok(!names.includes('web_search'))
  assert.deepEqual(asked,[undefined],'the guessed city never leaves the computer')
  assert.match(JSON.stringify(f.bodies.at(-1).messages),/晴 20°C/)
  const plain=await f.create({title:'整理文档'})
  await f.c('permanentTick',{job:plain.id})
  assert.ok(!f.bodies.at(-1).tools.some(x=>x.function.name==='weather'),'a job that never mentions the weather cannot look up the location')
  await f.c('setWebSearch',{on:false})
  await f.c('permanentTick',{job:id})
  assert.ok(!(f.bodies.at(-1).tools??[]).some(x=>x.function.name==='weather'),'turning web access off turns the weather off too')
})

const refuse=(status,error)=>({ok:false,status,json:async()=>({error}),text:async()=>JSON.stringify({error})})
const reply=content=>({ok:true,status:200,json:async()=>({choices:[{message:{content}}],usage:{prompt_tokens:5,completion_tokens:1}})})

test('without limits a job runs far past twenty steps; repeating the same words is not progress',async t=>{
  let n=0
  const f=await boot(t,{script:[()=>reply('检查了第 '+(++n)+' 处。\nSTEP: progress')]})
  const {id}=await f.create({budget:undefined,maxSteps:undefined})
  for(let i=0;i<25;i++)await f.c('permanentTick',{job:id})
  const {job}=await f.get(id)
  assert.deepEqual([job.status,job.steps,job.budget,job.max_steps,job.idle_streak],['active',25,0,0,0])
  await f.c('permanentStep',{job:id,kind:'progress',text:'检查了第 25 处。\nSTEP: progress'})
  assert.equal((await f.get(id)).job.idle_streak,1,'the same report again counts as idle')
})

test('one model out of quota hands the step to the next; the job stops only when none is left',async t=>{
  const out=new Set(['m1','m2']),used=[]
  const f=await boot(t,{opts:{fetch:async(url,q)=>{
    if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:url.startsWith('https://x.')?[{id:'gpt-test'}]:[{id:'m1'},{id:'m2'},{id:'m3'}]})}
    const model=JSON.parse(q.body).model;used.push(model)
    return model==='gpt-test'||out.has(model)?refuse(429,{message:'daily quota exceeded for this model'}):reply('看过了 '+used.length+'\nSTEP: progress')
  }}})
  await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k2'})
  const {id}=await f.create({budget:undefined,maxSteps:undefined})
  await f.c('permanentTick',{job:id})
  let {job}=await f.get(id)
  assert.deepEqual([job.status,job.steps,job.last_error],['active',1,''])
  assert.equal(used.at(-1),'m3')
  const info=await f.c('modelInfo');assert.equal(info.connections.find(c=>c.base.includes('y.test')).status,'active','a connection stays while one of its models still works')
  out.add('m3')
  await f.c('permanentTick',{job:id})
  ;({job}=await f.get(id))
  assert.deepEqual([job.status,job.steps,job.last_error],['blocked',1,'quota'])
  const before=used.length
  await f.c('permanentResume',{job:id});await f.c('permanentTick',{job:id})
  assert.equal((await f.get(id)).job.last_error,'quota');assert.equal(used.length,before,'nothing is sent while every model is still out')
})

test('quota running out in the middle of a step keeps the work already done',async t=>{
  const seen=[]
  const f=await boot(t,{opts:{fetch:async(url,q)=>{
    if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:url.startsWith('https://x.')?'gpt-test':'gpt-other'}]})}
    const body=JSON.parse(q.body),tool=body.messages.some(m=>m.role==='tool');seen.push([body.model,tool])
    if(!tool)return {ok:true,status:200,json:async()=>({choices:[{message:{content:null,tool_calls:[call('1','read_file',{path:'a.txt'})]}}],usage:{prompt_tokens:5,completion_tokens:1}})}
    return body.model===seen[0][0]?refuse(402,{message:'insufficient balance'}):reply('读到内容。\nSTEP: done')
  }}})
  await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k2'})
  const {id}=await f.create({budget:undefined,maxSteps:undefined})
  await f.c('permanentTick',{job:id})
  assert.equal((await f.get(id)).job.status,'done')
  assert.equal(seen.length,3,'the file is not read a second time');assert.notEqual(seen[2][0],seen[0][0])
  assert.equal((await f.c('chatRuns',{chat:f.chat})).runs.length,1)
})

test('when every connected model is out, an installed read-only assistant takes over, and its own limit ends the job',async t=>{
  const asked=[];let spent=false
  const f=await boot(t,{script:[()=>refuse(402,{message:'insufficient balance'})],opts:{
    members:()=>({codex:{kind:'codex',short:'Codex'},pi:{kind:'cli',short:'Pi'}}),
    ask:async(agent,_text,_image,_dir,meta)=>{asked.push([agent,meta.policy]);if(spent)throw Object.assign(Error('usage limit'),{quotaResult:{kind:'quota',exhausted:true,confidence:'explicit',resetAt:Date.now()+3600000}});return '本机助手看过了。\nSTEP: progress'}}})
  const {id}=await f.create({budget:undefined,maxSteps:undefined})
  await f.c('permanentTick',{job:id})
  let {job}=await f.get(id)
  assert.deepEqual(asked,[['codex','read']],'only an assistant with an enforced read-only mode is used')
  assert.deepEqual([job.status,job.steps],['active',1])
  spent=true
  await f.c('permanentTick',{job:id})
  ;({job}=await f.get(id))
  assert.deepEqual([job.status,job.last_error],['blocked','quota'])
})

test('a limit the user set still stops the job, and resuming grants the same amount again',async t=>{
  const f=await boot(t)
  const {id}=await f.create({budget:undefined,maxSteps:2})
  await f.c('permanentStep',{job:id,kind:'progress',text:'一'});await f.c('permanentStep',{job:id,kind:'progress',text:'二'})
  assert.equal((await f.get(id)).job.last_error,'steps')
  await f.c('permanentResume',{job:id})
  const {job}=await f.get(id);assert.deepEqual([job.status,job.max_steps],['active',4])
})

test('jobs made with the old fixed 20 steps and 20000 tokens become unlimited once; chosen limits stay',t=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-permanent-old-')),file=join(root,'t.sqlite')
  t.after(()=>{try{rmSync(root,{recursive:true,force:true})}catch{}})
  let s=openStore(file);const chat=s.call({op:'newStandalone'})
  const a=s.call({op:'permanentCreate',project:null,chat,title:'a',goal:'g',budget:20000,maxSteps:20}).id,b=s.call({op:'permanentCreate',project:null,chat,title:'b',goal:'g',budget:20000,maxSteps:10}).id
  const data=s.exportTables();for(const row of data.permanent_jobs)delete row.fail_streak
  s.close()
  const db=new DatabaseSync(file);db.exec('ALTER TABLE permanent_jobs DROP COLUMN fail_streak');db.close()
  s=openStore(file);const limits=id=>{const {job}=s.call({op:'permanentGet',job:id});return [job.budget,job.max_steps]}
  assert.deepEqual([limits(a),limits(b)],[[0,0],[20000,10]])
  const again=s.call({op:'permanentCreate',project:null,chat,title:'c',goal:'g',budget:20000,maxSteps:20}).id
  s.close();s=openStore(file);assert.deepEqual(limits(again),[20000,20],'a limit chosen later is never rewritten');s.close()
  const target=openStore(':memory:');target.importTables({data});assert.deepEqual(target.call({op:'permanentList'}).jobs.map(j=>[j.title,j.budget,j.max_steps]).sort(),[['a',0,0],['b',20000,10]]);target.close()
})
