// 自动路由的“推荐”标志和说明卡。菜单会滚动裁切，所以卡片放进浏览器顶层，只有一张，谁被指到就贴着谁。
import {icon} from './icons.js'
import {t} from './i18n.js'
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const ID='route-tip',GAP=8,EDGE=10,LEAVE_MS=140
export const recommendedHtml=()=>'<i class="route-rec">'+esc(t('route.recommended'))+'</i>'
export const routeInfoHtml=()=>'<button type="button" class="route-info" aria-label="'+esc(t('route.about'))+'">'+icon('info')+'</button>'
export const routeTipHtml=()=>'<b>'+esc(t('route.howTitle'))+'</b><ul>'+['route.how1','route.how2','route.how3','route.how4'].map(k=>'<li>'+esc(t(k))+'</li>').join('')+'</ul>'+
 '<b>'+esc(t('route.whyTitle'))+'</b><ul>'+['route.why1','route.why2','route.why3'].map(k=>'<li>'+esc(t(k))+'</li>').join('')+'</ul><p>'+esc(t('route.manual'))+'</p>'
/** 优先放右边，放不下放左边，再不行放上下较宽敞的一侧，太高就在卡片里滚动，不盖住图标。 */
export function placeTip(at,tip,view){
 const fit=(v,size,max)=>Math.max(EDGE,Math.min(v,max-size-EDGE))
 const side=at.right+GAP+tip.width+EDGE<=view.width?at.right+GAP:at.left-GAP-tip.width>=EDGE?at.left-GAP-tip.width:null
 if(side!=null)return {left:side,top:fit((at.top+at.bottom-tip.height)/2,tip.height,view.height)}
 const up=at.top-GAP-EDGE,down=view.height-at.bottom-GAP-EDGE,above=up>=tip.height||up>=down,height=Math.min(tip.height,above?up:down)
 return {left:fit((at.left+at.right-tip.width)/2,tip.width,view.width),top:above?at.top-GAP-height:at.bottom+GAP,...(height<tip.height?{maxHeight:height}:{})}
}
export function createRouteTip(doc){
 let box,owner=null,timer
 // 菜单重画后图标没了，卡片也跟着收。
 const watch=globalThis.MutationObserver&&new MutationObserver(()=>{if(owner&&!owner.isConnected)hide()})
 const later=()=>{clearTimeout(timer);timer=setTimeout(hide,LEAVE_MS)}
 const infoOf=e=>e.target?.closest?.('.route-info')
 function hide(){
  clearTimeout(timer)
  watch?.disconnect()
  owner?.removeAttribute('aria-describedby');owner=null
  if(box?.matches(':popover-open'))box.hidePopover()
 }
 function show(at){
  clearTimeout(timer)
  if(owner===at&&box?.matches(':popover-open'))return
  hide()
  if(!box){box=doc.createElement('div');box.id=ID;box.className='route-tip';box.setAttribute('role','tooltip');box.popover='manual';doc.body.append(box)}
  box.innerHTML=routeTipHtml();box.style.maxHeight=''
  box.showPopover()
  const spot=placeTip(at.getBoundingClientRect(),box.getBoundingClientRect(),{width:doc.documentElement.clientWidth,height:doc.documentElement.clientHeight})
  box.style.left=spot.left+'px';box.style.top=spot.top+'px'
  if(spot.maxHeight)box.style.maxHeight=spot.maxHeight+'px'
  watch?.observe(doc.body,{childList:true,subtree:true})
  owner=at;at.setAttribute('aria-describedby',ID)
 }
 doc.addEventListener('pointerover',e=>{
  const at=infoOf(e)
  if(at)return show(at)
  // 给鼠标留出从图标移到卡片上的时间。
  if(owner)box.contains(e.target)?clearTimeout(timer):later()
 })
 // 鼠标直接移出窗口时不会再有 pointerover。
 doc.addEventListener('pointerout',e=>{if(owner&&!e.relatedTarget)later()})
 doc.addEventListener('toggle',e=>{if(owner&&!e.target?.open&&e.target?.contains?.(owner))hide()},true)
 doc.addEventListener('focusin',e=>{const at=infoOf(e);if(at)show(at);else hide()})
 // 点图标只看说明，不收菜单也不选中；点别处就收起。
 doc.addEventListener('click',e=>{const at=infoOf(e);if(at){e.stopPropagation();e.preventDefault();show(at)}else if(owner&&!box.contains(e.target))hide()},true)
 doc.addEventListener('keydown',e=>{if(e.key==='Escape'&&owner){e.stopPropagation();e.preventDefault();hide()}},true)
 doc.addEventListener('scroll',e=>{if(owner&&!box.contains(e.target))hide()},true)
 doc.defaultView?.addEventListener('resize',hide)
 doc.defaultView?.addEventListener('blur',hide)
 return {show,hide}
}
