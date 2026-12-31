// 命令行的中英文字。服务层报错是中文原文，英文界面用桌面同一份译文表翻译；命令行自己的提示反过来查下面的表。
import {BACKEND_EN,BACKEND_PATTERNS} from './public/backend-en.js'

export const USAGE_EN=`pharness — one agent harness for desktop, terminal, scripts and headless servers

Usage:
  pharness                              open the terminal interface
  pharness ask "question"               one answer (add --chat <id> to continue a conversation)
  pharness exec "task"                  do a task in the current project and wait for the result
  pharness exec --background "task"     hand it to the background service and return
  pharness dispatch "goal"              split a goal across projects and agents, run, then report
  pharness plan "goal"                  show the split without running it
  pharness task list|show|logs|create|pause|resume|retry|stop|handoff|diff|merge|undo <id>
  pharness web                          open the same Pharness in your browser
  pharness server start|status|stop|restart
  pharness attach <conversation>        open a conversation in the terminal interface
  pharness project list|add|show|switch pharness session list|show|resume|export|compact|archive
  pharness agent list|test              pharness models list, model set, provider list|add|remove
  pharness memory search|show           pharness checkpoint list|show    pharness approvals, approve, deny
  pharness config get|set               pharness mcp, skills list, permissions list, usage, quota, doctor
  pharness commands                     every command with its arguments

  pharness status [--json]
  pharness chats [--project <id>] [--json]
  pharness new [--project <id>] [--json]
  pharness permissions --chat <id> [--project <id>] [--json]
  pharness permissions grant|revoke <cap> <key> --chat <id> [--project <id>]
  pharness permissions clear <cap> --chat <id> [--project <id>]

Options:
  --project <id|name>  --cwd <folder>  --agent <id>  --model <id>  --thinking low|medium|high
  --timeout <seconds>  --concurrency <n>  --json  --stream  --read-only  --non-interactive
  --background  --follow  --local (do not use the background service)  --db <file>
  --lang en|zh  (or PHARNESS_LANG; keep it with: pharness config set language en)

Notes:
  - Desktop, terminal and scripts share the same local data and the same task queue.
  - Without a terminal, or with --non-interactive, nothing is approved on your behalf: the task waits (exit code 3).
  - Changes stay in an isolated copy until you run: pharness task merge <id>
  - Exit codes: 0 ok, 1 failed, 2 usage, 3 needs approval, 4 not found, 5 canceled, 6 timed out, 7 unavailable.
  - No automatic commit, push, install, publish, privilege escalation, login bypass or local/intranet access.
`
export const USAGE_ZH=`pharness：一套 Agent 工作台，桌面、终端、脚本和无界面服务器共用

用法：
  pharness                              打开终端界面
  pharness ask "问题"                   问一句（加 --chat <编号> 接着某个会话）
  pharness exec "任务"                  在当前项目里做一件事，等到有结果
  pharness exec --background "任务"     交给后台服务，立刻返回
  pharness dispatch "目标"              拆给多个项目和 Agent 并行做，最后汇总
  pharness plan "目标"                  只看怎么拆，不执行
  pharness task list|show|logs|create|pause|resume|retry|stop|handoff|diff|merge|undo <编号>
  pharness web                          在浏览器里打开同一个 Pharness
  pharness server start|status|stop|restart
  pharness attach <会话>                在终端界面里打开一个会话
  pharness project list|add|show|switch pharness session list|show|resume|export|compact|archive
  pharness agent list|test              pharness models list、model set、provider list|add|remove
  pharness memory search|show           pharness checkpoint list|show    pharness approvals、approve、deny
  pharness config get|set               pharness mcp、skills list、permissions list、usage、quota、doctor
  pharness commands                     全部命令及参数

  pharness status [--json]
  pharness chats [--project <编号>] [--json]
  pharness new [--project <编号>] [--json]
  pharness permissions --chat <编号> [--project <编号>] [--json]
  pharness permissions grant|revoke <能力> <键> --chat <编号> [--project <编号>]
  pharness permissions clear <能力> --chat <编号> [--project <编号>]

选项：
  --project <编号|名称>  --cwd <文件夹>  --agent <id>  --model <id>  --thinking low|medium|high
  --timeout <秒>  --concurrency <数量>  --json  --stream  --read-only  --non-interactive
  --background  --follow  --local（不用后台服务）  --db <文件>
  --lang en|zh （或环境变量 PHARNESS_LANG；长期保存用：pharness config set language zh）

说明：
  - 桌面、终端和脚本共用同一份本地数据和任务队列。
  - 没有终端或加了 --non-interactive 时，不会替你批准任何事：任务停下等待（退出码 3）。
  - 改动先留在隔离副本，运行 pharness task merge <编号> 才写回项目。
  - 退出码：0 成功，1 失败，2 用法错误，3 等待批准，4 未找到，5 已取消，6 超时，7 不可用。
  - 不会自动提交、推送、安装、发布、提权、绕过登录或访问本机与内网。
`
export const usageText=lang=>lang==='zh'?USAGE_ZH:USAGE_EN
export const CLI_ZH={
  "--concurrency must be 1 to 32":"--concurrency 需为 1 到 32",
  "--thinking: low | medium | high":"--thinking 可选：low | medium | high",
  "--timeout must be a number of seconds":"--timeout 需为秒数",
  "--lang: en | zh":"--lang 可选：en | zh",
  "ask needs a question":"ask 后面要写问题",
  "ask needs the message text":"ask 后面要写内容",
  "conversation not found":"没有找到这个会话",
  "that conversation was not found":"没有找到这个会话",
  "no conversations":"没有会话",
  "no model is connected yet: pharness provider add <preset|url>, or choose another agent with --agent (pharness agent list)":"还没有连接模型：pharness provider add <地址>，或用 --agent 选其他 Agent（pharness agent list）",
  "projects cannot be archived yet; conversations can: session archive <id>":"暂不支持归档项目；会话可以：session archive <编号>",
  "the background service is not available":"后台服务不可用",
  "this needs a terminal":"这个命令需要在终端里运行",
  "this needs your approval; run it in a terminal without --non-interactive":"这一步需要你批准；请在终端里运行，并去掉 --non-interactive",
  "task handoff <id> --agent <id>":"task handoff <编号> --agent <谁>",
  "canceled":"已取消",
  "timed out":"超时",
  "timed out waiting for the answer":"等待回答超时",
  "the run failed":"执行失败",
  "stopped":"已停止",
  "not running":"没有在运行",
  "permissions needs --chat <id>":"permissions 需要 --chat <编号>",
  "permissions takes grant, revoke or clear":"permissions 只接受 grant、revoke 或 clear",
  "permissions needs a capability, for example: command":"permissions 需要写明能力，例如 command",
  "permissions grant/revoke needs a key":"permissions grant/revoke 需要写明键",
  "exec needs the task text":"exec 后面要写任务内容",
  "task needs the task text":"task create 后面要写任务内容",
  "dispatch needs the task text":"dispatch 后面要写目标",
}
const PREFIX_ZH={
  "project not found: ":"没有找到项目：",
  "unknown command: ":"没有这个命令：",
}
/** 换成当前语言；译文表里没有的（例如用户自己的项目名、模型的回答）原样返回，不猜。 */
export function inLang(text,lang){
 const s=String(text??'')
 if(lang==='zh'){if(Object.hasOwn(CLI_ZH,s))return CLI_ZH[s];const p=Object.keys(PREFIX_ZH).find(k=>s.startsWith(k));return p?PREFIX_ZH[p]+s.slice(p.length):s}
 if(!/[\u3400-\u9fff]/.test(s))return s
 if(Object.hasOwn(BACKEND_EN,s))return BACKEND_EN[s]
 if(!s.includes('\n'))for(const [re,tpl] of BACKEND_PATTERNS)if(re.test(s))return s.replace(re,tpl)
 return s
}
