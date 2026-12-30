import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'
import {service} from '../service.mjs'
import {memoryBox} from '../store.mjs'

// 微规则只挂在系统提示上；体检只读扫描连接器、安装状态和当前项目的永久授权。
function rig(t,{dirSetup}={}){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-rules-')),dir=join(root,'proj');mkdirSync(dir)
  dirSetup?.(dir)
  const bodies=[]
  const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),modelProbe:false,
    memoryRoot:join(root,'memory'),
    fetch:async(url,q)=>{
      if(url.endsWith('/models'))return {ok:true,status:200,json:async()=>({data:[{id:'gpt-test'}]})}
      bodies.push(JSON.parse(q.body))
      return {ok:true,status:200,json:async()=>({choices:[{message:{role:'assistant',content:'好的'}}],usage:{prompt_tokens:1,completion_tokens:1}})}
    }})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  const c=(op,a={})=>api.handle({op,...a})
  return {c,bodies,dir}
}
const until=async(fn,l)=>{for(let i=0;i<6000;i++){const v=await fn();if(v)return v;await wait(5)}throw Error('timeout '+l)}

test('有项目特征时，系统提示带最多三条宿主微规则，并声明不覆盖上层规则',async t=>{
  const f=rig(t,{dirSetup:dir=>{
    writeFileSync(join(dir,'package.json'),JSON.stringify({scripts:{test:'node --test x.test.mjs'}}))
    writeFileSync(join(dir,'Cargo.toml'),'[package]\nname="x"\n')
    mkdirSync(join(dir,'src-tauri'),{recursive:true})
    writeFileSync(join(dir,'src-tauri','tauri.conf.json'),'{}')
  }})
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await f.c('ask',{project:null,chat,agent:'api-auto',text:'看一下这个项目'})
  await until(async()=>f.bodies.length>0,'一次请求')
  const system=f.bodies[0].messages[0].content
  assert.match(system,/Host project rules for this folder/)
  assert.match(system,/never override the rules above/)
  assert.match(system,/never repeat "node" in args\[0\]/)
  const lines=system.slice(system.indexOf('Host project rules')).split('\n').filter(l=>/^- /.test(l))
  assert.ok(lines.length>=1&&lines.length<=3,'最多三条：'+lines.length)
})

test('没有项目特征时不注入微规则，提示词保持原样',async t=>{
  const f=rig(t)
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  await f.c('ask',{project:null,chat,agent:'api-auto',text:'看一下这个项目'})
  await until(async()=>f.bodies.length>0,'一次请求')
  assert.doesNotMatch(f.bodies[0].messages[0].content,/Host project rules/)
})

test('体检：只读给出连接器与授权的发现，安装后升级为警告',async t=>{
  const f=rig(t)
  await f.c('modelConnect',{endpoint:'https://x.test/v1',key:'k'})
  const chat=await f.c('newStandalone')
  await f.c('setWorkdir',{project:null,chat,path:f.dir,allow:true})
  const before=await f.c('securityCheck',{project:null,chat})
  assert.equal(before.ok,true)
  assert.equal(before.dir,f.dir)
  assert.equal(before.grants,0)
  assert.ok(before.remoteMissingTransport>0,'远程连接器缺口要如实报出来')
  assert.ok(before.findings.some(x=>x.id==='unverified:github'))
  assert.equal(before.findings.find(x=>x.id==='implicit-download:github').severity,'info','未安装时只是提示')

  await f.c('connectorInstall',{slug:'github',token:'ghp_x'})
  const after=await f.c('securityCheck',{project:null,chat})
  assert.equal(after.findings.find(x=>x.id==='implicit-download:github').severity,'warn','安装后要升级为警告')
  // 只读：体检不写任何配置。
  assert.deepEqual((await f.c('connectorList')).installed.github,{enabled:true,hasSecret:true})

  // 过宽的永久授权要被发现。
  mkdirSync(join(f.dir,'.pharness'),{recursive:true})
  writeFileSync(join(f.dir,'.pharness','permissions.json'),JSON.stringify({version:1,allow:{command:['node']}}))
  const granted=await f.c('securityCheck',{project:null,chat})
  assert.equal(granted.grants,1)
  assert.ok(granted.findings.some(x=>x.kind==='broad_grant'&&x.subject==='node'))
  assert.equal(granted.ok,true,'警告不阻止使用')

  // 没有选定文件夹时也能体检，只是不带项目授权。
  const other=await f.c('newStandalone')
  const scoped=await f.c('securityCheck',{project:null,chat:other})
  assert.equal(scoped.dir,'')
  assert.equal(scoped.grants,0)
})
