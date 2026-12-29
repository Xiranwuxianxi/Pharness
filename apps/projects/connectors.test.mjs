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
  assert.ok(CONNECTORS.some(c=>c.vendor==='cn')&&CONNECTORS.some(c=>c.vendor==='global'))
  assert.ok(CONNECTORS.some(c=>c.transport==='none'),'没有官方接口的也要如实列出')
})

test('installPlan：只接受目录里的 stdio 连接器，密钥为空就不带环境变量',()=>{
  const github=connectorBySlug('github')
  assert.deepEqual(installPlan(github,{token:'t'}),{name:'cx-github',command:'npx',args:['-y','@modelcontextprotocol/server-github'],env:{GITHUB_PERSONAL_ACCESS_TOKEN:'t'}})
  assert.deepEqual(installPlan(github).env,{})
  assert.throws(()=>installPlan(connectorBySlug('notion'),{}),/还不能安装/)
  assert.throws(()=>installPlan(connectorBySlug('wechat'),{}),/还不能安装/)
  assert.throws(()=>installPlan(connectorBySlug('web-search'),{}),/还不能安装/)
  assert.throws(()=>installPlan(null),/未知的连接器/)
  assert.throws(()=>installPlan({...github,command:'bash'}),/启动器/)
  assert.throws(()=>installPlan({...github,args:['a\nb']}),/启动参数/)
  assert.throws(()=>installPlan({...github,tokenEnv:'bad name'}),/密钥变量名/)
  assert.throws(()=>installPlan(github,{token:'a\nb'}),/密钥/)
})

test('安装、重复安装、换密钥、停用、移除',async t=>{
  const f=rig(t)
  const catalog=await f.call('connectorCatalog')
  assert.equal(catalog.connectors.length,CONNECTORS.length)
  assert.deepEqual(catalog.categories,CONNECTOR_CATEGORIES)
  assert.deepEqual((await f.call('connectorList')).installed,{})

  const first=await f.call('connectorInstall',{slug:'github',token:'ghp_secret'})
  assert.deepEqual(first.installed,{enabled:true,hasSecret:true})
  const listed=await f.call('connectorList')
  assert.deepEqual(listed.installed.github,{enabled:true,hasSecret:true})
  // 界面拿到的任何返回都不含密钥明文或密文。
  assert.doesNotMatch(JSON.stringify(listed),/ghp_secret|seal/)

  // 重复安装不填密钥：保留已保存的密钥。
  const again=await f.call('connectorInstall',{slug:'github'})
  assert.deepEqual(again.installed,{enabled:true,hasSecret:true})
  const servers=await f.call('mcpServers')
  assert.deepEqual(servers.map(s=>s.name),['cx-github'])
  assert.equal(servers[0].hasEnv,true)

  // 换密钥。
  const rotated=await f.call('connectorSecret',{slug:'github',token:'ghp_new'})
  assert.deepEqual(rotated.installed,{enabled:true,hasSecret:true})
  await assert.rejects(()=>f.call('connectorSecret',{slug:'github'}),/请先填写密钥/)

  const off=await f.call('connectorToggle',{slug:'github',enabled:false})
  assert.equal(off.installed.enabled,false)
  const on=await f.call('connectorToggle',{slug:'github',enabled:true})
  assert.equal(on.installed.enabled,true)

  const removed=await f.call('connectorRemove',{slug:'github'})
  assert.equal(removed.installed,null)
  assert.deepEqual((await f.call('connectorList')).installed,{})
  assert.deepEqual(await f.call('mcpServers'),[])
})

test('拒绝：远程、内置、没有官方接口的连接器，以及非法 slug，都不会写进配置',async t=>{
  const f=rig(t)
  for(const slug of ['notion','web-search','wechat','meituan']){
    await assert.rejects(()=>f.call('connectorInstall',{slug}),/还不能安装/)
  }
  await assert.rejects(()=>f.call('connectorInstall',{slug:'nope'}),/未知的连接器/)
  await assert.rejects(()=>f.call('connectorInstall',{slug:'../evil'}),/连接器名称不合法/)
  await assert.rejects(()=>f.call('connectorToggle',{slug:'github',enabled:true}),/服务器不存在|不存在/)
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
  const unsupported=await f.call('connectorProbe',{slug:'github'})
  assert.deepEqual(unsupported,{slug:'github',supported:false,ready:false})
  const local=await f.call('connectorProbe',{slug:'agentvoice'})
  assert.equal(local.supported,true)
  assert.equal(local.slug,'agentvoice')
  assert.equal(typeof local.ready,'boolean')
  // 探测只读：不写任何 MCP 配置。
  assert.deepEqual((await f.call('connectorList')).installed,{})
  await assert.rejects(f.call('connectorProbe',{slug:'nope'}),/未知的连接器|连接器名称不合法/)
})
