import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {dirname,join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {botOverviewHtml,botQuotaState,botSeatsHtml,botSettingsHtml,companionButtonHtml,permanentPanelHtml} from './public/app.js'
import {renderFailoverPillHtml} from './public/ops-ui.js'
import {DICT,LANGS,setLangValue,t} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const app=readFileSync(join(here,'public/app.js'),'utf8')
const NOW=Date.UTC(2026,11,30,8,0)
const htmlEscape=v=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]))

test('1. downloaded update is not left on downloading: polling follows phase, not a missing status field',()=>{
 const poll=app.slice(app.indexOf('function syncUpdatePolling('),app.indexOf('async function pollUpdateStatus('))
 assert.match(poll,/updateState\?\.phase/,'polling must read updater phase')
 assert.doesNotMatch(poll,/updateState\?\.status/,'updater status() has no status field')
 const apply=app.slice(app.indexOf('function applyUpdateStatus('),app.indexOf('async function loadUpdateStatus('))
 assert.match(apply,/syncUpdatePolling\(/,'a ready phase must reschedule polling instead of leaving the downloading banner')
})

test('2. a Bot waiting on the user shows 等你处理 instead of 待命',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const {id} of LANGS){
  setLangValue(id)
  const waiting=[
   {id:1,name:'Ask',paused:0,running:false,awaiting:1},
   {id:2,name:'Item',paused:0,running:false,items:{needsYou:1}},
   {id:3,name:'Plan',paused:0,running:false,schedules:[{proposal:{}}]},
  ]
  for(const b of waiting){
   const html=botOverviewHtml([b])+botSettingsHtml([b])
   assert.ok(html.includes(htmlEscape(t('bot.needsYou'))),id+' '+b.name)
   assert.equal(html.includes(htmlEscape(t('bot.idle'))),false,id+' '+b.name+' still idle')
  }
  const idle=botOverviewHtml([{id:9,name:'Idle',paused:0,running:false}])
  assert.ok(idle.includes(htmlEscape(t('bot.idle'))))
 }
 assert.equal(DICT.zh['bot.needsYou'],'等你处理')
})

test('3. companion button says reading or unread instead of all-quiet when data is missing',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const {id} of LANGS){
  setLangValue(id)
  const loading=companionButtonHtml({loading:true,unseen:0},{thread:{id:1}})
  assert.ok(loading.includes(htmlEscape(t('companion.statusLoading'))))
  assert.equal(loading.includes(htmlEscape(t('companion.statusQuiet'))),false)
  const failed=companionButtonHtml({error:true,unseen:0},{thread:{id:1}})
  assert.ok(failed.includes(htmlEscape(t('companion.statusUnavailable'))))
  assert.equal(failed.includes(htmlEscape(t('companion.statusQuiet'))),false)
  const quiet=companionButtonHtml({chat:4,unseen:0,indexed:2},{thread:{id:1}})
  assert.ok(quiet.includes(htmlEscape(t('companion.statusQuiet'))))
 }
 assert.equal(DICT.zh['companion.statusLoading'],'正在读取')
 assert.equal(DICT.zh['companion.statusUnavailable'],'暂时读不到')
 const load=app.slice(app.indexOf('async function loadCompanion('),app.indexOf('async function renameCompanion('))
 assert.match(load,/error/,'a failed companionState must not look like a quiet success')
})

