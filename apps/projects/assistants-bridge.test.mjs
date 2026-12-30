import assert from 'node:assert/strict'
import {test} from 'node:test'
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {callCli,supportsBridge,win} from './assistants-process.mjs'
import {callAcp} from './assistants-acp.mjs'

const timeout=30000
const bridge={url:'http://127.0.0.1:12345',token:'f'.repeat(64)}
const envKeys=['PHARNESS_BRIDGE_URL','PHARNESS_BRIDGE_TOKEN']
const cli=String.raw`
import {appendFileSync,readFileSync,statSync,writeFileSync} from 'node:fs'
const [kind,...args]=process.argv.slice(2)
const i=args.indexOf('--mcp-config'),file=i<0?null:args[i+1]
const record={args,file,config:file?JSON.parse(readFileSync(file,'utf8')):null,
 mode:file?statSync(file).mode&0o777:null,env:[process.env.PHARNESS_BRIDGE_URL,process.env.PHARNESS_BRIDGE_TOKEN]}
appendFileSync(process.env.RECORD,JSON.stringify(record)+'\n')
if(args[0]==='mcp'){
 const name=process.env.FAKE_SERVER
 console.log(JSON.stringify([{name,enabled:!args.includes('mcp_servers.'+name+'.enabled=false')}]))
}else if(kind==='codex'){
 console.error('sandbox: '+(args.some(arg=>arg.startsWith('sandbox_mode=')&&arg.includes('read-only'))?'read-only':'workspace-write'))
 writeFileSync(args[args.indexOf('-o')+1],'fake answer')
}else console.log(JSON.stringify({result:'fake answer'}))
`
const acp=String.raw`
import {appendFileSync} from 'node:fs'
import {createInterface} from 'node:readline'
function send(m){console.log(JSON.stringify({jsonrpc:'2.0',...m}))}
const options=[{kind:'allow_always',optionId:'always'},{kind:'allow_once',optionId:'once'},{kind:'reject_once',optionId:'reject'}]
let prompt
appendFileSync(process.env.RECORD,JSON.stringify({args:process.argv.slice(2)})+'\n')
createInterface({input:process.stdin}).on('line',line=>{
 const m=JSON.parse(line)
 appendFileSync(process.env.RECORD,line+'\n')
 if(m.method==='initialize')send({id:m.id,result:{protocolVersion:1}})
 if(m.method==='session/new')send({id:m.id,result:{sessionId:'s'}})
 if(m.method==='session/prompt'){
  prompt=m.id
  const names=['mcp__pharness__echo','mcp__pharness-other__echo','mcp__other__echo']
  for(const [i,name] of names.entries())send({id:70+i,method:'session/request_permission',
   params:{sessionId:'s',toolCall:{kind:'other',title:name},options}})
 }
 if(m.id===72){
  send({method:'session/update',params:{sessionId:'s',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'fake answer'}}}})
  send({id:prompt,result:{stopReason:'end_turn'}})
 }
})
`

function fixture(t,source){
 const scratch=mkdtempSync(join(dirname(fileURLToPath(import.meta.url)),'.assistants-bridge-'))
 t.after(()=>rmSync(scratch,{recursive:true,force:true}))
 const script=join(scratch,'fake.mjs'),log=join(scratch,'record')
 writeFileSync(script,source)
 const env={...process.env,RECORD:log,FAKE_SERVER:'other'}
 for(const key of envKeys)delete env[key]
 return {script,env,scratch,cwd:scratch,prompt:'question',timeoutMs:10000,
  records:()=>readFileSync(log,'utf8').trim().split('\n').map(JSON.parse),clear:()=>writeFileSync(log,'')}
}

test('Claude retains the legacy argv without a bridge and merges both MCP configs with a bridge',{timeout},async t=>{
 const f=fixture(t,cli)
 const options={...f,member:{kind:'claude',cmd:[process.execPath,f.script,'claude']},strict:true,desktop:true}
 const oldArgs=['-p','--output-format','json','--restricted','--tools','Read,Glob,Grep','--strict-mcp-config','--permission-mode','manual',
  '--mcp-config',join(f.scratch,'desktop-mcp.json'),'--allowedTools','mcp__pharness-desktop']
 await callCli(options)
 const [legacy]=f.records()
 assert.deepEqual(legacy.args,oldArgs)
 assert.deepEqual(Object.keys(legacy.config.mcpServers),['pharness-desktop'])
 assert.deepEqual(legacy.env,[null,null])
 await callCli({...options,bridge})
 const enabled=f.records()[1]
 assert.deepEqual(enabled.args,[...oldArgs.slice(0,-1),'mcp__pharness-desktop,mcp__pharness'])
 assert.deepEqual(enabled.env,[bridge.url,bridge.token])
 assert.deepEqual(enabled.config.mcpServers['pharness-desktop'],legacy.config.mcpServers['pharness-desktop'])
 assert.deepEqual(enabled.config.mcpServers.pharness.env,Object.fromEntries(envKeys.map(key=>[key,'${'+key+'}'])))
 assert.ok(enabled.config.mcpServers.pharness.args[0].endsWith('connect-mcp.mjs'))
 assert.ok(!enabled.args.join(' ').includes(bridge.token))
 assert.ok(!JSON.stringify(enabled.config).includes(bridge.token))
 if(!win)assert.equal(enabled.mode,0o600)
 assert.equal(existsSync(enabled.file),false)
})

