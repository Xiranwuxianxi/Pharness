// 把常见文档读成文字：Word、PPT、Excel、EPUB 是压缩包加 XML，PDF 只取文字层。零依赖，不执行文档里的任何东西。
import {inflateRawSync,inflateSync} from 'node:zlib'

const bad=code=>Object.assign(Error(code),{code})
export const DOC_MAX_BYTES=150*1024*1024
const OUT_MAX=4_000_000,PART_MAX=64*1024*1024
export const isDocument=name=>/\.(?:docx|docm|pptx|pptm|xlsx|xlsm|epub|pdf)$/i.test(name)
// 旧格式和二进制素材：说清楚读不了，而不是给一堆乱码。
export const isOldOffice=name=>/\.(?:doc|ppt|xls|wps|et|dps)$/i.test(name)

/** 普通文字：UTF-8 优先，其次带标记的 UTF-16，再试 GB18030；含二进制就不当文字。 */
export function plainText(buf){
 const utf16=buf[0]===0xff&&buf[1]===0xfe?'utf-16le':buf[0]===0xfe&&buf[1]===0xff?'utf-16be':null
 if(!utf16&&buf.includes(0))throw bad('not_text')
 let text
 try{text=new TextDecoder(utf16??'utf-8',{fatal:true}).decode(buf)}catch{
  if(utf16)throw bad('not_text')
  try{text=new TextDecoder('gb18030',{fatal:true}).decode(buf)}catch{throw bad('not_text')}
 }
 if(/[\x00-\x08\x0e-\x1a\x1c-\x1f]/.test(text))throw bad('not_text')
 return text
}

// ===== 压缩包 =====
export function zipEntries(buf){
 let end=-1
 for(let i=buf.length-22;i>=Math.max(0,buf.length-65557);i--)if(buf.readUInt32LE(i)===0x06054b50){end=i;break}
 if(end<0)throw bad('unreadable')
 const map=new Map(),count=buf.readUInt16LE(end+10);let at=buf.readUInt32LE(end+16)
 for(let i=0;i<count&&at+46<=buf.length&&buf.readUInt32LE(at)===0x02014b50;i++){
  const flags=buf.readUInt16LE(at+8),method=buf.readUInt16LE(at+10),size=buf.readUInt32LE(at+20),n=buf.readUInt16LE(at+28),x=buf.readUInt16LE(at+30),c=buf.readUInt16LE(at+32),local=buf.readUInt32LE(at+42)
  map.set(buf.toString('utf8',at+46,at+46+n),{method,size,local,locked:!!(flags&1)});at+=46+n+x+c
 }
 return map
}
function zipRead(buf,entry){
 if(entry.locked)throw bad('locked')
 const at=entry.local;if(at+30>buf.length||buf.readUInt32LE(at)!==0x04034b50)throw bad('unreadable')
 const from=at+30+buf.readUInt16LE(at+26)+buf.readUInt16LE(at+28)
 if(from+entry.size>buf.length)throw bad('unreadable')
 const data=buf.subarray(from,from+entry.size)
 if(entry.method===0)return data
 if(entry.method!==8)throw bad('unreadable')
 return inflateRawSync(data,{maxOutputLength:PART_MAX})
}
const ENT={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' '}
const unxml=s=>s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi,(m,h,d,n)=>{const c=h?parseInt(h,16):d?+d:0;return n?ENT[n]??m:c>0&&c<0x110000?String.fromCodePoint(c):''})
const natural=(a,b)=>a.localeCompare(b,'en',{numeric:true})
const tidy=s=>s.replace(/[ \t]+\n/g,'\n').replace(/\n{3,}/g,'\n\n').trim()

