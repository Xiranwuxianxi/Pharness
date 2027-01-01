import {test} from 'node:test'
import {acpPermission} from './access.mjs'
import assert from 'node:assert/strict'
import {existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, realpathSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {callCli, runProcess, resolveCommand, which, newest, launchSpec} from './assistants-process.mjs'
import {safeError} from './cast-output.mjs'
import {createServer} from 'node:http'
import {chatEndpoint} from './assistants-http.mjs'
import {promptWithContext,taskPackagePrompt} from './cast.mjs'
import {PROGRESS_GUIDE} from './gateway.mjs'
import {openStore} from './store.mjs'
import {classify} from './classify.mjs'
import {quotaPeers,withQuota} from './cast.mjs'
import {workCopies} from './workcopy.mjs'

test('M2 task packages use the read-only ask framing and omit host paths and acceptance metadata',()=>{
 const pkg={title:'Inspect',brief:'Check supplied evidence',materials:['public facts'],scene:'work',isolation:'minimal',depth:0,root:1,attempt:1,
   acceptance:{workdir:'C:\\Private\\Repo',doneMeans:'PRIVATE ACCEPTANCE',checks:[]}}
 const prompt=taskPackagePrompt(pkg)
 assert.match(prompt,/Read-only task package/);assert.match(prompt,/Do not delegate/)
 assert.doesNotMatch(prompt,/Private|ACCEPTANCE|acceptance|root|attempt/)
 assert.throws(()=>taskPackagePrompt({...pkg,isolation:'neutral'}),/派发隔离尚未验证/)
})

test('v0.20 dispatch always carries the progress contract before optional untrusted context',()=>{
 for(const context of [undefined,{summary:'old',messages:[{role:'user',body:'earlier'}]},
  {instructions:'user rule',reference:'<<<UNTRUSTED_fixture\nnotes\nfixtureUNTRUSTED>>>'}]){
  const prompt=promptWithContext('continue',context)
  assert.ok(prompt.includes(PROGRESS_GUIDE))
  assert.ok(prompt.indexOf(PROGRESS_GUIDE)<prompt.indexOf('Current user message:'))
  if(context?.reference)assert.ok(prompt.indexOf(PROGRESS_GUIDE)<prompt.indexOf('<<<UNTRUSTED_'))
 }
})

const here = dirname(fileURLToPath(import.meta.url))
const win = process.platform === 'win32'
const cliSource = String.raw`
import {readFileSync, writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
const [kind,...args]=process.argv.slice(2)
if(kind==='codex'&&args[0]==='mcp'){
 // FIXTURE_MCP: servers from the user's config; "stuck" ones ignore the override.
 if(process.env.FIXTURE_MCP==='broken'){console.log('not json');process.exit(0)}
 const off=args.filter(a=>/^mcp_servers\..+\.enabled=false$/.test(a)).map(a=>a.split('.')[1])
 console.log(JSON.stringify((process.env.FIXTURE_MCP||'').split(',').filter(Boolean).map(name=>({name,enabled:name.startsWith('stuck')||!off.includes(name)}))));process.exit(0)
}
const input=readFileSync(0,'utf8')
if(process.env.FIXTURE_MODE==='quota'){console.error('quota exceeded token=fixture-secret-value C:\\private\\credentials');process.exit(2)}
const record={kind,args,input,cwd:process.cwd(),pid:process.pid,ppid:process.ppid,env:Object.fromEntries(['PHARNESS_CHAT','PHARNESS_PROJECT','AGENT_CAST_ACTIVE','CLAUDECODE','CODEX_THREAD_ID','FIXTURE_VALUE'].map(k=>[k,process.env[k]??null]))}
if(process.env.FIXTURE_RECORD)writeFileSync(process.env.FIXTURE_RECORD,JSON.stringify(record))
if(process.env.FIXTURE_MODE==='error'){
 console.error('401 Unauthorized token=fixture-secret-value '+ 'noise '.repeat(2000));process.exit(2)
}
if(process.env.FIXTURE_MODE==='logs'){
 process.stderr.write('session id: fixture-session\nsandbox: workspace-write\nmodel: fixture-model\n')
 process.stderr.write('x'.repeat(2*1024*1024));process.stdout.write('progress '.repeat(300000))
}
if(process.env.FIXTURE_MODE==='hang'){
 const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'})
 writeFileSync(process.env.FIXTURE_PIDS,JSON.stringify([process.pid,child.pid]))
 process.on('SIGTERM',()=>{});setInterval(()=>{},1000)
}else{
 if(process.env.FIXTURE_MUTATE)writeFileSync(process.env.FIXTURE_MUTATE,'changed')
 const answer=process.env.FIXTURE_MODE==='long-answer'?'start-'+String.fromCodePoint(0x1f680).repeat(400000):'answer\n\n[session id: fake]'
 if(kind==='codex'){
  const sandbox=args.find(a=>a.startsWith('sandbox_mode='))?.match(/workspace-write|read-only/)?.[0]||'workspace-write'
  if(process.env.FIXTURE_MODE!=='logs')console.error('sandbox: '+(process.env.FIXTURE_SANDBOX||sandbox)+'\nmodel: fixture-model\nreasoning effort: high')
  if(process.env.FIXTURE_MODE!=='stdout')writeFileSync(args[args.indexOf('-o')+1],answer)
  else console.log(answer)
  if(process.env.FIXTURE_MODE==='nonzero')process.exitCode=2
 }else if(kind==='pi')console.log(answer)
 else {
  console.log('progress before JSON')
  const login=kind==='qoder'&&process.env.FIXTURE_MODE==='qoder-login'
  if(login)console.error('1 warning loading skill configs. Use /skills to see details.')
  const data=login?{result:'Not logged in · Please run /login',is_error:true}:kind==='claude'||kind==='qoder'?{result:answer,is_error:false}:kind==='openclaw'?{final:answer}:{response:answer}
  console.log(JSON.stringify(data))
 }
}
`
const acpSource = String.raw`
import {createInterface} from 'node:readline'
import {appendFileSync,writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
const send=m=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',...m})+'\n')
const record=m=>{if(process.env.FIXTURE_RECORD)appendFileSync(process.env.FIXTURE_RECORD,JSON.stringify(m)+'\n')}
record({pid:process.pid,chat:process.env.PHARNESS_CHAT,project:process.env.PHARNESS_PROJECT,git:process.env.GIT_DIR,ceiling:process.env.GIT_CEILING_DIRECTORIES})
let promptId
function answer(){
 if(process.env.FIXTURE_MODE==='logs'){
  process.stderr.write('x'.repeat(2*1024*1024))
  send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'prelude '.repeat(300000)}}}})
  send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'tool_call_update',content:[{type:'text',text:'output '.repeat(300000)}]}}})
 }
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'intermediate'}}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'tool_call',kind:'read'}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'private'}}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:process.env.FIXTURE_MODE==='long-answer'?'start-'+String.fromCodePoint(0x1f680).repeat(400000):'ACP answer\n\n[session id: fake]'}}}})
 send({id:promptId,result:{stopReason:process.env.FIXTURE_MODE==='incomplete'?'max_turn_requests':'end_turn'}})
}
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);record(m)
 if(m.method==='initialize'){
  if(process.env.FIXTURE_MODE==='init-hang')return
  if(process.env.FIXTURE_MODE==='auth')return send({id:m.id,error:{code:-32000,message:'401 login required token=fixture-secret-value'}})
  send({id:m.id,result:{protocolVersion:1}})
 }else if(m.method==='session/new'){
  send({id:m.id,result:{sessionId:'s1',...(process.env.FIXTURE_MODE==='legacy'?{models:{availableModels:[{modelId:'model-1',name:'Fixture'}]}}:{configOptions:[{id:'model',category:'model',options:[{group:'models',options:(process.env.FIXTURE_MODELS||'model-1').split(',').map(value=>({value,name:'Fixture'}))}]},{id:'depth',category:'thought_level',options:[{value:'high'}]}]})}})
 }else if(m.method==='session/set_config_option'||m.method==='session/set_model'){globalThis.picked=true;send({id:m.id,result:{}})}
 else if(m.method==='session/prompt'){
  promptId=m.id
  if(process.env.FIXTURE_MODE==='stale-key'&&!globalThis.picked)return send({id:m.id,error:{code:-32603,message:'Invalid API-key provided.'}})
  if(process.env.FIXTURE_MODE==='exit')return process.exit(7)
  if(process.env.FIXTURE_MODE==='hang'){
   const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})
   writeFileSync(process.env.FIXTURE_PIDS,JSON.stringify([process.pid,child.pid]));return
  }
  if(process.env.FIXTURE_MODE==='overflow'){process.stdout.write('x'.repeat(2*1024*1024));return}
  send({id:91,method:'session/request_permission',params:{sessionId:'s1',toolCall:{kind:process.env.FIXTURE_MODE==='copy-write'?'edit':'read'},options:process.env.FIXTURE_MODE==='deny'?[]:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'reject'}]}})
 }else if(m.id===91){
  if(process.env.FIXTURE_MODE==='copy-write'&&m.result.outcome.optionId==='once')writeFileSync('local-edit.txt','changed only in the copy')
  send({id:92,method:'fs/read_text_file',params:{}})
 }else if(m.id===92)answer()
 else if(m.method==='session/cancel')record({cancelled:true})
})
setInterval(()=>{},1000)
`

async function fixture(t, members = {}) {
  const parent = resolve(here, '../../.local')
  mkdirSync(parent, {recursive:true})
  const root = realpathSync.native(mkdtempSync(join(parent, 'cast-test-')))
  const previous = {...process.env}
  for (const key of ['LOCALAPPDATA','APPDATA','HOME','USERPROFILE','XDG_DATA_HOME']) process.env[key] = root
  process.env.PATH = root
  process.env.AGENT_CAST_RETRY_COOLDOWN = '0'
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS = '5000'
  for (const key of Object.keys(process.env)) if (/^(?:FIXTURE_|(?:PHARNESS|AGENT_CAST)_(?:DSH|OPENCODE|QODER)$)/.test(key)) delete process.env[key]
  const cli = join(root, 'fake-cli.mjs'), acp = join(root, 'fake-acp.mjs')
  writeFileSync(cli, cliSource); writeFileSync(acp, acpSource)
  const api = await import('./cast.mjs?fixture=' + crypto.randomUUID())
  mkdirSync(dirname(api.config), {recursive:true})
  function configure(entries, extra = {}) {writeFileSync(api.config, JSON.stringify({members:entries,tested:{},scenes:{},...extra}))}
  configure(Object.fromEntries(Object.entries(members).map(([id, kind]) => [id, {kind,cmd:[process.execPath,kind==='acp'?acp:cli,...(kind==='acp'?[]:[kind])],short:id}])))
  const record = join(root, 'record.json'), pids = join(root, 'pids.json')
  process.env.FIXTURE_RECORD = record; process.env.FIXTURE_PIDS = pids
  t.after(() => {
    // Only this fixture's directory is removed. Child teardown happens before each assertion returns.
    if (existsSync(pids)) for (const pid of JSON.parse(readFileSync(pids))) try {process.kill(pid,'SIGKILL')} catch {}
    for (const key of Object.keys(process.env)) if (!Object.hasOwn(previous,key)) delete process.env[key]
    Object.assign(process.env, previous)
    rmSync(root,{recursive:true,force:true})
  })
  const events = () => readFileSync(record,'utf8').trim().split('\n').map(s=>JSON.parse(s))
  return {root,cli,acp,api,record,pids,configure,events,read:()=>JSON.parse(readFileSync(record,'utf8'))}
}
function alive(pid) {try{process.kill(pid,0);return true}catch{return false}}
async function waitFor(check) {
  for(let i=0;i<150;i++){if(check())return;await delay(20)}
  assert.fail('fixture did not reach the expected state')
}
async function reaped(pids) {
  try{await waitFor(()=>pids.every(pid=>!alive(pid)))}catch{assert.fail('Surviving process IDs: '+pids.filter(alive).join(', '))}
  assert.ok(pids.every(pid=>!alive(pid)), 'assistant or descendant survived')
}

test('discover uses configured members with an empty PATH and no Python', async t => {
  const f=await fixture(t,{claude:'claude',kimi:'acp',dsh:'acp',codex:'codex',opencode:'acp',antigravity:'agy'})
  assert.equal(which('python'),undefined)
  const {agents,notices}=await f.api.discover()
  assert.deepEqual(notices,[])
  assert.equal(agents.length,6)
  assert.deepEqual(agents.find(a=>a.id==='dsh'),{id:'dsh',label:'DeepSeek Harness',mode:'acp',login:true})
  assert.equal(agents.find(a=>a.id==='antigravity').label,'Gemini · Antigravity')
  assert.equal(await f.api.ask('claude','question'),'answer')
  assert.ok(JSON.parse(readFileSync(f.api.config)).tested.claude.answers)
})

test('discovery reports empty, invalid and unavailable configurations safely',async t=>{
  const f=await fixture(t)
  assert.match((await f.api.discover()).notices.join(),/未找到/)
  await assert.rejects(f.api.ask('missing','q'),/重新扫描/)
  writeFileSync(f.api.config,'{"members": "token=fixture-secret-value"}')
  const broken=await f.api.discover()
  assert.match(broken.notices.join(),/配置格式无效/)
  assert.ok(!broken.notices.join().includes('fixture-secret-value'))
  f.configure({missing:{kind:'claude',cmd:[join(f.root,'missing.exe')]}})
  assert.equal((await f.api.discover()).agents.length,1)
  await assert.rejects(f.api.ask('missing','q'),/找不到助手程序/)
  assert.equal(existsSync(f.record),false)
})

test('discovery repairs registered paths, adds known CLI members and preserves settings',async t=>{
  const f=await fixture(t)
  const entry=join(f.root,win?'dsh.cmd':'dsh')
  writeFileSync(entry,win?'@echo off\r\n':'#!/bin/sh\n');chmodSync(entry,0o755)
  f.configure({dsh:{kind:'acp',cmd:['missing-program'],model:'saved-model',env_file:'saved.env'}},{scenes:{ask:{set:{dsh:{effort:'high'}}}},tested:{dsh:{answers:true,writes:false}}})
  await f.api.discover()
  const cfg=JSON.parse(readFileSync(f.api.config))
  assert.equal(realpathSync.native(cfg.members.dsh.cmd[0]),realpathSync.native(entry))
  assert.deepEqual(cfg.members.dsh.cmd.slice(1),['--profile','acp'])
  assert.equal(cfg.members.dsh.model,'saved-model')
  assert.equal(cfg.members.dsh.env_file,'saved.env')
  assert.equal(cfg.tested.dsh.writes,false)
  f.configure({})
  assert.equal((await f.api.discover()).agents[0].id,'dsh')
})

for(const kind of ['claude','codex','agy','zcode','openclaw','qoder'])test('CLI '+kind+' keeps arguments, environment, prompt and output cleaning',async t=>{
  const f=await fixture(t,{local:kind})
  const envFile=join(f.root,'member.env')
  writeFileSync(envFile,'# ignored\nexport FIXTURE_VALUE="value from file"\nPHARNESS_CHAT=stale\n')
  f.configure({local:{kind,cmd:[process.execPath,f.cli,kind],env_file:envFile,model:kind==='zcode'?'':'fixture-model',effort:'high'}},{scenes:{ask:{set:{local:{effort:'high'}}}}})
  process.env.CLAUDECODE='outer';process.env.CODEX_THREAD_ID='outer'
  const answer=await f.api.ask('local','question & % ! "\nnext','', '',{chat:42,project:8,context:{summary:'past'}})
  assert.equal(answer,'answer')
  const record=f.read()
  assert.deepEqual(record.env,{PHARNESS_CHAT:'42',PHARNESS_PROJECT:'8',AGENT_CAST_ACTIVE:'1',CLAUDECODE:null,CODEX_THREAD_ID:null,FIXTURE_VALUE:'value from file'})
  const prompt=['agy','zcode'].includes(kind)?record.args[record.args.indexOf('-p')+1]:record.input
  assert.match(prompt,/The user is present[\s\S]*Do not create, change or delete files in the project directory/);assert.match(prompt,/past/);assert.match(prompt,/question & % ! "/)
  assert.equal(existsSync(record.cwd),false,'isolated workspace was removed')
  if(kind==='codex'){
    assert.deepEqual(record.args.slice(0,4),['exec','--skip-git-repo-check','-c','sandbox_mode="workspace-write"'])
    assert.ok(record.args.includes('model="fixture-model"'))
    assert.ok(record.args.includes('model_reasoning_effort="high"'))
    assert.equal(existsSync(record.args[record.args.indexOf('-o')+1]),false)
  }else if(kind==='claude'){
    assert.deepEqual(record.args.slice(0,3),['-p','--output-format','json'])
    assert.ok(record.args.includes(win?'bypassPermissions':'acceptEdits'))
  }else if(kind==='agy')assert.ok(record.args.includes('--print-timeout'))
  else if(kind==='zcode')assert.ok(record.args.includes('--cwd'))
  else if(kind==='qoder'){
    assert.deepEqual(record.args.slice(0,4),['-p','--output-format','json','--no-session-persistence'])
    assert.equal(record.args[record.args.indexOf('-m')+1],'fixture-model')
    assert.equal(record.args[record.args.indexOf('--reasoning-effort')+1],'high')
    assert.ok(record.args.includes(win?'bypass_permissions':'accept_edits'))
  }
  else assert.deepEqual(record.args.slice(0,4),['agent','exec','--message-file','-'])
})

test('dispatched work uses an enforced read-only mode or does not start',async t=>{
  for(const kind of ['codex','claude']){
    const f=await fixture(t);f.configure({local:{kind,cmd:[process.execPath,f.cli,kind]}})
    if(kind==='codex')writeFileSync(f.cli,readFileSync(f.cli,'utf8').replace('sandbox: workspace-write','sandbox: read-only'))
    assert.equal(await f.api.ask('local','question','','',{dispatch:true}),'answer')
    const args=f.read().args.join(' ')
    assert.ok(!/bypass|acceptEdits|workspace-write/.test(args),args)
    assert.ok(kind==='codex'?args.includes('sandbox_mode="read-only"'):args.includes('--restricted --tools Read,Glob,Grep --strict-mcp-config --permission-mode manual'),args)
  }
  for(const kind of ['agy','qoder','zcode','openclaw']){
    const f=await fixture(t);f.configure({local:{kind,cmd:[process.execPath,f.cli,kind]}})
    await assert.rejects(f.api.ask('local','question','','',{dispatch:true}),/只读模式/)
    assert.throws(()=>f.read(),undefined,kind+' never started')
  }
})

test('a restricted Codex starts only after its configured external tools are confirmed off',async t=>{
  const f=await fixture(t);f.configure({local:{kind:'codex',cmd:[process.execPath,f.cli,'codex']}})
  writeFileSync(f.cli,readFileSync(f.cli,'utf8').replace('sandbox: workspace-write','sandbox: read-only'))
  const run=()=>f.api.ask('local','question','','',{policy:'read'})
  for(const value of ['stuck_one','bad name','broken']){
    process.env.FIXTURE_MCP=value
    await assert.rejects(run(),/未按受限策略启动/);assert.throws(()=>f.read(),undefined,value+' never started')
  }
  process.env.FIXTURE_MCP='docs,browser';assert.equal(await run(),'answer')
  const args=f.read().args.join(' ')
  for(const part of ['--disable plugins','--disable apps','--disable hooks','web_search="disabled"','mcp_servers.docs.enabled=false','mcp_servers.browser.enabled=false','notify=[]'])assert.ok(args.includes(part),part)
  assert.equal(await f.api.ask('local','question','','',{policy:'chat'}).catch(e=>e.message)!==undefined,true)
  assert.equal(f.read().args.includes('--disable'),false,'ordinary chats keep the user configuration')
})

test('a restricted Codex reporting a different sandbox cannot supply staged edits',async t=>{
 const f=await fixture(t,{codex:'codex'})
 const copy=join(f.root,'copy');mkdirSync(copy)
 process.env.FIXTURE_SANDBOX='danger-full-access'
 await assert.rejects(f.api.ask('codex','q','',copy,{policy:'copy_edit'}),/different sandbox/)
})

test('policy decides access: desktop only for a restricted Claude, unknown policies never start',async t=>{
  const f=await fixture(t);f.configure({local:{kind:'claude',cmd:[process.execPath,f.cli,'claude']},cx:{kind:'codex',cmd:[process.execPath,f.cli,'codex']}})
  await assert.rejects(f.api.ask('local','q','','',{policy:'anything'}));assert.throws(()=>f.read())
  await f.api.ask('local','q','','',{policy:'read'});assert.equal(f.read().args.includes('--mcp-config'),false)
  await f.api.ask('local','q','','',{policy:'read',desktop:true})
  const {args}=f.read(),file=args[args.indexOf('--mcp-config')+1]
  assert.equal(args[args.indexOf('--allowedTools')+1],'mcp__pharness-desktop');assert.ok(args.includes('--restricted'));assert.equal(existsSync(file),false,'removed after the run')
  writeFileSync(f.cli,readFileSync(f.cli,'utf8').replace('sandbox: workspace-write','sandbox: read-only'))
  await f.api.ask('cx','q','','',{policy:'read',desktop:true})
  assert.match(f.read().input,/Desktop control is not available/);assert.equal(f.read().args.includes('--mcp-config'),false)
})

test('dispatched edits are confined to the given directory and refused on other adapters',async t=>{
  for(const kind of ['codex','claude','agy']){
    const f=await fixture(t);f.configure({local:{kind,cmd:[process.execPath,f.cli,kind]}});const dir=join(f.root,'copy');mkdirSync(dir)
    const run=d=>f.api.ask('local','question','',d,{dispatch:true,write:true})
    if(kind==='agy'){await assert.rejects(run(dir));continue}
    await assert.rejects(run(''),/独立副本/)
    assert.equal(await run(dir),'answer');const args=f.read().args.join(' ')
    if(kind==='codex')for(const part of ['sandbox_mode="workspace-write"','network_access=false','exclude_tmpdir_env_var=true','approval_policy="never"'])assert.ok(args.includes(part),part)
    else assert.ok(args.includes('--tools Read,Glob,Grep,Edit,Write --strict-mcp-config --permission-mode acceptEdits'))
    assert.equal(/bypass|danger/.test(args),false);assert.match(f.read().input,/isolated copy/)
  }
})

test('ACP permission requests in dispatched work allow reading once and refuse everything else',()=>{
  const options=[{kind:'allow_always',optionId:'aa'},{kind:'allow_once',optionId:'ao'},{kind:'reject_once',optionId:'ro'}]
  const pick=(kind,strict=true,list=options)=>acpPermission({toolCall:kind===undefined?undefined:{kind},options:list},strict)?.optionId??null
  for(const kind of ['read','search','think'])assert.equal(pick(kind),'ao')
  for(const kind of ['edit','delete','move','execute','fetch','other','constructor',undefined])assert.equal(pick(kind),'ro')
  assert.equal(pick('read',true,[options[0]]),null,'never a standing permission');assert.equal(pick('edit',true,options.slice(0,2)),null)
  assert.equal(pick('edit',false),'ao','ordinary conversations keep their existing behaviour')
})

test('qoder not-logged-in result rejects with a login message and leaves tested unset',async t=>{
  const f=await fixture(t,{local:'qoder'})
  process.env.FIXTURE_MODE='qoder-login'
  await assert.rejects(f.api.ask('local','q'),e=>{
    assert.match(e.message,/助手需要登录/)
    assert.match(e.message,/Not logged in/)
    return true
  })
  assert.ok(!JSON.parse(readFileSync(f.api.config)).tested.local?.answers)
})

test('discover registers qwenwork from PATH and preserves a usable manual qoder member',async t=>{
  const f=await fixture(t)
  const entry=join(f.root,win?'qoderclicn.cmd':'qoderclicn')
  writeFileSync(entry,win?'@echo off\r\n':'#!/bin/sh\n');chmodSync(entry,0o755)
  const {agents,notices}=await f.api.discover()
  assert.deepEqual(notices,[])
  assert.deepEqual(agents.find(a=>a.id==='qwenwork'),{id:'qwenwork',label:'千问办公',mode:'qoder',login:true})
  const cfg=JSON.parse(readFileSync(f.api.config))
  assert.equal(cfg.members.qwenwork.kind,'qoder')
  assert.equal(realpathSync.native(cfg.members.qwenwork.cmd[0]),realpathSync.native(entry))
  f.configure({qwenwork:{kind:'qoder',cmd:[process.execPath,f.cli,'qoder'],model:'saved-model',effort:'high'}})
  await f.api.discover()
  const kept=JSON.parse(readFileSync(f.api.config))
  assert.deepEqual(kept.members.qwenwork.cmd,[process.execPath,f.cli,'qoder'])
  assert.equal(kept.members.qwenwork.model,'saved-model')
  assert.equal(kept.members.qwenwork.effort,'high')
})

test('PHARNESS_QODER repairs an unusable qwenwork command and keeps usable ones',{skip:!win},async t=>{
  const f=await fixture(t)
  const exe=join(f.root,'qoder-custom.exe');writeFileSync(exe,'')
  process.env.PHARNESS_QODER=exe
  f.configure({qwenwork:{kind:'qoder',cmd:['missing-program'],model:'saved-model'}})
  await f.api.discover()
  let cfg=JSON.parse(readFileSync(f.api.config))
  assert.deepEqual(cfg.members.qwenwork.cmd,[exe])
  assert.equal(cfg.members.qwenwork.kind,'qoder')
  assert.equal(cfg.members.qwenwork.model,'saved-model')
  f.configure({qwenwork:{kind:'qoder',cmd:[process.execPath,f.cli,'qoder']}})
  await f.api.discover()
  cfg=JSON.parse(readFileSync(f.api.config))
  assert.deepEqual(cfg.members.qwenwork.cmd,[process.execPath,f.cli,'qoder'])
})


test('Codex accepts a final answer file on nonzero exit and falls back to stdout',async t=>{
  const f=await fixture(t,{codex:'codex'})
  process.env.FIXTURE_MODE='nonzero'
  assert.equal(await f.api.ask('codex','q'),'answer')
  process.env.FIXTURE_MODE='stdout'
  assert.equal(await f.api.ask('codex','q'),'answer')
})

test('Windows batch Codex passes TOML arguments without cmd expansion',{skip:!win},async t=>{
  const f=await fixture(t)
  const wrapper=join(f.root,'codex.cmd')
  writeFileSync(wrapper,'@"'+process.execPath+'" "'+f.cli+'" codex %*\r\n')
  f.configure({codex:{kind:'codex',cmd:[wrapper],model:'fixture-model',effort:'high'}})
  assert.equal(await f.api.ask('codex','q'),'answer')
  assert.ok(f.read().args.includes("sandbox_mode='workspace-write'"))
  assert.ok(f.read().args.includes("model='fixture-model'"))
  assert.ok(f.read().args.includes("model_reasoning_effort='high'"))
})

test('Windows batch timeout reaps the shell, CLI and its descendant',{skip:!win},async t=>{
  const f=await fixture(t)
  const wrapper=join(f.root,'claude.cmd')
  writeFileSync(wrapper,'@"'+process.execPath+'" "'+f.cli+'" claude %*\r\n')
  f.configure({claude:{kind:'claude',cmd:[wrapper]}})
  process.env.FIXTURE_MODE='hang';process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='1800'
  await assert.rejects(f.api.ask('claude','q'),/超时/)
  await reaped([...JSON.parse(readFileSync(f.pids)),f.read().ppid])
})

test('long CLI argument prompts use a temporary file outside the real directory',async t=>{
  const f=await fixture(t,{agy:'agy'})
  const work=join(f.root,'work');mkdirSync(work)
  assert.equal(await f.api.ask('agy','汉'.repeat(15999),'',work),'answer')
  const prompt=f.read().args[1]
  if(win){assert.match(prompt,/UTF-8 file/);assert.equal(existsSync(prompt.slice(prompt.indexOf(': ')+2)),false)}
})

test('CLI errors are redacted and bounded, and failed-test members do not launch',async t=>{
  const f=await fixture(t,{claude:'claude'})
  process.env.FIXTURE_MODE='error'
  await assert.rejects(f.api.ask('claude','q'),e=>{
    assert.ok(!e.message.includes('fixture-secret-value'));assert.ok(Array.from(e.message).length<=400);assert.match(e.message,/401/);return true
  })
  f.configure({claude:{kind:'claude',cmd:[process.execPath,f.cli,'claude']}},{tested:{claude:{answers:false}}})
  await assert.rejects(f.api.ask('claude','q'),/上次检查未通过/)
})

test('real directory changes return the answer with the code-3 notice',async t=>{
  const f=await fixture(t,{claude:'claude'})
  const work=join(f.root,'work');mkdirSync(work)
  process.env.FIXTURE_MUTATE=join(work,'changed.txt')
  assert.match(await f.api.ask('claude','q','',work),/^answer\n\n\[Pharness 提醒\]/)
  assert.equal(readFileSync(process.env.FIXTURE_MUTATE,'utf8'),'changed')
  assert.equal(f.api.flaggedAnswer({code:3,stdout:'answer'},''),'')
  assert.equal(f.api.flaggedAnswer({code:2,stdout:'answer'},work),'')
})

test('Pi direct works without Python or configuration: no tools without a folder, read tools with one, write tools only in a verified copy',async t=>{
  const f=await fixture(t)
  const pi=join(f.root,win?'pi.cmd':'pi')
  if(win){
    writeFileSync(pi,'@echo off\r\n')
    const dir=join(f.root,'node_modules/@earendil-works/pi-coding-agent/dist');mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'cli.js'),"process.argv.splice(2,0,'pi');\n"+cliSource)
  }else{writeFileSync(pi,'#!'+process.execPath+'\n'+"process.argv.splice(2,0,'pi');\n"+cliSource);chmodSync(pi,0o755)}
  const {agents}=await f.api.discover()
  assert.deepEqual(agents,[{id:'pi-direct',label:'Pi',mode:'CLI',login:true}])
  assert.equal(await f.api.ask('pi-direct','q'),'answer')
  assert.deepEqual(f.read().args,['--print','--no-session','--no-tools','--no-extensions','--no-skills','--no-context-files'])
  const dir=join(f.root,'project');mkdirSync(dir)
  await f.api.ask('pi-direct','q','',dir)
  assert.deepEqual(f.read().args.slice(0,5),['--print','--no-session','--tools','read,grep,find,ls','--no-mcp'])
  // 没有人看着的派发不给工具；要写文件必须先有核验过的副本。
  await f.api.ask('pi-direct','q','',dir,{dispatch:true,policy:'read'});assert.ok(f.read().args.includes('--no-tools'))
  await assert.rejects(f.api.ask('pi-direct','q','',dir,{dispatch:true,write:true}),/独立副本/)
  await f.api.ask('pi-direct','q','data:image/png;base64,eA==');assert.match(f.read().args.at(-1),/^@.*reference\.png$/)
  assert.equal(which('python'),undefined)
})

