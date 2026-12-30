import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'
import {BUILTIN_SKILLS,listSkills,readSkill,readSkillFile,searchSkills,skillFiles,userSkillDir} from './skills.mjs'

const md=(name,body='body',description='does '+name)=>'---\nname: '+name+'\ndescription: '+description+'\n---\n'+body+'\n'
function put(dir,files){for(const [p,v] of Object.entries(files)){const f=join(dir,p);mkdirSync(join(f,'..'),{recursive:true});writeFileSync(f,v)}}
async function app(t,options={}){
 const root=mkdtempSync(join(tmpdir(),'ph-hub-')),home=join(root,'home'),tool=join(root,'tool')
 mkdirSync(home);mkdirSync(tool)
 const prev=process.env.PHARNESS_SKILL_DIRS;process.env.PHARNESS_SKILL_DIRS=join(root,'extra')
 const api=service(undefined,join(root,'t.sqlite'),{botAuto:false,secrets:memoryBox(),members:()=>({}),noFetch:true,searchProvider:null,memoryRoot:join(root,'memory'),modelProbe:false,
  skillHome:home,skillSources:[{id:'tool',label:'Tool',dir:tool}],...options})
 t.after(async()=>{await api.close();if(prev===undefined)delete process.env.PHARNESS_SKILL_DIRS;else process.env.PHARNESS_SKILL_DIRS=prev;rmSync(root,{recursive:true,force:true})})
 return {c:(op,a={})=>api.handle({op,...a}),root,home,tool,mine:userSkillDir(home)}
}
const active=v=>v.active.find.bind(v.active)

test('自带的 Skill 每个都能读，名称与文件夹一致，说明写清用途',()=>{
 const list=listSkills([BUILTIN_SKILLS]),dirs=readdirSync(BUILTIN_SKILLS)
 assert.ok(list.length>=10)
 assert.deepEqual(list.map(s=>s.name).sort(),dirs.sort())
 for(const s of list){assert.ok(s.description.length>20,s.name);assert.ok(readSkill([BUILTIN_SKILLS],s.name).body.length>100,s.name)}
})

test('按需搜索 Skill；附带文档只能读本 Skill 里列出的',t=>{
 const root=mkdtempSync(join(tmpdir(),'ph-sk-'));t.after(()=>rmSync(root,{recursive:true,force:true}))
 put(root,{'slides/SKILL.md':md('slides','x','make a slide deck 做 PPT'),'slides/references/a.md':'doc A','slides/run.py':'print(1)','other/SKILL.md':md('other'),'secret.txt':'no'})
 const list=listSkills([root])
 assert.equal(searchSkills(list,'做 PPT').items[0].name,'slides')
 assert.equal(searchSkills(list,'zzzz').items.length,0)
 const s=readSkill([root],'slides')
 assert.ok(skillFiles(s).includes('references/a.md'))
 assert.equal(readSkillFile(s,'references/a.md').text,'doc A')
 for(const bad of ['../secret.txt','../other/SKILL.md','C:/Windows/win.ini','/etc/passwd','references/../../secret.txt'])assert.throws(()=>readSkillFile(s,bad),undefined,bad)
})

test('扫描、一键导入、来源标记与删除：只动自己的副本，自带的删不掉',async t=>{
 const f=await app(t)
 put(f.tool,{'deck/SKILL.md':md('deck'),'deck/scripts/run.py':'1','memo/SKILL.md':md('memo')})
 const scan=await f.c('skillsLocal')
 assert.deepEqual(scan.skills.map(s=>[s.name,s.installed]).sort(),[['deck',false],['memo',false]])
 const r=await f.c('skillsImport',{picks:scan.skills.map(s=>({name:s.name,variant:s.variants[0].id}))})
 assert.deepEqual(r.imported.sort(),['deck','memo'])
 const deck=active(r.view)(s=>s.name==='deck'),own=active(r.view)(s=>s.name==='bug-fix')
 assert.equal(deck.origin.kind,'local');assert.equal(deck.removable,true)
 assert.equal(own.origin.kind,'builtin');assert.equal(own.removable,false)
 assert.ok((await f.c('skillsLocal')).skills.every(s=>s.installed))
 const after=await f.c('skillRemove',{name:'deck'})
 assert.ok(!active(after)(s=>s.name==='deck'))
 assert.ok(existsSync(join(f.tool,'deck','SKILL.md')),'原工具的文件还在')
 await assert.rejects(f.c('skillRemove',{name:'bug-fix'}))
 assert.ok(existsSync(join(BUILTIN_SKILLS,'bug-fix','SKILL.md')))
 await assert.rejects(f.c('skillsImport',{picks:[]}),/请先选择/)
})

test('在线安装：检测通过直接装；有疑虑或同名先问；出错给看得懂的原因',async t=>{
 let status='safe',fail=''
 const file=(path,text)=>({path,data:Buffer.from(text)})
 const f=await app(t,{skillCatalog:{
  search:async q=>{if(fail)throw Object.assign(Error('x'),{code:fail});return {items:[{source:q.source,slug:'deck',owner:'o',name:'Deck'}],total:1,page:1}},
  categories:async()=>[],
  download:async()=>{if(fail)throw Object.assign(Error('x'),{code:fail});return {name:'deck',version:'1.0.0',files:[file('SKILL.md',md('deck','v-'+status))],skipped:[],security:{status,text:''}}}}})
 const ask={source:'skillhub',slug:'deck',owner:'o'}
 assert.equal((await f.c('skillSearch',{source:'skillhub',query:'d'})).items.length,1)
 const r=await f.c('skillInstall',ask)
 assert.equal(r.installed,'deck')
 assert.equal(active(r.view)(s=>s.name==='deck').origin.kind,'online')
 status='warn'
 const need=await f.c('skillInstall',ask)
 assert.equal(need.needsConfirm,true);assert.equal(need.exists,true);assert.equal(need.security.status,'warn')
 assert.match(readFileSync(join(f.mine,'deck','SKILL.md'),'utf8'),/v-safe/,'没点头之前不写入')
 await f.c('skillInstall',{...ask,confirm:true})
 assert.match(readFileSync(join(f.mine,'deck','SKILL.md'),'utf8'),/v-warn/)
 for(const code of ['catalog_timeout','catalog_offline','anything']){fail=code;await assert.rejects(f.c('skillSearch',{source:'skillhub',query:'d'}),e=>/[\u4e00-\u9fff]/.test(e.message))}
})
