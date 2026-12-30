import {parseFrontmatter} from './skills.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import fs,{mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,symlinkSync,utimesSync,writeFileSync,existsSync,readdirSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {basename,dirname,join,resolve} from 'node:path'
import {createHash} from 'node:crypto'
import {syncBuiltinESMExports} from 'node:module'
import {
  localSkillSources,scanLocalSkills,importSkills,installSkillFiles,removeSkill
} from './skill-import.mjs'

const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())
const tmp=(t,prefix='skill-import-')=>{
 const dir=mkdtempSync(join(TMP_BASE,prefix))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return dir
}
const code=c=>err=>{assert.equal(err.code,c);return true}
const sha=buf=>createHash('sha256').update(buf).digest('hex')
const md=(name,description='desc')=>`---\nname: ${name}\ndescription: ${description}\n---\nbody\n`
const src=(root,id,label)=>{
 const dir=join(root,id)
 mkdirSync(dir,{recursive:true})
 return {id,label,dir}
}
function writeFiles(dir,files){
 mkdirSync(dir,{recursive:true})
 for(const [path,data] of Object.entries(files)){
  const full=join(dir,...path.split('/'))
  mkdirSync(dirname(full),{recursive:true})
  writeFileSync(full,data)
 }
}
function writeSkill(root,name,{description='desc',text,extra={}}={}){
 const dir=join(root,name)
 writeFiles(dir,{'SKILL.md':text===undefined?md(name,description):text,...extra})
 return dir
}
function touchTree(dir,date){
 for(const entry of readdirSync(dir,{withFileTypes:true})){
  const full=join(dir,entry.name)
  if(entry.isDirectory())touchTree(full,date)
  else utimesSync(full,date,date)
 }
}
function linkDir(target,link){
 mkdirSync(dirname(link),{recursive:true})
 symlinkSync(resolve(target),link,process.platform==='win32'?'junction':'dir')
}
const tempEntries=root=>readdirSync(root).filter(n=>n.startsWith('.tmp-')||n.startsWith('.bak-'))

test('localSkillSources lists only existing candidate directories with labels and paths',t=>{
 const home=tmp(t)
 const expected=[
  ['.claude/skills','Claude Code'],['.agents/skills','通用目录'],['.codex/skills','Codex'],
  ['.workbuddy/skills','WorkBuddy'],['.gemini/skills','Gemini'],
  ['.gemini/antigravity/skills','Antigravity'],['.config/opencode/skills','OpenCode'],
  ['.cursor/skills','Cursor'],['.qoder/skills','Qoder'],['.kimi/skills','Kimi'],
  ['.pi/agent/skills','Pi'],['.grok/skills','Grok'],['.codeium/windsurf/skills','Windsurf'],
  ['.hermes/skills','Hermes']
 ]
 for(const [rel] of expected)mkdirSync(join(home,rel),{recursive:true})
 writeFileSync(join(home,'.not-a-dir-skills'),'x')
 const out=localSkillSources({home,env:{}})
 assert.equal(out.length,expected.length)
 for(const [rel,label] of expected){
  const hit=out.find(s=>s.dir===join(home,rel))
  assert.ok(hit,rel)
  assert.equal(hit.label,label)
  assert.match(hit.id,/^[a-z0-9-]+$/)
 }
 assert.equal(new Set(out.map(s=>s.id)).size,out.length)

 const empty=tmp(t)
 mkdirSync(join(empty,'.codex/skills'),{recursive:true})
 mkdirSync(join(empty,'.claude'),{recursive:true})
 writeFileSync(join(empty,'.claude/skills'),'file')
 const only=localSkillSources({home:empty,env:{}})
 assert.equal(only.length,1)
 assert.deepEqual(only[0],{id:'codex',label:'Codex',dir:join(empty,'.codex/skills')})
})