test('capability evidence is recorded for Pi and follows the ask-scene model that really ran',async t=>{
  const f=await fixture(t),pi=join(f.root,win?'pi.cmd':'pi'),entry=join(f.root,'node_modules/@earendil-works/pi-coding-agent/dist/cli.js')
  mkdirSync(dirname(entry),{recursive:true});writeFileSync(entry,"process.argv.splice(2,0,'pi');\n"+cliSource)
  if(win)writeFileSync(pi,'@echo off\r\n');else{writeFileSync(pi,'#!'+process.execPath+'\n'+"process.argv.splice(2,0,'pi');\n"+cliSource);chmodSync(pi,0o755)}
  assert.equal(f.api.memberFacts()['pi-direct'].evidence,null)
  await f.api.discover();await f.api.ask('pi-direct','q');let fact=f.api.memberFacts()['pi-direct'];assert.ok(fact.fp);assert.equal(fact.evidence.read.fp,fact.fp)
  f.configure({local:{kind:'claude',cmd:[process.execPath,f.cli,'claude'],model:'base'}},{scenes:{ask:{set:{local:{model:'scene-model'}}}}})
  await f.api.discover();await f.api.ask('local','q','','',{policy:'read'});assert.equal(f.read().args[f.read().args.indexOf('--model')+1],'scene-model')
  fact=f.api.memberFacts().local;assert.equal(fact.evidence.read.fp,fact.fp,'fresh evidence is not stale');assert.equal(fact.evidence.chat,undefined)
  const saved=JSON.parse(readFileSync(f.api.config));saved.scenes.ask.set.local.model='other';writeFileSync(f.api.config,JSON.stringify(saved));fact=f.api.memberFacts().local;assert.notEqual(fact.evidence.read.fp,fact.fp)
})

