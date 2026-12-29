// 新建项目目录：默认根、设置修改、按名称建独立文件夹，以及“不覆盖、不接管、不放模板”。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {join,dirname,resolve} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

function rig(t){
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-projectdir-'))
  const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,modelProbe:false,secrets:memoryBox(),members:()=>({}),
    noFetch:true,searchProvider:null,memoryRoot:join(root,'memory')})
  t.after(async()=>{await api.close();rmSync(root,{recursive:true,force:true})})
  return {root,api,call:(op,extra={})=>api.handle({op,...extra})}
}

test('默认项目目录只读：返回主目录下的 PharnessProjects，不会顺手建出来',async t=>{
  const {api,call}=rig(t)
  const info=await call('projectRoot')
  assert.equal(info.default,join(homedir(),'PharnessProjects'))
  assert.equal(info.custom,false)
  assert.equal(info.root,info.default)
  // 只读查询不创建目录。
  assert.equal(existsSync(info.root)&&readdirSync(info.root).length>0,false)
})

test('可以改默认项目目录；不存在时会建出来，也可以恢复默认',async t=>{
  const {root,call}=rig(t)
  const target=join(root,'my-projects')
  const set=await call('setProjectRoot',{path:target})
  assert.equal(set.custom,true)
  assert.equal(set.root,realpathSync.native(target))
  assert.ok(existsSync(target))
  assert.equal((await call('projectRoot')).custom,true)
  const back=await call('setProjectRoot',{path:null})
  assert.equal(back.custom,false)
  assert.equal(back.root,join(homedir(),'PharnessProjects'))
})

test('新建项目会在默认目录下建一个独立空文件夹并登记为项目',async t=>{
  const {root,call}=rig(t)
  await call('setProjectRoot',{path:join(root,'projects')})
  const made=await call('projectCreate',{name:'我的项目'})
  assert.equal(made.name,'我的项目')
  assert.equal(made.path,realpathSync.native(join(root,'projects','我的项目')))
  // 空目录：不放模板、不装依赖、不复制任何东西。
  assert.deepEqual(readdirSync(made.path),[])
  const state=await call('state')
  assert.ok(state.projects.some(p=>p.path===made.path))
  assert.equal(made.id,state.projects.find(p=>p.path===made.path).id)
})

test('同名文件夹已存在时停下：不覆盖、不接管、不往里写',async t=>{
  const {root,call}=rig(t)
  const base=join(root,'projects')
  await call('setProjectRoot',{path:base})
  const taken=join(base,'taken')
  mkdirSync(taken,{recursive:true});writeFileSync(join(taken,'keep.txt'),'原有内容')
  await assert.rejects(()=>call('projectCreate',{name:'taken'}),/已经存在/)
  assert.deepEqual(readdirSync(taken),['keep.txt'])
  assert.equal((await call('state')).projects.some(p=>p.path===realpathSync.native(taken)),false)
})

test('不安全的项目名称一律拒绝，且不会建出目录',async t=>{
  const {root,call}=rig(t)
  const base=join(root,'projects')
  await call('setProjectRoot',{path:base})
  for(const name of ['../逃逸','a/b','a\\b','con','aux.txt','.','..','末尾.','带:冒号','带*星号','带?问号','带"引号','带<小于','带>大于','带|竖线','','   ','x'.repeat(65)])
    await assert.rejects(()=>call('projectCreate',{name}),Error)
  assert.deepEqual(readdirSync(base),[])
})

test('名称首尾的空格会被去掉，不会变成文件夹名的一部分',async t=>{
  const {root,call}=rig(t)
  await call('setProjectRoot',{path:join(root,'projects')})
  const made=await call('projectCreate',{name:'  带空格  '})
  assert.equal(made.name,'带空格')
  assert.equal(made.path,realpathSync.native(join(root,'projects','带空格')))
})

test('默认项目目录不能是磁盘根目录或系统目录',async t=>{
  const {root,call}=rig(t)
  const driveRoot=dirname(resolve(root))
  await assert.rejects(()=>call('setProjectRoot',{path:resolve(root)[0]+':\\'}),/磁盘根目录|不能/)
  const system=join(root,'Windows')
  mkdirSync(system,{recursive:true})
  await assert.rejects(()=>call('setProjectRoot',{path:system}),/不能用作默认项目目录/)
})

test('改默认目录不会搬动已有项目',async t=>{
  const {root,call}=rig(t)
  const old=join(root,'old-project')
  mkdirSync(old,{recursive:true})
  await call('add',{path:old})
  const before=(await call('state')).projects.map(p=>p.path)
  await call('setProjectRoot',{path:join(root,'new-root')})
  await call('projectCreate',{name:'fresh'})
  const after=(await call('state')).projects
  assert.deepEqual(after.map(p=>p.path).slice(0,before.length),before)
  assert.ok(existsSync(join(old,'.')),'旧目录仍在原处')
})

test('界面接线：新建项目入口、默认目录设置和双语键都在',async()=>{
  const app=readFileSync(new URL('./public/app.js',import.meta.url),'utf8')
  const i18n=readFileSync(new URL('./public/i18n.js',import.meta.url),'utf8')
  assert.ok(app.includes("op:'projectCreate'"),'新建项目要调用 projectCreate')
  assert.ok(app.includes("plus('newProject'"),'侧栏要有新建项目入口')
  assert.ok(app.includes("btn('newProject'"),'空态要有新建项目入口')
  assert.ok(app.includes('id="project-root"'),'设置里要有默认项目目录')
  assert.ok(app.includes("op:'setProjectRoot',path:null"),'要能恢复默认目录')
  assert.ok(app.includes("op:'projectRoot'"),'要读取默认目录状态')
  for(const key of ['project.newTitle','project.nameField','project.newBtn','project.newHint','project.rootTitle','project.rootField','project.rootChange','project.rootReset','project.rootDefault','project.rootHint']){
    const hits=i18n.split("'"+key+"'").length-1
    assert.equal(hits,2,key+' 需要英文和中文各一条')
  }
})

