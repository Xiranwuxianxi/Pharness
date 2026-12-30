// Slash commands in the desktop composer. The list, availability and execution all come from the
// shared registry through commandList / commandRun; this file only draws and handles keys.
export function matchSlash(list,text,limit=9){
 const m=/^\/([\w-]*)$/.exec(text);if(!m)return null
 const q=m[1].toLowerCase(),score=n=>n===q?100:n.startsWith(q)?80-n.length/10:n.includes(q)?50-n.length/10:0
 return list.map(c=>({c,s:q?Math.max(score(c.name),...c.alias.map(score)):1})).filter(x=>x.s>0).sort((a,b)=>b.s-a.s).slice(0,q?limit:list.length).map(x=>x.c)
}
export const slashCommand=(list,text)=>{const n=/^\/([\w-]+)(?=\s|$)/.exec(text)?.[1]?.toLowerCase();return n?list.find(c=>c.name===n||c.alias.includes(n))??null:null}
export function slashMenuHtml(items,index,{t,escape}){
 return '<div class="slash-list" role="listbox" aria-label="'+escape(t('slash.title'))+'">'+items.map((c,i)=>'<button type="button" role="option" id="slash-'+i+'" data-slash="'+i+'" aria-selected="'+(i===index)+'" class="'+(i===index?'on':'')+(c.reason?' off':'')+'"><code>/'+escape(c.name)+'</code>'+(c.args?'<small class="slash-args">'+escape(c.args)+'</small>':'')+'<span>'+escape(c.reason||c.description)+'</span></button>').join('')+'</div><small class="slash-hint">'+escape(t('slash.hint'))+'</small>'
}
export function slashResultHtml(r,{t,escape}){
 return '<div class="slash-out'+(r.error?' bad':'')+'" role="status"><header><code>'+escape(r.line)+'</code><button type="button" class="small" data-slash-act="close" aria-label="'+escape(t('common.close'))+'" title="'+escape(t('common.close'))+'">×</button></header>'+
  (r.busy?'<p>'+escape(t('slash.running'))+'</p>':r.confirm?'<p>'+escape(r.confirm)+'</p><footer><button type="button" class="small" data-slash-act="close">'+escape(t('common.cancel'))+'</button><button type="button" class="small primary" data-slash-act="confirm">'+escape(t('slash.confirm'))+'</button></footer>':'<pre tabindex="0">'+escape(r.text)+'</pre>')+'</div>'
}
export function slashSessionHtml(s,{t,escape}){
 const parts=[s.modelName,s.effort&&t('slash.effort',{level:s.effort}),s.readOnly&&t('slash.readOnly')].filter(Boolean)
 return parts.length?'<button type="button" class="slash-chip" data-slash-act="reset" title="'+escape(t('slash.reset'))+'">'+escape(parts.join(' · '))+' ×</button>':''
}
export function createSlashUi({rpc,t,escape,getLang,context,apply,fail,doc=()=>document}){
 const $=id=>doc().getElementById(id)
 let list=null,loading=null,loadedFor='',items=null,index=0,result=null,ticket=0
 const session={model:null,modelName:null,effort:null,readOnly:false}
 async function load(){
  const key=getLang()+':'+(context().project??'')
  if(list&&loadedFor===key)return
  loadedFor=key;try{list=await (loading=rpc({op:'commandList',lang:getLang(),...context()}))}catch(e){loadedFor='';throw e}
 }
 function paint(){
  const box=$('slash-box'),chip=$('slash-chip');if(chip)chip.innerHTML=slashSessionHtml(session,{t,escape})
  if(!box)return
  box.hidden=!items&&!result
  box.innerHTML=items?slashMenuHtml(items,index,{t,escape}):result?slashResultHtml(result,{t,escape}):''
  $('draft')?.setAttribute('aria-activedescendant',items?'slash-'+index:'');box.querySelector('.on')?.scrollIntoView?.({block:'nearest'})
 }
 async function typed(){
  const el=$('draft');if(!el)return
  if(!el.value.startsWith('/')){if(items){items=null;paint()}return}
  const mine=++ticket;try{await load()}catch{return}
  if(mine!==ticket||$('draft')!==el)return
  const m=matchSlash(list,el.value);items=m?.length?m:null;index=0;if(items)result=null;paint()
 }
 function put(text){const el=$('draft');el.value=text;el.dispatchEvent(new Event('input',{bubbles:true}));el.focus()}
 function pick(run){
  const c=items?.[index];if(!c)return
  if(c.reason){result={line:'/'+c.name,text:c.reason,error:true};items=null;return paint()}
  if(run&&!c.required){items=null;return exec('/'+c.name)}
  put('/'+c.name+(c.args?' ':''))
 }
 async function exec(line,confirmed){
  const at=context();items=null;result={line,busy:true};paint();if(!confirmed)put('')
  try{
   const r=await rpc({op:'commandRun',lang:getLang(),...at,...session,line,...(confirmed?{confirmed}:{})})
   for(const k of Object.keys(session))if(k in (r.session??{}))session[k]=r.session[k]??(k==='readOnly'?false:null)
   if(r.confirm)result={line,confirm:r.confirm}
   else{result=r.text?{line,text:r.text}:null;await apply(r)}
  }catch(e){result={line,text:String(e?.message||e),error:true}}
  loadedFor='';paint()
 }
 /** 返回 true 表示这次发送已经当命令处理。 */
 function send(text){const c=list&&slashCommand(list,text.trim());if(!c)return false;void exec(text.trim());return true}
 function bind(){
  doc().addEventListener('input',e=>{if(e.target?.id==='draft')void typed()})
  doc().addEventListener('keydown',e=>{
   if(e.target?.id!=='draft'||e.isComposing)return
   if(e.key==='Escape'&&(items||result&&!result.busy)){items=null;result=null;paint();e.preventDefault();e.stopImmediatePropagation();return}
   if(!items||e.ctrlKey||e.metaKey||e.altKey||e.shiftKey)return
   if(e.key==='ArrowDown'||e.key==='ArrowUp')index=(index+(e.key==='ArrowDown'?1:items.length-1))%items.length
   else if(e.key==='Tab')pick(false)
   else if(e.key==='Enter')pick(true)
   else return
   e.preventDefault();e.stopImmediatePropagation();if(items)paint()
  },true)
  doc().addEventListener('click',e=>{
   const row=e.target.closest?.('[data-slash]'),act=e.target.closest?.('[data-slash-act]')?.dataset.slashAct
   if(row){index=Number(row.dataset.slash);pick(true);return}
   if(act==='close'){result=null;paint();$('draft')?.focus()}
   else if(act==='confirm'&&result?.confirm)void exec(result.line,result.confirm).catch(fail)
   else if(act==='reset'){Object.assign(session,{model:null,modelName:null,effort:null,readOnly:false});paint()}
  })
 }
 return {bind,paint,send,session,extra:()=>({...(session.model?{modelId:session.model}:{}),...(session.effort?{effort:session.effort}:{})})}
}
