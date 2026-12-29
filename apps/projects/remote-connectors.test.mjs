import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {service} from './service.mjs'
import {memoryBox,openStore} from './store.mjs'
import {createConnectorSecrets} from './connector-secrets.mjs'

// 远程连接器只接受公开的 HTTPS 地址；令牌加密保存，绝不出现在任何返回里。
function rig(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-remote-'))
  const file=join(root,'t.sqlite')
  const secrets=memoryBox()
  const api=service('',file,{botAuto:false,secrets,members:()=>({}),noFetch:true,searchProvider:null,
    memoryRoot:join(root,'memory'),modelProbe:false})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  return {api,file,root,secrets,call:(op,a={})=>api.handle({op,...a})}
}
const fails=async(promise,text)=>{
  const err=await promise.then(()=>null,e=>e)
  assert.ok(err,'应当拒绝')
  assert.ok(String(err.message??err).includes(text),'错误信息应说明原因：'+String(err.message??err))
}

test('明文地址、带凭据的地址、内网与回环地址一律不存',async t=>{
  const {call,api}=rig(t)
  await fails(call('mcpSave',{transport:'http',name:'cx-plain',url:'http://example.com/mcp'}),'远程 MCP 配置无效')
  await fails(call('mcpSave',{transport:'http',name:'cx-cred',url:'https://user:pw@example.com/mcp'}),'远程 MCP 配置无效')
  await fails(call('mcpSave',{transport:'http',name:'cx-loop',url:'https://127.0.0.1/mcp'}),'公开地址')
  await fails(call('mcpSave',{transport:'http',name:'cx-lan',url:'https://192.168.1.10/mcp'}),'公开地址')
  assert.deepEqual(await call('mcpServers'),[],'被拒绝的配置不能留下任何记录')
})

test('名称必须是小写标识',async t=>{
  const {call}=rig(t)
  await fails(call('mcpSave',{transport:'http',name:'CX-Upper',url:'https://example.com/mcp'}),'小写')
  await fails(call('mcpSave',{transport:'http',name:'',url:'https://example.com/mcp'}),'远程 MCP 配置无效')
})

test('保存后只暴露地址与传输方式，令牌加密保存且不随列表返回',async t=>{
  const {call,file,secrets}=rig(t)
  const rows=await call('mcpSave',{transport:'http',name:'cx-demo',url:'https://example.com/mcp',token:'tok-secret-value'})
  assert.equal(rows.length,1)
  assert.equal(rows[0].transport,'http')
  assert.equal(rows[0].url,'https://example.com/mcp')
  assert.equal(rows[0].command,'')
  assert.ok(!JSON.stringify(rows).includes('tok-secret-value'),'列表不能带出令牌')
  const store=openStore(file)
  const raw=JSON.stringify(store.call({op:'connectorSecretsLoad'}))
  assert.ok(raw.includes('cx-demo'),'令牌按连接器保存')
  assert.ok(!raw.includes('tok-secret-value'),'数据库里不能出现令牌明文')
  // 用同一把本机密钥解开：存的是可解密的密文引用，取回的就是原值。
  const vault=createConnectorSecrets({encrypt:text=>secrets.seal(text),decrypt:ref=>secrets.open(ref),
    load:()=>store.call({op:'connectorSecretsLoad'}),save:entries=>store.call({op:'connectorSecretsSave',entries})})
  assert.equal((await vault.get('cx-demo'))?.token,'tok-secret-value')
  store.close()
})

test('删除连接器时一并清掉令牌',async t=>{
  const {call,api,file}=rig(t)
  await call('mcpSave',{transport:'http',name:'cx-demo',url:'https://example.com/mcp',token:'tok-secret-value'})
  assert.deepEqual(await call('mcpRemove',{name:'cx-demo'}),[])
  const store=openStore(file)
  assert.deepEqual(store.call({op:'connectorSecretsLoad'}),{},'令牌应随连接器一起删除')
  store.close()
})

test('不存在的连接器不能测试；测试失败如实带出错误码',async t=>{
  const {call}=rig(t)
  await fails(call('mcpTest',{name:'cx-nope'}),'服务器不存在')
  // 本机 stdio 连接器指向不存在的程序：必须如实失败，不能伪称可用。
  await call('mcpSave',{name:'local-broken',command:'pharness-not-a-real-command',args:[]})
  const result=await call('mcpTest',{name:'local-broken'})
  assert.equal(result.ok,false)
  assert.equal(result.transport,'stdio')
  assert.ok(typeof result.code==='string'&&result.code,'失败要带错误码')
})

test('本机 stdio 连接器照旧保存和列出',async t=>{
  const {call}=rig(t)
  const rows=await call('mcpSave',{name:'local-demo',command:'node',args:['--version']})
  assert.equal(rows[0].transport,'stdio')
  assert.equal(rows[0].url,'')
  assert.equal(rows[0].command,'node')
  assert.deepEqual(rows[0].args,['--version'])
})

test('旧库补列：既有连接器仍是本机 stdio',()=>{
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-remote-old-'))
  const file=join(root,'old.sqlite')
  const db=new DatabaseSync(file)
  db.exec(`CREATE TABLE mcp_servers(name TEXT PRIMARY KEY,command TEXT NOT NULL,args TEXT NOT NULL DEFAULT '[]',env TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,created INTEGER NOT NULL,updated INTEGER NOT NULL);
    INSERT INTO mcp_servers(name,command,args,env,enabled,created,updated) VALUES('legacy','node','["--version"]','',1,1,1)`)
  db.close()
  const store=openStore(file)
  const rows=store.call({op:'mcpServers'})
  assert.equal(rows.length,1)
  assert.equal(rows[0].name,'legacy')
  assert.equal(rows[0].transport,'stdio')
  assert.equal(rows[0].url,'')
  store.close()
  rmSync(root,{recursive:true,force:true})
})