test('Codex keeps legacy argv, adds the bridge after strict isolation and passes only env names on argv',{timeout},async t=>{
 const f=fixture(t,cli)
 const options={...f,member:{kind:'codex',cmd:[process.execPath,f.script,'codex']}}
 await callCli(options)
 assert.deepEqual(f.records()[0].args,['exec','--skip-git-repo-check','-c','sandbox_mode="workspace-write"','-o',join(f.scratch,'answer.txt'),'-'])
 f.clear()
 const strict={...options,strict:true}
 await callCli(strict)
 const old=f.records().at(-1)
 f.clear()
 await callCli({...strict,bridge})
 const [first,second,enabled]=f.records()
 assert.deepEqual(first.env,[null,null])
 assert.deepEqual(second.env,[null,null])
 assert.ok(second.args.includes('mcp_servers.other.enabled=false'))
 assert.ok(![...first.args,...second.args].some(arg=>arg.includes('mcp_servers.pharness.')))
 assert.deepEqual(enabled.env,[bridge.url,bridge.token])
 assert.deepEqual(enabled.args.filter(arg=>!arg.startsWith('mcp_servers.pharness.')&&arg!=='__unused__').length,old.args.length+3)
 const start=enabled.args.findIndex(arg=>arg.startsWith('mcp_servers.pharness.command='))
 assert.deepEqual([...enabled.args.slice(0,start-1),...enabled.args.slice(start+5)],old.args)
 assert.ok(enabled.args.includes('mcp_servers.pharness.env_vars='+JSON.stringify(envKeys)))
 assert.match(enabled.args[start+2],/^mcp_servers\.pharness\.args=\[.*connect-mcp\.mjs/)
 assert.ok(!enabled.args.join(' ').includes(bridge.token))
 f.clear()
 await assert.rejects(callCli({...strict,bridge,env:{...f.env,FAKE_SERVER:'pharness'}}),{refused:true})
 assert.equal(f.records().length,1)
})

test('ACP passes the bridge in session/new and only widens permission for its tools',{timeout},async t=>{
 const f=fixture(t,acp)
 const options={...f,cmd:[process.execPath,f.script],strict:true}
 await callAcp(options)
 const legacy=f.records()
 assert.deepEqual(legacy.find(m=>m.method==='session/new').params,{cwd:f.cwd,mcpServers:[]})
 assert.deepEqual(legacy.filter(m=>m.id>=70).map(m=>m.result.outcome.optionId),['reject','reject','reject'])
 f.clear()
 await callAcp({...options,bridge})
 const records=f.records()
 const [mcp]=records.find(m=>m.method==='session/new').params.mcpServers
 assert.equal(mcp.name,'pharness')
 assert.equal(mcp.command,process.execPath)
 assert.ok(mcp.args[0].endsWith('connect-mcp.mjs'))
 assert.deepEqual(mcp.env,[{name:envKeys[0],value:bridge.url},{name:envKeys[1],value:bridge.token}])
 assert.deepEqual(records[0].args,legacy[0].args)
 assert.ok(!JSON.stringify([records[0].args,mcp.command,mcp.args]).includes(bridge.token))
 assert.deepEqual(records.filter(m=>m.id>=70).map(m=>m.result.outcome.optionId),['once','reject','reject'])
})

test('Windows batch launch uses CMD-safe TOML strings for the strict Codex bridge',{timeout,skip:!win},async t=>{
 const f=fixture(t,cli)
 const cmd=join(f.scratch,'fake.cmd')
 writeFileSync(cmd,'@"'+process.execPath+'" "'+f.script+'" codex %*\n')
 await callCli({...f,member:{kind:'codex',cmd:[cmd]},strict:true,bridge})
 const [first,,enabled]=f.records()
 assert.ok(first.args.includes("web_search='disabled'"))
 assert.ok(enabled.args.includes("mcp_servers.pharness.env_vars=['PHARNESS_BRIDGE_URL','PHARNESS_BRIDGE_TOKEN']"))
 assert.ok(enabled.args.includes("mcp_servers.pharness.command='"+process.execPath+"'"))
 assert.ok(!enabled.args.join(' ').includes(bridge.token))
})

test('unsupported CLI ignores bridge and the capability check only includes supported adapters',{timeout},async t=>{
 assert.deepEqual(['claude','codex','acp','agy','qoder','zcode','openclaw','http'].filter(supportsBridge),['claude','codex','acp'])
 const f=fixture(t,cli)
 const options={...f,member:{kind:'qoder',cmd:[process.execPath,f.script,'qoder']}}
 await callCli(options)
 await callCli({...options,bridge})
 const [before,after]=f.records()
 assert.deepEqual(after,before)
})
