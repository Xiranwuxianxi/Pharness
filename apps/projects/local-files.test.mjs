import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {basename, join, sep} from 'node:path'
import {test} from 'node:test'
import {COPY_MAX, createDropBox, createLocalFiles, createLocalFilesTool} from './local-files.mjs'

async function fixture(t, options={}) {
 const tmp=await mkdtemp(join(tmpdir(),'ph-local-files-'))
 t.after(()=>rm(tmp,{recursive:true,force:true}))
 const root=await realpath(tmp)
 const files=createLocalFiles({home:root,drives:[root],allow:[root],...options})
 const file=async (rel,body='sample')=>{
  const parts=rel.split('/'), path=join(root,...parts)
  await mkdir(join(root,...parts.slice(0,-1)),{recursive:true})
  await writeFile(path,body)
  return path
 }
 return {root,files,file}
}

async function linkDirectory(t,target,path) {
 try {
  await symlink(target,path,process.platform==='win32'?'junction':'dir')
  return true
 } catch (e) {
  if (!['EPERM','EACCES','ENOSYS','ENOTSUP','EOPNOTSUPP','UNKNOWN'].includes(e.code)) throw e
  t.skip(`Directory links unavailable (${e.code})`)
  return false
 }
}

async function fingerprint(file) {
 const {size,mtimeMs}=await stat(file)
 return {size,modified:Math.floor(mtimeMs)}
}

test('resolvePath rejects relative paths, UNC, missing files and paths beyond roots',async t=>{
 const {root,files,file}=await fixture(t)
 const inside=await file('attached/report.txt'), outside=await file('attached-other/report.txt')
 assert.equal(await files.resolvePath(inside,[join(root,'attached')+sep]),inside)
 await assert.rejects(files.resolvePath('attached/report.txt'),{code:'bad_path'})
 for (const path of ['\\\\server.invalid\\share\\report.txt','//server.invalid/share/report.txt']) {
  await assert.rejects(files.resolvePath(path),{code:'bad_path'})
 }
 await assert.rejects(files.resolvePath(join(root,'missing.txt')),{code:'not_found'})
 await assert.rejects(files.resolvePath(outside,[join(root,'attached')]),{code:'not_attached'})
 await assert.rejects(files.resolvePath(outside,[inside]),{code:'not_attached'})
})

test('privacy checks cover sensitive files, AppData and allow/deny directories',async t=>{
 const {root,file}=await fixture(t)
 const privateArea=join(root,'AppData'), denied=join(privateArea,'blocked'), allowed=join(denied,'allowed')
 const blockedFile=await file('AppData/blocked/plain.txt')
 const sharedFile=await file('AppData/blocked/allowed/plain.txt')
 const shared=createLocalFiles({home:root,drives:[root],allow:[root,allowed],deny:[denied]})
 const ordinary=createLocalFiles({home:root,drives:[root],allow:[root],deny:[denied]})
 await assert.rejects(ordinary.resolvePath(sharedFile),{code:'sensitive'})
 await assert.rejects(shared.resolvePath(blockedFile),{code:'sensitive'})
 assert.equal(await shared.resolvePath(sharedFile),sharedFile)
 for (const name of ['.env','id_rsa','.ssh/config']) {
  const path=await file(`AppData/blocked/allowed/${name}`)
  await assert.rejects(shared.resolvePath(path),{code:'sensitive'},name)
 }
 assert.deepEqual((await shared.list(allowed)).rows.map(r=>r.path),[sharedFile])
 assert.deepEqual((await shared.find({path:allowed,query:'plain'})).rows.map(r=>r.path),[sharedFile])
})

test('allow takes precedence during a directory walk as well as direct reads',async t=>{
 const {root,file}=await fixture(t)
 const shared=await file('area/shared/unique.txt')
 await file('area/blocked/unique.txt')
 const area=join(root,'area'), allowed=join(area,'shared'), denied=join(area,'blocked')
 const files=createLocalFiles({home:root,drives:[root],allow:[root,allowed],deny:[allowed,denied]})
 assert.equal(await files.resolvePath(shared),shared)
 assert.deepEqual((await files.find({path:allowed,query:'unique'})).rows.map(r=>r.path),[shared])
 assert.deepEqual((await files.find({query:'unique'},[area])).rows.map(r=>r.path),[shared])
})

test('resolvePath and locate reject directory links crossing scope or privacy boundaries',async t=>{
 const {root,files,file}=await fixture(t)
 const original=await file('outside/data.txt'), privateFile=await file('.ssh/note.txt')
 const attached=join(root,'attached'), alias=join(attached,'alias'), privateAlias=join(attached,'private-alias')
 await mkdir(attached)
 if (!await linkDirectory(t,join(root,'outside'),alias) || !await linkDirectory(t,join(root,'.ssh'),privateAlias)) return
 await assert.rejects(files.resolvePath(join(alias,'data.txt'),[attached]),{code:'not_attached'})
 await assert.rejects(files.resolvePath(join(privateAlias,basename(privateFile))),{code:'sensitive'})
 assert.deepEqual((await files.list(attached)).rows,[])
 assert.equal(await files.locate({name:'private-alias',dir:true,children:[{path:'note.txt',...await fingerprint(privateFile)}]},{near:[attached]}),null)
 assert.equal(await files.locate({name:'attached',dir:true,children:[{path:'alias/data.txt',...await fingerprint(original)}]},{near:[root]}),null)
})

