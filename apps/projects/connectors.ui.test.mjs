import {test} from 'node:test'
import assert from 'node:assert/strict'
import {connCardHtml,connPanelHtml,connUi,CONN_GROUPS,connVisible} from './public/app.js'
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
 {slug:'notion',name:'Notion',vendor:'global',category:'docs',transport:'remote',login:true,verified:false,summary:'s'},
 {slug:'wechat',name:'WeChat',vendor:'cn',category:'chat',transport:'none',verified:false,summary:'s'}
]}

test('remote 与 none 是两种不同事实，文案不再混用',()=>{
 for(const lang of ['en','zh']){
  setLangValue(lang)
  connUi.installed={};connUi.probes={}
  const remote=t('conn.state.remote'),none=t('conn.state.none')
  assert.notEqual(remote,none)
  // remote 说的是"登录就能用"，不能写成没有接口。
  assert.match(remote,/登录后就能用|Sign in to use/)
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

const groupsOf=html=>Object.fromEntries([...html.matchAll(/data-conn-group="([a-z]+)">(.*?)<\/section>/gs)].map(m=>[m[1],m[2]]))

test('按现在能做什么分组：已接入最前（含已停用），自带能力压成一小块，空组不出现',()=>{
 setLangValue('en')
 connUi.catalog=catalog;connUi.probes={};connUi.installed={};connUi.remote={};connUi.q=''
 const fresh=groupsOf(connPanelHtml())
 assert.deepEqual(Object.keys(fresh),['remote','available','builtin','none'].filter(g=>CONN_GROUPS.includes(g)))
 assert.match(fresh.remote,/Notion/);assert.match(fresh.available,/Slack/)
 assert.match(fresh.builtin,/Web search/);assert.doesNotMatch(fresh.builtin,/cn-card/)
 connUi.installed={slack:{enabled:true},agentvoice:{enabled:false}}
 const after=groupsOf(connPanelHtml())
 assert.equal(Object.keys(after)[0],'mine')
 assert.match(after.mine,/Slack/);assert.match(after.mine,/AgentVoice/,'已停用仍然算已接入')
 assert.equal(after.available,undefined)
 connUi.q='notion';assert.deepEqual(Object.keys(groupsOf(connPanelHtml())),['remote'])
 connUi.q='zzz';assert.match(connPanelHtml(),/cn-empty/);connUi.q='';connUi.installed={}
 // 还不能用的不占地方；自己接过的始终保留。
 assert.deepEqual(catalog.connectors.filter(connVisible).map(c=>c.slug),['web-search','slack','agentvoice','notion'])
 const gmail={slug:'gmail',transport:'remote',login:false}
 assert.equal(connVisible(gmail),false)
 connUi.remote={gmail:{name:'cx-gmail'}};assert.equal(connVisible(gmail),true);connUi.remote={}
})

test('图标不用汉字',()=>{
 setLangValue('zh')
 for(const e of catalog.connectors)assert.doesNotMatch(connCardHtml(e).match(/cn-avatar">([^<]*)</)[1],/[\u4e00-\u9fff]/)
 setLangValue('en')
})

test('npx -y 的下载行为在面板说明和安装弹窗里都说清楚',()=>{
 setLangValue('en')
 connUi.catalog=catalog;connUi.installed={};connUi.probes={}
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

const remoteEntry={slug:'notion',name:'Notion',vendor:'global',category:'docs',transport:'remote',login:true,verified:false}

test('远程连接器给出接入入口，状态如实显示且永远不显示令牌',()=>{
  setLangValue('en')
  connUi.installed={};connUi.probes={};connUi.remote={}
  const idle=connCardHtml(remoteEntry)
  assert.match(idle,/data-conn="login"/)
  assert.match(idle,/>Sign in</)
  assert.doesNotMatch(connCardHtml({...remoteEntry,login:false}),/data-conn=/,'不能登录的不给按钮')
  connUi.login='notion';assert.match(connCardHtml(remoteEntry),/data-conn="loginCancel"/);assert.match(connCardHtml(remoteEntry),/Finish signing in/);connUi.login=''
  assert.doesNotMatch(idle,/cn-remote/,'没配置过就不显示任何结论')

  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'ok',tools:['search','<img src=x onerror=1>'],code:'',message:''}}
  const ok=connCardHtml(remoteEntry)
  assert.match(ok,/Connected · 2 tools/)
  assert.match(ok,/Sign out/)
  assert.match(ok,/data-state="configured"/)
  assert.doesNotMatch(ok,/<img/,'工具名是外部文本，必须转义')
  assert.match(ok,/&lt;img/)

  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'failed',tools:[],code:'mcp_timeout',message:'x'}}
  assert.match(connCardHtml(remoteEntry),/Not connected · mcp_timeout/)
  assert.match(connCardHtml(remoteEntry),/Sign in again/)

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
  assert.deepEqual(Object.keys(groupsOf(connPanelHtml())),['remote'])
  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'untested',tools:[],code:'',message:''}}
  assert.deepEqual(Object.keys(groupsOf(connPanelHtml())),['mine'])
  connUi.remote={};connUi.catalog=null
})

test('远程连接器已配置时显示“已配置远程地址”并可移除，即使后端把它算作已安装',()=>{
  setLangValue('en')
  connUi.installed={notion:{enabled:true}};connUi.probes={}
  connUi.remote={notion:{name:'cx-notion',url:'https://example.com/mcp',state:'untested',tools:[],code:'',message:''}}
  const card=connCardHtml(remoteEntry)
  assert.match(card,/data-state="configured"/)
  assert.match(card,/Connected account/)
  assert.match(card,/data-conn="remoteRemove"/)
  // 没配置过就没有移除入口。
  connUi.remote={}
  assert.doesNotMatch(connCardHtml(remoteEntry),/data-conn="remoteRemove"/)
  connUi.installed={}
})
