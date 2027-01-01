// 本地轻量全网搜索：Bing RSS，无第三方依赖。搜索查询会发送给 Bing，隐私说明见 README 与设计文档。
// 只取 RSS 的标题/链接/摘要，不抓取页面全文；失败抛简短中文错误，由调用方捕获后继续。
import {filterHits} from './browser.mjs'
const UA='Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const ENTITY={amp:'&',lt:'<',gt:'>',quot:'"',apos:"'"}
// 单遍解码命名/数字/十六进制实体，避免 &amp;lt; 被二次解码。
function decode(text){
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi,(whole,group)=>{
    const key=group.toLowerCase()
    if(key[0]==='#'){
      const code=key[1]==='x'?parseInt(key.slice(2),16):Number(key.slice(1))
      return Number.isInteger(code)&&code>0&&code<=0x10ffff?String.fromCodePoint(code):whole
    }
    return ENTITY[key]??whole
  })
}
// 去掉 CDATA 包裹、HTML 标签与多余空白。
function clean(text){
  return decode(String(text).replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1'))
    .replace(/<[^>]*>/g,' ')
    .replace(/\s+/g,' ')
    .trim()
}
export async function webSearch(query,{limit=6,fetchImpl=fetch,timeoutMs=15000,signal}={}){
  if(typeof query!=='string'||!query.trim())throw Error('搜索词不能为空')
  const q=query.trim().slice(0,200)
  const max=Math.max(1,Math.min(20,Math.floor(Number(limit))||6))
  const url='https://www.bing.com/search?format=rss&q='+encodeURIComponent(q)+'&setlang=zh-Hans&mkt=zh-CN'
  let response
  try{
    response=await fetchImpl(url,{method:'GET',headers:{'User-Agent':UA,Accept:'application/rss+xml,application/xml,text/xml,*/*'},
      redirect:'error',signal:signal?AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)]):AbortSignal.timeout(timeoutMs)})
  }catch(e){
    if(e?.name==='TimeoutError'||e?.name==='AbortError')throw Error('搜索超时，请稍后重试')
    throw Error('无法连接搜索服务，请检查网络')
  }
  if(!response?.ok)throw Error('搜索服务暂时不可用，请稍后重试')
  let xml
  try{xml=await response.text()}catch{throw Error('搜索服务返回了无法读取的内容')}
  const results=[],seen=new Set()
  for(const item of String(xml).matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)){
    const block=item[1]
    const field=tag=>{
      const hit=block.match(new RegExp('<'+tag+'\\b[^>]*>([\\s\\S]*?)</'+tag+'>','i'))
      return hit?clean(hit[1]):''
    }
    let href
    try{href=new URL(field('link'))}catch{continue}
    if(href.protocol!=='http:'&&href.protocol!=='https:')continue
    if(seen.has(href.href))continue
    seen.add(href.href)
    results.push({title:field('title').slice(0,200)||href.href,url:href.href,snippet:field('description').slice(0,500)})
  }
  const ranked=filterHits(q,results,new Set(),max),full=new Map(results.map(x=>[x.url,x]))
  return {query:q,results:ranked.map(x=>({...x,title:full.get(x.url)?.title??x.title,snippet:full.get(x.url)?.snippet??x.snippet}))}
}