test('ACP initializes, applies grouped options, answers permissions, rejects unsupported RPC and reaps',async t=>{
  const f=await fixture(t,{kimi:'acp'})
  f.configure({kimi:{kind:'acp',cmd:[process.execPath,f.acp],model:'Fixture',effort:'high'}})
  assert.equal(await f.api.ask('kimi','question','', '',{chat:7,project:3}),'ACP answer')
  const events=f.events(),methods=events.filter(e=>e.method).map(e=>e.method)
  assert.deepEqual(methods,['initialize','session/new','session/set_config_option','session/set_config_option','session/prompt'])
  assert.equal(events[0].chat,'7');assert.equal(events[0].project,'3')
  assert.equal(events.find(e=>e.method==='initialize').params.clientCapabilities.terminal,false)
  assert.deepEqual(events.find(e=>e.id===91).result.outcome,{outcome:'selected',optionId:'once'})
  assert.equal(events.find(e=>e.id===92).error.code,-32601)
  await reaped([events[0].pid])
})

for(const mode of ['deny','legacy','incomplete'])test('ACP handles '+mode+' compatibility',async t=>{
  const f=await fixture(t,{kimi:'acp'})
  process.env.FIXTURE_MODE=mode
  if(mode==='legacy')f.configure({kimi:{kind:'acp',cmd:[process.execPath,f.acp],model:'model-1',effort:'none'}})
  const work=join(f.root,'work');mkdirSync(work)
  const answer=await f.api.ask('kimi','q','',work)
  assert.match(answer,/^ACP answer/)
  if(mode==='deny')assert.deepEqual(f.events().find(e=>e.id===91).result.outcome,{outcome:'cancelled'})
  if(mode==='legacy')assert.ok(f.events().some(e=>e.method==='session/set_model'))
  if(mode==='incomplete'){
    assert.match(answer,/Pharness 提醒/)
    assert.match(await f.api.ask('kimi','q'),/max_turn_requests/)
  }
  await reaped([f.events()[0].pid])
})

