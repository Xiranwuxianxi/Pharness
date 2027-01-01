import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {createRouteTip,placeTip,recommendedHtml,routeInfoHtml,routeTipHtml} from './public/route-tip.js'
import {DICT,setLangValue} from './public/i18n.js'

test('说明卡优先放右边，放不下换左边，再不行放上下，始终在窗口里',()=>{
 const tip={width:320,height:260},view={width:1200,height:800},at=(left,top)=>({left,top,right:left+28,bottom:top+28})
 const right=placeTip(at(300,400),tip,view);assert.equal(right.left,336)
 assert.equal(placeTip(at(1100,400),tip,view).left,1100-8-320)
 const narrow=placeTip(at(170,600),tip,{width:375,height:700});assert.ok(narrow.left>=10&&narrow.left+320<=365);assert.equal(narrow.top,600-8-260)
 const tight=placeTip({left:300,right:328,top:200,bottom:228},{width:320,height:390},{width:390,height:500})
 assert.equal(tight.top,236,'上下都放不全时放宽敞的一侧，不盖住图标');assert.equal(tight.maxHeight,254)
 for(const y of [0,790]){const p=placeTip(at(300,y),tip,view);assert.ok(p.top>=10&&p.top+tip.height<=790)}
})

test('推荐标志、图标和说明都有中英文，说明写明怎么选和为什么',t=>{
 t.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const d=DICT[lang],html=routeTipHtml()
  assert.ok(recommendedHtml().includes(d['route.recommended']))
  assert.match(routeInfoHtml(),/^<button type="button" class="route-info" aria-label="[^"]+"><svg/)
  for(const k of ['howTitle','how1','how2','how3','how4','whyTitle','why1','why2','why3','manual'])assert.ok(html.includes(d['route.'+k].replace(/'/g,'&#39;')),lang+' '+k)
  assert.doesNotMatch(html,/style=|route\.\w/)
 }
})

test('指到、聚焦、点按图标都显示；点图标不触发菜单；Esc 先收说明',()=>{
 const on={},made=[]
 const attrs={},info={isConnected:true,closest:s=>s==='.route-info'?info:null,getBoundingClientRect:()=>({left:100,right:128,top:100,bottom:128}),setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k]}
 const other={closest:()=>null}
 const el=()=>{const b={style:{},open:false,setAttribute(){},contains:x=>x===b,matches:()=>b.open,showPopover(){b.open=true},hidePopover(){b.open=false},getBoundingClientRect:()=>({width:320,height:200})};made.push(b);return b}
 const doc={createElement:el,body:{append(){}},documentElement:{clientWidth:1200,clientHeight:800},defaultView:{addEventListener(){}},addEventListener:(n,f)=>on[n]=f}
 createRouteTip(doc)
 const ev=(target,more={})=>({target,stopped:false,stopPropagation(){this.stopped=true},preventDefault(){},...more})
 on.pointerover(ev(info));assert.ok(made[0].open);assert.equal(attrs['aria-describedby'],'route-tip');assert.equal(made[0].style.left,'136px')
 on.focusin(ev(other));assert.ok(!made[0].open);assert.equal(attrs['aria-describedby'],undefined)
 on.focusin(ev(info));assert.ok(made[0].open)
 const esc=ev(info,{key:'Escape'});on.keydown(esc);assert.ok(esc.stopped&&!made[0].open)
 const idle=ev(other,{key:'Escape'});on.keydown(idle);assert.ok(!idle.stopped,'没显示时不拦 Esc')
 const click=ev(info);on.click(click);assert.ok(click.stopped&&made[0].open)
 const away=ev(other);on.click(away);assert.ok(!away.stopped&&!made[0].open)
 on.pointerover(ev(info));assert.ok(made[0].open);on.toggle(ev({open:true,contains:()=>true}));assert.ok(made[0].open)
 on.toggle(ev({open:false,contains:x=>x===info}));assert.ok(!made[0].open,'菜单收起时说明也收起')
 assert.equal(made.length,1)
})

test('选助手和换助手重发两个菜单都用同一项',()=>{
 const app=readFileSync(new URL('./public/app.js',import.meta.url),'utf8')
 assert.ok(app.includes("agentItem('pickAgent',a"));assert.ok(app.includes("agentItem('resend',a)"));assert.ok(app.includes('createRouteTip(document)'))
})
