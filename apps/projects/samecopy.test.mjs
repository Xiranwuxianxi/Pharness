import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {spawnSync} from 'node:child_process'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const copiesDir=dir=>{for(const e of readdirSync(dir,{withFileTypes:true})){const p=join(dir,e.name);if(!e.isDirectory())continue;if(e.name==='worker-copies')return p;const r=copiesDir(p);if(r)return r}return null}

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

const CHECK="import {test} from 'node:test'\nimport assert from 'node:assert/strict'\nimport {readFileSync} from 'node:fs'\ntest('value',()=>assert.equal(readFileSync(new URL('./value.txt',import.meta.url),'utf8').trim(),'2'))\n"

async function app(t,script,{options={},setup=null}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-samecopy-')),dir=join(root,'docs')
 mkdirSync(dir)
 writeFileSync(join(dir,'value.txt'),'1\n')
 writeFileSync(join(dir,'check.test.mjs'),CHECK)
 const bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  memoryRoot:join(root,'memory'),commandAskMs:8000,
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   let m=script[Math.min(turn++,script.length-1)]
   if(typeof m==='function')m=await m()
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
  ,...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 if(setup)await setup({c,chat,dir,root})
 const idle=async()=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('timeout idle')}
 const until=async(fn,label)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+label)}
 const tools=n=>(bodies[n]?.messages??[]).filter(m=>m.role==='tool').map(m=>String(m.content))
 const lastTool=()=>{const all=bodies.flatMap(b=>(b.messages??[]).filter(m=>m.role==='tool'));return String(all.at(-1)?.content??'')}
 const runs=()=>c('chatRuns',{chat})
 return {c,chat,dir,root,bodies,idle,until,tools,lastTool,runs,ask:(text='开始')=>c('ask',{project:null,chat,agent:'api-auto',text})}
}

test('a command runs against the working copy that holds the staged edits, and the folder stays untouched',async t=>{
 const f=await app(t,[
  [call('1','read_file',{path:'value.txt'})],
  [call('2','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('3','run_command',{command:['node','--test','check.test.mjs']})],
  '跑完了'],{setup:({c})=>c('setTools',{shell:'ask'})})
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true})
 await f.idle()
 const out=f.lastTool()
 // 测试看到的是改过的副本：通过。
 assert.match(out,/pass 1/)
 assert.equal(/exit code 1/.test(out),false)
 assert.match(out,/ran in a temporary working copy of the selected folder with the staged edits applied/)
 // 原文件夹一个字节都没动，改动仍然待用户确认。
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
 const list=(await f.runs()).runs
 const last=list.reduce((a,r)=>r.id>a.id?r:a,list[0])
 assert.equal(last.edits?.state,'pending')
 // 临时副本跑完就删：副本目录里只剩那份待确认的改动。
 const cd=copiesDir(f.root)
 assert.equal(cd?readdirSync(cd).length:-1,1)
})

test('without staged edits a command still runs in the selected folder',async t=>{
 const f=await app(t,[[call('1','run_command',{command:['node','--test','check.test.mjs']})],'跑完了'],{setup:({c})=>c('setTools',{shell:'ask'})})
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true})
 await f.idle()
 const out=f.lastTool()
 // 原文件夹里还是旧值：如实失败，并且没有声称跑在副本上。
 assert.match(out,/exit code 1/)
 assert.equal(/working copy/.test(out),false)
})

