// 结构化任务清单：模型整份重写（与 Claude Code 的 TodoWrite 同形），宿主保存并展示进度。
// 清单是宿主事实：模型自报的完成状态只代表“已报告”，界面与恢复提示都按宿主记录显示。
export const TODO_MAX=40
export const TODO_TITLE_MAX=200
export const TODO_STATES=Object.freeze(['pending','in_progress','completed'])
const fail=code=>{throw Object.assign(Error(code),{code})}

/** 校验并规范化清单；不合法抛 code='bad_args'。 */
export function normalizeTodos(items){
 if(!Array.isArray(items)||!items.length||items.length>TODO_MAX)fail('bad_args')
 const out=[]
 for(const [i,item] of items.entries()){
  if(item===null||typeof item!=='object'||Array.isArray(item))fail('bad_args')
  const title=typeof item.title==='string'?item.title.replace(/\s+/g,' ').trim():''
  if(!title||title.length>TODO_TITLE_MAX)fail('bad_args')
  const status=item.status===undefined?'pending':item.status
  if(!TODO_STATES.includes(status))fail('bad_args')
  out.push({id:i+1,title,status})
 }
 return out
}

export function todoProgress(items){
 const list=Array.isArray(items)?items:[]
 const done=list.filter(t=>t.status==='completed').length
 const active=list.filter(t=>t.status==='in_progress').length
 return {total:list.length,done,active,pending:list.length-done-active}
}

/** 界面展示用的一行进度文字。 */
export function todoProgressText(items){
 const p=todoProgress(items)
 if(!p.total)return ''
 return p.done+'/'+p.total+' done'+(p.active?', '+p.active+' in progress':'')
}

/** 用户在界面上勾选一项：完成与未完成互换；进行中视为未完成。 */
export function toggleTodo(items,index){
 const list=Array.isArray(items)?items.map(t=>({...t})):[]
 const item=list[index]
 if(!item)fail('bad_args')
 item.status=item.status==='completed'?'pending':'completed'
 return list
}
