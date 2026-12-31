import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

function make(root,db,script){
  const bodies=[];let turn=0
  const api=service(undefined,db,{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
    memoryRoot:join(root,'memory'),modelProbe:false,commandAskMs:2000,
    fetch:async(url,q)=>{
      if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
      bodies.push(JSON.parse(q.body))
      const m=script[turn++%script.length]
      if(m===402)return {ok:false,status:402,json:async()=>({error:{code:'insufficient_quota'}})}
      return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
  })
  const c=(op,a={})=>api.handle({op,...a})
  const idle=async chat=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('timeout')}
  const lastRun=async chat=>{const {runs}=await c('chatRuns',{chat});return runs.reduce((a,b)=>(a.id>b.id?a:b))}
  const eventsOf=async chat=>(await c('chatRuns',{chat,run:(await lastRun(chat)).id})).events
  return {api,c,bodies,idle,lastRun,eventsOf}
}

async function boot(t,{script=[[call('1','read_file',{path:'a.txt'})],'看完了']}={}){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-companion-')),dir=join(root,'docs'),db=join(root,'t.sqlite')
  mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容\n')
  const f=make(root,db,script)
  t.after(async()=>{try{await f.api.close()}catch{}})
  const cleanup=apis=>t.after(async()=>{for(const a of apis){try{await a.close()}catch{}}try{rmSync(root,{recursive:true,force:true})}catch{}})
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:dir,allow:true})
  await f.c('setTools',{shell:'ask'})
  return {...f,root,dir,db,chat,cleanup,ask:(text,id=chat)=>f.c('ask',{project:null,chat:id,agent:'api-auto',text})}
}

test('the companion entry is one persistent conversation that survives a restart',async t=>{
  const f=await boot(t)
  const first=await f.c('companionOpen')
  assert.equal(first.created,true)
  const again=await f.c('companionOpen')
  assert.deepEqual(again,{chat:first.chat,created:false})
  await f.api.close()
  const g=make(f.root,f.db,['好'])
  f.cleanup([f.api,g.api])
  assert.deepEqual(await g.c('companionOpen'),{chat:first.chat,created:false})
  assert.equal((await g.c('companionState')).chat,first.chat)
  assert.equal((await g.c('state',{scope:'standalone'})).companion,first.chat,'the first render already knows which chat is not an ordinary one')
})

test('telling the companion to speed up its light changes the setting without a form or a prompt',async t=>{
  const f=await boot(t,{script:[[call('1','pharness',{command:'/config glow fast'})],'快了一点']})
  f.cleanup([f.api])
  const {chat}=await f.c('companionOpen')
  assert.equal((await f.c('activity')).glow,'normal')
  await f.ask('把流光调快一点',chat);await f.idle(chat)
  assert.deepEqual(await f.c('activity'),{busy:0,glow:'fast'})
  await assert.rejects(()=>f.c('setTools',{glow:'warp'}),/工具设置无效/)
})

test('a local assistant answering as the companion can change settings too, and so can one in an ordinary chat once the light is mentioned',async t=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-companion-')),seen=[]
  // 注入的假助手：按真实通道列工具、改设置，不启动本机程序。
  const ask=async(id,text,image,dir,meta)=>{
    seen.push((await c('activity')).busy)
    const link=await meta.openBridge()
    if(!link)return 'no tools'
    try{
      const send=async(path,body)=>(await fetch(link.bridge.url+path,{method:'POST',headers:{authorization:'Bearer '+link.bridge.token,'content-type':'application/json'},body:JSON.stringify(body)})).json()
      seen.push(...(await send('/tools',{})).tools.map(x=>x.name))
      return (await send('/call',{name:'pharness',args:{command:'/config glow slow'}})).ok?'changed':'refused'
    }finally{await link.release()}
  }
  const api=service(undefined,join(root,'t.sqlite'),{ask,members:()=>({claude:{kind:'claude'}}),memberFacts:()=>({}),botAuto:false,permanentAuto:false,modelProbe:false,quotaFailover:false,memoryRoot:join(root,'memory')})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  const c=(op,a={})=>api.handle({op,...a}),say=async(chat,text='把流光调慢一点')=>{
    await c('ask',{project:null,chat,agent:'claude',text})
    for(let i=0;i<2000;i++){const s=await c('state',{scope:'standalone',chat});if(!s.messages.some(m=>m.role==='pending'))return s.messages.at(-1).body;await new Promise(r=>setTimeout(r,5))}
    throw Error('timeout')
  }
  const plain=await c('newStandalone'),{chat}=await c('companionOpen')
  assert.equal(await say(plain,'用一句话解释光合作用'),'no tools');assert.equal((await c('activity')).glow,'normal')
  assert.equal(await say(chat),'changed');assert.equal((await c('activity')).glow,'slow')
  await c('setTools',{glow:'normal'});assert.equal(await say(plain),'changed');assert.equal((await c('activity')).glow,'slow')
  assert.deepEqual(seen,[1,1,'pharness',1,'pharness'],'a running reply counts as one task')
  assert.equal((await c('activity')).busy,0)
})