test('scanLocalSkills merges names, variants, labels, sorts and sanitizes output',async t=>{
 const root=tmp(t),tag=basename(root)
 const a=src(root,'a','Claude Code'),b=src(root,'b','Codex'),c=src(root,'c','Gemini')
 const old=new Date('2020-01-02T03:04:05Z'),newer=new Date('2025-06-07T08:09:10Z')
 const mdAlpha=md('Alpha','first')
 const run='#!/bin/sh\necho hi\n'
 writeSkill(a.dir,'Alpha',{text:mdAlpha,extra:{'run.sh':run,'tool.exe':Buffer.from('MZ')}})
 const alphaDirA=join(a.dir,'Alpha')
 touchTree(alphaDirA,old)
 writeSkill(b.dir,'alpha',{description:'second',extra:{'notes.txt':'note'}})
 const alphaDirB=join(b.dir,'alpha')
 touchTree(alphaDirB,newer)
 writeSkill(c.dir,'alpha',{text:mdAlpha})
 touchTree(join(c.dir,'alpha'),old)
 writeSkill(b.dir,'Beta',{description:'beta'})
 touchTree(join(b.dir,'Beta'),newer)

 const result=await scanLocalSkills({sources:[a,b,c],installed:['ALPHA'],signal:new AbortController().signal})
 assert.deepEqual(result.sources,[
  {id:'a',label:'Claude Code',count:1},
  {id:'b',label:'Codex',count:2},
  {id:'c',label:'Gemini',count:1}
 ])
 assert.equal(result.total,2)
 assert.deepEqual(result.skills.map(s=>s.name),['Alpha','Beta'])
 const alpha=result.skills.find(s=>s.name==='Alpha')
 assert.equal(alpha.description,'first')
 assert.equal(alpha.installed,true)
 assert.equal(alpha.hasScripts,true)
 assert.equal(alpha.variants.length,2)
 assert.equal(alpha.variants[0].label,'Codex')
 assert.equal(alpha.variants[0].source,'b')
 assert.equal(alpha.variants[0].hasScripts,false)
 assert.equal(alpha.variants[0].files,2)
 assert.equal(alpha.variants[1].label,'Claude Code')
 assert.deepEqual(alpha.variants[1].also,['Gemini'])
 assert.equal(alpha.variants[1].hasScripts,true)
 assert.equal(alpha.variants[1].files,2)
 assert.equal(alpha.variants[1].hash,sha(Buffer.from(mdAlpha)))
 assert.ok(alpha.variants[0].updated>alpha.variants[1].updated)
 assert.match(alpha.variants[0].id,/^[0-9a-f]{64}$/)
 assert.notEqual(alpha.variants[0].id,alpha.variants[1].id)
 assert.equal(result.skills.find(s=>s.name==='Beta').installed,false)
 assert.deepEqual(result.skills.find(s=>s.name==='Beta').variants[0].also,[])

 const again=await scanLocalSkills({sources:[a,b,c],installed:['alpha']})
 const againAlpha=again.skills.find(s=>s.name==='Alpha')
 assert.deepEqual(againAlpha.variants.map(v=>v.id),alpha.variants.map(v=>v.id))
 assert.equal(againAlpha.installed,true)
 const json=JSON.stringify(result)
 assert.ok(!json.includes(tag),'absolute temp path leaked')
 assert.ok(!json.includes(root),'absolute source path leaked')
 assert.ok(!json.includes(join(root,'b')),'absolute source dir leaked')
})

test('scanLocalSkills reports invalid entries and skips symlinks inside skill directories',async t=>{
 const root=tmp(t),s=src(root,'s','Test')
 writeSkill(s.dir,'Bad Name')
 mkdirSync(join(s.dir,'no-md'))
 mkdirSync(join(s.dir,'bad-utf8'))
 writeFileSync(join(s.dir,'bad-utf8','SKILL.md'),Buffer.from([0xff,0xfe,0xfd]))
 mkdirSync(join(s.dir,'too-big'))
 writeFileSync(join(s.dir,'too-big','SKILL.md'),Buffer.alloc(80001,'a'))
 const outside=join(root,'outside')
 writeFiles(outside,{'secret.txt':'secret'})
 const hasLink=writeSkill(s.dir,'has-link')
 linkDir(outside,join(hasLink,'linked'))
 writeFileSync(join(s.dir,'loose.txt'),'ignored')
 const clean=writeSkill(s.dir,'clean')
 writeFileSync(join(s.dir,'clean','run.py'),'print(1)\n')

 const result=await scanLocalSkills({sources:[s]})
 assert.equal(result.total,2)
 const reasons=Object.fromEntries(result.skipped.map(e=>[e.name,e.reason]))
 assert.equal(reasons['Bad Name'],'bad_name')
 assert.equal(reasons['no-md'],'missing_skill_md')
 assert.equal(reasons['bad-utf8'],'invalid_utf8')
 assert.equal(reasons['too-big'],'skill_md_too_large')
 assert.equal(result.skipped.find(e=>e.name==='has-link').reason,'symlink')
 const linked=result.skills.find(k=>k.name==='has-link')
 assert.equal(linked.variants[0].files,1)
 const cleanSkill=result.skills.find(k=>k.name==='clean')
 assert.equal(cleanSkill.hasScripts,true)
 assert.equal(cleanSkill.variants[0].files,2)
 for(const entry of result.skipped)assert.equal(entry.source,'s')
})

