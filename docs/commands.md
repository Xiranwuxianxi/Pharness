# 命令参考 / Command reference

由 `scripts/command-reference.mjs` 从命令注册表生成，不要手改。斜杠命令在桌面输入框和终端界面里用；「Shell 写法」在普通终端里前面加 `pharness`。两者调用同一个函数。
没有 Shell 写法的命令可以写成 `pharness <命令名> [参数]`。

Generated from the command registry. Slash commands work in the desktop composer and the terminal interface; put `pharness` before the shell form. Both call the same function. Commands without a listed shell form also work as `pharness <name> [args]`.

「需确认」表示会先说明后果再等你同意；非交互环境里一律停下，退出码 3。

## 基础 / Basics

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/help [command]` | 命令帮助、参数与示例 | Commands, arguments and examples | `commands` | 只读 |
| `/status` | 当前项目、Agent、模型、任务与服务 | Project, agent, model, tasks and host |  | 只读 |
| `/settings` | 全部设置及当前值 | All settings with current values |  | 只读 |
| `/config [key] [value]` | 查看或修改一项设置 | Read or change one setting | `config get`、`config set` | 会改动 |
| `/theme [name]` | 终端配色 | Terminal colours |  | 只读 |
| `/hotkeys` | 快捷键 | Keyboard shortcuts |  | 只读 |
| `/doctor` | 诊断运行环境、模型、Agent 与平台 | Check runtime, models, agents and platform | `doctor` | 只读 |
| `/web [link]` | 在浏览器里打开 Pharness；link 只给出地址 | Open Pharness in your browser; link only prints the address | `web` | 只读 |
| `/exit` | 退出界面，后台任务继续（也可写 /quit） | Leave; background tasks keep running |  | 只读 |

## 会话 / Conversation

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/new` | 新建会话 | Start a new conversation |  | 会改动 |
| `/clear` | 开启新上下文，保留历史与记忆 | Fresh context; saved history and memory stay |  | 会改动 |
| `/resume [id]` | 恢复历史会话 | Open an earlier conversation | `session resume`、`resume` | 只读 |
| `/rename <name...>` | 重命名当前会话 | Rename this conversation |  | 会改动 |
| `/sessions [query...]` | 会话列表 | List conversations | `session list` | 只读 |
| `/session [id]` | 会话详情 | Details of one conversation | `session show` | 只读 |
| `/history [count]` | 查看最近的消息 | Recent messages here |  | 只读 |
| `/search <query...>` | 搜索全部会话 | Search every conversation | `session search` | 只读 |
| `/context` | 上下文构成与大小 | What is in the context and how large |  | 只读 |
| `/compact [instructions...]` | 压缩较早的上下文 | Compress the older part of the context | `session compact` | 会改动 |
| `/tree` | 会话分支树 | Conversations and their branches |  | 只读 |
| `/fork [message]` | 从这里或某条消息分出分支（也可写 /branch） | Branch from here or from a message | `fork` | 会改动 |
| `/clone` | 复制当前会话 | Copy this conversation |  | 会改动 |
| `/archive [id]` | 归档会话，不删除记录 | Archive; nothing is deleted | `session archive` | 会改动 |
| `/rewind <checkpoint>` | 查看并确认回到某个检查点 | Return to a checkpoint in a new branch |  | 需确认 |
| `/copy` | 复制最近的回答 | Copy the last answer |  | 只读 |
| `/export [md\|json] [path]` | 把会话导出为本地文件 | Save this conversation as a local file | `session export` | 会改动 |
| `/import <path>` | 预览后导入会话或资料 | Preview and import a session or text file |  | 需确认 |

