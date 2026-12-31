// 网页面板：真正的网页由后台浏览器运行，这里显示它的画面，并把鼠标、键盘和输入法的动作送回去。
const ICONS={back:'M15 5l-7 7 7 7',forward:'M9 5l7 7-7 7',reload:'M20 11a8 8 0 1 0-2.300 6M20 5v6h-6',stop:'M6 6l12 12M18 6L6 18',plus:'M12 5v14M5 12h14',external:'M14 4h6v6M20 4l-9 9M18 14v5H5V6h5',globe:'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18'}
const MIN_LAYOUT=900
const BUTTONS=['left','middle','right']
const PRINTABLE=e=>e.key.length===1&&!e.ctrlKey&&!e.metaKey&&!e.altKey
const mods=e=>(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0)
export const hostOf=url=>{try{return new URL(url).host.replace(/^www\./,'')}catch{return ''}}
/** 面板比常见网页窄时按更宽的版面排，再缩小显示，网页不会挤成手机版。 */
export function layoutOf(width,height,zoom=1,dpr=1){
 const w=Math.round(Math.max(width,MIN_LAYOUT)/zoom),k=w/Math.max(1,width)
 return {width:w,height:Math.round(Math.max(1,height)*k),scale:Math.min(2,Math.max(1,Math.round(dpr/k*4)/4))}
}
/** 送出前合并：连续的移动只留最后一次，连续的滚动加在一起。 */
export function queueInput(queue,e){
 const last=queue.at(-1)
 if(e.t==='move'&&last?.t==='move')queue[queue.length-1]=e
 else if(e.t==='wheel'&&last?.t==='wheel'&&last.mods===e.mods)queue[queue.length-1]={...e,dx:last.dx+e.dx,dy:last.dy+e.dy}
 else queue.push(e)
 return queue
}
export function webTabsHtml(view,{t,escapeHtml:x}){
 return (view.tabs||[]).map(tab=>{
  const on=tab.id===view.active,name=tab.title||hostOf(tab.url)||t('web.newTab')
  return '<div class="wb-tab web-tab'+(on?' on':'')+(tab.loading?' loading':'')+'" role="tab" aria-selected="'+on+'"><button type="button" class="wb-tab-name" data-web="select" data-tab="'+x(tab.id)+'" title="'+x(tab.url?name+'\n'+tab.url:name)+'"><i></i><span>'+x(name)+'</span></button><button type="button" class="wb-tab-x" data-web="close" data-tab="'+x(tab.id)+'" title="'+x(t('web.close'))+'" aria-label="'+x(t('web.close')+' '+name)+'">&#xd7;</button></div>'
 }).join('')+iconBtn('new',t('web.newTab'),'plus',x)
}
const svg=k=>'<svg viewBox="0 0 24 24" aria-hidden="true"><path d="'+ICONS[k]+'"/></svg>'
const iconBtn=(act,label,ico,x,extra='')=>'<button type="button" class="web-btn" data-web="'+act+'" title="'+x(label)+'" aria-label="'+x(label)+'"'+extra+'>'+svg(ico)+'</button>'

