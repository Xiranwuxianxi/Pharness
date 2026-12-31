import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {fileURLToPath} from 'node:url'
import {existsSync} from 'node:fs'
import {service} from './service.mjs'
import {memoryBox,openStore} from './store.mjs'
import {langOf,runCli,makeAsker} from './cli.mjs'
import {USAGE_EN,USAGE_ZH,inLang} from './cli-text.mjs'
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
  const own=await f.call('newStandalone'),title='后台服务已经在运行'
  const named=await f.run(['rename',title,'--chat',String(own),'--lang','en'])
  assert.equal(named.code,0)
  assert.equal(named.out,title+'\n')
  for(const [lang,shown] of [['en','New chat'],['zh','新对话']]){
    const list=await f.run(['chats','--lang',lang])
    assert.equal(list.code,0)
    assert.ok(list.out.split('\n').includes(id+'\t'+shown))
    assert.ok(list.out.split('\n').includes(own+'\t'+title))
  }
  const list=await f.run(['chats','--lang','en','--json'])
  assert.equal(JSON.parse(list.out).find(c=>c.id===id).title,'新对话')
  const search=await f.run(['session','search','新对话','--lang','en','--json'])
  assert.equal(JSON.parse(search.out).data.find(c=>c.id===id).title,'新对话')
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

