// 拖进来、粘贴或选中的文件和文件夹：先请本机找回原件，只记路径；找不到才存一份副本。
const PART=3*1024*1024,SAMPLE=40,COPY_FILES=3000
/** 必须在事件里立刻调用：之后浏览器就不再给读拖放内容了。 */
export function dropItems(dt){
 const list=[...dt?.items??[]].filter(i=>i.kind==='file').map(i=>{const e=i.webkitGetAsEntry?.();return e?.isDirectory?{entry:e,name:e.name,dir:true}:{file:i.getAsFile(),dir:false}}).filter(x=>x.dir||x.file)
 return list.length?list.map(x=>x.dir?x:{...x,name:x.file.name}):fileItems(dt?.files)
}
export const fileItems=list=>[...list??[]].map(file=>({file,name:file.name,dir:false}))
const readAll=dir=>new Promise((yes,no)=>{const r=dir.createReader(),out=[];const next=()=>r.readEntries(l=>{if(!l.length)return yes(out);out.push(...l);next()},no);next()})
/** 文件夹里的文件，由浅到深，最多 max 个；path 相对这个文件夹。 */
export async function walk(entry,max){
 const out=[];let level=[{e:entry,at:''}]
 while(level.length&&out.length<max){
  const next=[]
  for(const {e,at} of level){
   for(const c of await readAll(e).catch(()=>[])){
    if(c.isDirectory)next.push({e:c,at:at+c.name+'/'})
    else if(out.length<max){const file=await new Promise(r=>c.file(r,()=>r(null)));if(file)out.push({path:at+c.name,file})}
   }
   if(out.length>=max)break
  }
  level=next
 }
 return out
}
const base64=blob=>new Promise((yes,no)=>{const r=new FileReader();r.onload=()=>yes(String(r.result).split(',')[1]??'');r.onerror=()=>no(r.error);r.readAsDataURL(blob)})
/** 返回和 items 一一对应的 {name,path,dir} 或 {name,private:true}。own 说明属于哪个对话。 */
export async function attachItems(items,own,rpc){
 const asked=[]
 for(const x of items)asked.push(x.dir?{name:x.name,dir:true,children:(await walk(x.entry,SAMPLE)).map(c=>({path:c.path,size:c.file.size,modified:c.file.lastModified}))}:{name:x.name,dir:false,size:x.file.size,modified:x.file.lastModified})
 const {found}=await rpc({op:'attachFind',...own,items:asked}),out=[]
 for(const [i,x] of items.entries()){
  const hit=found[i]??{}
  if(hit.path||hit.private){out.push({name:x.name,...hit});continue}
  const {id}=await rpc({op:'attachBegin',...own,name:x.name,dir:x.dir})
  for(const f of x.dir?(await walk(x.entry,COPY_FILES)).map(c=>({rel:x.name+'/'+c.path,file:c.file})):[{rel:x.name,file:x.file}])
   for(let at=0;at===0||at<f.file.size;at+=PART)await rpc({op:'attachPut',...own,id,rel:f.rel,offset:at,data:await base64(f.file.slice(at,at+PART))})
  out.push({name:x.name,...await rpc({op:'attachDone',...own,id})})
 }
 return out
}
