// 可以直接接入的外部服务目录：纯数据。地址都来自厂商自己的文档。
// auth：login 浏览器登录，什么都不用填；client 浏览器登录，但要先在厂商后台登记自己的客户端；
//       form 填密钥；none 不需要账号。checked 是最近一次核对地址确实应答的日期，不代表用真实账号试过。
import {normalizeProposal} from './connect-request.mjs'
import {CONNECTOR_NAME_PREFIX} from './connectors.mjs'

const CHECKED='2026-12-30'
const F=(key,label,labelZh,help,helpZh,extra={})=>({key,label,labelZh,help,helpZh,...extra})
const base=(slug,name,nameZh,vendor,category,summary,summaryZh)=>({slug,name,nameZh:nameZh||name,vendor,category,summary,summaryZh,checked:CHECKED})
const login=(...a)=>url=>({...base(...a),auth:'login',transport:'http',url})
const open=(...a)=>url=>({...base(...a),auth:'none',transport:'http',url})
const token=(...a)=>(url,fields,headers={Authorization:'Bearer ${'+fields[0].key+'}'},docs='')=>({...base(...a),auth:'form',transport:'http',url,fields,headers,docs})
const local=(...a)=>(command,args,fields=[],env={},docs='')=>({...base(...a),auth:fields.length?'form':'none',transport:'stdio',command,args,fields,env,docs})
/** 邮箱都走随包自带的服务：只能读和存草稿，发送由用户自己点。 */
const mail=(slug,name,nameZh,vendor,provider,docs,help,helpZh)=>({...base(slug,name,nameZh,vendor,'mail','Search and read mail and save drafts. Sending stays with you.','搜索、阅读邮件并存草稿；发送由你自己点。'),
 auth:'form',transport:'stdio',command:'pharness:mail',args:[],docs,env:{MAIL_ADDRESS:'${MAIL_ADDRESS}',MAIL_PASSWORD:'${MAIL_PASSWORD}',...(provider?{MAIL_PROVIDER:provider}:{MAIL_IMAP_HOST:'${MAIL_IMAP_HOST}',MAIL_IMAP_PORT:'${MAIL_IMAP_PORT}'})},
 fields:[F('MAIL_ADDRESS','Email address','邮箱地址','','',{secret:false}),F('MAIL_PASSWORD','App password','应用专用密码 / 授权码',help,helpZh),
  ...(provider?[]:[F('MAIL_IMAP_HOST','IMAP server','IMAP 服务器','For example imap.example.com','例如 imap.example.com',{secret:false}),F('MAIL_IMAP_PORT','Port','端口','Leave empty for 993','不填就用 993',{secret:false,optional:true})])]})
/** 有现成的登录办法时不用填密钥；密钥那一栏留着，想限制权限的人还能用。 */
const quick=kind=>service=>({...service,quick:kind})
/** 同样随包自带的小服务：官方只给了接口、没有现成服务的几家。 */
const own=(...a)=>(provider,fields,docs)=>local(...a)('pharness:service',[provider],fields,Object.fromEntries(fields.map(f=>[f.key,'${'+f.key+'}'])),docs)
const GOOGLE_HELP='In Google Cloud console: enable the matching API, then APIs & Services > Credentials > Create OAuth client ID > Desktop app.'
const GOOGLE_HELP_ZH='在 Google Cloud 控制台启用对应的 API，再到「API 和服务 → 凭据 → 创建 OAuth 客户端 ID → 桌面应用」。'
const G='https://www.googleapis.com/auth/'
const GD='https://developers.google.com/workspace/guides/configure-mcp-servers'
const google=(slug,name,nameZh,category,summary,summaryZh,url,scopes,docs)=>({...base(slug,name,nameZh,'global',category,summary,summaryZh),auth:'client',transport:'http',url,scopes,extra:{access_type:'offline',prompt:'consent'},docs,
 fields:[F('CLIENT_ID','OAuth client ID','OAuth 客户端 ID',GOOGLE_HELP,GOOGLE_HELP_ZH,{secret:false}),F('CLIENT_SECRET','Client secret','客户端密钥','Shown next to the client ID.','和客户端 ID 在同一个页面。')]})

