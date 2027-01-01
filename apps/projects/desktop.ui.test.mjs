import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'
import {desktopBarHtml,desktopDriveSettingsHtml,desktopHandoffHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

const here=dirname(fileURLToPath(import.meta.url))
const strip=s=>s.replace(/\/\*[\s\S]*?\*\//g,'').replace(/(^|[^:])\/\/.*$/gm,'$1')
const source=strip(readFileSync(join(here,'public','app.js'),'utf8'))

test('the takeover switch only offers off and on, and defaults to off',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['en','zh']){
  setLangValue(lang)
  const off=desktopDriveSettingsHtml(undefined)
  assert.match(off,/<select id="desktop-drive">/)
  assert.deepEqual([...off.matchAll(/<option value="(\w+)"/g)].map(m=>m[1]),['off','on'])
  assert.match(off,/<option value="off" selected>/)
  assert.match(off,/<small class="desktop-warn" hidden>/,'关闭时不显示接管警告')
  const on=desktopDriveSettingsHtml('on')
  assert.match(on,/<option value="on" selected>/)
  assert.match(on,/<small class="desktop-warn">/,'开启时必须显示接管警告')
  // 未知值按关闭处理。
  assert.match(desktopDriveSettingsHtml('maybe'),/<option value="off" selected>/)
 }
})

test('the switch goes through the real preference call and rolls back on failure',()=>{
 assert.match(source,/el\.id==='desktop-drive'\)setDesktopPref\(\{drive:el\.value\}\)/)
 assert.match(source,/if\(!ok&&desktopState\)el\.value=desktopState\.drive==='on'\?'on':'off'/)
 assert.match(source,/if\(patch\.drive&&\$\('desktop-drive'\)\)\$\('desktop-drive'\)\.value=r\.drive==='on'\?'on':'off'/)
 // 面板必须真的挂上这个开关。
 assert.match(source,/'<div class="desktop-section">'\+desktopDriveSettingsHtml\(d\.drive\)\+'<\/div>'/)
})

test('desktop bar shows Esc hint only while operating when supported, Esc unavailable on failure, and reclaimed state after Esc',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const [lang,escHint,escBad,reclaimed] of [
  ['zh','按 Esc 可随时收回控制','Esc 不可用','已按 Esc 收回'],
  ['en','Press Esc anytime to take back control','Esc unavailable','reclaimed with Esc'],
 ]){
  setLangValue(lang)
  const base={mode:'ask',level:'control',stopped:false,stoppedBy:'',operating:true}
  const ok=desktopBarHtml({...base,esc:{supported:true,active:true,available:true,reason:''}},true)
  assert.ok(ok.includes(escHint),lang+': operating with Esc shows hint')
  assert.ok(ok.includes('data-go="desktopStop"'))
  const idle=desktopBarHtml({...base,operating:false,esc:{supported:true,active:false,available:true,reason:''}},true)
  assert.ok(!idle.includes(escHint),lang+': idle does not show Esc hint')
  const fail=desktopBarHtml({...base,esc:{supported:true,active:false,available:false,reason:'hook_failed'}},true)
  assert.ok(fail.includes(escBad)&&!fail.includes(escHint),lang+': failed Esc reports unavailable')
  assert.ok(fail.includes('data-go="desktopStop"'),'stop button remains available')
  const unsup=desktopBarHtml({...base,esc:{supported:false,active:false,available:false,reason:'unsupported'}},true)
  assert.ok(!unsup.includes(escHint)&&!unsup.includes(escBad),lang+': unsupported platform hides Esc prompt')
  assert.ok(unsup.includes('data-go="desktopStop"'))
  const stopped=desktopBarHtml({...base,stopped:true,stoppedBy:'esc',operating:false},true)
  assert.ok(stopped.includes(reclaimed)&&stopped.includes('data-go="desktopResume"'),lang+': shows reclaimed and Resume')
 }
})

test('desktop handoff banner shows window title, pause reason and Continue button in both languages',ctx=>{
 ctx.after(()=>setLangValue('en'))
 for(const lang of ['zh','en']){
  setLangValue(lang)
  assert.equal(desktopHandoffHtml(null),'')
  assert.equal(desktopHandoffHtml({stopped:true,handoff:{windowTitle:'Login',reason:'login'}}),'')
  for(const reason of ['login','password','two_factor','captcha']){
   const html=desktopHandoffHtml({stopped:false,handoff:{windowId:7,windowTitle:'GitHub <Sign in>',reason}})
   assert.ok(html.includes('GitHub &lt;Sign in&gt;'),lang+':'+reason+' escapes window title')
   assert.ok(html.includes('data-go="desktopContinue"'),lang+':'+reason+' has Continue button')
  }
 }
})
