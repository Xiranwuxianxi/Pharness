// 自动恢复安全边界：只接回没有旧 owner、且本次尝试只留下本地只读/暂存痕迹的任务。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {DatabaseSync} from 'node:sqlite'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createOrchestra,openTasks,recoveryAudit} from './tasks.mjs'

const T=(key,more={})=>({key,project:1,brief:'做 '+key,mode:'write',...more})
function runsOf(list,events={}){
 const get=id=>list.find(r=>r.id===id)??null
 return {list:(chat,limit=100)=>list.filter(r=>r.chat===chat).slice(0,limit),get,events:(id,after=0)=>(events[id]??[]).slice(after)}
}
const ev=(type,data={})=>({type,data})

test('恢复核对：尚未开始或只有只读/暂存/模型等待可以接回',()=>{
 const task={chat:5,attemptAt:1000,started:900}
 assert.equal(recoveryAudit(task,runsOf([])).safe,true,'没有运行记录')
 assert.equal(recoveryAudit({...task,chat:null},runsOf([])).safe,true,'还没打开对话')
 // 前一个同对话依赖任务的运行早已结束，即使它跑过命令也不能算到这次尝试头上。
 const old=runsOf([{id:1,chat:5,started:100,ended:600,executor:'api-auto'}],{1:[ev('command_started',{program:'node'})]})
 assert.equal(recoveryAudit(task,old).safe,true,'旧依赖任务的记录不参与')
 const safe=runsOf([{id:2,chat:5,started:1200,ended:1300,executor:'api-auto'}],{2:[
  ev('accepted',{policy:'read'}),ev('context_refs'),ev('model_waiting',{turn:1}),
  ev('tool_started',{name:'read_file'}),ev('tool_result',{name:'read_file',ok:true}),
  ev('tool_started',{name:'write_file'}),ev('tool_result',{name:'write_file',ok:true}),
  ev('todo_updated'),ev('edits_ready'),ev('model_timeout')
 ]})
 assert.equal(recoveryAudit(task,safe).safe,true,'只读、暂存与模型等待可继续')
})

test('恢复核对：命令运行/审批未知、外部副作用与外部座席不会自动重放',()=>{
 const task={chat:5,attemptAt:1000,started:900}
 const check=(events,run={})=>recoveryAudit(task,runsOf([{id:2,chat:5,started:1200,executor:'api-auto',...run}],{2:events})).safe
 assert.equal(check([ev('tool_started',{name:'run_command'}),ev('command_request',{program:'npm'})]),false,'审批等待/未知')
 assert.equal(check([ev('tool_started',{name:'run_command'}),ev('command_request'),ev('command_decision'),ev('command_started'),ev('command_finished')]),false,'命令已开始或完成')
 assert.equal(check([ev('tool_started',{name:'write_file'}),ev('tool_result',{name:'write_file',ok:true}),ev('tool_started',{name:'run_command'})]),false,'写到一半又进入命令')
 for(const name of ['web_search','open_page','browser_click','memory_write','delegate_tasks','project_tasks','computer','pharness','mcp__x__y'])assert.equal(check([ev('tool_started',{name}),ev('tool_result',{name,ok:true})]),false,name)
 assert.equal(check([ev('tool_started',{name:'read_file'}),ev('egress_request')]),false,'有外发痕迹')
 assert.equal(check([ev('tool_started',{name:'read_file'}),ev('review_saved')]),false,'未知/外部事件')
 assert.equal(check([ev('accepted'),ev('executor_started')],{executor:'claude'}),false,'外部 CLI 没有可审计内部痕迹')
})

test('恢复核对：同一对话里只看本次尝试；当前尝试有危险动作就拒绝',()=>{
 const runs=runsOf([
  {id:1,chat:5,started:100,ended:600,executor:'api-auto'},
  {id:2,chat:5,started:1200,ended:null,executor:'api-auto'}
 ],{1:[ev('tool_started',{name:'read_file'}),ev('tool_result',{name:'read_file'})],2:[ev('tool_started',{name:'run_command'}),ev('command_request')]})
 assert.equal(recoveryAudit({chat:5,attemptAt:1000},runs).safe,false)
 assert.equal(recoveryAudit({chat:5,attemptAt:2000},runs).safe,true,'下一次尝试还没开始')
})

