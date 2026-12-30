// 连接器目录：纯数据 + 校验，不碰数据库、网络或界面。
// 目录里的启动配置只是「写进 MCP 配置」用的模板；Pharness 从不自动下载或安装任何包，
// 真正执行是在用户点安装之后，由 MCP 客户端按配置启动本机已有的程序。
export const CONNECTOR_CATEGORIES=['builtin','docs','sheets','drive','chat','mail','calendar','tasks','code','search','design','life']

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
//   remote   走 HTTP/SSE 或 OAuth 的远程服务：Pharness 目前只支持 stdio，暂不能装
//   none     没有可用的官方接口，不提供安装
const B=(slug,name,summary)=>({slug,name,vendor:'pharness',category:'builtin',transport:'builtin',summary,verified:true})
const S=(slug,name,vendor,category,command,args,tokenEnv,summary,docs='')=>
  ({slug,name,vendor,category,transport:'stdio',command,args,tokenEnv,summary,docs,verified:false})
const R=(slug,name,vendor,category,summary,docs='')=>({slug,name,vendor,category,transport:'remote',login:Object.hasOwn(LOGIN_ENDPOINTS,slug),summary,docs,verified:false})
const N=(slug,name,vendor,category,summary)=>({slug,name,vendor,category,transport:'none',summary,docs:'',verified:false})

