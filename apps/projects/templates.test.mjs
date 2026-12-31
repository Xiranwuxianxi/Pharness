// 厂商模板、等待区、本机助手卡片与对话权限。只用假服务与临时目录，不连网、不启动助手。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,readFileSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {gateway} from './gateway.mjs'
import {openStore} from './store.mjs'
import {loginCommand,openLogin,terminalScript} from './cast.mjs'
import {PROVIDERS,providerByBase,providerGroups} from './public/providers.js'
import {chatPermHtml,localAgentHtml,localAgentsHtml,modelConnectHtml,modelPanel,optionCards,permChip} from './public/app.js'
import {publicError} from './service.mjs'
import {setLangValue} from './public/i18n.js'

const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json'}})
setLangValue('zh')

test('厂商模板：编号与地址不重复，只用 HTTPS 或本机地址，取密钥页不带参数',()=>{
 assert.equal(new Set(PROVIDERS.map(p=>p.id)).size,PROVIDERS.length)
 assert.equal(new Set(PROVIDERS.map(p=>p.base)).size,PROVIDERS.length)
 for(const p of PROVIDERS){
  const u=new URL(p.base)
  assert.ok(u.protocol==='https:'||p.region==='local'&&u.hostname==='127.0.0.1',p.id)
  assert.doesNotMatch(p.base,/\/$|\?|#/,p.id)
  if(p.region!=='local')assert.match(p.keys,/^https:\/\/[^?]+$/,p.id)
 }
 assert.equal(providerByBase('https://api.deepseek.com/v1/').id,'deepseek')
 assert.deepEqual(providerGroups('cn').find(g=>g[0].id==='bailian').map(p=>p.id),['bailian','bailian-token','bailian-coding'])
})

test('连接表单：选了厂商只露出密钥，地址收起但可改；自定义要自己填地址',()=>{
 const info={connections:[]},pick=modelConnectHtml(info,'cn','deepseek')
 const [open,folded]=[pick.slice(0,pick.indexOf('<details')),pick.slice(pick.indexOf('<details'))]
 assert.match(open,/name="key"/);assert.doesNotMatch(open,/name="endpoint"/)
 assert.match(folded,/name="endpoint"[^>]*value="https:\/\/api\.deepseek\.com\/v1"/)
 assert.match(pick,/href="https:\/\/platform\.deepseek\.com\/api_keys"/)
 const own=modelConnectHtml(info,'custom','custom')
 assert.match(own,/name="endpoint"[^>]*value=""/);assert.doesNotMatch(own,/<details|key-link/)
 const none=modelConnectHtml(info,'intl','')
 assert.doesNotMatch(none,/name="key"/);assert.match(none,/xAI Grok/)
 assert.match(modelConnectHtml(info,'cn','bailian-token'),/data-id="bailian-coding"/)
})

test('等待区：过期连接的模型不再混在可用列表里，恢复时间照实写',()=>{
 const later=Date.now()+12*86400000
 const model=(id,connection,name)=>({id,connection,name,label:'x',status:connection===1?'expired':'active',quality:.7,cost:.4,enabled:true,source:'discovered'})
 const html=modelPanel({count:1,total:3,connections:[
  {id:1,base:'https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',label:'token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',status:'expired',count:2,retired:{reason:'quota',retryAt:later,readyAt:0,dismissed:false}},
  {id:2,base:'https://a.test/v1',label:'A',status:'active',count:1,hasKey:true,retired:null}],
  models:[model(1,1,'glm-5.3'),model(2,1,'qwen3.7-max'),model(3,2,'fine')]})
 const at=html.indexOf('等待区');assert.ok(at>0)
 const used=html.slice(0,at),waiting=html.slice(at)
 assert.match(used,/fine/);assert.doesNotMatch(used,/glm-5\.3|qwen3\.7-max/)
 assert.match(waiting,/glm-5\.3/);assert.match(waiting,/额度已用完 · 预计 .+ 恢复/);assert.match(waiting,/阿里云百炼 · Token Plan/)
 assert.doesNotMatch(html,/废弃/)
})

test('本机助手卡片：能直接对话；没登录给登录；入口坏了不给',()=>{
 const card=(block,account='unknown')=>({block,facts:{account,answered:{read:null,chat:null},policy:{bot:'allow'}}})
 const grok=localAgentHtml({id:'grok',label:'Grok Build',mode:'acp',login:true,card:card(null)})
 assert.match(grok,/data-go="agentChat" data-id="grok"/);assert.match(grok,/data-go="agentLogin"/);assert.match(grok,/读写文件夹/)
 const http=localAgentHtml({id:'qwen',label:'<b>',mode:'http',card:card(null)})
 assert.doesNotMatch(http,/agentLogin|读写文件夹|<b>/)
 assert.doesNotMatch(localAgentHtml({id:'x',label:'X',mode:'acp',login:true,card:card({code:'broken'})}),/agentLogin/)
 assert.match(localAgentsHtml([],['Gemini CLI']),/Gemini CLI/)
})

test('登录只运行助手自己的登录命令，脚本里不会夹带别的命令',async()=>{
 const m={kind:'acp',cmd:[process.execPath,'agent','stdio']}
 assert.deepEqual(loginCommand('grok',m).slice(-1),['login'])
 assert.deepEqual(loginCommand('opencode',m).slice(-2),['auth','login'])
 assert.throws(()=>loginCommand('qwen',{kind:'http',url:'https://x.test'}),/不需要/)
 assert.throws(()=>terminalScript(['C:/a&calc.exe'],'win32'),/不支持/)
 assert.equal(terminalScript(["/a b/it's",'login'],'linux'),"#!/bin/sh\n'/a b/it'\\''s' 'login'\n")
 await assert.rejects(openLogin('nobody',{members:{},run(){assert.fail('不该启动')}}),/重新扫描/)
})

test('对话权限：选项自带说明，默认放行时也能单独关掉一个对话',t=>{
 const dir=mkdtempSync(join(tmpdir(),'pharness-perm-')),db=openStore(join(dir,'s.sqlite'))
 t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true})})
 const chat=db.call({op:'newStandalone'}),level=()=>db.call({op:'desktopGrantGet',chat}).level
 assert.equal(level(),null)
 for(const v of ['none','control','read'])assert.equal((db.call({op:'desktopGrantSet',chat,level:v}),level()),v)
 db.call({op:'desktopGrantSet',chat,level:'none'})
 assert.deepEqual(db.call({op:'desktopPrefs'}).grants.map(g=>g.level),['none'])
 db.call({op:'desktopGrantSet',chat,level:null});assert.equal(level(),null)
 const st={view:'standalone',thread:{id:1,access:{dir:'/w',mode:'ask',decision:'allow'}}},d={mode:'ask',level:'read'}
 const html=chatPermHtml(st,d)
 assert.match(html,/value="allow" checked/);assert.match(html,/value="read" checked/);assert.match(html,/name="always"/);assert.match(html,/不会点击或输入/)
 assert.doesNotMatch(chatPermHtml(st,{mode:'off'}),/name="computer"/)
 assert.match(permChip(st,d),/data-go="chatPerm"/);assert.equal(permChip({thread:{id:1,archived:1}},d),'')
 assert.match(optionCards('a','<x>',[['1','<y>','<z>']],'1'),/&lt;x&gt;.*checked.*&lt;y&gt;.*&lt;z&gt;/)
 const app=readFileSync(new URL('./public/app.js',import.meta.url),'utf8')
 assert.doesNotMatch(app,/id="desktop-grant"/,'单个对话的授权不再放在设置里')
})

