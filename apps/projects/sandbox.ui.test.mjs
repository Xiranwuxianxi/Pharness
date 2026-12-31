// 沙箱界面、步骤标记、备份还原与 /sandbox 命令的单元测试。
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'
import * as icons from './public/icons.js'
import * as brands from './public/brand-icons.js'
import * as chatUi from './public/chat-ui.js'
import * as dropUi from './public/drop.js'
import {createSlashUi} from './public/slash-ui.js'
import {replyHtml} from './public/reply.js'
import {connectAddHtml,connectCardHtml,connectTitle,createConnectUi} from './public/connect-ui.js'
import {chatPermHtml,managedSettingsHtml,runCardHtml,runStepText,sandboxSwitchHtml} from './public/app.js'
import {DICT,LANGS,getLang,isUnknownOp,localize,localizeName,localizeReplyNotice,localizeRouteReason,setLangValue,t} from './public/i18n.js'
import {findCommand,parseArgs,runSlash} from './commands.mjs'

const here=dirname(fileURLToPath(import.meta.url))
const HAN=/\p{Script=Han}/u
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))

test('sandboxSwitchHtml: 三种状态、role=switch、悬停说明且无多余文案和内联样式',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const {id} of LANGS){
  setLangValue(id)
  const hint=t('sandbox.hint')
  const onHtml=sandboxSwitchHtml({on:true,ready:true,kind:'windows'})
  assert.match(onHtml,/<button type="button" role="switch"[^>]*data-go="sandboxToggle"[^>]*aria-checked="true"/)
  assert.ok(!onHtml.includes(' disabled'))
  assert.ok(onHtml.includes(esc(t('sandbox.label'))))
  assert.ok(onHtml.includes('>'+esc(t('sandbox.on'))+'<'))
  assert.ok(onHtml.includes('title="'+esc(hint)+'"'))
  // 解释只放在 title 属性里，不作为可见正文占地方。
  assert.ok(!onHtml.replace(/title="[^"]*"/g,'').includes(esc(hint)))
  assert.equal((onHtml.match(/<button\b/g)||[]).length,1)
  assert.doesNotMatch(onHtml,/\sstyle=/)

  const offHtml=sandboxSwitchHtml({on:false,ready:null,kind:''})
  assert.match(offHtml,/role="switch"[^>]*aria-checked="false"/)
  assert.ok(!offHtml.includes(' disabled'))
  assert.ok(offHtml.includes('>'+esc(t('sandbox.off'))+'<'))
  assert.equal(sandboxSwitchHtml(undefined),offHtml)

  // 用不了时也要能关掉：关掉后改为先备份再直接跑
  const unavail=sandboxSwitchHtml({on:true,ready:false,kind:''})
  assert.match(unavail,/role="switch"[^>]*aria-checked="true"[^>]*>/)
  assert.ok(unavail.includes('>'+esc(t('sandbox.unavailable'))+'<'))

  if(id==='en')assert.equal(HAN.test(onHtml+offHtml+unavail),false)
 }
})

test('chatPermHtml 只在全托管开启时显示沙箱开关；managedSettingsHtml 始终在旁显示',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const base={view:'standalone',thread:{id:1,managed:false,access:{}},settings:{sandbox:{on:true,ready:true,kind:'linux'}}}
 assert.ok(!chatPermHtml(base,null).includes('role="switch"'))
 assert.ok(!chatPermHtml({...base,thread:{id:1,kind:'bot',managed:true,access:{}}},null).includes('role="switch"'))
 const onPerm=chatPermHtml({...base,thread:{id:1,managed:true,access:{}}},null)
 assert.match(onPerm,/role="switch"[^>]*aria-checked="true"/)

 const setOff=managedSettingsHtml({managed:false,sandbox:{on:false,ready:true,kind:'macos'}})
 assert.match(setOff,/id="managed-on"/)
 assert.match(setOff,/role="switch"[^>]*aria-checked="false"/)
 const setOn=managedSettingsHtml({managed:true,sandbox:{on:true,ready:true,kind:'windows'}})
 assert.match(setOn,/role="switch"[^>]*aria-checked="true"/)
})

