import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,mkdirSync,writeFileSync,rmSync,realpathSync,utimesSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {execFileSync} from 'node:child_process'
import {checkChanges,takeSnapshot,evidenceHead,isSensitive,redact,truncate,normalizePaths,compileGlobs,EVIDENCE_MAX} from './evidence.mjs'

const TMP_BASE=process.env.PH_TEST_TMP||realpathSync.native(tmpdir())
const KEY='sk-'+'a'.repeat(24)
function folder(t,prefix='pharness-evidence-'){
 const dir=mkdtempSync(join(TMP_BASE,prefix))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 return dir
}
let hasGit=true
try{execFileSync('git',['--version'],{windowsHide:true})}catch{hasGit=false}
function git(dir,...args){
 return execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.autocrlf=false',...args],{cwd:dir,windowsHide:true,encoding:'utf8'})
}
function repo(t){
 const dir=folder(t,'pharness-evidence-git-')
 git(dir,'init','-q')
 writeFileSync(join(dir,'app.js'),'const a=1\n')
 writeFileSync(join(dir,'.gitignore'),'ignored.txt\n')
 git(dir,'add','.')
 git(dir,'commit','-q','-m','initial')
 return dir
}

test('Sensitive names, line redaction and truncation are deterministic',()=>{
 for(const name of ['.env','.env.local','server.pem','a/b/id_rsa.pub','id_ed25519','x.KEY','store.p12','c.pfx','vault.kdbx','my_secret.txt','Credentials.json','.npmrc','.pypirc','.netrc','secrets/config.json'])
   assert.equal(isSensitive(name),true,name)
 for(const name of ['app.js','README.md','keyboard.txt','src/env.js'])assert.equal(isSensitive(name),false,name)
 const text='ok line\napi_key = '+KEY+'\n-----BEGIN RSA PRIVATE KEY-----\nMIIB\n-----END RSA PRIVATE KEY-----\nafter'
 assert.equal(redact(text),'ok line\n[redacted]\n[redacted]\n[redacted]\n[redacted]\nafter')
 assert.equal(truncate('abc',3),'abc')
 const cut=truncate('x'.repeat(100),40)
 assert.equal(Array.from(cut).length,40)
 assert.match(cut,/\[truncated\]$/)
})

test('Path glob rules normalize, dedupe and reject unsafe patterns',()=>{
 assert.deepEqual(normalizePaths('src\\**\nDocs/*.md\nsrc/**\n'),['src/**','docs/*.md'])
 assert.deepEqual(normalizePaths('["A/B","a/b"]'),['a/b'])
 assert.deepEqual(normalizePaths(''),[])
 assert.deepEqual(normalizePaths(null),[])
 for(const bad of ['../x','a/../b','/etc/passwd','C:\\Windows\\x','a//b','./a','a/./b'])
  assert.throws(()=>normalizePaths(bad),/路径过滤规则无效/,bad)
 assert.throws(()=>normalizePaths('x'.repeat(301)),/300/)
 assert.throws(()=>normalizePaths(Array.from({length:11},(_,i)=>'f'+i+'.txt')),/最多 10 条/)
 assert.throws(()=>normalizePaths(42),/路径过滤规则无效/)
 const m=compileGlobs(['src/**','*.md','**/*.txt','?.js'])
 assert.equal(m('src/a.js'),true)
 assert.equal(m('src/deep/a.js'),true)
 assert.equal(m('a.md'),true)
 assert.equal(m('docs/a.md'),false)
 assert.equal(m('a.txt'),true)
 assert.equal(m('sub/a.txt'),true)
 assert.equal(m('a.js'),true)
 assert.equal(m('ab.js'),false)
 assert.equal(compileGlobs([]),null)
})