// 可以直接点击登录的官方 MCP 服务：地址由厂商公布，支持浏览器登录并自动登记本机，用户不需要地址或令牌。
export const LOGIN_ENDPOINTS=Object.freeze({
  notion:'https://mcp.notion.com/mcp',linear:'https://mcp.linear.app/mcp',figma:'https://mcp.figma.com/mcp',
  airtable:'https://mcp.airtable.com/mcp',jira:'https://mcp.atlassian.com/v1/mcp',confluence:'https://mcp.atlassian.com/v1/mcp'
})
export const CONNECTORS=[
  // —— 自带能力 ——
  B('web-search','Web search','Search Bing or Google and read the results. On by default for attended runs.'),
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
   summary:'Local voice companion exposed as an MCP server. Optional: needs the AgentVoice app installed and running on this machine.'},

  // —— 文档 ——
  R('tencent-docs','Tencent Docs','cn','docs','Tencent Docs open platform. Needs a remote connector with OAuth.'),
  R('feishu-docs','Feishu Docs','cn','docs','Feishu open platform documents. Needs a remote connector with OAuth.'),
  R('dingtalk-docs','DingTalk Docs','cn','docs','DingTalk open platform documents. Needs a remote connector.'),
  R('wecom-docs','WeCom Docs','cn','docs','WeCom documents and files. Needs a remote connector.'),
  R('wps','WPS Office','cn','docs','WPS cloud documents. Needs a remote connector.'),
  R('shimo','Shimo Docs','cn','docs','Shimo documents and sheets. Needs a remote connector.'),
  R('yuque','Yuque','cn','docs','Yuque knowledge base. Needs a remote connector with a token.'),
  R('notion','Notion','global','docs','Notion pages and databases.'),
  R('confluence','Confluence','global','docs','Confluence spaces and pages.'),
  R('google-docs','Google Docs','global','docs','Google Docs through the Drive API. Needs a remote connector with OAuth.'),
  R('m365','Microsoft 365','global','docs','Word and OneDrive through Microsoft Graph. Needs a remote connector with OAuth.'),

  // —— 表格 ——
  R('feishu-sheets','Feishu Sheets / Bitable','cn','sheets','Feishu spreadsheets and multidimensional tables. Needs a remote connector.'),
  R('tencent-sheets','Tencent Docs Sheets','cn','sheets','Tencent Docs spreadsheets. Needs a remote connector.'),
  R('google-sheets','Google Sheets','global','sheets','Google Sheets through the Sheets API. Needs a remote connector with OAuth.'),
  R('airtable','Airtable','global','sheets','Airtable bases and tables.'),
  R('excel','Excel Online','global','sheets','Excel workbooks through Microsoft Graph. Needs a remote connector with OAuth.'),

  // —— 网盘与文件 ——
  R('baidupan','Baidu Netdisk','cn','drive','Baidu Netdisk open platform. Needs a remote connector with OAuth.'),
  R('alipan','Alibaba Cloud Drive','cn','drive','Alibaba Cloud Drive open API. Needs a remote connector with OAuth.'),
  R('quark','Quark Drive','cn','drive','Quark drive. No documented public API for third-party apps yet.'),
  R('dropbox','Dropbox','global','drive','Dropbox files. Needs a remote connector with OAuth.'),
  R('google-drive','Google Drive','global','drive','Google Drive files. Needs a remote connector with OAuth.'),
  R('onedrive','OneDrive','global','drive','OneDrive files through Microsoft Graph. Needs a remote connector with OAuth.'),

  // —— 沟通 ——
  R('feishu-chat','Feishu Messenger','cn','chat','Feishu chats and messages. Needs a remote connector with OAuth.'),
  R('dingtalk-chat','DingTalk Messenger','cn','chat','DingTalk conversations. Needs a remote connector.'),
  R('wecom-chat','WeCom Messenger','cn','chat','WeCom conversations. Needs a remote connector.'),
  S('slack','Slack','global','chat','npx',['-y','@modelcontextprotocol/server-slack'],'SLACK_BOT_TOKEN','Slack channels and messages through a bot token. Package name not verified on this machine.'),
  R('discord','Discord','global','chat','Discord channels through a bot token. Needs a remote connector.'),
  R('teams','Microsoft Teams','global','chat','Teams channels through Microsoft Graph. Needs a remote connector with OAuth.'),
  R('telegram','Telegram','global','chat','Telegram chats through a bot token. Needs a remote connector.'),
  N('wechat','WeChat (personal)','cn','chat','No official interface for personal WeChat. Pharness will not connect to it.'),

  // —— 邮件 ——
  R('qq-mail','QQ Mail','cn','mail','QQ Mail over IMAP/SMTP or the open API. Needs a remote connector with an app password.'),
  R('mail-163','163 Mail','cn','mail','163 Mail over IMAP/SMTP. Needs a remote connector with an app password.'),
  R('gmail','Gmail','global','mail','Gmail through the Gmail API. Needs a remote connector with OAuth.'),
  R('outlook','Outlook','global','mail','Outlook mail through Microsoft Graph. Needs a remote connector with OAuth.'),

  // —— 日程 ——
  R('feishu-calendar','Feishu Calendar','cn','calendar','Feishu calendar events. Needs a remote connector with OAuth.'),
  R('google-calendar','Google Calendar','global','calendar','Google Calendar events. Needs a remote connector with OAuth.'),
  R('outlook-calendar','Outlook Calendar','global','calendar','Outlook calendar through Microsoft Graph. Needs a remote connector with OAuth.'),

  // —— 任务与项目 ——
  R('dida','Dida365','cn','tasks','Dida365 tasks. Needs a remote connector with an account token.'),
  R('teambition','Teambition','cn','tasks','Teambition projects. Needs a remote connector with OAuth.'),
  R('feishu-project','Feishu Project','cn','tasks','Feishu Project work items. Needs a remote connector.'),
  R('linear','Linear','global','tasks','Linear issues and projects.'),
  R('jira','Jira','global','tasks','Jira issues and projects.'),
  R('asana','Asana','global','tasks','Asana tasks. Needs a remote connector with a token.'),
  R('trello','Trello','global','tasks','Trello boards. Needs a remote connector with a token.'),

  // —— 代码 ——
  S('github','GitHub','global','code','npx',['-y','@modelcontextprotocol/server-github'],'GITHUB_PERSONAL_ACCESS_TOKEN','Repositories, issues and pull requests through a personal access token. Package name not verified on this machine.'),
  R('gitlab','GitLab','global','code','GitLab projects through the REST API. Needs a remote connector with a token.'),
  R('gitee','Gitee','cn','code','Gitee repositories through the open API. Needs a remote connector with a token.'),

  // —— 搜索与资料 ——
  R('wikipedia','Wikipedia','global','search','Wikipedia articles through the MediaWiki API. Needs a remote connector; no login required.'),
  R('arxiv','arXiv','global','search','arXiv papers. Needs a remote connector; no login required.'),
  N('zhihu','Zhihu','cn','search','Requires a signed-in browser session and has no open search API. Use the built-in browser instead.'),

  // —— 设计 ——
  R('figma','Figma','global','design','Figma designs and design context.'),
  R('mastergo','MasterGo','cn','design','MasterGo design files. Needs a remote connector with a token.'),
  R('jsdesign','JS Design','cn','design','JS Design files. Needs a remote connector with a token.'),

  // —— 生活 ——
  R('home-assistant','Home Assistant','global','life','Smart home entities through the Home Assistant API. Needs a remote connector with a long-lived token.'),
  R('spotify','Spotify','global','life','Playback and playlists. Needs a remote connector with OAuth.'),
  R('apple-health','Apple Health','global','life','Health data export from an iPhone. Needs a mobile client that shares the export; not available on desktop.'),
  N('meituan','Meituan','cn','life','No open interface for personal accounts.'),
  N('dianping','Dianping','cn','life','No open interface for personal accounts.'),
  N('railway-12306','12306','cn','life','No official interface for personal ticket queries.'),
  N('taobao','Taobao','cn','life','No open interface for personal accounts.'),
  N('jd','JD.com','cn','life','No open interface for personal accounts.'),
  N('douyin','Douyin','cn','life','No open interface for personal accounts.')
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