test('ACP login failures look for a model that works, but never guess without a provider name',async t=>{
  const f=await fixture(t)
  process.env.FIXTURE_MODE='stale-key'
  f.configure({opencode:{kind:'acp',cmd:[process.execPath,f.acp],fallbacks:['fixture/model-1']}})
  await assert.rejects(f.api.ask('opencode','q'),/API-key|登录/)
  assert.equal(f.events().filter(e=>e.method==='session/prompt').length,1)
  assert.equal(f.events().some(e=>e.method==='session/set_config_option'),false)
})

test('an assistant whose default needs a sign-in answers with a keyed model and remembers it',async t=>{
  const f=await fixture(t);t.after(()=>{delete process.env.FIXTURE_MODELS})
  process.env.FIXTURE_MODE='stale-key';process.env.FIXTURE_MODELS='keyed/m1,keyed/image-1';process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='30000'
  f.configure({opencode:{kind:'acp',cmd:[process.execPath,f.acp]}})
  const prompts=()=>f.events().filter(e=>e.method==='session/prompt').length
  assert.match(await f.api.ask('opencode','q'),/^ACP answer[\s\S]*改用能直接用的 keyed\/m1$/);assert.equal(prompts(),2)
  assert.equal(f.api.memberFacts().opencode.using,'m1')
  assert.equal(await f.api.ask('opencode','q'),'ACP answer','the next question goes straight there, without repeating the note');assert.equal(prompts(),3)
  f.api.setReady('opencode');assert.equal(f.api.memberFacts().opencode.using,undefined)
})

