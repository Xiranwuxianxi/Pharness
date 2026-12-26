import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, chmodSync, realpathSync} from 'node:fs'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {setTimeout as delay} from 'node:timers/promises'
import {runProcess, which, newest, launchSpec} from './assistants-process.mjs'
import {safeError} from './cast-output.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const win = process.platform === 'win32'
const cliSource = String.raw`
import {readFileSync, writeFileSync} from 'node:fs'
import {spawn} from 'node:child_process'
const [kind,...args]=process.argv.slice(2)
const input=readFileSync(0,'utf8')
const record={kind,args,input,cwd:process.cwd(),pid:process.pid,ppid:process.ppid,env:Object.fromEntries(['PHARNESS_CHAT','PHARNESS_PROJECT','AGENT_CAST_ACTIVE','CLAUDECODE','CODEX_THREAD_ID','FIXTURE_VALUE'].map(k=>[k,process.env[k]??null]))}
if(process.env.FIXTURE_RECORD)writeFileSync(process.env.FIXTURE_RECORD,JSON.stringify(record))
if(process.env.FIXTURE_MODE==='error'){
 console.error('401 Unauthorized token=fixture-secret-value '+ 'noise '.repeat(2000));process.exit(2)
}
if(process.env.FIXTURE_MODE==='overflow'){process.stdout.write('x'.repeat(2*1024*1024));setInterval(()=>{},1000)}
else if(process.env.FIXTURE_MODE==='hang'){
 const child=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{stdio:'ignore'})
 writeFileSync(process.env.FIXTURE_PIDS,JSON.stringify([process.pid,child.pid]))
 process.on('SIGTERM',()=>{});setInterval(()=>{},1000)
}else{
 if(process.env.FIXTURE_MUTATE)writeFileSync(process.env.FIXTURE_MUTATE,'changed')
 const answer='answer\n\n[session id: fake]'
 if(kind==='codex'){
  console.error('sandbox: workspace-write\nmodel: fixture-model\nreasoning effort: high')
  if(process.env.FIXTURE_MODE!=='stdout')writeFileSync(args[args.indexOf('-o')+1],answer)
  else console.log(answer)
  if(process.env.FIXTURE_MODE==='nonzero')process.exitCode=2
 }else if(kind==='pi')console.log(answer)
 else {
  console.log('progress before JSON')
  const data=kind==='claude'?{result:answer,is_error:false}:kind==='openclaw'?{final:answer}:{response:answer}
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
record({pid:process.pid,chat:process.env.PHARNESS_CHAT,project:process.env.PHARNESS_PROJECT})
let promptId
function answer(){
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'intermediate'}}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'tool_call',kind:'read'}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'private'}}}})
 send({method:'session/update',params:{sessionId:'s1',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'ACP answer\n\n[session id: fake]'}}}})
 send({id:promptId,result:{stopReason:process.env.FIXTURE_MODE==='incomplete'?'max_turn_requests':'end_turn'}})
}
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line);record(m)
 if(m.method==='initialize'){
  if(process.env.FIXTURE_MODE==='init-hang')return
  if(process.env.FIXTURE_MODE==='auth')return send({id:m.id,error:{code:-32000,message:'401 login required token=fixture-secret-value'}})
  send({id:m.id,result:{protocolVersion:1}})
 }else if(m.method==='session/new'){
  send({id:m.id,result:{sessionId:'s1',...(process.env.FIXTURE_MODE==='legacy'?{models:{availableModels:[{modelId:'model-1',name:'Fixture'}]}}:{configOptions:[{id:'model',category:'model',options:[{group:'models',options:[{value:'model-1',name:'Fixture'}]}]},{id:'depth',category:'thought_level',options:[{value:'high'}]}]})}})
 }else if(m.method==='session/set_config_option'||m.method==='session/set_model')send({id:m.id,result:{}})
 else if(m.method==='session/prompt'){
  promptId=m.id
  if(process.env.FIXTURE_MODE==='exit')return process.exit(7)
  if(process.env.FIXTURE_MODE==='hang'){
   const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})
   writeFileSync(process.env.FIXTURE_PIDS,JSON.stringify([process.pid,child.pid]));return
  }
  if(process.env.FIXTURE_MODE==='overflow'){process.stdout.write('x'.repeat(2*1024*1024));return}
  send({id:91,method:'session/request_permission',params:{sessionId:'s1',toolCall:{kind:'read'},options:process.env.FIXTURE_MODE==='deny'?[]:[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'}]}})
 }else if(m.id===91){
  send({id:92,method:'fs/read_text_file',params:{}})
 }else if(m.id===92)answer()
 else if(m.method==='session/cancel')record({cancelled:true})
})
setInterval(()=>{},1000)
`

