import {test} from 'node:test'
import assert from 'node:assert/strict'
import {securityCheckHtml} from './public/app.js'
import {setLangValue} from './public/i18n.js'

// 体检卡只做展示：发现项一律当文本渲染，不替用户处理，也不改变任何设置。
test('体检卡按状态渲染，并把发现项当文本处理',()=>{
  setLangValue('en')
  assert.match(securityCheckHtml(null),/Checking/)
  assert.match(securityCheckHtml({error:'炸了'}),/Security check failed/)
  assert.match(securityCheckHtml({error:'炸了'}),/role="alert"/)

  const ok=securityCheckHtml({ok:true,warnings:0,remoteMissingTransport:21,findings:[]})
  assert.match(ok,/No warnings/)
  assert.doesNotMatch(ok,/transport/,'不说用户管不了的内部情况')
  assert.match(ok,/data-go="securityCheck"/)

  const warn=securityCheckHtml({ok:true,warnings:2,remoteMissingTransport:21,
    findings:[{subject:'github',message:'uses "npx -y"',severity:'warn'},{subject:'<img src=x onerror=1>',message:'<script>x</script>',severity:'warn'}]})
  assert.match(warn,/2 warning\(s\)/)
  assert.match(warn,/<code>github<\/code>/)
  assert.doesNotMatch(warn,/<img|<script>/)
  assert.match(warn,/&lt;img/)

  const bad=securityCheckHtml({ok:false,warnings:0,remoteMissingTransport:0,findings:[]})
  assert.match(bad,/High-risk findings/)
})

test('发现项按类型用本地文案，未知类型如实显示后端原文',()=>{
  setLangValue('zh')
  const html=securityCheckHtml({ok:true,warnings:1,remoteMissingTransport:0,
    findings:[{kind:'unverified',subject:'agentvoice',message:'Connector "agentvoice" is not verified on this machine.'},
      {kind:'mystery',subject:'x',message:'raw backend text'}]})
  assert.match(html,/包名未在本机验证/)
  assert.match(html,/raw backend text/)
  assert.doesNotMatch(html,/is not verified on this machine/)
  setLangValue('en')
  const en=securityCheckHtml({ok:true,warnings:1,remoteMissingTransport:0,findings:[{kind:'implicit_download',subject:'github',message:'raw'}]})
  assert.match(en,/May download and run packages/)
})

test('发现项过多时只显示前十二条，并如实写出未显示的数量',()=>{
  setLangValue('en')
  const findings=Array.from({length:20},(_,i)=>({subject:'c'+i,message:'m'+i}))
  const html=securityCheckHtml({ok:true,warnings:0,remoteMissingTransport:0,findings})
  assert.equal((html.match(/<li>/g)||[]).length,12)
  assert.match(html,/8 more finding\(s\) not shown/)
})