test('ACP hands unlisted full model IDs to the assistant',async t=>{
  const f=await fixture(t)
  f.configure({opencode:{kind:'acp',cmd:[process.execPath,f.acp],model:'custom/fixture-1'}})
  assert.equal(await f.api.ask('opencode','q'),'ACP answer')
  assert.equal(f.events().find(e=>e.method==='session/set_config_option').params.value,'custom/fixture-1')
})

test('gated file dispatch requires a live host copy and keeps strict ACP permissions',async t=>{
  const f=await fixture(t,{grok:'acp',agy:'agy'})
  const source=join(f.root,'source');mkdirSync(source)
  const copies=workCopies(join(f.root,'copies')),id=crypto.randomUUID()
  const {dir,proof}=await copies.createTeam(id,source)
  process.env.FIXTURE_MODE='copy-write'
  process.env.GIT_DIR=join(source,'.git')
  const write={policy:'copy_edit',dispatch:true,teamCopy:proof}
  await assert.rejects(f.api.ask('grok','q','',source,write),/verified temporary project copy/)
  await assert.rejects(f.api.ask('grok','q','',dir,{...write,teamCopy:{}}),/verified temporary project copy/)
  await assert.rejects(f.api.ask('grok','q','',dir,{policy:'copy_edit',dispatch:true}),/不能在独立副本中写文件/)
  await assert.rejects(f.api.ask('grok','q','',source,{policy:'read',attended:false}),/无法强制只读/)
  assert.equal(existsSync(f.record),false)
  assert.equal(await f.api.ask('grok','q','',dir,{...write,policy:'read'}),'ACP answer')
  assert.equal(f.events()[0].git,undefined)
  assert.equal(f.events()[0].ceiling,dirname(dir))
  assert.equal(f.events().find(e=>e.id===91).result.outcome.optionId,'reject')
  assert.equal(existsSync(join(dir,'local-edit.txt')),false)
  assert.equal(await f.api.ask('grok','q','',dir,write),'ACP answer')
  assert.equal(f.events().filter(e=>e.id===91).at(-1).result.outcome.optionId,'once')
  assert.equal(readFileSync(join(dir,'local-edit.txt'),'utf8'),'changed only in the copy')
  assert.equal(existsSync(join(source,'local-edit.txt')),false)
  await copies.remove(id)
  await assert.rejects(f.api.ask('grok','q','',dir,write),/verified temporary project copy/)
  const emptyID=crypto.randomUUID(),empty=await copies.createTeam(emptyID)
  assert.equal(await f.api.ask('agy','design from text only','',empty.dir,{policy:'read',dispatch:true,teamCopy:empty.proof}),'answer')
  assert.equal(realpathSync.native(f.read().cwd),realpathSync.native(empty.dir))
  await copies.remove(emptyID)
})

for(const mode of ['auth','exit','init-hang','overflow'])test('ACP cleans up on '+mode,async t=>{
  const f=await fixture(t,{kimi:'acp'})
  process.env.FIXTURE_MODE=mode
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='1500'
  await assert.rejects(f.api.ask('kimi','q'),e=>{assert.ok(!e.message.includes('fixture-secret-value'));assert.ok(e.message.length<=400);return true})
  await reaped([f.events()[0].pid])
})