test('步骤列表与运行卡：沙箱命令带安静标记，backup_saved 显示一行还原按钮并全部转义',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const {id} of LANGS){
  setLangValue(id)
  const events=[
   {type:'tool_started',data:{name:'run_command',args:{command:'npm',args:['test','<b>']}}},
   {type:'command_started',data:{program:'npm',box:true}},
   {type:'command_finished',data:{program:'npm',ok:true}},
   {type:'tool_result',data:{name:'run_command',ok:true}},
   {type:'tool_started',data:{name:'run_command',args:{command:'git',args:['status']}}},
   {type:'backup_saved',data:{id:'bk-"<1>',files:4}},
   {type:'command_started',data:{program:'git',box:false}},
   {type:'tool_result',data:{name:'run_command',ok:false,code:'failed'}},
  ]
  const steps=chatUi.stepsOf(events,runStepText)
  assert.equal(steps.length,3)
  assert.equal(steps[0].box,true)
  // 先备份再运行，列表里也按这个顺序。
  assert.equal(steps[1].kind,'backup')
  assert.equal(steps[1].id,'bk-"<1>')
  assert.equal(steps[2].bad,true)
  assert.ok(steps[2].note,'失败原因挂在命令上，不挂在备份行上')

  const html=chatUi.stepsHtml(steps)
  assert.equal((html.match(/class="sandbox-mark"/g)||[]).length,1)
  assert.ok(html.includes('<span class="sandbox-mark">'+esc(t('sandbox.label'))+'</span>'))
  assert.ok(html.includes(esc(t('sandbox.backupSaved'))+' · <button type="button" class="link-btn" data-go="backupRestore" data-id="bk-&quot;&lt;1&gt;" data-files="4">'+esc(t('sandbox.restore'))+'</button>'))
  assert.doesNotMatch(html,/<b>|<1>|\sstyle=/)

  const card=runCardHtml({id:9,steps:2,status:'completed'},events)
  assert.ok(card.includes('class="sandbox-mark"')&&card.includes('data-go="backupRestore"'))
  if(id==='en')assert.equal(HAN.test(html+card),false)
 }

 // 单独出现 command_started(box:true) 时也能安全转义并显示标记。
 setLangValue('en')
 const solo=chatUi.stepsOf([{type:'command_started',data:{program:'<img src=x>',box:true}}],runStepText)
 assert.equal(solo.length,1)
 const soloHtml=chatUi.stepsHtml(solo)
 assert.ok(soloHtml.includes('&lt;img src=x&gt;')&&soloHtml.includes('class="sandbox-mark"'))
 assert.doesNotMatch(soloHtml,/<img/)
})

// 轻量 DOM 沙箱，验证开关即时生效/禁用/回滚与备份还原确认和提示。
function harness({rpc:handler,ask=async()=>true,sandbox={on:false,ready:true,kind:'windows'}}={}){
 const calls=[],confirms=[],toast={textContent:'',hidden:true}
 const btn={disabled:false,attrs:{'aria-checked':sandbox.on?'true':'false'},setAttribute(k,v){this.attrs[k]=v},getAttribute(k){return this.attrs[k]}}
 const stateEl={textContent:'',className:''}
 const row={querySelector:sel=>sel==='[data-go=sandboxToggle]'?btn:sel==='[data-sandbox-state]'?stateEl:null}
 const document={
  getElementById:id=>id==='toast'?toast:null,
  querySelectorAll:sel=>sel==='[data-sandbox-row]'?[row]:[],
  querySelector:()=>null,
 }
 const initial={view:'project',current:{id:5},thread:{id:12,managed:true,access:{}},settings:{lang:'en',sandbox:{...sandbox}},messages:[]}
 const hooks={
  async rpc(msg){calls.push(structuredClone(msg));return handler?handler(msg):{}},
  async ask(...a){confirms.push(a);return ask(...a)},
 }
 const box={document,navigator:{language:'en-US'},__hooks:hooks,__initial:initial,
  ...icons,...brands,...chatUi,...dropUi,createSlashUi,replyHtml,connectAddHtml,connectCardHtml,connectTitle,createConnectUi,
  LANGS,getLang,setLangValue,t,localize,localizeName,isUnknownOp,localizeRouteReason,localizeReplyNotice,
  applyDocumentLang(){},setTimeout(){return 1},clearTimeout(){},
 }
 const src=readFileSync(join(here,'public/app.js'),'utf8')
  .replace(/^import .*$/gm,'').replace(/^export /gm,'')
  .replace("if(typeof document!=='undefined')bindUi()",'')
 runInNewContext(src+`
  rpc=__hooks.rpc;askConfirm=__hooks.ask;state=__initial;view=state.view;mode='chat';
  globalThis.ui={perform,get state(){return state}};
 `,box)
 return {ui:box.ui,calls,confirms,btn,stateEl,toast}
}

test('开关交互：点击立刻调用 sandboxSet、请求期间禁用、失败回滚',async ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 let release,failNext=false
 const h=harness({rpc:async msg=>{
  if(msg.op!=='sandboxSet')return {}
  await new Promise(r=>{release=r})
  if(failNext)throw Error('failed to toggle')
  return {on:msg.on,ready:true,kind:'windows'}
 }})
 const p1=h.ui.perform('sandboxToggle',undefined,h.btn)
 assert.equal(h.btn.disabled,true,'请求期间禁用按钮防重复点击')
 release()
 await p1
 assert.deepEqual(h.calls,[{op:'sandboxSet',on:true}])
 assert.equal(h.btn.disabled,false)
 assert.equal(h.btn.getAttribute('aria-checked'),'true')
 assert.equal(h.stateEl.textContent,'On')
 assert.equal(h.confirms.length,0,'开关不弹确认')

 failNext=true
 const p2=h.ui.perform('sandboxToggle',undefined,h.btn)
 assert.equal(h.btn.disabled,true)
 release()
 await p2
 assert.equal(h.btn.disabled,false)
 assert.equal(h.btn.getAttribute('aria-checked'),'true','失败时回滚到原状态')
 assert.equal(h.stateEl.textContent,'On')
 assert.equal(h.ui.state.settings.sandbox.on,true)
 assert.equal(h.toast.textContent,'failed to toggle')
})