async function fixture(t, members = {}) {
  const root = realpathSync.native(mkdtempSync(join(resolve(here, '../../.local'), 'cast-test-')))
  const previous = {...process.env}
  for (const key of ['LOCALAPPDATA','APPDATA','HOME','USERPROFILE','XDG_DATA_HOME']) process.env[key] = root
  process.env.PATH = root
  process.env.AGENT_CAST_RETRY_COOLDOWN = '0'
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS = '5000'
  for (const key of Object.keys(process.env)) if (key.startsWith('FIXTURE_') || key === 'PHARNESS_DSH' || key === 'PHARNESS_OPENCODE') delete process.env[key]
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
  assert.deepEqual(agents.find(a=>a.id==='dsh'),{id:'dsh',label:'DeepSeek Harness',mode:'acp'})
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

for(const kind of ['claude','codex','agy','zcode','openclaw'])test('CLI '+kind+' keeps arguments, environment, prompt and output cleaning',async t=>{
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
  assert.match(prompt,/Read only/);assert.match(prompt,/past/);assert.match(prompt,/question & % ! "/)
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
  else assert.deepEqual(record.args.slice(0,4),['agent','exec','--message-file','-'])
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

test('Pi direct works without Python or configuration and retains its text-only flags',async t=>{
  const f=await fixture(t)
  const pi=join(f.root,win?'pi.cmd':'pi')
  if(win){
    writeFileSync(pi,'@echo off\r\n')
    const dir=join(f.root,'node_modules/@earendil-works/pi-coding-agent/dist');mkdirSync(dir,{recursive:true})
    writeFileSync(join(dir,'cli.js'),"process.argv.splice(2,0,'pi');\n"+cliSource)
  }else{writeFileSync(pi,'#!'+process.execPath+'\n'+"process.argv.splice(2,0,'pi');\n"+cliSource);chmodSync(pi,0o755)}
  const {agents}=await f.api.discover()
  assert.deepEqual(agents,[{id:'pi-direct',label:'Pi',mode:'CLI'}])
  assert.equal(await f.api.ask('pi-direct','q'),'answer')
  assert.deepEqual(f.read().args,['--print','--no-session','--no-tools','--no-extensions','--no-skills','--no-context-files'])
  await assert.rejects(f.api.ask('pi-direct','q','data:image/png;base64,eA=='),/仅支持文本/)
  assert.equal(which('python'),undefined)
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
    await assert.rejects(f.api.ask('kimi','q'),/只读运行检查/)
  }
  await reaped([f.events()[0].pid])
})

for(const mode of ['auth','exit','init-hang','overflow'])test('ACP cleans up on '+mode,async t=>{
  const f=await fixture(t,{kimi:'acp'})
  process.env.FIXTURE_MODE=mode
  process.env.PHARNESS_ASSISTANT_TIMEOUT_MS='1500'
  await assert.rejects(f.api.ask('kimi','q'),e=>{assert.ok(!e.message.includes('fixture-secret-value'));assert.ok(e.message.length<=400);return true})
  await reaped([f.events()[0].pid])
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

test('CLI bounds output and aborts without spawning when already cancelled',async t=>{
  const f=await fixture(t,{claude:'claude'})
  process.env.FIXTURE_MODE='overflow'
  await assert.rejects(f.api.ask('claude','q'),/输出过长/)
  await reaped([f.read().pid])
  const controller=new AbortController();controller.abort()
  await assert.rejects(async()=>runProcess({args:[process.execPath,f.cli,'claude'],cwd:f.root,env:process.env,signal:controller.signal}),/abort/i)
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

test('ask validates text and attachment types before launching',async t=>{
  const f=await fixture(t,{claude:'claude'})
  for(const text of ['', ' ',null,'x'.repeat(16001)])await assert.rejects(f.api.ask('claude',text),/16000/)
  await assert.rejects(f.api.ask('claude','q','data:text/plain;base64,eA=='),/图片格式/)
  assert.equal(existsSync(f.record),false)
  assert.equal(safeError({code:'ETIMEDOUT',message:'timeout'}),'timeout')
})