/** 界面与查找用的分类，顺序就是显示顺序。 */
export const SERVICE_CATEGORIES=Object.freeze(['mail','google','docs','work','dev','cloud','data','design','web','ai','business','life'])
export const SERVICES=Object.freeze([
 // —— 邮箱 ——
 mail('gmail','Gmail','谷歌邮箱','global','gmail','https://support.google.com/mail/answer/185833','Google Account > Security > 2-Step Verification > App passwords. Your normal password does not work.','Google 账号 → 安全性 → 两步验证 → 应用专用密码，生成 16 位密码填这里；平时的登录密码不行。'),
 mail('qq-mail','QQ Mail','QQ 邮箱','cn','qq','https://service.mail.qq.com/','QQ Mail settings > Account > turn on IMAP, then generate an authorization code.','QQ 邮箱网页版 → 设置 → 账号 → 开启 IMAP 服务 → 生成授权码。'),
 mail('mail-163','NetEase 163 Mail','网易 163 邮箱','cn','163','https://help.mail.163.com/','Mail settings > POP3/SMTP/IMAP > turn on IMAP, then create an authorization password.','163 邮箱网页版 → 设置 → POP3/SMTP/IMAP → 开启 IMAP → 新增授权密码。'),
 mail('mail-126','NetEase 126 Mail','网易 126 邮箱','cn','126','https://help.mail.163.com/','Mail settings > POP3/SMTP/IMAP > turn on IMAP, then create an authorization password.','126 邮箱网页版 → 设置 → POP3/SMTP/IMAP → 开启 IMAP → 新增授权密码。'),
 mail('exmail','Tencent Exmail','腾讯企业邮箱','cn','exmail','https://exmail.qq.com/','Turn on IMAP in the mailbox settings and use the client password shown there.','企业邮箱网页版 → 设置 → 客户端设置，开启 IMAP 并使用那里给出的客户端专用密码。'),
 mail('alimail','Alibaba Mail','阿里企业邮箱','cn','alimail','https://qiye.aliyun.com/','Turn on IMAP in the mailbox settings. Create a client password if your company requires one.','阿里企业邮箱网页版 → 设置里开启 IMAP；公司要求时使用第三方客户端安全密码。'),
 mail('icloud-mail','iCloud Mail','iCloud 邮箱','global','icloud','https://support.apple.com/102654','Create an app-specific password at account.apple.com > Sign-In and Security.','account.apple.com → 登录与安全 → App 专用密码。'),
 mail('yahoo-mail','Yahoo Mail','雅虎邮箱','global','yahoo','https://help.yahoo.com/kb/SLN15241.html','Yahoo account security > Generate app password.','雅虎账号安全 → 生成应用密码。'),
 login('fastmail','Fastmail','','global','mail','Search and read mail, calendars and contacts.','搜索和阅读邮件、日历与联系人。')('https://api.fastmail.com/mcp'),
 mail('imap-mail','Other mailbox (IMAP)','其他邮箱（IMAP）','global','','','Most providers want an app password or authorization code here, not your login password.','多数服务商要填应用专用密码或授权码，不是登录密码。'),

 // —— Google：先在自己的 Google Cloud 项目里登记一个桌面客户端，填一次，几项服务共用 ——
 google('google-mail','Gmail (Google sign-in)','谷歌邮箱（登录方式）','google','Search mail, manage labels and write drafts with your Google account.','用 Google 账号登录，搜索邮件、管理标签、写草稿。','https://gmailmcp.googleapis.com/mcp/v1',[G+'gmail.readonly',G+'gmail.compose'],GD),
 google('google-calendar','Google Calendar','谷歌日历','google','Read events, find free time and create events.','查看日程、找空闲时间、创建日程。','https://calendarmcp.googleapis.com/mcp/v1',[G+'calendar.calendarlist.readonly',G+'calendar.events.freebusy',G+'calendar.events'],GD),
 google('google-drive','Google Drive','谷歌云端硬盘','google','Find, read and create files.','查找、读取和新建文件。','https://drivemcp.googleapis.com/mcp/v1',[G+'drive.readonly',G+'drive.file'],GD),
 google('google-docs','Google Docs','谷歌文档','google','Read and edit documents.','读取和编辑文档。','https://docsmcp.googleapis.com/mcp/v1',[G+'drive.readonly',G+'drive.file',G+'documents'],GD),
 google('google-sheets','Google Sheets','谷歌表格','google','Read and edit spreadsheets.','读取和编辑表格。','https://sheetsmcp.googleapis.com/mcp/v1',[G+'drive.readonly',G+'drive.file',G+'spreadsheets'],GD),
 google('google-slides','Google Slides','谷歌幻灯片','google','Read and edit presentations.','读取和编辑幻灯片。','https://slidesmcp.googleapis.com/mcp/v1',[G+'drive.readonly',G+'drive.file',G+'presentations'],GD),
 google('google-tasks','Google Tasks','谷歌任务','google','Read and manage task lists.','查看和管理任务清单。','https://tasksmcp.googleapis.com/mcp/v1',[G+'tasks'],GD),
 google('google-chat','Google Chat','谷歌聊天','google','Read spaces and send messages. Needs a Google Workspace account.','查看聊天室、发送消息；需要 Google Workspace 账号。','https://chatmcp.googleapis.com/mcp/v1',[G+'chat.spaces.readonly',G+'chat.memberships.readonly',G+'chat.messages.readonly',G+'chat.messages.create'],GD),
 google('google-contacts','Google Contacts','谷歌通讯录','google','Look up people in your contacts and directory.','查找联系人和组织通讯录。','https://people.googleapis.com/mcp/v1',[G+'directory.readonly',G+'userinfo.profile',G+'contacts.readonly'],GD),
 google('google-bigquery','BigQuery','','data','Explore datasets and run queries. Queries may be billed by Google.','浏览数据集、运行查询；查询可能产生 Google 费用。','https://bigquery.googleapis.com/mcp',[G+'bigquery'],'https://docs.cloud.google.com/bigquery/docs/use-bigquery-mcp'),

 // —— 文档与笔记 ——
 login('notion','Notion','','global','docs','Search, read and write pages and databases.','搜索、读写页面和数据库。')('https://mcp.notion.com/mcp'),
 login('feishu','Feishu','飞书','cn','docs','Documents, chats, calendar and tables in Feishu.','飞书里的文档、消息、日历和多维表格。')('https://mcp.feishu.cn/mcp'),
 login('tencent-docs','Tencent Docs','腾讯文档','cn','docs','Documents, sheets and slides.','文档、表格和幻灯片。')('https://docs.qq.com/openapi/mcp'),
 local('yuque','Yuque','语雀','cn','docs','Read and write knowledge bases.','读写语雀知识库。')('npx',['-y','yuque-mcp'],[F('YUQUE_TOKEN','Access token','访问令牌','Yuque > Settings > Tokens. Yuque may require a paid plan.','语雀 → 账户设置 → Token；语雀可能要求会员。')],{},'https://www.yuque.com/settings/tokens'),
 login('flomo','flomo','flomo 浮墨笔记','cn','docs','Search and save notes.','搜索和记录笔记。')('https://flomoapp.com/mcp'),
 login('confluence','Confluence','','global','docs','Search, read and write spaces and pages.','搜索、读写空间和页面。')('https://mcp.atlassian.com/v1/mcp'),
 login('coda','Coda','','global','docs','Read and edit docs and tables.','读取和编辑文档与表格。')('https://coda.io/apis/mcp'),
 login('evernote','Evernote','','global','docs','Search and manage notes.','搜索和管理笔记。')('https://mcp.evernote.com/mcp'),
 login('mem','Mem','','global','docs','Search and save notes.','搜索和记录笔记。')('https://mcp.mem.ai/mcp'),
 login('readwise','Readwise','','global','docs','Highlights and saved articles.','划线、摘录与稍后读。')('https://mcp2.readwise.io/mcp'),
 login('raindrop','Raindrop.io','','global','docs','Search and organize bookmarks.','搜索和整理书签。')('https://api.raindrop.io/rest/v2/ai/mcp'),
 own('openviking','OpenViking (this computer)','OpenViking（本机）','cn','docs','Long-term memory and documents from OpenViking running on this computer.','使用本机 OpenViking 里的长期记忆和资料。')('openviking',[F('OPENVIKING_KEY','User key','用户密钥','Start OpenViking first. Leave empty if it runs in dev mode.','先启动 OpenViking；开发模式下不用填。',{optional:true})],'https://github.com/volcengine/OpenViking'),
 login('dropbox','Dropbox','','global','docs','Find, read and share files.','查找、读取和分享文件。')('https://mcp.dropbox.com/mcp'),
 login('gamma','Gamma','','global','docs','Generate presentations and pages.','生成演示文稿和网页。')('https://mcp.gamma.app/mcp'),
 login('granola','Granola','','global','docs','Search meeting notes.','搜索会议笔记。')('https://mcp.granola.ai/mcp'),
 login('fireflies','Fireflies','','global','docs','Search meeting transcripts.','搜索会议记录。')('https://api.fireflies.ai/mcp'),

 // —— 协作与任务 ——
 login('dida','Dida365','滴答清单','cn','work','Read and manage tasks.','查看和管理任务。')('https://mcp.dida365.com'),
 login('ticktick','TickTick','','global','work','Read and manage tasks.','查看和管理任务。')('https://mcp.ticktick.com'),
 local('dingtalk','DingTalk','钉钉','cn','work','Contacts, calendar and to-dos through your own DingTalk app.','通过你自己的钉钉应用使用通讯录、日程和待办。')('npx',['-y','dingtalk-mcp@latest'],[F('DINGTALK_CLIENT_ID','Client ID','Client ID','DingTalk developer console > your internal app > Credentials.','钉钉开放平台 → 企业内部应用 → 凭证与基础信息。',{secret:false}),F('DINGTALK_CLIENT_SECRET','Client secret','Client Secret','On the same page.','在同一个页面。')],{DINGTALK_Client_ID:'${DINGTALK_CLIENT_ID}',DINGTALK_Client_Secret:'${DINGTALK_CLIENT_SECRET}',ACTIVE_PROFILES:'dingtalk-contacts,dingtalk-calendar'},'https://github.com/open-dingtalk/dingtalk-mcp'),
 own('dingtalk-bot','DingTalk group robot','钉钉群机器人','cn','work','Send notifications to a DingTalk group. It cannot read the chat.','往钉钉群里发通知，不能读取聊天。')('dingtalk-bot',[F('DINGTALK_TOKEN','access_token','access_token','Group settings > Robots > Custom. Copy the part after access_token= in the webhook address.','钉钉群设置 → 机器人 → 自定义，复制 Webhook 地址里 access_token= 后面那一段。'),F('DINGTALK_SECRET','Signing secret','加签密钥','Turn on signing in the robot\'s security settings; it starts with SEC.','机器人安全设置里勾选“加签”，以 SEC 开头。')],'https://open.dingtalk.com/document/orgapp/custom-robot-access'),
 own('wecom','WeCom group robot','企业微信群机器人','cn','work','Send notifications to a WeCom group. It cannot read the chat.','往企业微信群里发通知，不能读取聊天。')('wecom-bot',[F('WECOM_KEY','Robot key','机器人 key','Group settings > Group robot. Copy the part after key= in the webhook address.','企业微信群设置 → 群机器人，复制 Webhook 地址里 key= 后面那一段。')],'https://developer.work.weixin.qq.com/document/path/91770'),
 token('slack','Slack','','global','work','Search channels, read threads and send messages.','搜索频道、阅读讨论、发送消息。')('https://mcp.slack.com/mcp',[F('SLACK_USER_TOKEN','User token','用户令牌','Your own Slack app > OAuth & Permissions > User OAuth Token (starts with xoxp-).','自己的 Slack 应用 → OAuth & Permissions → User OAuth Token，以 xoxp- 开头。')],undefined,'https://docs.slack.dev/ai/slack-mcp-server/'),
 login('linear','Linear','','global','work','Issues, projects and cycles.','事项、项目和迭代。')('https://mcp.linear.app/mcp'),
 login('jira','Jira','','global','work','Search, read and update issues.','搜索、查看和更新事项。')('https://mcp.atlassian.com/v1/mcp'),
 login('todoist','Todoist','','global','work','Read and manage tasks.','查看和管理任务。')('https://ai.todoist.net/mcp'),
 login('clickup','ClickUp','','global','work','Tasks, docs and time tracking.','任务、文档和工时。')('https://mcp.clickup.com/mcp'),
 login('monday','monday.com','','global','work','Boards and items.','看板和条目。')('https://mcp.monday.com/mcp'),
 login('basecamp','Basecamp','','global','work','Projects, messages and to-dos.','项目、消息和待办。')('https://mcp.basecamp.com/mcp'),
 login('plane','Plane','','global','work','Issues and projects.','事项和项目。')('https://mcp.plane.so/http/mcp'),
 login('airtable','Airtable','','global','work','Read and edit bases and records.','读取和编辑数据表。')('https://mcp.airtable.com/mcp'),
 login('calendly','Calendly','','global','work','Meeting types and bookings.','预约类型和预约记录。')('https://mcp.calendly.com'),
 login('cal-com','Cal.com','','global','work','Schedules and bookings.','日程安排和预约。')('https://mcp.cal.com/mcp'),
 login('zapier','Zapier','','global','work','Run actions in the apps you added to Zapier.','调用你在 Zapier 里接好的应用。')('https://mcp.zapier.com/api/mcp/mcp'),
 login('make','Make','','global','work','Run your automation scenarios.','运行你的自动化流程。')('https://mcp.make.com'),
 local('microsoft-365','Microsoft 365 (Work IQ)','Microsoft 365（工作账号）','global','work','Ask about work mail, meetings, files and Teams. Your administrator must approve it first.','查询工作邮件、会议、文件和 Teams；需要管理员先批准。')('npx',['-y','@microsoft/workiq','mcp'],[],{},'https://github.com/microsoft/work-iq'),

 // —— 代码与开发 ——
 quick('github')(token('github','GitHub','','global','dev','Repositories, issues, pull requests and actions.','仓库、问题、合并请求和自动化。')('https://api.githubcopilot.com/mcp/',[F('GITHUB_TOKEN','Personal access token','个人访问令牌','GitHub > Settings > Developer settings > Fine-grained tokens. Grant only the repositories you need.','GitHub → Settings → Developer settings → Fine-grained tokens，只勾选需要的仓库。')],undefined,'https://github.com/settings/personal-access-tokens')),
 token('gitee','Gitee','码云 Gitee','cn','dev','Repositories, issues and pull requests.','仓库、任务和合并请求。')('https://api.gitee.com/mcp',[F('GITEE_TOKEN','Personal access token','私人令牌','Gitee > Settings > Personal access tokens.','Gitee → 设置 → 私人令牌。')],undefined,'https://gitee.com/profile/personal_access_tokens'),
 login('gitlab','GitLab','','global','dev','Projects, issues and merge requests on GitLab.com.','GitLab.com 上的项目、问题和合并请求。')('https://gitlab.com/api/v4/mcp'),
 login('sentry','Sentry','','global','dev','Errors, issues and traces.','错误、问题和链路。')('https://mcp.sentry.dev/mcp'),
 login('postman','Postman','','global','dev','Collections and APIs.','接口集合与 API。')('https://mcp.postman.com/minimal'),
 login('buildkite','Buildkite','','global','dev','Pipelines and builds.','流水线和构建。')('https://mcp.buildkite.com/mcp'),
 login('semgrep','Semgrep','','global','dev','Scan code for security issues.','扫描代码安全问题。')('https://mcp.semgrep.ai/mcp'),
 login('launchdarkly','LaunchDarkly','','global','dev','Feature flags.','功能开关。')('https://mcp.launchdarkly.com/mcp'),
 login('statsig','Statsig','','global','dev','Experiments and feature gates.','实验和功能开关。')('https://api.statsig.com/v1/mcp'),
 login('shortcut','Shortcut','','global','dev','Stories and iterations.','需求和迭代。')('https://mcp.shortcut.com/mcp'),
 local('playwright','Playwright browser','Playwright 浏览器','global','dev','Drive a separate browser to test pages.','控制一个独立的浏览器来测试网页。')('npx',['-y','@playwright/mcp@latest'],[],{},'https://github.com/microsoft/playwright-mcp'),
 local('chrome-devtools','Chrome DevTools','Chrome 开发者工具','global','dev','Inspect pages, network and performance.','检查页面、网络请求和性能。')('npx',['-y','chrome-devtools-mcp@latest'],[],{},'https://github.com/ChromeDevTools/chrome-devtools-mcp'),
 open('context7','Context7','','global','dev','Current documentation for code libraries.','查询各种代码库的最新文档。')('https://mcp.context7.com/mcp'),
 open('deepwiki','DeepWiki','','global','dev','Read explanations of public GitHub repositories.','阅读公开 GitHub 仓库的讲解。')('https://mcp.deepwiki.com/mcp'),
 open('microsoft-learn','Microsoft Learn','微软技术文档','global','dev','Search official Microsoft documentation.','搜索微软官方技术文档。')('https://learn.microsoft.com/api/mcp'),
 open('aws-knowledge','AWS Knowledge','AWS 文档','global','dev','Search official AWS documentation.','搜索 AWS 官方文档。')('https://knowledge-mcp.global.api.aws'),

 // —— 云与部署 ——
 login('cloudflare','Cloudflare','','global','cloud','Manage Workers, DNS and other Cloudflare services.','管理 Workers、域名解析等 Cloudflare 服务。')('https://mcp.cloudflare.com/mcp'),
 login('vercel','Vercel','','global','cloud','Projects, deployments and logs.','项目、部署和日志。')('https://mcp.vercel.com'),
 login('netlify','Netlify','','global','cloud','Sites and deployments.','站点和部署。')('https://netlify-mcp.netlify.app/mcp'),
 login('railway','Railway','','global','cloud','Projects, services and deployments.','项目、服务和部署。')('https://mcp.railway.com'),
 login('digitalocean','DigitalOcean','','global','cloud','Apps, droplets and databases.','应用、云主机和数据库。')('https://mcp.digitalocean.com/mcp'),
 token('render','Render','','global','cloud','Services, deployments and logs.','服务、部署和日志。')('https://mcp.render.com/mcp',[F('RENDER_API_KEY','API key','API 密钥','Render dashboard > Account Settings > API Keys.','Render 控制台 → Account Settings → API Keys。')],undefined,'https://render.com/docs/mcp-server'),
 local('aliyun','Alibaba Cloud','阿里云','cn','cloud','Manage ECS, networks and monitoring. Use a limited RAM key.','管理云服务器、网络和监控；请用权限受限的 RAM 密钥。')('uvx',['alibaba-cloud-ops-mcp-server@latest'],[F('ALIBABA_CLOUD_ACCESS_KEY_ID','AccessKey ID','AccessKey ID','Create a RAM user with only the permissions you need.','在 RAM 控制台新建用户，只给需要的权限。'),F('ALIBABA_CLOUD_ACCESS_KEY_SECRET','AccessKey secret','AccessKey Secret','Shown once when the key is created.','创建密钥时只显示一次。')],{},'https://ram.console.aliyun.com/'),
 local('tencent-cos','Tencent Cloud COS','腾讯云对象存储','cn','cloud','Upload, find and process files in a bucket.','上传、查找和处理存储桶里的文件。')('npx',['-y','cos-mcp','--Region=${COS_REGION}','--Bucket=${COS_BUCKET}','--SecretId=${COS_SECRET_ID}','--SecretKey=${COS_SECRET_KEY}'],[F('COS_REGION','Region','地域','For example ap-guangzhou.','例如 ap-guangzhou。',{secret:false}),F('COS_BUCKET','Bucket','存储桶','Name with the number, such as demo-1250000000.','带数字的完整名称，如 demo-1250000000。',{secret:false}),F('COS_SECRET_ID','Secret ID','SecretId','Tencent Cloud console > Access keys.','腾讯云控制台 → 访问管理 → API 密钥。'),F('COS_SECRET_KEY','Secret key','SecretKey','On the same page.','在同一个页面。')],{},'https://console.cloud.tencent.com/cam/capi'),
 open('edgeone-pages','EdgeOne Pages','','cn','cloud','Publish one web page and get a public link. Anyone with the link can see it.','发布一个网页并得到公开链接，拿到链接的人都能看。')('https://mcp-on-edge.edgeone.site/mcp-server'),
 login('datadog','Datadog','','global','cloud','Metrics, logs and incidents (US1 site).','指标、日志和故障（US1 站点）。')('https://mcp.datadoghq.com/api/unstable/mcp-server/mcp'),
 login('grafana','Grafana Cloud','','global','cloud','Dashboards, metrics and alerts.','仪表盘、指标和告警。')('https://mcp.grafana.com/mcp'),
 login('honeycomb','Honeycomb','','global','cloud','Traces and queries.','链路和查询。')('https://mcp.honeycomb.io/mcp'),
 login('newrelic','New Relic','','global','cloud','Metrics, logs and alerts.','指标、日志和告警。')('https://mcp.newrelic.com/mcp'),
 login('globalping','Globalping','','global','cloud','Ping and trace from around the world.','从世界各地测试网络连通。')('https://mcp.globalping.dev/mcp'),

 // —— 数据库与分析 ——
 local('database','Database (Postgres, MySQL, SQL Server…)','数据库（Postgres、MySQL、SQL Server 等）','global','data','Read tables and run SQL. It can write if the account can: use a read-only account.','查看表结构、运行 SQL。账号能写它就能写，建议用只读账号。')('npx',['-y','@bytebase/dbhub@latest','--transport','stdio','--dsn','${DATABASE_URL}'],[F('DATABASE_URL','Connection string','连接串','For example postgres://user:password@host:5432/name or mysql://…','例如 postgres://用户:密码@地址:5432/库名，或 mysql://…')],{},'https://dbhub.ai'),
 local('mongodb','MongoDB','','global','data','Explore collections and run queries. Read-only.','浏览集合、运行查询，只读。')('npx',['-y','mongodb-mcp-server@latest','--readOnly'],[F('MONGODB_URL','Connection string','连接串','For example mongodb+srv://user:password@cluster/name','例如 mongodb+srv://用户:密码@集群/库名')],{MDB_MCP_CONNECTION_STRING:'${MONGODB_URL}'},'https://github.com/mongodb-js/mongodb-mcp-server'),
 local('redis','Redis','','global','data','Read and write keys.','读写键值。')('uvx',['--from','redis-mcp-server@latest','redis-mcp-server','--url','${REDIS_URL}'],[F('REDIS_URL','Connection string','连接串','For example redis://user:password@host:6379/0','例如 redis://用户:密码@地址:6379/0')],{},'https://github.com/redis/mcp-redis'),
 login('clickhouse-cloud','ClickHouse Cloud','','global','data','Browse services and run queries.','浏览服务、运行查询。')('https://mcp.clickhouse.cloud/mcp'),
 local('clickhouse','ClickHouse (your own server)','ClickHouse（自建）','global','data','Browse tables and run queries. Read-only by default.','浏览表、运行查询，默认只读。')('uvx',['mcp-clickhouse'],[F('CLICKHOUSE_HOST','Host','主机','',''),F('CLICKHOUSE_USER','User','用户名','','',{secret:false}),F('CLICKHOUSE_PASSWORD','Password','密码','','')],{},'https://github.com/ClickHouse/mcp-clickhouse'),
 local('qdrant','Qdrant','','global','data','Store and find information in a vector collection.','在向量集合里存取信息。')('uvx',['mcp-server-qdrant'],[F('QDRANT_URL','Server address','服务地址','',''),F('QDRANT_API_KEY','API key','API 密钥','Leave empty for a server without one.','没有就不填。',{optional:true}),F('COLLECTION_NAME','Collection','集合名','','',{secret:false})],{},'https://github.com/qdrant/mcp-server-qdrant'),
 login('supabase','Supabase','','global','data','Tables, SQL and project settings.','数据表、SQL 和项目设置。')('https://mcp.supabase.com/mcp'),
 login('neon','Neon','','global','data','Postgres projects and branches.','Postgres 项目和分支。')('https://mcp.neon.tech/mcp'),
 login('prisma','Prisma Postgres','','global','data','Databases and migrations.','数据库和迁移。')('https://mcp.prisma.io/mcp'),
 login('planetscale','PlanetScale','','global','data','Databases, branches and insights.','数据库、分支和性能分析。')('https://mcp.pscale.dev/mcp/planetscale'),
 login('posthog','PostHog','','global','data','Product analytics and feature flags.','产品分析和功能开关。')('https://mcp.posthog.com/mcp'),
 login('mixpanel','Mixpanel','','global','data','Product analytics.','产品分析。')('https://mcp.mixpanel.com/mcp'),
 login('amplitude','Amplitude','','global','data','Product analytics.','产品分析。')('https://mcp.amplitude.com/mcp'),

 // —— 设计与内容 ——
 login('figma','Figma','','global','design','Read designs and components.','读取设计稿和组件。')('https://mcp.figma.com/mcp'),
 login('canva','Canva','可画 Canva','global','design','Find, create and export designs.','查找、创建和导出设计。')('https://mcp.canva.com/mcp'),
 login('miro','Miro','','global','design','Read and add to whiteboards.','读取和编辑白板。')('https://mcp.miro.com'),
 login('lucid','Lucid','','global','design','Diagrams and whiteboards.','图表和白板。')('https://mcp.lucid.app/mcp'),
 login('whimsical','Whimsical','','global','design','Flowcharts and boards.','流程图和看板。')('https://mcp.whimsical.com/mcp'),
 open('excalidraw','Excalidraw','','global','design','Draw hand-drawn style diagrams.','画手绘风格的示意图。')('https://mcp.excalidraw.com/mcp'),
 login('cloudinary','Cloudinary','','global','design','Manage and transform images and video.','管理和处理图片、视频。')('https://mcp.cloudinary.com/mcp'),
 login('webflow','Webflow','','global','design','Edit sites and CMS content.','编辑网站和内容。')('https://mcp.webflow.com/mcp'),
 login('wix','Wix','','global','design','Build and manage sites.','搭建和管理网站。')('https://mcp.wix.com/mcp'),
 login('wordpress','WordPress.com','','global','design','Posts, pages and site data.','文章、页面和站点数据。')('https://public-api.wordpress.com/wpcom/v2/mcp/v1'),
 login('sanity','Sanity','','global','design','Read and edit structured content.','读取和编辑结构化内容。')('https://mcp.sanity.io'),
 login('contentful','Contentful','','global','design','Read and edit content models and entries.','读取和编辑内容。')('https://mcp.contentful.com/mcp'),

 // —— 搜索与网页 ——
 token('zhipu-search','Zhipu Web Search','智谱联网搜索','cn','web','Search the web with Zhipu.','用智谱搜索网页。')('https://open.bigmodel.cn/api/mcp/web_search_prime/mcp',[F('ZHIPU_API_KEY','API key','API 密钥','bigmodel.cn > API Keys.','智谱开放平台 → API Keys。')],undefined,'https://docs.bigmodel.cn/cn/coding-plan/mcp/search-mcp-server'),
 token('bocha','Bocha Search','博查搜索','cn','web','Search the Chinese web.','搜索中文网页。')('https://mcp.bochaai.com/mcp',[F('BOCHA_API_KEY','API key','API 密钥','open.bochaai.com > API Key.','博查开放平台 → API Key。')],undefined,'https://open.bochaai.com/'),
 local('brave-search','Brave Search','','global','web','Web, news and image search.','网页、新闻和图片搜索。')('npx',['-y','@brave/brave-search-mcp-server','--transport','stdio'],[F('BRAVE_API_KEY','API key','API 密钥','brave.com/search/api > API Keys.','brave.com/search/api → API Keys。')],{},'https://brave.com/search/api/'),
 login('tavily','Tavily','','global','web','Search and extract web pages.','搜索和提取网页。')('https://mcp.tavily.com/mcp'),
 open('parallel','Parallel','','global','web','Search and read web pages. Free use is limited.','搜索和阅读网页，免费额度有限。')('https://mcp.parallel.ai/mcp'),
 open('exa','Exa','','global','web','Search the web and code. Free use is limited.','搜索网页和代码，免费额度有限。')('https://mcp.exa.ai/mcp'),
 open('firecrawl','Firecrawl','','global','web','Read and crawl web pages. Free use is limited.','读取和抓取网页，免费额度有限。')('https://mcp.firecrawl.dev/v2/mcp'),
 login('perplexity','Perplexity','','global','web','Ask questions with sources.','带来源的问答搜索。')('https://api.perplexity.ai/mcp'),
 login('apify','Apify','','global','web','Run ready-made data collectors.','运行现成的数据采集工具。')('https://mcp.apify.com'),

 // —— AI 模型与媒体 ——
 local('minimax','MiniMax','','cn','ai','Generate speech, images, video and music. Uses your balance.','生成语音、图片、视频和音乐，会消耗账户余额。')('uvx',['minimax-mcp','-y'],[F('MINIMAX_API_KEY','API key','API 密钥','MiniMax platform > API Keys.','MiniMax 开放平台 → 接口密钥。')],{MINIMAX_API_KEY:'${MINIMAX_API_KEY}',MINIMAX_API_HOST:'https://api.minimaxi.com',MINIMAX_API_RESOURCE_MODE:'url'},'https://platform.minimaxi.com/'),
 local('elevenlabs','ElevenLabs','','global','ai','Text to speech and audio tools. Uses your credits.','文字转语音和音频处理，会消耗额度。')('uvx',['elevenlabs-mcp'],[F('ELEVENLABS_API_KEY','API key','API 密钥','ElevenLabs > Developers > API Keys.','ElevenLabs → Developers → API Keys。')],{},'https://elevenlabs.io/app/settings/api-keys'),
 login('huggingface','Hugging Face','','global','ai','Search models, datasets and Spaces.','搜索模型、数据集和应用。')('https://huggingface.co/mcp'),
 login('replicate','Replicate','','global','ai','Find and run models. Uses your balance.','查找和运行模型，会产生费用。')('https://mcp.replicate.com/mcp'),

 // —— 销售、营销与支付 ——
 login('stripe','Stripe','','global','business','Customers, payments and invoices.','客户、付款和发票。')('https://mcp.stripe.com'),
 login('paypal','PayPal','','global','business','Invoices, orders and transactions.','账单、订单和交易。')('https://mcp.paypal.com/mcp'),
 login('square','Square','','global','business','Orders, catalog and customers.','订单、商品和客户。')('https://mcp.squareup.com/mcp'),
 login('intercom','Intercom','','global','business','Conversations and customers.','客服会话和客户。')('https://mcp.intercom.com/mcp'),
 own('hubspot','HubSpot','','global','business','Look up companies and contacts, add contacts.','查公司和联系人、添加联系人。')('hubspot',[F('HUBSPOT_TOKEN','Private app token','私有应用令牌','HubSpot > Settings > Integrations > Private apps. Allow reading companies and reading and writing contacts.','HubSpot → 设置 → 集成 → 私有应用，勾选读取公司、读写联系人。')],'https://developers.hubspot.com/docs/apps/legacy-apps/authentication/intro-to-auth'),
 login('attio','Attio','','global','business','CRM records and notes.','客户关系记录和备注。')('https://mcp.attio.com/mcp'),
 login('close','Close','','global','business','Leads and sales activity.','线索和销售活动。')('https://mcp.close.com/mcp'),
 login('apollo','Apollo.io','','global','business','Find companies and contacts.','查找公司和联系人。')('https://mcp.apollo.io/mcp'),
 login('zoominfo','ZoomInfo','','global','business','Company and contact data.','公司和联系人数据。')('https://mcp.zoominfo.com/mcp'),
 login('klaviyo','Klaviyo','','global','business','Email and SMS campaigns.','邮件和短信营销。')('https://mcp.klaviyo.com/mcp'),
 login('brevo','Brevo','','global','business','Email campaigns and contacts.','邮件营销和联系人。')('https://mcp.brevo.com/v1/brevo/mcp'),
 login('mailerlite','MailerLite','','global','business','Newsletters and subscribers.','邮件通讯和订阅者。')('https://mcp.mailerlite.com/mcp'),
 login('customer-io','Customer.io','','global','business','Campaigns and customer data.','营销活动和客户数据。')('https://mcp.customer.io/mcp'),
 login('resend','Resend','','global','business','Send and track email from your domain.','用你的域名发送和跟踪邮件。')('https://mcp.resend.com/mcp'),
 login('ahrefs','Ahrefs','','global','business','Search ranking and backlinks.','搜索排名和外链数据。')('https://api.ahrefs.com/mcp/mcp'),
 login('semrush','Semrush','','global','business','Search and market data.','搜索和市场数据。')('https://mcp.semrush.com/v1/mcp'),
 login('typeform','Typeform','','global','business','Forms and responses.','表单和回复。')('https://api.typeform.com/mcp'),
 login('jotform','Jotform','','global','business','Forms and submissions.','表单和提交记录。')('https://mcp.jotform.com'),
 login('tally','Tally','','global','business','Forms and submissions.','表单和提交记录。')('https://api.tally.so/mcp'),

 // —— 地图与生活 ——
 token('amap','Amap','高德地图','cn','life','Places, routes and weather in China.','地点、路线和天气。')('https://mcp.amap.com/mcp?key=${AMAP_KEY}',[F('AMAP_KEY','API key','API Key','Amap open platform > My apps > add a "Web service" key.','高德开放平台 → 应用管理 → 新建「Web 服务」类型的 Key。')],{},'https://lbs.amap.com/api/mcp-server/gettingstarted'),
 token('baidu-map','Baidu Maps','百度地图','cn','life','Places, routes and weather in China.','地点、路线和天气。')('https://mcp.map.baidu.com/mcp?ak=${BAIDU_MAP_AK}',[F('BAIDU_MAP_AK','Access key','AK','Baidu Maps open platform > create a server-side app.','百度地图开放平台 → 创建「服务端」应用。')],{},'https://lbsyun.baidu.com/'),
 login('tencent-map','Tencent Maps','腾讯地图','cn','life','Places and routes in China.','地点和路线。')('https://mcp.map.qq.com/mcp'),
 token('kuaidi100','Kuaidi100','快递100','cn','life','Track parcels and estimate shipping.','查快递、估运费。')('https://api.kuaidi100.com/mcp/streamable?key=${KUAIDI100_KEY}',[F('KUAIDI100_KEY','API key','授权 Key','Kuaidi100 API platform > account page.','快递100 API 开放平台 → 授权信息。')],{},'https://api.kuaidi100.com/'),
])