function wordText(xml){
 let out=''
 for(const [m,close,tag] of xml.replace(/<w:(?:instrText|delText)\b[\s\S]*?<\/w:(?:instrText|delText)>/g,'').matchAll(/<(\/?)([\w:]+)[^>]*>|[^<]+/g)){
  if(!tag){if(out.at(-1)==='\u0001'){out=out.slice(0,-1)+unxml(m)+'\u0001'}continue}
  if(tag==='w:t'){if(m.endsWith('/>'))continue;out=close?out.replace(/\u0001$/,''):out+'\u0001'}
  else if(tag==='w:tab'&&!close)out+='\t'
  else if((tag==='w:br'||tag==='w:cr')&&!close)out+='\n'
  else if(close&&tag==='w:p')out+='\n'
  else if(close&&tag==='w:tc')out=out.replace(/\n+$/,'')+'\t'
  else if(close&&tag==='w:tr')out=out.replace(/\t$/,'')+'\n'
 }
 return tidy(out)
}
const slideText=xml=>tidy([...xml.matchAll(/<a:p\b[^>]*>([\s\S]*?)<\/a:p>/g)].map(([,p])=>[...p.matchAll(/<a:t[^>]*>([^<]*)<\/a:t>|<a:br\b/g)].map(m=>m[1]===undefined?'\n':unxml(m[1])).join('')).filter(Boolean).join('\n'))
function sheetText(xml,shared){
 const rows=[]
 for(const [,row] of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)){
  const cells=[]
  for(const [,attr,body=''] of row.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)){
   const ref=/\br="([A-Z]+)/.exec(attr)?.[1],type=/\bt="(\w+)"/.exec(attr)?.[1],v=/<v[^>]*>([^<]*)<\/v>/.exec(body)?.[1]
   const col=ref?[...ref].reduce((n,c)=>n*26+c.charCodeAt(0)-64,0)-1:cells.length
   if(col>500)continue
   while(cells.length<col)cells.push('')
   cells[col]=type==='s'?shared[+v]??'':type==='inlineStr'?[...body.matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(m=>unxml(m[1])).join(''):unxml(v??'')
  }
  if(cells.some(Boolean))rows.push(cells.map(c=>String(c).replace(/[\t\r\n]+/g,' ')).join('\t'))
 }
 return rows.join('\n')
}
const pageHtml=html=>tidy(unxml(html.replace(/<(script|style|head)\b[\s\S]*?<\/\1>/gi,'').replace(/<(?:br|\/p|\/div|\/h\d|\/li|\/tr)\b[^>]*>/gi,'\n').replace(/<[^>]+>/g,'')))