test('scanLocalSkills 解析共用同一目录的联接（包括多层）',async t=>{
 const root=tmp(t),s=src(root,'s','Test')
 const real=writeSkill(join(root,'real'),'stored')
 writeSkill(s.dir,'normal')
 linkDir(real,join(s.dir,'linked'))
 linkDir(join(s.dir,'linked'),join(s.dir,'twice'))
 const result=await scanLocalSkills({sources:[s]})
 assert.deepEqual(result.skills.map(k=>k.name),['linked','normal','twice'])
 assert.equal(result.sources[0].count,3)
 assert.equal(result.skills[0].variants[0].files,1)
})

test('scanLocalSkills yields through many skills and honors abort signal',async t=>{
 const root=tmp(t),s=src(root,'s','Bulk')
 for(let i=0;i<55;i++)writeSkill(s.dir,`skill-${String(i).padStart(2,'0')}`)
 const result=await scanLocalSkills({sources:[s]})
 assert.equal(result.total,55)
 const controller=new AbortController()
 controller.abort()
 await assert.rejects(scanLocalSkills({sources:[s],signal:controller.signal}),code('aborted'))
})

test('installSkillFiles writes atomically, records skipped executables and never executes scripts',async t=>{
 const root=tmp(t),dest=join(root,'nested','skills')
 const files=[
  {path:'SKILL.md',data:Buffer.from(md('alpha'))},
  {path:'scripts/run.sh',data:Buffer.from('#!/bin/sh\ntouch should-not-run\n')},
  {path:'bin/tool.exe',data:Buffer.from('MZ')},
  {path:'bin/lib.dll',data:Buffer.from('MZ')},
  {path:'bin/start.lnk',data:Buffer.from('L')},
  {path:'bin/go.cmd',data:Buffer.from('echo')},
  {path:'data.txt',data:Buffer.from('ok')}
 ]
 const source={kind:'local',label:'Claude Code',slug:'claude',owner:'me',version:'1.0'}
 const out=await installSkillFiles({destRoot:dest,name:'alpha',files,source})
 assert.deepEqual(out,{name:'alpha',files:3,skipped:[
  {path:'bin/tool.exe',reason:'executable'},
  {path:'bin/lib.dll',reason:'executable'},
  {path:'bin/start.lnk',reason:'executable'},
  {path:'bin/go.cmd',reason:'executable'}
 ]})
 const dir=join(dest,'alpha')
 assert.equal(readFileSync(join(dir,'SKILL.md'),'utf8'),md('alpha'))
 assert.equal(readFileSync(join(dir,'scripts','run.sh'),'utf8'),'#!/bin/sh\ntouch should-not-run\n')
 assert.equal(readFileSync(join(dir,'data.txt'),'utf8'),'ok')
 assert.equal(existsSync(join(dir,'bin','tool.exe')),false)
 assert.equal(existsSync(join(dir,'should-not-run')),false)
 assert.equal(existsSync(join(dir,'scripts','should-not-run')),false)
 const marker=JSON.parse(readFileSync(join(dir,'.pharness-source.json'),'utf8'))
 assert.equal(marker.managedBy,'pharness')
 assert.equal(marker.module,'skill-import')
 assert.equal(marker.name,'alpha')
 assert.deepEqual(marker.source,source)
 assert.deepEqual(tempEntries(dest),[])
})