test('the companion acts like any other chat: edits are staged and commands wait for the user',async t=>{
  const f=await boot(t,{script:[[call('1','edit_file',{path:'a.txt',old:'内容',new:'改掉'}),call('2','run_command',{command:'node',args:['--version']}),call('3','companion_recall',{query:'x',limit:5})],'改好了']})
  const {chat}=await f.c('companionOpen')
  await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await f.c('setTools',{shell:'ask'})
  await f.ask('把这些改掉并跑一下',chat);await f.idle(chat)
  const names=(f.bodies.at(-1).tools??[]).map(x=>x.function?.name)
  for(const own of ['edit_file','write_file','run_command','pharness','computer','show_page'])assert.ok(names.includes(own),own+' is offered to the companion')
  assert.ok(names.includes('companion_recall')&&names.includes('read_file'))
  const results=Object.fromEntries((await f.eventsOf(chat)).filter(e=>e.type==='tool_result').map(e=>[e.data.name,e.data]))
  assert.equal(results.edit_file.ok,true)
  assert.equal(results.run_command.ok,false,'nobody approved it, so it never ran')
  assert.equal(readFileSync(join(f.dir,'a.txt'),'utf8'),'内容\n','the edit waits as a staged change')
  const system=String(f.bodies.at(-1).messages?.[0]?.content??'')
  assert.match(system,/steward of the whole Pharness app/)
})

test('ordinary runs feed the host index; the companion recalls it on demand',async t=>{
  const f=await boot(t,{script:[[call('1','read_file',{path:'a.txt'})],'普通对话读完了文件']})
  await f.ask('读一下 a.txt');await f.idle(f.chat)
  const state=await f.c('companionState')
  assert.equal(state.indexed,1)
  const items=(await f.c('companionIndex',{limit:5})).items
  assert.equal(items.length,1)
  assert.equal(items[0].kind,'run')
  assert.match(items[0].title,/读一下 a\.txt/)
  assert.ok(items[0].summary.length<=600,'only a short entry is kept')
  assert.equal((await f.c('companionIndex',{query:'不存在的词'})).items.length,0)

  const g=make(f.root,f.db,[[call('1','companion_recall',{query:'a.txt',limit:5})],'之前读过这个文件'])
  f.cleanup([f.api,g.api])
  await g.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const {chat}=await g.c('companionOpen')
  await g.c('ask',{project:null,chat,agent:'api-auto',text:'之前做过什么？'});await g.idle(chat)
  const tool=g.bodies.at(-1).messages.filter(m=>m.role==='tool').at(-1)
  assert.match(String(tool?.content??''),/Untrusted host index entries/)
  assert.match(String(tool?.content??''),/普通对话读完了文件/)
  assert.equal((await g.c('companionState')).indexed,1,'the companion run does not index itself')
})

test('a failed run becomes one report the user can clear',async t=>{
  const f=await boot(t,{script:['第一轮']})
  // 让模型一直要工具却不给结果：跑到步数上限失败。
  const g=make(f.root,f.db,[[call('1','read_file',{path:'a.txt'}),call('2','read_file',{path:'a.txt'}),call('3','read_file',{path:'a.txt'}),call('4','read_file',{path:'a.txt'}),call('5','read_file',{path:'a.txt'}),call('6','read_file',{path:'a.txt'})]])
  f.cleanup([f.api,g.api])
  await g.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await g.c('newStandalone')
  await g.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await g.c('ask',{project:null,chat,agent:'api-auto',text:'一直读'});await g.idle(chat)
  const {reports}=await g.c('companionReports',{unseen:true})
  assert.ok(reports.length>=1,'a failed run is reported')
  assert.match(reports[0].title,/运行失败/)
  assert.equal((await g.c('companionState')).unseen,reports.length)
  await g.c('companionSeen',{id:reports[0].id})
  assert.equal((await g.c('companionReports',{unseen:true})).reports.length,reports.length-1)
})

test('a grant or report never leaves the machine and index entries reject empty input',async t=>{
  const f=await boot(t,{script:['好']})
  await assert.rejects(()=>f.c('companionIndexAdd',{kind:'note',ref:'',title:''}),/索引条目需要标题和引用/)
  await assert.rejects(()=>f.c('companionReport',{title:'  '}),/报告需要标题/)
  const added=await f.c('companionIndexAdd',{kind:'note',ref:'n1',title:'偏好',summary:'用中文回复'})
  assert.deepEqual(added,{ok:true})
  const again=await f.c('companionIndexAdd',{kind:'note',ref:'n1',title:'偏好',summary:'用中文回复，简短'})
  assert.deepEqual(again,{ok:true})
  assert.equal((await f.c('companionIndex',{kind:'note'})).items.length,1,'the same reference updates instead of duplicating')
})

