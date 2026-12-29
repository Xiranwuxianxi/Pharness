import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {service} from './service.mjs'
import {memoryBox,openStore} from './store.mjs'
import {runCli,makeAsker} from './cli.mjs'
import {permits,readPermissions} from './permissions.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})

function rig(t,script=['终端里的回答']){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-cli-')),dir=join(root,'docs')
  mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'内容')
  let turn=0
  const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
    memoryRoot:join(root,'memory'),modelProbe:false,commandAskMs:20000,
    fetch:async(url,q)=>{
      if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
      const m=script[turn++%script.length]
      return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}
    }})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  const run=async(argv,opts={})=>{
    let out='',err=''
    const code=await runCli(argv,{api,dbPath:join(root,'t.sqlite'),interactive:false,
      stdout:{write:s=>{out+=s}},stderr:{write:s=>{err+=s}},...opts})
    return {code,out,err}
  }
  return {api,dir,root,run,call:(op,a={})=>api.handle({op,...a})}
}

async function ready(f){
  await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  return f.call('newStandalone')
}

test('help 和未知命令',async t=>{
  const f=rig(t)
  const help=await f.run(['help'])
  assert.equal(help.code,0)
  assert.match(help.out,/pharness status/)
  const bad=await f.run(['nope'])
  assert.equal(bad.code,2)
  assert.match(bad.err,/pharness status/)
})

test('status 只报数量和开关，不含任何密钥',async t=>{
  const f=rig(t)
  await ready(f)
  const {code,out}=await f.run(['status','--json'])
  assert.equal(code,0)
  const view=JSON.parse(out)
  assert.equal(view.projects,0)
  assert.equal(view.standaloneChats,1)
  assert.equal(view.models>=1,true)
  assert.doesNotMatch(out,/secret|"key"|sk-/i)
})

test('new 与 chats：命令行建对话，列表里立刻看得到',async t=>{
  const f=rig(t)
  const made=await f.run(['new','--json'])
  assert.equal(made.code,0)
  const id=JSON.parse(made.out).chat
  const list=await f.run(['chats','--json'])
  assert.ok(JSON.parse(list.out).some(c=>c.id===id))
})

test('ask：终端发消息，答案写回同一份对话数据',async t=>{
  const f=rig(t)
  const chat=await ready(f)
  const {code,out}=await f.run(['ask','--chat',String(chat),'你好'])
  assert.equal(code,0)
  assert.match(out,/终端里的回答/)
  const st=await f.call('state',{scope:'standalone',chat})
  assert.deepEqual(st.messages.map(m=>m.role),['user','gpt-test'])
  assert.equal(st.messages[0].body,'你好')
})

test('ask：缺少 --chat 或正文时按用法错误退出',async t=>{
  const f=rig(t)
  assert.equal((await f.run(['ask','你好'])).code,2)
  assert.equal((await f.run(['ask','--chat','1'])).code,2)
})

