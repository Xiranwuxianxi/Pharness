// 上网查东西本身不用用户同意。只有两种情况要看一眼：要发出的文字里有像个人信息、而用户自己没写过的内容；
// 或者读过私有材料以后，模型自己拼了一个能夹带内容的网址。标签和规则只降低误发，不证明内容不含私有信息。
export const MATERIALS=Object.freeze(['opened_files','bot_context','earlier_material','signed_in_page'])
/** 公开来的材料：网页和说明书。其余（文件、屏幕、命令输出、登录页、笔记、连接结果，以及认不出的）都当私有。 */
const PUBLIC=new Set(['web_page','skill']),VAGUE=new Set(['earlier_material'])
const PERSONAL=[
 /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g,
 /(?<!\d)(?:\+?86[- ]?)?1[3-9]\d(?:[- ]?\d{4}){2}(?!\d)/g,
 /\+\d{1,3}(?:[- ()]*\d){7,12}(?!\d)/g,
 /(?<!\d)\d(?:[- ]?\d){14,18}[\dXx]?(?!\d)/g,
 /(?:[A-Za-z]:[\\/]Users[\\/]|\/(?:home|Users)\/)[^\\/\s]+/g
]
const squash=s=>String(s??'').toLowerCase().replace(/[\s()-]/g,'')
/** 文字里像邮箱、电话、证件或卡号、带用户名的路径，且用户自己没写过的部分。 */
export function personalBits(text,own=''){
 const mine=squash(own);let plain=String(text??'');try{plain=decodeURIComponent(plain)}catch{}
 return [...new Set(PERSONAL.flatMap(re=>plain.match(re)??[]))].filter(x=>!mine.includes(squash(x)))
}
// 这些站点的查询串就是搜索词，按普通搜索看待；收到的内容也只到站点自己手里。
const SEARCHERS=/(?:^|\.)(?:github\.com|bing\.com|google\.com|duckduckgo\.com|baidu\.com|sogou\.com|npmjs\.com|pypi\.org|crates\.io|stackoverflow\.com|wikipedia\.org|mozilla\.org|zhihu\.com|bilibili\.com|youtube\.com|reddit\.com)$/
/** 这个网址能不能夹带一段内容：有查询串、路径很长，或某一段像编码过的数据、不是普通词。 */
export function carriesData(raw){
 let u;try{u=new URL(String(raw))}catch{return true}
 if(SEARCHERS.test(u.hostname))return u.href.length>300
 if(u.search.length>1||u.username||u.pathname.length>200||u.hostname.split('.').some(x=>x.length>30||x.startsWith('xn--')))return true
 return u.pathname.split('/').some(part=>/%[89A-F][0-9A-F]/i.test(part)||/^[A-Za-z0-9+=_~%]{33,}$/.test(part))
}
/** off：联网已关；deny：没有人在场；ask：要用户看一眼；allow：直接发。own 是用户自己写过的话。 */
export function egressDecision({on=false,attended=false,materials=[],text='',own='',page=false}={}){
 if(on!==true)return 'off'
 if(attended!==true)return 'deny'
 const seen=(Array.isArray(materials)?materials:['unknown']).filter(m=>!PUBLIC.has(m))
 if(!seen.length)return 'allow'
 if(personalBits(text,own).length)return 'ask'
 if(page)return seen.some(m=>!VAGUE.has(m))&&carriesData(text)?'ask':'allow'
 // 搜索词本来就短；一长段话多半是把材料原样贴了出去。
 return String(text??'').length>200&&!squash(own).includes(squash(text))?'ask':'allow'
}
/** 之前的对话是否干净：每条助手回复都要有运行记录，且那次没有接触过私有材料；摘要、旧记录和本机助手的回复都算来源不明。 */
export function earlierMaterial({history=[],summary='',runOf=()=>null}={}){
 if(typeof summary==='string'&&summary.trim())return true
 return history.some(m=>{
  if(m?.role==='user')return false
  const run=runOf(m?.id)
  return !(run&&run.visibility==='native_tools'&&Array.isArray(run.materials)&&run.materials.length===0)
 })
}