test('installSkillFiles rejects unsafe names and paths and case-folded duplicates',async t=>{
 const dest=tmp(t)
 const good={path:'SKILL.md',data:Buffer.from(md('x'))}
 for(const name of ['','.abc','abc.','a b','CON','con.txt','NUL','COM1','LPT9','a/b','a\\b','x'.repeat(65),'a:b']){
  await assert.rejects(installSkillFiles({destRoot:dest,name,files:[good],source:{kind:'k'}}),code('bad_name'),name)
 }
 const badPaths=[
  '../x.txt','/abs.txt','C:/x.txt','a\\b.txt','a:b.txt','a//b.txt','a/./b.txt',
  '.hidden','dir/.dot','CON','dir/CON.txt','trail.','dir/ ','a/\x01b'
 ]
 for(const path of badPaths){
  const files=[good,{path,data:Buffer.from('x')}]
  await assert.rejects(installSkillFiles({destRoot:dest,name:'x',files,source:{kind:'k'}}),e=>{
   assert.ok(['bad_path','bad_name'].includes(e.code),`${path}: ${e.code}`)
   return true
  },path)
 }
 await assert.rejects(installSkillFiles({destRoot:dest,name:'x',files:[good,{path:'A.txt',data:Buffer.from('1')},{path:'a.txt',data:Buffer.from('2')}],source:{kind:'k'}}),code('path_collision'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'x',files:[good,{path:'dir/x.txt',data:Buffer.from('1')},{path:'DIR/y.txt',data:Buffer.from('2')}],source:{kind:'k'}}),code('path_collision'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'x',files:[good,{path:'a',data:Buffer.from('1')},{path:'a/b',data:Buffer.from('2')}],source:{kind:'k'}}),code('path_collision'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'x',files:[good,{path:'a.txt',data:Buffer.from('1')},{path:'a.txt',data:Buffer.from('2')}],source:{kind:'k'}}),code('path_collision'))
 assert.equal(existsSync(join(dest,'x')),false)
})

test('installSkillFiles enforces file count, size and SKILL.md limits',async t=>{
 const dest=tmp(t)
 const good={path:'SKILL.md',data:Buffer.from(md('x'))}
 const one=Buffer.alloc(2*1024*1024,1)
 const many=[good]
 for(let i=0;i<1000;i++)many.push({path:`f${i}.txt`,data:Buffer.from('x')})
 await assert.rejects(installSkillFiles({destRoot:dest,name:'many',files:many,source:{kind:'k'}}),code('too_many_files'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'large',files:[good,{path:'big.bin',data:Buffer.alloc(2*1024*1024+1,1)}],source:{kind:'k'}}),code('file_too_large'))
 const total=[good]
 for(let i=0;i<10;i++)total.push({path:`f${i}.bin`,data:one})
 await assert.rejects(installSkillFiles({destRoot:dest,name:'total',files:total,source:{kind:'k'}}),code('total_too_large'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'md',files:[{path:'SKILL.md',data:Buffer.alloc(80001,'a')}],source:{kind:'k'}}),code('skill_md_too_large'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'utf8',files:[{path:'SKILL.md',data:Buffer.from([0xc3,0x28])}],source:{kind:'k'}}),code('invalid_utf8'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'nmd',files:[{path:'data.txt',data:Buffer.from('x')}],source:{kind:'k'}}),code('missing_skill_md'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'nestedmd',files:[{path:'sub/SKILL.md',data:Buffer.from(md('x'))}],source:{kind:'k'}}),code('missing_skill_md'))
 assert.deepEqual(tempEntries(dest),[])
})

test('installSkillFiles handles case-insensitive exists, overwrite replacement and links',async t=>{
 const root=tmp(t),dest=join(root,'dest')
 mkdirSync(dest)
 const source={kind:'k'}
 const old=await installSkillFiles({destRoot:dest,name:'Alpha',files:[{path:'SKILL.md',data:Buffer.from(md('old'))}],source})
 assert.equal(old.files,1)
 await assert.rejects(installSkillFiles({destRoot:dest,name:'alpha',files:[{path:'SKILL.md',data:Buffer.from(md('new'))}],source}),code('exists'))
 assert.equal(readFileSync(join(dest,'Alpha','SKILL.md'),'utf8'),md('old'))
 const replaced=await installSkillFiles({destRoot:dest,name:'alpha',overwrite:true,files:[{path:'SKILL.md',data:Buffer.from(md('new'))},{path:'x.txt',data:Buffer.from('x')}],source})
 assert.equal(replaced.files,2)
 assert.deepEqual(readdirSync(dest),['alpha'])
 assert.equal(readFileSync(join(dest,'alpha','SKILL.md'),'utf8'),md('new'))
 assert.deepEqual(tempEntries(dest),[])

 const outside=join(root,'outside')
 writeSkill(outside,'keep')
 linkDir(outside,join(dest,'linked'))
 await assert.rejects(installSkillFiles({destRoot:dest,name:'linked',overwrite:true,files:[{path:'SKILL.md',data:Buffer.from(md('x'))}],source}),code('link'))
 assert.equal(existsSync(join(outside,'keep','SKILL.md')),true)

 const linkRoot=join(root,'link-root')
 linkDir(outside,linkRoot)
 await assert.rejects(installSkillFiles({destRoot:linkRoot,name:'new',files:[{path:'SKILL.md',data:Buffer.from(md('x'))}],source}),code('link'))
 assert.equal(existsSync(join(outside,'new')),false)

 const fileTarget=join(dest,'plain')
 writeFileSync(fileTarget,'file')
 await assert.rejects(installSkillFiles({destRoot:dest,name:'plain',overwrite:true,files:[{path:'SKILL.md',data:Buffer.from(md('x'))}],source}),code('not_directory'))
})

