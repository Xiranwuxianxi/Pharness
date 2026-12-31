// 离线认字：扫描版 PDF 和图片里没有文字层，用系统自带的识别把它们变成文字，不联网也不下载。
import {execFile,spawn} from 'node:child_process'
import {readFileSync} from 'node:fs'
import {mkdtemp,readdir,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {promisify} from 'node:util'

const run=promisify(execFile),bad=code=>Object.assign(Error(code),{code})
export const isPicture=name=>/\.(?:png|jpe?g|webp|bmp|gif|tiff?|heic)$/i.test(name)
const clean=s=>s.replace(/\r/g,'').replace(/(?<=[\p{Script=Han}，。、；：？！“”（）《》])[ \t]+(?=[\p{Script=Han}，。、；：？！“”（）《》])/gu,'').trim()

function stream(cmd,args,env,{signal,onLine,timeoutMs}){
 return new Promise((resolve,reject)=>{
  const child=spawn(cmd,args,{env:{...process.env,...env},stdio:['ignore','pipe','ignore'],windowsHide:true})
  let rest='',timer=setTimeout(()=>child.kill(),timeoutMs)
  const stop=()=>child.kill();signal?.addEventListener('abort',stop,{once:true})
  child.stdout.setEncoding('utf8').on('data',d=>{rest+=d;const lines=rest.split('\n');rest=lines.pop();lines.forEach(onLine)})
  child.on('error',()=>{clearTimeout(timer);reject(bad('no_ocr'))})
  child.on('close',()=>{clearTimeout(timer);signal?.removeEventListener('abort',stop);if(rest.trim())onLine(rest);signal?.aborted?reject(signal.reason):resolve()})
 })
}

/** recognize(path,pages)：pages 为页码数组（PDF）或 null（图片）；返回 Map(页码→文字)，时间到了就交回已认出的部分。 */
export function createOcr({platform=process.platform,workers=3}={}){
 async function tesseract(path,pages,{signal,timeoutMs}){
  const out=new Map(),until=Date.now()+timeoutMs,dir=await mkdtemp(join(tmpdir(),'ph-ocr-'))
  const read=async image=>{
   for(const lang of ['chi_sim+eng','eng'])try{return clean((await run('tesseract',[image,'stdout','-l',lang],{signal,timeout:60000,maxBuffer:4e6})).stdout)}catch(e){if(signal?.aborted)throw e;if(e.code==='ENOENT')throw bad('no_ocr')}
   throw bad('no_ocr')
  }
  try{
   if(!pages){out.set(1,await read(path));return out}
   for(const n of pages){
    if(Date.now()>until)break
    try{await run('pdftoppm',['-r','200','-png','-f',String(n),'-l',String(n),path,join(dir,'p'+n)],{signal,timeout:60000})}catch(e){if(signal?.aborted)throw e;throw bad('no_ocr')}
    const made=(await readdir(dir)).find(f=>f.startsWith('p'+n+'-'));out.set(n,made?await read(join(dir,made)):'')
   }
   return out
  }finally{await rm(dir,{recursive:true,force:true})}
 }
 return async function recognize(path,pages=null,{signal,timeoutMs=45000}={}){
  if(platform!=='win32'&&platform!=='darwin')return tesseract(path,pages,{signal,timeoutMs})
  const out=new Map();let missing=false
  const line=l=>{let o;try{o=JSON.parse(l)}catch{return}if(o.error==='no_ocr')missing=true;else if(o.page)out.set(o.page,clean(Buffer.from(o.text??'','base64').toString('utf8')))}
  // 交错分给几个进程，前面的页先认出来。
  const n=pages?Math.max(1,Math.min(workers,Math.ceil(pages.length/2))):1,lots=pages?Array.from({length:n},(_,i)=>pages.filter((_,j)=>j%n===i)):[null]
  const script=platform==='win32'?readFileSync(new URL('./ocr-doc.ps1',import.meta.url),'utf8').replace(/^\uFEFF?#.*\r?\n/,''):''
  // 有一个进程起不来就停掉同一批的，不留它们空跑。
  const halt=new AbortController(),both=signal?AbortSignal.any([signal,halt.signal]):halt.signal
  try{await Promise.all(lots.map(lot=>stream(...(platform==='win32'?['powershell.exe',['-NoProfile','-NonInteractive','-Command',script]]:['osascript',['-l','JavaScript',fileURLToPath(new URL('./ocr-doc.js',import.meta.url))]]),{PHARNESS_DOC:path,PHARNESS_PAGES:lot?.join(',')??''},{signal:both,onLine:line,timeoutMs})))}catch(e){halt.abort(e);throw e}
  if(missing)throw bad('no_ocr')
  return out
 }
}
