import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {lineDiff,workCopies} from './workcopy.mjs'
const code=c=>e=>e.code===c
function setup(t,git=false){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-copy-')),project=join(root,'project'),store=join(root,'copies')
 mkdirSync(join(project,'src'),{recursive:true})
 const write=(p,s)=>{mkdirSync(join(project,p,'..'),{recursive:true});writeFileSync(join(project,p),s)},read=p=>readFileSync(join(project,p),'utf8')
 write('src/a.txt','one\ntwo\nthree\n');write('src/b.txt','b\n');write('gone.txt','bye\n');write('.env','KEY=1');write('node_modules/x.js','x')
 if(git){execFileSync('git',['init','-q',project]);write('.gitignore','big/\n');write('big/blob.bin','x'.repeat(9*1024*1024))}
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const copies=workCopies(store),id=randomUUID(),work=join(store,id,'work')
 return {root,project,store,copies,id,work,write,read,edit(p,s){mkdirSync(join(work,p,'..'),{recursive:true});writeFileSync(join(work,p),s)}}
}
async function changed(f){
 await f.copies.create(f.id,f.project)
 f.edit('src/a.txt','one\nTWO\nthree\n');f.edit('new/n.txt','n\n');rmSync(join(f.work,'gone.txt'))
 return (await f.copies.changes(f.id)).hash
}
test('a copy leaves out secrets, .git, dependencies and ignored files, and the project is untouched',async t=>{
 for(const git of [false,true]){
  const f=setup(t,git);assert.equal(await f.copies.create(f.id,f.project),f.work)
  assert.equal(existsSync(join(f.work,'src/a.txt')),true)
  for(const p of ['.env','.git','node_modules','big'])assert.equal(existsSync(join(f.work,p)),false,p)
  assert.deepEqual((await f.copies.changes(f.id)).files,[])
 }
})
test('a project inside an ignored path of a parent repository is still copied in full',async t=>{
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-ignored-'))
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 const repo=join(root,'repo'),project=join(repo,'ignored/project'),store=join(root,'copies')
 mkdirSync(join(project,'tools'),{recursive:true})
 execFileSync('git',['init','-q',repo])
 writeFileSync(join(repo,'.gitignore'),'ignored/\n')
 writeFileSync(join(project,'src-a.txt'),'a\n');writeFileSync(join(project,'tools/b.mjs'),'b\n')
 // ls-files 在这里什么都不返回，副本不能因此变成空的。
 assert.deepEqual(execFileSync('git',['-C',project,'ls-files','-co','--exclude-standard'],{encoding:'utf8'}).trim(),'')
 const copies=workCopies(store),id=randomUUID(),work=join(store,id,'work')
 await copies.create(id,project)
 assert.equal(existsSync(join(work,'src-a.txt')),true,'a plain file is copied')
 assert.equal(existsSync(join(work,'tools/b.mjs')),true,'a script the verification needs is copied')
})
test('merge applies exactly the reviewed changes and undo restores the originals',async t=>{
 const f=setup(t),hash=await changed(f)
 assert.deepEqual((await f.copies.changes(f.id)).files,[{path:'gone.txt',kind:'deleted'},{path:'new/n.txt',kind:'added'},{path:'src/a.txt',kind:'modified'}])
 assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n','nothing reaches the project before the merge')
 const d=await f.copies.diff(f.id);assert.equal(d.hash,hash);assert.match(d.files[2].text,/-two\n\+TWO/)
 await f.copies.merge(f.id,f.project,hash)
 assert.equal(f.read('src/a.txt'),'one\nTWO\nthree\n');assert.equal(f.read('new/n.txt'),'n\n');assert.equal(existsSync(join(f.project,'gone.txt')),false)
 assert.equal(f.read('.env'),'KEY=1');assert.deepEqual(readdirSync(join(f.project,'src')).sort(),['a.txt','b.txt'],'no temporary files remain')
 assert.deepEqual(await f.copies.undo(f.id,f.project),{restored:3})
 assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n');assert.equal(f.read('gone.txt'),'bye\n');assert.equal(existsSync(join(f.project,'new')),false)
})
test('any change made in the project since the copy refuses the whole merge',async t=>{
 for(const [touch,path] of [[f=>f.write('src/a.txt','mine\n'),'src/a.txt'],[f=>f.write('new/n.txt','mine\n'),'new/n.txt'],[f=>rmSync(join(f.project,'src/a.txt')),'src/a.txt']]){
  const f=setup(t),hash=await changed(f);touch(f)
  await assert.rejects(f.copies.merge(f.id,f.project,hash),e=>e.code==='conflict'&&e.conflicts.includes(path))
  assert.equal(existsSync(join(f.project,'gone.txt')),true,'nothing was applied')
 }
 const f=setup(t),hash=await changed(f);f.write('src/b.txt','unrelated edit\n')
 await f.copies.merge(f.id,f.project,hash);assert.equal(f.read('src/b.txt'),'unrelated edit\n')
})
test('a diff that changed after review, another project or a missing copy is refused',async t=>{
 const f=setup(t),hash=await changed(f);f.edit('src/b.txt','late edit\n')
 await assert.rejects(f.copies.merge(f.id,f.project,hash),code('diff_changed'))
 await assert.rejects(f.copies.merge(f.id,f.root,hash),code('project_changed'))
 await assert.rejects(f.copies.merge(randomUUID(),f.project,hash),code('no_copy'))
 await assert.rejects(f.copies.create('../x',f.project),code('bad_copy'))
})
test('undo refuses when a merged file was edited afterwards, and finishes an interrupted merge',async t=>{
 const f=setup(t),hash=await changed(f);await f.copies.merge(f.id,f.project,hash);f.write('new/n.txt','mine\n')
 await assert.rejects(f.copies.undo(f.id,f.project),e=>e.code==='conflict'&&e.conflicts[0]==='new/n.txt');assert.equal(f.read('src/a.txt'),'one\nTWO\nthree\n')
 const g=setup(t);await changed(g);g.write('src/a.txt','one\nTWO\nthree\n')
 assert.deepEqual(await g.copies.undo(g.id,g.project),{restored:1});assert.equal(g.read('src/a.txt'),'one\ntwo\nthree\n')
})
test('links are never followed: not into the copy, not through a merge target',async t=>{
 const f=setup(t),outside=join(f.root,'outside');mkdirSync(outside);writeFileSync(join(outside,'s.txt'),'s')
 symlinkSync(outside,join(f.project,'link'),'junction')
 await f.copies.create(f.id,f.project);assert.equal(existsSync(join(f.work,'link')),false)
 f.edit('link/evil.txt','x');f.edit('src/a.txt','changed\n');const {hash}=await f.copies.changes(f.id)
 await assert.rejects(f.copies.merge(f.id,f.project,hash));assert.deepEqual(readdirSync(outside),['s.txt']);assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n','rolled back or never applied')
})
test('undo and merge refuse a parent directory that became a link',async t=>{
 const f=setup(t);await f.copies.create(f.id,f.project);f.edit('sub/x.txt','x\n');const {hash}=await f.copies.changes(f.id),outside=join(f.root,'outside');mkdirSync(outside)
 symlinkSync(outside,join(f.project,'sub'),'junction');await assert.rejects(f.copies.merge(f.id,f.project,hash));assert.deepEqual(readdirSync(outside),[]);rmSync(join(f.project,'sub'),{recursive:true})
 await f.copies.merge(f.id,f.project,hash);rmSync(join(f.project,'sub'),{recursive:true});writeFileSync(join(outside,'x.txt'),'x\n');symlinkSync(outside,join(f.project,'sub'),'junction')
 await assert.rejects(f.copies.undo(f.id,f.project));assert.deepEqual(readdirSync(outside),['x.txt'])
 const g=setup(t);await g.copies.create(g.id,g.project);g.edit('sub/new/x.txt','x');const h=(await g.copies.changes(g.id)).hash,out=join(g.root,'o');mkdirSync(out);symlinkSync(out,join(g.project,'sub'),'junction')
 await assert.rejects(g.copies.merge(g.id,g.project,h));assert.deepEqual(readdirSync(out),[],'no directory is created through a link')
})
test('an interrupted merge that had moved the original aside is restored and cleaned up',async t=>{
 const f=setup(t);await changed(f);const {renameSync}=await import('node:fs');renameSync(join(f.project,'src/a.txt'),join(f.project,'src/.pharness-'+randomUUID()+'.tmp'))
 await assert.rejects(f.copies.undo(f.id,f.project),code('conflict'));await f.copies.undo(f.id,f.project,{interrupted:true})
 assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n');assert.deepEqual(readdirSync(join(f.project,'src')).sort(),['a.txt','b.txt'])
})
test('an incomplete diff says so; files that run automatically are flagged',async t=>{
 const f=setup(t);await f.copies.create(f.id,f.project);f.edit('src/a.txt','x'.repeat(5000)+'\n');f.edit('package.json','{}');f.edit('.github/workflows/x.yml','on: push')
 const d=await f.copies.diff(f.id,{maxChars:1000});assert.equal(d.complete,false);assert.equal((await f.copies.diff(f.id)).complete,true)
 assert.deepEqual(d.files.filter(x=>x.auto).map(x=>x.path),['.github/workflows/x.yml','package.json'])
})
test('files a worker must not produce are never offered for merging',async t=>{
 const f=setup(t);await f.copies.create(f.id,f.project)
 f.edit('.git/hooks/post-commit','evil');f.edit('.env','KEY=2');f.edit('node_modules/x.js','evil');symlinkSync(f.root,join(f.work,'up'),'junction')
 assert.deepEqual((await f.copies.changes(f.id)).files,[])
})
test('sweep removes only unreferenced old copies',async t=>{
 const f=setup(t);await f.copies.create(f.id,f.project);await f.copies.sweep(new Set());assert.equal(existsSync(f.work),true,'fresh copies are kept')
 const {utimesSync}=await import('node:fs');utimesSync(join(f.store,f.id),1,1)
 await f.copies.sweep(new Set([f.id]));assert.equal(existsSync(f.work),true)
 await f.copies.sweep(new Set());assert.equal(existsSync(f.work),false)
})
test('line diffs show context, insertions, deletions and newline-only edits',()=>{
 assert.equal(lineDiff('a\nb\nc\n','a\nc\nd\n'),'@@ -1 +1 @@\n a\n-b\n c\n+d')
 assert.equal(lineDiff('','x\n'),'@@ -1 +1 @@\n+x');assert.equal(lineDiff('x\n',''),'@@ -1 +1 @@\n-x');assert.equal(lineDiff('a\n','a\n'),'')
 assert.match(lineDiff('a\r\n','a\n'),/line endings: CRLF -> LF/);assert.match(lineDiff('a\r\nb\r\n','a\nB\n'),/line endings: CRLF -> LF/);assert.match(lineDiff('a\n','a'),/no final newline/)
 assert.match(lineDiff('x\n'+'a\n'.repeat(200000),'y\n'+'a\n'.repeat(200000)),/-x\n\+y/)
 const long=Array.from({length:50},(_,i)=>'l'+i),b=[...long];b[5]='X';b[40]='Y';assert.equal(lineDiff(long.join('\n'),b.join('\n')).match(/^@@/gm).length,2)
})

