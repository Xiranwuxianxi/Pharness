// 运行事件的唯一入口：按类型只收白名单字段，先裁剪再序列化，保证存下来的始终是完整 JSON。
// 不保存工具原文、回答正文、命令行或环境；被裁剪的字段在 cut 里记下原始长度。
import {redact} from '../evidence.mjs'

export const EVENT_MAX=4000
const text=n=>v=>typeof v==='string'?{v,max:n}:null
// 网址参数里的密钥不进运行记录。
const address=v=>typeof v==='string'?{v:v.replace(/([?&][^=&#]*(?:key|token|secret|passw|auth|sig)[^=&#]*=)[^&#]+/gi,'$1***'),max:300}:null
const flag=v=>typeof v==='boolean'?{v}:null
const count=v=>Number.isSafeInteger(v)&&v>=0?{v}:null
const whole=v=>Number.isSafeInteger(v)?{v}:null
const list=(items,n)=>v=>Array.isArray(v)?{list:v.filter(x=>typeof x==='string').slice(0,items),max:n,total:v.length}:null
// 结构化短条目：每项按 shape 逐字段裁剪，只留界面要显示的那几项。
const entries=(items,shape)=>v=>Array.isArray(v)?{items:v.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)).slice(0,items),shape,total:v.length}:null
// 工具参数只留界面要显示的几项；内容类参数一律不记。
const ARGS={action:text(20),path:text(300),from:text(300),to:text(300),url:address,part:count,query:text(200),start:count,lines:count,depth:count,max:count}
const args=v=>v&&typeof v==='object'&&!Array.isArray(v)?{fields:v,shape:ARGS}:null
const call={id:text(80),name:text(80)}
const SHAPES={
 accepted:{files:flag,executor:text(120),visibility:text(20),policy:text(20),attended:flag},
 model_waiting:{turn:count,closing:text(20)},
 model_timeout:{},
 tools_unsupported:{},
 tool_started:{...call,args},
 tool_rejected:{...call,code:text(40),nameLength:count},
 tool_result:{...call,ok:flag,fresh:flag,code:text(40),source:list(20,150),truncated:flag,chars:count,egress:text(10),cancel:text(20),url:text(300),via:text(20)},
 egress_request:{destination:text(40),query:text(200),materials:list(5,40)},
 egress_decision:{decision:text(20)},
 // 命令只记程序名与结果，命令行与输出都不入库：批准界面显示的参数来自内存里的待批准项。
 command_request:{program:text(60),level:text(10)},
 command_decision:{decision:text(20)},
 command_started:{program:text(60),verify:flag,copy:flag,hash:text(64),box:flag},
 command_finished:{program:text(60),ok:flag,code:text(40),ms:count,timedOut:flag,canceled:flag,verify:flag,copy:flag,hash:text(64)},
 todo_updated:{total:count,done:count,active:count},
 edits_ready:{files:count,risky:list(20,150)},
 // 本轮实际带进上下文的参考：摘要、索引条目和用户在别处说过的话（编号为负）。只记标题与时间，不记正文。
 context_refs:{summaryTitle:text(120),summaryCovered:count,summaryChars:count,excluded:count,
  recall:entries(10,{id:whole,kind:text(20),title:text(120),at:text(40)})},
 executor_started:{executor:text(120)},
 executor_ended:{ok:flag,code:text(40),phase:text(20),chars:count,ms:count},
 // 协作只记派给谁、做什么标题和结果状态，不记任务正文与回答。
 team_started:{helper:text(80),title:text(80),mode:text(10)},
 team_finished:{helper:text(80),title:text(80),ok:flag,ms:count,files:count},
 // 全托管的互审：谁同意、谁不同意、为什么，事后都能查。
 review_started:{kind:text(20),action:text(300)},
 review_opinion:{reviewer:text(80),decision:text(10),risk:text(10),round:count,reason:text(300)},
 review_finished:{allow:flag,why:text(20),reason:text(20)},
 review_saved:{files:count},
 // 在真实文件夹里动手之前留的备份：界面凭 id 还原。
 backup_saved:{id:text(40),files:count},
 // 网页已在右侧面板打开：界面据此把面板亮出来。
 page_shown:{},
 loop_pivot:{name:text(80),steps:count},
 loop_redirect:{count,steps:count}
}
/** 返回可直接入库的 JSON 文本；未知类型只留类型名，不留内容。 */
export function eventJson(type,data={}){
 const cut={}
 const clip=(value,max,name)=>{
  const safe=redact(value).replace(/[\u0000-\u001f\u007f]/g,' '),chars=Array.from(safe)
  if(chars.length<=max)return safe
  cut[name]=chars.length;return chars.slice(0,max).join('')
 }
 const pick=(shape,source,prefix='')=>{
  const out={}
  for(const [key,read] of Object.entries(shape)){
   let value,hit
   // 恶意对象的取值器或代理抛错时，只丢这一项。
   try{value=source?.[key];hit=value===undefined||value===null?null:read(value)}catch{hit=null}
   if(!hit)continue
   const name=prefix+key
   if(hit.fields)out[key]=pick(hit.shape,hit.fields,name+'.')
   else if(hit.list){out[key]=hit.list.map(x=>clip(x,hit.max,name));if(hit.total>hit.list.length)cut[name]=hit.total}
   else if(hit.items){
    const rows=hit.items.map(x=>pick(hit.shape,x,name+'.')).filter(o=>Object.keys(o).length)
    if(rows.length)out[key]=rows
    if(hit.total>hit.items.length)cut[name]=hit.total
   }
   else out[key]=hit.max?clip(hit.v,hit.max,name):hit.v
  }
  return out
 }
 const known=Object.hasOwn(SHAPES,type),out=known?pick(SHAPES[type],data):{dropped:true}
 if(Object.keys(cut).length)out.cut=cut
 const json=JSON.stringify(out)
 // 字段上限已保证放得下；仍以完整 JSON 为底线，不截断文本。
 return json.length<=EVENT_MAX?json:JSON.stringify({...(typeof out.name==='string'?{name:out.name}:{}),...(typeof out.code==='string'?{code:out.code}:{}),dropped:true})
}
