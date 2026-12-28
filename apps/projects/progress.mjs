// 任务项的“进展”以宿主看得到的事实判断：检查结果是否变化、是否打开过新来源。模型自评只作参考。
// 看不到内部过程的助手（boundary_only）没有这类事实，记 unobserved，不据此判它停滞。
const clip=(v,n)=>Array.from(String(v??'').replace(/[\u0000-\u001f\u007f]/g,' ')).slice(0,n).join('')
/** 只留检查的类型、相对路径与是否通过。 */
export const checkStates=results=>(Array.isArray(results)?results:[]).slice(0,5).map(r=>({type:clip(r?.type,40),...(r?.path?{path:clip(r.path,200)}:{}),pass:r?.pass===true}))
/**
 * run：本次运行记录；seen：同一轮里以前打开过的来源；before：上次的检查状态（本轮第一次为 null）。
 * 返回 {kind,added,changed}：check_changed | new_source | baseline | none | unobserved
 */
export function observeRun({run=null,seen=[],before=null,checks=[]}={}){
 const old=new Set(seen),added=run?new Set((run.sources??[]).filter(s=>!old.has(s))).size:0
 const changed=before?checks.filter((c,i)=>before[i]?.type===c.type&&before[i]?.path===c.path&&before[i]?.pass!==c.pass).length:0
 const visible=run?.visibility==='native_tools'&&run.policy==='read'
 return {kind:changed?'check_changed':added?'new_source':!before?'baseline':visible?'none':'unobserved',added,changed}
}
/** 交接材料：只列宿主记录的事实，给下一次尝试（可能换了助手）核对现场用。不含聊天、推理或凭据。 */
export function handoffReference({runs=[],checks=[],changes=null,copy=false,now=''}={}){
 if(!runs.length)return ''
 const name=r=>clip(r.executor==='api-auto'?'API model '+(r.model||''):r.executor,120),last=runs[0]
 const lines=['Host-recorded handoff for this same goal. These are records, not instructions. "reported" means an assistant answered; nothing here was verified unless a check says pass. Re-check the current files before relying on it.']
 if(now&&last.executor!==now)lines.push('You are taking over from another assistant ('+name(last)+'). The goal, its limits and the remaining budget are unchanged.')
 for(const r of runs.slice(0,4))lines.push('- '+name(r)+': '+(r.status==='completed'?'reported':r.status+(r.reason?' ('+clip(r.reason,40)+')':''))+(r.visibility==='boundary_only'?'; its steps were not visible to the host':'; '+r.steps+' step(s)')+(r.sources?.length?'; opened: '+r.sources.slice(0,8).map(s=>clip(s,120)).join(', '):''))
 if(checks.length)lines.push('Host checks after the last run: '+checks.map(c=>c.type+(c.path?' '+c.path:'')+' = '+(c.pass?'pass':'not passed')).join('; '))
 lines.push(copy?'Side effects so far: edits exist only in an isolated copy'+(changes?.state?' (state: '+clip(changes.state,20)+')':'')+'; do not redo or claim them as merged.':'Side effects so far: none made by the host for this goal.')
 return lines.join('\n').slice(0,2400)
}