test('work the user is waiting for is not cut off after two minutes; short questions still are',async()=>{
  const {assistantTimeout}=await import('./cast.mjs')
  assert.deepEqual([assistantTimeout({},{}),assistantTimeout({write:true},{}),assistantTimeout({work:true},{}),assistantTimeout({work:true,write:true},{})],[120000,600000,7200000,7200000])
  assert.equal(assistantTimeout({work:true},{PHARNESS_ASSISTANT_TIMEOUT_MS:'1800'}),1800);assert.throws(()=>assistantTimeout({},{PHARNESS_ASSISTANT_TIMEOUT_MS:'x'}),/超时配置无效/)
})

for(const kind of ['claude','acp'])test(kind+' timeout kills the entire tree and ACP sends cancellation',async t=>{
  const f=await fixture(t,{local:kind})
  process.env.FIXTURE_MODE='hang';process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='1800'
  await assert.rejects(f.api.ask('local','q'),/超时/)
  const pids=JSON.parse(readFileSync(f.pids))
  assert.equal(pids.length,2);await reaped(pids)
  if(kind==='acp')assert.ok(f.events().some(e=>e.cancelled))
})

test('ACP AbortSignal sends session/cancel and reaps parent and child',async t=>{
  const f=await fixture(t,{kimi:'acp'})
  process.env.FIXTURE_MODE='hang'
  const controller=new AbortController()
  const call=f.api.ask('kimi','q','','',{signal:controller.signal})
  const rejected=assert.rejects(call,/取消/)
  await waitFor(()=>existsSync(f.pids));controller.abort()
  await rejected
  assert.ok(f.events().some(e=>e.cancelled))
  await reaped(JSON.parse(readFileSync(f.pids)))
})

test('CLI and ACP retain long answers, warn, and ignore protocol and log traffic',async t=>{
  const f=await fixture(t,{claude:'claude',grok:'acp'})
  process.env.AGENT_CAST_MAX_OUTPUT_MB='1'
  process.env.FIXTURE_MODE='long-answer'
  for(const id of ['claude','grok']){
    const answer=await f.api.ask(id,'q'),[text,note]=answer.split('\n\n')
    assert.match(text,/^start-🚀+$/u)
    assert.ok(Buffer.byteLength(text)<=1048576)
    assert.match(note,/exceeded the 1 MB output limit/)
  }
  process.env.FIXTURE_MODE='logs'
  assert.equal(await f.api.ask('grok','q'),'ACP answer')
  const codex=await callCli({member:{kind:'codex',cmd:[process.execPath,f.cli,'codex']},env:process.env,cwd:f.root,scratch:f.root,prompt:'q'})
  assert.equal(codex.session,'fixture-session')
  assert.match(codex.answer,/^answer/)
  assert.deepEqual(codex.problems,[])
  await reaped([f.read().pid])
  const controller=new AbortController();controller.abort()
  await assert.rejects(async()=>runProcess({args:[process.execPath,f.cli,'claude'],cwd:f.root,env:process.env,signal:controller.signal}),{code:'ABORT_ERR'})
})

test('path resolution expands wildcards numerically and Windows npm wrappers bypass cmd',async t=>{
  const f=await fixture(t)
  for(const version of ['2','10']){const dir=join(f.root,version);mkdirSync(dir);writeFileSync(join(dir,'tool.mjs'),'');chmodSync(join(dir,'tool.mjs'),0o755)}
  assert.equal(newest(join(f.root,'*','tool.mjs')),join(f.root,'10','tool.mjs'))
  if(win){
    const wrapper=join(f.root,'tool.cmd');writeFileSync(wrapper,'@"%~dp0\\10\\tool.mjs" %*')
    assert.deepEqual(launchSpec([wrapper,'a&b']).args,[join(f.root,'10','tool.mjs'),'a&b'])
    writeFileSync(wrapper,'@echo %*')
    assert.throws(()=>launchSpec([wrapper,'unsafe&value']),/不支持/)
    assert.equal(launchSpec([wrapper,'safe value']).verbatim,true)
    writeFileSync(wrapper,'@echo %~1')
    const result=await runProcess({args:[wrapper,'safe value'],cwd:f.root,env:process.env,timeoutMs:3000})
    assert.equal(result.code,0);assert.equal(result.stdout.trim(),'safe value')
  }
})

test('Windows npm installs: the POSIX script is skipped and every shim form reaches the Node entry',{skip:!win},async t=>{
  const f=await fixture(t),dir=join(f.root,'npm 全局 目录'),entry=join(dir,'node_modules','@earendil-works','pi-coding-agent','dist','bundle','cli.js')
  mkdirSync(dirname(entry),{recursive:true});writeFileSync(join(dir,'package.json'),'{"type":"module"}')
  writeFileSync(entry,"let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log('PI:'+process.argv.slice(2).join(' ')+':'+s.includes('MARK')))")
  const shim='@ECHO off\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\n"%_prog%"  "%dp0%\\node_modules\\@earendil-works\\pi-coding-agent\\dist\\bundle\\cli.js" %*'
  const names={sh:join(dir,'pi'),cmd:join(dir,'pi.cmd'),ps1:join(dir,'pi.ps1')}
  writeFileSync(names.sh,'#!/bin/sh\nexec node "$basedir/cli.js" "$@"\n');writeFileSync(names.cmd,shim);writeFileSync(names.ps1,'& node cli.js $args')
  const env={...process.env,PATH:dir}
  assert.equal(which('pi',env).toLowerCase(),names.cmd.toLowerCase())
  for(const cmd of ['pi',names.sh,names.cmd,names.ps1])assert.deepEqual(resolveCommand([cmd,'--print'],env),[process.execPath,entry,'--print'],cmd)
  // PATH 在运行中更新后立即生效，走生产 ask 与发现流程。
  assert.equal((await f.api.discover()).agents.some(a=>a.id==='pi-direct'),false)
  process.env.PATH=dir;assert.ok((await f.api.discover()).agents.some(a=>a.id==='pi-direct'))
  assert.equal(await f.api.ask('pi-direct','MARK'),'PI:--print --no-session --no-tools --no-extensions --no-skills --no-context-files:true')
  // 包装还在、入口脚本没了：明确报入口损坏，不启动，也不再列为可用。
  rmSync(entry);assert.throws(()=>resolveCommand(['pi'],env),/启动入口已损坏/);await assert.rejects(f.api.ask('pi-direct','q'),/启动入口已损坏/)
  assert.equal((await f.api.discover()).agents.some(a=>a.id==='pi-direct'),false)
  // 只剩 POSIX 脚本时视为未安装；真正的无后缀可执行映像仍可用。
  rmSync(names.cmd);rmSync(names.ps1);assert.equal(which('pi',env),undefined);assert.throws(()=>resolveCommand([names.sh],env),/重新扫描/)
  writeFileSync(names.sh,Buffer.from('MZ fake image'));assert.equal(which('pi',env),names.sh)
})

test('POSIX keeps running an extensionless script by its shebang',{skip:win},async t=>{
  const f=await fixture(t),file=join(f.root,'pi');writeFileSync(file,'#!/bin/sh\n');chmodSync(file,0o755)
  assert.equal(which('pi',{PATH:f.root}),file);assert.deepEqual(resolveCommand(['pi','--print'],{PATH:f.root}),[file,'--print'])
})

test('ask validates text and attachment types before launching',async t=>{
  const f=await fixture(t,{claude:'claude'})
  for(const text of ['', ' ',null,'x'.repeat(16001)])await assert.rejects(f.api.ask('claude',text),/16000/)
  await assert.rejects(f.api.ask('claude','q','data:text/plain;base64,eA=='),/图片格式/)
  assert.equal(existsSync(f.record),false)
  assert.equal(safeError({code:'ETIMEDOUT',message:'timeout'}),'timeout')
})