function zipText(name,buf){
 const z=zipEntries(buf),get=k=>zipRead(buf,z.get(k)).toString('utf8'),pick=re=>[...z.keys()].filter(k=>re.test(k)).sort(natural)
 if(/\.doc[xm]$/i.test(name)){
  if(!z.has('word/document.xml'))throw bad('unreadable')
  return ['word/document.xml',...pick(/^word\/(?:footnotes|endnotes|comments)\.xml$/)].map(k=>wordText(get(k))).filter(Boolean).join('\n\n')
 }
 if(/\.ppt[xm]$/i.test(name))return pick(/^ppt\/slides\/slide\d+\.xml$/).map(k=>{
  const n=/(\d+)\.xml$/.exec(k)[1],rel='ppt/slides/_rels/slide'+n+'.xml.rels',note=z.has(rel)?/notesSlides\/(notesSlide\d+\.xml)/.exec(get(rel))?.[1]:''
  // 页码占位符和备注里的数字要区分。
  const said=note&&z.has('ppt/notesSlides/'+note)?slideText(get('ppt/notesSlides/'+note).replace(/<p:sp\b[^>]*>[\s\S]*?<\/p:sp>/g,s=>/<p:ph\b[^>]*\btype="sldNum"/.test(s)?'':s)):''
  return '--- slide '+n+' ---\n'+slideText(get(k))+(said?'\n[notes] '+said:'')
 }).join('\n\n')
 if(/\.xls[xm]$/i.test(name)){
  const shared=z.has('xl/sharedStrings.xml')?[...get('xl/sharedStrings.xml').matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map(([,s])=>[...s.replace(/<rPh\b[\s\S]*?<\/rPh>/g,'').matchAll(/<t[^>]*>([^<]*)<\/t>/g)].map(m=>unxml(m[1])).join('')):[]
  const names=z.has('xl/workbook.xml')?[...get('xl/workbook.xml').matchAll(/<sheet\b[^>]*\bname="([^"]*)"/g)].map(m=>unxml(m[1])):[]
  return pick(/^xl\/worksheets\/sheet\d+\.xml$/).map((k,i)=>'--- sheet '+(names[i]??i+1)+' ---\n'+sheetText(get(k),shared)).join('\n\n')
 }
 // 电子书可以有很多章：够长了就不再解压后面的。
 const out=[];let size=0
 for(const k of pick(/\.x?html?$/i)){const t=pageHtml(get(k));if(t){out.push(t);size+=t.length}if(size>OUT_MAX)break}
 return out.join('\n\n')
}

// ===== PDF：够用的读取器，只解析取文字需要的部分 =====
const WS=/[\x00\t\n\f\r ]/,DELIM='()<>[]{}/%'
class Name{constructor(v){this.v=v}}
class Ref{constructor(n){this.n=n}}
class Op{constructor(v){this.v=v}}
class Lexer{
 constructor(s,at=0){this.s=s;this.i=at}
 skip(){for(;;){while(this.i<this.s.length&&WS.test(this.s[this.i]))this.i++;if(this.s[this.i]!=='%')return;while(this.i<this.s.length&&!/[\r\n]/.test(this.s[this.i]))this.i++}}
 // 返回值；到头返回 undefined。refs 为真时识别 “12 0 R”。
 next(refs=false,depth=0){
  this.skip();const s=this.s,c=s[this.i]
  if(c===undefined||depth>60)return undefined
  if(c==='('){
   let out='',d=1;this.i++
   while(this.i<s.length){
    const x=s[this.i++]
    if(x==='\\'){
     const e=s[this.i++],o=/^[0-7]{1,3}/.exec(s.substr(this.i-1,3))
     if(o){out+=String.fromCharCode(parseInt(o[0],8)&255);this.i+=o[0].length-1}
     else if(e==='\r'){if(s[this.i]==='\n')this.i++}else if(e!=='\n')out+=({n:'\n',r:'\r',t:'\t',b:'\b',f:'\f'})[e]??e??''
    }else if(x==='('){d++;out+=x}else if(x===')'){if(!--d)break;out+=x}else out+=x
   }
   return out
  }
  if(c==='<'&&s[this.i+1]!=='<'){
   const e=s.indexOf('>',this.i);let h=s.slice(this.i+1,e<0?s.length:e).replace(/[^0-9a-f]/gi,'');this.i=e<0?s.length:e+1
   if(h.length%2)h+='0'
   return Buffer.from(h,'hex').toString('latin1')
  }
  if(c==='<'){
   this.i+=2;const map={}
   for(;;){
    this.skip();if(this.i>=s.length)return map
    if(s[this.i]==='>'){this.i+=2;return map}
    const k=this.next(false,depth+1),v=this.next(refs,depth+1)
    if(k===undefined)return map
    if(k instanceof Name)map[k.v]=v
   }
  }
  if(c==='['){
   this.i++;const list=[]
   for(;;){this.skip();if(this.i>=s.length)return list;if(s[this.i]===']'){this.i++;return list}const v=this.next(refs,depth+1);if(v===undefined)return list;list.push(v)}
  }
  if(c==='/'){let j=++this.i;while(j<s.length&&!WS.test(s[j])&&!DELIM.includes(s[j]))j++;const v=s.slice(this.i,j).replace(/#([0-9a-f]{2})/gi,(_,h)=>String.fromCharCode(parseInt(h,16)));this.i=j;return new Name(v)}
  if(DELIM.includes(c)){this.i++;return new Op(c)}
  let j=this.i;while(j<s.length&&!WS.test(s[j])&&!DELIM.includes(s[j]))j++
  const w=s.slice(this.i,j);this.i=j
  if(/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(w)){
   if(refs&&/^\d+$/.test(w)){const m=/^[\x00\t\n\f\r ]+\d+[\x00\t\n\f\r ]+R(?![A-Za-z0-9])/.exec(s.substr(this.i,24));if(m){this.i+=m[0].length;return new Ref(+w)}}
   return +w
  }
  return w==='true'?true:w==='false'?false:w==='null'?null:new Op(w)
 }
}
const utf16=s=>{let out='';for(let i=0;i+1<s.length;i+=2)out+=String.fromCharCode(s.charCodeAt(i)<<8|s.charCodeAt(i+1));return out}
const codeOf=s=>{let n=0;for(let i=0;i<s.length;i++)n=n*256+s.charCodeAt(i);return n}
function toUnicode(cmap){
 const map=new Map(),lex=new Lexer(cmap),stack=[],lens=new Set()
 for(let v;(v=lex.next())!==undefined;){
  if(!(v instanceof Op)){stack.push(v);if(stack.length>4000)stack.shift();continue}
  if(v.v==='endcodespacerange')for(let i=0;i+1<stack.length;i+=2)if(typeof stack[i]==='string')lens.add(stack[i].length)
  if(v.v==='endbfchar')for(let i=0;i+1<stack.length;i+=2)if(typeof stack[i]==='string'&&typeof stack[i+1]==='string')map.set(stack[i].length+':'+codeOf(stack[i]),utf16(stack[i+1]))
  if(v.v==='endbfrange')for(let i=0;i+2<stack.length;i+=3){
   const [a,b,t]=stack.slice(i,i+3);if(typeof a!=='string'||typeof b!=='string')continue
   const from=codeOf(a),to=Math.min(codeOf(b),from+65535)
   for(let c=from;c<=to;c++){
    if(Array.isArray(t)){if(typeof t[c-from]==='string')map.set(a.length+':'+c,utf16(t[c-from]))}
    else if(typeof t==='string'){const u=utf16(t);map.set(a.length+':'+c,u.slice(0,-1)+String.fromCharCode(u.charCodeAt(u.length-1)+c-from))}
   }
  }
  if(/^(?:begin|end|def|usecmap)/.test(v.v))stack.length=0
 }
 return {map,lens:[...lens].sort()}
}
const GLYPH={space:' ',hyphen:'-',period:'.',comma:',',colon:':',semicolon:';',quoteright:'’',quoteleft:'‘',quotedblleft:'“',quotedblright:'”',endash:'–',emdash:'—',bullet:'•',fi:'fi',fl:'fl',ff:'ff',ffi:'ffi',ffl:'ffl',parenleft:'(',parenright:')',slash:'/',zero:'0',one:'1',two:'2',three:'3',four:'4',five:'5',six:'6',seven:'7',eight:'8',nine:'9'}
const glyph=n=>GLYPH[n]??(n.length===1?n:/^uni[0-9A-F]{4}/i.test(n)?String.fromCharCode(parseInt(n.slice(3,7),16)):/^u[0-9A-F]{4,6}$/i.test(n)?String.fromCodePoint(Math.min(0x10ffff,parseInt(n.slice(1),16))):'')
const latin=new TextDecoder('windows-1252')

/** 每页的文字；没有文字层的页是空字符串，交给识别处理。 */
export function pdfPages(buf){
 const s=buf.toString('latin1'),at=new Map(),packed=new Map(),cache=new Map()
 if(!s.slice(0,1024).includes('%PDF-'))throw bad('unreadable')
 for(const m of s.matchAll(/(?<![0-9])(\d{1,8})[\x00\t\n\f\r ]+\d{1,5}[\x00\t\n\f\r ]+obj\b/g))at.set(+m[1],m.index+m[0].length)
 const get=v=>{
  for(let i=0;v instanceof Ref&&i<20;i++){
   const n=v.n
   if(!cache.has(n)){
    let o=null
    if(at.has(n)){
     const lex=new Lexer(s,at.get(n));o=lex.next(true);lex.skip()
     if(s.startsWith('stream',lex.i)&&o&&typeof o==='object')o={dict:o,from:lex.i+6+(s[lex.i+6]==='\r'?2:1)}
    }else if(packed.has(n))o=new Lexer(packed.get(n)).next(true)
    cache.set(n,o??null)
   }
   v=cache.get(n)
  }
  return v
 }
 const dictOf=v=>{const o=get(v);return o?.dict??(o&&typeof o==='object'?o:null)}
 const bytes=v=>{
  const o=get(v);if(!o?.dict)return null
  let n=get(o.dict.Length),end=o.from+n
  if(!Number.isInteger(n)||!/^\s*endstream/.test(s.substr(end,20)))end=s.indexOf('endstream',o.from)
  if(end<0)return null
  let data=buf.subarray(o.from,end)
  for(const f of [get(o.dict.Filter)].flat().map(get)){
   const k=f?.v;if(!k)continue
   if(k==='FlateDecode'||k==='Fl')try{data=inflateSync(data,{maxOutputLength:PART_MAX,finishFlush:2})}catch{return null}
   else if(k==='ASCIIHexDecode'||k==='AHx')data=Buffer.from(data.toString('latin1').replace(/[^0-9a-f]/gi,''),'hex')
   else if(k==='ASCII85Decode'||k==='A85')data=a85(data.toString('latin1'))
   else return null
  }
  return data
 }
 if(/\/Encrypt[\x00\t\n\f\r ]+\d+[\x00\t\n\f\r ]+\d+[\x00\t\n\f\r ]+R/.test(s))throw bad('locked')
 for(const n of at.keys()){
  const o=get(new Ref(n));if(o?.dict?.Type?.v!=='ObjStm')continue
  const text=bytes(new Ref(n))?.toString('latin1');if(!text)continue
  const first=get(o.dict.First),head=text.slice(0,first).trim().split(/\s+/).map(Number)
  for(let i=0;i+1<head.length;i+=2)packed.set(head[i],text.slice(first+head[i+1],i+3<head.length?first+head[i+3]:undefined))
 }
 // 页的顺序以目录树为准；目录坏了就按编号。
 const pages=[],seen=new Set(),all=[...at.keys(),...packed.keys()]
 const walk=(ref,res,depth=0)=>{
  const key=ref instanceof Ref?ref.n:null;if(depth>40||key!==null&&seen.has(key))return;if(key!==null)seen.add(key)
  const d=dictOf(ref);if(!d)return
  const r=d.Resources??res
  if(d.Kids)for(const k of get(d.Kids)??[])walk(k,r,depth+1);else if(d.Contents||d.Type?.v==='Page')pages.push({d,res:r})
 }
 const root=all.map(n=>dictOf(new Ref(n))).filter(d=>d?.Type?.v==='Catalog'&&d.Pages).at(-1)
 if(root)walk(root.Pages)
 if(!pages.length)for(const n of all.sort((a,b)=>a-b)){const d=dictOf(new Ref(n));if(d?.Type?.v==='Page')pages.push({d,res:d.Resources})}
 if(!pages.length)throw bad('unreadable')
 const fonts=new Map()
 let lost=0,got=0
 const font=ref=>{
  const key=ref instanceof Ref?ref.n:ref;if(fonts.has(key))return fonts.get(key)
  const d=dictOf(ref)??{},uni=d.ToUnicode?bytes(d.ToUnicode):null,cm=uni?toUnicode(uni.toString('latin1')):null,wide=d.Subtype?.v==='Type0',enc=get(d.Encoding),ename=enc instanceof Name?enc.v:''
  const diff=new Map();if(enc&&!wide)for(let i=0,c=0,l=get(enc.Differences)??[];i<l.length;i++)if(typeof l[i]==='number')c=l[i];else if(l[i] instanceof Name)diff.set(c++,glyph(l[i].v))
  const sizes=cm?.lens.length?cm.lens:[wide?2:1]
  const decode=str=>{
   if(!cm?.map.size){
    if(!wide)return [...str].map(ch=>diff.get(ch.charCodeAt(0))??latin.decode(Buffer.from(ch,'latin1'))).join('')
    if(/UCS2|UTF16/.test(ename))return utf16(str)
    if(/^GBK|^GB-/.test(ename))return new TextDecoder('gb18030').decode(Buffer.from(str,'latin1'))
    lost+=str.length/2;return ''
   }
   let out=''
   for(let i=0;i<str.length;){
    let hit
    for(const n of sizes){const u=cm.map.get(n+':'+codeOf(str.substr(i,n)));if(u!==undefined){hit=u;i+=n;break}}
    if(hit===undefined){const n=sizes.at(-1);if(n===1)hit=diff.get(str.charCodeAt(i))??latin.decode(Buffer.from(str[i],'latin1'));else{hit='';lost++}i+=n}
    out+=hit
   }
   return out
  }
  fonts.set(key,decode);return decode
 }
 const draw=(data,res,depth=0)=>{
  const r=dictOf(res)??{},ff=dictOf(r.Font)??{},xo=dictOf(r.XObject)??{},lex=new Lexer(data.toString('latin1')),st=[]
  let out='',dec=x=>latin.decode(Buffer.from(x,'latin1')),y=null,x0=0,scale=1,size=1,wide=0
  const line=()=>{if(out&&!out.endsWith('\n'))out+='\n'},put=x=>{const v=dec(x);got+=v.length;out+=v;for(const c of v)wide+=size*(c>'\u2e7f'?1:/[MWmw@%]/.test(c)?.85:/[A-Z]/.test(c)?.7:c===' '||'iljt.,:;\'|!'.includes(c)?.28:.5)}
  // 不读字宽表，按常见比例估算：实际挪动明显超过刚写的字宽，才算有空格。
  const move=dx=>{if(dx-wide>size*.18&&/[\x21-\x7e]$/.test(out))out+=' ';wide=0}
  for(let v;(v=lex.next())!==undefined;){
   if(!(v instanceof Op)){st.push(v);if(st.length>200)st.shift();continue}
   const a=st.at(-1)
   switch(v.v){
    case 'Tf':{const n=st.at(-2);size=Math.abs(+a)||1;if(n instanceof Name&&ff[n.v]!==undefined)dec=font(ff[n.v]);break}
    case 'Tj':if(typeof a==='string')put(a);break
    case "'":case '"':line();if(typeof a==='string')put(a);break
    case 'TJ':for(const x of Array.isArray(a)?a:[])if(typeof x==='string')put(x);else if(x<-165&&/[\x21-\x7e]$/.test(out))out+=' ';break
    case 'Td':case 'TD':if(Math.abs(+a)>.01){line();wide=0}else move(+st.at(-2));x0+=(+st.at(-2)||0)*scale;break
    case 'T*':line();wide=0;break
    case 'Tm':{const k=Math.abs(+st.at(-6))||1,x=+st.at(-2)||0;if(y!==null&&Math.abs(+a-y)>1){line();wide=0}else move((x-x0)/k);y=+a;x0=x;scale=k;break}
    case 'Do':if(depth<4&&a instanceof Name&&xo[a.v]){const f=get(xo[a.v]);if(f?.dict?.Subtype?.v==='Form'){const b=bytes(xo[a.v]);if(b){line();out+=draw(b,f.dict.Resources??res,depth+1);line()}}}break
    // 内嵌图片是二进制，跳到结束标记。
    case 'ID':{const e=/[\x00\t\n\f\r ]EI(?=[\x00\t\n\f\r ])/g;e.lastIndex=lex.i;const m=e.exec(lex.s);lex.i=m?m.index+3:lex.s.length;break}
   }
   st.length=0
  }
  return out
 }
 let total=0
 const texts=[]
 for(const {d,res} of pages){
  const list=get(d.Contents),parts=(Array.isArray(list)?list:[d.Contents]).map(bytes).filter(Boolean)
  const t=total>OUT_MAX?'':tidy(draw(Buffer.concat(parts.flatMap(p=>[p,Buffer.from('\n')])),res).replace(/[\x00-\x08\x0b-\x1f]/g,''))
  texts.push(t);total+=t.length
 }
 return {pages:texts,garbled:lost>got/5}
}
export function pdfText(buf){
 const {pages,garbled}=pdfPages(buf)
 if(!pages.some(Boolean))throw bad(garbled?'unreadable':'no_text')
 return joinPages(pages)+(garbled?'\n\n[some characters could not be decoded]':'')
}
export const joinPages=pages=>pages.map((t,i)=>t&&'--- page '+(i+1)+' ---\n'+t).filter(Boolean).join('\n\n')
function a85(s){
 const out=[];let t=[]
 for(const c of s.replace(/^\s*<~/,'')){
  if(c==='~')break
  if(c==='z'&&!t.length){out.push(0,0,0,0);continue}
  const n=c.charCodeAt(0)-33;if(n<0||n>84)continue
  t.push(n);if(t.length===5){const v=t.reduce((a,b)=>a*85+b,0);out.push(v>>>24&255,v>>>16&255,v>>>8&255,v&255);t=[]}
 }
 if(t.length>1){const k=t.length;while(t.length<5)t.push(84);const v=t.reduce((a,b)=>a*85+b,0);out.push(...[v>>>24&255,v>>>16&255,v>>>8&255,v&255].slice(0,k-1))}
 return Buffer.from(out)
}

/** 按文件名读成文字。失败时带 code：not_text、unreadable、locked、no_text、old_office、too_large。 */
export function readText(name,buf){
 if(buf.length>DOC_MAX_BYTES)throw bad('too_large')
 if(isOldOffice(name)&&buf.length>=4&&buf.readUInt32BE(0)===0xd0cf11e0)throw bad('old_office')
 let text
 try{text=/\.pdf$/i.test(name)?pdfText(buf):isDocument(name)?zipText(name,buf):plainText(buf)}catch(e){throw e?.code&&/^[a-z_]+$/.test(e.code)?e:bad('unreadable')}
 return text.length>OUT_MAX?text.slice(0,OUT_MAX)+'\n[cut]':text
}
