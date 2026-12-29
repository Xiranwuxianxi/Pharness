import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {createWorktree,diffWorktree,isGitRepo,listWorktrees,removeWorktree} from './worktree.mjs'

const code=c=>e=>e.code===c
const nl=s=>String(s).replace(/\r\n/g,'\n')

function git(dir,args){
 return execFileSync('git',['-c','user.name=Test','-c','user.email=test@example.invalid','-c','commit.gpgsign=false','-c','core.autocrlf=false',...args],{cwd:dir,encoding:'utf8',windowsHide:true,shell:false})
}

function setup(t){
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'pharness-wt-'))
 const repo=join(root,'repo'),baseDir=join(root,'worktrees'),plain=join(root,'plain')
 mkdirSync(repo,{recursive:true})
 mkdirSync(plain,{recursive:true})
 git(repo,['init','-q','-b','main'])
 writeFileSync(join(repo,'README.md'),'main\n')
 writeFileSync(join(repo,'keep.txt'),'keep\n')
 git(repo,['add','README.md','keep.txt'])
 git(repo,['commit','-q','-m','init'])
 t.after(()=>{
  try{
   const listed=execFileSync('git',['-C',repo,'worktree','list','--porcelain'],{encoding:'utf8',windowsHide:true,shell:false})
   for(const line of listed.split(/\r?\n/)){
    if(!line.startsWith('worktree '))continue
    const p=line.slice(9)
    if(p.replace(/\\/g,'/').toLowerCase()===repo.replace(/\\/g,'/').toLowerCase())continue
    try{execFileSync('git',['-C',repo,'worktree','remove','--force',p],{windowsHide:true,shell:false})}catch{}
   }
  }catch{}
  rmSync(root,{recursive:true,force:true,maxRetries:8,retryDelay:50})
 })
 return {root,repo,baseDir,plain}
}

test('isGitRepo is true for a git repo and false for a plain directory',async t=>{
 const f=setup(t)
 assert.equal(await isGitRepo(f.repo),true)
 assert.equal(await isGitRepo(f.plain),false)
 assert.equal(await isGitRepo(join(f.root,'missing')),false)
 assert.equal(await isGitRepo(''),false)
 assert.equal(await isGitRepo(null),false)
})

test('createWorktree creates a real branch and isolated directory without modifying main repo files',async t=>{
 const f=setup(t)
 const before=nl(readFileSync(join(f.repo,'README.md'),'utf8'))
 const created=await createWorktree({repoDir:f.repo,id:'task1',baseDir:f.baseDir})
 assert.equal(created.id,'task1')
 assert.equal(created.branch,'pharness-wt-task1')
 assert.equal(created.baseRef,'HEAD')
 assert.equal(typeof created.createdAt,'string')
 assert.equal(existsSync(created.path),true)
 assert.equal(nl(readFileSync(join(created.path,'README.md'),'utf8')),'main\n')
 assert.equal(nl(readFileSync(join(f.repo,'README.md'),'utf8')),before)
 const branches=git(f.repo,['branch','--list','pharness-wt-task1']).trim()
 assert.match(branches,/pharness-wt-task1/)
 const head=git(created.path,['rev-parse','--abbrev-ref','HEAD']).trim()
 assert.equal(head,'pharness-wt-task1')
 writeFileSync(join(created.path,'README.md'),'changed-in-worktree\n')
 assert.equal(nl(readFileSync(join(f.repo,'README.md'),'utf8')),'main\n')
})

test('createWorktree rejects invalid id, non-git repo, unsafe baseRef, and path traversal',async t=>{
 const f=setup(t)
 await assert.rejects(createWorktree({repoDir:f.repo,id:'Bad_ID',baseDir:f.baseDir}),code('bad_id'))
 await assert.rejects(createWorktree({repoDir:f.repo,id:'../escape',baseDir:f.baseDir}),code('bad_id'))
 await assert.rejects(createWorktree({repoDir:f.repo,id:'',baseDir:f.baseDir}),code('bad_id'))
 await assert.rejects(createWorktree({repoDir:f.plain,id:'ok',baseDir:f.baseDir}),code('not_git'))
 await assert.rejects(createWorktree({repoDir:f.repo,id:'ok',baseDir:f.baseDir,baseRef:'-evil'}),code('bad_ref'))
 await assert.rejects(createWorktree({repoDir:f.repo,id:'ok',baseDir:f.baseDir,baseRef:'HEAD;rm'}),code('bad_ref'))
 await assert.rejects(createWorktree({repoDir:f.repo,id:'ok',baseDir:f.baseDir,baseRef:'foo/../bar'}),code('bad_ref'))
})