// A local OpenAI-compatible endpoint. Each request is recorded and handed to the test's handler.
async function endpoint(t, handler) {
  const requests = []
  const server = createServer((req, res) => {
    let body = ''
    req.setEncoding('utf8')
    req.on('data', chunk => { body += chunk })
    req.on('end', () => {
      const request = {method:req.method,url:req.url,headers:req.headers,body:body?JSON.parse(body):null}
      requests.push(request); handler(request, res)
    })
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  t.after(() => new Promise(done => {server.closeAllConnections(); server.close(() => done())}))
  return {url:'http://127.0.0.1:'+server.address().port+'/v1',requests}
}
const reply = (res, status, data) => {res.writeHead(status,{'Content-Type':'application/json'}); res.end(JSON.stringify(data))}
const httpAnswer = (request, res) => reply(res, 200, {choices:[{message:{role:'assistant',content:'HTTP answer\n\n[session id: fake]'}}]})
function noKeys() {for (const key of ['OPENAI_API_KEY','API_KEY','FIXTURE_HTTP_KEY']) delete process.env[key]}

test('HTTP members call /chat/completions with the env_file key, model, task and context',async t=>{
  const f=await fixture(t)
  noKeys()
  const server=await endpoint(t,httpAnswer)
  const key='sk-fixturehttpkey0123456789abcdef'
  const envFile=join(f.root,'member.env')
  writeFileSync(envFile,'FIXTURE_HTTP_KEY="'+key+'"\n')
  process.env.OPENAI_API_KEY='sk-outerkeyshouldnotbeused0123'
  f.configure({buddy:{kind:'http',url:server.url+'/',model:'fixture-model',key_env:'FIXTURE_HTTP_KEY',env_file:envFile,short:'Buddy',label:'Buddy (gateway)'}})
  const {agents,notices}=await f.api.discover()
  assert.deepEqual(notices,[])
  assert.deepEqual(agents,[{id:'buddy',label:'Buddy',mode:'http'}])
  const work=join(f.root,'work');mkdirSync(work)
  assert.equal(await f.api.ask('buddy','question text','',work,{chat:5,context:{summary:'past summary'}}),'HTTP answer')
  assert.equal(server.requests.length,1)
  const [request]=server.requests
  assert.equal(request.method,'POST')
  assert.equal(request.url,'/v1/chat/completions')
  assert.equal(request.headers.authorization,'Bearer '+key)
  assert.match(request.headers['content-type'],/application\/json/)
  assert.equal(request.body.model,'fixture-model')
  assert.equal(request.body.stream,false)
  // 没有配置就不替用户限制长度。
  assert.equal(request.body.max_tokens,undefined)
  assert.deepEqual(request.body.messages.map(m=>m.role),['system','user'])
  assert.match(request.body.messages[0].content,/no file or command tools/)
  const prompt=request.body.messages[1].content
  assert.match(prompt,/question text/);assert.match(prompt,/past summary/)
  assert.match(prompt,/This HTTP assistant has no file or command tools/)
  assert.doesNotMatch(prompt,/you may read files and run commands|Project directory/)
  assert.ok(!prompt.includes(work),'the real directory is never sent to a remote endpoint')
  assert.equal(JSON.parse(readFileSync(f.api.config)).tested.buddy.answers,true)
  await assert.rejects(f.api.ask('buddy','q','data:image/png;base64,eA=='),/仅支持文本/)
  assert.equal(server.requests.length,1)
  assert.doesNotMatch(readFileSync(join(here,'assistants-http.mjs'),'utf8'),/child_process|startProcess|runProcess/)
})

test('HTTP members work without a key, fall back to OPENAI_API_KEY then API_KEY, and pass through max_tokens',async t=>{
  const f=await fixture(t)
  noKeys()
  let content='plain answer'
  const server=await endpoint(t,(request,res)=>reply(res,200,content===null?{choices:[{text:'legacy text'}]}:{choices:[{message:{content}}]}))
  f.configure({local:{kind:'http',url:server.url+'/chat/completions',model:'m',cmd:[],max_tokens:99999}})
  assert.equal(await f.api.ask('local','q'),'plain answer')
  assert.equal(server.requests[0].url,'/v1/chat/completions')
  assert.equal(server.requests[0].headers.authorization,undefined)
  assert.equal(server.requests[0].body.max_tokens,99999)
  process.env.API_KEY='api-key-fallback'
  await f.api.ask('local','q')
  assert.equal(server.requests[1].headers.authorization,'Bearer api-key-fallback')
  process.env.OPENAI_API_KEY='openai-key-first'
  await f.api.ask('local','q')
  assert.equal(server.requests[2].headers.authorization,'Bearer openai-key-first')
  content=null
  assert.equal(await f.api.ask('local','q'),'legacy text')
  content='  '
  await assert.rejects(f.api.ask('local','q'),/未返回有效结果/)
})

test('HTTP 401 errors stay readable and never reveal the key or request headers',async t=>{
  const f=await fixture(t)
  noKeys()
  const key='sk-fixturesecretvalue0123456789'
  process.env.FIXTURE_HTTP_KEY=key
  const server=await endpoint(t,(request,res)=>reply(res,401,{error:{message:'Incorrect API key provided: '+key+' (Authorization: Bearer '+key+')',type:'invalid_request_error'}}))
  f.configure({buddy:{kind:'http',url:server.url,model:'m',key_env:'FIXTURE_HTTP_KEY'}})
  await assert.rejects(f.api.ask('buddy','q'),e=>{
    assert.match(e.message,/^HTTP 助手请求失败：HTTP 401/)
    assert.match(e.message,/API key/)
    assert.ok(!e.message.includes(key));assert.ok(!e.message.includes('fixturesecret'))
    assert.ok(Array.from(e.message).length<=400)
    return true
  })
  assert.equal(server.requests[0].headers.authorization,'Bearer '+key)
  assert.ok(!readFileSync(join(dirname(f.api.config),'state.json'),'utf8').includes(key))
})

test('HTTP configuration and endpoint validation reject unsafe or incomplete members',async t=>{
  const f=await fixture(t)
  for(const member of [
    {kind:'http',model:'m'},
    {kind:'http',url:'https://example.com/v1'},
    {kind:'http',url:'https://example.com/v1',model:'  '},
    {kind:'http',url:'not a url secret-value',model:'m'},
    {kind:'http',url:'ftp://example.com/v1',model:'m'},
    {kind:'http',url:'http://example.com/v1',model:'m'},
    {kind:'http',url:'https://user:secret-value@example.com/v1',model:'m'},
    {kind:'http',url:'https://example.com/v1?key=secret-value',model:'m'},
    {kind:'http',url:'https://example.com/v1#secret-value',model:'m'},
    {kind:'http',url:'https://example.com/v1',model:'m',cmd:['']},
    {kind:'http',url:'https://example.com/v1',model:'m',key_env:'BAD NAME'}
  ]){
    f.configure({bad:member})
    const {agents,notices}=await f.api.discover()
    assert.match(notices.join(),/配置格式无效/,JSON.stringify(member))
    assert.ok(!notices.join().includes('secret-value'))
    assert.ok(!agents.some(a=>a.id==='bad'))
  }
  assert.equal(chatEndpoint('https://dashscope.aliyuncs.com/compatible-mode/v1/'),'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
  assert.equal(chatEndpoint('https://example.com/v1/chat/completions'),'https://example.com/v1/chat/completions')
  assert.equal(chatEndpoint('http://localhost:18765/v1'),'http://localhost:18765/v1/chat/completions')
  assert.equal(chatEndpoint('http://[::1]:18765/v1'),'http://[::1]:18765/v1/chat/completions')
  assert.throws(()=>chatEndpoint('http://192.168.1.2/v1'),/HTTPS 或本机回环/)
  assert.throws(()=>chatEndpoint('https://a:b@example.com'),/密钥栏/)
  assert.throws(()=>chatEndpoint(''),/完整的 API 基础地址/)
})

test('discovery never rewrites an HTTP member that reuses a registered id',async t=>{
  const f=await fixture(t)
  noKeys()
  const server=await endpoint(t,httpAnswer)
  for(const name of ['kimi','dsh']){
    const entry=join(f.root,win?name+'.cmd':name)
    writeFileSync(entry,win?'@echo off\r\n':'#!/bin/sh\n');chmodSync(entry,0o755)
  }
  process.env.PHARNESS_DSH=join(f.root,win?'dsh.cmd':'dsh')
  const members={kimi:{kind:'http',url:server.url,model:'kimi-model'},dsh:{kind:'http',url:server.url,model:'dsh-model',short:'DS'}}
  f.configure(members)
  const {agents,notices}=await f.api.discover()
  assert.deepEqual(notices,[])
  assert.deepEqual(JSON.parse(readFileSync(f.api.config)).members,members)
  assert.deepEqual(agents.find(a=>a.id==='kimi'),{id:'kimi',label:'kimi',mode:'http'})
  assert.equal(agents.find(a=>a.id==='dsh').mode,'http')
  assert.equal(await f.api.ask('kimi','q'),'HTTP answer')
  assert.equal(server.requests[0].body.model,'kimi-model')
})

test('HTTP members time out and honour AbortSignal cancellation',async t=>{
  const f=await fixture(t)
  noKeys()
  const server=await endpoint(t,()=>{})
  f.configure({slow:{kind:'http',url:server.url,model:'m'}})
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='300'
  let clock=Date.now()
  await assert.rejects(f.api.ask('slow','q','','',{quotaClock:()=>clock}),/超时/)
  // Timeout now has a short quota cooldown. Expiry permits the next controlled probe.
  clock+=30_000
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='5000'
  const controller=new AbortController()
  const rejected=assert.rejects(f.api.ask('slow','q','','',{signal:controller.signal,quotaClock:()=>clock}),/取消/)
  await waitFor(()=>server.requests.length===2)
  controller.abort()
  await rejected
  const ready=new AbortController();ready.abort()
  await assert.rejects(f.api.ask('slow','q','','',{signal:ready.signal}),/取消/)
  assert.equal(server.requests.length,2)
})

test('opt-in HTTP tools stay inside the host copy and model fallback reports the actual model',async t=>{
  const f=await fixture(t)
  f.configure({http:{kind:'http',url:'https://fixture.invalid/v1',model:'first',tools:true,fallbacks:['second']}})
  const original=join(f.root,'original');mkdirSync(original)
  writeFileSync(join(original,'a.txt'),'original')
  const copies=workCopies(join(f.root,'copies')),id=crypto.randomUUID()
  const {dir,proof}=await copies.createTeam(id,original)
  const calls=[]
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    assert.equal(url,'https://fixture.invalid/v1/chat/completions')
    const request=JSON.parse(opts.body),toolNames=request.tools?.map(t=>t.function.name)??[]
    calls.push({model:request.model,toolNames})
    if(!toolNames.length)return Response.json({choices:[{message:{content:'text only'}}]})
    if(request.model==='first')return Response.json({error:{code:'insufficient_quota',message:'Usage limit exceeded'}},{status:429})
    if(request.messages.at(-1).role==='tool'){
      assert.equal(request.messages.at(-1).content,'written a.txt')
      return Response.json({model:'second-served',choices:[{message:{content:'edited'}}]})
    }
    const tool={id:'t',type:'function',function:{name:'write_file',arguments:JSON.stringify({path:'a.txt',content:'copy only'})}}
    return Response.json({choices:[{message:{tool_calls:[tool]}}]})
  })
  assert.equal(await f.api.ask('http','question','',original),'text only')
  const answer=await f.api.ask('http','edit','',dir,{policy:'copy_edit',dispatch:true,teamCopy:proof})
  assert.match(answer,/^edited\n\n\[Pharness 提醒\] 原来的模型没有额度了，这次改用 second-served( \([^)]+\))?$/)
  assert.deepEqual(calls.map(r=>r.model),['first','first','second','second'])
  assert.equal(readFileSync(join(dir,'a.txt'),'utf8'),'copy only')
  assert.equal(readFileSync(join(original,'a.txt'),'utf8'),'original')
  const store=openStore(join(dirname(f.api.config),'..','projects.sqlite'))
  try{assert.equal(store.quota.status('http').available,true)}finally{store.close()}
  await copies.remove(id)
})

