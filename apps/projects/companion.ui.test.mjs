import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {botActions,companionButtonHtml,companionReportsHtml} from './public/app.js'
import {DICT,setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const source=readFileSync(join(here,'public','app.js'),'utf8')
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')

test('the companion entry is a quiet icon that only shows a number when something is unread',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const quiet=companionButtonHtml({chat:4,unseen:0,indexed:9})
  assert.ok(quiet.includes('data-go="companion"'))
  assert.ok(!quiet.includes('cmp-badge'),'nothing unread, nothing shown')
  const loud=companionButtonHtml({chat:4,unseen:3})
  assert.ok(loud.includes('<span class="cmp-badge">3</span>'))
  assert.ok(loud.includes(DICT[lang]['companion.title']))
 }
})

test('companion reports are escaped text and an empty list says so',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const html=companionReportsHtml([{title:'<img src=x onerror=alert(1)>',body:'a & b',at:1}])
 assert.ok(!html.includes('<img'),'a report title stays text')
 assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;')&&html.includes('a &amp; b'))
 assert.ok(html.includes(DICT.en['companion.readonly']),'the read-only nature is stated')
 assert.ok(companionReportsHtml([]).includes(DICT.en['companion.none']))
})

test('the entry opens the persistent conversation and reports only through real service calls',()=>{
 const code=strip(source)
 assert.match(code,/id="companion-slot"/,'the sidebar renders the entry')
 assert.match(code,/case 'companion':[\s\S]{0,400}rpc\(\{op:'companionOpen'\}\)/,'the entry opens the persistent conversation')
 assert.match(code,/case 'companion':[\s\S]{0,400}botUi\.openChat\(chat\)/,'and switches to it')
 assert.match(code,/rpc\(\{op:'companionReports',unseen:true\}\)/,'reports come from the service')
 assert.match(code,/rpc\(\{op:'companionSeen'\}\)/,'marking read goes through the service')
 assert.match(code,/syncRenderWindow\(\)\s*\n\s*loadCompanion\(\)/,'the unread count follows refreshes')
 // 入口不能自己建对话，也不能改当前视图偏好。
 assert.ok(!/case 'companion':[\s\S]{0,400}newStandalone/.test(code),'the entry never creates a second conversation')
})

test('every companion label exists in both languages',()=>{
 for(const key of ['companion.title','companion.reports','companion.markRead','companion.none','companion.close','companion.readonly']){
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