function committed(t){
 const f=setup(t,true)
 const git=(...args)=>execFileSync('git',['-C',f.project,'-c','user.name=Test','-c','user.email=test@example.invalid',
  '-c','commit.gpgSign=false',...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 git('config','core.autocrlf','false')
 f.write('.gitattributes','*.txt filter=custom\n')
 f.write('binary.dat',Buffer.from([0,255,128,13,10]))
 git('add','-f','.env','.gitignore','.gitattributes','src','gone.txt','node_modules','binary.dat')
 git('commit','-qm','fixture')
 const home=join(f.store,f.id)
 return {...f,git,home,base:join(home,'base'),branch:'pharness-wt-'+f.id,meta:()=>JSON.parse(readFileSync(join(home,'meta.json'),'utf8'))}
}
function removed(f){
 assert.equal(existsSync(f.home),false)
 assert.equal(f.git('branch','--list',f.branch),'')
 assert.equal(f.git('worktree','list','--porcelain').match(/^worktree /gm).length,1)
}
test('only a committed repository root selects a worktree',async t=>{
 for(const f of [setup(t),setup(t,true),committed(t)]){
  const project=f.git?join(f.project,'src'):f.project
  await f.copies.create(f.id,project)
  assert.equal(JSON.parse(readFileSync(join(f.store,f.id,'meta.json'),'utf8')).mode,'copy')
  assert.equal(existsSync(join(f.work,'.git')),false)
  assert.equal(existsSync(join(f.work,f.git?'a.txt':'src/a.txt')),true)
 }
})
test('a clean worktree has an empty base and runs neither hooks nor custom smudge filters',async t=>{
 const f=committed(t),marker=join(f.root,'ran').replaceAll('\\','/').replaceAll("'","'\\''")
 f.git('config','core.hooksPath',join(f.project,'.git','hooks'))
 for(const name of ['post-checkout','reference-transaction']){
  const hook='.git/hooks/'+name
  f.write(hook,"#!/bin/sh\necho ran >> '"+marker+"'\n")
  chmodSync(join(f.project,hook),0o755)
 }
 f.git('config','filter.custom.smudge',"echo ran >> '"+marker+"'; cat")
 assert.equal(await f.copies.create(f.id,f.project),f.work)
 const meta=f.meta()
 assert.equal(meta.mode,'worktree')
 assert.equal(meta.head,f.git('rev-parse','HEAD'))
 assert.equal(meta.branch,f.branch)
 assert.equal(f.git('-C',f.work,'branch','--show-current'),f.branch)
 assert.equal(f.git('-C',f.work,'write-tree'),f.git('rev-parse','HEAD^{tree}'))
 assert.deepEqual(readdirSync(f.base),[])
 assert.deepEqual(Object.keys(meta.baseSnapshot).sort(),['.gitattributes','.gitignore','binary.dat','gone.txt','src/a.txt','src/b.txt'])
 for(const path of ['.env','node_modules','big'])assert.equal(existsSync(join(f.work,path)),false)
 assert.deepEqual((await f.copies.changes(f.id)).files,[])
 assert.equal(existsSync(join(f.root,'ran')),false)
 await f.copies.remove(f.id)
 removed(f)
 assert.equal(existsSync(join(f.root,'ran')),false)
})
test('dirty and untracked originals survive review, conflicts, merge and undo alongside lazy Git blobs',async t=>{
 const f=committed(t)
 f.write('src/b.txt','my draft\r\n')
 f.write('local.txt','untracked')
 rmSync(join(f.project,'gone.txt'))
 symlinkSync(join(f.project,'src'),join(f.project,'linked'),'junction')
 await f.copies.create(f.id,f.project)
 for(const side of [f.base,f.work]){
  for(const name of ['src/b.txt','local.txt'])assert.equal(readFileSync(join(side,name),'utf8'),f.read(name))
  for(const path of ['gone.txt','linked','.env','node_modules','big'])assert.equal(existsSync(join(side,path)),false)
 }
 assert.deepEqual(readdirSync(f.base).sort(),['local.txt','src'])
 assert.deepEqual(readdirSync(join(f.base,'src')),['b.txt'])
 assert.deepEqual((await f.copies.changes(f.id)).files,[])
 f.edit('src/a.txt','new\n');f.edit('src/b.txt','revised\n');f.edit('new/n.txt','added')
 rmSync(join(f.work,'binary.dat'))
 const copies=workCopies(f.store),d=await copies.diff(f.id)
 assert.deepEqual(d.files.map(x=>[x.path,x.kind]),[['binary.dat','deleted'],['new/n.txt','added'],['src/a.txt','modified'],['src/b.txt','modified']])
 assert.equal(d.files[0].binary,true)
 assert.match(d.files[2].text,/-one/)
 assert.match(d.files[3].text,/-my draft/)
 f.write('src/a.txt','concurrent edit')
 await assert.rejects(copies.merge(f.id,f.project,d.hash),e=>e.code==='conflict'&&e.conflicts[0]==='src/a.txt')
 assert.equal(existsSync(join(f.project,'binary.dat')),true)
 f.write('src/a.txt','one\ntwo\nthree\n')
 await copies.merge(f.id,f.project,d.hash)
 assert.equal(f.read('src/a.txt'),'new\n');assert.equal(f.read('src/b.txt'),'revised\n')
 assert.equal(f.read('new/n.txt'),'added');assert.equal(existsSync(join(f.project,'binary.dat')),false)
 f.write('src/b.txt','after merge')
 await assert.rejects(copies.undo(f.id,f.project),code('conflict'))
 for(const path of ['binary.dat','src/a.txt'])assert.equal(existsSync(join(f.base,path)),false)
 f.write('src/b.txt','revised\n')
 assert.deepEqual(await copies.undo(f.id,f.project),{restored:4})
 assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n');assert.equal(f.read('src/b.txt'),'my draft\r\n')
 assert.deepEqual(readFileSync(join(f.project,'binary.dat')),Buffer.from([0,255,128,13,10]))
 assert.equal(existsSync(join(f.project,'new')),false)
 assert.deepEqual(readdirSync(f.base).sort(),['binary.dat','local.txt','src'])
 assert.equal(f.read('.env'),'KEY=1')
 await copies.remove(f.id)
 removed(f)
})
test('worktree staging keeps deleted baselines and records late originals, sweep releases the branch',async t=>{
 const f=committed(t)
 await f.copies.create(f.id,f.project)
 await f.copies.stage(f.id,'src/a.txt',null)
 assert.equal(await f.copies.peek(f.id,'src/a.txt'),null)
 await f.copies.stage(f.id,'src/a.txt',Buffer.from('replacement'))
 assert.deepEqual(readdirSync(f.base),[])
 f.write('later.txt','late original')
 await f.copies.stage(f.id,'later.txt',Buffer.from('staged'))
 const d=await f.copies.diff(f.id)
 assert.match(d.files[0].text,/-late original/)
 assert.match(d.files[1].text,/-one/)
 writeFileSync(join(f.base,'later.txt'),'corrupt')
 await assert.rejects(f.copies.diff(f.id),code('source_changed'))
 utimesSync(f.home,1,1)
 await f.copies.sweep(new Set([f.id]));assert.equal(existsSync(f.work),true)
 await f.copies.sweep(new Set())
 removed(f)
})
test('a failing merge rolls back a clean file from Git without writing through a junction',async t=>{
 const f=committed(t),outside=join(f.root,'outside')
 await f.copies.create(f.id,f.project)
 f.edit('gone.txt','changed');f.edit('z/file.txt','new')
 mkdirSync(outside);symlinkSync(outside,join(f.project,'z'),'junction')
 const {hash}=await f.copies.diff(f.id)
 await assert.rejects(f.copies.merge(f.id,f.project,hash),code('merge_failed'))
 assert.equal(f.read('gone.txt'),'bye\n')
 assert.deepEqual(readdirSync(f.base),['gone.txt'])
 assert.deepEqual(readdirSync(outside),[])
})
test('source changes during creation remove the unfinished worktree and its branch',async t=>{
 const f=committed(t)
 const timer=setInterval(()=>{
  if(existsSync(join(f.work,'.git'))){
   clearInterval(timer)
   f.write('new-during-creation.txt','late')
  }
 },1)
 try{await assert.rejects(f.copies.create(f.id,f.project),code('source_changed'))}
 finally{clearInterval(timer)}
 removed(f)
})
test('an existing branch is never taken over or deleted on a failed add',async t=>{
 const f=committed(t)
 f.git('branch',f.branch)
 await assert.rejects(f.copies.create(f.id,f.project))
 assert.equal(f.git('rev-parse',f.branch),f.git('rev-parse','HEAD'))
 assert.equal(existsSync(f.home),false)
})
test('diff and undo verify the pinned blob, even after HEAD moves',async t=>{
 const f=committed(t)
 await f.copies.create(f.id,f.project)
 f.edit('src/a.txt','worker')
 f.write('src/a.txt','another commit')
 f.git('commit','-qam','move HEAD')
 f.write('src/a.txt','one\ntwo\nthree\n')
 const d=await f.copies.diff(f.id)
 assert.match(d.files[0].text,/-one/)
 await f.copies.merge(f.id,f.project,d.hash)
 assert.deepEqual(readdirSync(f.base),[])
 const meta=f.meta()
 writeFileSync(join(f.home,'meta.json'),JSON.stringify({...meta,head:f.git('rev-parse','HEAD')}))
 await assert.rejects(f.copies.diff(f.id),code('source_changed'))
 await assert.rejects(f.copies.undo(f.id,f.project),code('source_changed'))
 assert.equal(f.read('src/a.txt'),'worker')
 writeFileSync(join(f.home,'meta.json'),JSON.stringify(meta))
 await f.copies.undo(f.id,f.project)
 assert.equal(f.read('src/a.txt'),'one\ntwo\nthree\n')
})
