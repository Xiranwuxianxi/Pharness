import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {CONNECTORS,CONNECTOR_CATEGORIES,LAUNCHERS,LOCAL_COMMANDS,SLUG_RE,TOKEN_ENV_RE,connectorBySlug,installPlan} from './connectors.mjs'

function rig(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-conn-'))
  const api=service('',join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,
    memoryRoot:join(root,'memory'),modelProbe:false})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  return {api,call:(op,a={})=>api.handle({op,...a})}
}

test('目录：slug 唯一且合法，分类、厂商、传输方式都在允许范围内',()=>{
  const slugs=new Set()
  for(const c of CONNECTORS){
    assert.ok(SLUG_RE.test(c.slug),'slug '+c.slug)
    assert.equal(slugs.has(c.slug),false,'重复的 slug '+c.slug)
    slugs.add(c.slug)
    assert.ok(CONNECTOR_CATEGORIES.includes(c.category),'分类 '+c.slug)
    assert.ok(['pharness','cn','global','local'].includes(c.vendor),'厂商 '+c.slug)
    assert.ok(['builtin','stdio','remote','none'].includes(c.transport),'传输 '+c.slug)
    assert.ok(typeof c.name==='string'&&c.name&&typeof c.summary==='string'&&c.summary,'文案 '+c.slug)
    if(c.transport==='stdio'){
      // 本机可选连接器只能在目录点名的范围内使用启动器，且必须显式标成 local。
      const local=c.local===true
      assert.ok(LAUNCHERS.includes(c.command)||(local&&(LOCAL_COMMANDS[c.slug]||[]).includes(c.command)),'启动器 '+c.slug)
      assert.ok(Array.isArray(c.args)&&c.args.length>0,'参数 '+c.slug)
      assert.ok(TOKEN_ENV_RE.test(c.tokenEnv)||(local&&!c.tokenEnv),'密钥变量 '+c.slug)
    }else{
      assert.equal(c.local,undefined,'只有 stdio 才能是本机连接器 '+c.slug)
      assert.equal(c.command,undefined,'非 stdio 不该带启动配置 '+c.slug)
    }
  }
})

test('installPlan：只接受目录里的 stdio 连接器，密钥为空就不带环境变量',()=>{
  const entry={slug:'x',transport:'stdio',command:'npx',args:['-y','pkg'],tokenEnv:'X_TOKEN'}
  assert.deepEqual(installPlan(entry,{token:'t'}),{name:'cx-x',command:'npx',args:['-y','pkg'],env:{X_TOKEN:'t'}})
  assert.deepEqual(installPlan(entry).env,{})
  assert.throws(()=>installPlan(connectorBySlug('web-search'),{}),/还不能安装/)
  assert.throws(()=>installPlan(null),/未知的连接器/)
  assert.throws(()=>installPlan({...entry,command:'bash'}),/启动器/)
  assert.throws(()=>installPlan({...entry,args:['a\nb']}),/启动参数/)
  assert.throws(()=>installPlan({...entry,tokenEnv:'bad name'}),/密钥变量名/)
  assert.throws(()=>installPlan(entry,{token:'a\nb'}),/密钥/)
})

test('本机程序：接入、停用、移除；目录同时给出全部外部服务，且不带启动细节',async t=>{
  const f=rig(t),catalog=await f.call('connectorCatalog')
  assert.equal(catalog.connectors.length,CONNECTORS.length)
  assert.ok(catalog.services.length>=130)
  assert.ok(catalog.services.every(s=>!('url' in s)&&!('command' in s)&&!('fields' in s)))
  await f.call('connectorInstall',{slug:'agentvoice'})
  let rows=await f.call('mcpList')
  assert.deepEqual(rows.map(r=>[r.name,r.title,r.enabled]),[['cx-agentvoice','AgentVoice',true]])
  await f.call('mcpToggle',{name:'cx-agentvoice',enabled:false})
  assert.equal((await f.call('mcpList'))[0].enabled,false)
  await f.call('mcpRemove',{name:'cx-agentvoice'})
  assert.deepEqual(await f.call('mcpServers'),[])
})

test('拒绝：自带能力、目录外与非法名称都不会写进配置',async t=>{
  const f=rig(t)
  await assert.rejects(()=>f.call('connectorInstall',{slug:'web-search'}),/还不能安装/)
  await assert.rejects(()=>f.call('connectorInstall',{slug:'notion'}),/未知的连接器/)
  await assert.rejects(()=>f.call('connectorInstall',{slug:'../evil'}),/连接器名称不合法/)
  assert.deepEqual(await f.call('mcpServers'),[])
})

test('本机可选连接器：只在目录点名的范围内放宽启动器，且可以不要密钥',()=>{
  const av=connectorBySlug('agentvoice')
  assert.ok(av,'agentvoice 必须在目录里')
  assert.equal(av.transport,'stdio')
  assert.equal(av.local,true)
  assert.equal(av.verified,false,'未在本机验证过的不能标成已验证')
  const plan=installPlan(av)
  assert.deepEqual(plan,{name:'cx-agentvoice',command:'av.cmd',args:['mcp'],env:{}})
  // 通用白名单不变：伪造的本地条目不能借这个例外执行任意命令。
  assert.throws(()=>installPlan({...av,slug:'fake',command:'evil.exe'}),/启动器不在允许的名单里/)
  assert.throws(()=>installPlan({...av,slug:'fake',command:'av.cmd'}),/启动器不在允许的名单里/)
  assert.throws(()=>installPlan({...av,command:'cmd.exe'}),/启动器不在允许的名单里/)
  // 非本地条目仍然必须有合法密钥变量名。
  assert.throws(()=>installPlan({slug:'x',transport:'stdio',command:'npx',args:['a'],tokenEnv:''}),/密钥变量名不合法/)
  assert.ok(!LAUNCHERS.includes('av.cmd'),'本机启动器不进入通用白名单')
})

test('本机探测走服务层：非本机连接器不探测，本机连接器如实返回就绪状态',async t=>{
  const f=rig(t)
  const unsupported=await f.call('connectorProbe',{slug:'web-search'})
  assert.deepEqual(unsupported,{slug:'web-search',supported:false,ready:false})
  const local=await f.call('connectorProbe',{slug:'agentvoice'})
  assert.equal(local.supported,true)
  assert.equal(local.slug,'agentvoice')
  assert.equal(typeof local.ready,'boolean')
  // 探测只读：不写任何 MCP 配置。
  assert.deepEqual(await f.call('mcpServers'),[])
  await assert.rejects(f.call('connectorProbe',{slug:'nope'}),/未知的连接器|连接器名称不合法/)
})