## 模型与额度 / Models and quota

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/models` | 可用模型 | Available models | `models list`、`models` | 只读 |
| `/model [id]` | 选择模型，auto 为自动 | Choose a model, or auto | `model set` | 会改动 |
| `/provider [list\|refresh\|remove] [id]` | 管理模型服务 | Model services | `provider list` | 需确认 |
| `/thinking [auto\|low\|medium\|high]` | 推理强度（也可写 /effort） | Reasoning effort |  | 会改动 |
| `/fast [on\|off]` | 优先用快速低成本的模型 | Prefer a quick, low-cost model |  | 会改动 |
| `/usage [days] [project]` | Token、缓存与调用统计，可只看当前项目 | Tokens, cache and calls, for everything or one project | `usage` | 只读 |
| `/quota` | 各账户当前额度状态 | Which accounts can be used now | `quota` | 只读 |
| `/route [order...]` | 查看或设置自动分配的偏好顺序 | Show or set preferred agents for tasks |  | 会改动 |
| `/login [provider] [label] [models...]` | 连接模型服务：写厂商名，或自己的地址；服务不列模型时在最后写模型名 | Connect a model service: a provider name, or any address | `provider add` | 会改动 |
| `/logout <id>` | 移除模型服务与它的 Key | Remove a model service and its key | `provider remove` | 需确认 |

## 项目与记忆 / Projects and memory

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/projects` | 全部项目及进度 | Projects and their work | `project list` | 只读 |
| `/project [id]` | 选择项目，none 为独立对话 | Choose a project, or none | `project switch`、`project show` | 只读 |
| `/add-dir <path>` | 添加工作目录为项目 | Add a folder as a project | `project add` | 会改动 |
| `/trust [full\|ask\|none]` | 当前项目的文件夹权限 | Folder access for this project | `project trust` | 需确认 |
| `/init` | 生成项目说明，不覆盖已有文件 | Create AGENTS.md without overwriting |  | 会改动 |
| `/files [path]` | 浏览授权目录 | Browse the project folder |  | 只读 |
| `/memory [path]` | 共享记忆文件 | Shared memory files | `memory show`、`memory list` | 只读 |
| `/memory-export <path>` | 把共享记忆导出成一个 Markdown 文件 | Write all shared memory to one Markdown file | `memory export` | 会改动 |
| `/remember <text...>` | 保存你指定的信息 | Save something you say to remember |  | 会改动 |
| `/recall <query...>` | 检索记忆 | Search memory | `memory search` | 只读 |
| `/checkpoint [note...]` | 保存交接检查点 | Save a hand-over checkpoint | `checkpoint create` | 会改动 |
| `/checkpoints [id]` | 查看检查点 | List or read checkpoints | `checkpoint list`、`checkpoint show` | 只读 |
| `/handoff <agent> [task]` | 把会话或任务交接给另一个 Agent | Hand this conversation or a task to another agent |  | 会改动 |

