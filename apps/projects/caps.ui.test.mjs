import {test} from 'node:test'
import assert from 'node:assert/strict'
import {capsMcpHtml,capsSkillsHtml,capsTabsHtml,capsUi,CAPS_SKILL_COLS,CAPS_TABS} from './public/app.js'
import {setLangValue} from './public/i18n.js'

const skill=(name,extra={})=>({name,description:name+' desc',source:'/skills/'+name,estimatedTokens:120,stale:false,daysUnused:1,...extra})

test('能力中心是一个三标签的 tablist，选中态如实标记',()=>{
  setLangValue('en')
  capsUi.tab='connectors'
  const html=capsTabsHtml()
  assert.match(html,/role="tablist"/)
  for(const id of CAPS_TABS)assert.match(html,new RegExp('data-caps-tab="'+id+'"'))
  assert.match(html,/data-caps-tab="connectors" aria-selected="true" tabindex="0"/)
  assert.match(html,/data-caps-tab="skills" aria-selected="false" tabindex="-1"/)
  capsUi.tab='mcp'
  assert.match(capsTabsHtml(),/data-caps-tab="mcp" aria-selected="true"/)
  capsUi.tab='connectors'
})

test('Skill 看板是三列，卡片可拖拽也有按钮等价操作',()=>{
  setLangValue('en')
  capsUi.skills={active:[skill('alpha')],staged:[skill('beta')],discarded:[skill('gamma')],stale:[],idleDays:20,estimatedActiveTokens:120}
  const html=capsSkillsHtml()
  for(const col of CAPS_SKILL_COLS)assert.match(html,new RegExp('data-caps-drop="'+col+'"'))
  assert.match(html,/draggable="true"[^>]*data-skill="alpha"[^>]*data-state="active"/)
  // 最左列只有右移，最右列只有左移。
  assert.match(html,/data-skill-move="right" data-skill="alpha"/)
  assert.doesNotMatch(html,/data-skill-move="left" data-skill="alpha"/)
  assert.match(html,/data-skill-move="left" data-skill="gamma"/)
  assert.doesNotMatch(html,/data-skill-move="right" data-skill="gamma"/)
  assert.match(html,/data-skill-preview="alpha"/)
  assert.match(html,/>Set aside<\/button>/);assert.match(html,/>Enable<\/button>/);assert.match(html,/>Restore<\/button>/)
  assert.equal(/data-skill-snooze=/.test(html),false,'没到提醒的时候不摆推迟按钮')
  // 没有闲置技能就不出现横幅。
  assert.equal(/data-caps-stale/.test(html),false)
})

test('闲置提醒只提示并提供暂存或推迟，不替用户改变状态',()=>{
  setLangValue('en')
  capsUi.skills={active:[skill('old',{stale:true,daysUnused:31})],staged:[],discarded:[],stale:[skill('old',{stale:true,daysUnused:31})],idleDays:20,estimatedActiveTokens:100}
  const html=capsSkillsHtml()
  assert.match(html,/data-caps-stale="1"/)
  assert.match(html,/role="status"/)
  assert.match(html,/data-skill-move="right" data-skill="old"/)
  assert.match(html,/data-skill-snooze="old"/)
  assert.match(html,/31 days unused/)
  // 卡片本身仍留在启用列，提醒不自动移动它。
  assert.match(html,/data-skill="old"[^>]*data-state="active"/)
})

test('Skill 与 MCP 里的外部文本全部按文本渲染',()=>{
  setLangValue('en')
  capsUi.skills={active:[skill('<img src=x onerror=alert(1)>')],staged:[],discarded:[],stale:[],idleDays:20}
  const s=capsSkillsHtml()
  assert.equal(/<img src=x/.test(s),false,'技能名不能变成标签')
  assert.match(s,/&lt;img src=x onerror=alert\(1\)&gt;/)
  capsUi.mcp=[{name:'<b>x</b>',transport:'stdio',enabled:true,configured:true,status:'error',authKind:'none',toolCount:null,hint:'<script>1</script>'}]
  const m=capsMcpHtml()
  assert.equal(/<b>x<\/b>/.test(m),false)
  assert.equal(/<script>1<\/script>/.test(m),false)
  assert.match(m,/&lt;script&gt;1&lt;\/script&gt;/)
})

test('MCP 表只显示真实事实：状态、认证方式、工具数与操作',()=>{
  setLangValue('en')
  capsUi.mcp=[
   {name:'local',transport:'stdio',enabled:true,configured:true,status:'untested',authKind:'none',toolCount:null,hint:''},
   {name:'cx-remote',transport:'streamable-http',enabled:false,configured:true,status:'disabled',authKind:'bearer',toolCount:3,hint:''},
   {name:'broken',transport:'stdio',enabled:true,configured:true,status:'error',authKind:'env',toolCount:null,hint:'mcp_timeout'},
  ]
  const html=capsMcpHtml()
  assert.match(html,/<table class="caps-table">/)
  assert.match(html,/data-mcp="local"/)
  assert.match(html,/Not tested/)
  assert.match(html,/Remote \(https\)/)
  assert.match(html,/Disabled/)
  assert.match(html,/mcp_timeout/)
  // 只有出错行才给出错误码；未测试行不重复显示状态名。
  assert.equal(/untested<\/small>/.test(html),false)
  assert.equal(/<small class="caps-hint">error<\/small>/.test(html),false,'状态名不重复成错误码')
  assert.match(html,/data-mcp-act="disconnect" data-mcp="cx-remote"/)
  assert.match(html,/data-mcp-act="toggle" data-mcp="cx-remote"/)
  // 从未连接过的服务器不给工具数结论。
  assert.match(html,/<td>—<\/td>/)
  // 表里只显示“用什么方式认证”，不显示任何凭据内容。
  assert.match(html,/<td>Token<\/td>/)
  assert.equal(/Bearer |eyJ[A-Za-z0-9]|tok-|sk-/.test(html),false)
  capsUi.mcp=[]
  assert.match(capsMcpHtml(),/No MCP servers connected/)
  // 空着的时候也有两个添加入口：说一句，或粘贴现成配置。
  assert.match(capsMcpHtml(),/id="connect-ask"/)
  assert.match(capsMcpHtml(),/id="connect-paste"/)
})
