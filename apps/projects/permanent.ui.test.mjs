import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname,join} from 'node:path'
import {permanentButtonHtml,permanentPanelHtml} from './public/app.js'
import {DICT,setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const source=readFileSync(join(here,'public','app.js'),'utf8')
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')

test('the permanent entry shows an icon and a short label in the sidebar bottom area',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const html=permanentButtonHtml()
  assert.ok(html.includes('data-go="permanent"'))
  assert.ok(html.includes('title="'+DICT[lang]['perm.entry']+'"'))
  assert.ok(html.includes('aria-label="'+DICT[lang]['perm.entry']+'"'))
  assert.ok(html.includes('<span>'+DICT[lang]['perm.entry']+'</span>'))
  assert.equal(html.replace(/<[^>]+>/g,''),DICT[lang]['perm.entry'])
 }
})

test('the panel shows state, budget and steps, and offers only the actions that apply',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const active=permanentPanelHtml([{id:1,title:'一致性',goal:'检查',status:'active',steps:2,max_steps:10,budget_spent:120,budget:5000,last_error:''}])
 assert.ok(active.includes('data-perm="tick"')&&active.includes('data-perm="pause"')&&active.includes('data-perm="stop"'))
 assert.ok(!active.includes('data-perm="resume"'),'a running job cannot be resumed')
 assert.ok(active.includes('2/10')&&active.includes('120/5000'))
 const blocked=permanentPanelHtml([{id:2,title:'预算用完',goal:'检查',status:'blocked',steps:10,max_steps:10,budget_spent:5000,budget:5000,last_error:'budget'}])
 assert.ok(blocked.includes('data-perm="resume"'))
 assert.ok(!blocked.includes('data-perm="tick"')&&!blocked.includes('data-perm="pause"'))
 assert.ok(blocked.includes('budget'),'the reason is shown')
 const done=permanentPanelHtml([{id:3,title:'完成',goal:'检查',status:'done',steps:1,max_steps:10,budget_spent:10,budget:5000,last_error:''}])
 assert.ok(!done.includes('data-perm='),'a finished job offers no action')
 assert.ok(permanentPanelHtml([]).includes(DICT.en['perm.none']))
})

test('titles, goals and errors are escaped text',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const html=permanentPanelHtml([{id:1,title:'<img src=x onerror=alert(1)>',goal:'a & b',status:'active',steps:0,max_steps:1,budget_spent:0,budget:1,last_error:'<script>'}])
 assert.ok(!html.includes('<img')&&!html.includes('<script>'))
 assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;')&&html.includes('a &amp; b')&&html.includes('&lt;script&gt;'))
})

test('the panel acts only through real service calls',()=>{
 const code=strip(source)
 assert.match(code,/case 'permanent':[^\n]*await openPermanent\(\)/,'the entry opens the panel')
 assert.match(code,/rpc\(\{op:'permanentList'\}\)/,'the list comes from the service')
 assert.match(code,/op:'permanentCreate'[\s\S]{0,200}attended:true/,'creating a job is an attended action')
 assert.match(code,/rpc\(\{op:'permanentTick',job\}\)/,'a manual step goes through the service')
 assert.match(code,/permanentPause[\s\S]{0,120}permanentResume[\s\S]{0,120}permanentStop/,'pause, resume and stop go through the service')
 assert.match(code,/sidebarActionHtml\('permanent'/,'the sidebar renders the entry')
 assert.match(code,/permanentButtonHtml\(\)/,'the sidebar still mounts the permanent entry')
})

test('every permanent label exists in both languages',()=>{
 for(const key of ['perm.title','perm.entry','perm.jobTitle','perm.goal','perm.goalPlaceholder','perm.budget','perm.maxSteps','perm.advanced','perm.create','perm.start','perm.step','perm.pause','perm.resume','perm.stop','perm.close','perm.none','perm.needChat','perm.steps','perm.note','perm.status.active','perm.status.paused','perm.status.blocked','perm.status.done','perm.status.stopped']){
  assert.ok(DICT.en[key]?.trim(),'en '+key)
  assert.ok(DICT.zh[key]?.trim(),'zh '+key)
 }
})

test('a job without limits shows plain counts, and running out of quota on every model is spelled out',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('zh')
 const open=permanentPanelHtml([{id:1,title:'T',goal:'G',status:'active',steps:37,max_steps:0,budget_spent:90000,budget:0,last_error:''}])
 assert.match(open,/步数 37 ·/);assert.match(open,/token 用量 90000/);assert.doesNotMatch(open,/\/0/)
 const out=permanentPanelHtml([{id:2,title:'T',goal:'G',status:'blocked',steps:3,max_steps:0,budget_spent:10,budget:0,last_error:'quota'}])
 assert.match(out,/所有模型都没额度了/);assert.match(out,/data-perm="resume"/)
})