test('ask：缺少正文按用法错误退出；没有模型时说明怎么办，不建空对话',async t=>{
  const f=rig(t)
  assert.equal((await f.run(['ask'])).code,2)
  const none=await f.run(['ask','你好'])
  assert.equal(none.code,7);assert.match(none.err,/provider add/)
  assert.equal((await f.call('state',{scope:'standalone'})).chats?.length??0,0)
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
  // 项目可以写名称：没有叫这个名字的项目是「未找到」。
  assert.equal((await f.run(['ask','--chat',String(chat),'--project','abc','你好'])).code,4)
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

test('语言：--lang 与环境变量切换；帮助、提示和服务层报错都跟着变',async t=>{
  const f=rig(t),HAN=/[\u3400-\u9fff]/
  assert.equal(HAN.test(USAGE_EN),false)
  // 两种语言的帮助列出同样的命令与选项。
  const words=s=>[...new Set(s.match(/--[a-z-]+|pharness [a-z]+/g))].sort()
  assert.deepEqual(words(USAGE_ZH),words(USAGE_EN))
  assert.match((await f.run(['help','--lang','zh'])).out,/用法/);assert.match((await f.run(['help','--lang','en'])).out,/Usage/)
  assert.equal((await f.run(['help','--lang','fr'])).code,2)
  const add=['task','show','99'],zh=await f.run([...add,'--lang','zh']),en=await f.run([...add,'--lang','en'])
  assert.match(zh.err,/没有找到这个任务/);assert.equal(HAN.test(en.err),false);assert.equal(en.code,4)
  assert.match((await f.run(['ask','--lang','zh'])).err,/要写问题/)
  assert.match((await f.run(['task','list','--lang=zh'])).out,/没有任务/);assert.match((await f.run(['task','list'])).out,/No tasks/)
  await f.run(['config','set','language','zh']);assert.match((await f.run(['task','list'])).out,/没有任务/)
  assert.equal(langOf(['x'],{PHARNESS_LANG:'zh'}),'zh');assert.equal(langOf(['x','--lang','en'],{PHARNESS_LANG:'zh'}),'en')
  // 命令行自己写的英文提示都有中文。
  const src=readFileSync(new URL('./cli.mjs',import.meta.url),'utf8')
  for(const [,m] of src.matchAll(/(?:failure|fail)\('([^']+)'[,)]/g))assert.ok(inLang(m,'zh')!==m||/^server /.test(m),m)
})

// ---- 新命令：exec / dispatch / task / 审批 / JSON 事件 / 退出码 ----
const events=out=>out.trim().split('\n').map(l=>JSON.parse(l))
async function withProject(f){await f.call('modelConnect',{endpoint:'https://x.test/v1',key:'k'});const dir=join(f.root,'web');mkdirSync(dir);writeFileSync(join(dir,'a.txt'),'1');const {out,code}=await f.run(['project','add',dir,'--json']);assert.equal(code,0);return {dir,id:events(out)[0].data.id}}
test('exec：做完一件事，JSON 事件带版本号，改动只在副本，合并后落盘',async t=>{
  const f=rig(t,[[call('1','write_file',{path:'b.txt',content:'新'})],'写好了']),p=await withProject(f)
  const r=await f.run(['exec','--project','web','--json','--stream','写一个文件'])
  const list=events(r.out);assert.equal(r.code,0,r.out+r.err);assert.ok(list.every(x=>x.v===1));assert.ok(list.some(x=>x.type==='task'&&x.status==='running'))
  const last=list.at(-1);assert.deepEqual([last.type,last.command,last.ok,last.data.status],['result','exec',true,'ok']);const task=last.data.tasks[0];assert.equal(task.status,'review');assert.equal(existsSync(join(p.dir,'b.txt')),false)
  assert.match((await f.run(['task','diff',String(task.id)])).out,/b\.txt/)
  const no=await f.run(['task','merge',String(task.id)]);assert.equal(no.code,3,'非交互时合并要批准');assert.equal(existsSync(join(p.dir,'b.txt')),false)
})
test('exec：需要文件夹授权时非交互停下，退出码 3，不替用户放行',async t=>{
  const f=rig(t),p=await withProject(f);await f.call('projectPermission',{project:p.id,permission:'ask'})
  const r=await f.run(['exec','--project','web','--json','看看']);assert.equal(r.code,3);assert.equal(events(r.out).at(-1).data.tasks[0].reason,'folder_access');assert.equal((await f.call('approvals')).length,1)
  assert.equal((await f.run(['approve','--json'])).code,0);assert.equal((await f.call('approvals')).length,0)
})
test('退出码与校验：未知项目 4、参数错误 2、不可用 7；JSON 出错时标准输出仍是一行 JSON',async t=>{
  const f=rig(t);await withProject(f)
  for(const [argv,code] of [[['exec','--project','nope','x'],4],[['task','show','99'],4],[['task','show','abc'],2],[['exec'],2],[['task','list','--timeout','x'],2],[['config','set','nope','1'],2],[['project','archive','1'],7],[['theme'],7],[['attach','1'],4],[['frobnicate'],2],[['task','list','--concurrency','0'],2]]){
    const r=await f.run([...argv,'--json']);assert.equal(r.code,code,argv.join(' ')+' '+r.out+r.err);const e=events(r.out);assert.equal(e.length,1,argv.join(' '));assert.deepEqual([e[0].v,e[0].type,e[0].ok],[1,'error',false]);assert.ok(e[0].error.code&&e[0].error.message)
  }
  // -- 之后的内容原样当正文，横线开头也不当选项。
  assert.equal((await f.run(['exec','--project','web','--read-only','--','--help','是什么意思'])).code,0)
})
test('ask：不带 --chat 时新建会话并回答；同一会话可以接着问',async t=>{
  const f=rig(t);await withProject(f);const a=events((await f.run(['ask','--project','web','你好','--json'])).out).at(-1);assert.equal(a.data.text,'终端里的回答')
  const b=await f.run(['ask','--chat',String(a.data.chat),'--project','1','再问','--json']);assert.equal(JSON.parse(b.out).chat,a.data.chat)
  assert.equal((await f.run(['session','show',String(a.data.chat)])).code,0);assert.match((await f.run(['session','export','--chat',String(a.data.chat),'md',join(f.root,'x.md')])).out,/x\.md/)
})

test('exec 超时：退出码 6，不是等待批准',async t=>{
  const f=rig(t);await withProject(f);const handle=f.api.handle,api={...f.api,handle:async a=>{const r=await handle.call(f.api,a);const fix=x=>({...x,status:'interrupted',reason:'timeout'});if(a.op==='taskList')return r.map(fix);if(a.op==='taskGet')return {...r,task:fix(r.task)};return r}}
  assert.equal((await f.run(['exec','--project','web','--json','慢任务'],{api})).code,6)
})

test('usage --project 只算这个项目，不把别处的用量算进来',async t=>{
  const f=rig(t);await withProject(f);await f.run(['ask','--project','web','你好']);await f.run(['project','add',f.root,'--name','other','--json'])
  const web=events((await f.run(['usage','--project','web','--json'])).out).at(-1).data;assert.equal(web.totals.calls,1);assert.equal(web.totals.inputTokens,5);assert.equal(web.totals.outputTokens,1)
  const list=events((await f.run(['project','list','--json'])).out).at(-1).data,other=list.find(p=>p.name!=='web');if(other){const o=events((await f.run(['usage','--project',other.name,'--json'])).out).at(-1).data;assert.equal(o.totals.calls,0)}
  assert.ok(other,'需要第二个项目才能证明没有串')
  assert.match((await f.run(['usage','--project','web','--lang','en'])).out,/Last 7 days/)
})

test('命令行写法：帮助和需求里列出的每一种都有对应执行，或明确说明不可用',async t=>{
  const f=rig(t);await withProject(f)
  const id=events((await f.run(['task','create','--project','web','--json','写点东西'])).out).at(-1).data.tasks[0].id;const r=await f.run(['task','handoff',String(id),'--agent','native','--json']);assert.equal(r.code,0,r.out)
  const out=join(f.root,'mem.md');await f.run(['memory','search','x']);assert.equal((await f.run(['memory','export',out])).code,0);assert.ok(existsSync(out));assert.equal((await f.run(['memory','export',out])).code,1)
  for(const line of ['doctor','project list','project show 1','project switch 1','session list','session archive 1','agent list','agent detect','agent show native','task list','task logs '+id,'task undo','models list','provider list','provider refresh 1','quota','usage','usage --project web','memory search x','memory show','checkpoint list','mcp list','skills list','plugins list','permissions list','hooks list','config get language','config set language en','approvals','commands','server status']){
    const x=await f.run([...line.split(' '),'--json']),e=events(x.out).at(-1);assert.ok(x.code===0||e.error&&!/Unknown command|unknown command/.test(e.error.message)&&e.error.code!=='usage'||x.code===7,line+' '+x.out)
  }
})

test('context：--json 保留原有字段并带上 view',async t=>{
  const f=rig(t),chat=await ready(f)
  await f.call('message',{chat,text:'第一条'})
  const plain=await f.run(['context','--chat',String(chat),'--json'])
  assert.equal(plain.code,0,plain.out+plain.err)
  const d=events(plain.out).at(-1).data
  assert.equal(d.view.limit,128000);assert.equal(d.view.auto,true);assert.equal(typeof d.used,'number');assert.equal(typeof d.budget,'number');assert.equal(d.messages>=1,true)
  const view={model:'gpt-test',window:400000,windowSource:'learned',limit:400000,auto:true,used:100000,parts:[{key:'messages',tokens:100000}],compacting:false,compactedAt:null}
  const handle=f.api.handle,api={handle:async a=>{const r=await handle.call(f.api,a);return a.op==='state'&&r?.context?{...r,context:{...r.context,view}}:r},remote:false}
  const withView=await f.run(['context','--chat',String(chat),'--json'],{api})
  assert.equal(withView.code,0,withView.out+withView.err);assert.deepEqual(events(withView.out).at(-1).data.view,view)
  const text=await f.run(['context','--chat',String(chat),'--lang','zh'],{api})
  assert.match(text.out,/已使用 25%  10万 \/ 40万/);assert.match(text.out,/对话/);assert.match(text.out,/模型 gpt-test · 上限来源：实测得到/)
  const en=await f.run(['context','--chat',String(chat)],{api})
  assert.match(en.out,/Used 25%  100k \/ 400k/);assert.equal(/[\u3400-\u9fff]/.test(en.out),false,en.out)
})
