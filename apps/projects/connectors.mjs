// 自带能力与本机自装程序的目录：纯数据 + 校验。外部服务在 connector-catalog.mjs。
// 目录里的启动配置只是「写进 MCP 配置」用的模板；Pharness 从不自动下载或安装任何包，
// 真正执行是在用户点安装之后，由 MCP 客户端按配置启动本机已有的程序。
export const CONNECTOR_CATEGORIES=['builtin','life']

// 只允许这些启动器：连接器不能变成任意命令的执行入口。
export const LAUNCHERS=['npx','node','uvx','uv','python','python3','deno','bunx']

export const SLUG_RE=/^[a-z0-9][a-z0-9_-]{0,28}$/
export const TOKEN_ENV_RE=/^[A-Z][A-Z0-9_]{2,63}$/
export const CONNECTOR_NAME_PREFIX='cx-'

// 本机可选连接器：只允许目录里点名的 slug 使用这些启动器，不扩大通用白名单。
export const LOCAL_COMMANDS={agentvoice:['av.cmd','av']}

// transport:
//   builtin  Pharness 自带，无需安装
//   stdio    本机 MCP 程序：点安装只写配置，启用后才会启动本机已有的程序
const B=(slug,name,summary)=>({slug,name,vendor:'pharness',category:'builtin',transport:'builtin',summary,verified:true})
export const CONNECTORS=[
  // —— 自带能力 ——
  B('web-search','Web search','Search the live web from several sources at once and read the results. On by default for attended runs.'),
  B('open-page','Open page','Open a public page, follow its links and record sources. Read-only.'),
  B('files','Files in the selected folder','Read, search and stage edits; writes need the full diff and one click.'),
  B('shell','Command execution','Run approved commands in the selected folder. Off by default; asks first.'),
  B('memory','Shared memory','Markdown notes under the app data folder, shared with the desktop app.'),
  B('skills','Skills','List and read SKILL.md documentation. Scripts are never executed.'),
  B('group-chat','Group chat','Several models and local assistants talk in one project conversation.'),

  // —— 本机可选 ——
  // 只写配置、只连本机：需要用户自己装好并运行对应程序，Pharness 不下载、不安装、不代为启动。
  {slug:'agentvoice',name:'AgentVoice',vendor:'local',category:'life',transport:'stdio',local:true,
   command:'av.cmd',args:['mcp'],tokenEnv:'',docs:'',verified:false,
   summary:'Local voice companion exposed as an MCP server. Optional: needs the AgentVoice app installed and running on this machine.'}
]

export function connectorBySlug(slug){
  const s=String(slug??'').trim()
  return CONNECTORS.find(c=>c.slug===s)??null
}

// 安装请求的严格校验：只接受目录里存在的 stdio 连接器，启动器必须在白名单内。
export function installPlan(entry,{token}={}){
  if(!entry)throw Error('未知的连接器')
  if(entry.transport!=='stdio')throw Error('这个连接器现在还不能安装：'+entry.transport)
  // 本机可选连接器只在目录点名的范围内放宽启动器；其它条目仍然只能用通用白名单。
  const local=entry.local===true?LOCAL_COMMANDS[entry.slug]:null
  if(!LAUNCHERS.includes(entry.command)&&!(local&&local.includes(entry.command)))throw Error('启动器不在允许的名单里')
  if(!Array.isArray(entry.args)||!entry.args.length||entry.args.length>32)throw Error('启动参数不合法')
  if(entry.args.some(a=>typeof a!=='string'||!a.length||a.length>2000||/[\u0000-\u001f]/.test(a)))throw Error('启动参数不合法')
  // 本机连接器可以不要密钥；其余条目必须给出合法的密钥变量名。
  const noToken=entry.local===true&&!entry.tokenEnv
  if(!noToken&&!TOKEN_ENV_RE.test(String(entry.tokenEnv??'')))throw Error('密钥变量名不合法')
  const secret=String(token??'')
  if(secret.length>4000||/[\u0000-\u001f]/.test(secret))throw Error('密钥不合法')
  return {name:CONNECTOR_NAME_PREFIX+entry.slug,command:entry.command,args:[...entry.args],env:secret?{[entry.tokenEnv]:secret}:{}}
}

export function connectorName(slug){return CONNECTOR_NAME_PREFIX+String(slug??'').trim()}

export function normalizeSlug(slug){
  const s=String(slug??'').trim()
  if(!SLUG_RE.test(s))throw Error('连接器名称不合法')
  return s
}
