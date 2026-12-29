// Git worktree isolation for parallel agent tasks. All git calls use execFile (no shell).
import {execFile} from 'node:child_process'
import {existsSync} from 'node:fs'
import {mkdir,realpath,stat} from 'node:fs/promises'
import {dirname,isAbsolute,join,relative,resolve} from 'node:path'
import {promisify} from 'node:util'

const execFileAsync=promisify(execFile)
const ID=/^[a-z0-9][a-z0-9-]{0,48}$/
const BRANCH_PREFIX='pharness-wt-'
const REF_PREFIX='refs/heads/'+BRANCH_PREFIX
const REF=/^(?!-)[A-Za-z0-9][A-Za-z0-9._/~^@+-]{0,199}$/
const TIMEOUT_SHORT=10000
const TIMEOUT_WORKTREE=60000
const MAX_BUFFER=2*1024*1024
const MAX_STAT_CHARS=64*1024
const MAX_STATUS_CHARS=256*1024
const MAX_FILES=500
const GIT_ENV={...process.env,GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'}
const fail=(code,extra={})=>{throw Object.assign(Error(code),{code,...extra})}

function gitOpts(timeout,maxBuffer=MAX_BUFFER){
 return {encoding:'utf8',windowsHide:true,timeout,maxBuffer,shell:false,env:GIT_ENV}
}

async function git(repoDir,args,{timeout=TIMEOUT_SHORT,maxBuffer=MAX_BUFFER}={}){
 if(typeof repoDir!=='string'||!repoDir)fail('bad_path')
 const {stdout,stderr}=await execFileAsync('git',['-C',repoDir,...args],gitOpts(timeout,maxBuffer))
 return {stdout:String(stdout??''),stderr:String(stderr??'')}
}

function assertId(id){
 if(typeof id!=='string'||!ID.test(id))fail('bad_id')
 return id
}

function assertRef(baseRef){
 if(typeof baseRef!=='string'||!baseRef||baseRef.startsWith('-')||baseRef.includes('..')||!REF.test(baseRef))fail('bad_ref')
 return baseRef
}

function branchOf(id){return BRANCH_PREFIX+id}

function fold(p){return process.platform==='win32'?p.toLowerCase():p}

function samePath(a,b){
 try{return fold(resolve(a))===fold(resolve(b))}catch{return false}
}

function isInside(base,target){
 const rel=relative(resolve(base),resolve(target))
 if(!rel||rel==='.')return false
 if(isAbsolute(rel))return false
 const parts=rel.split(/[\\/]/)
 return parts.every(p=>p&&p!=='..')
}

async function realOrResolve(path){
 try{return await realpath(path)}catch{return resolve(path)}
}

function cap(text,limit){
 const s=String(text??'')
 return s.length<=limit?s:s.slice(0,limit)
}

function parsePorcelain(text){
 const items=[]
 let cur=null
 const flush=()=>{
  if(!cur)return
  const branch=cur.branch
  items.push({
   path:cur.path,
   head:cur.head,
   branch,
   detached:cur.detached,
   managed:typeof branch==='string'&&branch.startsWith(REF_PREFIX)
  })
  cur=null
 }
 for(const raw of String(text??'').split(/\r?\n/)){
  const line=raw
  if(!line){flush();continue}
  if(line.startsWith('worktree ')){
   flush()
   cur={path:line.slice(9),head:null,branch:null,detached:false}
   continue
  }
  if(!cur)continue
  if(line.startsWith('HEAD '))cur.head=line.slice(5)
  else if(line.startsWith('branch '))cur.branch=line.slice(7)
  else if(line==='detached')cur.detached=true
 }
 flush()
 return items
}

function parseStatus(text){
 const files=[]
 for(const raw of cap(text,MAX_STATUS_CHARS).split(/\r?\n/)){
  if(!raw||files.length>=MAX_FILES)continue
  if(raw.length<4)continue
  const status=raw.slice(0,2)
  let path=raw.slice(3)
  const arrow=path.indexOf(' -> ')
  if(arrow>=0)path=path.slice(arrow+4)
  if(path.startsWith('"')&&path.endsWith('"'))path=path.slice(1,-1)
  files.push({path,status,untracked:status==='??',modified:status.includes('M')||status.includes('A')||status.includes('D')||status.includes('R')||status.includes('C')})
 }
 return files
}

async function findListed(repoDir,wtPath){
 const listed=await listWorktrees(repoDir)
 const want=await realOrResolve(wtPath)
 for(const item of listed){
  const got=await realOrResolve(item.path)
  if(samePath(got,want)||samePath(item.path,wtPath))return item
 }
 return null
}

/**
 * True when dir is inside a Git working tree. Never throws.
 */
export async function isGitRepo(dir){
 try{
  if(typeof dir!=='string'||!dir)return false
  const st=await stat(dir)
  if(!st.isDirectory())return false
  const {stdout}=await git(dir,['rev-parse','--is-inside-work-tree'],{timeout:TIMEOUT_SHORT})
  return stdout.trim()==='true'
 }catch{return false}
}

/**
 * Create an isolated worktree on branch pharness-wt-<id> under baseDir.
 */
export async function createWorktree({repoDir,id,baseDir,baseRef='HEAD'}={}){
 assertId(id)
 assertRef(baseRef)
 if(typeof repoDir!=='string'||!repoDir)fail('bad_path')
 if(typeof baseDir!=='string'||!baseDir)fail('bad_path')
 if(!(await isGitRepo(repoDir)))fail('not_git')

 const baseResolved=resolve(baseDir)
 const targetResolved=resolve(baseResolved,id)
 if(!isInside(baseResolved,targetResolved))fail('path_escape')

 await mkdir(baseResolved,{recursive:true})
 const realBase=await realpath(baseResolved)
 const target=join(realBase,id)
 if(!isInside(realBase,target))fail('path_escape')
 if(existsSync(target))fail('exists')

 const parent=dirname(target)
 if(!samePath(await realOrResolve(parent),realBase)&&!isInside(realBase,parent)&&!samePath(parent,realBase))fail('path_escape')

 const branch=branchOf(id)
 try{
  await git(repoDir,['worktree','add','-b',branch,target,baseRef],{timeout:TIMEOUT_WORKTREE})
 }catch(e){
  fail('git_failed',{cause:e,stderr:String(e.stderr??e.message??'')})
 }
 return {id,branch,path:target,baseRef,createdAt:new Date().toISOString()}
}

/**
 * Parse `git worktree list --porcelain` for repoDir.
 */
export async function listWorktrees(repoDir){
 if(typeof repoDir!=='string'||!repoDir)fail('bad_path')
 if(!(await isGitRepo(repoDir)))fail('not_git')
 try{
  const {stdout}=await git(repoDir,['worktree','list','--porcelain'],{timeout:TIMEOUT_SHORT,maxBuffer:MAX_BUFFER})
  return parsePorcelain(stdout)
 }catch(e){
  if(e.code==='not_git'||e.code==='bad_path')throw e
  fail('git_failed',{cause:e,stderr:String(e.stderr??e.message??'')})
 }
}

/**
 * Report working-tree changes in a worktree: status files plus `git diff --stat`.
 */
export async function diffWorktree(wtPath,{baseRef='HEAD'}={}){
 assertRef(baseRef)
 if(typeof wtPath!=='string'||!wtPath)fail('bad_path')
 if(!(await isGitRepo(wtPath)))fail('not_git')
 try{
  const [{stdout:statOut},{stdout:statusOut}]=await Promise.all([
   git(wtPath,['diff','--stat',baseRef],{timeout:TIMEOUT_SHORT,maxBuffer:MAX_BUFFER}),
   git(wtPath,['status','--short'],{timeout:TIMEOUT_SHORT,maxBuffer:MAX_BUFFER})
  ])
  return {files:parseStatus(statusOut),stat:cap(statOut,MAX_STAT_CHARS)}
 }catch(e){
  if(e.code==='not_git'||e.code==='bad_path'||e.code==='bad_ref')throw e
  fail('git_failed',{cause:e,stderr:String(e.stderr??e.message??'')})
 }
}

/**
 * Remove a managed pharness-wt-* worktree. Refuses the main repo and unmanaged branches.
 */
export async function removeWorktree({repoDir,id,wtPath,deleteBranch=true,force=false}={}){
 assertId(id)
 if(typeof repoDir!=='string'||!repoDir)fail('bad_path')
 if(typeof wtPath!=='string'||!wtPath)fail('bad_path')
 if(!(await isGitRepo(repoDir)))fail('not_git')

 const resolvedWt=resolve(wtPath)
 const resolvedRepo=resolve(repoDir)
 if(samePath(resolvedWt,resolvedRepo))fail('not_managed')
 if(wtPath.includes('\0')||resolvedWt.split(/[\\/]/).includes('..'))fail('path_escape')

 const realRepo=await realOrResolve(repoDir)
 const realWt=await realOrResolve(wtPath)
 if(samePath(realWt,realRepo))fail('not_managed')

 const listed=await findListed(repoDir,wtPath)
 if(!listed)fail('not_found')
 if(!listed.managed)fail('not_managed')
 const expected=REF_PREFIX+id
 if(listed.branch!==expected)fail('not_managed')
 if(samePath(listed.path,repoDir)||samePath(await realOrResolve(listed.path),realRepo))fail('not_managed')

 const removeArgs=['worktree','remove']
 if(force===true)removeArgs.push('--force')
 removeArgs.push(listed.path)
 try{
  await git(repoDir,removeArgs,{timeout:TIMEOUT_WORKTREE})
 }catch(e){
  fail('git_failed',{cause:e,stderr:String(e.stderr??e.message??'')})
 }

 let branchDeleted=false
 if(deleteBranch===true){
  const flag=force===true?'-D':'-d'
  try{
   await git(repoDir,['branch',flag,branchOf(id)],{timeout:TIMEOUT_SHORT})
   branchDeleted=true
  }catch(e){
   fail('git_failed',{cause:e,stderr:String(e.stderr??e.message??'')})
  }
 }
 return {removed:true,branchDeleted}
}
