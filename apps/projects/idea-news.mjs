// 给首页点子找“最近的新鲜事”：只取公开资讯的标题，不带任何用户信息，也不打开正文。零依赖。
const UA='Pharness'
const text=s=>String(s??'').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g,'$1').replace(/&(amp|lt|gt|quot|apos|#39);/g,(_,k)=>({amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",'#39':"'"})[k]).replace(/<[^>]*>/g,' ').replace(/[\u0000-\u001f\u007f-\u009f<>]/g,' ').replace(/\s+/g,' ').trim()
const rss=s=>[...s.matchAll(/<(?:item|entry)\b[\s\S]*?<title[^>]*>([\s\S]*?)<\/title>/g)].map(x=>text(x[1]))
const hn=s=>(JSON.parse(s).hits??[]).map(x=>text(x.title))
const hub=s=>(JSON.parse(s).items??[]).map(x=>text(String(x.full_name).split('/').at(-1)+': '+(x.description??'')))
// 促销、车市销量和灾祸类的标题想不出可做的事。
const DULL=/\d+\s*元|京东|天猫|淘宝|限时|优惠|补贴|券后|促销|销量|交付|股价|财报|法案|制裁|反对|起诉|死亡|遇难|色情|坠|地震|\b(?:deal|discount|% off|killed|dead|dies|lawsuit|fuck|porn)\b/i
export const newsSources=(lang,now=Date.now())=>{
 const since=new Date(now-14*86400000).toISOString().slice(0,10)
 const github=['https://api.github.com/search/repositories?q=created:%3E'+since+'&sort=stars&per_page=10',hub]
 return lang==='en'?[['https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=20',hn],github]
  :[['https://www.ithome.com/rss/',rss],['https://sspai.com/feed',rss],['https://www.solidot.org/index.rss',rss],github]
}
async function one([url,read],{fetchImpl,signal,timeoutMs}){
 const stop=AbortSignal.timeout(timeoutMs)
 const r=await fetchImpl(url,{headers:{'User-Agent':UA},redirect:'error',signal:signal?AbortSignal.any([signal,stop]):stop})
 if(!r?.ok)return []
 return read((await r.text()).slice(0,600000)).filter(x=>x.length>=6&&!DULL.test(x)).map(x=>x.slice(0,70))
}
/** 每个来源随机挑几条；哪个取不到就少哪个，全取不到返回空。 */
export async function ideaNews({lang='zh',fetchImpl=fetch,signal,now=Date.now(),random=Math.random,each=3,timeoutMs=8000}={}){
 const lists=await Promise.all(newsSources(lang,now).map(s=>one(s,{fetchImpl,signal,timeoutMs}).catch(()=>[])))
 return [...new Set(lists.flatMap(l=>l.slice(0,15).map(x=>[random(),x]).sort((a,b)=>a[0]-b[0]).slice(0,each).map(x=>x[1])))]
}