test('installSkillFiles restores the old directory when overwrite fails after backup',async t=>{
 const root=tmp(t),dest=join(root,'dest')
 mkdirSync(dest)
 const source={kind:'k'}
 await installSkillFiles({destRoot:dest,name:'alpha',files:[{path:'SKILL.md',data:Buffer.from(md('old'))},{path:'old.txt',data:Buffer.from('old')}],source})
 const original=fs.promises.rename
 let injected=false
 fs.promises.rename=async(from,to)=>{
  if(!injected&&basename(from).startsWith('.tmp-')&&to===join(dest,'alpha')){
   injected=true
   throw Object.assign(Error('boom'),{code:'boom'})
  }
  return original(from,to)
 }
 syncBuiltinESMExports()
 try{
  await assert.rejects(installSkillFiles({
   destRoot:dest,name:'alpha',overwrite:true,source,
   files:[{path:'SKILL.md',data:Buffer.from(md('new'))},{path:'new.txt',data:Buffer.from('new')}]
  }),code('write_failed'))
 }finally{
  fs.promises.rename=original
  syncBuiltinESMExports()
 }
 assert.equal(injected,true)
 assert.equal(readFileSync(join(dest,'alpha','SKILL.md'),'utf8'),md('old'))
 assert.equal(readFileSync(join(dest,'alpha','old.txt'),'utf8'),'old')
 assert.equal(existsSync(join(dest,'alpha','new.txt')),false)
 assert.deepEqual(tempEntries(dest),[])
})

test('importSkills rescans variant ids, isolates failures and writes local source metadata',async t=>{
 const root=tmp(t),home=join(root,'home'),dest=join(root,'dest')
 mkdirSync(join(home,'.claude','skills'),{recursive:true})
 mkdirSync(join(home,'.codex','skills'),{recursive:true})
 const sources=localSkillSources({home,env:{}})
 const claude=sources.find(s=>s.id==='claude'),codex=sources.find(s=>s.id==='codex')
 writeSkill(claude.dir,'alpha',{description:'from claude',extra:{'scripts/run.sh':'#!/bin/sh\necho hi\n','tool.exe':'MZ'}})
 writeSkill(codex.dir,'Beta',{description:'from codex',extra:{'note.txt':'note'}})
 mkdirSync(dest,{recursive:true})
 mkdirSync(join(dest,'alpha'))
 writeFileSync(join(dest,'alpha','keep.txt'),'unmanaged')
 const scan=await scanLocalSkills({sources,installed:[]})
 const alpha=scan.skills.find(s=>s.name==='alpha').variants[0]
 const beta=scan.skills.find(s=>s.name==='Beta').variants[0]
 const out=await importSkills({
  sources,destRoot:dest,
  picks:[
   {name:'alpha',variant:alpha.id,path:'/etc/passwd'},
   {name:'Beta',variant:beta.id},
   {name:'missing',variant:'nope'},
   {name:'Beta',variant:alpha.id},
   {name:'../evil',variant:beta.id}
  ]
 })
 assert.deepEqual(out.imported,['Beta'])
 assert.deepEqual(out.skipped,[
  {name:'alpha',reason:'exists'},
  {name:'missing',reason:'not_found'},
  {name:'Beta',reason:'not_found'},
  {name:'../evil',reason:'bad_name'}
 ])
 const installedBeta=join(dest,'Beta')
 assert.equal(readFileSync(join(installedBeta,'SKILL.md'),'utf8'),md('Beta','from codex'))
 assert.equal(readFileSync(join(installedBeta,'note.txt'),'utf8'),'note')
 const marker=JSON.parse(readFileSync(join(installedBeta,'.pharness-source.json'),'utf8'))
 assert.deepEqual(marker.source,{kind:'local',label:'Codex',slug:'codex',owner:'',version:''})

 assert.deepEqual((await importSkills({sources,destRoot:dest,overwrite:true,picks:[{name:'alpha',variant:alpha.id}]})).skipped,[{name:'alpha',reason:'not_managed'}],'用户自己写的不覆盖')
 writeFileSync(join(dest,'alpha','.pharness-source.json'),'{}')
 const overwrite=await importSkills({sources,destRoot:dest,overwrite:true,picks:[{name:'alpha',variant:alpha.id}]})
 assert.deepEqual(overwrite,{imported:['alpha'],skipped:[],partial:[]})
 assert.equal(existsSync(join(dest,'alpha','keep.txt')),false)
 assert.equal(readFileSync(join(dest,'alpha','SKILL.md'),'utf8'),md('alpha','from claude'))
 assert.equal(readFileSync(join(dest,'alpha','scripts','run.sh'),'utf8'),'#!/bin/sh\necho hi\n')
 assert.equal(existsSync(join(dest,'alpha','tool.exe')),false)
})

