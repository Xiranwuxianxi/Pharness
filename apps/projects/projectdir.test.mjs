// 新建项目目录：默认根、设置修改、按名称建独立文件夹，以及“不覆盖、不接管、不放模板”。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync,existsSync} from 'node:fs'
import {tmpdir,homedir} from 'node:os'
import {join,parse} from 'node:path'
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
  const driveRoot=parse(root).root
  await assert.rejects(()=>call('setProjectRoot',{path:driveRoot}),/磁盘根目录|不能/)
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
  assert.ok(!app.includes("btn('add'")&&app.includes("rpc({op:'add',path})"),'新建与添加已有文件夹共用一个入口')
  assert.ok(app.includes('id="project-root"'),'设置里要有默认项目目录')
  assert.ok(app.includes("op:'setProjectRoot',path:null"),'要能恢复默认目录')
  assert.ok(app.includes("op:'projectRoot'"),'要读取默认目录状态')
  for(const key of ['project.newTitle','project.nameField','project.newBtn','project.pickExisting','project.pathNote','project.rootTitle','project.rootField','project.rootChange','project.rootReset','project.rootDefault','project.rootHint']){
    const hits=i18n.split("'"+key+"'").length-1
    assert.equal(hits,2,key+' 需要英文和中文各一条')
  }
})


