// 这一轮做出来的文件：按运行起止时间看工作文件夹里哪些文件变了。
// 外部助手不会报告它改了什么，只有文件自己的时间是事实；所以不区分是谁改的。
import {spawn} from 'node:child_process'
import {readdir,stat} from 'node:fs/promises'
import {dirname,join} from 'node:path'
import {allowedPath,filePath} from './workbench.mjs'

const MAX_SEEN=6000,MAX_DEPTH=8,MAX_MS=1500,SLACK=1500
/** 已经知道是哪些文件时传 paths，只核对它们还在不在。最近改动的在前，最多 limit 个；文件夹太大时到时间就停，complete 为假。 */
export async function listMade(root,{since,until=Infinity,paths=null,limit=12,now=Date.now}={}){
 const found=[],from=now();let seen=0,complete=true
 const read=list=>Promise.all(list.map(path=>stat(join(root,path)).then(s=>s.isFile()?{path,size:s.size,at:s.mtimeMs}:null,()=>null)))
 if(paths){const files=(await read(paths.filter(allowedPath))).filter(Boolean);return {files:files.slice(0,limit),total:files.length,complete}}
 const queue=[['',0]]
 while(queue.length){
  const [rel,depth]=queue.shift()
  let list;try{list=await readdir(join(root,rel),{withFileTypes:true})}catch{continue}
  const files=[]
  for(const e of list){
   const path=rel?rel+'/'+e.name:e.name
   if(++seen>MAX_SEEN||now()-from>MAX_MS){complete=false;queue.length=0;break}
   if(!allowedPath(path))continue
   if(e.isDirectory()){if(depth<MAX_DEPTH)queue.push([path,depth+1])}
   else if(e.isFile())files.push(path)
  }
  for(const s of await read(files))
   if(s&&s.at>=since-SLACK&&s.at<=until+SLACK)found.push(s)
 }
 found.sort((a,b)=>b.at-a.at)
 return {files:found.slice(0,limit),total:found.length,complete}
}
/** 在系统的文件管理器里选中这个文件；只传路径参数，不经过命令行解释。 */
export async function revealFile(root,path,{platform=process.platform,run=spawn}={}){
 const target=await filePath(root,path)
 const [cmd,args]=platform==='win32'?['explorer.exe',['/select,'+target]]:platform==='darwin'?['open',['-R',target]]:['xdg-open',[dirname(target)]]
 run(cmd,args,{detached:true,stdio:'ignore'}).on('error',()=>{}).unref()
 return {ok:true}
}
