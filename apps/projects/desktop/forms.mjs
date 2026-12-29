// 中英文语义填表规则：只把界面输入字段映射到 Pharness 本地资料夹的 {{占位符}}。
// 安全硬边界：跳过密码、验证码、CVV 等敏感字段；绝不接触或输出真实字段值。
const SKIP_FIELD=/密码|口令|验证码|校验码|动态码|安全码|cvv|cvc|otp|passcode|password|passwd|pin\b|captcha|verification/i
const EDITABLE_ROLE=/edit|textfield|textbox|textarea|combobox|input|document/i

const RULES=[
  {key:'name',patterns:[/姓名|全名|收货人|联系人|真实姓名/i,/\bfull\s*name\b|\byour\s*name\b|\brecipient\b|\bcontact\s*name\b|^name$/i]},
  {key:'first_name',patterns:[/名(?!称)|名字/i,/\bfirst\s*name\b|\bgiven\s*name\b/i]},
  {key:'last_name',patterns:[/姓氏|^姓$/i,/\blast\s*name\b|\bsurname\b|\bfamily\s*name\b/i]},
  {key:'email',patterns:[/邮箱|电子邮件|电子邮箱/i,/\be-?mail\b/i]},
  {key:'phone',patterns:[/手机|手机号|联系电话|电话号码|电话/i,/\bphone\b|\bmobile\b|\btel(ephone)?\b/i]},
  {key:'address',patterns:[/地址|详细地址|收货地址|住址|通信地址/i,/\bstreet\b|\baddress\b/i]},
  {key:'city',patterns:[/城市|所在城市|^市$/i,/\bcity\b|\btown\b/i]},
  {key:'postal_code',patterns:[/邮编|邮政编码/i,/\bzip\b|\bpostal\s*code\b|\bpostcode\b/i]},
  {key:'company',patterns:[/公司|单位|组织|企业名称/i,/\bcompany\b|\borgani[sz]ation\b|\bemployer\b/i]},
  {key:'id_number',patterns:[/身份证|证件号|身份证号/i,/\bid\s*number\b|\bnational\s*id\b|\bpassport\b/i]},
  {key:'username',patterns:[/用户名|账号|登录名/i,/\buser\s*name\b|\blogin\s*id\b|\baccount\b/i]},
]

function normalizeProfileKeys(profileNames=[]){
  const map=new Map()
  for(const raw of profileNames){
    const k=String(raw??'').trim()
    if(!k)continue
    map.set(k.toLowerCase(),k)
  }
  return map
}

function findProfileKey(canonicalKey,aliases,profileMap){
  if(profileMap.has(canonicalKey))return profileMap.get(canonicalKey)
  for(const [low,orig] of profileMap){
    if(low===canonicalKey)return orig
    if(aliases.some(re=>re.test(orig)))return orig
  }
  return null
}

/**
 * 为可编辑控件生成语义填表计划（仅返回 {{占位符}}，不包含任何真实值）。
 * 返回 { plan: [{ref, label, field, placeholder, x, y}], skipped: [{ref, label, reason}] }。
 */
export function planFormFill(nodes=[],profileNames=[]){
  const profileMap=normalizeProfileKeys(profileNames)
  const plan=[],skipped=[]
  for(const n of nodes){
    if(!n||n.enabled===false)continue
    if(!EDITABLE_ROLE.test(String(n.role||'')))continue
    const label=String(n.name||n.label||'').trim()
    if(n.password||SKIP_FIELD.test(label)){
      skipped.push({ref:n.ref??null,label:label.slice(0,60),reason:n.password?'password':'sensitive_field'})
      continue
    }
    if(!label)continue
    let matched=null
    for(const rule of RULES){
      if(!rule.patterns.some(re=>re.test(label)))continue
      const field=findProfileKey(rule.key,rule.patterns,profileMap)
      if(field){matched=field;break}
    }
    if(!matched)continue
    plan.push({
      ref:n.ref??null,
      label:label.slice(0,60),
      field:matched,
      placeholder:'{{'+matched+'}}',
      x:Number.isFinite(n.x)&&Number.isFinite(n.w)?Math.round(n.x+n.w/2):null,
      y:Number.isFinite(n.y)&&Number.isFinite(n.h)?Math.round(n.y+n.h/2):null,
    })
  }
  return {plan,skipped}
}

export const FORM_RULE_KEYS=Object.freeze(RULES.map(r=>r.key))
