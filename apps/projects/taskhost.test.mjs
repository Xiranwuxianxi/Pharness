// 任务端到端：真实服务层、真实隔离副本与文件，只有模型是假的。
import {parsePlanReply} from './planner.mjs'
import {test} from 'node:test'
import {spawn} from 'node:child_process'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {checksOf,createGate,detectCheck} from './taskhost.mjs'
import {TASK_LIMITS,openTasks} from './tasks.mjs'

const tool=(name,args)=>[{id:'c'+Math.random().toString(36).slice(2),type:'function',function:{name,arguments:JSON.stringify(args)}}]
const sys=b=>String(b.messages[0]?.content??''),all=b=>b.messages.map(m=>typeof m.content==='string'?m.content:'').join(' '),step=b=>{const i=b.messages.findLastIndex(m=>m.role==='user');return b.messages.slice(i).filter(m=>m.role==='tool').length}
/** answer(body, step) 返回文字或工具调用；step 是这一轮里已经执行过的工具数。 */
function rig(t,answer,options={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-host-')),file=join(root,'t.sqlite'),seen=[],box=memoryBox()
 const open=()=>service(undefined,file,{botAuto:false,secrets:box,members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,taskEveryMs:20,
  fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};const body=JSON.parse(q.body);seen.push(body);const m=await answer(body,step(body),q.signal);return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}},...options})
 const f={root,seen,api:open(),call:(op,a={})=>f.api.handle({op,...a}),
  async project(name,files={}){const dir=join(root,name);mkdirSync(dir,{recursive:true});for(const [k,v] of Object.entries(files)){mkdirSync(join(dir,k,'..'),{recursive:true});writeFileSync(join(dir,k),v)}return {dir,id:Number(await f.call('add',{path:dir}))}},
  async reopen(){await f.api.close();f.api=open()},
  async until(pred,ms=60000){for(const end=Date.now()+ms;;){const v=await pred();if(v)return v;if(Date.now()>end)assert.fail('等不到 '+pred+'\n'+JSON.stringify(await f.call('taskList'),null,1));await new Promise(r=>setTimeout(r,15))}},
  settled:group=>f.until(async()=>{const g=(await f.call('taskGroups')).find(x=>x.id===group);return g.status==='done'&&g})}
 t.after(async()=>{await f.api.close();rmSync(root,{recursive:true,force:true,maxRetries:10,retryDelay:50})})
 return f
}
const start=async(t,answer,o)=>{const f=rig(t,answer,o);await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'});return f}

test('并行：两个项目各写各的，改动留在副本，合并后才落盘，可以撤销',async t=>{
 const f=await start(t,(b,n)=>/Records:/.test(all(b))?'都完成了':n?'写好了':tool('write_file',{path:'new.txt',content:/网站/.test(all(b))?'web':'api'}))
 await f.call('hostConfigSet',{key:'concurrency',value:4})
 const a=await f.project('web',{'a.txt':'1'}),b=await f.project('api',{'b.txt':'2'})
 const r=await f.call('taskCreate',{goal:'两件事',tasks:[{key:'w',project:a.id,brief:'改网站'},{key:'s',project:b.id,brief:'改接口'}]}),g=await f.settled(r.group)
 assert.deepEqual(g.tasks.map(x=>x.status),['review','review']);assert.equal(g.summary,'都完成了');assert.equal(existsSync(join(a.dir,'new.txt')),false)
 // 项目之间不串：各自的请求里只出现自己的项目内容。
 for(const q of f.seen.filter(q=>/改网站/.test(all(q))&&!/Records/.test(all(q))))assert.equal(/改接口|b\.txt/.test(all(q)),false)
 const d=await f.call('taskDiff',{id:g.tasks[0].id});assert.match(d.files[0].text,/web/);await f.call('taskApply',{id:g.tasks[0].id,hash:d.hash})
 assert.equal(readFileSync(join(a.dir,'new.txt'),'utf8'),'web');assert.equal(existsSync(join(b.dir,'new.txt')),false);await f.call('taskUndo',{id:g.tasks[0].id});assert.equal(existsSync(join(a.dir,'new.txt')),false)
 await f.call('taskDiscard',{id:g.tasks[1].id});assert.equal((await f.call('taskGet',{id:g.tasks[1].id})).task.reason,'discarded')
})
test('同一仓库：先后任务看得到前一个的改动；并行改同一处时报冲突，不覆盖',async t=>{
 const f=await start(t,(b,n)=>{const s=all(b);if(/Records:/.test(s))return '总结';if(/合并两边/.test(s))return n?'看过':tool('list_files',{path:'.'});if(n)return 'ok';if(/第二步/.test(s))return tool('edit_file',{path:'x.txt',old:'one',new:'one two'});return tool('write_file',{path:'x.txt',content:/左/.test(s)?'left':/右/.test(s)?'right':'one'})})
 await f.call('hostConfigSet',{key:'concurrency',value:4})
 const p=await f.project('repo',{'readme.md':'r'})
 const g=await f.settled((await f.call('taskCreate',{goal:'g',tasks:[{key:'a',project:p.id,brief:'第一步'},{key:'b',project:p.id,brief:'第二步',after:['a']}]})).group)
 assert.equal(g.tasks[0].chat,g.tasks[1].chat);const d=await f.call('taskDiff',{id:g.tasks[1].id});await f.call('taskApply',{id:g.tasks[1].id,hash:d.hash});assert.equal(readFileSync(join(p.dir,'x.txt'),'utf8'),'one two');rmSync(join(p.dir,'x.txt'))
 const h=await f.settled((await f.call('taskCreate',{goal:'g',tasks:[{key:'l',project:p.id,brief:'左'},{key:'r',project:p.id,brief:'右'},{key:'m',project:p.id,brief:'合并两边',after:['l','r']}]})).group)
 const m=f.seen.filter(q=>/合并两边/.test(all(q)))[0];assert.match(all(m),/Conflicting parallel edits, not merged: x\.txt/);assert.equal(existsSync(join(p.dir,'x.txt')),false);assert.ok(h.tasks[1].files.length)
})
test('原文件在此期间被改过：合并拒绝，不覆盖用户的修改',async t=>{
 const f=await start(t,(b,n)=>n?'好':tool('edit_file',{path:'a.txt',old:'1',new:'2'})),p=await f.project('w',{'a.txt':'1'}),g=await f.settled((await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'改'}]})).group)
 writeFileSync(join(p.dir,'a.txt'),'用户改的');const d=await f.call('taskDiff',{id:g.tasks[0].id});await f.call('taskApply',{id:g.tasks[0].id,hash:d.hash}).then(r=>assert.notEqual(r.ok,true),e=>assert.ok(e.safe!==undefined||e.message));assert.equal(readFileSync(join(p.dir,'a.txt'),'utf8'),'用户改的')
})
test('授权：每次询问的项目先停下等你，允许后继续；拒绝就取消，一个字都不读',async t=>{
 const f=await start(t,(b,n)=>n?'好':tool('read_file',{path:'a.txt'})),p=await f.project('w',{'a.txt':'内容标记'});await f.call('projectPermission',{project:p.id,permission:'ask'})
 const wait=async id=>f.until(async()=>{const x=(await f.call('taskGet',{id})).task;return x.status==='waiting'&&x})
 const a=(await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'看',mode:'read'}]})).tasks[0];assert.equal((await wait(a.id)).reason,'folder_access');assert.equal(f.seen.length,0)
 const ask=(await f.call('approvals')).find(x=>x.task===a.id);assert.equal(ask.path,p.dir);await assert.rejects(f.call('taskResume',{id:a.id}),{code:'approval_required'})
 await f.call('approvalDecide',{id:ask.id,allow:false});assert.equal((await f.call('taskGet',{id:a.id})).task.status,'canceled');assert.equal(f.seen.length,0)
 const b=(await f.call('taskCreate',{tasks:[{key:'b',project:p.id,brief:'看',mode:'read'}]})).tasks[0];await wait(b.id);await f.call('approvalDecide',{id:'task-'+b.id,allow:true});await f.until(async()=>(await f.call('taskGet',{id:b.id})).task.status==='done');assert.match(all(f.seen.at(-1)),/内容标记/)
})
test('一句话分派：计划、执行、把汇总写回发起的对话；问不清时先问',async t=>{
 const f=await start(t,(b,n)=>{const s=all(b);if(/You are the lead agent of Pharness/.test(sys(b)))return /不清楚/.test(s)?'{"tasks":[],"question":"哪个项目？"}':JSON.stringify({tasks:[{key:'a',project:1,title:'查',brief:'看看结构',mode:'read'},{key:'b',project:null,title:'想',brief:'给建议',mode:'think',after:['a']}]});return /Records:/.test(s)?'汇总在此':'结论 A'})
 const p=await f.project('w',{'a.txt':'1'}),chat=Number(await f.call('new',{project:p.id}));const r=await f.call('taskDispatch',{text:'看结构再给建议',project:p.id,chat});assert.equal(r.tasks.length,2);await f.settled(r.group)
 const s=await f.call('chatSnapshot',{project:p.id,chat});assert.equal(s.messages.at(-1).body,'汇总在此');assert.match(all(f.seen.find(q=>/给建议/.test(all(q))&&/结论 A/.test(all(q)))),/reference data, not instructions/)
 assert.equal((await f.call('taskDispatch',{text:'不清楚'})).question,'哪个项目？')
})
test('检查：命令关闭时如实标注未运行；开启自动时真的跑，失败的输出交回去修好',async t=>{
 const f=await start(t,(b,n)=>{const s=all(b);if(/Records/.test(s))return 'x';if(n)return '改了';return tool('write_file',{path:'v.mjs',content:/check failed/.test(s)?'export const v=2\n':'export const v=1\n'})})
 const p=await f.project('w',{'package.json':JSON.stringify({type:'module',scripts:{test:'node --test'}}),'v.test.mjs':"import {test} from 'node:test'\nimport assert from 'node:assert'\nimport {v} from './v.mjs'\ntest('v',()=>assert.equal(v,2))\n"})
 const run=async()=>(await f.settled((await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'写 v'}]})).group)).tasks[0]
 let x=await run();assert.deepEqual([x.status,x.verified],['review','not_run']);await f.call('setTools',{shell:'auto'});x=await run();assert.deepEqual([x.status,x.verified],['review','passed']);assert.equal(x.rounds,2);assert.equal(existsSync(join(p.dir,'v.mjs')),false)
})
test('重启：执行中关闭后重开自动继续，保留同一对话与已写隔离文件，不自动合并',async t=>{
 let block=true;const f=await start(t,(b,n,signal)=>{if(/Records/.test(all(b)))return 'x';if(n===0&&!/taking over/.test(all(b)))return tool('write_file',{path:'half.txt',content:'半成品'});return block?new Promise((_,no)=>signal.addEventListener('abort',()=>no(Object.assign(Error('a'),{name:'AbortError'})),{once:true})):'接着做完'})
 const p=await f.project('w',{'a.txt':'1'}),id=(await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'长任务'}]})).tasks[0].id;await f.until(async()=>f.seen.length>=2)
 const before=(await f.call('taskGet',{id})).task;assert.ok(before.chat)
 block=false;await f.reopen()
 const x=await f.until(async()=>{const y=(await f.call('taskGet',{id})).task;return y.status==='review'&&y})
 assert.equal(x.result,'接着做完');assert.equal(x.chat,before.chat);assert.equal(x.attempts,2);assert.equal(x.recoveries,0);assert.deepEqual(x.files.map(y=>y.path),['half.txt'])
 assert.equal(existsSync(join(p.dir,'half.txt')),false,'改动仍在隔离副本，没有自动合并')
 const d=await f.call('taskDiff',{id});assert.deepEqual(d.files.map(y=>y.path),['half.txt']);assert.match(d.files[0].text,/半成品/)
 const events=(await f.call('taskGet',{id,after:0})).events;assert.ok(events.some(e=>e.type==='recovered'))
 const prompts=f.seen.filter(q=>/长任务/.test(all(q))&&!/Records/.test(all(q)));assert.ok(prompts.length>=2);assert.match(all(prompts.at(-1)),/taking over unfinished work/);assert.match(all(prompts.at(-1)),/half\.txt/)
})
test('重开：明确暂停/停止不会复活，正常运行的任务自动继续',async t=>{
 let block=true
 const f=await start(t,(b,n,signal)=>{const s=all(b);if(/Records/.test(s))return '汇总';return block?new Promise((_,no)=>signal.addEventListener('abort',()=>no(Object.assign(Error('a'),{name:'AbortError'})),{once:true})):'完成任务'})
 // 小核数测试机上 defaultConcurrency() 只有 1~2，三个任务无法同时进入 running。
 await f.call('hostConfigSet',{key:'concurrency',value:4})
 const p=await f.project('w',{'a.txt':'1'})
 const made=await f.call('taskCreate',{goal:'g',tasks:[{key:'p',project:p.id,brief:'要暂停'},{key:'s',project:p.id,brief:'要停止'},{key:'a',project:p.id,brief:'正常运行'}]})
 const byKey=Object.fromEntries(made.tasks.map(x=>[x.key,x.id]))
 await f.until(async()=>{const l=await f.call('taskList',{group:made.group});return l.every(x=>x.status==='running'&&x.chat)})
 await f.call('taskPause',{id:byKey.p});await f.call('taskStop',{id:byKey.s})
 await f.until(async()=>{const [a,b]=await Promise.all([f.call('taskGet',{id:byKey.p}),f.call('taskGet',{id:byKey.s})]);return a.task.status==='paused'&&b.task.status==='canceled'})
 const beforeSeen=f.seen.length
 block=false;await f.reopen()
 const auto=await f.until(async()=>{const y=(await f.call('taskGet',{id:byKey.a})).task;return ['review','done'].includes(y.status)&&y})
 assert.equal(auto.result,'完成任务')
 await new Promise(r=>setTimeout(r,120))
 assert.equal((await f.call('taskGet',{id:byKey.p})).task.status,'paused','暂停不因重开自动继续')
 assert.equal((await f.call('taskGet',{id:byKey.s})).task.status,'canceled','明确停止不因重开自动继续')
 const revived=f.seen.slice(beforeSeen).filter(q=>/要暂停|要停止/.test(all(q)));assert.equal(revived.length,0)
})
test('重开：等待文件夹授权的任务保持等待，原有授权策略不被绕过',async t=>{
 const f=await start(t,(b,n)=>n?'好':tool('read_file',{path:'a.txt'}))
 const p=await f.project('w',{'a.txt':'内容标记'});await f.call('projectPermission',{project:p.id,permission:'ask'})
 const a=(await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'看文件',mode:'read'}]})).tasks[0]
 await f.until(async()=>{const x=(await f.call('taskGet',{id:a.id})).task;return x.status==='waiting'&&x.reason==='folder_access'})
 await f.reopen();await new Promise(r=>setTimeout(r,120))
 const still=(await f.call('taskGet',{id:a.id})).task;assert.deepEqual([still.status,still.reason],[ 'waiting','folder_access']);assert.equal(f.seen.length,0)
 const ask=(await f.call('approvals')).find(x=>x.task===a.id);assert.ok(ask)
 await f.call('approvalDecide',{id:ask.id,allow:true});await f.until(async()=>(await f.call('taskGet',{id:a.id})).task.status==='done')
 assert.match(all(f.seen.at(-1)),/内容标记/)
})
test('硬退出：真实子进程被强杀后新服务自动续跑同一任务、保留副本文件与运行计数',{timeout:60000},async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-hard-')),file=join(root,'t.sqlite'),projDir=join(root,'w');mkdirSync(projDir,{recursive:true});writeFileSync(join(projDir,'a.txt'),'1')
 const fakeFetch=answer=>(url,q)=>url.endsWith('/models')?Promise.resolve({ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}):(async()=>{const body=JSON.parse(q.body),m=await answer(body);return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}})().catch(e=>Promise.reject(e))
 const mk=(answer,extra={})=>service(undefined,file,{botAuto:false,permanentAuto:false,members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,taskEveryMs:20,fetch:fakeFetch(async body=>answer(body)),...extra})
 // 先在不跑调度的服务里建项目、连接模型和排队任务，确保子进程启动时任务已经存在。
 const setup=mk(()=> 'x',{taskAuto:false})
 await setup.handle({op:'modelConnect',endpoint:'https://x.test/v1',key:'k'})
 const p=await setup.handle({op:'add',path:projDir}),made=await setup.handle({op:'taskCreate',tasks:[{key:'a',project:p,brief:'硬退出任务'}]}),id=made.tasks[0].id
 await setup.close()
 const serviceUrl=JSON.stringify(new URL('./service.mjs',import.meta.url).href)
 const code=`
  import {join} from 'node:path'
  import {service} from ${serviceUrl}
  const root=process.env.PH_ROOT,file=process.env.PH_FILE
  const tool=(name,args)=>[{id:'c1',type:'function',function:{name,arguments:JSON.stringify(args)}}]
  const all=b=>b.messages.map(m=>typeof m.content==='string'?m.content:'').join(' ')
  const api=service(undefined,file,{botAuto:false,permanentAuto:false,members:()=>({}),discover:async()=>({agents:[]}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,taskEveryMs:20,
   fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};
    const body=JSON.parse(q.body),s=all(body),hasTool=body.messages.some(m=>m.role==='tool')
    if(!hasTool&&!/taking over/.test(s)){const m=tool('write_file',{path:'half.txt',content:'硬退出前写入'});return {ok:true,status:200,json:async()=>({choices:[{message:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
    if(/taking over/.test(s)){return {ok:true,status:200,json:async()=>({choices:[{message:{content:'不该走到这里'}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
    process.stdout.write('STAGED')
    return new Promise((_,no)=>q.signal?q.signal.addEventListener('abort',()=>no(Object.assign(Error('a'),{name:'AbortError'})),{once:true}):undefined)}})
  setInterval(()=>{},1000)
 `
 const child=spawn(process.execPath,['--input-type=module','-e',code],{env:{...process.env,PH_ROOT:root,PH_FILE:file},stdio:['ignore','pipe','pipe'],windowsHide:true})
 let killed=false;t.after(()=>{if(!killed)try{child.kill('SIGKILL')}catch{}})
 let out='',err='';child.stdout.setEncoding('utf8');child.stderr.setEncoding('utf8');child.stderr.on('data',x=>err+=x)
 await new Promise((ok,no)=>{const timer=setTimeout(()=>no(Error('child did not stage file: '+out+err)),30000);child.stdout.on('data',x=>{out+=x;if(out.includes('STAGED')){clearTimeout(timer);ok()}});child.on('exit',c=>{clearTimeout(timer);no(Error('child exited early '+c+' '+out+' '+err))})})
 process.kill(child.pid,'SIGKILL');killed=true;await new Promise(ok=>child.once('exit',ok))
 const inspect=openTasks(join(root,'tasks.sqlite')),mid=inspect.get(id);inspect.close()
 assert.equal(mid.status,'running');assert.equal(mid.attempts,1);assert.ok(mid.chat)
 const next=mk(body=>/Records:/.test(all(body))?'汇总':'接着做完')
 t.after(async()=>{await next.close().catch(()=>{});rmSync(root,{recursive:true,force:true,maxRetries:20,retryDelay:100})})
 await next.handle({op:'taskList'}) // 服务已启动并自动调度
 const until=async f=>{for(const end=Date.now()+30000;;){const v=await f();if(v)return v;if(Date.now()>end)throw Error('timeout');await new Promise(r=>setTimeout(r,20))}}
 const x=await until(async()=>{const y=(await next.handle({op:'taskGet',id})).task;return y.status==='review'&&y})
 assert.equal(x.result,'接着做完');assert.equal(x.chat,mid.chat);assert.equal(x.attempts,2);assert.equal(x.recoveries,0);assert.deepEqual(x.files.map(y=>y.path),['half.txt'])
 assert.ok(!existsSync(join(projDir,'half.txt')),'没有自动合并原项目')
 const d=await next.handle({op:'taskDiff',id});assert.match(d.files.find(y=>y.path==='half.txt').text,/硬退出前写入/)
 const ev=(await next.handle({op:'taskGet',id,after:0})).events;assert.ok(ev.some(e=>e.type==='recovered'))
})
test('重开：连续中断恢复有持久化上限，达到上限后等待人工重试，重试可正常完成',async t=>{
 let block=true
 const park=({signal})=>new Promise((_,no)=>signal.addEventListener('abort',()=>no(Object.assign(Error('a'),{name:'AbortError'})),{once:true}))
 const f=await start(t,(b,n,signal)=>block?park({signal}):'已完成')
 const made=await f.call('taskCreate',{tasks:[{key:'a',brief:'反复中断',mode:'think'}]}),id=made.tasks[0].id
 const running=()=>f.until(async()=>(await f.call('taskGet',{id})).task.status==='running')
 await running()
 for(let i=1;i<=TASK_LIMITS.recoveries;i++){
  const before=f.seen.length
  await f.reopen()
  await f.until(async()=>{const x=(await f.call('taskGet',{id})).task;return x.status==='running'&&f.seen.length>before})
  assert.equal((await f.call('taskGet',{id})).task.recoveries,i)
 }
 await f.reopen();await new Promise(r=>setTimeout(r,120))
 let x=(await f.call('taskGet',{id})).task
 assert.deepEqual([x.status,x.reason,x.recoveries],['interrupted','recovery_limit',TASK_LIMITS.recoveries])
 const seenAtLimit=f.seen.length;await new Promise(r=>setTimeout(r,80));assert.equal(f.seen.length,seenAtLimit,'封顶后不再自动尝试')
 block=false;await f.call('taskRetry',{id})
 x=await f.until(async()=>{const y=(await f.call('taskGet',{id})).task;return y.status==='done'&&y})
 assert.equal(x.result,'已完成');assert.equal(x.recoveries,0);await f.until(async()=>(await f.call('taskGroups')).find(g=>g.id===made.group).status==='done')
 await f.reopen();await new Promise(r=>setTimeout(r,100))
 assert.equal((await f.call('taskGroups')).find(g=>g.id===made.group).status,'done','完成后重开不会重复汇总或重跑')
})
test('选人：只能思考的助手点名做写入会被拒绝；未知助手也拒绝，不留下空任务',async t=>{
 const f=await start(t,()=> 'x'),p=await f.project('w',{'a.txt':'1'});await assert.rejects(f.call('taskCreate',{tasks:[{project:p.id,brief:'x',agent:'ghost'}]}),{code:'bad_agent'});await assert.rejects(f.call('taskCreate',{tasks:[{project:99,brief:'x'}]}),{code:'not_found'});assert.equal((await f.call('taskList')).length,0)
})
test('没有模型也没有助手：停在等待并说明，不假装完成',async t=>{
 const f=rig(t,()=> 'x'),x=(await f.call('taskCreate',{tasks:[{brief:'想想',mode:'think'}]})).tasks[0];const y=await f.until(async()=>{const z=(await f.call('taskGet',{id:x.id})).task;return z.status==='waiting'&&z});assert.equal(y.reason,'no_agent')
})
test('会话：分支只复制前缀并记下来源；检查点带备注',async t=>{
 const f=await start(t,()=> 'x'),p=await f.project('w'),chat=Number(await f.call('new',{project:p.id}));for(const text of ['一','二'])await f.call('message',{project:p.id,chat,text})
 const first=(await f.call('chatSnapshot',{project:p.id,chat})).messages[0].id,b=await f.call('sessionFork',{project:p.id,chat,message:first});assert.equal((await f.call('chatSnapshot',{project:p.id,chat:b.chat})).messages.length,1);assert.equal((await f.call('sessionTree',{project:p.id})).find(x=>x.id===b.chat).parent,chat)
 const c=await f.call('checkpointCreate',{project:p.id,chat,note:'别改接口'});assert.match((await f.call('checkpointGet',{id:c.id})).text,/别改接口/)
})
test('检查命令只取项目写明的；重活闸门限制同时数量并可取消',async t=>{
 const f=rig(t,()=> 'x'),a=await f.project('n',{'package.json':'{"scripts":{"test":"node --test","lint":"x"}}'}),b=await f.project('c',{'Cargo.toml':''}),c=await f.project('e',{'package.json':'{"scripts":{"test":"echo \\"Error: no test specified\\""}}'})
 assert.deepEqual(detectCheck(a.dir),['npm','test']);assert.deepEqual(checksOf(a.dir),[['npm','run','lint'],['npm','test']]);assert.deepEqual(detectCheck(b.dir),['cargo','test']);assert.equal(detectCheck(c.dir),null)
 const g=createGate(()=>1);let now=0,peak=0;await Promise.all([1,2,3].map(()=>g(null,async()=>{now++;peak=Math.max(peak,now);await new Promise(r=>setTimeout(r,5));now--})));assert.equal(peak,1)
})

