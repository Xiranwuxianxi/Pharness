// 宿主级 Pre-Flight 契约闸（v0.50 #1）：
// 零成本确定性检查，绝不静默篡改模型参数；命中问题时返回可恢复提示。
const STRIP_EXT=/\.(exe|cmd|bat)$/i

export function basenameLower(program){
  const s=String(program??'').trim()
  if(!s)return ''
  const parts=s.split(/[\\/]/)
  return (parts[parts.length-1]||'').replace(STRIP_EXT,'').toLowerCase()
}

/**
 * 检查 run_command 的 {program, args} 参数契约。
 * 典型错误（M3 Run 2）：program='node' 且 args=['node','script.mjs']。
 */
export function checkRunCommandArgs({program,args=[]}={}){
  const prog=String(program??'').trim()
  const list=Array.isArray(args)?args:[]
  if(!prog)return {ok:false,code:'bad_args',hint:'Missing program name.'}
  if(!list.length)return {ok:true}
  const pBase=basenameLower(prog)
  const firstBase=basenameLower(list[0])
  if(pBase&&firstBase===pBase){
    return {
      ok:false,
      code:'duplicate_program',
      hint:`program is already "${prog}", so do not repeat "${list[0]}" as args[0]. Call again with args=${JSON.stringify(list.slice(1))}.`,
    }
  }
  return {ok:true}
}

const SENSITIVE_CONFIG_RE=/(^|[\\/])(\.github[\\/]|package\.json$|package-lock\.json$|pnpm-lock\.yaml$|Cargo\.toml$|Cargo\.lock$|tauri\.conf\.json$|\.env(\.|$)|\.pharness[\\/]permissions\.json$|eslint|tsconfig|vite\.config|vitest\.config|jest\.config)/i

/**
 * 标记待审改动里涉及 CI / 权限 / 锁文件 / 测试与构建配置的高敏感路径（提示而非硬禁）。
 */
export function flagRiskyDiffPaths(paths=[]){
  const flagged=[]
  for(const raw of paths){
    const p=String(raw??'').trim()
    if(!p)continue
    if(SENSITIVE_CONFIG_RE.test(p))flagged.push(p)
  }
  return {risky:flagged.length>0,paths:flagged}
}
