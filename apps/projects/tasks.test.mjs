// 任务队列与调度：认领、依赖、恢复、换人、续轮、停滞、检查回修与收尾。执行者是假的，规则是真的。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {TASK_LIMITS,checkpointText,createOrchestra,defaultConcurrency,normalizeTasks,openTasks,rankAgents,taskPrompt} from './tasks.mjs'
import {parsePlanReply,plannerSystem} from './planner.mjs'

const T=(key,more={})=>({key,project:1,brief:'做 '+key,mode:'write',...more})
const until=async(f,ms=5000)=>{for(const end=Date.now()+ms;;){const v=await f();if(v)return v;if(Date.now()>end)throw Error('等不到：'+f);await new Promise(r=>setTimeout(r,5))}}
const quota=()=>Object.assign(Error('额度'),{kind:'quota',safe:true})
function rig(t,{execute,verify=async()=>({state:'passed'}),agents,open,concurrency=4,store=openTasks(':memory:'),summarize=async()=>'汇总',...host}={}){
 const log=[],o=createOrchestra({store,everyMs:5,concurrency:()=>concurrency,host:{
  agents:async()=>(typeof agents==='function'?agents():agents)??[{id:'n',label:'Native',kind:'native',modes:['think','read','write']},{id:'x',label:'X',kind:'seat',modes:['think','read','write']}],
  open:open??(async task=>({chat:task.id*10})),failure:e=>e.kind??'error',facts:task=>({progress:task.result,agent:task.usedAgent}),verify,summarize,
  execute:async a=>{log.push([a.task.key,a.agent.id,a.prompt]);return execute?execute(a,log.length):{text:'好',files:[{path:'a',kind:'added'}]}},...host}})
 t.after(async()=>{await o.close();try{store.close()}catch{}})
 return {store,o,log,add:(tasks,goal='g')=>{const r=store.create({goal,tasks});o.begin();return r},status:id=>store.get(id).status}
}
const settled=(f,ids)=>until(()=>ids.every(id=>['review','done','failed','canceled','blocked','waiting','paused','interrupted'].includes(f.status(id))))