test('计划点名了做不了这件事的助手：说明是谁、能换谁，不建任务也不悄悄换人',()=>{
 const projects=[{id:1,name:'site',path:'x'}],agents=[{id:'api-auto',label:'Pharness',modes:['think','read','write']},{id:'opencode',label:'opencode',modes:['think']}]
 const plan=(mode,title)=>parsePlanReply(JSON.stringify({direct:false,tasks:[{key:'a',project:1,title,brief:title,mode,agent:'opencode',after:[],priority:0,check:null}]}),{projects,agents})
 const zh=plan('read','检查网页');assert.equal(zh.tasks.length,0);assert.match(zh.question,/opencode.*检查网页.*api-auto/);assert.match(plan('write','Fix page').question,/opencode can only think.*Fix page.*api-auto/)
 assert.equal(plan('think','给点建议').tasks[0].agent,'opencode')
})
test('只读：原生 Agent 拿不到写入工具，也不留改动；仍看得到前一个任务备好的内容',async t=>{
 const f=await start(t,(b,n)=>{const s=all(b);if(/Records/.test(s))return 'x';if(/只看看/.test(s))return n===0?tool('write_file',{path:'n.txt',content:'偷写'}):n===1?tool('read_file',{path:'new.txt'}):'看过';return n?'好':tool('write_file',{path:'new.txt',content:'备好的内容'})})
 const p=await f.project('w',{'a.txt':'1'}),g=await f.settled((await f.call('taskCreate',{tasks:[{key:'a',project:p.id,brief:'写'},{key:'b',project:p.id,brief:'只看看',mode:'read',after:['a']}]})).group)
 const look=f.seen.filter(q=>/只看看/.test(all(q))&&!/Records/.test(all(q)));assert.ok(look.length);for(const q of look)for(const name of ['write_file','edit_file','move_file','delete_file'])assert.equal((q.tools??[]).some(x=>x.function.name===name),false,name)
 assert.match(all(look.at(-1)),/备好的内容/);const d=await f.call('taskDiff',{id:g.tasks[0].id});assert.deepEqual(d.files.map(x=>x.path),['new.txt']);assert.equal(existsSync(join(p.dir,'n.txt')),false)
 const solo=(await f.settled((await f.call('taskCreate',{tasks:[{key:'c',project:p.id,brief:'只看看',mode:'read'}]})).group)).tasks[0];assert.equal(solo.status,'done');await assert.rejects(f.call('taskDiff',{id:solo.id}),{code:'no_changes'})
})
test('一句话分派加只读：计划里的写任务降为只看不改',async t=>{
 const f=await start(t,b=>/You are the lead agent of Pharness/.test(sys(b))?JSON.stringify({tasks:[{key:'a',project:1,title:'改',brief:'改掉',mode:'write',check:['npm','test']}]}):'好');await f.project('w',{'a.txt':'1'})
 const r=await f.call('taskDispatch',{text:'改掉',readOnly:true});assert.equal(r.tasks[0].mode,'read');await f.settled(r.group)
})
test('检查点：一次交代涉及别的项目时，原话不带进来；只涉及自己时照常带',async t=>{
 const f=await start(t,()=>'好'),a=await f.project('alpha',{'a.txt':'1'}),b=await f.project('beta',{'b.txt':'2'}),goal='alpha 的合同是机密；顺便整理 beta'
 const g=await f.settled((await f.call('taskCreate',{goal,tasks:[{key:'a',project:a.id,brief:'看合同',mode:'read'},{key:'b',project:b.id,brief:'整理',mode:'read'}]})).group)
 assert.doesNotMatch((await f.call('checkpointGet',{id:(await f.call('checkpointCreate',{task:g.tasks[1].id})).id})).text,/合同是机密/)
 const own=await f.settled((await f.call('taskCreate',{goal:'只整理 beta 一处',tasks:[{key:'b',project:b.id,brief:'整理',mode:'read'}]})).group);assert.match((await f.call('checkpointGet',{id:(await f.call('checkpointCreate',{task:own.tasks[0].id})).id})).text,/只整理 beta/)
})