test('ask：非交互环境下需要批准的命令一律拒绝，不执行',async t=>{
  const f=rig(t,[[call('1','run_command',{command:['mytool','x']})],'没跑成'])
  const chat=await ready(f)
  await f.call('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await f.call('setTools',{shell:'ask'})
  const {code,out,err}=await f.run(['ask','--chat',String(chat),'跑一下'])
  assert.equal(code,0)
  assert.match(err,/not a terminal: denied/)
  assert.match(out,/没跑成/)
  const {runs}=await f.call('chatRuns',{chat})
  const run=runs.reduce((a,b)=>(a.id>b.id?a:b))
  const types=(await f.call('chatRuns',{chat,run:run.id})).events.map(e=>e.type)
  assert.ok(types.includes('command_request'))
  assert.equal(types.includes('command_started'),false)
})

test('permissions：查看、授予，永久授权落进选定文件夹',async t=>{
  const f=rig(t)
  const chat=await ready(f)
  await f.call('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  const before=await f.run(['permissions','--chat',String(chat),'--json'])
  assert.equal(before.code,0)
  assert.deepEqual(JSON.parse(before.out).allow.command,[])
  const granted=await f.run(['permissions','grant','command','npm run','--chat',String(chat)])
  assert.equal(granted.code,0)
  assert.equal(permits(readPermissions(f.dir).permissions,'command','npm run'),true)
  const revoked=await f.run(['permissions','revoke','command','npm run','--chat',String(chat)])
  assert.equal(revoked.code,0)
  assert.equal(permits(readPermissions(f.dir).permissions,'command','npm run'),false)
  assert.equal((await f.run(['permissions','grant','command','npm run'])).code,2)
})

test('真实入口：--db 指定数据库，不会误用相对路径当库名',async t=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-cli-exec-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const db=join(root,'own.sqlite')
  const cli=fileURLToPath(new URL('./cli.mjs',import.meta.url))
  const {stdout}=await promisify(execFile)(process.execPath,[cli,'status','--json','--db',db],{cwd:root})
  assert.equal(JSON.parse(stdout).database,db)
  assert.equal(existsSync(join(root,'status')),false)
  assert.equal(existsSync(db),true)
})

test('参数解析：--json 不吞掉后面的正文，用法错误返回 2',async t=>{
  const f=rig(t)
  const chat=await ready(f)
  const asked=await f.run(['ask','--chat',String(chat),'--json','你好'])
  assert.equal(asked.code,0)
  const view=JSON.parse(asked.out)
  assert.equal(view.chat,chat)
  assert.equal(view.text,'终端里的回答')
  const messages=await f.call('state',{scope:'standalone'})
  assert.ok(messages.messages.some(m=>m.role==='user'&&m.body==='你好'))
  // 用法错误是 2，运行失败是 1，未知命令也是 2。
  assert.equal((await f.run(['ask','--chat',String(chat),'--project','abc','你好'])).code,2)
  assert.equal((await f.run(['chats','--project','0'])).code,2)
  assert.equal((await f.run(['nope'])).code,2)
  assert.equal((await f.run(['ask','--chat',String(chat)])).code,2)
})

test('交互式批准可以连续问多次：同一个 readline 不会在第二次报错',async()=>{
  const {PassThrough}=await import('node:stream')
  const input=new PassThrough(),output=new PassThrough(),lines=[]
  output.on('data',d=>lines.push(String(d)))
  const ask=makeAsker(true,()=>{},{input,output})
  const first=ask('one? ');input.write('y\n');assert.equal(await first,true)
  const second=ask('two? ');input.write('n\n');assert.equal(await second,false)
  const third=ask('three? ');input.write('yes\n');assert.equal(await third,true)
  ask.close()
  // 输入关闭之后不再抛错，直接拒绝。
  assert.equal(await ask('four? '),false)
})

test('status 统计废弃连接：废弃信息挂在连接对象上',async()=>{
  let out=''
  const api={handle:async({op})=>{
    if(op==='state')return {projects:[],standaloneChats:[],settings:{tools:{},webSearch:false}}
    if(op==='modelInfo')return {connections:[{id:1,retired:null},{id:2,retired:{reason:'key'}},{id:3,retired:{reason:'quota'}}],models:[{id:1}]}
    throw new Error('unexpected op '+op)
  }}
  const code=await runCli(['status','--json'],{api,stdout:{write:s=>{out+=s}},stderr:{write(){}},interactive:false,dbPath:'x'})
  assert.equal(code,0)
  const view=JSON.parse(out)
  assert.equal(view.modelConnections,3)
  assert.equal(view.retiredConnections,2)
})

test('真实入口：退役连接按生产网关形状统计（真实 service、真实存储、真实 CLI 进程）',async t=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-cli-retired-')),db=join(root,'retired.sqlite')
  t.after(()=>{try{rmSync(root,{recursive:true,force:true})}catch{}})
  // 真实服务层写入一条连接；密钥用默认机器密钥，与随后启动的 CLI 进程一致。
  const api=service(undefined,db,{botAuto:false,permanentAuto:false,modelProbe:false,noFetch:true,searchProvider:null,members:()=>({}),
    fetch:async url=>url.endsWith('/models')?{ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}:{ok:false,status:500,json:async()=>({})}})
  await api.handle({op:'modelConnect',endpoint:'https://x.test/v1',key:'k'})
  const info=await api.handle({op:'modelInfo'})
  assert.equal(info.connections.length,1)
  assert.equal(info.connections[0].retired,null,'a fresh connection is not retired')
  const id=info.connections[0].id
  await api.close()
  // 生产退役路径：网关自己调用的 catalog.expire，不是手写 SQL。
  const store=openStore(db)
  try{store.models.expire(id,{reason:'key'})}finally{store.close()}
  const cli=fileURLToPath(new URL('./cli.mjs',import.meta.url))
  const {stdout}=await promisify(execFile)(process.execPath,[cli,'status','--json','--db',db],{cwd:root})
  const view=JSON.parse(stdout)
  assert.equal(view.modelConnections,1)
  assert.equal(view.retiredConnections,1,'an expired connection is counted from the production shape')
})

test('输入在等待批准时结束：这次批准按拒绝处理，不会一直挂着',async()=>{
  const {PassThrough}=await import('node:stream')
  const input=new PassThrough(),output=new PassThrough()
  const ask=makeAsker(true,()=>{},{input,output})
  const waiting=ask('one? ')
  // 问题已经弹出之后输入直接结束。
  input.end()
  const answer=await Promise.race([waiting,new Promise(r=>setTimeout(()=>r('unresolved'),500))])
  assert.equal(answer,false)
  // 结束之后再问也直接拒绝；关闭是幂等的。
  assert.equal(await ask('two? '),false)
  ask.close()
  ask.close()
})