export function serviceBySlug(slug){const s=String(slug??'').trim().toLowerCase().replace(/^cx-/,'');return s?SERVICES.find(x=>x.slug===s)??null:null}
/** 按名称、中文名、类别与简介查找；名字对得上的排在前面。 */
export function findServices(query='',limit=12){
 const words=String(query??'').toLowerCase().split(/[\s,，、]+/).filter(Boolean)
 if(!words.length)return SERVICES.slice(0,limit)
 const score=s=>{const name=(s.slug+' '+s.name+' '+s.nameZh).toLowerCase(),rest=(s.category+' '+s.summary+' '+s.summaryZh).toLowerCase();return words.reduce((n,w)=>n+(s.slug===w||s.name.toLowerCase()===w||s.nameZh.toLowerCase()===w?10:name.includes(w)?5:rest.includes(w)?1:0),0)}
 return SERVICES.map(s=>[score(s),s]).filter(x=>x[0]>0).sort((a,b)=>b[0]-a[0]).slice(0,limit).map(x=>x[1])
}
/** 目录条目变成可保存的模板；说明文字的中文版随字段带上，界面按语言选用。 */
export function serviceSpec(s){
 const spec=normalizeProposal({slug:CONNECTOR_NAME_PREFIX+s.slug,title:s.name,transport:s.transport,url:s.url,headers:s.headers,command:s.command,args:s.args,env:s.env,docs:s.docs,
  fields:(s.fields??[]).map(f=>({key:f.key,label:f.label,help:f.help,secret:f.secret!==false,optional:f.optional===true}))},{builtin:true})
 // 登录用的客户端编号不出现在请求里，校验时不会被当成已使用，这里补回来。
 const zh=new Map((s.fields??[]).map(f=>[f.key,f]))
 if(s.auth==='client'){delete spec.headers.Authorization;spec.fields=s.fields.map(f=>({key:f.key,label:f.label,help:f.help,secret:f.secret!==false,optional:f.optional===true}))}
 spec.fields=spec.fields.map(f=>({...f,labelZh:zh.get(f.key)?.labelZh??'',helpZh:zh.get(f.key)?.helpZh??''}))
 return {...spec,titleZh:s.nameZh,known:true,auth:s.auth,...(s.quick?{quick:s.quick}:{}),...(s.scopes?{scopes:s.scopes}:{}),...(s.extra?{extra:s.extra}:{})}
}
