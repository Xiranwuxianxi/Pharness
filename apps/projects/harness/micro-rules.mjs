// 按项目特征动态挂载极简微规则卡（v0.50 #3）：
// 每次最多注入 3 条短规则，并记录命中/成功率，避免塞满上下文稀释小模型注意力。
export const MAX_MICRO_RULES=3

const CATALOG=[
  {
    id:'node-test-format',
    when:ctx=>!!ctx.hasPackageJson&&/\bnode\s+--test\b/.test(String(ctx.testScript||'')),
    text:'Run tests with program="node" and args=["--test","<file>"]; never repeat "node" in args[0].',
  },
  {
    id:'ui-i18n-pair',
    when:ctx=>Array.isArray(ctx.changedFiles)&&ctx.changedFiles.some(f=>/public[\\/](app\.js|i18n\.js|style\.css)$/.test(String(f))),
    text:'When changing UI or i18n, re-run the matching *.ui.test.mjs and i18n.test.mjs.',
  },
  {
    id:'tauri-resource-check',
    when:ctx=>!!ctx.hasTauri&&Array.isArray(ctx.changedFiles)&&ctx.changedFiles.some(f=>/apps[\\/]projects[\\/]|src-tauri[\\/]/.test(String(f))),
    text:'After changing desktop-bundled modules or Rust files, verify prepare/resource bundling.',
  },
  {
    id:'rust-cargo-offline',
    when:ctx=>!!ctx.hasCargoToml,
    text:'Check Rust changes with offline/locked cargo flags when available; avoid unnecessary cold rebuilds.',
  },
]

export function selectMicroRules(ctx={},{max=MAX_MICRO_RULES,disabledIds=[]}={}){
  const off=new Set(disabledIds)
  const cap=Math.max(0,Math.min(MAX_MICRO_RULES,Number(max)||MAX_MICRO_RULES))
  const picked=[]
  for(const r of CATALOG){
    if(off.has(r.id))continue
    let match=false
    try{match=!!r.when(ctx)}catch{match=false}
    if(!match)continue
    picked.push({id:r.id,text:r.text})
    if(picked.length>=cap)break
  }
  return picked
}

export function formatMicroRules(rules=[]){
  if(!rules.length)return ''
  return 'Project rules:\n'+rules.map(r=>'- '+r.text).join('\n')
}
