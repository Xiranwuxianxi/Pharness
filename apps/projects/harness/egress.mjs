// 查询能不能直接发出，由宿主按“这次运行接触过什么材料”决定；模型不能自己声明某段内容是公开的。
// 标签只帮助决定要不要问用户，不证明模型写出的查询不含私有信息。
export const MATERIALS=Object.freeze(['opened_files','bot_context','earlier_material','signed_in_page'])
/** off：联网已关；deny：没有人在场；ask：接触过私有或来源不明的材料，逐条预览批准；allow：只有用户本次写的内容。 */
export function egressDecision({on=false,attended=false,materials=[]}={}){
 if(on!==true)return 'off'
 if(attended!==true)return 'deny'
 return Array.isArray(materials)&&materials.length===0?'allow':'ask'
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
