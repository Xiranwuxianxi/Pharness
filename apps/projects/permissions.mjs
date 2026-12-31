// 项目目录里的永久授权：<已选定文件夹>/.pharness/permissions.json
// 只覆盖「可以在首次确认后永久放行」的能力。硬禁止项（自动提交/推送、安装、发布、提权、登录绕过、
// 私密数据外发、访问本机或内网地址）永远不在这里，策略判定先于本文件。
import {existsSync,lstatSync,mkdirSync,readFileSync,renameSync,writeFileSync} from 'node:fs'
import {createHash} from 'node:crypto'
import {join} from 'node:path'

export const PERM_DIR='.pharness'
export const PERM_FILE='permissions.json'
export const PERM_VERSION=1
export const PERM_MAX_BYTES=65536
export const PERM_MAX_ENTRIES=200
export const PERM_KEY_MAX=120
// 目前只有命令执行有「首次确认」入口；联网出站与改文件故意不放进来（见 docs/design/v0.36.md）。
export const PERM_CAPS=['command']

const empty=()=>({version:PERM_VERSION,allow:Object.fromEntries(PERM_CAPS.map(c=>[c,[]]))})

function cleanKeys(list){
  if(list===undefined)return []
  if(!Array.isArray(list))throw Error('永久授权的条目必须是数组')
  const out=[]
  for(const raw of list){
    if(typeof raw!=='string')throw Error('永久授权的条目必须是字符串')
    const key=raw.trim()
    if(!key)continue
    if(key.length>PERM_KEY_MAX)throw Error('永久授权的条目过长')
    if(/[\u0000-\u001f]/.test(key))throw Error('永久授权的条目不能换行')
    if(!out.includes(key))out.push(key)
    if(out.length>PERM_MAX_ENTRIES)throw Error('永久授权的条目过多')
  }
  return out
}

export function parsePermissions(text){
  let data
  try{data=JSON.parse(String(text??''))}catch{throw Error('永久授权文件不是合法的 JSON')}
  if(!data||typeof data!=='object'||Array.isArray(data))throw Error('永久授权文件的格式不正确')
  if(data.version!==undefined&&data.version!==PERM_VERSION)throw Error('永久授权文件的版本不支持')
  const allow=data.allow&&typeof data.allow==='object'&&!Array.isArray(data.allow)?data.allow:{}
  const out=empty()
  for(const cap of PERM_CAPS)out.allow[cap]=cleanKeys(allow[cap])
  return out
}

export function permits(perms,cap,key){
  return !!perms&&PERM_CAPS.includes(cap)&&Array.isArray(perms.allow?.[cap])&&perms.allow[cap].includes(key)
}

function withKey(perms,cap,key,add){
  if(!PERM_CAPS.includes(cap))throw Error('不支持的授权类型')
  const next=parsePermissions(JSON.stringify(perms??empty()))
  const k=String(key??'').trim()
  if(!k||k.length>PERM_KEY_MAX)throw Error('永久授权的条目不正确')
  const list=next.allow[cap]
  next.allow[cap]=add?(list.includes(k)?list:[...list,k]):list.filter(x=>x!==k)
  return next
}

export const grant=(perms,cap,key)=>withKey(perms,cap,key,true)
export const revoke=(perms,cap,key)=>withKey(perms,cap,key,false)

export const permissionPath=dir=>join(dir,PERM_DIR,PERM_FILE)

/** 读不到或读不懂时返回空授权并带上原因：授权文件坏了只会让命令重新询问，不会放行。 */
export function readPermissions(dir){
  if(!dir)return {path:'',permissions:empty(),error:null}
  const file=permissionPath(dir)
  try{
    const st=lstatSync(file)
    if(st.isSymbolicLink()||!st.isFile())throw Error('永久授权文件不是普通文件')
    if(st.size>PERM_MAX_BYTES)throw Error('永久授权文件过大')
    return {path:file,permissions:parsePermissions(readFileSync(file,'utf8')),error:null}
  }catch(e){
    if(e?.code==='ENOENT')return {path:file,permissions:empty(),error:null}
    return {path:file,permissions:empty(),error:e?.message??'永久授权文件读不出来'}
  }
}

export function writePermissions(dir,perms){
  if(!dir)throw Error('还没有选定文件夹，不能保存永久授权')
  const folder=join(dir,PERM_DIR)
  const st=existsSync(folder)?lstatSync(folder):null
  if(st&&(st.isSymbolicLink()||!st.isDirectory()))throw Error('授权目录不是普通文件夹')
  if(!st)mkdirSync(folder,{recursive:true})
  const file=join(folder,PERM_FILE)
  const cur=existsSync(file)?lstatSync(file):null
  if(cur&&(cur.isSymbolicLink()||!cur.isFile()))throw Error('永久授权文件不是普通文件')
  const next=parsePermissions(JSON.stringify(perms??empty()))
  const tmp=file+'.tmp'
  writeFileSync(tmp,JSON.stringify(next,null,2)+'\n','utf8')
  renameSync(tmp,file)
  return {path:file,permissions:next}
}

/**
 * 只认在这台电脑上点过同意的授权：写入时在本机记下内容摘要，读取时核对。
 * 下载来的文件夹可以自带一份授权文件，不核对就等于替用户同意了里面的命令。
 */
export function createFolderPermissions({get,set}){
  const digest=perms=>createHash('sha256').update(JSON.stringify(PERM_CAPS.map(c=>[c,[...(perms.allow?.[c]??[])].sort()]))).digest('hex')
  return {
    read(dir){
      const saved=readPermissions(dir)
      if(!PERM_CAPS.some(c=>saved.permissions.allow[c].length)||get(dir)===digest(saved.permissions))return saved
      return {...saved,permissions:empty(),error:'这个文件夹自带的命令授权不是在这台电脑上同意的，已忽略'}
    },
    write(dir,perms){const wrote=writePermissions(dir,perms);set(dir,digest(wrote.permissions));return wrote}
  }
}
