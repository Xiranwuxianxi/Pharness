import {test} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,realpathSync} from 'node:fs'
import {link,mkdir,mkdtemp,readFile,rename,rm,symlink,writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {service} from './service.mjs'
import {memoryBox} from './store.mjs'

async function fixture(t,options={}){
  const dir=await mkdtemp(join(realpathSync.native(tmpdir()),'pharness-wb-service-'))
  const root=join(dir,'project')
  await mkdir(root)
  const api=service(undefined,join(dir,'test.sqlite'),{botAuto:false,permanentAuto:false,modelProbe:false,
    noFetch:true,searchProvider:null,members:()=>({}),secrets:memoryBox(),memoryRoot:join(dir,'memory'),...options})
  t.after(async()=>{await api.close();await rm(dir,{recursive:true,force:true})})
  const project=await api.handle({op:'add',path:root})
  const call=(op,args={})=>api.handle({op,project,...args})
  return {api,dir,root,project,call}
}

const ops=['wbList','wbRead','wbWrite','wbClassify','wbExec']

test('workbench requires an explicit registered project and ignores supplied roots',async t=>{
  const {dir,root,call}=await fixture(t)
  await writeFile(join(dir,'a.txt'),'outside')
  await writeFile(join(root,'a.txt'),'inside')
  for(const project of [null,undefined,0,999999,root]){
    for(const op of ops)assert.deepEqual(await call(op,{project,root,path:'a.txt',content:'x',line:'node -v',approved:true}),
      {ok:false,code:'project_not_found'})
  }
  assert.equal((await call('wbRead',{root:dir,path:'a.txt'})).content,'inside')
})

test('workbench honors inherited permissions, current chat grants and revocation',async t=>{
  const {root,call}=await fixture(t)
  await call('projectPermission',{permission:'inherit'})
  await call('setPermission',{permission:'none'})
  const refused=async()=>{
    for(const op of ops)assert.deepEqual(await call(op,{path:'a.txt',content:'x',line:'node -v',approved:true}),
      {ok:false,code:'not_authorized'})
  }
  await refused()
  await call('setPermission',{permission:'full'})
  assert.equal((await call('wbList')).ok,true)
  await call('projectPermission',{permission:'ask'})
  await refused()
  const chat=await call('new')
  await refused()
  await call('decideDir',{chat,allow:true})
  assert.equal((await call('wbWrite',{path:'a.txt',content:'saved'})).ok,true)
  await call('decideDir',{chat,allow:false})
  await refused()
  await call('decideDir',{chat,allow:true})
  await call('new')
  assert.equal((await call('wbList',{chat})).code,'not_authorized')
  assert.equal(await readFile(join(root,'a.txt'),'utf8'),'saved')
})

test('read-only service allows inspection but refuses saves and execution',async t=>{
  const {root,call}=await fixture(t,{readOnly:true})
  await writeFile(join(root,'file'),'original')
  assert.equal((await call('wbRead',{path:'file'})).content,'original')
  assert.equal((await call('wbClassify',{line:'node -v'})).action,'allow')
  for(const op of ['wbWrite','wbExec'])assert.deepEqual(await call(op,{path:'file',content:'x',line:'node -v',approved:true}),
    {ok:false,code:'readonly'})
  assert.equal(await readFile(join(root,'file'),'utf8'),'original')
})

test('wbList returns one filtered level and serializes the truncation flag',async t=>{
  const {api,root,call}=await fixture(t)
  await mkdir(join(root,'src'))
  await writeFile(join(root,'.env'),'private')
  await writeFile(join(root,'a.md'),'x')
  await writeFile(join(root,'src','index.js'),'ok')
  const top=JSON.parse(api.resultText(await call('wbList')))
  assert.equal(top.ok,true)
  assert.equal(top.truncated,false)
  assert.deepEqual(top.entries.map(e=>e.path),['src','a.md'])
  assert.deepEqual((await call('wbList',{path:'src'})).entries.map(e=>e.path),['src/index.js'])
  await Promise.all(Array.from({length:300},(_,i)=>writeFile(join(root,'src',i+'.js'),'')))
  const many=JSON.parse(api.resultText(await call('wbList',{path:'src'})))
  assert.equal(many.truncated,true)
  assert.equal(many.entries.length,300)
})

test('wbRead and wbWrite round-trip UTF-8 and audit hashes without content',async t=>{
  const {root,call,project}=await fixture(t)
  const path='example.js',content='\ufeff// café\r\n'
  await writeFile(join(root,path),content)
  const file=await call('wbRead',{path})
  assert.equal(file.ok,true)
  assert.equal(file.content,content)
  assert.equal(file.language,'javascript')
  assert.equal(file.lineCount,1)
  assert.match(file.hash,/^[a-f0-9]{64}$/)
  const next=content+'// edited\n'
  const saved=await call('wbWrite',{path,content:next,expectedHash:file.hash})
  assert.equal(saved.ok,true)
  assert.notEqual(saved.hash,file.hash)
  assert.equal(saved.hash,(await call('wbRead',{path})).hash)
  assert.equal(await readFile(join(root,path),'utf8'),next)
  assert.equal((await call('wbWrite',{path,content:'last save'})).ok,true)
  const {items}=await call('desktopAudit')
  assert.equal(items[0].op,'wbWrite')
  assert.equal(JSON.parse(items[0].detail).before,saved.hash)
  assert.deepEqual(JSON.parse(items[1].detail),{project,path,before:file.hash,after:saved.hash})
  assert.doesNotMatch(JSON.stringify(items),/café|edited|last save/)
})

test('wbWrite reports conflict without replacing an external edit or recreating a deletion',async t=>{
  const {root,call}=await fixture(t)
  const path='a.txt',target=join(root,path)
  await writeFile(target,'initial')
  const {hash:expectedHash}=await call('wbRead',{path})
  const save=()=>call('wbWrite',{path,expectedHash,content:'stale'})
  await writeFile(target,'external')
  assert.deepEqual(await save(),{ok:false,code:'conflict'})
  assert.equal(await readFile(target,'utf8'),'external')
  await rm(target)
  assert.deepEqual(await save(),{ok:false,code:'conflict'})
  assert.equal(existsSync(target),false)
})

test('file RPCs return safe codes for traversal, sensitive files, links and invalid bytes',async t=>{
  const {dir,root,call}=await fixture(t)
  await writeFile(join(dir,'external'),'untouched')
  await link(join(dir,'external'),join(root,'linked'))
  await writeFile(join(root,'bin'),Buffer.from([0,1]))
  for(const [path,code] of [['../external','outside_root'],[join(dir,'external'),'outside_root'],['.env','sensitive'],
    ['node_modules/a','excluded'],['linked','link'],['bin','binary']]){
    for(const op of ['wbRead','wbWrite'])assert.deepEqual(await call(op,{path,content:'x'}),{ok:false,code})
  }
  assert.deepEqual(await call('wbList',{path:'..'}),{ok:false,code:'outside_root'})
  assert.deepEqual(await call('wbRead',{path:'missing'}),{ok:false,code:'not_found'})
  assert.deepEqual(await call('wbWrite',{path:'a',content:'\0'}),{ok:false,code:'binary'})
  assert.deepEqual(await call('wbWrite',{path:'a',content:'ok',expectedHash:'bad'}),{ok:false,code:'bad_hash'})
  assert.equal(await readFile(join(dir,'external'),'utf8'),'untouched')
})

test('wbClassify parses quoted arguments and never runs the command',async t=>{
  const {root,call}=await fixture(t)
  await writeFile(join(root,'probe.js'),"require('node:fs').writeFileSync('ran','x')")
  assert.equal((await call('wbClassify',{line:'node --version'})).action,'allow')
  assert.deepEqual(await call('wbClassify',{line:'node probe.js "two words"'}),
    {action:'ask',program:'node',key:'node probe.js',argv:['node','probe.js','two words'],reason:'unlisted'})
  assert.equal((await call('wbClassify',{line:'node -v | other'})).action,'deny')
  assert.equal(existsSync(join(root,'ran')),false)
})

test('wbExec runs an allowed command and returns the process result',async t=>{
  const {call}=await fixture(t)
  const result=await call('wbExec',{line:'node --version'})
  assert.match(result.stdout,/^v\d+\.\d+\.\d+\s*$/)
  assert.ok(Number.isFinite(result.ms)&&result.ms>=0)
  assert.deepEqual(result,{ok:true,code:0,stdout:result.stdout,stderr:'',timedOut:false,canceled:false,terminationConfirmed:true,ms:result.ms})
})

test('wbExec requires literal true for each ask and uses classified argv in the project',async t=>{
  const {dir,root,call}=await fixture(t)
  await writeFile(join(root,'probe.cjs'),"require('node:fs').writeFileSync('ran',process.argv[2]); console.log(process.argv[2])")
  const args={line:'node probe.cjs "two words"',cwd:dir,root:dir,argv:['node','--version'],action:'allow'}
  const prompt={ok:false,needsApproval:true,action:'ask',key:'node probe.cjs',program:'node',argv:['node','probe.cjs','two words']}
  for(const approved of [undefined,false,1,'true'])assert.deepEqual(await call('wbExec',{...args,approved}),prompt)
  assert.equal(existsSync(join(root,'ran')),false)
  const result=await call('wbExec',{...args,approved:true})
  assert.equal(result.ok,true)
  assert.equal(result.stdout.trim(),'two words')
  assert.equal(await readFile(join(root,'ran'),'utf8'),'two words')
  assert.deepEqual(await call('wbExec',args),prompt)
})

test('wbExec rejects denied commands even with approval and forged argv',async t=>{
  const {call}=await fixture(t)
  for(const [line,reason] of [['node --version && node -v','metachar'],['node -e "0"','flag'],['sh','program'],['','empty']])
    assert.deepEqual(await call('wbExec',{line,approved:true,action:'allow',argv:['node','-v']}),
      {ok:false,code:'command_denied',action:'deny',reason})
})

test('wbExec reports nonzero exits and sanitizes launch failures',async t=>{
  const {root,call}=await fixture(t)
  await writeFile(join(root,'exit.cjs'),"process.stderr.write('expected'); process.exitCode=7")
  const result=await call('wbExec',{line:'node exit.cjs',approved:true})
  assert.equal(result.ok,false)
  assert.equal(result.code,7)
  assert.equal(result.stderr,'expected')
  assert.deepEqual(await call('wbExec',{line:'pharness-no-such-program-0fbc418',approved:true}),{ok:false,code:'spawn_failed'})
})

test('wbExec refuses a registered root replaced by a junction or symlink',async t=>{
  const {root,dir,call}=await fixture(t)
  const moved=join(dir,'moved')
  await rename(root,moved)
  await symlink(moved,root,process.platform==='win32'?'junction':'dir')
  assert.deepEqual(await call('wbExec',{line:'node --version'}),{ok:false,code:'bad_root'})
})

test('browser preview reserves only wbWrite and wbExec for desktop and keeps the module private',async()=>{
  const server=await readFile(new URL('./server.mjs',import.meta.url),'utf8')
  const desktopOnly=server.match(/const DESKTOP_ONLY=new Set\(\[([\s\S]*?)\]\)/)[1]
  assert.deepEqual(ops.filter(op=>desktopOnly.includes("'"+op+"'")),['wbWrite','wbExec'])
  assert.doesNotMatch(server,/\['\/workbench\.mjs'/)
})

test('workbench images use project grants, byte limits and the existing link checks',async t=>{
  const {root,call}=await fixture(t)
  const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
  await writeFile(join(root,'icon.PNG'),png)
  const read=path=>call('wbRead',{path})
  assert.equal((await read('icon.PNG')).image,'data:image/png;base64,'+png.toString('base64'))
  await writeFile(join(root,'large.jpg'),Buffer.alloc(8*1024*1024+1))
  assert.equal((await read('large.jpg')).code,'too_large')
  await link(join(root,'icon.PNG'),join(root,'alias.png'))
  assert.equal((await read('alias.png')).code,'link')
  await call('projectPermission',{permission:'none'})
  assert.equal((await read('icon.PNG')).code,'not_authorized')
})