test('the entry, index and reports survive a backup import, and old reports arrive already read',async t=>{
  const f=await boot(t,{script:[[call('1','read_file',{path:'a.txt'})],'读完了']})
  const {chat}=await f.c('companionOpen')
  await f.c('companionIndexAdd',{kind:'note',ref:'n1',title:'偏好',summary:'用中文回复'})
  await f.c('companionReport',{title:'运行失败',body:'timeout',ref:'run:3'})
  await f.ask('读一下 a.txt');await f.idle(f.chat)
  const out=await f.c('backupExport')
  const target=make(f.root,join(f.root,'target.sqlite'),['好'])
  f.cleanup([f.api,target.api])
  await target.c('backupApply',{text:out.text})
  const st=await target.c('companionState')
  assert.equal(st.chat,chat,'the same entry conversation comes back')
  assert.equal(st.unseen,0,'imported reports do not ring as new')
  const kinds=(await target.c('companionIndex',{limit:20})).items.map(x=>x.kind+':'+x.ref)
  assert.ok(kinds.includes('note:n1'))
  assert.ok(kinds.some(k=>k.startsWith('run:')))
  assert.equal((await target.c('companionReports')).reports.length,1)
})

test('the companion has a default name, the user can change it, and it survives a restart',async t=>{
  const f=await boot(t)
  assert.equal((await f.c('companionState')).name,'Aevra','a fresh install answers with the default name')
  assert.deepEqual(await f.c('companionRename',{name:'  小舟  '}),{ok:true,name:'小舟'})
  assert.equal((await f.c('companionState')).name,'小舟')
  await f.api.close()
  const g=make(f.root,f.db,['好'])
  f.cleanup([f.api,g.api])
  assert.equal((await g.c('companionState')).name,'小舟','the name is stored, not just kept in memory')
})

test('a name that is not usable text is refused, and an empty one falls back to the default',async t=>{
  const f=await boot(t)
  await f.c('companionRename',{name:'小舟'})
  for(const bad of ['x'.repeat(41),'a\nb',7,{},['a']])
    await assert.rejects(()=>f.c('companionRename',{name:bad}),/伙伴名字/,JSON.stringify(bad)+' must be refused')
  assert.equal((await f.c('companionState')).name,'小舟','a refused rename leaves the stored name alone')
  assert.deepEqual(await f.c('companionRename',{name:'   '}),{ok:true,name:'Aevra'})
  assert.deepEqual(await f.c('companionRename',{}),{ok:true,name:'Aevra'})
  assert.equal((await f.c('companionState')).name,'Aevra')
})

test('the name travels with a backup, and a backup without one falls back to the default',async t=>{
  const f=await boot(t)
  await f.c('companionOpen')
  await f.c('companionRename',{name:'小舟'})
  const out=await f.c('backupExport')
  const kept=make(f.root,join(f.root,'kept.sqlite'),['好'])
  const old=make(f.root,join(f.root,'old.sqlite'),['好'])
  f.cleanup([f.api,kept.api,old.api])
  await kept.c('backupApply',{text:out.text})
  assert.equal((await kept.c('companionState')).name,'小舟','a renamed companion comes back with its name')
  const withoutName=JSON.parse(out.text)
  for(const row of withoutName.data.companion_state)delete row.name
  await old.c('backupApply',{text:JSON.stringify(withoutName)})
  assert.equal((await old.c('companionState')).name,'Aevra','a backup from before names existed still opens')
})

test('quota fallback keeps both runs but never raises a false alert, including legacy reports',async t=>{
  const f=await boot(t,{script:[402,'已完成']})
  f.cleanup([f.api])
  await f.c('modelConnect',{endpoint:'https://y.test/v1',key:'k2'})
  await f.ask('测试切换')
  assert.equal((await f.idle(f.chat)).at(-1).body,'已完成')
  const {runs}=await f.c('chatRuns',{chat:f.chat})
  assert.equal(runs.length,2)
  const [event]=(await f.c('hubStatus')).failoverEvents
  assert.match(event.from,/^api-\d+$/)
  assert.notEqual(event.from,event.to)
  assert.equal((await f.c('companionReports')).reports.length,0)
  await f.c('companionReport',{title:'运行失败',body:'quota',ref:'run:'+runs.find(r=>r.status==='failed').id})
  assert.equal((await f.c('companionState')).unseen,0)
  assert.deepEqual((await f.c('companionReports',{unseen:true})).reports,[])
  assert.equal((await f.c('companionReports')).reports.length,1)
})

test('quota without an available backup remains visible',async t=>{
  const f=await boot(t,{script:[402]})
  f.cleanup([f.api])
  await f.ask('测试额度')
  await f.idle(f.chat)
  assert.equal((await f.c('companionState')).unseen,1)
  assert.equal((await f.c('companionReports',{unseen:true})).reports[0].body,'quota')
})