test('M1 cast quota detection writes SQLite, shares provider cooldown and manual retry only enables a probe',async t=>{
 const f=await fixture(t,{first:'claude',second:'claude'})
 process.env.FIXTURE_MODE='quota'
 await assert.rejects(f.api.ask('first','q'),/quota exceeded/)
 const store=openStore(join(dirname(f.api.config),'..','projects.sqlite'))
 try{
   const q=store.quota.status('first')
   assert.equal(q.kind,'quota');assert.equal(q.exhausted,true);assert.equal(q.resetAt,null)
   assert.ok(!JSON.stringify(store.quota.ledger()).includes('fixture-secret-value'))
   await assert.rejects(f.api.ask('second','q'),/额度待核/)
   const retry=store.quota.retry('second',['first','second'])
   assert.equal(retry.exhausted,false);assert.equal(retry.probe,true)
   process.env.FIXTURE_MODE=''
   assert.equal(await f.api.ask('first','q'),'answer')
   assert.equal(store.quota.status('second').probe,false)
 }finally{store.close()}
})

test('M1 quota peers use normalized provider and base, never model, command or env paths',()=>{
 const members={a:{kind:'http',provider:'Example',url:'https://example.org/v1/chat/completions',model:'a',env_file:'/private/a'},
   b:{kind:'http',provider:'example',base:'https://example.org/v1/',model:'b',env_file:'/private/b'},
   c:{kind:'http',provider:'other',url:'https://example.org/v1'},d:{kind:'http',provider:'example',url:'https://other.org/v1'},
   e:{kind:'acp',cmd:['/private/a']},f:{kind:'acp',cmd:['/private/a']}}
 assert.deepEqual(quotaPeers('a',members),['a','b'])
 assert.deepEqual(quotaPeers('e',members),['e'])
 assert.deepEqual(quotaPeers('missing',members),['missing'])
})

test('M1 expired domain cooldown reserves one probe across two store connections, and success clears it',async()=>{
 const root=mkdtempSync(join(here,'../../.local/quota-probe-')),file=join(root,'db.sqlite')
 const first=openStore(file),second=openStore(file),members={a:{kind:'http',url:'https://example.org/v1'},b:{kind:'http',url:'https://example.org/v1'}}
 let at=1000,release
 try{
   first.quota.noteResult('a',classify({text:'quota exceeded resets in 5s',exitCode:1,now:at}),['a','b'],at)
   at=6000
   const run=withQuota('b',meta=>{assert.equal(meta.probe,true);return new Promise(done=>{release=done})},{quota:first.quota,members,clock:()=>at})
   assert.equal(first.quota.status('a',[],at).exhausted,true)
   await assert.rejects(withQuota('a',()=>assert.fail('second probe started'),{quota:second.quota,members,clock:()=>at}),/冷却/)
   at+=30_001 // a pending probe's lease exceeds the ordinary error cooldown
   await assert.rejects(withQuota('a',()=>assert.fail('late duplicate probe'),{quota:second.quota,members,clock:()=>at}),/冷却/)
   release('answer');assert.equal(await run,'answer')
   assert.equal(second.quota.status('a',[],at).exhausted,false)
   assert.equal(second.quota.status('a',[],at).probe,false)
 }finally{first.close();second.close();rmSync(root,{recursive:true,force:true})}
})

test('M1 a late concurrent success cannot clear a newer shared-domain quota failure',async()=>{
 const store=openStore(':memory:'),members={a:{kind:'http',url:'https://example.org/v1'},b:{kind:'http',url:'https://example.org/v1'}}
 let release
 try{
   const older=withQuota('a',()=>new Promise(done=>{release=done}),{quota:store.quota,members,clock:()=>1000})
   await assert.rejects(withQuota('b',()=>{throw Error('quota exceeded')},{quota:store.quota,members,clock:()=>1000}),/quota exceeded/)
   release('answer');assert.equal(await older,'answer')
   assert.equal(store.quota.status('a',[],1000).exhausted,true)
   store.quota.retry('a',['b'],1000)
   assert.equal(await withQuota('a',()=> 'verified',{quota:store.quota,members,clock:()=>1000}),'verified')
   assert.equal(store.quota.status('b',[],1000).exhausted,false)
 }finally{store.close()}
})