test('removeSkill only deletes directories carrying the module marker',async t=>{
 const root=tmp(t),dest=join(root,'dest')
 mkdirSync(dest)
 const source={kind:'k'}
 await installSkillFiles({destRoot:dest,name:'Alpha',files:[{path:'SKILL.md',data:Buffer.from(md('a'))}],source})
 mkdirSync(join(dest,'manual'))
 writeFileSync(join(dest,'manual','SKILL.md'),md('manual'))
 await assert.rejects(removeSkill({destRoot:dest,name:'manual'}),code('not_managed'))
 assert.equal(existsSync(join(dest,'manual','SKILL.md')),true)

 const dir=join(dest,'marked-link')
 mkdirSync(dir)
 const outside=join(root,'outside')
 mkdirSync(outside)
 linkDir(outside,join(dir,'.pharness-source.json'))
 await assert.rejects(removeSkill({destRoot:dest,name:'marked-link'}),code('not_managed'))
 assert.equal(existsSync(dir),true)

 await assert.rejects(removeSkill({destRoot:dest,name:'missing'}),code('not_managed'))
 await assert.rejects(removeSkill({destRoot:dest,name:'../Alpha'}),code('bad_name'))
 const removed=await removeSkill({destRoot:dest,name:'alpha'})
 assert.equal(removed.name,'Alpha')
 assert.equal(existsSync(join(dest,'Alpha')),false)
 await assert.rejects(removeSkill({destRoot:dest,name:'Alpha'}),code('not_managed'))
})

test('说明的各种写法都读得出来：多行折叠、直接折行、Windows 换行且说明在最后一行',()=>{
 const d=text=>parseFrontmatter(text).description
 assert.equal(d('---\nname: a\ndescription: >-\n  第一行\n  second line\nlicense: MIT\n---\nbody'),'第一行 second line')
 assert.equal(d('---\nname: a\ndescription: |\n  one\n\n  two: x\n---\nbody'),'one two: x')
 assert.equal(d('---\nname: a\ndescription: one\n  two\n---\nbody'),'one two')
 assert.equal(d('---\r\nname: a\r\ndescription: "引号里: 的说明"\r\n---\r\nbody'),'引号里: 的说明')
 assert.equal(d('---\nname: a\nmetadata:\n  description: 不是这个\n---\nbody'),'')
})

test('过大的附件略过，说明照样导入；用户自己写的同名 Skill 不会被覆盖',async t=>{
 const root=tmp(t),src=join(root,'tool','deck'),dest=join(root,'dest');mkdirSync(src,{recursive:true})
 writeFileSync(join(src,'SKILL.md'),'---\nname: deck\ndescription: d\n---\nx');writeFileSync(join(src,'demo.mp4'),Buffer.alloc(2*1024*1024+1))
 const sources=[{id:'tool',label:'Tool',dir:join(root,'tool')}],scan=await scanLocalSkills({sources})
 const picks=[{name:'deck',variant:scan.skills[0].variants[0].id}]
 assert.deepEqual(await importSkills({picks,sources,destRoot:dest}),{imported:['deck'],skipped:[],partial:['deck']})
 assert.ok(existsSync(join(dest,'deck','SKILL.md')));assert.ok(!existsSync(join(dest,'deck','demo.mp4')))
 rmSync(join(dest,'deck'),{recursive:true});mkdirSync(join(dest,'deck'));writeFileSync(join(dest,'deck','SKILL.md'),'mine')
 assert.deepEqual((await importSkills({picks,sources,destRoot:dest,overwrite:true})).skipped.map(x=>x.reason),['not_managed'])
 assert.equal(readFileSync(join(dest,'deck','SKILL.md'),'utf8'),'mine')
})
