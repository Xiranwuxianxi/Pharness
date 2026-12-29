// 项目体积来源与可清理项：只统计，不删除、不移动、不改写任何文件。
// 目的不是承诺“零增长”，而是把体积来自哪里、哪些是构建/依赖缓存如实列出来，
// 由用户自己决定要不要清。源码和未提交改动永远不会出现在可清理清单里。
import {lstat,readdir} from 'node:fs/promises'
import {join} from 'node:path'

export const USAGE_LIMITS={maxEntries:40000,maxDepth:24}

// 只有依赖、构建产物和缓存会被标成“可清理”；其余一律按普通来源统计。
const CLEANABLE=new Map([
  ['node_modules','依赖目录'],
  ['target','构建输出'],
  ['dist','构建输出'],
  ['build','构建输出'],
  ['out','构建输出'],
  ['.next','构建缓存'],
  ['.nuxt','构建缓存'],
  ['.turbo','构建缓存'],
  ['.parcel-cache','构建缓存'],
  ['.cache','缓存目录'],
  ['.pytest_cache','测试缓存'],
  ['__pycache__','Python 缓存'],
  ['coverage','覆盖率报告'],
  ['.gradle','构建缓存'],
])

const isCleanable=name=>CLEANABLE.get(String(name).toLowerCase())??null

/**
 * 统计一个目录的体积来源。
 * 返回 {path,bytes,files,entries,truncated,limits,top,cleanable}：
 * - top：一级子项按字节排序的前几项，说明体积主要来自哪里；
 * - cleanable：依赖/构建/缓存目录，含相对路径、字节数与原因；
 * - truncated：超出扫描上限时如实置位，此时数字是下限而不是准确值。
 * 符号链接不跟随、不计入，避免把项目外的体积算进来。
 */
export async function projectUsage(root){
  const state={entries:0,truncated:false,top:new Map(),cleanable:new Map()}
  const total={bytes:0,files:0}
  await walk(root,'',0,total,state)
  const bySize=(a,b)=>b.bytes-a.bytes
  return {
    path:root,
    bytes:total.bytes,
    files:total.files,
    entries:state.entries,
    truncated:state.truncated,
    limits:{...USAGE_LIMITS},
    top:[...state.top.values()].sort(bySize).slice(0,8),
    cleanable:[...state.cleanable.values()].sort(bySize).slice(0,12),
  }
}

async function walk(dir,rel,depth,acc,state){
  if(depth>USAGE_LIMITS.maxDepth){state.truncated=true;return}
  let items
  try{items=await readdir(dir,{withFileTypes:true})}
  catch{return} // 读不到就跳过：只统计，不因为一个无权限子目录让整次统计失败
  for(const item of items){
    if(state.entries>=USAGE_LIMITS.maxEntries){state.truncated=true;return}
    state.entries++
    const abs=join(dir,item.name),childRel=rel?rel+'/'+item.name:item.name
    let st
    try{st=await lstat(abs)}catch{continue}
    if(st.isSymbolicLink())continue
    if(st.isDirectory()){
      const sub={bytes:0,files:0}
      await walk(abs,childRel,depth+1,sub,state)
      acc.bytes+=sub.bytes;acc.files+=sub.files
      if(depth===0)state.top.set(item.name,{name:item.name,bytes:sub.bytes,files:sub.files})
      const reason=isCleanable(item.name)
      if(reason)state.cleanable.set(childRel,{path:childRel,bytes:sub.bytes,files:sub.files,reason})
    }else if(st.isFile()){
      acc.bytes+=st.size;acc.files++
      if(depth===0)state.top.set(item.name,{name:item.name,bytes:st.size,files:1})
    }
  }
}

/** 给人看的字节数；不追求精确，只求一眼能比大小。 */
export function formatBytes(bytes){
  const n=Number(bytes)||0
  if(n<1024)return n+' B'
  const units=['KB','MB','GB','TB']
  let value=n/1024,i=0
  while(value>=1024&&i<units.length-1){value/=1024;i++}
  return (value>=10?value.toFixed(0):value.toFixed(1))+' '+units[i]
}