// 同一轮里反复“改—跑—看”：每次命令都要对着当时的改动，事件里带副本与改动哈希。
test('each command in one run sees the edits as they are at that moment',async t=>{
 const f=await app(t,[
  [call('1','read_file',{path:'value.txt'})],
  [call('2','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('3','run_command',{command:['node','--test','check.test.mjs']})],
  [call('4','read_file',{path:'value.txt'})],
  [call('5','edit_file',{path:'value.txt',old:'2',new:'3'})],
  [call('6','run_command',{command:['node','--test','check.test.mjs']})],
  [call('7','read_file',{path:'value.txt'})],
  [call('8','edit_file',{path:'value.txt',old:'3',new:'2'})],
  [call('9','run_command',{command:['node','--test','check.test.mjs']})],
  '跑完了'],{setup:({c})=>c('setTools',{shell:'ask'}),options:{runLimits:{maxSteps:24}}})
 // 批准驱动一直跟到这次提问真正结束为止，不靠固定时长猜任务长度。
 let done=false
 const approvals=(async()=>{while(!done){const a=(await f.runs()).commandAsk;if(a)await f.c('commandDecision',{chat:f.chat,run:a.run,allow:true});await wait(20)}})()
 try{await f.ask();await f.idle()}finally{done=true}
 await approvals
 // 历史会随请求累积：只看最后一次请求里的工具结果，按顺序就是三次命令。
 const outs=((f.bodies.at(-1)?.messages??[]).filter(m=>m.role==='tool').map(m=>String(m.content))).filter(x=>x.includes('$ node --test'))
 assert.equal(outs.length,3)
 assert.match(outs[0],/pass 1/);assert.match(outs[1],/exit code 1/);assert.match(outs[2],/pass 1/)
 const list=(await f.runs()).runs
 const run=list.reduce((a,r)=>r.id>a.id?r:a,list[0])
 const evs=(await f.c('chatRuns',{chat:f.chat,run:run.id})).events
 const started=evs.filter(e=>e.type==='command_started'&&e.data?.copy===true).map(e=>e.data)
 assert.equal(started.length,3)
 const hashes=started.map(d=>d.hash)
 assert.equal(hashes[0],hashes[2])           // 改回同一内容，哈希一致
 assert.notEqual(hashes[0],hashes[1])        // 改坏的那次不一样
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
})

// 副本建不出来就停下：命令不执行，原文件夹不留任何痕迹。
test('when the working copy cannot be built the command does not run at all',async t=>{
 const f=await app(t,[
  [call('1','read_file',{path:'value.txt'})],
  [call('2','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('3','run_command',{command:['node','mark.mjs']})],
  '没跑成'],{setup:({c,dir})=>{
   writeFileSync(join(dir,'mark.mjs'),"import {writeFileSync} from 'node:fs'\nwriteFileSync('ran.txt','x')\n")
   writeFileSync(join(dir,'big.bin'),Buffer.alloc(9*1024*1024,1))
   return c('setTools',{shell:'ask'})
  }})
 // 批准驱动一直跟到这次提问真正结束为止，不靠固定时长猜任务长度。
 let done=false
 const approvals=(async()=>{while(!done){const a=(await f.runs()).commandAsk;if(a)await f.c('commandDecision',{chat:f.chat,run:a.run,allow:true});await wait(20)}})()
 try{await f.ask();await f.idle()}finally{done=true}
 await approvals
 const out=f.lastTool()
 assert.match(out,/was not run/)
 assert.match(out,/working copy containing them could not be built/)
 assert.equal(readdirSync(f.dir).includes('ran.txt'),false)
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
 const cd=copiesDir(f.root)
 assert.equal(cd?readdirSync(cd).length:-1,1)
})

// 依赖从不进副本：如实写出来，不把缺依赖的失败说成通过。
test('a copy without dependencies says which folders are missing',async t=>{
 const f=await app(t,[
  [call('1','read_file',{path:'value.txt'})],
  [call('2','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('3','run_command',{command:['node','--test','check.test.mjs']})],
  '跑完了'],{setup:({c,dir})=>{
   mkdirSync(join(dir,'node_modules'),{recursive:true});writeFileSync(join(dir,'node_modules','dep.txt'),'x')
   return c('setTools',{shell:'ask'})
  }})
 // 批准驱动一直跟到这次提问真正结束为止，不靠固定时长猜任务长度。
 let done=false
 const approvals=(async()=>{while(!done){const a=(await f.runs()).commandAsk;if(a)await f.c('commandDecision',{chat:f.chat,run:a.run,allow:true});await wait(20)}})()
 try{await f.ask();await f.idle()}finally{done=true}
 await approvals
 const out=f.lastTool()
 assert.match(out,/this copy does not include: node_modules/)
 assert.match(out,/pass 1/)
})

// 取消正在跑的命令：副本照样清掉，原目录不变，事件如实记被取消，没有谎报通过。
test('cancelling a running command cleans the copy and never reports a pass',async t=>{
 const f=await app(t,[
  [call('1','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('2','run_command',{command:['node','--test','slow.test.mjs']})],
  '跑完了'],{setup:async({c,dir})=>{
   writeFileSync(join(dir,'slow.test.mjs'),"import {test} from 'node:test'\ntest('slow',async()=>{await new Promise(r=>setTimeout(r,60000))})\n")
   return c('setTools',{shell:'ask'})
  }})
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true})
 const runId=ask.run
 // 等这条命令真的在副本上起来，再取消这一轮。
 await f.until(async()=>{
  const ev=(await f.c('chatRuns',{chat:f.chat,run:runId})).events
  return ev.some(e=>e.type==='command_started'&&e.data?.copy===true)?true:null
 },'command started')
 await f.c('stopTurn',{chat:f.chat})
 let events=null
 for(let i=0;i<600;i++){
  events=(await f.c('chatRuns',{chat:f.chat,run:runId})).events
  if(events.some(e=>e.type==='command_finished'))break
  await wait(100)
 }
 assert.ok(events?.some(e=>e.type==='command_finished'),'the cancelled command is recorded as finished')
 const finished=events.filter(e=>e.type==='command_finished').at(-1).data
 assert.equal(finished.copy,true)
 assert.equal(finished.ok,false)
 assert.notEqual(finished.hash,'')
 // 取消要如实记成取消，不能只留一个退出码。
 assert.equal(finished.canceled,true)
 assert.equal(finished.code,'canceled')
 // 原文件夹没动，改动仍然待用户确认；临时副本已经删掉。
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
 const list=(await f.runs()).runs
 const last=list.reduce((a,r)=>r.id>a.id?r:a,list[0])
 assert.equal(last.edits?.state,'pending')
 const cd=copiesDir(f.root)
 // command_finished 先于 finally 里的异步删除。等临时副本消失，并核对留下的就是待确认的副本。
 assert.ok(cd)
 await f.until(()=>readdirSync(cd).length===1,'temporary copy removal')
 assert.deepEqual(readdirSync(cd),[last.edits.copy])
 // 工具结果里没有“通过”的说法。
 const out=f.lastTool()
 assert.equal(/pass 1/.test(out),false)
})

// 程序起不来：如实记 spawn_failed，仍然跑在副本语义里，副本清掉，不回退原目录。
test('a command that cannot be started is reported as such, and the copy is removed',async t=>{
 const probe=spawnSync('phpunit',['--version'],{stdio:'ignore'})
 if(!probe.error||probe.error.code!=='ENOENT'){t.skip('phpunit is installed here, so this machine cannot produce a real start failure');return}
 const f=await app(t,[
  [call('1','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('2','run_command',{command:['phpunit','--version']})],
  '没跑成'],{setup:({c})=>c('setTools',{shell:'ask'})})
 let done=false
 const approvals=(async()=>{while(!done){const a=(await f.runs()).commandAsk;if(a)await f.c('commandDecision',{chat:f.chat,run:a.run,allow:true});await wait(20)}})()
 try{await f.ask();await f.idle()}finally{done=true}
 await approvals
 const out=f.lastTool()
 // 启动失败怎么报，取决于宿主平台：Windows 下包一层 shell，缺程序表现为退出码 1；其它平台是 spawn 失败。
 // 两种都算如实失败，但都必须说明跑在副本上，且不能出现“通过”。
 assert.match(out,/could not be started|exit code 1/)
 assert.match(out,/ran in a temporary working copy of the selected folder with the staged edits applied/)
 assert.equal(/pass 1/.test(out),false)
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
 const list=(await f.runs()).runs
 const run=list.reduce((a,r)=>r.id>a.id?r:a,list[0])
 const evs=(await f.c('chatRuns',{chat:f.chat,run:run.id})).events
 const finished=evs.filter(e=>e.type==='command_finished').at(-1)?.data
 assert.equal(finished?.ok,false)
 assert.equal(finished?.copy,true)
 assert.notEqual(finished?.hash,'')
 const cd=copiesDir(f.root)
 assert.equal(cd?readdirSync(cd).length:-1,1)
})

// 多轮“改—跑—改坏—再跑”之后，项目文件夹里不能出现 Pharness 的缓存或嵌套副本。
test('after several edit-and-test rounds the project folder holds no Pharness cache or nested copy',async t=>{
 const f=await app(t,[
  [call('1','edit_file',{path:'value.txt',old:'1',new:'2'})],
  [call('2','run_command',{command:['node','--test','check.test.mjs']})],
  [call('3','edit_file',{path:'value.txt',old:'2',new:'3'})],
  [call('4','run_command',{command:['node','--test','check.test.mjs']})],
  [call('5','edit_file',{path:'value.txt',old:'3',new:'2'})],
  [call('6','run_command',{command:['node','--test','check.test.mjs']})],
  '跑完了'],{setup:({c})=>c('setTools',{shell:'ask'})})
 let done=false
 const approvals=(async()=>{while(!done){const a=(await f.runs()).commandAsk;if(a)await f.c('commandDecision',{chat:f.chat,run:a.run,allow:true});await wait(20)}})()
 try{await f.ask();await f.idle()}finally{done=true}
 await approvals
 // 项目里只有用户自己的文件：一个字节都没多。
 assert.deepEqual(readdirSync(f.dir).sort(),['check.test.mjs','value.txt'])
 assert.equal(readFileSync(join(f.dir,'value.txt'),'utf8'),'1\n')
 // 没有任何嵌套副本或缓存目录。
 const nested=(dir,name)=>{
  for(const e of readdirSync(dir,{withFileTypes:true})){
   const p=join(dir,e.name)
   if(!e.isDirectory())continue
   if(e.name===name)return p
   const hit=nested(p,name)
   if(hit)return hit
  }
  return null
 }
 assert.equal(nested(f.dir,'worker-copies'),null)
 assert.equal(nested(f.dir,'node_modules'),null)
 assert.equal(nested(f.dir,'.pharness'),null)
 // 副本确实存在，但只在应用数据区，不在项目里。
 const cd=copiesDir(f.root)
 assert.ok(cd,'the copy root lives beside the database, not inside the project')
 assert.equal(cd.startsWith(f.dir),false)
})
