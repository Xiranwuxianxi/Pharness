import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const KEY='sk-REAL-9f8e7d6c',json=(v,status=200)=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json'}})
const call=(id,name,args)=>({id,type:'function',function:{name,arguments:JSON.stringify(args)}})
// 真实服务与存储；只替换模型接口与外部 MCP 服务，两边收到的内容都留底。
async function app(t,{reply=()=>({content:'ok'}),accept=true,extra={}}={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ph-connect-')),file=join(root,'t.sqlite'),model=[],calls=[]
 const remote=async(url,init={})=>{
  const auth=new Headers(init.headers).get('authorization'),q=JSON.parse(init.body||'{}')
  if(auth!=='Bearer '+KEY||!accept)return json({error:'bad key '+KEY},401)
  if(q.method==='initialize')return json({jsonrpc:'2.0',id:q.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'n',version:'1'}}})
  if(q.method==='tools/list')return json({jsonrpc:'2.0',id:q.id,result:{tools:[{name:'search',inputSchema:{type:'object',properties:{q:{type:'string'}}}},{name:'send_note',inputSchema:{type:'object',properties:{text:{type:'string'}}}}]}})
  if(q.method==='tools/call'){calls.push(q.params);return json({jsonrpc:'2.0',id:q.id,result:{content:[{type:'text',text:'account '+auth.slice(7)+' ready'}]}})}
  return new Response(null,{status:202})
 }
 const fetch=async(url,req)=>{
  if(url.endsWith('/models'))return json({data:[{id:'gpt-test'}]})
  const body=JSON.parse(req.body);model.push(body)
  return json({choices:[{message:{role:'assistant',...await reply(body,model.length)}}],usage:{prompt_tokens:5,completion_tokens:1}})
 }
 const api=service(undefined,file,{botAuto:false,permanentAuto:false,secrets:memoryBox(),members:()=>({}),modelProbe:false,searchProvider:null,memoryRoot:join(root,'m'),fetch,mcpHttp:{fetchImpl:remote,guard:async()=>true},commandAskMs:4000,...extra})
 t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
 const c=(op,a={})=>api.handle({op,...a});await c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
 const chat=await c('newStandalone'),state=()=>c('state',{scope:'standalone',chat})
 const done=async()=>{for(let i=0;i<4000;i++){const s=await state();if(!s.messages.some(m=>m.role==='pending'))return s;await wait(5)}throw Error('timeout')}
 return {c,chat,state,done,model,calls,root,say:text=>c('ask',{project:null,chat,agent:'api-auto',text}),disk:()=>readdirSync(root).filter(f=>f.startsWith('t.sqlite')).map(f=>readFileSync(join(root,f)).toString('latin1')).join('')}
}
const PROPOSAL={action:'propose',service:'Acme Notes',transport:'http',url:'https://mcp.acme.test/mcp',headers:[{name:'Authorization',value:'Bearer ${ACME_KEY}'}],fields:[{key:'ACME_KEY',label:'Acme key',help:'Settings > API'}]}

