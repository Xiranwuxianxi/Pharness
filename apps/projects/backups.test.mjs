import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,statSync,symlinkSync,utimesSync,writeFileSync} from 'node:fs'
import {homedir,tmpdir} from 'node:os'
import {join,parse} from 'node:path'
import {createBackups} from './backups.mjs'

const code=c=>e=>e.code===c
function setup(t,opts={}){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-bak-'))
 const project=join(root,'project'),store=join(root,'store')
 mkdirSync(join(project,'src'),{recursive:true})
 const write=(p,s)=>{mkdirSync(join(project,p,'..'),{recursive:true});writeFileSync(join(project,p),s)}
 const read=p=>readFileSync(join(project,p),'utf8')
 write('src/a.txt','one\n');write('src/b.txt','b\n');write('gone.txt','bye\n');write('.env','KEY=1');write('node_modules/x.js','x')
 t.after(()=>rmSync(root,{recursive:true,force:true}))
 return {root,project,store,bak:createBackups(store,opts),write,read}
}
function blobCount(store){
 let n=0
 const walk=d=>{
  if(!existsSync(d))return
  for(const name of readdirSync(d)){
   const p=join(d,name),st=statSync(p)
   if(st.isDirectory())walk(p)
   else if(/^[a-f0-9]{64}$/.test(name))n++
  }
 }
 walk(join(store,'blobs'))
 return n
}
function manifests(store){
 const dir=join(store,'manifests')
 return existsSync(dir)?readdirSync(dir).filter(n=>n.endsWith('.json')):[]
}

test('change, delete and add then restore; later files stay',async t=>{
 const f=setup(t)
 const saved=await f.bak.save(f.project,{chat:'c1',run:'r1',reason:'before'})
 assert.equal(saved.files>=4,true)
 assert.equal(existsSync(join(f.project,'.env')),true)
 f.write('src/a.txt','changed\n');rmSync(join(f.project,'gone.txt'));f.write('new.txt','later\n')
 const out=await f.bak.restore(saved.id,{chat:'c1'})
 assert.equal(out.restored,2)
 assert.equal(f.read('src/a.txt'),'one\n')
 assert.equal(f.read('gone.txt'),'bye\n')
 assert.equal(f.read('new.txt'),'later\n')
 assert.equal(f.read('.env'),'KEY=1')
 const listed=await f.bak.list({chat:'c1',root:f.project})
 assert.equal(listed[0].id,out.backup)
 assert.equal(listed.some(x=>x.id===saved.id),true)
})

test('restore is itself undoable',async t=>{
 const f=setup(t)
 const first=await f.bak.save(f.project,{chat:'c1'})
 f.write('src/a.txt','changed\n');rmSync(join(f.project,'gone.txt'));f.write('new.txt','later\n')
 const back=await f.bak.restore(first.id)
 assert.equal(f.read('src/a.txt'),'one\n')
 const again=await f.bak.restore(back.backup)
 assert.equal(f.read('src/a.txt'),'changed\n')
 // 恢复从不删除后来还在的文件，所以第一次恢复补回的 gone.txt 会留下。
 assert.equal(existsSync(join(f.project,'gone.txt')),true)
 assert.equal(f.read('new.txt'),'later\n')
 assert.equal(again.restored>=1,true)
})