test('Path rules filter directory snapshots and evidence before reading',async t=>{
 const dir=folder(t)
 writeFileSync(join(dir,'notes.md'),'old notes')
 const base=await takeSnapshot(dir,{git:'pharness-missing-git',paths:'*.md'})
 assert.deepEqual(JSON.parse(base).files.map(f=>f[0]),['notes.md'])
 writeFileSync(join(dir,'other.txt'),'OUTSIDE_MARKER')
 assert.equal((await checkChanges(dir,base,{git:'pharness-missing-git',paths:'*.md'})).changed,false,'unmatched changes are quiet')
 // 长度也要变：Windows 上紧挨着的两次写入可能是同一个修改时间。
 writeFileSync(join(dir,'notes.md'),'new notes, longer')
 writeFileSync(join(dir,'other.txt'),'OUTSIDE_MARKER2')
 const r=await checkChanges(dir,base,{git:'pharness-missing-git',paths:'*.md'})
 assert.equal(r.changed,true)
 assert.deepEqual(r.files,['notes.md'])
 assert.equal(r.skippedSensitive,0)
 assert.match(r.evidence,/M notes\.md/)
 assert.match(r.evidence,/new notes/)
 assert.ok(!r.evidence.includes('other.txt')&&!r.evidence.includes('OUTSIDE_MARKER2'),'unmatched files never reach the evidence or snippets')
 // 通配命中敏感文件：只列名、标注跳过，绝不读内容。
 const prev=await takeSnapshot(dir,{git:'pharness-missing-git'})
 writeFileSync(join(dir,'.env'),'TOKEN='+KEY)
 const s=await checkChanges(dir,prev,{git:'pharness-missing-git',paths:'**'})
 assert.equal(s.changed,true)
 assert.equal(s.skippedSensitive,1)
 assert.match(s.evidence,/A \.env \[skipped-sensitive\]/)
 assert.match(s.evidence,/Sensitive files skipped \(names only, contents not read\): 1/)
 assert.ok(!s.evidence.includes(KEY)&&!s.evidence.includes('TOKEN='))
 assert.equal(evidenceHead(s),'Workdir changes: 1 file(s) (+1 -0) (skipped 1 sensitive file(s))\n- .env\nSee the task card for the full evidence.')
})

test('Directory snapshots detect added, modified and removed files and never read sensitive files',async t=>{
 const dir=folder(t)
 writeFileSync(join(dir,'keep.txt'),'keep')
 writeFileSync(join(dir,'old.txt'),'old')
 mkdirSync(join(dir,'node_modules'))
 writeFileSync(join(dir,'node_modules','skip.js'),'x')
 const first=await takeSnapshot(dir,{git:'pharness-missing-git'})
 const snap=JSON.parse(first)
 assert.equal(snap.kind,'dir')
 assert.deepEqual(snap.files.map(f=>f[0]),['keep.txt','old.txt'])
 assert.deepEqual(await checkChanges(dir,first,{git:'pharness-missing-git'}).then(r=>[r.changed,!!r.baseline]),[false,false])
 assert.equal((await checkChanges(dir,null,{git:'pharness-missing-git'})).baseline,true)
 writeFileSync(join(dir,'new.md'),'hello\npassword: hunter2-long\nworld')
 writeFileSync(join(dir,'keep.txt'),'keep changed')
 utimesSync(join(dir,'keep.txt'),new Date(),new Date(Date.now()+5000))
 rmSync(join(dir,'old.txt'))
 writeFileSync(join(dir,'.env'),'TOKEN='+KEY)
 writeFileSync(join(dir,'bin.dat'),Buffer.from([1,0,2,3]))
 const r=await checkChanges(dir,first,{git:'pharness-missing-git'})
 assert.equal(r.changed,true)
 assert.match(r.evidence,/^Workdir changes \(untrusted evidence\):\nDirectory snapshot: 3 added, 1 modified, 1 removed/)
 assert.match(r.evidence,/A \.env \[skipped-sensitive\]/)
 assert.match(r.evidence,/M keep\.txt/)
 assert.match(r.evidence,/D old\.txt/)
 assert.match(r.evidence,/--- new\.md\nhello\n\[redacted\]\nworld/)
 assert.ok(!r.evidence.includes(KEY)&&!r.evidence.includes('hunter2'))
 assert.ok(!r.evidence.includes('--- bin.dat'),'binary files are not quoted')
 const head=evidenceHead(r)
 assert.ok(head.length<=500)
 assert.match(head,/^Workdir changes: 5 file\(s\)/)
 // Same input gives the same evidence text (no timestamps).
 assert.equal((await checkChanges(dir,first,{git:'pharness-missing-git'})).evidence,r.evidence)
})

