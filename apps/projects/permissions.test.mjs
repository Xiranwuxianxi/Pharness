import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {PERM_CAPS,grant,parsePermissions,permissionPath,permits,readPermissions,revoke,writePermissions} from './permissions.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

async function app(t,script,{options={},setup=null}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-perm-')),dir=join(root,'docs')
 mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容')
 const bodies=[];let turn=0
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
  memoryRoot:join(root,'memory'),modelProbe:false,commandAskMs:5000,
  fetch:async(url,q)=>{
   if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
   bodies.push(JSON.parse(q.body))
   // 脚本按轮循环：同一个对话里多次提问时，每一轮都重新走「调用工具 → 收尾」。
   const m=script[turn++%script.length]
   return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}}
  ,...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a})
 await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone')
 await c('setWorkdir',{project:null,chat,path:dir,allow:true})
 await c('setTools',{shell:'ask'})
 if(setup)await setup({c,chat,dir,root})
 const idle=async(id=chat)=>{for(let i=0;i<6000;i++){const m=(await c('state',{scope:'standalone',chat:id})).messages;if(!m.some(x=>x.role==='pending'))return m;await wait(5)}throw Error('timeout')}
 const runs=(id=chat)=>c('chatRuns',{chat:id})
 const until=async(fn,label)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+label)}
 const lastRun=async(id=chat)=>{const {runs}=await c('chatRuns',{chat:id});return runs.reduce((a,b)=>(a.id>b.id?a:b))}
 const eventsOf=async(id=chat)=>(await c('chatRuns',{chat:id,run:(await lastRun(id)).id})).events.map(e=>e.type)
 const newChat=async()=>{const id=await c('newStandalone');await c('setWorkdir',{project:null,chat:id,path:dir,allow:true});return id}
 return {c,chat,dir,root,bodies,idle,runs,until,lastRun,eventsOf,newChat,
  ask:(text='跑一下',id=chat)=>c('ask',{project:null,chat:id,agent:'api-auto',text})}
}

const CMD=call('1','run_command',{command:['mytool','x']})

test('parse: 授权文件只认已知能力，条目去重、限量、不能换行',()=>{
 const p=parsePermissions(JSON.stringify({version:1,allow:{command:['npm run','npm run',' node --test '],network:['web_search']}}))
 assert.deepEqual(p.allow.command,['npm run','node --test'])
 assert.equal(permits(p,'command','npm run'),true)
 assert.equal(permits(p,'command','npm test'),false)
 assert.equal(permits(p,'network','web_search'),false)
 assert.deepEqual(PERM_CAPS,['command'])
 assert.throws(()=>parsePermissions('不是 JSON'),/不是合法的 JSON/)
 assert.throws(()=>parsePermissions('[]'),/格式不正确/)
 assert.throws(()=>parsePermissions('{"version":2}'),/版本不支持/)
 assert.throws(()=>parsePermissions('{"allow":{"command":"npm"}}'),/必须是数组/)
 assert.throws(()=>parsePermissions('{"allow":{"command":["a\\nb"]}}'),/不能换行/)
 assert.throws(()=>parsePermissions(JSON.stringify({allow:{command:Array.from({length:201},(_,i)=>'k'+i)}})),/过多/)
})

test('grant / revoke 是纯函数，不改原对象',()=>{
 const base=parsePermissions('{"allow":{"command":["npm run"]}}')
 const next=grant(base,'command','node --test')
 assert.deepEqual(base.allow.command,['npm run'])
 assert.deepEqual(next.allow.command,['npm run','node --test'])
 assert.deepEqual(revoke(next,'command','npm run').allow.command,['node --test'])
 assert.throws(()=>grant(base,'network','web_search'),/不支持的授权类型/)
 assert.throws(()=>grant(base,'command',''),/条目不正确/)
})

test('读写往返；坏文件、符号链接、超大文件都只会让命令重新询问',t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-perm-file-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const dir=join(root,'w');mkdirSync(dir)
 assert.equal(readPermissions(dir).error,null)
 const wrote=writePermissions(dir,grant(parsePermissions('{}'),'command','npm run'))
 assert.equal(wrote.path,permissionPath(dir))
 assert.deepEqual(JSON.parse(readFileSync(wrote.path,'utf8')).allow.command,['npm run'])
 assert.equal(permits(readPermissions(dir).permissions,'command','npm run'),true)
 // 坏内容：读不出来就当没有授权，并带上原因。
 writeFileSync(wrote.path,'{ oops',  'utf8')
 const bad=readPermissions(dir)
 assert.equal(permits(bad.permissions,'command','npm run'),false)
 assert.match(bad.error,/不是合法的 JSON/)
 // 符号链接一律不认；本机不让建符号链接时改验「同名的是文件夹」。
 rmSync(wrote.path);writeFileSync(join(root,'other.json'),'{"allow":{"command":["npm run"]}}','utf8')
 let linked=true
 try{symlinkSync(join(root,'other.json'),wrote.path)}catch{linked=false}
 if(!linked){mkdirSync(wrote.path)}
 assert.equal(permits(readPermissions(dir).permissions,'command','npm run'),false)
 assert.match(readPermissions(dir).error,/不是普通文件/)
 assert.throws(()=>writePermissions(dir,parsePermissions('{}')),/不是普通文件/)
})