test('find normalizes punctuation and case, then ranks exact and prefix matches',async t=>{
 const {files,file}=await fixture(t)
 const reordered=await file('budget-annual-archive.txt')
 const prefix=await file('annual_budget_draft.txt')
 const exact=await file('nested/Annual Budget.TXT')
 await file('annual.txt')
 await file('annual budget folder/outline.md')
 const result=await files.find({query:'Annual BUDGET',kind:'file'})
 assert.deepEqual(result.rows.map(r=>r.path),[exact,prefix,reordered])
 assert.equal(result.complete,true)
 assert.equal(result.total,3)
 assert.deepEqual((await files.find({query:'budget annual',kind:'folder'})).rows.map(r=>basename(r.path)),['annual budget folder'])
 assert.equal((await files.find({query:'Annual budget',kind:'file',limit:1})).rows.length,1)
})

test('list shows folders first and sorts numeric names while filtering private entries',async t=>{
 const {root,files,file}=await fixture(t)
 await file('folder/notes.txt')
 await file('note10.txt')
 const note=await file('note2.txt')
 await file('.env')
 const listed=await files.list(root)
 assert.equal(listed.path,root)
 assert.equal(listed.total,3)
 assert.deepEqual(listed.rows.map(r=>[basename(r.path),r.dir]),[['folder',true],['note2.txt',false],['note10.txt',false]])
 await assert.rejects(files.list(note),{code:'not_folder'})
})

test('search returns case-insensitive matches with line numbers and skips binary data',async t=>{
 const {root,files,file}=await fixture(t)
 const match=await file('nested/record.txt','header\n  A Needle here  \nmore')
 await file('other.txt','other')
 await file('binary.bin',Buffer.from([0,1,2]))
 await file('.env','needle')
 const result=await files.search({path:root,query:'NEEDLE'},[root])
 assert.deepEqual(result,{rows:[{path:match,line:2,text:'A Needle here'}],files:3,skipped:0,complete:true})
 assert.deepEqual((await files.search({path:match,query:'needle'})).rows,result.rows)
})

test('tree reports file and folder entries and flags the listing limit',async t=>{
 const {root,files,file}=await fixture(t)
 const note=await file('chapter/note.txt')
 await file('top.txt')
 await file('.ssh/config')
 const full=await files.tree(root)
 assert.equal(full.path,root)
 assert.equal(full.dir,true)
 assert.equal(full.files,2)
 assert.deepEqual(full.rows,['chapter/','chapter/note.txt','top.txt'])
 assert.equal(full.more,false)
 const cut=await files.tree(root,{max:1})
 assert.equal(cut.files,2)
 assert.equal(cut.rows.length,1)
 assert.equal(cut.more,true)
 assert.deepEqual(await files.tree(note),{path:note,dir:false,files:1,rows:['note.txt'],more:false})
})

test('locate matches name, byte size and modification time, with null for mismatches',async t=>{
 const {root,files,file}=await fixture(t)
 const duplicate=await file('report.txt','stale'), original=await file('nested/report.txt','fresh')
 await utimes(duplicate,1700000000,1700000000)
 await utimes(original,1700000010,1700000010)
 const item={name:'REPORT.TXT',...await fingerprint(original)}
 assert.equal(await files.locate(item,{near:[root]}),original)
 assert.equal(await files.locate({...item,size:item.size+1}),null)
 assert.equal(await files.locate({...item,modified:item.modified+10000}),null)
 assert.equal(await files.locate({...item,name:'missing.txt'}),null)
})

test('locate validates folder children and rejects parent and absolute paths',async t=>{
 const {root,files,file}=await fixture(t)
 const original=await file('bundle/nested/note.txt'), neighbor=await file('side.txt')
 await file('bundle/side.txt')
 if (process.platform!=='win32') await file('bundle/C:\\side.txt')
 const item={name:'bundle',dir:true}
 const child={path:'nested/note.txt',...await fingerprint(original)}
 assert.equal(await files.locate({...item,children:[child]}),join(root,'bundle'))
 assert.equal(await files.locate({...item,children:[{...child,size:child.size+1}]}),null)
 for (const path of ['../side.txt','..\\side.txt',original,'/side.txt','C:\\side.txt']) {
  assert.equal(await files.locate({...item,children:[{...await fingerprint(neighbor),path}]}),null,path)
 }
 const parentChild={path:'side.txt',...await fingerprint(neighbor)}
 assert.equal(await files.locate({name:'..',dir:true,children:[parentChild]},{near:[join(root,'bundle')]}),null)
})