test('恢复：核对不通过标为 recovery_unsafe 等人处理；通过才重新排队',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-safety-')),file=join(dir,'t.sqlite'),dead=openTasks(file,{pid:999999,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{
  const [bad,good]=dead.create({goal:'g',tasks:[T('bad'),T('good')]}).tasks
  dead.claim(bad.id,9,77);dead.claim(good.id,9,78)
  const runs=runsOf([
   {id:1,chat:77,started:clock+1,executor:'api-auto'},
   {id:2,chat:78,started:clock+1,executor:'api-auto'}
  ],{
   1:[ev('tool_started',{name:'run_command'}),ev('command_request')],
   2:[ev('tool_started',{name:'write_file'}),ev('tool_result',{name:'write_file',ok:true})]
  })
  assert.deepEqual(s.recover({audit:task=>recoveryAudit(task,runs)}).sort(),[bad.id,good.id].sort())
  assert.deepEqual([s.get(bad.id).status,s.get(bad.id).reason],['interrupted','recovery_unsafe'])
  assert.deepEqual([s.get(good.id).status,s.get(good.id).reason],['queued','owner_gone'])
  assert.equal(s.get(good.id).recoveries,1)
  assert.equal(s.recover({audit:task=>recoveryAudit(task,runs)}).length,0,'不会反复尝试 unsafe 任务')
 }finally{dead.close();s.close();rmSync(dir,{recursive:true,force:true})}
})

test('恢复：旧 owner 进程还活着时，即使租约过期且核对通过也不抢',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-live-')),file=join(dir,'t.sqlite'),owner=openTasks(file,{pid:process.ppid,start:7,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{
  const [t]=owner.create({goal:'g',tasks:[T('w')]}).tasks;owner.claim(t.id,9,55)
  clock+=61000+5000
  assert.deepEqual(s.recover({audit:()=>true}),[])
  assert.equal(s.get(t.id).status,'running');assert.equal(s.get(t.id).attempts,1)
 }finally{owner.close();s.close();rmSync(dir,{recursive:true,force:true})}
})

test('关闭中的执行者停止前，第二个执行者不能恢复任务或在同一对话另接任务',()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-draining-')),file=join(dir,'t.sqlite'),owner=openTasks(file),next=openTasks(file)
 try{
  const [first,second]=owner.create({goal:'g',tasks:[T('first'),T('second')]}).tasks
  assert.ok(owner.claim(first.id,9,55))
  assert.equal(owner.settleForClose(first.id,{status:'interrupted',reason:'host_closed'}).status,'interrupted')
  assert.equal(next.draining(first.id),true)
  assert.deepEqual(next.recover({audit:()=>true}),[])
  assert.equal(next.claim(second.id,9,55),null)
  owner.releaseAfterClose(first.id)
  assert.equal(next.draining(first.id),false)
  assert.deepEqual(next.recover({audit:()=>true}),[first.id])
  assert.ok(next.claim(first.id,9,55))
 }finally{owner.close();next.close();rmSync(dir,{recursive:true,force:true})}
})

test('恢复：旧库缺 recoveries 与 attempt_at 时补列，历史 host_closed 仍可接回',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-oldsafety-')),file=join(dir,'t.sqlite'),seed=openTasks(file,{pid:999999,now:()=>clock})
 try{
  const [w]=seed.create({goal:'g',tasks:[T('w')]}).tasks;seed.claim(w.id,9);seed.close()
  const raw=new DatabaseSync(file);raw.exec('ALTER TABLE tasks DROP COLUMN recoveries; ALTER TABLE tasks DROP COLUMN attempt_at;');raw.prepare("UPDATE tasks SET status='interrupted',reason='host_closed',control='',owner_pid=NULL,owner_start=NULL,lease_until=0 WHERE id=?").run(w.id);raw.close()
  const s=openTasks(file,{now:()=>clock})
  try{assert.equal(s.get(w.id).recoveries,0);assert.deepEqual(s.recover(),[w.id]);assert.equal(s.get(w.id).status,'queued');assert.equal(s.get(w.id).recoveries,1);assert.ok(s.get(w.id).attemptAt>0)}finally{s.close()}
 }finally{rmSync(dir,{recursive:true,force:true})}
})

