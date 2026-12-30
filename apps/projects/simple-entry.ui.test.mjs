import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {
 connectorsButtonHtml,opsButtonHtml,permanentButtonHtml,permanentCreateHtml,permanentCreatePayload,
 permanentTitleFromGoal,settingsButtonHtml,
} from './public/app.js'
import {createOpsController} from './public/ops-ui.js'
import {DICT,setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')
const app=strip(readFileSync(join(here,'public','app.js'),'utf8'))
const ops=readFileSync(join(here,'public','ops-ui.js'),'utf8')

function iconPath(html){
 return html.match(/<path d="([^"]+)"\/>/)?.[1]||''
}

test('desktop guide does not open on first launch',()=>{
 const maybe=app.slice(app.indexOf('function maybeOnboard(){'),app.indexOf('function maybeOnboardFirstUse(){'))
 assert.match(maybe,/langChosen===false/)
 assert.doesNotMatch(maybe,/openOnboard\(/)
 assert.doesNotMatch(maybe,/onboarded!==false/)
 assert.match(app,/async function loadDesktop\(\)\{[\s\S]*maybeOnboard\(\)/)
 assert.match(app,/case 'desktopOnboard':openOnboard\(\);break/)
})

test('the first desktop use opens the guide once while onboarded is false',()=>{
 const first=app.slice(app.indexOf('function maybeOnboardFirstUse(){'),app.indexOf('function onboardHtml(){'))
 assert.match(first,/desktopState\.onboarded!==false/)
 assert.match(first,/onboardAuto=true/)
 assert.match(first,/openOnboard\(\)/)
 assert.match(app,/if\(patch\.mode&&patch\.mode!=='off'\)maybeOnboardFirstUse\(\)/)
 assert.match(app,/if\(value==='read'\|\|value==='control'\)maybeOnboardFirstUse\(\)/)
 assert.match(app,/el\.id==='desktop-mode'\)setDesktopPref\(\{mode:el\.value\}\)/)
 assert.match(app,/el\.id==='desktop-grant'\)grantDesktop\(el\.value\)/)
})

test('the four sidebar buttons show distinct icons and visible labels',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const buttons=[
   [permanentButtonHtml(),'permanent',DICT[lang]['perm.entry']],
   [connectorsButtonHtml(),'connectors',DICT[lang]['conn.title']],
   [settingsButtonHtml(),'settings',DICT[lang]['nav.settings']],
   [opsButtonHtml(),'ops',DICT[lang]['ops.entry']],
  ]
  const paths=[]
  for(const [html,go,label] of buttons){
   assert.ok(html.includes('data-go="'+go+'"'))
   assert.ok(html.includes('title="'+label+'"')&&html.includes('aria-label="'+label+'"'))
   assert.ok(html.includes('<span>'+label+'</span>'))
   assert.equal(html.replace(/<[^>]+>/g,''),label)
   paths.push(iconPath(html))
  }
  assert.equal(new Set(paths).size,4)
  assert.ok(paths.every(Boolean))
  assert.ok(connectorsButtonHtml().includes(iconPath(connectorsButtonHtml())))
  assert.doesNotMatch(connectorsButtonHtml(),/M16 20v-2a5 5 0 0 0-5-5H7/)
 }
 assert.equal(DICT.zh['perm.entry'],'长期任务')
 assert.equal(DICT.en['perm.entry'],'Long tasks')
 assert.equal(DICT.zh['conn.title'],'连接器')
 assert.equal(DICT.en['conn.title'],'Connectors')
 assert.equal(DICT.zh['nav.settings'],'设置')
 assert.equal(DICT.en['nav.settings'],'Settings')
 assert.equal(DICT.zh['ops.entry'],'运行状态')
 assert.equal(DICT.en['ops.entry'],'Status')
 assert.match(app,/paths\.plug=/)
 assert.match(app,/return sidebarHtml\(\)\+'<div class="bottom">'\+permanentButtonHtml\(\)\+connectorsButtonHtml\(\)\+settingsButtonHtml\(\)\+opsButtonHtml\(\)/)
})

test('one-line create uses the first line as title and default budget and steps',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('zh')
 const html=permanentCreateHtml()
 assert.match(html,/name="goal"/)
 assert.match(html,/placeholder="例如：把这个项目的文档补齐，每次做一小步"/)
 assert.doesNotMatch(html,/name="title"/)
 assert.match(html,/<details class="perm-advanced">/)
 assert.doesNotMatch(html,/<details class="perm-advanced" open/)
 assert.match(html,/name="budget"[^>]*value="20000"/)
 assert.match(html,/name="maxSteps"[^>]*value="20"/)
 assert.match(html,/单位：token/)
 assert.match(html,/>开始</)
 const goal='把这个项目的文档补齐，每次做一小步\n后面还有说明'
 assert.equal(permanentTitleFromGoal(goal),'把这个项目的文档补齐，每次做一小步')
 assert.equal(permanentTitleFromGoal('一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十多余'),'一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十一二三四五六七八九十')
 assert.deepEqual(permanentCreatePayload({project:3,chat:8,goal}),{
  op:'permanentCreate',project:3,chat:8,title:'把这个项目的文档补齐，每次做一小步',goal,budget:20000,maxSteps:20,attended:true,
 })
 assert.deepEqual(permanentCreatePayload({project:3,chat:8,goal,budget:'45000',maxSteps:'7'}),{
  op:'permanentCreate',project:3,chat:8,title:'把这个项目的文档补齐，每次做一小步',goal,budget:45000,maxSteps:7,attended:true,
 })
 const escaped=permanentCreateHtml()
 assert.ok(!escaped.includes('<img'))
 setLangValue('en')
 assert.match(permanentCreateHtml(),/Unit: token/)
})

test('webhook advanced fields stay in the form and are still submitted',async()=>{
 const calls=[]
 const root={innerHTML:'',addEventListener(){},removeEventListener(){}}
 const listeners=new Map()
 root.addEventListener=(type,fn)=>listeners.set(type,fn)
 const controller=createOpsController({
  rpc(request){calls.push(request);if(request.op==='imWebhookList')return {channels:[]};return {}},
  lang:'zh',
 })
 controller.mount(root)
 await controller.open({tab:'webhook'})
 const html=root.innerHTML
 const form=html.slice(html.indexOf('data-ops-wh-start'),html.indexOf('data-ops-im-route'))
 assert.match(form,/name="id"/)
 assert.match(form,/name="secret"/)
 assert.match(form,/<details class="ops-advanced">/)
 assert.doesNotMatch(form,/<details class="ops-advanced" open/)
 const advanced=form.slice(form.indexOf('<details'),form.indexOf('</details>'))
 assert.match(advanced,/name="port"[^>]*value="0"/)
 assert.doesNotMatch(form.slice(0,form.indexOf('<details')),/name="port"/)
 assert.match(form.slice(0,form.indexOf('<details')),/name="platform"/)
 assert.match(form,/开始接收/)
 const fields={
  id:{value:'chat'},
  platform:{value:'slack'},
  port:{value:'4312'},
  secret:{value:'keep-me'},
 }
 await listeners.get('submit')({
  preventDefault(){},
  target:{hasAttribute:name=>name==='data-ops-wh-start',elements:{namedItem:name=>fields[name]}},
 })

 assert.deepEqual(calls.find(c=>c.op==='imWebhookStart'),{op:'imWebhookStart',id:'chat',platform:'slack',port:4312,secret:'keep-me'})
 assert.equal(fields.secret.value,'')
 assert.match(ops,/name="port"/)
})