test('Key 不对的 400 也按密钥错误处理；Anthropic 用它自己的请求头列模型',async()=>{
 const bad=gateway(async()=>json({error:{code:400,message:'Please pass a valid API key',status:'INVALID_ARGUMENT'}},400))
 await assert.rejects(bad.test({endpoint:'https://generativelanguage.googleapis.com/v1beta/openai',key:'k'}),/拒绝了这个 Key/)
 const seen=[]
 const g=gateway(async(url,init)=>{seen.push([url,init.headers]);return json({data:[{id:'claude-x'}]})})
 assert.equal((await g.test({endpoint:'https://api.anthropic.com/v1',key:'k'})).count,1)
 assert.equal(seen[0][0],'https://api.anthropic.com/v1/models?limit=1000')
 assert.equal(seen[0][1]['x-api-key'],'k');assert.equal(seen[0][1].Authorization,undefined)
})

test('没有模型列表的服务：填模型名并真发一次确认，之后刷新不丢模型',async()=>{
 const asked=[]
 const g=gateway(async(url,init)=>{
  if(url.endsWith('/models'))return json({},404)
  const {model}=JSON.parse(init.body);asked.push(model)
  return model==='bad'?json({error:{message:'no such model'}},404):json({choices:[{message:{content:'ok'}}]})
 })
 const endpoint='https://nolist.test/v1'
 await assert.rejects(g.connect({endpoint,key:'k'}),/请填写要用的模型名/)
 await assert.rejects(g.connect({endpoint,key:'k',models:['bad']}),/没有可用的模型/)
 await assert.rejects(g.connect({endpoint,key:'k',models:Array.from({length:9},(_,i)=>'m'+i)}),/最多填 8 个/)
 assert.equal(g.info().connections.length,0)
 const r=await g.connect({endpoint,key:'k',models:['one','two']})
 assert.equal(r.count,2);assert.deepEqual(asked,['bad','one','two'])
 assert.equal((await g.refresh({connection:r.connection})).total,2);assert.deepEqual(asked.slice(3),['one'])
})

test('没有模型列表的服务：错误能传到界面，下架的模型不挡路，空回答不算连上',async()=>{
 const e=Object.assign(Error('这个服务不提供模型列表，请填写要用的模型名。'),{safe:true,code:'model_name_needed'})
 assert.equal(publicError(e),e.message)
 assert.equal(publicError(Object.assign(Error('系统出错'),{code:'EIO',safe:true})),'操作未完成，请重试')
 let empty=true,gone=false
 const g=gateway(async(url,init)=>{
  if(url.endsWith('/models'))return json({},404)
  if(empty)return json({choices:[]})
  return gone&&JSON.parse(init.body).model==='a'?json({},404):json({choices:[{message:{content:'ok'}}]})
 })
 const endpoint='https://nolist.test/v1'
 await assert.rejects(g.connect({endpoint,key:'k',models:['a']}),/对话格式/)
 empty=false
 const r=await g.connect({endpoint,key:'k',models:['a','b']})
 gone=true
 assert.equal((await g.refresh({connection:r.connection})).total,2)
 // 只是说这类 Key 不能列模型，不等于 Key 失效。
 const limited=gateway(async()=>json({error:{message:'This API key type cannot list models'}},400))
 await assert.rejects(limited.test({endpoint,key:'k'}),x=>x.status===400)
})

test('由 Node 运行的助手登录时带上入口脚本；终端没打开要报错',async()=>{
 assert.deepEqual(loginCommand('pi',{kind:'pi',cmd:[process.execPath,'/x/cli.js','--p']}).slice(0,2),[process.execPath,'/x/cli.js'])
 assert.match(readFileSync(new URL('./cast.mjs',import.meta.url),'utf8'),/child\.once\('error',\(\)=>no\(/)
})