test('默认项目目录跨重启仍然生效',async t=>{
  // 自己建目录：这个用例要开两个服务实例，清理必须排在最后一个关闭之后。
  const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-projectdir-restart-'))
  const db=join(root,'t.sqlite'),target=join(root,'kept-root')
  const opts=()=>({botAuto:false,modelProbe:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory')})
  const first=service(undefined,db,opts())
  await first.handle({op:'setProjectRoot',path:target})
  await first.close()
  // 重启：同一个库、同样的默认设置，不靠任何内存状态。
  const second=service(undefined,db,opts())
  t.after(async()=>{await second.close();rmSync(root,{recursive:true,force:true})})
  const info=await second.handle({op:'projectRoot'})
  assert.equal(info.custom,true)
  assert.equal(info.root,realpathSync.native(target))
})

test('名称中间的空格和中文都可用',async t=>{
  const {root,call}=rig(t)
  const base=join(root,'projects')
  await call('setProjectRoot',{path:base})
  const made=await call('projectCreate',{name:'我的 项目 二号'})
  assert.equal(made.name,'我的 项目 二号')
  assert.equal(made.path,realpathSync.native(join(base,'我的 项目 二号')))
  assert.deepEqual(readdirSync(made.path),[])
})

test('登记失败时回收刚建的空目录，不留没登记的假项目',async t=>{
  const {root,call}=rig(t)
  const base=join(root,'projects')
  await call('setProjectRoot',{path:base})
  // 另一个连接占住写锁：登记这一步会失败。
  const {DatabaseSync}=await import('node:sqlite')
  const lock=new DatabaseSync(join(root,'t.sqlite'))
  lock.exec('BEGIN IMMEDIATE')
  try{
    await assert.rejects(()=>call('projectCreate',{name:'半成品'}),Error)
  }finally{
    lock.exec('ROLLBACK');lock.close()
  }
  // 目录被收回去，库里也没有这个项目。
  assert.equal(existsSync(join(base,'半成品')),false)
  assert.equal((await call('state')).projects.some(p=>p.path.endsWith('半成品')),false)
})

test('项目体积来源与可清理项：只统计，不删除任何文件',async t=>{
  const {root,call}=rig(t)
  const dir=join(root,'sized')
  mkdirSync(join(dir,'src'),{recursive:true});writeFileSync(join(dir,'src','main.js'),'x'.repeat(300))
  mkdirSync(join(dir,'node_modules','dep'),{recursive:true});writeFileSync(join(dir,'node_modules','dep','big.bin'),Buffer.alloc(4000))
  mkdirSync(join(dir,'target'),{recursive:true});writeFileSync(join(dir,'target','out.bin'),Buffer.alloc(1500))
  const id=await call('add',{path:dir})
  const usage=await call('projectSize',{project:id})
  assert.equal(usage.bytes,300+4000+1500)
  assert.equal(usage.files,3)
  assert.equal(usage.truncated,false)
  assert.deepEqual(usage.top.map(x=>x.name),['node_modules','target','src'])
  assert.deepEqual(usage.cleanable.map(x=>x.path).sort(),['node_modules','target'])
  // 源码不会出现在可清理清单里。
  assert.equal(usage.cleanable.some(x=>x.path.startsWith('src')),false)
  // 统计不删东西。
  assert.equal(existsSync(join(dir,'node_modules','dep','big.bin')),true)
  assert.equal(existsSync(join(dir,'target','out.bin')),true)
  assert.equal(existsSync(join(dir,'src','main.js')),true)
  // 没登记的项目不给出统计。
  await assert.rejects(()=>call('projectSize',{project:999999}),/项目不存在/)
})

// 新建项目弹窗要把“会建在哪里”摆出来；磁盘占用面板只显示，不提供任何自动清理。
test('the new-project dialog shows the full target path, and says why a name cannot be used',async()=>{
  const {projectPathPreview}=await import('./public/app.js')
  const {setLangValue}=await import('./public/i18n.js')
  setLangValue('en')
  const root='C:\\Users\\me\\PharnessProjects'
  assert.deepEqual(projectPathPreview(root,''),{ok:true,text:root,empty:true})
  assert.equal(projectPathPreview(root,'我的 项目').text,root+'\\我的 项目')
  assert.equal(projectPathPreview(root+'\\','x').text,root+'\\x')
  for(const bad of ['a/b','a\\b','con','aux.txt','..','.','末尾.','带:冒号','x'.repeat(65)]){
    const p=projectPathPreview(root,bad)
    assert.equal(p.ok,false,bad+' 不能用')
    assert.match(p.text,/cannot be a folder/)
  }
  setLangValue('zh')
  assert.match(projectPathPreview(root,'a/b').text,/不能当文件夹/)
})

test('the disk-usage panel shows sources and cleanable items, escapes text, and never offers deletion',async()=>{
  const {projectUsageHtml}=await import('./public/app.js')
  const {setLangValue}=await import('./public/i18n.js')
  setLangValue('en')
  const html=projectUsageHtml({bytes:7100,files:3,truncated:true,
    top:[{name:'node_modules',bytes:5000,files:1},{name:'src',bytes:2100,files:2}],
    cleanable:[{path:'node_modules',bytes:5000,files:1,reason:'依赖目录'}]})
  assert.match(html,/6\.9 KB in 3 files/)
  assert.match(html,/node_modules/)
  assert.match(html,/Dependency folder/)
  assert.match(html,/data-role="truncated"/)
  assert.match(html,/Read-only/)
  // 面板里没有任何删除动作。
  assert.equal(/data-go="(delete|remove|clean|usageClean)/.test(html),false)
  // 名字是文本，不是标记。
  const evil=projectUsageHtml({bytes:1,files:1,top:[{name:'<img src=x onerror=alert(1)>',bytes:1,files:1}],cleanable:[]})
  assert.equal(evil.includes('<img'),false)
  assert.ok(evil.includes('&lt;img src=x onerror=alert(1)&gt;'))
  // 空清单如实显示为空。
  assert.match(projectUsageHtml({bytes:0,files:0,top:[],cleanable:[]}),/Nothing to show/)
  setLangValue('zh')
  assert.match(projectUsageHtml({bytes:0,files:0,top:[],cleanable:[]}),/没有可显示的内容/)
})

test('界面接线：目标路径预览与磁盘占用入口都在',async()=>{
  const app=readFileSync(new URL('./public/app.js',import.meta.url),'utf8')
  const i18n=readFileSync(new URL('./public/i18n.js',import.meta.url),'utf8')
  assert.ok(app.includes('data-role="target"'),'新建项目弹窗要有目标路径')
  assert.ok(app.includes('bindProjectTarget('),'输入名称时要实时更新目标路径')
  assert.ok(app.includes("op:'projectSize'"),'磁盘占用要走真实的 projectSize')
  const {sidebarHtml}=await import('./public/app.js')
  const current={id:7,name:'Sample',path:'sample'}
  const side=sidebarHtml({current,projects:[current],chats:[]},'projects','chat',[])
  assert.match(side,/data-go="projectUsage"/,'项目区要有磁盘占用入口')
  assert.doesNotMatch(side,/data-go="debate"/,'论证由对话发起')
  assert.ok(app.includes("case 'projectUsage':"),'入口要接到打开面板')
  for(const key of ['project.nameInvalid','usage.title','usage.total','usage.sources','usage.cleanable','usage.none','usage.truncated','usage.note','usage.close']){
    assert.equal(i18n.split("'"+key+"'").length-1,2,key+' 需要英文和中文各一条')
  }
})
