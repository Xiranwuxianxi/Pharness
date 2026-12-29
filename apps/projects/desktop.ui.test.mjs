import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {dirname, join} from 'node:path'
import {desktopDriveSettingsHtml} from './public/app.js'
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
