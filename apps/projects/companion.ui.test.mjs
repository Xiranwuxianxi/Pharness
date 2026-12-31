import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {botActions,companionButtonHtml,companionOverviewHtml,companionReportsHtml,companionNameOf,glowRate,glowSettingsHtml,isCompanionThread,navigationHtml} from './public/app.js'
import {DICT,setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const source=readFileSync(join(here,'public','app.js'),'utf8')
const css=readFileSync(join(here,'public','style.css'),'utf8')
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')

test('the companion card defaults to Aevra, reflects custom names safely and shows unread count only when needed',ctx=>{
 ctx.after(()=>setLangValue('en'))
 assert.equal(companionNameOf({}),'Aevra')
 assert.equal(companionNameOf({name:'  Nova  '}),'Nova')
 assert.equal(isCompanionThread({thread:{id:4}},{chat:4}),true)
 assert.equal(isCompanionThread({thread:{id:5}},{chat:4}),false)
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const quiet=companionButtonHtml({chat:4,unseen:0,indexed:9},{thread:{id:99}})
  assert.ok(quiet.includes('class="aevra-card"'))
  assert.ok(quiet.includes('data-unseen="false"'))
  assert.ok(quiet.includes('data-active="false"'))
  assert.ok(quiet.includes('data-go="companion"'))
  assert.ok(!quiet.includes('companionRename'),'renaming lives on the name inside its own page')
  assert.ok(quiet.includes('>Aevra<'))
  assert.ok(quiet.includes('class="aevra-rim"'),'the flowing border stays')
  assert.ok(!quiet.includes('aevra-sub'),'no subtitle while there is nothing to say')
  assert.ok(!quiet.includes('cmp-badge'),'nothing unread, nothing shown')
  const loud=companionButtonHtml({chat:4,name:'<img src=x>',unseen:3,indexed:12},{thread:{id:4}})
  assert.ok(loud.includes('data-unseen="true"'))
  assert.ok(loud.includes('data-active="true"'))
  assert.ok(loud.includes('aria-current="page"'))
  assert.ok(loud.includes('<span class="cmp-badge">3</span>'))
  assert.ok(!loud.includes('<img'),'custom name stays escaped text')
  assert.ok(loud.includes('&lt;img src=x&gt;'))
 }
})

test('the companion overview bar renames in place and offers reports only when some are unread',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('zh')
 const quiet=companionOverviewHtml({chat:4,name:'Aevra',indexed:12,unseen:0})
 assert.ok(quiet.includes('aevra-overview'))
 assert.ok(!quiet.includes('data-go="companionReports"'))
 assert.ok(quiet.includes('data-go="companionRename"'))
 assert.ok(!quiet.includes('is-alert'))
 const alert=companionOverviewHtml({chat:4,name:'<b>Aevra</b>',indexed:15,unseen:2})
 assert.ok(!alert.includes('<b>'))
 assert.ok(alert.includes('&lt;b&gt;Aevra&lt;/b&gt;'))
 assert.match(alert,/data-go="companionReports"[^>]*>[^<]* 2</)
 assert.ok(alert.includes('class="is-alert"'))
})

test('companion reports are escaped text and an empty list says so',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const html=companionReportsHtml([{title:'<img src=x onerror=alert(1)>',body:'a & b',at:1}])
 assert.ok(!html.includes('<img'),'a report title stays text')
 assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;')&&html.includes('a &amp; b'))
 assert.ok(companionReportsHtml([]).includes(DICT.en['companion.none']))
})

