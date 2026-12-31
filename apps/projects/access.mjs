// 各接入方式在派发时的只读约束等级。只描述已有证据，不把提示词、换目录或事后检查当成限制。
//  enforced  ：由助手自身的沙箱或工具白名单强制只读，且启动时关闭用户配置里的外部工具
//              codex：只读沙箱，并由宿主确认 MCP、插件与钩子已关闭（沙箱管不到它们）；仍可读取目录外文件
//              claude：--restricted，仅开放读取工具，文件工具限于工作目录
//  no_tools  ：没有本机文件与命令工具（HTTP 接口；Pi 在无人看着时禁用工具，有人在场的协作副本里才读写）
//  gated     ：助手请求权限时由宿主拒绝写入类操作，但它可能不请求；每次派发都要用户批准
//  unverified：没有可验证的只读模式，不参与派发
const LEVELS=Object.freeze({codex:'enforced',claude:'enforced',http:'no_tools',cli:'no_tools',acp:'gated'})
export const readAccess=kind=>typeof kind==='string'&&Object.hasOwn(LEVELS,kind)?LEVELS[kind]:'unverified'
export const canDispatch=kind=>readAccess(kind)!=='unverified'
/** 无人逐次批准时也能运行的等级。 */
export const canRunUnattended=kind=>['enforced','no_tools'].includes(readAccess(kind))
/** 能在独立副本里写文件的接入方式：写入范围由其自身沙箱或工具权限限制在工作目录内，并已实测。 */
export const canWrite=kind=>readAccess(kind)==='enforced'
export const teamAccess=member=>member?.kind==='http'&&member.tools===true?'file_tools':
 ['agy','qoder','zcode','openclaw','cli'].includes(member?.kind)?'gated':readAccess(member?.kind)
/**
 * 执行策略与助手身份分开：
 *  chat      ：普通对话与项目对话，沿用用户原有的助手模式
 *  read      ：Bot 主助手（直聊、任务、定时、总管）与派发的只读执行
 *  copy_edit ：已批准计划里、在独立副本中写文件
 * 返回 allow | needs_human | unsupported | deny。needs_human 表示没有人在场时不能运行。
 */
export function resolvePolicy(kind,policy,{attended=true,teamCopy=false,tools=false}={}){
 if(teamCopy&&attended&&['read','copy_edit'].includes(policy)&&['gated','file_tools'].includes(teamAccess({kind,tools})))return 'allow'
 if(policy==='chat')return 'allow'
 if(policy==='copy_edit')return canWrite(kind)?'allow':'unsupported'
 if(policy!=='read')return 'deny'
 const level=readAccess(kind)
 return level==='unverified'?'unsupported':level==='gated'&&!attended?'needs_human':'allow'
}
const READ_KINDS=new Set(['read','search','think'])
/** ACP 权限请求：派发时只放行读取类，且只放行一次；类型缺失或未知一律拒绝。 */
export function acpPermission(params,strict){
 const options=Array.isArray(params?.options)?params.options:[],pick=kind=>options.find(o=>o?.kind===kind)
 // 只有明确的 false（普通对话）才走原有行为；漏传按严格处理。
 if(strict===false)return pick('allow_once')||pick('allow_always')||null
 return READ_KINDS.has(params?.toolCall?.kind)?pick('allow_once')||null:pick('reject_once')||null
}
