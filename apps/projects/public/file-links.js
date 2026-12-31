// 对话里提到的本机文件：先问后台真的有没有，有的才变成能点的，点了就打开。
const EXT='html?|xhtml|md|markdown|txt|pdf|docx?|pptx?|xlsx?|csv|tsv|rtf|od[tps]|key|epub|png|jpe?g|gif|webp|bmp|avif|ico|svg|mp3|wav|m4a|flac|ogg|mp4|mov|webm|mkv|zip|7z|gz|tar|rar|json|jsonl|ya?ml|toml|xml|log|ini|conf|srt|css|scss|less|[cm]?[jt]sx?|vue|svelte|py|ipynb|rs|go|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|lua|sh|ps1|bat|cmd|sql|diff|patch|r|dart|gradle|properties'
const LINE='(?::\\d+(?:[:-]\\d+)*)?'
const FILE=new RegExp('\\.(?:'+EXT+')'+LINE+'$','i')
const ABS=/^(?:[a-z]:[\\/]|~[\\/]|file:\/\/|\/(?:[^/\s]+\/)+)/i
/** 行内代码里的这段文字像不像文件或文件夹；像才去问。 */
export function looksLikeFile(text){
 const s=String(text??'').trim()
 if(!s||s.length>500||/[\r\n<>|*?"]/.test(s)||/^https?:/i.test(s))return false
 return ABS.test(s)||FILE.test(s)&&!/^[.\s]*$/.test(s)||/^[^\s()=;,]+[\\/]$/.test(s)
}
// 正文里没有引号包着的：完整路径，或带扩展名的文件名。含空格的只认已知的名字。
const HEAD='[\\p{L}\\p{N}_]',BODY='[\\p{L}\\p{N}_.@+~-]'
const INLINE=new RegExp('(?:[A-Za-z]:[\\\\/]|(?:\\.{1,2}|~)?[\\\\/])?(?:'+BODY+'+[\\\\/])*'+HEAD+BODY+'*\\.(?:'+EXT+')(?![\\p{L}\\p{N}_-])'+LINE,'giu')
/** 一段文字里可能是文件的几处：[{at,text}]。known 是这次做出来的文件名，原样匹配，长的优先。 */
export function fileTokens(text,known=[]){
 const s=String(text??''),out=[],taken=(a,b)=>out.some(o=>a<o.at+o.text.length&&b>o.at)
 for(const name of [...known].filter(n=>n&&n.length>2).sort((a,b)=>b.length-a.length))
  for(let i=s.indexOf(name);i>=0;i=s.indexOf(name,i+name.length))if(!/[\\/]/.test(s[i-1]??'')&&!taken(i,i+name.length))out.push({at:i,text:name})
 for(const m of s.matchAll(INLINE)){
  if(/^[^\\/]*@/.test(m[0]))continue
  const before=s.slice(Math.max(0,m.index-3),m.index);if(/[\w@:/\\]$/.test(before)||taken(m.index,m.index+m[0].length))continue
  out.push({at:m.index,text:m[0]})
  if(out.length>200)break
 }
 return out.sort((a,b)=>a.at-b.at)
}
/** “我写好了report.md”这种粘在一起的：整段找不到时，再试后面的英文部分。 */
export const tailOf=token=>{const m=/[\x21-\x7e]+$/.exec(token);return m&&m[0]!==token&&/^\w/.test(m[0])?m[0]:''}

const known=files=>[...new Set((files||[]).flatMap(f=>{const p=String(f?.path??f);return [p,p.split(/[\\/]/).pop()]}))]
const skip='a,button,pre,code,summary,[data-ref],.file-ref'
/**
 * 把一条消息里存在的文件变成能点的。check(refs) 返回 [{ref,path,dir}]；image(path) 返回图片的 data 地址或空。
 * 返回找到了几处；这条消息期间被重画就作废。
 */
export async function linkFiles(el,{check,run='',from='',files=[],image=null,hint=''}){
 const doc=el.ownerDocument,marks=[...el.querySelectorAll('[data-ref]')].map(n=>[n,n.dataset.ref])
 for(const c of el.querySelectorAll('code'))if(!c.closest('pre,a,button')&&looksLikeFile(c.textContent))marks.push([c,c.textContent.trim()])
 const texts=[],walk=doc.createTreeWalker(el,4),names=known(files)
 for(let n=walk.nextNode();n;n=walk.nextNode()){
  if(n.data.length>20000||n.parentElement?.closest(skip))continue
  const tokens=fileTokens(n.data,names);if(tokens.length)texts.push([n,tokens])
 }
 const refs=new Set(marks.map(([,r])=>r))
 for(const [,tokens] of texts)for(const k of tokens){refs.add(k.text);const tail=tailOf(k.text);if(tail)refs.add(tail)}
 if(!refs.size)return 0
 const found=new Map((await check([...refs].slice(0,200))).map(f=>[f.ref,f]))
 if(!found.size||!el.isConnected)return 0
 let count=0
 const arm=(node,f)=>{
  node.classList.add('file-ref');node.tabIndex=0;node.setAttribute('role','link');node.title=hint?hint+' '+f.path:f.path
  Object.assign(node.dataset,{made:'open',run:String(run),path:f.path});if(f.dir)node.dataset.dir='1'
  count++
 }
 for(const [node,ref] of marks){
  const f=found.get(ref);if(!f)continue
  arm(node,f)
  if(image&&node.hasAttribute('data-img')&&!f.dir){const src=await image(f.path);if(src&&node.isConnected){const img=doc.createElement('img');img.src=src;img.alt=node.textContent;node.replaceChildren(img)}}
 }
 for(const [node,tokens] of texts){
  if(!node.isConnected)continue
  const parts=[];let last=0
  for(const k of tokens){
   const tail=tailOf(k.text),text=found.has(k.text)?k.text:found.has(tail)?tail:'';if(!text)continue
   const at=k.at+k.text.length-text.length,link=doc.createElement('span');link.textContent=text;arm(link,found.get(text))
   parts.push(node.data.slice(last,at),link);last=at+text.length
  }
  if(parts.length)node.replaceWith(...parts,node.data.slice(last))
 }
 return count
}