test('校验：空任务、重名、无项目写入、未知依赖与成环都拒绝',()=>{
 for(const bad of [[],[{brief:''}],[T('a'),T('a')],Array.from({length:13},(_,i)=>T('k'+i)),[T('a',{mode:'root'})]])assert.throws(()=>normalizeTasks(bad),{code:'bad_tasks'})
 assert.throws(()=>normalizeTasks([{brief:'x',mode:'write'}]),{code:'project_required'})
 for(const bad of [[T('a',{after:['z']})],[T('a',{after:['a']})],[T('a',{after:['b']}),T('b',{after:['a']})]])assert.throws(()=>normalizeTasks(bad),{code:'bad_deps'})
 assert.equal(normalizeTasks([T('a',{timeoutMs:1,priority:99})])[0].priority,9)
})
test('并发：按机器给默认值，小板子至少一个',()=>{
 assert.equal(defaultConcurrency({cores:1,memory:5e8}),1);assert.equal(defaultConcurrency({cores:4,memory:4*2**30}),1);assert.equal(defaultConcurrency({cores:64,memory:256*2**30}),8)
})
test('认领：同一任务只有一个进程拿到；上限按全局算',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-tasks-')),file=join(dir,'t.sqlite'),a=openTasks(file),b=openTasks(file)
 try{const {tasks}=a.create({goal:'g',tasks:[T('a'),T('b')]});assert.ok(a.claim(tasks[0].id,1));assert.equal(b.claim(tasks[0].id,9),null);assert.equal(b.claim(tasks[1].id,1),null);assert.ok(b.claim(tasks[1].id,2))
  assert.equal(b.beat(tasks[0].id),'lost');assert.equal(b.settle(tasks[0].id,{status:'done'}),null);assert.equal(a.beat(tasks[0].id),'')
 }finally{a.close();b.close();rmSync(dir,{recursive:true,force:true})}
})
test('认领：多个真实进程抢同一批任务，每个任务只执行一次',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-race-')),file=join(dir,'t.sqlite'),s=openTasks(file)
 try{const ids=s.create({goal:'g',tasks:Array.from({length:12},(_,i)=>T('k'+i))}).tasks.map(t=>t.id)
  const code="const {openTasks}=await import("+JSON.stringify(new URL('./tasks.mjs',import.meta.url).href)+");const s=openTasks(process.argv[1]);const got=[];for(let i=0;i<40;i++){for(const t of s.ready()){const c=s.claim(t.id,99);if(c)got.push(c.id)}await new Promise(r=>setTimeout(r,5))}process.stdout.write(JSON.stringify(got));s.close()"
  const {execFile}=await import('node:child_process'),run=()=>new Promise((ok,no)=>execFile(process.execPath,['--input-type=module','-e',code,file],(e,out)=>e?no(e):ok(JSON.parse(out))))
  const got=(await Promise.all([run(),run(),run()])).flat();assert.deepEqual(got.sort((x,y)=>x-y),ids);for(const id of ids)assert.equal(s.get(id).attempts,1)
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}
})
test('恢复：进程没了，读写任务都自动重排；连续恢复次数持久化并封顶，人工重试可重置',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-rec-')),file=join(dir,'t.sqlite'),dead=openTasks(file,{pid:999999,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{const [r,w]=dead.create({goal:'g',tasks:[T('r',{mode:'read'}),T('w')]}).tasks;dead.claim(r.id,9);dead.claim(w.id,9)
  assert.deepEqual(s.recover().sort(),[r.id,w.id]);assert.deepEqual([s.get(r.id).status,s.get(w.id).status],['queued','queued']);assert.deepEqual([s.get(r.id).recoveries,s.get(w.id).recoveries],[1,1])
  // 再连续中断会一直累加并封顶；旧库打开后计数仍在，不会因为重开服务无限重试。
  for(let i=2;i<=TASK_LIMITS.recoveries;i++){dead.claim(w.id,9);assert.deepEqual(s.recover(),[w.id]);assert.equal(s.get(w.id).status,'queued');assert.equal(s.get(w.id).recoveries,i)}
  dead.claim(w.id,9);assert.deepEqual(s.recover(),[w.id]);assert.deepEqual([s.get(w.id).status,s.get(w.id).reason],['interrupted','recovery_limit']);assert.deepEqual(s.recover(),[],'超过上限后不会再次自动恢复')
  const again=openTasks(file,{now:()=>clock});assert.deepEqual([again.get(w.id).status,again.get(w.id).reason],['interrupted','recovery_limit']);again.close()
  // 编号被别的程序复用、旧 owner 进程还活着：即使租约过期也不抢，留给人工处理。
  const other=openTasks(file,{pid:process.ppid,start:1,now:()=>clock}),[z]=other.create({goal:'g',tasks:[T('z')]}).tasks;other.claim(z.id,9);assert.deepEqual(s.recover(),[]);clock+=61000+5000;assert.deepEqual(s.recover(),[],'旧 owner 还活着就不接管');assert.equal(s.get(z.id).status,'running');other.close()
 }finally{dead.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
test('恢复：显式停止/暂停/交接优先，已完成、等待审批与活跃租约不抢跑',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-ctlrec-')),file=join(dir,'t.sqlite'),dead=openTasks(file,{pid:999999,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{
  const made=dead.create({goal:'g',tasks:[T('stop'),T('pause'),T('wait'),T('done')]}).tasks
  const [stop,pause,wait,done]=made
  dead.claim(stop.id,9);dead.update(stop.id,{control:'stop'})
  dead.claim(pause.id,9);dead.update(pause.id,{control:'pause'})
  dead.claim(wait.id,9);dead.settle(wait.id,{status:'waiting',reason:'folder_access'})
  dead.claim(done.id,9);dead.settle(done.id,{status:'done',result:'好'})
  const alive=openTasks(file,{pid:process.pid,start:999,now:()=>clock})
  try{
   const [hold]=alive.create({goal:'g',tasks:[T('hold')]}).tasks;alive.claim(hold.id,9)
   const ids=s.recover().sort()
   assert.deepEqual(ids,[stop.id,pause.id].sort())
   assert.deepEqual([s.get(stop.id).status,s.get(stop.id).reason],['canceled','user'])
   assert.deepEqual([s.get(pause.id).status,s.get(pause.id).reason],['paused','user'])
   assert.deepEqual([s.get(wait.id).status,s.get(wait.id).reason],['waiting','folder_access'],'等待授权状态原样保留')
   assert.equal(s.get(done.id).status,'done');assert.equal(s.get(hold.id).status,'running','有活跃租约的任务不抢')
   // 租约过期但持有者进程还活着：不接管，等它续约或由人工暂停/停止。
   const rawLease=new DatabaseSync(file);rawLease.prepare('UPDATE tasks SET lease_until=? WHERE id=?').run(clock-1,hold.id);rawLease.close();assert.deepEqual(s.recover(),[]);clock+=TASK_LIMITS.graceMs;assert.deepEqual(s.recover(),[]);assert.equal(s.get(hold.id).status,'running')
  }finally{alive.close()}
 }finally{dead.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
test('恢复：旧任务库补列后能恢复历史 host_closed；并发实例只有一个能把任务重新排队并认领',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-oldrec-')),file=join(dir,'t.sqlite'),seed=openTasks(file,{pid:999999,now:()=>clock})
 try{const [w]=seed.create({goal:'g',tasks:[T('w')]}).tasks;seed.claim(w.id,9);seed.close()
  const raw=new DatabaseSync(file);raw.exec('ALTER TABLE tasks DROP COLUMN recoveries');raw.prepare("UPDATE tasks SET status='interrupted',reason='host_closed',control='',owner_pid=NULL,owner_start=NULL,lease_until=0 WHERE id=?").run(w.id);raw.close()
  const a=openTasks(file,{now:()=>clock}),b=openTasks(file,{now:()=>clock})
  try{assert.equal(a.get(w.id).recoveries,0);assert.deepEqual(a.recover(),[w.id]);assert.deepEqual(b.recover(),[]);assert.equal(a.get(w.id).status,'queued');assert.equal(a.get(w.id).recoveries,1)
   assert.ok(a.claim(w.id,9)||b.claim(w.id,9));assert.equal(a.claim(w.id,9),null);assert.equal(b.claim(w.id,9),null)
  }finally{a.close();b.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})
test('依赖：独立的并行，有先后的等前一个；前面失败后面标为受阻，重试后自动恢复',async t=>{
 let now=0,peak=0,fail=true;const f=rig(t,{execute:async({task})=>{now++;peak=Math.max(peak,now);await new Promise(r=>setTimeout(r,20));now--;if(task.key==='c'&&fail)throw Error('坏');return {text:task.key+' 完',files:[]}}})
 const ids=f.add([T('a'),T('b'),T('c',{after:['a','b']}),T('d',{after:['c']})]).tasks.map(x=>x.id);await settled(f,ids)
 assert.equal(peak,2);assert.deepEqual(ids.map(f.status),['done','done','failed','blocked']);assert.match(f.log.find(x=>x[0]==='c')[2],/a 完/)
 fail=false;f.o.retry(ids[2]);await until(()=>f.status(ids[3])==='done')
})
test('换人：额度用完带着检查点交给下一个；点名的不换，直接说明',async t=>{
 const f=rig(t,{execute:async({agent})=>{if(agent.id==='n')throw quota();return {text:'x 做完',files:[]}}})
 const [a,b]=f.add([T('a'),T('b',{agent:'n'})]).tasks.map(x=>x.id);await settled(f,[a,b])
 assert.equal(f.store.get(a).usedAgent,'x');assert.match(f.log.find(x=>x[0]==='a'&&x[1]==='x')[2],/taking over unfinished work/);assert.deepEqual([f.status(b),f.store.get(b).reason],['waiting','quota'])
})
test('续轮：有进展就一直继续，原样不动先换方向，连着几次没进展才等用户',async t=>{
 const f=rig(t,{execute:async({task},n)=>task.key==='go'?{text:'部分',reason:f.log.filter(x=>x[0]==='go').length<9?'steps':'',progress:n,files:[]}:{text:'卡住',reason:'steps',progress:'same',files:[]}})
 const [a,b]=f.add([T('go'),T('stuck')]).tasks.map(x=>x.id);await settled(f,[a,b])
 assert.deepEqual([f.status(a),f.store.get(a).rounds],['done',9]);assert.deepEqual([f.status(b),f.store.get(b).reason],['waiting','stalled'])
 const stuck=f.log.filter(x=>x[0]==='stuck');assert.equal(stuck.length,7);assert.match(stuck[2][2],/clearly different approach/)
})
test('时长：不写就不限，写了照旧；以前默认一小时的未完成任务改成不限，只改一次',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-time-')),file=join(dir,'t.sqlite');let s=openTasks(file)
 try{const ids=s.create({goal:'g',tasks:[T('a'),T('b',{timeoutMs:3600000}),T('c',{timeoutMs:60000})]}).tasks;assert.deepEqual(ids.map(t=>t.timeoutMs),[0,3600000,60000]);s.close()
  s=openTasks(file);assert.equal(s.get(ids[1].id).timeoutMs,3600000,'用户自己写的一小时不动');s.close()
  const old=new DatabaseSync(file);old.exec('UPDATE tasks SET timeout_ms=3600000 WHERE id='+ids[0].id+'; PRAGMA user_version=0');old.close()
  s=openTasks(file);assert.equal(s.get(ids[0].id).timeoutMs,0);assert.equal(s.get(ids[2].id).timeoutMs,60000)
 }finally{s.close();rmSync(dir,{recursive:true,force:true})}
})
test('额度：每位助手都试过、全没额度才停下等；中间有别的原因就说没做成',async t=>{
 const many=['n','x','y','z','w'].map(id=>({id,label:id,kind:'seat',modes:['think','read','write']}))
 const f=rig(t,{agents:()=>many,execute:async({agent,task})=>{throw task.key==='b'&&agent.id==='y'?Object.assign(Error('登录失效'),{kind:'auth'}):quota()}})
 const [a,b]=f.add([T('a'),T('b')]).tasks.map(x=>x.id);await settled(f,[a,b])
 assert.equal(new Set(f.log.filter(x=>x[0]==='a').map(x=>x[1])).size,5);assert.deepEqual([f.status(a),f.store.get(a).reason],['waiting','quota']);assert.deepEqual([f.status(b),f.store.get(b).reason],['failed','agents_failed'])
})
test('检查：失败把输出交回去修，最多两次；仍失败交给用户看并标明',async t=>{
 let n=0;const f=rig(t,{verify:async({task})=>task.key==='a'&&++n>1?{state:'passed',command:'npm test'}:{state:'failed',command:'npm test',text:'断言失败 X'}})
 const [a,b]=f.add([T('a'),T('b')]).tasks.map(x=>x.id);await settled(f,[a,b])
 assert.deepEqual([f.status(a),f.store.get(a).verified],['review','passed']);assert.match(f.log.filter(x=>x[0]==='a')[1][2],/断言失败 X/)
 assert.deepEqual([f.status(b),f.store.get(b).reason],['review','checks_failed']);assert.equal(f.log.filter(x=>x[0]==='b').length,3)
})
const hang=({signal})=>new Promise((_,no)=>signal.addEventListener('abort',()=>no(Error('aborted')),{once:true}))
test('控制：暂停留检查点并可继续，取消不再执行，交接换人接着做，超时会停',async t=>{
 let block=true;const f=rig(t,{execute:a=>block&&a.agent.id==='n'?hang(a):{text:'接着做完',files:[]}})
 const [a,b,c]=f.add([T('a'),T('b'),T('c')]).tasks.map(x=>x.id);await until(()=>[a,b,c].every(x=>f.log.some(l=>l[0]===f.store.get(x).key)))
 for(const id of [a,b,c])if(f.store.get(id).usedAgent!=='n')f.o.handoff(id,'n')
 await until(()=>[a,b,c].every(x=>f.store.get(x).usedAgent==='n'&&f.status(x)==='running'))
 f.o.pause(a);f.o.stop(b);f.o.handoff(c,'x');await until(()=>f.status(a)==='paused'&&f.status(b)==='canceled'&&f.status(c)==='done')
 assert.equal(f.store.get(c).usedAgent,'x');assert.match(f.log.at(-1)[2],/taking over/);assert.ok(f.store.checkpoints({task:a}).length)
 assert.throws(()=>f.o.pause(b),{code:'bad_state'});assert.throws(()=>f.o.stop(999),{code:'not_found'})
 block=false;f.o.resume(a);await until(()=>f.status(a)==='done')
 block=true;const [d]=f.store.create({goal:'g',tasks:[T('d',{agent:'n',timeoutMs:5000})]}).tasks;f.store.tx(()=>{});assert.equal(d.timeoutMs,5000)
})
test('控制：另一个进程发来的叫停，执行者在心跳里看到就停',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-ctl-')),file=join(dir,'t.sqlite'),store=openTasks(file),remote=openTasks(file);const f=rig(t,{execute:hang,store});t.after(()=>{remote.close();rmSync(dir,{recursive:true,force:true})})
 const [a]=f.add([T('a')]).tasks;await until(()=>f.log.length);remote.update(a.id,{control:'pause'});await until(()=>f.status(a.id)==='paused')
})
test('收尾：正在做的标为已中断，迟到的结果写不进来',async t=>{
 const store=openTasks(':memory:');let release;const f=rig(t,{store,execute:()=>new Promise(r=>{release=()=>r({text:'迟到',files:[]})})})
 const [a]=f.add([T('a')]).tasks;await until(()=>release);const done=f.o.close();assert.deepEqual([f.status(a.id),store.get(a.id).reason],['interrupted','host_closed']);release();await done;assert.equal(store.get(a.id).result,'')
})
test('共用副本：同项目有先后的任务拿同一个对话，不会同时跑',async t=>{
 let now=0,peak=0;const f=rig(t,{sharedChat:(task,deps)=>deps[0]?.chat??null,open:async(task,deps)=>({chat:deps[0]?.chat??77}),execute:async()=>{now++;peak=Math.max(peak,now);await new Promise(r=>setTimeout(r,10));now--;return {text:'k',files:[]}}})
 const ids=f.add([T('a'),T('b',{after:['a']}),T('c',{after:['a']})]).tasks.map(x=>x.id);await settled(f,ids);assert.equal(peak,1);assert.deepEqual(ids.map(f.status),['done','done','done'])
})
test('汇总：整组有结论后只写一次；汇总失败也会结束',async t=>{
 let n=0;const f=rig(t,{summarize:async()=>{n++;if(n>1)throw Error('x');return '总结'}});const g=f.add([T('a'),T('b')]).group;await until(()=>f.store.group(g).status==='done');assert.equal(f.store.group(g).summary,'总结')
 const g2=f.add([T('a')]).group;await until(()=>f.store.group(g2).status==='done');assert.equal(n,2)
})
test('选人：点名优先，只思考的助手接不到读写任务，忙的、不稳的往后排',()=>{
 const A=[{id:'n',label:'N',kind:'native',modes:['think','read','write']},{id:'c',label:'Claude',kind:'seat',modes:['think','read','write']},{id:'k',label:'K',kind:'seat',modes:['think']}],task=m=>({mode:'write',agent:'auto',candidates:[],brief:'改标题',...m})
 const first=(m,o)=>rankAgents(task(m),A,o)[0]?.agent.id
 assert.equal(first({}),'n');assert.equal(first({brief:'重构整个架构'}),'c');assert.equal(first({agent:'claude'}),'c');assert.equal(first({agent:'k'}),undefined);assert.equal(first({candidates:['c']}),'c')
 assert.equal(first({},{busy:new Map([['n',3]])}),'c');assert.equal(first({},{prefer:['c']}),'c');assert.equal(first({},{avoid:new Set(['n'])}),'c')
})
test('交接内容：检查点与任务说明写清边界，长度有上限',()=>{
 const text=checkpointText({data:{goal:'G',note:'别动配置',progress:'P',changes:[{kind:'added',path:'a.js'}],next:['写测试']}});for(const x of ['G','别动配置','P','a.js','写测试'])assert.ok(text.includes(x))
 const p=taskPrompt({title:'t',brief:'b'.repeat(8000)},{deps:Array(5).fill({title:'d',status:'done',result:'r'.repeat(9000)}),review:'z'.repeat(9000)});assert.ok(p.length<=15800);assert.match(p,/Do not commit/)
})
test('计划：编号、执行者与依赖由宿主核对，对不上就拒绝或改为自动',()=>{
 const o={projects:[{id:1,name:'web',path:'/w'}],agents:[{id:'n',label:'N',modes:['write']}]}
 assert.match(plannerSystem(o),/1: web/)
 const p=parsePlanReply('好的：{"tasks":[{"key":"a","project":1,"brief":"x","mode":"write","agent":"ghost"},{"key":"b","project":1,"brief":"y","after":["a"]}]}',o);assert.equal(p.tasks[0].agent,'auto');assert.deepEqual(p.tasks[1].after,['a']);assert.equal(p.tasks[1].mode,'read')
 assert.throws(()=>parsePlanReply('{"tasks":[{"brief":"x","project":9}]}',o),{code:'plan_failed'});assert.throws(()=>parsePlanReply('不是 JSON',o),{code:'plan_failed'});assert.equal(parsePlanReply('{"tasks":[],"question":"哪个项目？"}',o).question,'哪个项目？')
})
test('睡眠醒来：所有者还活着并续了约，另一方不会抢走任务',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-wake-')),file=join(dir,'t.sqlite'),owner=openTasks(file,{pid:process.ppid,start:7,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{const [r]=owner.create({goal:'g',tasks:[T('r',{mode:'read'})]}).tasks;owner.claim(r.id,9);clock+=3600000;assert.deepEqual(s.recover(),[]);assert.equal(owner.beat(r.id),'');clock+=5000;assert.deepEqual(s.recover(),[]);assert.equal(s.get(r.id).attempts,1)
 }finally{owner.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
test('只登记不领取：没有开始调度的一方建任务、改设置都不会把任务拿走；限定一组时不碰别组',async t=>{
 const f=rig(t),other=f.store.create({goal:'别组',tasks:[T('o')]}).tasks[0].id;f.o.pump();await new Promise(r=>setTimeout(r,30));assert.equal(f.status(other),'queued');assert.equal(f.log.length,0)
 const mine=f.store.create({goal:'这组',tasks:[T('a')]});f.o.begin(mine.group);await until(()=>f.status(mine.tasks[0].id)==='review');await new Promise(r=>setTimeout(r,40));assert.equal(f.status(other),'queued')
})
test('同一对话：打开副本很慢时，后面的任务也不会插进同一对话',async t=>{
 let now=0,peak=0;const f=rig(t,{sharedChat:task=>task.key==='c'||task.key==='d'?10:null,open:async task=>{const chat=task.key==='c'||task.key==='d'?10:task.id*100;if(chat===10){now++;peak=Math.max(peak,now)}await new Promise(r=>setTimeout(r,30));return {chat}},execute:async({task})=>{await new Promise(r=>setTimeout(r,10));if(task.chat===10)now--;return {text:'好',files:[]}}})
 const ids=f.add([T('l'),T('r'),T('c',{after:['l','r']}),T('d',{after:['l','r']})]).tasks.map(x=>x.id);await settled(f,ids);assert.deepEqual(ids.map(f.status),['done','done','done','done']);assert.equal(peak,1)
 const [x,y]=f.store.create({goal:'g',tasks:[T('x'),T('y')]}).tasks;f.o.close();assert.ok(f.store.claim(x.id,9,5));assert.equal(f.store.claim(y.id,9,5),null)
})
test('汇总：写到一半时重试，旧汇总作废，等重试完再写一份',async t=>{
 let bad=true,release,calls=0;const f=rig(t,{execute:async()=>{if(bad)throw Error('坏');return {text:'好',files:[]}},summarize:async(g,list)=>{if(++calls===1)await new Promise(r=>{release=r});return list[0].status}})
 const r=f.add([T('a')]),id=r.tasks[0].id;await until(()=>release);bad=false;f.o.retry(id);await until(()=>f.status(id)==='done');release();await until(()=>f.store.group(r.group).status==='done');assert.equal(f.store.group(r.group).summary,'done');assert.equal(calls,2)
})
test('汇总：写汇总的进程没了，另一方马上接手；还活着就不抢',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-sum-')),file=join(dir,'t.sqlite'),dead=openTasks(file,{pid:999999}),alive=openTasks(file,{pid:process.ppid,start:3}),s=openTasks(file)
 try{for(const [who,again] of [[dead,'running'],[alive,'summarizing']]){const {group,tasks}=who.create({goal:'g',tasks:[T('a')]});who.claim(tasks[0].id,9);who.settle(tasks[0].id,{status:'done'});const g=who.takeFinished(group);assert.equal(g.id,group);assert.equal(s.idle(),false);s.staleSummaries();assert.equal(s.group(group).status,again);if(again==='running'){assert.equal(who.finishGroup(group,'旧',g.updated),false);const mine=s.takeFinished(group);assert.equal(s.finishGroup(group,'新',mine.updated),true);assert.equal(s.group(group).summary,'新')}}
 }finally{dead.close();alive.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