test('恢复核对：事件超过一页也要翻完，后面藏着的命令不能漏',()=>{
 const rows=Array.from({length:1203},(_,i)=>({seq:i+1,...ev('tool_result',{name:'read_file',ok:true})}));rows[1100]={seq:1101,...ev('command_started',{program:'npm'})}
 const paged=list=>({list:()=>[{id:2,chat:5,started:1200,executor:'api-auto'}],get:()=>null,events:(id,after)=>list.filter(e=>e.seq>after).slice(0,500)})
 assert.equal(recoveryAudit({chat:5,attemptAt:1000},paged(rows)).safe,false)
 assert.equal(recoveryAudit({chat:5,attemptAt:1000},paged(rows.toSpliced(1100,1))).safe,true)
})

const two=fn=>async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-two-')),file=join(dir,'t.sqlite'),s=openTasks(file)
 const host={recoverAudit:()=>true,summarize:async()=>''},o=createOrchestra({store:s,host})
 try{await fn({s,o,file})}finally{s.close();rmSync(dir,{recursive:true,force:true})}
}
test('换后台自动接着做：暂停的、要人核对的、超时的不动；到次数上限的接着做',two(({s,o})=>{
 const ids=s.create({goal:'g',tasks:['a','b','c','d'].map(k=>T(k))}).tasks.map(t=>t.id)
 const set=[['paused','user'],['interrupted','recovery_unsafe'],['interrupted','timeout'],['interrupted','recovery_limit']]
 ids.forEach((id,i)=>s.update(id,{status:set[i][0],reason:set[i][1],recoveries:2}))
 for(const id of ids)o.carryOn(id)
 assert.deepEqual(ids.map(id=>s.get(id).status),['paused','interrupted','interrupted','queued']);assert.equal(s.get(ids[3]).recoveries,0)
 // 用户自己点继续仍然可以。
 assert.equal(o.resume(ids[1]).status,'queued')
}))

test('关闭时暂停、停止和超时各按原来的意思落库，执行者退出前别人接不了手',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'ph-closing-')),file=join(dir,'t.sqlite'),s=openTasks(file),next=openTasks(file)
 let release;const held=new Promise(r=>{release=r})
 const host={recoverAudit:()=>true,summarize:async()=>'',facts:()=>({}),agents:()=>[{id:'api-auto'}],open:async t=>{await held;return {chat:t.id+50}}}
 const o=createOrchestra({store:s,host,concurrency:()=>9})
 try{
  const ids=s.create({goal:'g',tasks:[T('pause'),T('stop'),T('late',{timeoutMs:5000})]}).tasks.map(t=>t.id)
  s.update(ids[2],{});o.begin();for(let i=0;i<200&&o.live.size<3;i++)await new Promise(r=>setTimeout(r,5))
  assert.equal(o.live.size,3)
  s.update(ids[0],{control:'pause'});s.update(ids[1],{control:'stop'});o.live.get(ids[2]).stop('timeout')
  const done=o.close()
  assert.deepEqual(ids.map(id=>[next.get(id).status,next.get(id).reason]),[['paused','user'],['canceled','user'],['interrupted','timeout']])
  assert.deepEqual(ids.map(id=>next.draining(id)),[true,true,true],'还没退干净')
  next.update(ids[0],{status:'queued',reason:''});assert.equal(next.claim(ids[0],9),null,'占用没放开就不能认领')
  release();await done
  assert.ok(next.claim(ids[0],9));assert.deepEqual(next.recover({audit:()=>true}),[],'超时的不自动接上')
 }finally{release();s.close();next.close();rmSync(dir,{recursive:true,force:true})}
})

test('进程号被别的程序占用：租约长时间没人续才接手，刚睡醒的第一眼不抢',()=>{
 let clock=1e6;const dir=mkdtempSync(join(tmpdir(),'ph-reuse-')),file=join(dir,'t.sqlite'),owner=openTasks(file,{pid:process.ppid,start:7,now:()=>clock}),s=openTasks(file,{now:()=>clock})
 try{
  const [t]=owner.create({goal:'g',tasks:[T('w')]}).tasks;owner.claim(t.id,9,55)
  clock+=8*3600000;assert.deepEqual(s.recover({audit:()=>true}),[]);clock+=3600000;assert.deepEqual(s.recover({audit:()=>true}),[],'只看了两次不算')
  owner.beat(t.id);assert.deepEqual(s.recover({audit:()=>true}),[])
  clock+=120000;let out=[];for(let i=0;i<40&&!out.length;i++){out=s.recover({audit:()=>true});clock+=20000}
  assert.deepEqual(out,[t.id]);assert.equal(s.get(t.id).status,'queued');assert.ok(s.claim(t.id,9,55))
 }finally{owner.close();s.close();rmSync(dir,{recursive:true,force:true})}
})