## 任务与多 Agent / Tasks and agents

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/agents` | 原生与外部 Agent | Native and external agents | `agent list`、`agent detect` | 只读 |
| `/agent <id>` | 选择当前会话由谁执行，auto 为原生 | Choose who answers here, or auto | `agent show` | 只读 |
| `/agent-test <id>` | 真实问一句，确认 Agent 可用 | Ask an agent one small question to prove it works | `agent test` | 会改动 |
| `/tasks [filter]` | 全部任务，可按状态筛选 | All tasks, or active / a status / a group | `task list` | 只读 |
| `/workers` | 查看后台执行者（也可写 /subagents） | What is running now |  | 只读 |
| `/queue` | 等待队列与依赖 | Waiting tasks and what they wait for |  | 只读 |
| `/task <id>` | 查看指定任务 | One task: progress, result and changes | `task show` | 只读 |
| `/plan [goal...]` | 生成计划，不执行 | Break a goal into tasks without starting | `plan` | 只读 |
| `/dispatch <goal...>` | 自动拆分、分配、执行并汇总 | Split, assign, run and report | `dispatch` | 会改动 |
| `/parallel <tasks...>` | 同时运行多个任务，用 ;; 分隔 | Run several tasks at once, separated by ;; |  | 会改动 |
| `/background <text...>` | 把一件事放到后台做 | Run one task in the background |  | 会改动 |
| `/goal [text...]` | 建立持续目标或查看当前目标 | Set a long-running goal or show current ones |  | 会改动 |
| `/logs [id]` | 查看执行日志 | Task log | `task logs` | 只读 |
| `/pause <id>` | 暂停任务并留检查点 | Pause a task and keep a checkpoint | `task pause` | 会改动 |
| `/continue <id>` | 继续已暂停或已中断的任务 | Continue a paused or interrupted task | `task resume`、`task run` | 会改动 |
| `/retry <id>` | 受控重试任务 | Try a failed task again | `task retry` | 会改动 |
| `/cancel <id>` | 取消任务 | Cancel a task |  | 会改动 |
| `/stop [id]` | 停止指定任务或当前回答 | Stop a task, or the current answer | `task stop` | 会改动 |
| `/concurrency [n]` | 同时运行的任务数，auto 按机器容量 | How many tasks run at once; auto fits this machine |  | 会改动 |

## 编码与验收 / Code and checks

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/diff [task]` | 查看代码变化 | Staged changes here or in a task | `task diff` | 只读 |
| `/merge [task]` | 查看待合并结果，确认后写入 | Review, confirm, then write changes to the folder | `task merge` | 需确认 |
| `/discard [task]` | 放弃暂存改动 | Throw staged changes away | `task discard` | 需确认 |
| `/undo [task]` | 撤销已采用的改动 | Take back applied changes | `task undo` | 需确认 |
| `/review [task]` | 独立审查改动 | Independent read-only review of staged changes |  | 只读 |
| `/security-review` | 审查代码安全问题 | Review the code for security problems |  | 会改动 |
| `/test` | 运行项目测试 | Run the project tests |  | 会改动 |
| `/check` | 统一检查格式、类型与测试 | Types, lint and tests the project defines |  | 会改动 |
| `/worktree [list\|new\|remove] [name]` | 管理 Git 隔离工作区 | Isolated Git work trees |  | 需确认 |

## 扩展与权限 / Extensions and permissions

| 命令 | 说明 | Description | Shell 写法 | 类型 |
| --- | --- | --- | --- | --- |
| `/skills [query...]` | 查看已装的 Skill | Installed Skills | `skills list` | 只读 |
| `/skill <name> [text...]` | 查看 Skill，或用它处理一句话 | Read a Skill, or use it on a request |  | 只读 |
| `/tools` | 工具能力与开关 | Native tools and whether they are on |  | 只读 |
| `/mcp [list\|add\|remove\|on\|off\|test] [name] [command...]` | 查看与管理 MCP | MCP servers | `mcp` | 需确认 |
| `/plugins` | 扩展情况（也可写 /extensions） | What extends Pharness here | `plugins list` | 只读 |
| `/hooks` | 生命周期钩子 | Lifecycle hooks | `hooks list` | 只读 |
| `/presets [name] [text...]` | 可复用任务提示词 | Reusable task prompts |  | 只读 |
| `/permissions [grant\|revoke\|clear] [key...]` | 查看、调整目录与命令权限 | Folder and command permissions | `permissions list` | 需确认 |
| `/managed [on\|off]` | 全托管：不再逐步询问，有风险的步骤改由两个模型互审（也可写 /autopilot） | Fully managed: stop asking at every step, two models check risky steps instead |  | 需确认 |
| `/sandbox [on\|off]` | 沙箱：命令在临时副本里运行，其他文件不会被改动或删除 | Sandbox: run commands in a throw-away copy; other files cannot be changed or deleted |  | 会改动 |
| `/allow-dir [yes\|no]` | 允许或拒绝当前会话访问文件夹 | Let this conversation use its folder |  | 会改动 |
| `/approvals` | 查看等待批准的请求 | What waits for your decision | `approvals` | 只读 |
| `/approve [id] [always]` | 批准一个请求 | Approve one request | `approve` | 会改动 |
| `/deny [id] [always]` | 拒绝一个请求 | Deny one request | `deny` | 会改动 |
| `/reload` | 重新扫描 Agent、Skill 与 MCP | Rescan agents, Skills and MCP |  | 只读 |
