import {test} from 'node:test'
import assert from 'node:assert/strict'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import {createOpenViking,createServiceTools} from './service-mcp.mjs'
import {serviceBySlug,serviceSpec} from './connector-catalog.mjs'

const reply=(body,init={})=>new Response(JSON.stringify(body),{headers:{'content-type':'application/json'},...init})
test('群机器人只发到官方地址，钉钉带签名，失败的话里没有密钥',async()=>{
 const sent=[],go=async(url,init)=>{sent.push([String(url),JSON.parse(init.body)]);return reply({errcode:0})}
 const wecom=createServiceTools('wecom-bot',{env:{WECOM_KEY:'k-secret'},fetch:go})
 assert.deepEqual(await wecom.call('send_message',{content:'你好'}),{sent:true})
 assert.equal(sent[0][0],'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=k-secret');assert.deepEqual(sent[0][1],{msgtype:'text',text:{content:'你好'}})
 const ding=createServiceTools('dingtalk-bot',{env:{DINGTALK_TOKEN:'t',DINGTALK_SECRET:'SEC1'},fetch:go,now:()=>1700000000000})
 await ding.call('send_message',{content:'# 日报',format:'markdown',title:'日报'})
 const u=new URL(sent[1][0]);assert.equal(u.host,'oapi.dingtalk.com');assert.equal(u.searchParams.get('timestamp'),'1700000000000');assert.match(u.searchParams.get('sign'),/^[A-Za-z0-9+/]{43}=$/)
 assert.equal(sent[1][1].markdown.title,'日报')
 for(const go of [async()=>{throw Error('https://x?key=k-secret')},async()=>reply({errcode:93000,errmsg:'k-secret'}),async()=>new Response('',{status:500})])
  await assert.rejects(createServiceTools('wecom-bot',{env:{WECOM_KEY:'k-secret'},fetch:go}).call('send_message',{content:'x'}),e=>e.safe&&!e.message.includes('k-secret'))
 await assert.rejects(wecom.call('send_message',{content:'长'.repeat(1000)}),/2048/)
 await assert.rejects(wecom.call('send_message',{content:'x',url:'https://evil'}),/arguments/)
})
test('HubSpot：查公司、查联系人、建联系人',async()=>{
 const seen=[],go=async(url,init)=>{seen.push([url,init]);return reply(url.includes('/search')?{total:1,results:[{id:'1'}]}:init.method==='POST'?{id:'9'}:{results:[{id:'c'}],paging:{next:{after:'n'}}})}
 const h=createServiceTools('hubspot',{env:{HUBSPOT_TOKEN:'pat'},fetch:go})
 assert.deepEqual(await h.call('list_companies',{}),{companies:[{id:'c'}],next_after:'n'})
 assert.equal((await h.call('search_contacts',{query:'li'})).total,1)
 assert.deepEqual(await h.call('create_contact',{email:'a@b.co',firstname:'A',phone:''}),{id:'9'})
 assert.deepEqual(JSON.parse(seen[2][1].body),{properties:{email:'a@b.co',firstname:'A'}});assert.equal(seen[2][1].headers.authorization,'Bearer pat')
 await assert.rejects(h.call('create_contact',{email:'no'}),/email/)
 assert.deepEqual(h.tools.map(t=>t.annotations.readOnlyHint),[true,true,false])
})
test('OpenViking 转接：带上会话编号，读得懂事件流，没开时说清楚',async()=>{
 const heads=[]
 const relay=createOpenViking({env:{OPENVIKING_KEY:'ov'},fetch:async(url,init)=>{
  assert.equal(url,'http://127.0.0.1:1933/mcp');heads.push(init.headers);const m=JSON.parse(init.body)
  return new Response('event: message\ndata: '+JSON.stringify({jsonrpc:'2.0',id:m.id,result:{protocolVersion:'2025-06-18'}})+'\n\n',{headers:{'content-type':'text/event-stream','mcp-session-id':'s1'}})}})
 assert.equal((await relay({jsonrpc:'2.0',id:1,method:'initialize'})).id,1);await relay({jsonrpc:'2.0',id:2,method:'tools/list'})
 assert.equal(heads[0].authorization,'Bearer ov');assert.equal(heads[0]['mcp-session-id'],undefined);assert.equal(heads[1]['mcp-session-id'],'s1');assert.equal(heads[1]['mcp-protocol-version'],'2025-06-18')
 await assert.rejects(createOpenViking({env:{},fetch:async()=>{throw Error('x')}})({id:1,method:'initialize'}),/not running/)
})
test('作为独立进程能应答，目录方案指向它',async()=>{
 for(const slug of ['wecom','dingtalk-bot','hubspot','openviking'])assert.equal(serviceSpec(serviceBySlug(slug)).command,'pharness:service',slug)
 const p=spawn(process.execPath,[fileURLToPath(new URL('./service-mcp.mjs',import.meta.url)),'wecom-bot'],{env:{...process.env,WECOM_KEY:'x'}})
 let out='';p.stdout.on('data',d=>out+=d)
 p.stdin.end(['initialize','tools/list'].map((method,i)=>JSON.stringify({jsonrpc:'2.0',id:i+1,method})).join('\n')+'\n')
 assert.equal(await new Promise(r=>p.on('close',r)),0)
 const [a,b]=out.trim().split('\n').map(x=>JSON.parse(x));assert.equal(a.result.serverInfo.name,'pharness-wecom-bot');assert.equal(b.result.tools[0].name,'send_message')
})