export function createWebPane({rpc,t,escapeHtml:x,tell}){
 let root,view={version:0,active:null,tabs:[]},on=false,running=false,seq=0,known=0,shape=null,zoom=1,queue=[],sending=false,composing=false,down=false,spot=null,lastTab=null,failed='',opening=false
 const $=s=>root.querySelector(s)
 const now=()=>view.tabs.find(a=>a.id===view.active)
 const say=e=>{const k='web.err.'+(e?.raw??e?.message??e),v=t(k);return v===k?t('web.err.unreadable'):v}
 const act=(op,extra={})=>rpc({op,...extra})
 function accept(next){
  if(!next?.tabs)return
  view=next;known=next.version||0
  if(view.active!==lastTab){lastTab=view.active;seq=0;$('.web-screen').hidden=true;closePick()}
  paint()
 }
 function paint(){
  const tab=now(),bar=$('.web-tabs'),html=webTabsHtml(view,{t,escapeHtml:x})
  if(bar._html!==html){bar._html=html;bar.innerHTML=html;bar.querySelector('.on')?.scrollIntoView({block:'nearest',inline:'nearest'})}
  const address=$('.web-address');if(document.activeElement!==address)address.value=tab?.url||''
  $('[data-web=back]').disabled=!tab?.back;$('[data-web=forward]').disabled=!tab?.forward
  const go=$('.web-reload'),stop=!!tab?.loading;go.dataset.web=stop?'stop':'reload';go.title=t(stop?'web.stop':'web.reload');go.setAttribute('aria-label',go.title);go.disabled=!tab?.url&&!stop
  if(go.dataset.icon!==go.dataset.web){go.dataset.icon=go.dataset.web;go.innerHTML=svg(go.dataset.web)}
  $('[data-web=external]').disabled=!/^https?:/.test(tab?.url||'')
  root.firstElementChild.classList.toggle('busy',stop)
  const note=$('.web-note'),error=failed||tab?.error
  const body=error?'<p>'+x(say(error))+'</p><div>'+(tab?.url||failed?'<button type="button" class="small primary" data-web="reload">'+x(t('web.retry'))+'</button>':'')+(tab?.url?'<button type="button" class="small" data-web="external">'+x(t('web.external'))+'</button>':'')+'</div>':!tab?.url&&!stop?svg('globe'):''
  if(note._html!==body){note._html=body;note.innerHTML=body}
  note.hidden=!body
  const ask=$('.web-ask'),d=tab?.dialog
  const asked=d?'<p>'+x(d.message)+'</p>'+(d.type==='prompt'?'<input value="'+x(d.value)+'" aria-label="'+x(d.message)+'">':'')+'<div><button type="button" class="small primary" data-web="yes">'+x(t('web.ok'))+'</button>'+(d.type==='alert'?'':'<button type="button" class="small" data-web="no">'+x(t('web.cancel'))+'</button>')+'</div>':''
  if(ask._html!==asked){
   // 正在别处打字时不抢光标；藏着的元素拿不到焦点，所以先显示。
   const mine=root.contains(document.activeElement)||document.activeElement===document.body
   ask._html=asked;ask.innerHTML=asked;ask.hidden=!asked
   if(mine)(ask.querySelector('input,button')??$('.web-keys')).focus({preventScroll:true})
  }
 }
 // 一次只等一张画面：没有变化时请求停在后台等，不占 CPU；面板收起或窗口隐藏就停。
 async function loop(){
  if(running||!on)return
  running=true
  let misses=0
  while(on&&!document.hidden){
   try{
    if(view.idle&&view.tabs.length)accept(await act('webWake'))
    const tab=now()
    // 还没有网页：隔一会儿看一眼，助手一打开就能显示。
    if(!tab){await new Promise(r=>setTimeout(r,800));if(on)accept(await act('webState'));continue}
    const box=$('.web-view').getBoundingClientRect()
    if(box.width<40||box.height<40){await new Promise(r=>setTimeout(r,200));continue}
    shape=layoutOf(box.width,box.height,zoom,globalThis.devicePixelRatio||1)
    const r=await act('webFrame',{tab:tab.id,after:seq,known,...shape})
    misses=0;failed=''
    if(!on)break
    accept(r)
    if(r.image&&view.active===tab.id){const img=$('.web-screen');img.src='data:image/jpeg;base64,'+r.image;img.hidden=false;seq=r.seq}
   }catch(e){
    // 后台浏览器闲置后会关掉，标签页还在：重新取一次就会恢复。
    if(++misses>2){failed=e?.raw||'unreadable';paint();break}
    accept(await act('webState').catch(()=>null));seq=0;await new Promise(r=>setTimeout(r,300*misses))
   }
  }
  running=false
 }
 const start=()=>{failed='';void loop()}
 async function send(e){
  if(!now()||now().dialog)return
  queueInput(queue,e)
  if(sending)return
  sending=true
  try{
   while(queue.length){
    const tab=view.active,r=await act('webInput',{tab,events:queue.splice(0,60)})
    if(r?.cursor)$('.web-view').style.cursor=/^url|none/.test(r.cursor)?'default':r.cursor
    if(r?.select&&spot)openPick(r.select,spot,tab)
   }
  }catch{queue=[]}finally{sending=false}
 }
 const at=e=>{const b=$('.web-view').getBoundingClientRect(),k=(shape?.width||b.width)/b.width;return {x:Math.round((e.clientX-b.left)*k),y:Math.round((e.clientY-b.top)*k)}}
 const mouse=(type,e)=>send({t:type,...at(e),button:BUTTONS[e.button]??'none',buttons:e.buttons,clicks:e.detail||1,mods:mods(e)})
 function closePick(){const p=$('.web-pick');p.hidden=true;p.replaceChildren()}
 // 下拉框和右键菜单不在网页画面里，由面板自己画。
 function menuAt(p,where){
  p.hidden=false
  const b=$('.web-view').getBoundingClientRect()
  p.style.left=Math.max(4,Math.min(where.px,b.width-p.offsetWidth-4))+'px';p.style.top=Math.max(4,Math.min(where.py,b.height-p.offsetHeight-4))+'px'
  p.querySelector('.on,button:not(:disabled)')?.focus({preventScroll:true});p.querySelector('.on')?.scrollIntoView({block:'nearest'})
 }
 function openPick(select,where,tab){
  const p=$('.web-pick');p._pick={tab,x:where.x,y:where.y}
  p.innerHTML=select.options.map((o,i)=>'<button type="button" role="menuitemradio" aria-checked="'+(i===select.value)+'" class="'+(i===select.value?'on':'')+'" data-web="pick" data-tab="'+i+'"'+(o.off?' disabled':'')+'>'+x(o.label||' ')+'</button>').join('')
  menuAt(p,where)
 }
 function openMenu(where){
  const p=$('.web-pick'),tab=now(),item=(k,label,off)=>'<button type="button" role="menuitem" data-web="'+k+'"'+(off?' disabled':'')+'>'+x(t(label))+'</button>'
  p.innerHTML=item('back','web.back',!tab?.back)+item('forward','web.forward',!tab?.forward)+item('reload','web.reload')+'<hr>'+item('copy','web.copy')+item('paste','web.paste')+item('all','web.all')+'<hr>'+item('external','web.external')
  menuAt(p,where)
 }
 async function copy(cut=false){
  const r=await act('webSelection',{tab:view.active,cut})
  if(r?.text)await navigator.clipboard.writeText(r.text)
 }
 const text=s=>{if(s)void send({t:'text',text:s})}
 const all=()=>{for(const d of [true,false])void send({t:'key',down:d,key:'a',code:'KeyA',vk:65,mods:2,command:d?'selectAll':undefined})}
 function setZoom(next){zoom=Math.min(2,Math.max(.5,Math.round(next*10)/10));$('.web-view').title='';tell(t('web.zoom',{n:Math.round(zoom*100)}))}
 function onKey(e){
  const isDown=e.type==='keydown',ctrl=e.ctrlKey||e.metaKey,k=e.key.toLowerCase()
  if(e.isComposing||composing||e.keyCode===229||e.key==='Process')return
  if(ctrl&&!e.altKey){
   if(k==='v')return
   if(isDown&&['c','x'].includes(k)){e.preventDefault();return void copy(k==='x').catch(()=>{})}
   const own={l:()=>{$('.web-address').focus();$('.web-address').select()},r:()=>run('reload'),t:()=>run('new'),w:()=>view.active&&run('close',view.active),'=':()=>setZoom(zoom+.1),'+':()=>setZoom(zoom+.1),'-':()=>setZoom(zoom-.1),0:()=>setZoom(1)}[k]
   if(own){e.preventDefault();e.stopPropagation();if(isDown)own();return}
  }
  if(e.altKey&&['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();if(isDown)run(e.key==='ArrowLeft'?'back':'forward');return}
  if(e.key==='F5'){e.preventDefault();if(isDown)run('reload');return}
  const command=ctrl?{a:'selectAll',z:e.shiftKey?'redo':'undo',y:'redo'}[k]:undefined
  e.preventDefault();e.stopPropagation()
  void send({t:'key',down:isDown,key:e.key,code:e.code,vk:e.keyCode,mods:mods(e),...(isDown&&PRINTABLE(e)?{text:e.key}:isDown&&e.key==='Enter'?{text:'\r'}:{}),...(command?{command}:{})})
 }
 async function run(what,arg){
  const tab=view.active
  if(what!=='pick')closePick()
  switch(what){
  case 'select':accept(await act('webSelect',{tab:arg}));if(view.idle)accept(await act('webWake'));break
  case 'close':accept(await act('webClose',{tab:arg}));break
  case 'new':accept(await act('webBlank'));$('.web-address').value='';$('.web-address').focus();break
  case 'back':case 'forward':case 'reload':case 'stop':
   if(tab){if(view.idle)accept(await act('webWake'));accept(await act('webGo',{tab:view.active,action:what}))}break
  case 'external':if(now()?.url)await act('webExternal',{url:now().url});return
  case 'pick':{const p=$('.web-pick')._pick;closePick();if(p)await act('webPick',{...p,index:Number(arg)});break}
  case 'yes':case 'no':accept(await act('webDialog',{tab,accept:what==='yes',text:$('.web-ask input')?.value}));break
  case 'copy':await copy();break
  case 'paste':text(await navigator.clipboard.readText().catch(()=>''));break
  case 'all':all();break
  }
  if(['copy','paste','all','pick','yes','no'].includes(what))$('.web-keys').focus({preventScroll:true})
  start()
 }
 const guarded=p=>p.catch(e=>tell(say(e)))
 function bind(){
  root.addEventListener('click',e=>{const b=e.target.closest('[data-web]');if(b&&!b.disabled)guarded(run(b.dataset.web,b.dataset.tab))})
  root.addEventListener('auxclick',e=>{const b=e.target.closest('.web-tab [data-web=select]');if(b&&e.button===1){e.preventDefault();guarded(run('close',b.dataset.tab))}})
  $('.web-bar').addEventListener('submit',e=>{e.preventDefault();const url=$('.web-address').value.trim();if(url){$('.web-keys').focus({preventScroll:true});guarded(open(url,view.idle?null:view.active))}})
  $('.web-address').addEventListener('focus',e=>e.target.select())
  $('.web-address').addEventListener('keydown',e=>{if(e.key==='Escape'){e.stopPropagation();e.target.value=now()?.url||'';$('.web-keys').focus()}})
  const v=$('.web-view'),keys=$('.web-keys')
  const inPage=e=>!e.target.closest('.web-pick,.web-note,.web-ask')
  v.addEventListener('mousedown',e=>{
   if(!inPage(e))return
   e.preventDefault();closePick();keys.focus({preventScroll:true})
   const b=v.getBoundingClientRect();down=true;spot={...at(e),px:e.clientX-b.left,py:e.clientY-b.top}
   if(e.button<2)mouse('down',e)
  })
  addEventListener('mouseup',e=>{if(down&&on&&e.button<2)mouse('up',e);down=false})
  v.addEventListener('mousemove',e=>{if(inPage(e))mouse('move',e)})
  v.addEventListener('contextmenu',e=>{e.preventDefault();e.stopPropagation();if(!inPage(e)||!now()?.url)return;const b=v.getBoundingClientRect();openMenu({px:e.clientX-b.left,py:e.clientY-b.top})})
  v.addEventListener('wheel',e=>{
   if(!inPage(e))return
   e.preventDefault()
   if(e.ctrlKey)return setZoom(zoom+(e.deltaY<0?.1:-.1))
   closePick();const unit=e.deltaMode===1?30:1
   send({t:'wheel',...at(e),dx:e.deltaX*unit,dy:e.deltaY*unit,buttons:0,mods:mods(e)})
  },{passive:false})
  for(const k of ['keydown','keyup'])keys.addEventListener(k,onKey)
  keys.addEventListener('compositionstart',()=>{composing=true})
  keys.addEventListener('compositionend',e=>{composing=false;keys.value='';text(e.data)})
  keys.addEventListener('input',e=>{if(!composing&&!e.isComposing){const s=keys.value;keys.value='';text(s)}})
  keys.addEventListener('paste',e=>{e.preventDefault();text(e.clipboardData?.getData('text/plain'))})
  $('.web-ask').addEventListener('keydown',e=>{
   if(e.isComposing||e.key!=='Escape'&&!(e.key==='Enter'&&e.target.tagName==='INPUT'))return
   e.preventDefault();e.stopPropagation();guarded(run(e.key==='Enter'?'yes':'no'))
  })
  $('.web-pick').addEventListener('keydown',e=>{
   const items=[...$('.web-pick').querySelectorAll('button:not(:disabled)')],i=items.indexOf(document.activeElement)
   if(e.key==='Escape'){e.stopPropagation();closePick();keys.focus({preventScroll:true})}
   else if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();items.at((i+(e.key==='ArrowDown'?1:-1)+items.length)%items.length)?.focus()}
  })
  document.addEventListener('visibilitychange',()=>{if(!document.hidden)start()})
 }
 async function open(url,tab=null){
  opening=true;failed=''
  try{accept(await act('webOpen',{url,...(tab?{tab}:{})}));start()}finally{opening=false}
 }
 return {
  mount(el){
   root=el
   root.innerHTML='<div class="web"><div class="wb-tabs web-tabs" role="tablist"></div><form class="web-bar" autocomplete="off">'+iconBtn('back',t('web.back'),'back',x)+iconBtn('forward',t('web.forward'),'forward',x)+'<button type="button" class="web-btn web-reload" data-web="reload"></button><input class="web-address" spellcheck="false" inputmode="url" placeholder="'+x(t('web.address'))+'" aria-label="'+x(t('web.address'))+'">'+iconBtn('external',t('web.external'),'external',x)+'</form>'+
    '<div class="web-view"><textarea class="web-keys" autocapitalize="off" spellcheck="false" aria-label="'+x(t('web.page'))+'"></textarea><img class="web-screen" alt="" draggable="false" hidden><div class="web-note" hidden></div><div class="web-ask" role="alertdialog" hidden></div><div class="web-pick" role="menu" hidden></div></div></div>'
   bind();paint()
  },
  async show(){on=true;accept(await act('webState').catch(()=>null));start();if(!view.tabs.length&&!opening)$('.web-address').focus()},
  hide(){on=false;closePick()},
  open:(url,tab)=>guarded(open(url,tab)),
  get visible(){return on}
 }
}
