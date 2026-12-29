import {test} from 'node:test'
import assert from 'node:assert/strict'
import {connCardHtml,connFilterHtml,connPanelHtml,connUi,CONN_FILTERS} from './public/app.js'
import {setLangValue,t} from './public/i18n.js'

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

// —— v0.48 B1：文案区分、筛选标签、npx -y 如实说明 ——

const catalog={categories:['chat','docs'],connectors:[
 {slug:'web-search',name:'Web search',vendor:'pharness',category:'chat',transport:'builtin',verified:true,summary:'s'},
 {slug:'slack',name:'Slack',vendor:'global',category:'chat',transport:'stdio',command:'npx',args:['-y','@x/server-slack'],tokenEnv:'SLACK_BOT_TOKEN',verified:false,summary:'s'},
 {slug:'agentvoice',name:'AgentVoice',vendor:'local',category:'chat',transport:'stdio',local:true,verified:false,tokenEnv:'',summary:'s'},
 {slug:'notion',name:'Notion',vendor:'global',category:'docs',transport:'remote',verified:false,summary:'s'},
 {slug:'wechat',name:'WeChat',vendor:'cn',category:'chat',transport:'none',verified:false,summary:'s'}
]}

test('remote 与 none 是两种不同事实，文案不再混用',()=>{
 for(const lang of ['en','zh']){
  setLangValue(lang)
  connUi.installed={};connUi.probes={};connUi.filter='all'
  const remote=t('conn.state.remote'),none=t('conn.state.none')
  assert.notEqual(remote,none)
  // remote 说的是"有官方接口、我们缺传输层"，不能写成没有接口。
  assert.match(remote,/官方有接口|Official API exists/)
  assert.doesNotMatch(remote,/无官方|No official/)
  // none 说的是没有官方个人开放接口，不能暗示"等我们接上就行"。
  assert.match(none,/无官方个人开放接口|No official interface for personal accounts/)
  assert.doesNotMatch(none,/传输层|transport/)
  const card=connCardHtml(catalog.connectors.find(c=>c.slug==='notion'))
  assert.match(card,/data-state="remote"/)
  assert.ok(card.includes(remote))
 }
 setLangValue('en')
})

test('筛选标签覆盖六种真实状态，并显示各自数量',()=>{
 setLangValue('en')
 connUi.catalog=catalog;connUi.installed={};connUi.probes={};connUi.filter='all'
 const html=connFilterHtml()
 for(const f of CONN_FILTERS)assert.match(html,new RegExp('data-conn-filter="'+f+'"'),f)
 assert.match(html,/aria-pressed="true"/)
 assert.match(html,/role="group"/)
 // 全部=5、已安装=0、可安装=2、内置=1、待接入远程=1、无官方接口=1
 const counts=[...html.matchAll(/data-conn-filter="([a-z]+)"[^>]*>[^<]*<span class="cn-filter-n">(\d+)<\/span>/g)].map(m=>[m[1],Number(m[2])])
 assert.deepEqual(Object.fromEntries(counts),{all:5,installed:0,available:2,builtin:1,remote:1,none:1})
})

test('筛选真的过滤卡片：已安装含已停用，未选中的状态不出现',()=>{
 setLangValue('en')
 connUi.catalog=catalog;connUi.probes={}
 connUi.installed={slack:{enabled:true},agentvoice:{enabled:false}}
 connUi.filter='installed'
 const installed=connPanelHtml()
 assert.match(installed,/Slack/)
 assert.match(installed,/AgentVoice/,'已停用仍然算已安装')
 assert.doesNotMatch(installed,/Notion/)
 assert.doesNotMatch(installed,/Web search/)

 connUi.filter='remote'
 const remote=connPanelHtml()
 assert.match(remote,/Notion/)
 assert.doesNotMatch(remote,/Slack/)

 connUi.filter='none'
 const none=connPanelHtml()
 assert.match(none,/WeChat/)
 assert.doesNotMatch(none,/Notion/)

 connUi.filter='available'
 const available=connPanelHtml()
 assert.doesNotMatch(available,/Slack/,'装过的不再出现在"可安装"里')
 assert.doesNotMatch(available,/AgentVoice/)
 assert.doesNotMatch(available,/Web search/,'内置不算是"可安装"')
 connUi.filter='all';connUi.installed={}
})

