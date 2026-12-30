import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

const json=(v,status=200,headers={})=>new Response(JSON.stringify(v),{status,headers:{'content-type':'application/json',...headers}})
// 假的登录服务与 MCP 服务：不联网，走完整的发现、登记、换令牌、续期与连接。
function world(t,{deny=false,expires=3600}={}){
 const root=mkdtempSync(join(tmpdir(),'ph-login-')),seen=[],opened=[],base='https://mcp.notion.com';let n=0
 const remote=async(url,init={})=>{
  const u=String(url),auth=new Headers(init.headers).get('authorization')||'';seen.push({u,auth,body:String(init.body??'')})
  if(u===base+'/mcp'){
   if(!auth)return json({error:'x'},401,{'www-authenticate':'Bearer resource_metadata="'+base+'/.well-known/oauth-protected-resource"'})
   const q=JSON.parse(init.body||'{}')
   if(q.method==='initialize')return json({jsonrpc:'2.0',id:q.id,result:{protocolVersion:'2025-03-26',capabilities:{tools:{}},serverInfo:{name:'n',version:'1'}}})
   if(q.method==='tools/list')return json({jsonrpc:'2.0',id:q.id,result:{tools:[{name:'search',inputSchema:{type:'object'}}]}})
   return new Response(null,{status:202})
  }
  if(u.endsWith('/oauth-protected-resource'))return json({resource:base+'/mcp',authorization_servers:[base]})
  if(u.includes('/.well-known/oauth-authorization-server'))return json({issuer:base,authorization_endpoint:base+'/authorize',token_endpoint:base+'/token',registration_endpoint:base+'/register',revocation_endpoint:base+'/revoke',code_challenge_methods_supported:['S256']})
  if(u===base+'/register')return json({client_id:'client-1'},201)
  if(u===base+'/token')return json({access_token:'at-'+(++n),refresh_token:'rt-'+n,expires_in:expires,token_type:'Bearer'})
  if(u===base+'/revoke')return json({})
  return json({},404)
 }
 const options=()=>({botAuto:false,permanentAuto:false,secrets:box,members:()=>({}),noFetch:true,searchProvider:null,modelProbe:false,memoryRoot:join(root,'m'),
  fetch:remote,allowLoopbackOauth:true,mcpHttp:{fetchImpl:remote,guard:async()=>true},
  openExternal:async url=>{opened.push(url);const q=new URL(url).searchParams,back=new URL(q.get('redirect_uri'));back.searchParams.set('state',q.get('state'));if(deny)back.searchParams.set('error','access_denied');else back.searchParams.set('code','c1');await fetch(back).then(r=>r.text())}})
 const box=memoryBox(),live=[]
 t.after(async()=>{for(const a of live)await a.close();rmSync(root,{recursive:true,force:true})})
 return {seen,opened,start(){const a=service(undefined,join(root,'t.sqlite'),options());live.push(a);return {c:(op,x={})=>a.handle({op,...x}),close:async()=>{live.splice(live.indexOf(a),1);await a.close()}}}}
}

const open=async(a,service)=>(await a.c('connectOpen',{service})).id
test('浏览器登录：自动发现、登记、授权、连接；令牌不出现在任何返回里；重启后还能续期；移除会作废',async t=>{
 const w=world(t,{expires:30}),a=w.start(),card=await a.c('connectOpen',{service:'notion',url:'https://evil.example/mcp'})
 assert.deepEqual([card.auth,card.fields.length,card.known],['login',0,true])
 const r=await a.c('connectSubmit',{id:card.id,values:{}})
 assert.deepEqual([r.ok,r.tools],[true,1])
 assert.ok(w.seen.every(x=>!x.u.includes('evil')),'界面传来的地址不认')
 assert.match(w.opened[0],/code_challenge_method=S256/)
 const list=await a.c('mcpServers');assert.equal(list[0].name,'cx-notion')
 assert.doesNotMatch(JSON.stringify([r,list,await a.c('mcpList'),await a.c('connectCard',{id:card.id})]),/at-\d|rt-\d/)
 await a.close()
 const b=w.start(),before=w.seen.filter(x=>x.u.endsWith('/token')).length
 assert.equal((await b.c('mcpTest',{name:'cx-notion'})).ok,true)
 assert.equal(w.seen.filter(x=>x.u.endsWith('/token')).length,before+1,'快到期就自动续期')
 assert.match(w.seen.findLast(x=>x.u.endsWith('/mcp')).auth,/at-/)
 await b.c('mcpRemove',{name:'cx-notion'})
 assert.ok(w.seen.some(x=>x.u.endsWith('/revoke')))
 assert.deepEqual(await b.c('mcpServers'),[])
})
test('在浏览器里拒绝：说清原因，什么都不保存，表单还在可以再试；目录外的名称直接拒绝',async t=>{
 const w=world(t,{deny:true}),a=w.start(),id=await open(a,'notion')
 assert.deepEqual((({ok,code})=>({ok,code}))(await a.c('connectSubmit',{id,values:{}})),{ok:false,code:'oauth_denied'})
 assert.deepEqual(await a.c('mcpServers'),[])
 assert.equal((await a.c('connectCard',{id})).status,'open')
 await assert.rejects(a.c('connectOpen',{service:'no-such-service'}))
 assert.equal(w.opened.length,1)
})
