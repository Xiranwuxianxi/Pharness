import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capsUi,connCardHtml,connMineHtml,connPanelHtml,connUi} from './public/app.js'
import {connectAddHtml,connectCardHtml,connectErrorText} from './public/connect-ui.js'
import {setLangValue,t} from './public/i18n.js'

const local={slug:'agentvoice',name:'AgentVoice',vendor:'local',category:'life',transport:'stdio',local:true,verified:false,tokenEnv:''}
const remote={slug:'github',name:'GitHub',category:'dev',auth:'form',summary:'s',summaryZh:'仓库'}

test('只有本机连接器才出现检测入口，普通连接器不受影响',()=>{
  setLangValue('en')
  connUi.probes={}
  assert.match(connCardHtml(local),/data-conn="probe"/)
  assert.doesNotMatch(connCardHtml(remote),/data-conn="probe"/)
  // 没检测过就不显示任何结论。
  assert.doesNotMatch(connCardHtml(local),/cn-probe/)
})

test('检测结果如实显示，就绪与未就绪都写清楚原因',()=>{
  setLangValue('en')
  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:true,http:true,command:true,commandPath:'C:/x/av.cmd'}}
  const ok=connCardHtml(local)
  assert.match(ok,/Ready on this machine/)
  assert.match(ok,/role="status"/)
  assert.doesNotMatch(ok,/C:\/x\/av\.cmd/,'不显示命令的绝对路径')

  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:false,http:false,command:false,commandPath:null}}
  const missing=connCardHtml(local)
  assert.match(missing,/Not ready here/)
  assert.match(missing,/the app is not running/)
  assert.match(missing,/the app was not found/)

  // 只缺一项时只写那一项。
  connUi.probes={agentvoice:{slug:'agentvoice',supported:true,ready:false,http:true,command:false,commandPath:null}}
  const partial=connCardHtml(local)
  assert.doesNotMatch(partial,/the app is not running/)
  assert.match(partial,/the app was not found/)
})

test('卡片不展示任何密钥内容，异常文本按文本渲染',()=>{
  setLangValue('en')
  connUi.probes={}
  const hostile={...local,slug:'<img src=x onerror=1>',name:'<script>alert(1)</script>'}
  const html=connCardHtml(hostile)
  assert.doesNotMatch(html,/<script>|<img/)
  assert.match(html,/&lt;script&gt;/)
  assert.doesNotMatch(html,/token|password|secret/i)
})

const catalog={categories:['mail','dev','life'],services:[
 {slug:'gmail',name:'Gmail',nameZh:'谷歌邮箱',category:'mail',auth:'form',summary:'Mail',summaryZh:'邮件'},
 {slug:'github',name:'GitHub',nameZh:'',category:'dev',auth:'login',summary:'Code',summaryZh:'代码'}
],connectors:[{slug:'web-search',name:'Web search',category:'builtin',transport:'builtin',summary:'s'},{...local,summary:'s'}]}
const row={name:'cx-github',title:'GitHub',titleZh:'',service:'github',category:'dev',enabled:true,status:'connected',toolCount:3}
const reset=()=>{connUi.catalog=catalog;connUi.servers=[];connUi.probes={};connUi.q='';connUi.cat='';capsUi.card=null}
const groupsOf=html=>Object.fromEntries([...html.matchAll(/data-conn-group="([a-z]+)">(.*?)<\/section>/gs)].map(m=>[m[1],m[2]]))