test('the entry sits above conversations, opens and renames only through real service calls',()=>{
 const code=strip(source)
 assert.match(code,/id="companion-slot"/,'the sidebar renders the card')
 assert.ok(!/\.bottom[^>]*companion-slot/.test(code),'no duplicate icon left in the bottom bar')
 assert.match(code,/class="context">'\+cmpSlot\+botNav/,'the card is pinned above the conversation list')
 assert.match(code,/case 'companion':[\s\S]{0,400}rpc\(\{op:'companionOpen'\}\)/,'the entry opens the persistent conversation')
 assert.match(code,/case 'companion':[\s\S]{0,400}botUi\.openChat\(chat\)/,'and switches to it')
 assert.match(code,/case 'companionRename':[\s\S]{0,200}toggleRename\(/,'rename action is wired')
 assert.match(code,/rpc\(\{op:'companionRename',name:v\}\)/,'rename persists via service')
 assert.match(code,/rpc\(\{op:'companionReports',unseen:true\}\)/,'reports come from the service')
 assert.match(code,/rpc\(\{op:'companionSeen'\}\)/,'marking read goes through the service')
 assert.match(code,/syncRenderWindow\(\)\s*\n\s*loadCompanion\(\)/,'the unread count follows refreshes')
 assert.ok(!/case 'companion':[\s\S]{0,400}newStandalone/.test(code),'the entry never creates a second conversation')
})

test('Aevra orbiting highlight and breathing glow honor prefers-reduced-motion',()=>{
 assert.match(css,/@keyframes aevra-orbit/)
 assert.match(css,/@keyframes aevra-breathe/)
 assert.match(css,/@keyframes aevra-beam-breathe/)
 assert.match(css,/\.aevra-orb::before\{[^}]*animation:aevra-breathe/)
 assert.match(css,/@media\(prefers-reduced-motion:reduce\)\{[^}]*aevra-card/)
})

test('the light speeds up with running tasks, stays gentle at the top, and can be switched off',ctx=>{
 ctx.after(()=>setLangValue('en'))
 assert.equal(glowRate('normal',0),1)
 for(const [a,b] of [['min','slow'],['slow','normal'],['normal','fast'],['fast','max']])assert.ok(glowRate(a,0)<glowRate(b,0),a+' < '+b)
 for(const glow of ['min','slow','normal','fast'])assert.ok(glowRate(glow,1)<glowRate(glow,2),glow+' reacts to one more task')
 assert.equal(glowRate('fast',99),4.5/.25,'there is a top speed')
 assert.ok(4.5/glowRate('max',0)<=.5&&4.5/glowRate('min',0)>=40,'the two ends are really extreme')
 assert.equal(glowRate('normal',undefined),1)
 assert.match(css,/\.aevra-rim::before\{[^}]*aevra-orbit 4\.5s linear/,'the standard turn matches the script')
 assert.match(css,/:root\[data-glow=off\] \.aevra-rim::before\{display:none\}/)
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const html=glowSettingsHtml({glow:'fast'},'<Nova>')
  for(const v of ['off','min','slow','normal','fast','max'])assert.ok(html.includes('value="'+v+'"')&&DICT[lang]['glow.'+v])
  assert.ok(html.includes('value="fast" selected'))
  assert.ok(html.includes('data-go="tellCompanion"')&&html.includes('&lt;Nova&gt;')&&!html.includes('<Nova>'))
 }
 const code=strip(source)
 assert.match(code,/el\.id==='glow-mode'[\s\S]{0,200}op:'setTools',glow:/)
 assert.match(code,/function insertIntoDraft[\s\S]{0,260}new Event\('input'/,'text filled in for the user is saved as a draft')
 assert.match(code,/updatePlaybackRate\(rate\)/,'speed changes smoothly instead of restarting')
})

test('every companion label exists in both languages',()=>{
 for(const key of ['companion.title','companion.reports','companion.markRead','companion.none','companion.close','companion.statusUnseen','companion.viewReports','companion.rename','companion.renamePrompt','companion.renamed']){
  assert.ok(DICT.en[key]?.trim(),'en '+key)
  assert.ok(DICT.zh[key]?.trim(),'zh '+key)
 }
})

test('the sidebar entry really opens the conversation: openChat is exported and actually runs',async()=>{
 // 回归：botActions 的返回对象曾经漏掉 openChat，侧栏「长期伙伴」一点就抛 botUi.openChat is not a function。
 const opened=[]
 const ui=botActions({openChat:async id=>{opened.push(id)},rpc:async()=>({}),tell:()=>{},render:()=>{},refresh:async()=>{},
  timer:{set:()=>0,clear:()=>{}},now:()=>0})
 assert.equal(typeof ui.openChat,'function','botUi.openChat must be exported')
 await ui.openChat(7)
 assert.deepEqual(opened,[7],'the injected opener runs with the conversation id')
})

test('Aevra is its own category: Conversations never lights up and Aevra stays out of the chat list',()=>{
 const nav=navigationHtml('companion')
 assert.ok(!nav.includes('class="nav on"'),'neither Conversations nor Projects is highlighted for Aevra')
 assert.ok(!nav.includes('aria-current="page"'),'no nav tab claims current page for Aevra')
 const code=strip(source)
 assert.match(code,/navigationHtml\(cmpActive\?'companion':st\.thread\?\.kind==='bot'\?'bot':sec\)/,'sidebar clears nav highlight when viewing Aevra')
 assert.match(code,/raw\.filter\(c=>String\(c\.id\)!==String\(cmpId\)\)/,'Aevra chat is excluded from ordinary history list')
 assert.match(code,/section=isCmp\?'companion':'conversations'/,'opening Aevra selects the companion section instead of conversations')
 assert.match(code,/const inCompanion=isCompanionThread\(state,companionUi\.info\)/,'Conversations knows when it is inside Aevra')
 // 只切板块不够：Aevra 的专用对话必须换成一条真正的普通独立对话，没有就新建。
 assert.match(code,/botUi\.openChat\(plain\?plain\.id:await rpc\(\{op:'newStandalone'\}\)\)/,'Conversations opens a plain chat, creating one when none exists')
 assert.match(code,/companionUi\.info=\{\.\.\.companionUi\.info,chat\}\s*\n\s*await botUi\.openChat\(chat\)/,'chat id is stored before first render to prevent flashing Conversations')
})
