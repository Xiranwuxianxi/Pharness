// Assistant replies as formatted text. Everything is escaped before any tag is added; only http(s)
// links become clickable, and images, raw HTML and other schemes stay as plain text. A link to a file on
// this computer is only marked with data-ref: file-links.js turns it on after the file has been found.
const esc=v=>v.replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))
const MAX=200000
const anchor=(url,label)=>'<a href="'+esc(url)+'" target="_blank" rel="noopener noreferrer">'+label+'</a>'
/** 指向本机文件的写法；别的协议和页内锚点不算。 */
const fileUrl=url=>/^file:\/\//i.test(url)||!/^(?:[a-z][a-z\d+.-]+:|#|\/\/)/i.test(url)&&/[^\s?#]/.test(url)
function inline(text){
 const kept=[],keep=html=>'\u0000'+(kept.push(html)-1)+'\u0000'
 let s=text.replace(/(`{1,2})([^`\n]+)\1(?!`)/g,(_,q,code)=>keep('<code>'+esc(code.trim()||code)+'</code>'))
 s=s.replace(/(!?)\[([^\]\n]{0,500})\]\((?:<([^<>\n]{1,1000})>|([^()\s]{1,2000}(?:\([^()\s]{0,200}\)[^()\s]{0,2000})?))\)/g,(all,image,label,boxed,bare)=>{
  const url=boxed??bare,name=esc(label).replace(/\u0000(\d+)\u0000/g,(_,n)=>(kept[n]??'').replace(/<[^>]*>/g,''))
  if(!image&&!label)return all
  if(/^https?:\/\//i.test(url)&&!/\s/.test(url))return keep(anchor(url,name||esc(url)))
  if(fileUrl(url)&&!url.includes('\u0000'))return keep('<span data-ref="'+esc(url)+'"'+(image?' data-img':'')+'>'+(name||esc(url))+'</span>')
  return image?label:label+' '
 })
 s=s.replace(/https?:\/\/[^\s<>"'`\u0000（）【】「」，。；、！？]+/gi,url=>{const tail=/[.,;:!?*_~)\]]+$/.exec(url)?.[0]??'',cut=tail.startsWith(')')&&url.includes('(')?url:url.slice(0,url.length-tail.length);return keep(anchor(cut,esc(cut)))+url.slice(cut.length)})
 s=esc(s)
  .replace(/\*\*(?=\S)([^\n]{0,1000}?\S)\*\*/g,'<strong>$1</strong>')
  .replace(/(^|[^*\w])\*(?=[^\s*])([^*\n]*[^\s*])\*(?![*\w])/g,'$1<em>$2</em>')
  .replace(/~~(?=\S)([^~\n]+)~~/g,'<del>$1</del>')
 for(let i=0;i<3&&s.includes('\u0000');i++)s=s.replace(/\u0000(\d+)\u0000/g,(_,n)=>kept[n]??'')
 return s
}
const ITEM=/^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/,FENCE=/^\s{0,12}(`{3,}|~{3,})\s*([\w+#.-]*)[^`]*$/,HEAD=/^\s{0,3}(#{1,6})\s+(.+?)\s*#*$/,RULE=/^\s{0,3}(?:-{3,}|\*{3,}|_{3,})\s*$/,QUOTE=/^\s{0,3}>\s?/
const DIVIDER=/^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/
const cells=row=>row.trim().replace(/^\|/,'').replace(/\|$/,'').split(/(?<!\\)\|/).map(x=>x.replace(/\\\|/g,'|').trim())
const indent=s=>s.replace(/\t/g,'    ').length
function list(lines,from,depth){
 const first=ITEM.exec(lines[from]),base=indent(first[1]),ordered=/\d/.test(first[2]),start=ordered?parseInt(first[2],10):1
 let at=from,html=''
 while(at<lines.length){
  const m=ITEM.exec(lines[at]);if(!m||indent(m[1])<base||indent(m[1])<base+2&&/\d/.test(m[2])!==ordered)break
  const own=[m[3]];at++
  // 比当前项更深的行都归它；空行后面还有更深的内容或下一项时不断开。
  while(at<lines.length){
   const line=lines[at],blank=!line.trim(),pad=indent(/^\s*/.exec(line)[0]),item=ITEM.exec(line)
   if(blank){const next=lines[at+1];if(next===undefined||!next.trim()||!(indent(/^\s*/.exec(next)[0])>=base+2))break;own.push('');at++;continue}
   if(pad>=base+2){own.push(line.replace(/\t/g,'    ').slice(base+2));at++;continue}
   if(item||HEAD.test(line)||FENCE.test(line)||RULE.test(line)||QUOTE.test(line))break
   own.push(line.trim());at++
  }
  const task=/^\[([ xX])\]\s+/.exec(own[0]);if(task)own[0]=own[0].slice(task[0].length)
  html+='<li'+(task?' class="'+(task[1]===' '?'todo':'done')+'"':'')+'>'+blocks(own,true,depth+1)+'</li>'
  if(!lines[at]?.trim()&&ITEM.test(lines[at+1]??'')&&indent(ITEM.exec(lines[at+1])[1])>=base)at++
 }
 return [at,(ordered?'<ol'+(start!==1?' start="'+start+'"':'')+'>':'<ul>')+html+(ordered?'</ol>':'</ul>')]
}
function blocks(lines,tight=false,depth=0){
 let html='',at=0,para=[]
 const flush=()=>{if(!para.length)return;const body=para.map(inline).join('<br>');html+=tight?(html?'<br>':'')+body:'<p>'+body+'</p>';para=[]}
 while(at<lines.length){
  const line=lines[at];let m
  if(!line.trim()){flush();at++;continue}
  if(m=FENCE.exec(line)){
   flush();const end=m[1],code=[];at++
   while(at<lines.length&&!(lines[at].trim().startsWith(end)&&!lines[at].trim().replace(new RegExp('^\\'+end[0]+'+'),'')))code.push(lines[at++])
   at++;html+='<pre'+(m[2]?' data-lang="'+esc(m[2])+'"':'')+'><code>'+esc(code.join('\n'))+'</code></pre>';continue
  }
  if(m=HEAD.exec(line)){flush();const n=Math.min(6,m[1].length+2);html+='<h'+n+'>'+inline(m[2])+'</h'+n+'>';at++;continue}
  if(RULE.test(line)){flush();html+='<hr>';at++;continue}
  if(QUOTE.test(line)&&depth<8){flush();const own=[];while(at<lines.length&&QUOTE.test(lines[at]))own.push(lines[at++].replace(QUOTE,''));html+='<blockquote>'+blocks(own,false,depth+1)+'</blockquote>';continue}
  if(depth<8&&ITEM.test(line)&&(!para.length||!/^\s*\d{2,}/.test(line))){flush();const [next,out]=list(lines,at,depth);html+=out;at=next;continue}
  if(line.includes('|')&&DIVIDER.test(lines[at+1]??'')&&(lines[at+1].includes('|'))){
   flush();const head=cells(line),rows=[];at+=2
   while(at<lines.length&&lines[at].trim()&&lines[at].includes('|'))rows.push(cells(lines[at++]))
   html+='<div class="md-table"><table><thead><tr>'+head.map(c=>'<th>'+inline(c)+'</th>').join('')+'</tr></thead><tbody>'+rows.map(r=>'<tr>'+head.map((_,i)=>'<td>'+inline(r[i]??'')+'</td>').join('')+'</tr>').join('')+'</tbody></table></div>';continue
  }
  para.push(line.trim());at++
 }
 flush();return html
}
/** null 表示纯文字，照原样显示即可。 */
export function replyHtml(text){
 const s=String(text??'').replace(/\r\n?/g,'\n').replace(/\u0000/g,'')
 if(s.length>MAX||!/[`*#>|~]|https?:\/\/|\]\(|^\s*(?:[-+]|\d+[.)])\s|^\s*[-_]{3,}\s*$/m.test(s))return null
 return blocks(s.split('\n'))
}