test('Directory walks honour file, depth and time budgets and skip links',async t=>{
 const dir=folder(t)
 for(let i=0;i<12;i++)writeFileSync(join(dir,'f'+String(i).padStart(2,'0')+'.txt'),String(i))
 let deep=dir
 for(let i=0;i<4;i++){deep=join(deep,'d'+i);mkdirSync(deep)}
 writeFileSync(join(deep,'deep.txt'),'deep')
 try{symlinkSync(join(dir,'f00.txt'),join(dir,'link.txt'))}catch{}
 const limited=JSON.parse(await takeSnapshot(dir,{git:'pharness-missing-git',maxFiles:5}))
 assert.equal(limited.files.length,5)
 assert.equal(limited.truncated,true)
 const shallow=JSON.parse(await takeSnapshot(dir,{git:'pharness-missing-git',maxDepth:2}))
 assert.equal(shallow.truncated,true)
 assert.ok(!shallow.files.some(f=>f[0].endsWith('deep.txt')))
 assert.ok(!shallow.files.some(f=>f[0]==='link.txt'),'symbolic links are skipped')
 const full=JSON.parse(await takeSnapshot(dir,{git:'pharness-missing-git'}))
 assert.ok(full.files.some(f=>f[0]==='d0/d1/d2/d3/deep.txt'))
 assert.equal(full.truncated,undefined)
 const timed=JSON.parse(await takeSnapshot(dir,{git:'pharness-missing-git',timeBudgetMs:-1}))
 assert.equal(timed.truncated,true)
 writeFileSync(join(dir,'zz-new.txt'),'new')
 // Files beyond a truncated snapshot are neither reported as added nor as removed.
 const r=await checkChanges(dir,JSON.stringify(limited),{git:'pharness-missing-git',maxFiles:5})
 assert.equal(r.changed,false)
 const big=await checkChanges(dir,JSON.stringify({v:1,kind:'dir',files:[]}),{git:'pharness-missing-git',maxFiles:5})
 assert.match(big.evidence,/Directory is large; only the first 5 files were checked\./)
})

test('Evidence never exceeds the limit and truncates lower-priority sections first',async t=>{
 const dir=folder(t)
 const first=await takeSnapshot(dir,{git:'pharness-missing-git'})
 for(let i=0;i<30;i++)writeFileSync(join(dir,'file-'+String(i).padStart(2,'0')+'-'+'n'.repeat(60)+'.txt'),'line\n'.repeat(400))
 const r=await checkChanges(dir,first,{git:'pharness-missing-git'})
 assert.ok(Array.from(r.evidence).length<=EVIDENCE_MAX)
 assert.match(r.evidence,/\[truncated\]$/)
 assert.ok(r.evidence.indexOf('Changed files:')<r.evidence.indexOf('File snippets:'))
})

test('Git snapshots: no change is quiet, commits and uncommitted edits produce diffs, secrets stay out',{skip:!hasGit&&'git not installed'},async t=>{
 const dir=repo(t)
 const base=await takeSnapshot(dir)
 const snap=JSON.parse(base)
 assert.equal(snap.kind,'git')
 assert.match(snap.head,/^[0-9a-f]{40}$/)
 assert.deepEqual(snap.dirty,[])
 assert.equal((await checkChanges(dir,base)).changed,false)
 // A clean new commit.
 writeFileSync(join(dir,'app.js'),'const a=2\nconst b=3\n')
 git(dir,'commit','-q','-am','second change')
 const committed=await checkChanges(dir,base)
 assert.equal(committed.changed,true)
 assert.match(committed.evidence,/Repository: git, base HEAD [0-9a-f]{7} -> [0-9a-f]{7}/)
 assert.match(committed.evidence,/Commits:\n[0-9a-f]+ second change/)
 assert.match(committed.evidence,/M app\.js \(\+2 -1\)/)
 assert.match(committed.evidence,/Diff:\n[\s\S]*\+const b=3/)
 // Uncommitted edits, untracked files, ignored and sensitive files.
 const after=committed.snapshot
 writeFileSync(join(dir,'app.js'),'const a=2\nconst token = "'+KEY+'"\n')
 writeFileSync(join(dir,'notes.md'),'todo\n')
 writeFileSync(join(dir,'ignored.txt'),'never '+KEY)
 writeFileSync(join(dir,'deploy.pem'),'-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n')
 const dirty=await checkChanges(dir,after)
 assert.equal(dirty.changed,true)
 assert.match(dirty.evidence,/M app\.js/)
 assert.match(dirty.evidence,/A notes\.md/)
 assert.match(dirty.evidence,/A deploy\.pem \[skipped-sensitive\]/)
 assert.match(dirty.evidence,/\[redacted\]/)
 assert.match(dirty.evidence,/--- notes\.md\ntodo/)
 assert.ok(!dirty.evidence.includes(KEY)&&!dirty.evidence.includes('ignored.txt')&&!dirty.evidence.includes('BEGIN PRIVATE'))
 assert.equal((await checkChanges(dir,dirty.snapshot)).changed,false,'the same dirty state is not reported twice')
})