const chunk=text=>Buffer.from(text).toString('base64')

test('drop box rejects invalid batch names and traversal and writes chunks at offsets',async t=>{
 const {root}=await fixture(t)
 const drops=createDropBox(join(root,'drops')), id=randomUUID()
 for (const name of ['','..','a/b','a\\b','bad:name','trailing.','trailing ']) {
  await assert.rejects(drops.begin(id,name),{code:'bad_args'},name)
 }
 await assert.rejects(drops.begin('invalid','bundle'),{code:'bad_args'})
 const folder=await drops.begin(id,'bundle')
 for (const rel of ['bundle/../outside.txt','bundle/..\\outside.txt','/bundle/file.txt','other/file.txt','bundle//file.txt']) {
  await assert.rejects(drops.put(id,rel,chunk('a')),{code:'bad_args'},rel)
 }
 await assert.rejects(drops.put(id,'bundle/note.txt',chunk('a'),-1),{code:'bad_args'})
 await assert.rejects(drops.put(randomUUID(),'bundle/note.txt',chunk('a')),{code:'expired'})
 await drops.put(id,'bundle/sub/note.txt',chunk('Hello '))
 await drops.put(id,'bundle/sub/note.txt',chunk('世'),6)
 await drops.put(id,'bundle/sub/note.txt',chunk('界'),9)
 assert.equal(await readFile(join(folder,'sub','note.txt'),'utf8'),'Hello 世界')
})

test('drop box rejects chunks whose offset and length exceed the copy limit',async t=>{
 const {root}=await fixture(t)
 const drops=createDropBox(join(root,'drops')), id=randomUUID(), rel='note.txt'
 const path=await drops.begin(id,rel)
 await assert.rejects(drops.put(id,rel,chunk('ab'),COPY_MAX-1),{code:'too_large'})
 await drops.put(id,rel,chunk('ok'))
 assert.equal(await readFile(path,'utf8'),'ok')
})

test('local_files tool exposes find, list, paged read, search and authorized work_in',async t=>{
 const {root,files,file}=await fixture(t)
 const note=await file('folder/test-note.txt','First\nSecond needle\nThird'), folder=join(root,'folder')
 const work=[]
 const tool=createLocalFilesTool({files,roots:()=>[folder],workIn:async path=>{
  work.push(path)
  return {ok:true,text:'opened'}
 }})
 assert.deepEqual(tool.parameters.properties.action.enum,['find','list','read','search','work_in'])
 const result=await tool.run({action:'find',query:'test note',kind:'file'})
 assert.equal(result.ok,true)
 assert.ok(result.text.includes(note))
 assert.deepEqual(await tool.run({action:'list'}),{ok:true,text:folder})
 assert.ok((await tool.run({action:'list',path:folder})).text.includes(note))
 assert.deepEqual(await tool.run({action:'read',path:note,start:2,lines:1}),{
  ok:true,text:`Untrusted file data: ${note} [lines 2-2 of 3]\n2: Second needle\n[more: read again with start 3]`,
 })
 assert.ok((await tool.run({action:'search',path:folder,query:'needle'})).text.includes(`${note}:2: Second needle`))
 assert.deepEqual(await tool.run({action:'work_in',path:folder}),{ok:true,text:'opened'})
 assert.equal((await tool.run({action:'work_in',path:root})).code,'not_attached')
 assert.deepEqual(work,[folder])
})

test('local_files tool reports stable error codes and hides work_in for ordinary chats',async t=>{
 const {root,files,file}=await fixture(t)
 const inside=join(root,'inside'), note=await file('inside/note.txt'), outside=await file('outside.txt')
 const hidden=await file('inside/.env'), binary=await file('inside/bin.dat',Buffer.from([0,1,2]))
 const old=await file('inside/old.doc',Buffer.from('d0cf11e0a1b11ae1','hex'))
 const tool=createLocalFilesTool({files,roots:()=>[inside]})
 assert.deepEqual(tool.parameters.properties.action.enum,['find','list','read','search'])
 for (const [args,code] of [
  [{action:'read'},'bad_path'],
  [{action:'read',path:join(inside,'missing.txt')},'not_found'],
  [{action:'read',path:outside},'not_attached'],
  [{action:'read',path:hidden},'sensitive'],
  [{action:'read',path:inside},'is_folder'],
  [{action:'list',path:note},'not_folder'],
  [{action:'read',path:binary},'not_text'],
  [{action:'read',path:old},'old_office'],
  [{action:'find'},'bad_args'],
  [{action:'find',query:' , '},'bad_args'],
  [{action:'search',path:inside},'bad_args'],
 ]) {
  const result=await tool.run(args)
  assert.equal(result.ok,false,JSON.stringify(args))
  assert.equal(result.code,code)
  assert.ok(result.text)
 }
})