test('4. seat quota states follow store quota.status: available, cooldown, exhausted, auth, unknown',()=>{
 assert.equal(botQuotaState({kind:'unknown',exhausted:false,available:true,cooldownUntil:null,reason:''},NOW),'ok')
 assert.equal(botQuotaState({kind:'quota',exhausted:true,available:false,resetAt:NOW+60000},NOW),'exhausted')
 assert.equal(botQuotaState({kind:'credits',exhausted:true,available:false,resetAt:null},NOW),'exhausted')
 assert.equal(botQuotaState({kind:'rate_limit',exhausted:false,available:false,cooldownUntil:NOW+30000},NOW),'cooldown')
 assert.equal(botQuotaState({kind:'auth',exhausted:false,available:false,cooldownUntil:NOW+30000},NOW),'auth')
 assert.equal(botQuotaState({kind:'auth',exhausted:false,available:true,cooldownUntil:NOW-1},NOW),'auth')
 assert.equal(botQuotaState({kind:'unknown',exhausted:false,available:false,reason:'unverified'},NOW),'unknown')
 assert.equal(botQuotaState({kind:'network',exhausted:false,available:false,cooldownUntil:NOW+1000},NOW),'cooldown')
 // legacy UI kinds used by existing seat fixtures stay put
 assert.equal(botQuotaState({kind:'ok'},NOW),'ok')
 assert.equal(botQuotaState({kind:'unknown'},NOW),'unknown')
 assert.equal(botQuotaState({},NOW),'unknown')
 setLangValue('zh')
 const seats=botSeatsHtml({members:[{id:'cli',label:'CLI',kind:'cli',quota:{kind:'auth',exhausted:false,available:false}}]},{now:NOW})
 assert.ok(seats.includes('需要登录'))
 assert.ok(seats.includes('data-quota="auth"'))
 setLangValue('en')
})

test('5. auto-switch pill lasts 30 minutes and names from → to',()=>{
 const recent={from:'alpha',to:'beta',kind:'quota',at:NOW-5*60*1000}
 const stale={from:'alpha',to:'beta',kind:'quota',at:NOW-31*60*1000}
 const live=renderFailoverPillHtml([recent],{lang:'zh',now:NOW})
 assert.match(live,/已自动切换：alpha → beta/)
 assert.equal(renderFailoverPillHtml([stale],{lang:'zh',now:NOW}),'')
 const en=renderFailoverPillHtml([recent],{lang:'en',now:NOW,t:key=>key})
 assert.match(en,/alpha → beta/)
})

test('6. paused or blocked permanent jobs say why in a sentence',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const {id} of LANGS){
  setLangValue(id)
  const budget=permanentPanelHtml([{id:2,title:'B',goal:'G',status:'blocked',steps:10,max_steps:10,budget_spent:5000,budget:5000,last_error:'budget'}])
  assert.ok(budget.includes(htmlEscape(t('perm.reason.budget'))),id+' budget')
  assert.equal(budget.includes(' · budget'),false,id+' raw budget code')
  const steps=permanentPanelHtml([{id:3,title:'S',goal:'G',status:'blocked',steps:10,max_steps:10,budget_spent:10,budget:5000,last_error:'steps'}])
  assert.ok(steps.includes(htmlEscape(t('perm.reason.steps'))),id+' steps')
  const idle=permanentPanelHtml([{id:4,title:'I',goal:'G',status:'paused',steps:3,max_steps:10,budget_spent:10,budget:5000,idle_streak:3,last_error:''}])
  assert.ok(idle.includes(htmlEscape(t('perm.reason.idle'))),id+' idle')
  const paused=permanentPanelHtml([{id:5,title:'P',goal:'G',status:'paused',steps:1,max_steps:10,budget_spent:10,budget:5000,idle_streak:0,last_error:''}])
  assert.ok(paused.includes(htmlEscape(t('perm.reason.paused'))),id+' paused')
 }
 assert.match(DICT.zh['perm.reason.budget'],/预算/)
 assert.match(DICT.zh['perm.reason.steps'],/步数/)
})

test('new status copy is paired in zh and en',()=>{
 for(const key of ['bot.needsYou','companion.statusLoading','companion.statusUnavailable','bot.quota.auth','perm.reason.budget','perm.reason.steps','perm.reason.idle','perm.reason.paused','perm.reason.stopped']){
  assert.ok(DICT.en[key]?.trim(),'en '+key)
  assert.ok(DICT.zh[key]?.trim(),'zh '+key)
 }
})