test('Git path rules match relative to a workdir subfolder before diffs and skip sensitive files',{skip:!hasGit&&'git not installed'},async t=>{
 const dir=repo(t)
 mkdirSync(join(dir,'sub'))
 writeFileSync(join(dir,'sub','a.txt'),'one\n')
 writeFileSync(join(dir,'sub','b.md'),'md one\n')
 writeFileSync(join(dir,'root.txt'),'root one\n')
 git(dir,'add','.')
 git(dir,'commit','-q','-m','sub files')
 const sub=join(dir,'sub')
 const base=await takeSnapshot(sub)
 assert.equal(JSON.parse(base).kind,'git')
 writeFileSync(join(sub,'a.txt'),'two\n')
 writeFileSync(join(sub,'b.md'),'md two\n')
 writeFileSync(join(dir,'root.txt'),'root two\n')
 git(dir,'commit','-q','-am','change all')
 const r=await checkChanges(sub,base,{paths:'*.txt'})
 assert.equal(r.changed,true)
 assert.deepEqual(r.files,['sub/a.txt'],'the glob matches paths relative to the workdir, not the repository root')
 assert.equal(r.skippedSensitive,0)
 assert.match(r.evidence,/M sub\/a\.txt/)
 assert.match(r.evidence,/\+two/)
 assert.ok(!r.evidence.includes('b.md')&&!r.evidence.includes('root.txt'))
 assert.ok(!r.evidence.includes('md two')&&!r.evidence.includes('root two'),'unmatched committed files never reach stat or diff')
 const exact=await checkChanges(sub,base,{paths:'a.txt'})
 assert.deepEqual(exact.files,['sub/a.txt'])
 const prev=r.snapshot
 writeFileSync(join(sub,'a.txt'),'three\n')
 writeFileSync(join(sub,'.env'),'TOKEN='+KEY)
 const u=await checkChanges(sub,prev,{paths:'*'})
 assert.equal(u.changed,true)
 assert.deepEqual(u.files.slice().sort(),['sub/.env','sub/a.txt'])
 assert.equal(u.skippedSensitive,1)
 assert.match(u.evidence,/M sub\/a\.txt/)
 assert.match(u.evidence,/A sub\/\.env \[skipped-sensitive\]/)
 assert.ok(!u.evidence.includes(KEY)&&!u.evidence.includes('TOKEN='))
 writeFileSync(join(sub,'b.md'),'md three\n')
 const quiet=await checkChanges(sub,u.snapshot,{paths:'*.txt'})
 assert.equal(quiet.changed,false,'changes outside the path rules stay quiet and advance the snapshot')
})

test('A missing git executable falls back to directory snapshots inside a repository',{skip:!hasGit&&'git not installed'},async t=>{
 const dir=repo(t)
 const snap=JSON.parse(await takeSnapshot(dir,{git:'pharness-missing-git'}))
 assert.equal(snap.kind,'dir')
 assert.ok(snap.files.some(f=>f[0]==='app.js'))
 assert.ok(!snap.files.some(f=>f[0].startsWith('.git/')),'.git is ignored')
 // Switching kinds is treated as a new baseline, not as a change.
 assert.equal((await checkChanges(dir,JSON.stringify(snap))).baseline,true)
})