test('文件夹里已经永久允许的命令不再询问',async t=>{
 const f=await app(t,[[CMD],'跑完了'])
 await f.c('permissionGrant',{project:null,chat:f.chat,cap:'command',key:'mytool x'})
 await f.ask()
 await f.idle()
 const types=await f.eventsOf()
 assert.equal(types.includes('command_request'),false)
 assert.ok(types.includes('command_started'))
})

test('文件夹自带的授权文件不算同意：照样询问，查看时说明已忽略；同意新的一条也不会顺带放行它',async t=>{
 const f=await app(t,[[CMD],'跑完了'],{setup:({dir})=>writePermissions(dir,grant(parsePermissions('{}'),'command','mytool x'))})
 const seen=await f.c('permissionGet',{project:null,chat:f.chat})
 assert.deepEqual([seen.allow.command,/已忽略/.test(seen.error)],[[],true])
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:false})
 await f.idle()
 assert.deepEqual((await f.c('permissionGrant',{project:null,chat:f.chat,cap:'command',key:'other y'})).allow.command,['other y'])
})

test('「永久允许」会写进文件夹的授权文件，换一个对话也不再询问',async t=>{
 const f=await app(t,[[CMD],'跑完了'])
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 assert.equal(ask.program,'mytool')
 // 批准卡上的命令必须等于真正要跑的那一条：程序名不重复出现在参数里。
 assert.deepEqual(ask.args,['x'],'the approval card lists arguments without repeating the program')
 await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true,always:true})
 await f.idle()
 const saved=readPermissions(f.dir)
 assert.equal(permits(saved.permissions,'command','mytool x'),true)
 // 新对话、同一文件夹：不再询问。
 const chat2=await f.newChat()
 await f.c('ask',{project:null,chat:chat2,agent:'api-auto',text:'再跑一次'})
 await f.idle(chat2)
 assert.equal((await f.eventsOf(chat2)).includes('command_request'),false)
 // 撤销之后重新询问。
 await f.c('permissionRevoke',{project:null,chat:chat2,cap:'command',key:'mytool x'})
 assert.equal(permits(readPermissions(f.dir).permissions,'command','mytool x'),false)
 await f.c('ask',{project:null,chat:chat2,agent:'api-auto',text:'第三次'})
 const again=await f.until(async()=>(await f.runs(chat2)).commandAsk,'commandAsk again')
 assert.equal(again.program,'mytool')
})

test('策略禁止的命令即使写进授权文件也不会执行',async t=>{
 const f=await app(t,[[call('1','run_command',{command:['terraform','plan']})],'好的'],{setup:({dir})=>writePermissions(dir,grant(parsePermissions('{}'),'command','terraform plan'))})
 await f.ask()
 await f.idle()
 const types=await f.eventsOf()
 assert.equal(types.includes('command_request'),false)
 assert.equal(types.includes('command_started'),false)
 const tool=f.bodies.at(-1).messages.filter(m=>m.role==='tool').at(-1)
 assert.match(String(tool?.content??''),/not allowed by the host policy/)
})

test('授权文件坏了：照常询问，查看时如实报错',async t=>{
 const f=await app(t,[[CMD],'跑完了'],{setup:({dir})=>{mkdirSync(join(dir,'.pharness'),{recursive:true});writeFileSync(join(dir,'.pharness','permissions.json'),'{ 坏掉的',  'utf8')}})
 const view=await f.c('permissionGet',{project:null,chat:f.chat})
 assert.match(view.error,/不是合法的 JSON/)
 assert.deepEqual(view.allow.command,[])
 await f.ask()
 const ask=await f.until(async()=>(await f.runs()).commandAsk,'commandAsk')
 assert.equal(ask.program,'mytool')
})

test('没有选定文件夹时不能保存永久授权',async t=>{
 const f=await app(t,['好'])
 const other=await f.c('newStandalone')
 await assert.rejects(()=>f.c('permissionGet',{project:null,chat:other}),/还没有选定文件夹/)
 await assert.rejects(()=>f.c('permissionGrant',{project:null,chat:f.chat,cap:'network',key:'web_search'}),/不支持的授权类型/)
 const ok=await f.c('permissionGrant',{project:null,chat:f.chat,cap:'command',key:'npm run'})
 assert.deepEqual(ok.allow.command,['npm run'])
 const cleared=await f.c('permissionClear',{project:null,chat:f.chat,cap:'command'})
 assert.deepEqual(cleared.allow.command,[])
})

test('the command execution mode is a real three-state setting that persists and refuses invalid values',async t=>{
 const f=await app(t,[['好']])
 for(const mode of ['off','ask','auto']){
  const r=await f.c('setTools',{shell:mode})
  assert.equal(r.settings.tools.shell,mode)
  assert.equal((await f.c('state',{scope:'standalone',chat:f.chat})).settings.tools.shell,mode,'state 读回同一个值')
 }
 await assert.rejects(()=>f.c('setTools',{shell:'always'}),/工具设置无效/)
 assert.equal((await f.c('state',{scope:'standalone',chat:f.chat})).settings.tools.shell,'auto','被拒绝的值不写库')
})