test('parallel edits in 2 worktrees do not interfere with each other or main',async t=>{
 const f=setup(t)
 const a=await createWorktree({repoDir:f.repo,id:'alpha',baseDir:f.baseDir})
 const b=await createWorktree({repoDir:f.repo,id:'beta',baseDir:f.baseDir})
 writeFileSync(join(a.path,'README.md'),'from-alpha\n')
 writeFileSync(join(a.path,'only-alpha.txt'),'alpha\n')
 writeFileSync(join(b.path,'README.md'),'from-beta\n')
 writeFileSync(join(b.path,'only-beta.txt'),'beta\n')
 assert.equal(nl(readFileSync(join(a.path,'README.md'),'utf8')),'from-alpha\n')
 assert.equal(nl(readFileSync(join(b.path,'README.md'),'utf8')),'from-beta\n')
 assert.equal(existsSync(join(a.path,'only-beta.txt')),false)
 assert.equal(existsSync(join(b.path,'only-alpha.txt')),false)
 assert.equal(nl(readFileSync(join(f.repo,'README.md'),'utf8')),'main\n')
 assert.equal(existsSync(join(f.repo,'only-alpha.txt')),false)
 assert.equal(existsSync(join(f.repo,'only-beta.txt')),false)
 assert.equal(nl(readFileSync(join(f.repo,'keep.txt'),'utf8')),'keep\n')
})

test('listWorktrees accurately flags managed vs main worktree',async t=>{
 const f=setup(t)
 const created=await createWorktree({repoDir:f.repo,id:'listed',baseDir:f.baseDir})
 const list=await listWorktrees(f.repo)
 assert.ok(list.length>=2)
 const main=list.find(w=>w.branch==='refs/heads/main'||(!w.managed&&!w.detached&&w.branch&&!w.branch.startsWith('refs/heads/pharness-wt-')))
 const managed=list.find(w=>w.branch==='refs/heads/pharness-wt-listed')
 assert.ok(main,'main worktree is listed')
 assert.equal(main.managed,false)
 assert.ok(managed,'managed worktree is listed')
 assert.equal(managed.managed,true)
 assert.equal(managed.detached,false)
 assert.equal(typeof managed.head,'string')
 assert.equal(managed.head.length>=7,true)
 const managedResolved=realpathSync.native(created.path)
 const listedResolved=realpathSync.native(managed.path)
 assert.equal(listedResolved.toLowerCase(),managedResolved.toLowerCase())
})

test('diffWorktree shows modified and untracked files accurately',async t=>{
 const f=setup(t)
 const created=await createWorktree({repoDir:f.repo,id:'diffy',baseDir:f.baseDir})
 writeFileSync(join(created.path,'README.md'),'edited\n')
 writeFileSync(join(created.path,'fresh.txt'),'new\n')
 const diff=await diffWorktree(created.path)
 const paths=diff.files.map(x=>x.path.replace(/\\/g,'/')).sort()
 assert.ok(paths.includes('README.md'))
 assert.ok(paths.includes('fresh.txt'))
 const readme=diff.files.find(x=>x.path.replace(/\\/g,'/')==='README.md')
 const fresh=diff.files.find(x=>x.path.replace(/\\/g,'/')==='fresh.txt')
 assert.equal(readme.untracked,false)
 assert.equal(fresh.untracked,true)
 assert.equal(fresh.status,'??')
 assert.match(diff.stat,/README\.md/)
 assert.equal(typeof diff.stat,'string')
 await assert.rejects(diffWorktree(created.path,{baseRef:'-nope'}),code('bad_ref'))
})

test('removeWorktree refuses non-managed branch, invalid id, and path traversal',async t=>{
 const f=setup(t)
 const created=await createWorktree({repoDir:f.repo,id:'safe',baseDir:f.baseDir})
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'safe',wtPath:f.repo}),code('not_managed'))
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'../x',wtPath:created.path}),code('bad_id'))
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'SAFE',wtPath:created.path}),code('bad_id'))
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'safe',wtPath:join(f.baseDir,'..','repo')}),code('not_managed'))
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'other',wtPath:created.path}),code('not_managed'))
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'safe',wtPath:join(f.baseDir,'missing')}),code('not_found'))
 assert.equal(existsSync(created.path),true)
 assert.equal(existsSync(join(f.repo,'README.md')),true)
 assert.match(git(f.repo,['branch','--list','pharness-wt-safe']),/pharness-wt-safe/)
})

test('removeWorktree cleanly removes worktree and deletes managed branch',async t=>{
 const f=setup(t)
 const created=await createWorktree({repoDir:f.repo,id:'gone',baseDir:f.baseDir})
 assert.equal(existsSync(created.path),true)
 const result=await removeWorktree({repoDir:f.repo,id:'gone',wtPath:created.path})
 assert.deepEqual(result,{removed:true,branchDeleted:true})
 assert.equal(existsSync(created.path),false)
 assert.equal(git(f.repo,['branch','--list','pharness-wt-gone']).trim(),'')
 const list=await listWorktrees(f.repo)
 assert.equal(list.some(w=>w.branch==='refs/heads/pharness-wt-gone'),false)
 assert.equal(nl(readFileSync(join(f.repo,'README.md'),'utf8')),'main\n')
})

test('removeWorktree with force deletes a dirty managed worktree and its branch',async t=>{
 const f=setup(t)
 const created=await createWorktree({repoDir:f.repo,id:'dirty',baseDir:f.baseDir})
 writeFileSync(join(created.path,'README.md'),'dirty\n')
 await assert.rejects(removeWorktree({repoDir:f.repo,id:'dirty',wtPath:created.path,force:false}))
 const result=await removeWorktree({repoDir:f.repo,id:'dirty',wtPath:created.path,force:true})
 assert.deepEqual(result,{removed:true,branchDeleted:true})
 assert.equal(existsSync(created.path),false)
 assert.equal(git(f.repo,['branch','--list','pharness-wt-dirty']).trim(),'')
})
