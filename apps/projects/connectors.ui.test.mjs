import {test} from 'node:test'
import assert from 'node:assert/strict'
import {connCardHtml,connUi} from './public/app.js'
import {setLangValue} from './public/i18n.js'

const local={slug:'agentvoice',name:'AgentVoice',vendor:'local',category:'life',transport:'stdio',local:true,verified:false,tokenEnv:''}
const remote={slug:'github',name:'GitHub',vendor:'github',category:'dev',transport:'stdio',local:false,verified:false,tokenEnv:'GITHUB_TOKEN'}

test('只有本机连接器才出现检测入口，普通连接器不受影响',()=>{
  setLangValue('en')
  connUi.installed={};connUi.probes={}
  assert.match(connCardHtml(local),/data-conn="probe"/)
  assert.doesNotMatch(connCardHtml(remote),/data-conn="probe"/)
  // 没检测过就不显示任何结论。
  assert.doesNotMatch(connCardHtml(local),/cn-probe/)
})

test('检测结果如实显示，就绪与未就绪都写清楚原因',()=>{
  setLangValue('en')
  connUi.installed={}
  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:true,http:true,command:true,commandPath:'C:/x/av.cmd'}}
  const ok=connCardHtml(local)
  assert.match(ok,/Ready on this machine/)
  assert.match(ok,/role="status"/)
  assert.doesNotMatch(ok,/C:\/x\/av\.cmd/,'不显示命令的绝对路径')

  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:false,http:false,command:false,commandPath:null}}
  const missing=connCardHtml(local)
  assert.match(missing,/Not ready here/)
  assert.match(missing,/local port is not listening/)
  assert.match(missing,/command is not on PATH/)

  // 只缺一项时只写那一项。
  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:false,http:true,command:false,commandPath:null}}
  const partial=connCardHtml(local)
  assert.doesNotMatch(partial,/local port is not listening/)
  assert.match(partial,/command is not on PATH/)
})

test('卡片不展示任何密钥内容，异常文本按文本渲染',()=>{
  setLangValue('en')
  connUi.installed={};connUi.probes={}
  const hostile={...local,slug:'<img src=x onerror=1>',name:'<script>alert(1)</script>'}
  const html=connCardHtml(hostile)
  assert.doesNotMatch(html,/<script>|<img/)
  assert.match(html,/&lt;script&gt;/)
  assert.doesNotMatch(html,/token|password|secret/i)
})
