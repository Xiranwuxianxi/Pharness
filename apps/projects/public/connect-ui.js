// 接入外部服务的界面：回复下面的私密表单、设置里的“添加”入口。
// 用户填的内容只从输入框直接交给本机后端，不写进页面状态、草稿或浏览器存储。
import {t,getLang,localize} from './i18n.js'

const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const zh=()=>getLang()==='zh'
export const connectTitle=c=>String((zh()&&c?.titleZh)||c?.title||'')
const linked=text=>escape(text)
const LOCK='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3M5 11h14v10H5zM12 15v2"/></svg>'
const PLUG='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8zM12 16v5"/></svg>'

/** 失败原因只说人话；厂商原话放在后面，里面的真实值已经被后端换成变量名。 */
export function connectErrorText(r,card){
 const label=(card?.fields||[]).find(f=>f.key===r?.field),code=String(r?.code||'mcp_failed')
 if(code==='connect_missing')return t('connect.err.missing',{field:label?fieldLabel(label):String(r?.field||'')})
 if(code==='connect_value')return t('connect.err.value',{field:label?fieldLabel(label):''})
 const key='connect.err.'+code,own=t(key)
 return (own===key?t('connect.err.other',{code}):own)+(r?.detail?' '+t('connect.err.said',{text:localize(String(r.detail))}):'')
}
export const fieldLabel=f=>String((zh()&&f?.labelZh)||f?.label||f?.key||'')
function fieldHtml(card,f){
 const id='cf-'+card.id+'-'+f.key,help=String((zh()&&f.helpZh)||f.help||''),kept=(card.filled||[]).includes(f.key)
 return '<label for="'+escape(id)+'"><span>'+escape(fieldLabel(f))+(f.optional?' <i>'+escape(t('connect.optional'))+'</i>':'')+'</span>'+
  '<input id="'+escape(id)+'" name="'+escape(f.key)+'" type="'+(f.secret?'password':'text')+'" autocomplete="'+(f.secret?'new-password':'off')+'" spellcheck="false" autocapitalize="off" maxlength="4000"'+
  (kept?' placeholder="'+escape(t('connect.kept'))+'"':'')+(help?' aria-describedby="'+escape(id)+'-h"':'')+'>'+
  (help?'<small id="'+escape(id)+'-h">'+linked(help)+'</small>':'')+'</label>'
}
/** 表单卡片：对话里挂在回复下面，设置里放在弹窗中，用的是同一份。 */
export function connectCardHtml(card,{chat=true}={}){
 const title=connectTitle(card)
 const head=(tone,label)=>'<header>'+PLUG+'<div><small>'+escape(t('connect.kind'))+'</small><strong>'+escape(title)+'</strong></div><b class="work-state '+tone+'">'+escape(label)+'</b></header>'
 if(!card||card.gone)return '<section class="work-card gone"><p>'+escape(t('connect.gone'))+'</p></section>'
 if(card.status==='done')return '<section class="work-card connect-card">'+head('ok',t(card.connected?'connect.done':'connect.removed'))+(card.connected?'<p>'+escape(t('connect.tools',{count:card.tools}))+'</p>':'')+'</section>'
 if(card.status==='canceled')return '<section class="work-card connect-card gone">'+head('off',t('connect.canceled'))+'<footer>'+button('again',card,t('connect.again'))+'</footer></section>'
 const busy=card.status==='busy',login=card.auth==='login'||card.auth==='client'
 return '<section class="work-card connect-card"'+(busy?' aria-busy="true"':'')+'>'+head(busy?'wait':'off',t(busy?(login?'connect.waiting':'connect.busy'):'connect.todo'))+
  '<form data-connect-form="'+escape(card.id)+'" autocomplete="off" novalidate>'+
  (card.note?'<p>'+escape(card.note)+'</p>':'')+
  (card.fields.length?card.fields.map(f=>fieldHtml(card,f)).join(''):'<p>'+escape(t(login?'connect.loginOnly':'connect.nothing'))+'</p>')+
  '<div class="connect-where"><small>'+escape(t(card.transport==='http'?'connect.to':'connect.runs'))+'</small><code>'+escape(card.target.startsWith('pharness:')?t('connect.builtin'):card.target)+'</code>'+(card.known?'':'<small class="connect-warn">'+escape(t(card.transport==='http'?'connect.unknown':'connect.unknownRun'))+'</small>')+'</div>'+
  (card.replaces?'<small class="connect-warn">'+escape(t('connect.replaces',{name:title}))+'</small>':'')+
  (card.fields.length?'<small class="connect-lock">'+LOCK+escape(t('connect.private'))+'</small>':'')+
  '<p class="danger" role="alert" data-connect-error hidden></p>'+
  '<footer><button type="submit" class="small primary"'+(busy?' disabled':'')+'>'+escape(t(busy?'connect.working':login?'connect.login':chat?'connect.submitChat':'connect.submit'))+'</button>'+
  button('cancel',card,t(busy?'connect.stop':'connect.cancel'))+
  (/^https:\/\//.test(card.docs||'')?'<a href="'+escape(card.docs)+'" target="_blank" rel="noopener noreferrer">'+escape(t('connect.docs'))+'</a>':'')+'</footer></form></section>'
}
const button=(act,card,label)=>'<button type="button" class="small" data-connect="'+act+'" data-id="'+escape(card.id)+'">'+escape(label)+'</button>'

/** 设置页「MCP」顶部的添加入口：说一句交给助手，或者粘贴现成配置。 */
export function connectAddHtml(){
 return '<section class="connect-add"><form id="connect-ask"><label for="connect-say">'+escape(t('connect.add.title'))+'</label><div><input id="connect-say" maxlength="300" autocomplete="off" placeholder="'+escape(t('connect.add.placeholder'))+'"><button type="submit" class="cn-btn primary">'+escape(t('connect.add.ask'))+'</button></div></form>'+
  '<details><summary>'+escape(t('connect.add.paste'))+'</summary><form id="connect-paste"><textarea id="connect-config" rows="6" maxlength="20000" spellcheck="false" aria-label="'+escape(t('connect.add.paste'))+'" placeholder="{ &quot;mcpServers&quot;: { … } }"></textarea><button type="submit" class="cn-btn">'+escape(t('connect.add.read'))+'</button><small>'+escape(t('connect.add.pasteNote'))+'</small></form></details></section>'
}

/** 表单的行为。refresh 在状态变化后重画，onDone 在接通后调用。 */
export function createConnectUi({rpc,refresh,onDone}){
 async function submit(form){
  const id=Number(form.dataset.connectForm),error=form.querySelector('[data-connect-error]'),send=form.querySelector('[type=submit]')
  if(form.dataset.busy)return
  const values=Object.fromEntries([...form.querySelectorAll('input[name]')].map(x=>[x.name,x.value]))
  const card=form._card,label=send.textContent,login=card?.auth==='login'||card?.auth==='client'
  form.dataset.busy='1';form.closest('.connect-card')?.setAttribute('aria-busy','true')
  send.disabled=true;send.textContent=t(login?'connect.waiting':'connect.working');error.hidden=true
  const stop=form.querySelector('[data-connect=cancel]');if(stop)stop.textContent=t('connect.stop')
  let r
  try{r=await rpc({op:'connectSubmit',id,values})}
  catch(e){r={ok:false,code:'other',detail:String(e?.message??e)}}
  delete form.dataset.busy;form.closest('.connect-card')?.removeAttribute('aria-busy')
  send.disabled=false;send.textContent=label;if(stop)stop.textContent=t('connect.cancel')
  if(r?.ok){for(const x of form.querySelectorAll('input[name]'))x.value='';await refresh(id);return onDone(r,id)}
  if(r?.code==='aborted')return
  // 填过的内容留在输入框里，改一处就能再试。
  error.textContent=connectErrorText(r,card);error.hidden=false
  form.querySelector(r?.field?'[name="'+r.field+'"]':'input[name]')?.focus?.()
 }
 async function click(b){
  const id=Number(b.dataset.id),busy=!!b.closest('form')?.dataset.busy
  if(b.dataset.connect==='cancel'){await rpc({op:'connectCancel',id});if(!busy)await refresh(id)}
  else if(b.dataset.connect==='again'){await rpc({op:'connectReopen',id});await refresh(id)}
 }
 return {submit,click}
}
