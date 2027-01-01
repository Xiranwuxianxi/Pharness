import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'
import {commandAskHtml,editsCardHtml,projectPermissionsHtml,runCardHtml,shellSettingsHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')

test('a command waiting for approval shows the program and offers allow once, always and deny',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const html=commandAskHtml({run:7,program:'node',args:['--test','a b.test.mjs']},{id:7})
  assert.match(html,/role="alertdialog"/)
  assert.ok(html.includes('<code>node --test a b.test.mjs</code>'),'the whole command line is shown')
  for(const go of ['commandAllow','commandAlways','commandDeny'])assert.ok(html.includes('data-go="'+go+'"'),go+' is offered')
  assert.equal((html.match(/data-go="command/g)||[]).length,3)
 }
})

test('the command line is escaped, never injected',()=>{
 setLangValue('en')
 const html=commandAskHtml({run:1,program:'node',args:['<img src=x onerror=alert(1)>']},{id:1})
 assert.ok(!html.includes('<img'),'markup in the arguments stays text')
 assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'))
})

test('a live run card shows the command question instead of the working steps',()=>{
 setLangValue('en')
 const html=runCardHtml({id:3,status:'running'},[{type:'tool_started',data:{name:'read_file'}}],{live:true,commandAsk:{run:3,program:'node',args:['--test']}})
 assert.ok(html.includes('data-go="commandAllow"')&&!html.includes('data-go="webAllow"'))
 const none=runCardHtml({id:3,status:'running'},[],{live:true})
 assert.ok(!none.includes('data-go="commandAllow"'),'nothing to approve, nothing shown')
})

test('saved permanent grants list every key with a revoke and a clear action',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const html=projectPermissionsHtml({dir:'/x',path:'/x/.pharness/permissions.json',caps:['command'],allow:{command:['node --test','git status']},error:null})
 assert.ok(html.includes('/x/.pharness/permissions.json'))
 assert.equal((html.match(/data-go="permissionRevoke"/g)||[]).length,2)
 assert.ok(html.includes('data-id="command|node --test"')&&html.includes('data-id="command|git status"'))
 assert.equal((html.match(/data-go="permissionClear"/g)||[]).length,1)
})

test('a grant key is escaped and a broken grant file authorizes nothing',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const html=projectPermissionsHtml({path:'/x/.pharness/permissions.json',caps:['command'],allow:{command:['a" onmouseover="x']},error:null})
 assert.ok(!html.includes('onmouseover="x"'),'the key cannot break out of the attribute')
 const broken=projectPermissionsHtml({path:'/x/.pharness/permissions.json',caps:['command'],allow:{},error:'bad json'})
 assert.ok(broken.includes('bad json'),'the read error is shown')
 assert.ok(!broken.includes('data-go="permissionClear"'),'nothing to revoke when nothing was read')
 const empty=projectPermissionsHtml({path:'/x/.pharness/permissions.json',caps:['command'],allow:{},error:null})
 assert.ok(!empty.includes('data-go="permissionRevoke"')&&!empty.includes('data-go="permissionClear"'))
 assert.equal(projectPermissionsHtml(null).includes('data-go="permissionRevoke"'),false,'no folder, no grants')
})

test('the approvals are wired to the real service operations',()=>{
 const app=strip(readFileSync(join(here,'public/app.js'),'utf8'))
 assert.ok(app.includes("await rpc({op:'commandDecision',chat:th?.id,run:id,allow:action!=='commandDeny',...(action==='commandAlways'?{always:true}:{})})"))
 assert.ok(app.includes("await rpc({op:'permissionGet',chat})"))
 assert.ok(app.includes("await rpc({op:action,chat:th?.id,cap,...(action==='permissionRevoke'?{key}:{})})"))
 assert.ok(app.includes("'permissionRevoke','permissionClear'"),'grant ids stay raw strings')
 assert.ok(app.includes("runInfo.ask.set(r.active,r.commandAsk)"),'the pending command reaches the card')
})

test('the command execution switch offers the three real modes and falls back to asking',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const off=shellSettingsHtml()
 assert.match(off,/id="shell-mode"/)
 for(const v of ['off','ask','auto'])assert.match(off,new RegExp('<option value="'+v+'"'))
 assert.match(off,/<option value="ask" selected>/,'没有设置时显示默认的先问再跑')
 assert.match(shellSettingsHtml({shell:'off'}),/<option value="off" selected>/)
 assert.match(shellSettingsHtml({shell:'auto'}),/<option value="auto" selected>/)
 assert.match(shellSettingsHtml({shell:'nonsense'}),/<option value="ask" selected>/,'未知值回到默认')
})

test('the switch is wired to the real backend call and rolls back when it fails',()=>{
 const code=strip(readFileSync(join(here,'public/app.js'),'utf8'))
 assert.match(code,/id="shell-settings"/,'设置面板里有这一段')
 assert.match(code,/el\.id==='shell-mode'[\s\S]{0,400}op:'setTools'/,'改动走真实的 setTools')
 assert.match(code,/el\.id==='shell-mode'[\s\S]{0,600}el\.value=prev/,'失败时把下拉框恢复成原值')
})

test('a staged change that touches sensitive paths shows a warning but stays appliable',ctx=>{
 ctx.after(()=>setLangValue('en'))
 setLangValue('en')
 const run={id:7,edits:{state:'pending',files:[{path:'package.json'}]}}
 const risky=editsCardHtml(run,{complete:true,risky:['package.json','.github/workflows/ci.yml'],files:[]})
 assert.match(risky,/package\.json, \.github\/workflows\/ci\.yml/)
 assert.match(risky,/role="alert"/)
 assert.match(risky,/data-go="editsApply"/,'照常可以采用，没有被拦下')
 const clean=editsCardHtml(run,{complete:true,risky:[],files:[]})
 assert.doesNotMatch(clean,/role="alert"/,'普通改动不显示警告')
})
