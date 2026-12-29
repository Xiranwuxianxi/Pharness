// 桌面反射快指令：零 LLM 解析明确、低歧义的常用动作。
// 约束：只产出结构化动作建议，仍须经过 desktop.mjs 的授权与 assessRisk() 策略校验。
const PATTERNS=[
  {match:/^(?:向下滚(?:动)?|往下翻|scroll\s+down)(?:\s*(\d{1,2}))?$/i,build:m=>({op:'scroll',args:{direction:'down',amount:clampAmt(m[1])}})},
  {match:/^(?:向上滚(?:动)?|往上翻|scroll\s+up)(?:\s*(\d{1,2}))?$/i,build:m=>({op:'scroll',args:{direction:'up',amount:clampAmt(m[1])}})},
  {match:/^(?:向左滚(?:动)?|scroll\s+left)(?:\s*(\d{1,2}))?$/i,build:m=>({op:'scroll',args:{direction:'left',amount:clampAmt(m[1])}})},
  {match:/^(?:向右滚(?:动)?|scroll\s+right)(?:\s*(\d{1,2}))?$/i,build:m=>({op:'scroll',args:{direction:'right',amount:clampAmt(m[1])}})},
  {match:/^(?:回到顶部|滚到顶部|top|go\s+to\s+top)$/i,build:()=>({op:'key',args:{key:'home',modifiers:['ctrl']}})},
  {match:/^(?:到底部|滚到底部|bottom|go\s+to\s+bottom)$/i,build:()=>({op:'key',args:{key:'end',modifiers:['ctrl']}})},
  {match:/^(?:播放|暂停|继续播放|播放\/暂停|play|pause|toggle\s+play)$/i,build:()=>({op:'key',args:{key:'space',modifiers:[]}})},
  {match:/^(?:全屏|退出全屏|fullscreen|toggle\s+fullscreen)$/i,build:()=>({op:'key',args:{key:'f11',modifiers:[]}})},
  {match:/^(?:按?回车|确认键|press\s+enter|enter)$/i,build:()=>({op:'key',args:{key:'enter',modifiers:[]}})},
  {match:/^(?:按?esc|取消键|返回|escape|press\s+esc)$/i,build:()=>({op:'key',args:{key:'esc',modifiers:[]}})},
  {match:/^(?:下一页|下翻|page\s*down)$/i,build:()=>({op:'key',args:{key:'pagedown',modifiers:[]}})},
  {match:/^(?:上一页|上翻|page\s*up)$/i,build:()=>({op:'key',args:{key:'pageup',modifiers:[]}})},
  {match:/^(?:切换下一个|下一项|tab)$/i,build:()=>({op:'key',args:{key:'tab',modifiers:[]}})},
  {match:/^(?:点(?:击)?\s*#?(\d{1,3})|click\s*(?:mark\s*)?#?(\d{1,3}))$/i,build:m=>({op:'click_mark',args:{mark:Number(m[1]||m[2])}})},
]

function clampAmt(raw){
  const n=Number(raw)
  if(!Number.isFinite(n)||n<=0)return 3
  return Math.min(20,Math.round(n))
}

/**
 * 解析单句用户意图。仅命中唯一、明确、无歧义的短指令时返回 {op, args, fast:true}；
 * 含复合连接词（然后/再/并/then/and）或较长句子一律返回 null 交给模型处理。
 */
export function matchReflex(input){
  const text=String(input??'').trim()
  if(!text||text.length>40)return null
  if(/然后|并且|接着|再|\bthen\b|\band\b|[,，;；]/i.test(text))return null
  for(const p of PATTERNS){
    const m=p.match.exec(text)
    if(m)return {...p.build(m),fast:true,raw:text}
  }
  return null
}