test('npx -y 的下载行为在面板说明和安装弹窗里都说清楚',()=>{
 setLangValue('en')
 connUi.catalog=catalog;connUi.installed={};connUi.probes={};connUi.filter='all'
 const note=t('conn.note')
 assert.match(note,/npx -y/)
 assert.match(note,/download/i)
 assert.match(t('conn.secret.npx'),/download/i)
 setLangValue('zh')
 assert.match(t('conn.note'),/npx -y/)
 assert.match(t('conn.note'),/下载/)
 assert.match(t('conn.secret.npx'),/下载/)
 setLangValue('en')
})

const remoteEntry={slug:'notion',name:'Notion',vendor:'global',category:'docs',transport:'remote',verified:false}
const countOf=(html,f)=>Number(html.match(new RegExp('data-conn-filter="'+f+'"[^>]*>.*?<span class="cn-filter-n">(\\d+)'))[1])

test('远程连接器给出接入入口，状态如实显示且永远不显示令牌',()=>{
  setLangValue('en')
  connUi.installed={};connUi.probes={};connUi.remote={}
  const idle=connCardHtml(remoteEntry)
  assert.match(idle,/data-conn="remote"/)
  assert.match(idle,/Connect by address/)
  assert.doesNotMatch(idle,/cn-remote/,'没配置过就不显示任何结论')

  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'ok',tools:['search','<img src=x onerror=1>'],code:'',message:''}}
  const ok=connCardHtml(remoteEntry)
  assert.match(ok,/Connected · 2 tools/)
  assert.match(ok,/Change address/)
  assert.match(ok,/data-state="configured"/)
  assert.doesNotMatch(ok,/<img/,'工具名是外部文本，必须转义')
  assert.match(ok,/&lt;img/)

  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'failed',tools:[],code:'mcp_timeout',message:'x'}}
  assert.match(connCardHtml(remoteEntry),/Not connected · mcp_timeout/)

  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'untested',tools:[],code:'',message:''}}
  const saved=connCardHtml(remoteEntry)
  assert.match(saved,/Saved · not tested yet/)
  assert.doesNotMatch(saved,/tok-|token/i,'卡片上不出现任何令牌字样')
  connUi.remote={}
})

test('配置过地址的远程连接器归入“已安装”，未配置的仍在“待接入远程”',()=>{
  setLangValue('en')
  connUi.installed={};connUi.probes={};connUi.remote={}
  connUi.catalog={connectors:[remoteEntry],categories:['docs']}
  const before=connFilterHtml()
  assert.equal(countOf(before,'installed'),0)
  assert.equal(countOf(before,'remote'),1)
  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'untested',tools:[],code:'',message:''}}
  const after=connFilterHtml()
  assert.equal(countOf(after,'installed'),1)
  assert.equal(countOf(after,'remote'),0)
  connUi.remote={};connUi.catalog=null
})

test('远程连接器已配置时显示“已配置远程地址”并可移除，即使后端把它算作已安装',()=>{
  setLangValue('en')
  connUi.installed={notion:{enabled:true}};connUi.probes={}
  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'untested',tools:[],code:'',message:''}}
  const card=connCardHtml(remoteEntry)
  assert.match(card,/data-state="configured"/)
  assert.match(card,/Remote address configured/)
  assert.match(card,/data-conn="remoteRemove"/)
  // 没配置过就没有移除入口。
  connUi.remote={}
  assert.doesNotMatch(connCardHtml(remoteEntry),/data-conn="remoteRemove"/)
  connUi.installed={}
})