test('git commit and reset --hard then restore brings back HEAD, index and files',async t=>{
 const f=setup(t)
 const git=(...args)=>execFileSync('git',['-C',f.project,'-c','user.name=Test','-c','user.email=test@example.invalid',
  '-c','commit.gpgSign=false','-c','core.hooksPath='+join(f.root,'no-hooks'),...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 mkdirSync(join(f.root,'no-hooks'))
 git('init','-q')
 git('config','core.autocrlf','false')
 git('config','user.name','Test')
 git('config','user.email','test@example.invalid')
 git('config','commit.gpgSign','false')
 git('config','core.hooksPath',join(f.root,'no-hooks'))
 f.write('src/a.txt','one\n')
 git('add','-f','src/a.txt','.env','src/b.txt','gone.txt')
 git('commit','-qm','one')
 const head1=git('rev-parse','HEAD')
 const index1=readFileSync(join(f.project,'.git','index'))
 const saved=await f.bak.save(f.project,{reason:'git'})
 f.write('src/a.txt','two\n')
 git('add','src/a.txt')
 git('commit','-qm','two')
 git('reset','--hard','HEAD')
 assert.notEqual(git('rev-parse','HEAD'),head1)
 await f.bak.restore(saved.id)
 assert.equal(git('rev-parse','HEAD'),head1)
 assert.deepEqual(readFileSync(join(f.project,'.git','index')),index1)
 assert.equal(f.read('src/a.txt'),'one\n')
 assert.equal(existsSync(join(f.project,'.git','objects')),true)
})

test('second backup of an unchanged folder adds 0 blobs',async t=>{
 const f=setup(t)
 const a=await f.bak.save(f.project)
 const n=blobCount(f.store)
 const b=await f.bak.save(f.project)
 assert.equal(b.added,0)
 assert.equal(blobCount(f.store),n)
 assert.equal(b.files,a.files)
 assert.equal(b.bytes,a.bytes)
})

test('limit overflow leaves nothing half-done',async t=>{
 const f=setup(t,{maxFiles:1})
 await assert.rejects(f.bak.save(f.project),code('backup_incomplete'))
 assert.deepEqual(await f.bak.list(),[])
 assert.deepEqual(manifests(f.store),[])
 assert.equal(blobCount(f.store),0)
})

test('links and junctions are not followed in either direction',async t=>{
 const f=setup(t),outside=join(f.root,'outside')
 mkdirSync(outside);writeFileSync(join(outside,'secret.txt'),'secret')
 symlinkSync(outside,join(f.project,'link'),process.platform==='win32'?'junction':'dir')
 const saved=await f.bak.save(f.project)
 const man=JSON.parse(readFileSync(join(f.store,'manifests',saved.id+'.json'),'utf8'))
 assert.equal(Object.keys(man.entries).some(p=>p==='link'||p.startsWith('link/')),false)
 assert.equal(readFileSync(join(outside,'secret.txt'),'utf8'),'secret')
 rmSync(join(f.project,'src'),{recursive:true})
 symlinkSync(outside,join(f.project,'src'),process.platform==='win32'?'junction':'dir')
 await assert.rejects(f.bak.restore(saved.id))
 assert.deepEqual(readdirSync(outside).sort(),['secret.txt'])
 assert.equal(readFileSync(join(outside,'secret.txt'),'utf8'),'secret')
})

test('sweep never removes blobs still referenced',async t=>{
 const f=setup(t,{keep:1})
 f.write('keep.txt','same\n')
 const first=await f.bak.save(f.project)
 f.write('src/a.txt','changed\n')
 const second=await f.bak.save(f.project)
 const man1=JSON.parse(readFileSync(join(f.store,'manifests',first.id+'.json'),'utf8'))
 const man2=JSON.parse(readFileSync(join(f.store,'manifests',second.id+'.json'),'utf8'))
 const shared=man2.entries['keep.txt'].sha256
 assert.equal(man1.entries['keep.txt'].sha256,shared)
 await f.bak.sweep()
 assert.equal(existsSync(join(f.store,'manifests',first.id+'.json')),false)
 assert.equal(existsSync(join(f.store,'manifests',second.id+'.json')),true)
 const blob=join(f.store,'blobs',shared.slice(0,2),shared.slice(2,4),shared)
 assert.equal(existsSync(blob),true)
 const gone=man1.entries['src/a.txt'].sha256
 if(gone!==man2.entries['src/a.txt'].sha256)assert.equal(existsSync(join(f.store,'blobs',gone.slice(0,2),gone.slice(2,4),gone)),false)
})

test('tampered manifest path ../x is refused',async t=>{
 const f=setup(t)
 const saved=await f.bak.save(f.project)
 const file=join(f.store,'manifests',saved.id+'.json')
 const man=JSON.parse(readFileSync(file,'utf8'))
 man.entries['../x']={sha256:'a'.repeat(64),size:1,mode:0o644,mtime:0,ino:'1'}
 man.files=Object.keys(man.entries).length
 writeFileSync(file,JSON.stringify(man))
 await assert.rejects(f.bak.restore(saved.id),code('bad_manifest'))
 assert.equal(existsSync(join(f.root,'x')),false)
})

test('drive root and home folder are refused',async t=>{
 const f=setup(t)
 await assert.rejects(f.bak.save(realpathSync.native(homedir())),code('too_wide'))
 const drive=parse(realpathSync.native(f.project)).root
 await assert.rejects(f.bak.save(drive),code('too_wide'))
})

test('有一处还原不了就一个文件都不动',async t=>{
 const f=setup(t),saved=await f.bak.save(f.project,{chat:'c1'})
 f.write('src/a.txt','changed\n');rmSync(join(f.project,'src/b.txt'));f.write('src/b.txt/inner.txt','new')
 await assert.rejects(f.bak.restore(saved.id),code('unsafe_directory'))
 assert.equal(f.read('src/a.txt'),'changed\n');assert.equal(f.read('src/b.txt/inner.txt'),'new')
})

test('后来多出超大文件也能还原；同样长度又改回时间的内容不会被当成没变',async t=>{
 const f=setup(t,{maxFileBytes:1000}),file=join(f.project,'src/a.txt'),old=statSync(file)
 await f.bak.save(f.project,{chat:'c1'})
 writeFileSync(file,'two\n');utimesSync(file,old.atime,old.mtime)
 const second=await f.bak.save(f.project,{chat:'c1'})
 f.write('src/a.txt','bad\n');f.write('huge.bin','x'.repeat(5000));f.write('src/b.txt','y'.repeat(5000))
 await f.bak.restore(second.id)
 assert.deepEqual([f.read('src/a.txt'),f.read('src/b.txt'),f.read('huge.bin').length],['two\n','b\n',5000])
})

test('分支原来记在 packed-refs 里，还原后回到原来的提交',async t=>{
 const f=setup(t),git=(...a)=>execFileSync('git',['-C',f.project,'-c','user.name=T','-c','user.email=t@example.invalid','-c','commit.gpgSign=false',...a],{encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim()
 git('init','-q');git('add','src');git('commit','-qm','one');git('pack-refs','--all');const head=git('rev-parse','HEAD')
 const saved=await f.bak.save(f.project,{chat:'c1'})
 f.write('src/a.txt','two\n');git('commit','-qam','two');assert.notEqual(git('rev-parse','HEAD'),head)
 await f.bak.restore(saved.id);assert.equal(git('rev-parse','HEAD'),head);assert.equal(git('status','--porcelain','src'),'')
})