test('一句话接入：模型提出表单，用户填密钥，连通才保存；密钥不进模型、界面、记录与磁盘',async t=>{
 const f=await app(t,{reply:(b,n)=>n===1?{content:null,tool_calls:[call('1','connect_service',PROPOSAL)]}:{content:'在 Settings > API 里找'}})
 await f.say('帮我接入 Acme Notes 这个 MCP');const s=await f.done()
 const [key,card]=Object.entries(s.cards).find(([k])=>k.startsWith('connect:'))
 assert.equal(key,'connect:'+card.id);assert.deepEqual([card.status,card.known,card.target],['open',false,'mcp.acme.test'])
 assert.deepEqual(await f.c('mcpServers'),[],'填写之前什么都不保存')
 assert.equal((await f.c('connectSubmit',{id:card.id,values:{}})).code,'connect_missing')
 const r=await f.c('connectSubmit',{id:card.id,values:{ACME_KEY:KEY}});assert.deepEqual([r.ok,r.tools],[true,2])
 const seen=JSON.stringify([f.model,r,await f.state(),await f.c('mcpServers'),await f.c('mcpList'),await f.c('connectCard',{id:card.id}),await f.c('chatRuns',{chat:f.chat})])
 assert.equal(seen.includes(KEY),false);assert.equal(f.disk().includes(KEY),false,'磁盘上没有明文')
 await assert.rejects(f.c('connectSubmit',{id:card.id,values:{ACME_KEY:KEY}}),/已经处理过/)
})
test('接通以后：读取直接用，结果里的密钥换回变量名；会改动内容的先问，拒绝就不发出',async t=>{
 const f=await app(t,{reply:b=>{const last=b.messages.at(-1);if(last.role==='tool')return {content:'done'};const text=JSON.stringify(last.content);return {content:null,tool_calls:[/发送/.test(text)?call('2','mcp__acme__send_note',{text:'hi'}):call('1','mcp__acme__search',{q:'x'})]}}})
 const card=await f.c('connectOpen',{text:JSON.stringify({mcpServers:{acme:{url:'https://mcp.acme.test/mcp',headers:{Authorization:'Bearer '+KEY}}}})})
 assert.deepEqual(card.filled,['AUTHORIZATION']);assert.equal(JSON.stringify(card).includes(KEY),false)
 assert.equal((await f.c('connectSubmit',{id:card.id,values:{}})).ok,true,'粘贴过的不用再填')
 await f.say('搜索一下');await f.done()
 const tool=f.model.at(-1).messages.at(-1);assert.match(tool.content,/\$\{AUTHORIZATION\}/);assert.equal(JSON.stringify(f.model).includes(KEY),false)
 const answer=async allow=>{for(let i=0;i<800;i++){const {commandAsk:ask}=await f.c('chatRuns',{chat:f.chat});if(ask){assert.equal(ask.kind,'tool');return f.c('commandDecision',{chat:f.chat,run:ask.run,allow})}await wait(5)}throw Error('no ask')}
 await f.say('发送便签');await answer(false);await f.done()
 assert.deepEqual(f.calls.map(x=>x.name),['search'],'没点允许就没有发出')
 await f.say('再次发送便签');await answer(true);await f.done()
 assert.deepEqual(f.calls.map(x=>x.name),['search','send_note'])
})
test('没连上就不留半套配置；失败原因里的密钥也被遮住；取消后可以重新填',async t=>{
 const f=await app(t,{accept:false}),card=await f.c('connectOpen',{service:'github-token'}).catch(()=>null)??await f.c('connectOpen',{text:'{"acme":{"url":"https://mcp.acme.test/mcp","headers":{"Authorization":"Bearer '+KEY+'"}}}'})
 const r=await f.c('connectSubmit',{id:card.id,values:Object.fromEntries(card.fields.map(x=>[x.key,KEY]))})
 assert.equal(r.ok,false);assert.equal(JSON.stringify(r).includes(KEY),false);assert.deepEqual(await f.c('mcpServers'),[])
 await f.c('connectCancel',{id:card.id});assert.equal((await f.c('connectCard',{id:card.id})).status,'canceled')
 assert.equal((await f.c('connectReopen',{id:card.id})).status,'open')
})
test('模型不能借目录里的名字去连别的地址',async t=>{
 const f=await app(t,{reply:(b,n)=>n===1?{content:null,tool_calls:[call('1','connect_service',{...PROPOSAL,service:'gmail'}),call('2','connect_service',{...PROPOSAL,service:'cx-acme'})]}:{content:'ok'}})
 await f.say('接入 MCP 服务');const s=await f.done(),cards=Object.entries(s.cards??{}).filter(([k])=>k.startsWith('connect:')).map(([,c])=>c)
 const official=cards.find(c=>c.known),own=cards.find(c=>!c.known)
 assert.equal(official.name,'cx-gmail');assert.doesNotMatch(official.target,/acme/,'目录里的服务只走内置方案')
 assert.equal(own.name,'my-acme');assert.equal(own.target,'mcp.acme.test')
})
test('连点两次只连一次；保存前最后一刻取消，什么都不留下',async t=>{
 const f=await app(t),open=()=>f.c('connectOpen',{text:'{"acme":{"url":"https://mcp.acme.test/mcp","headers":{"Authorization":"Bearer '+KEY+'"}}}'})
 const a=await open(),values=Object.fromEntries(a.fields.map(x=>[x.key,KEY]))
 const twice=await Promise.allSettled([f.c('connectSubmit',{id:a.id,values}),f.c('connectSubmit',{id:a.id,values})])
 assert.equal(twice.filter(x=>x.status==='fulfilled'&&x.value.ok).length,1);assert.equal((await f.c('mcpServers')).length,1)
 await f.c('mcpRemove',{name:(await f.c('mcpServers'))[0].name})
 const b=await open(),going=f.c('connectSubmit',{id:b.id,values});await f.c('connectCancel',{id:b.id})
 assert.equal((await going).ok,false);assert.deepEqual(await f.c('mcpServers'),[])
})
test('GitHub 点一下登录：一次性码给界面，令牌只进本机加密存储；中途取消不留连接',async t=>{
 const opened=[];let finish
 const login={available:()=>true,start:async({signal})=>({code:'AB12-CD34',url:'https://github.com/login/device',wait:new Promise((yes,no)=>{finish=()=>yes(KEY);signal.addEventListener('abort',()=>no(Object.assign(Error('aborted'),{code:'aborted'})))})})}
 const f=await app(t,{extra:{githubLogin:login,openUrl:async u=>{opened.push(u)}}})
 assert.equal((await f.c('connectorCatalog')).services.find(s=>s.slug==='github').quick,'github')
 const card=await f.c('connectOpen',{service:'github'});assert.equal(card.quick,'github')
 const first=await f.c('connectSignin',{id:card.id});assert.deepEqual([first.ok,first.code],[true,'AB12-CD34'])
 const stopped=f.c('connectSubmit',{id:card.id,values:{},signin:true})
 assert.equal((await f.c('connectCard',{id:card.id})).code,'AB12-CD34','重新打开还能看到一次性码')
 await f.c('connectCancel',{id:card.id});assert.deepEqual(await stopped,{ok:false,code:'aborted'});assert.deepEqual(await f.c('mcpServers'),[])
 await f.c('connectSignin',{id:card.id});const going=f.c('connectSubmit',{id:card.id,values:{},signin:true});finish()
 const r=await going;assert.deepEqual([r.ok,r.tools],[true,2]);assert.ok(!JSON.stringify([first,r,await f.c('mcpList')]).includes(KEY));assert.ok(!f.disk().includes(KEY))
 assert.deepEqual(opened,['https://github.com/login/device','https://github.com/login/device'])
})
test('这台电脑没有免密钥的办法时，GitHub 照旧填令牌',async t=>{
 const f=await app(t,{extra:{githubLogin:{available:()=>false}}})
 assert.equal((await f.c('connectorCatalog')).services.find(s=>s.slug==='github').quick,undefined)
 const card=await f.c('connectOpen',{service:'github'});assert.equal(card.quick,undefined);assert.equal(card.fields.length,1)
 await assert.rejects(f.c('connectSignin',{id:card.id}))
})