test('备份还原：只确认一次，拒绝不发请求，同意后调 backupRestore 并按单复数提示',async ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const declined=harness({ask:async()=>false})
 await declined.ui.perform('backupRestore','bk-9')
 assert.equal(declined.confirms.length,1)
 assert.equal(declined.calls.length,0)

 for(const [restored,lang,want] of [[1,'en','Restored 1 file.'],[3,'en','Restored 3 files.'],[2,'zh','已还原 2 个文件。']]){
  setLangValue(lang)
  const srcBtn={disabled:false}
  const h=harness({ask:async()=>true,rpc:async msg=>msg.op==='backupRestore'?{restored}:{}})
  await h.ui.perform('backupRestore','bk-42',srcBtn)
  assert.equal(h.confirms.length,1)
  assert.deepEqual(h.calls,[{op:'backupRestore',scope:undefined,project:5,chat:12,id:'bk-42'}])
  assert.equal(h.toast.textContent,want)
  assert.equal(srcBtn.disabled,false)
 }
})

test('i18n 键配对、复数格式与静态约束',ctx=>{
 ctx.after(()=>setLangValue('en'))
 const keys=['sandbox.label','sandbox.on','sandbox.off','sandbox.unavailable','sandbox.hint','sandbox.backupSaved','sandbox.restore','sandbox.restoreTitle','sandbox.restoreBody','sandbox.restored']
 for(const k of keys){
  assert.ok(DICT.en[k]?.trim(),k+' en')
  assert.ok(DICT.zh[k]?.trim(),k+' zh')
  assert.equal(HAN.test(DICT.en[k]),false,k+' en no Han')
 }
 setLangValue('en')
 assert.equal(t('sandbox.restored',{count:0}),'Restored 0 files.')
 assert.equal(t('sandbox.restored',{count:1}),'Restored 1 file.')
 assert.equal(t('sandbox.restored',{count:5}),'Restored 5 files.')
 setLangValue('zh')
 assert.equal(t('sandbox.restored',{count:1}),'已还原 1 个文件。')

 const css=readFileSync(join(here,'public/style.css'),'utf8')
 assert.match(css,/\.sandbox-switch:focus-visible\{[^}]*outline:/)
 assert.match(css,/\.sandbox-row\{[^}]*flex-wrap:wrap/)
 const app=readFileSync(join(here,'public/app.js'),'utf8')
 assert.ok(app.includes("'backupRestore'"),'backupRestore 的 id 保留原字符串')
})

test('/sandbox 命令：参数解析、状态查询与开关调用',async()=>{
 const c=findCommand('sandbox')
 assert.ok(c&&c.group==='extend')
 assert.equal(c.args,'[on|off]')
 assert.deepEqual(parseArgs(c,[]),{})
 assert.deepEqual(parseArgs(c,['on']),{mode:'on'})
 assert.deepEqual(parseArgs(c,['off']),{mode:'off'})
 assert.throws(()=>parseArgs(c,['maybe']),{code:'usage'})
 assert.throws(()=>parseArgs(c,['on','extra']),{code:'usage'})

 const seen=[]
 const makeCtx=(lang,reply)=>({
  lang,session:{},t:(zh,en)=>lang==='zh'?zh:en,
  call:async(op,a)=>{seen.push([op,a]);return reply},
 })
 const r1=await runSlash('/sandbox',makeCtx('en',{on:false,ready:true,kind:'windows'}))
 assert.equal(r1.text,'Sandbox: off (windows)')
 const r2=await runSlash('/sandbox on',makeCtx('en',{on:true,ready:true,kind:'macos'}))
 assert.equal(r2.text,'Sandbox: on (macos)')
 const r3=await runSlash('/sandbox off',makeCtx('zh',{on:false,ready:true,kind:''}))
 assert.equal(r3.text,'沙箱：关')
 const r4=await runSlash('/sandbox',makeCtx('zh',{on:false,ready:false,kind:''}))
 assert.equal(r4.text,'沙箱：这台电脑不支持')
 assert.deepEqual(seen,[['sandboxGet',undefined],['sandboxSet',{on:true}],['sandboxSet',{on:false}],['sandboxGet',undefined]])
})