test('已接入的在最前且不再重复出现在目录里；其余按类别排，自带能力压成一小块',()=>{
 setLangValue('en');reset()
 assert.deepEqual(Object.keys(groupsOf(connPanelHtml())),['mail','dev','life','builtin'])
 connUi.servers=[row]
 const g=groupsOf(connPanelHtml())
 assert.deepEqual(Object.keys(g),['mine','mail','life','builtin'])
 assert.match(g.mine,/3 tools/);assert.doesNotMatch(g.builtin,/cn-card/)
 connUi.cat='mail';assert.deepEqual(Object.keys(groupsOf(connPanelHtml())),['mail']);reset()
})
test('中英文都能搜到；目录里没有的交给助手去接',()=>{
 setLangValue('en');reset()
 connUi.q='谷歌';assert.match(connPanelHtml(),/Gmail/)
 connUi.q='<b>zzz';const none=connPanelHtml()
 assert.match(none,/data-conn="ask"/);assert.doesNotMatch(none,/<b>zzz/);assert.deepEqual(groupsOf(none),{});reset()
})
test('已接入的一项：出错时给重新连接，停用后给启用，外部文字一律转义',()=>{
 setLangValue('en')
 assert.match(connMineHtml(row),/data-conn="test"/)
 assert.match(connMineHtml({...row,status:'error'}),/data-conn="connect" data-slug="github"/)
 assert.match(connMineHtml({...row,enabled:false,status:'disabled'}),/data-conn="on"/)
 assert.doesNotMatch(connMineHtml({...row,title:'<img src=x>'}),/<img/)
})

const card={id:7,title:'Demo',titleZh:'演示',status:'open',auth:'form',transport:'http',target:'${HOST}',known:false,note:'',docs:'javascript:alert(1)',filled:['HOST'],
 fields:[{key:'HOST',label:'Address',labelZh:'地址',secret:false,help:'<b>x</b>'},{key:'API_KEY',label:'Key',labelZh:'密钥',secret:true,help:''}]}
test('私密表单：密钥用密码框，不回填真实值，陌生地址有提醒，危险链接不出现',()=>{
 setLangValue('en');const html=connectCardHtml(card)
 assert.match(html,/name="API_KEY" type="password" autocomplete="new-password"/)
 assert.match(html,/name="HOST" type="text"/);assert.doesNotMatch(html,/ value="/)
 assert.match(html,/not in the built-in list/);assert.doesNotMatch(html,/javascript:|<b>x/)
 assert.match(html,/Connect and continue/);assert.doesNotMatch(connectCardHtml(card,{chat:false}),/and continue/)
 assert.doesNotMatch(connectCardHtml({...card,known:true}),/not in the built-in list/)
 setLangValue('zh');assert.match(connectCardHtml(card),/地址/);assert.match(connectAddHtml(),/粘贴现成的配置/);setLangValue('en')
 assert.match(connectCardHtml({...card,status:'done',connected:true,tools:4}),/4 tools/);assert.match(connectCardHtml({gone:true}),/no longer exists/)
})
test('失败说人话：缺哪项、登录被拒、没见过的错误码都有着落',()=>{
 setLangValue('en')
 assert.match(connectErrorText({code:'connect_missing',field:'API_KEY'},card),/Fill in “Key”/)
 assert.match(connectErrorText({code:'oauth_denied'},card),/declined/)
 assert.match(connectErrorText({code:'weird',detail:'boom'},card),/weird.*boom/)
})
test('能登录的只要点登录，密钥收在下面；目录里免密钥的排前面，可以单独看',()=>{
 setLangValue('en');const q={...card,known:true,quick:'github',filled:[],docs:'https://x.test'},html=connectCardHtml(q)
 assert.match(html,/data-connect="signin"/);assert.match(html,/<details class="connect-more"><summary>Use a key instead/);assert.match(html,/data-connect-code role="status" hidden/)
 assert.match(connectCardHtml({...q,status:'busy',code:'AB12-CD34'}),/<code>AB12-CD34<\/code>/)
 reset();connUi.catalog={...catalog,services:[{slug:'aaa',name:'Aaa',category:'mail',auth:'form',summary:''},{slug:'bbb',name:'Bbb',category:'mail',auth:'login',summary:''}]}
 const all=groupsOf(connPanelHtml()).mail;assert.ok(all.indexOf('Bbb')<all.indexOf('Aaa'));assert.match(all,/Needs a mail authorization code/)
 connUi.cat='easy';const easy=connPanelHtml();assert.match(easy,/Bbb/);assert.doesNotMatch(easy,/Aaa/);reset()
})
