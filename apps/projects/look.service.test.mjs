import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
async function app(t,script,options={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-look-')),tool=join(root,'acme-mcp'),bodies=[];mkdirSync(join(root,'x'));let turn=0
 const programs={find:async()=>({programs:[{name:'Acme',path:join(root,'x'),version:'1.0',running:true}],commands:[{name:'acme-mcp',path:tool}],guides:[],running:[]}),guide:async()=>null}
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,permanentAuto:false,secrets:memoryBox(),members:()=>({}),programs,searchProvider:null,
  fetch:async(url,q)=>{if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})};bodies.push(JSON.parse(q.body));const m=script[Math.min(turn++,script.length-1)];return {ok:true,status:200,json:async()=>({choices:[{message:typeof m==='string'?{content:m}:{content:null,tool_calls:m}}],usage:{prompt_tokens:5,completion_tokens:1}})}},...options})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a});await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'});const chat=await c('newStandalone')
 const until=async fn=>{for(let i=0;i<4000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout')}
 return {c,chat,tool,bodies,until,ask:async text=>{await c('ask',{project:null,chat,agent:'api-auto',text});return until(async()=>{const m=(await c('state',{scope:'standalone',chat})).messages;return !m.some(x=>x.role==='pending')&&m})},
  names:n=>bodies[n].tools?.map(x=>x.function.name)??[],tools:n=>bodies[n].messages.filter(m=>m.role==='tool').map(m=>m.content)}
}
test('an ordinary chat looks a program up on this computer and offers to connect the one that is really installed',async t=>{
 const f=await app(t,[[call('1','on_this_computer',{action:'find',query:'acme'})],[call('2','connect_service',{action:'propose',service:'acme',transport:'stdio',command:'acme-mcp',args:[]})],'在下面点连接就行。']),messages=await f.ask('你能够链接 acme 软件吗')
 for(const n of ['on_this_computer','connect_service','computer','run_command'])assert.ok(f.names(0).includes(n),n)
 assert.match(f.bodies[0].messages[0].content,/不要说看不到或控制不了这台电脑/);assert.match(f.tools(1)[0],/Acme 1\.0 \(running\)[\s\S]*connect_service action "propose"/);assert.match(f.tools(2)[1],/is shown under your reply/)
 const state=await f.c('state',{scope:'standalone',chat:f.chat});assert.ok(JSON.stringify(state).includes(JSON.stringify(f.tool).slice(1,-1)),'the card shows the real path that will be started');assert.equal(messages.at(-1).body,'在下面点连接就行。')
})
test('a command that is not on this computer, or a shell, cannot be proposed; the computer tool follows the user switch',async t=>{
 const f=await app(t,[[call('1','connect_service',{action:'propose',service:'x',transport:'stdio',command:'not-there-mcp',args:[]}),call('2','connect_service',{action:'propose',service:'y',transport:'stdio',command:'powershell',args:['x']}),call('3','connect_service',{action:'propose',service:'z',transport:'stdio',command:'/elsewhere/acme-mcp',args:[]})],'ok'])
 await f.c('desktopSetPref',{mode:'off'});await f.ask('连接并操作这个软件')
 assert.equal(f.names(0).includes('computer'),false);assert.deepEqual(f.tools(1).map(x=>/cannot be used/.test(x)),[true,true,true])
})
test('without a folder an approved command really runs, in a scratch folder of this conversation only',async t=>{
 const run=[call('1','run_command',{command:['node','-p','process.cwd().split(/\\W/).slice(-2)']})]
 const f=await app(t,[run,'好了'])
 await f.c('ask',{project:null,chat:f.chat,agent:'api-auto',text:'跑一下'})
 const ask=await f.until(async()=>(await f.c('chatRuns',{chat:f.chat})).commandAsk);await f.c('commandDecision',{chat:f.chat,run:ask.run,allow:true})
 await f.until(async()=>f.bodies.length>1);assert.match(f.tools(1)[0],new RegExp("'desk', '"+f.chat+"'"));assert.doesNotMatch(f.tools(1)[0],/revoked/)
})
test('a program that takes code in its arguments cannot be offered as a service',async t=>{
 const find=async()=>({programs:[],commands:['ruby','npm','git','python3.12'].map(name=>({name,path:join(tmpdir(),name)})),guides:[],running:[]})
 const f=await app(t,[['ruby','npm','git','python3.12'].map((command,i)=>call(String(i),'connect_service',{action:'propose',service:'s'+i,transport:'stdio',command,args:['-e','1']})),'ok'],{programs:{find,guide:async()=>null}})
 await f.ask('连接这个服务');assert.deepEqual(f.tools(1).map(x=>/cannot be used/.test(x)),[true,true,true,true])
})
