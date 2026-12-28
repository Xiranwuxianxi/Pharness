<h1 align="center">Pharness</h1>

<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Pharness — 本地优先的个人 Agent 工作台">
</p>

<p align="center"><strong>Pharness 是本地优先的个人 Agent 工作台，帮你按项目管理对话与任务、选择模型、调用本机 CLI 助手。</strong></p>

<p align="center"><a href="README.md">English</a> &nbsp; | &nbsp; <strong>简体中文</strong></p>

<p align="center">
  <img src="docs/assets/privacy.svg" alt="本地优先 · 无遥测">
  <img src="docs/assets/stack.svg" alt="Tauri 2 · Node.js 24 · SQLite">
</p>

<p align="center"><a href="#快速开始">快速开始</a> &nbsp; · &nbsp; <a href="#核心优势">核心优势</a> &nbsp; · &nbsp; <a href="#功能一览">功能一览</a> &nbsp; · &nbsp; <a href="#数据与隐私">数据与隐私</a> &nbsp; · &nbsp; <a href="docs/compare.md">产品对比</a> &nbsp; · &nbsp; <a href="docs/design/README.md">设计记录</a></p>

<details>
<summary><strong>目录</strong></summary>

- **入门**  ·  [一眼看懂](#一眼看懂) · [快速开始](#快速开始) · [浏览器版](#浏览器版) · [桌面版](#桌面版) · [查看本机助手](#查看本机助手)
- **概览**  ·  [为什么做 Pharness](#为什么做-pharness) · [核心优势](#核心优势) · [桌面架构](#桌面架构) · [与市面产品对比](#与市面产品对比)
- **功能**  ·  [功能一览](#功能一览) · [双语界面](#双语界面) · [自动更新](#自动更新) · [目录权限](#目录权限) · [提示词优化](#提示词优化)
- **工具**  ·  [桌面操控与隐私](#桌面操控与隐私) · [MCP 接入](#mcp-接入) · [个人知识库与共享记忆](#个人知识库与共享记忆)
- **数据**  ·  [数据与隐私](#数据与隐私) · [网络与外发边界](#网络与外发边界) · [本地数据位置](#本地数据位置) · [模型 API Key 保护](#模型-api-key-保护) · [升级注意](#升级注意)
- **项目**  ·  [开发、验证与分发](#开发验证与分发) · [桌面操控自检与冒烟测试](#桌面操控自检与冒烟测试) · [目录结构](#目录结构) · [当前边界](#当前边界) · [致谢与授权](#致谢与授权)

</details>

## 一眼看懂

| 关注点 | 在 Pharness 里可以做什么 |
| :--- | :--- |
| **项目与对话** | 按项目管理任务、草稿和对话，让系统自动选模型，或将请求交给指定的本机 CLI 助手。 |
| **知识与记忆** | 核验来源后将笔记以 Markdown 格式写入本地笔记目录，按需只读查询 AgentsMemory。 |
| **数据与隐私** | 历史记录保存在本机 SQLite，无遥测。[查看哪些请求会联网](#网络与外发边界)。 |
| **桌面操控** | 助手在后台操作支持的窗口，不占用你的键鼠，也不抢前台。 |
| **轻量桌面端** | 复用系统 WebView。中英双语界面与自动更新均未新增 npm 或 Rust 依赖。 |
| **验证与追溯** | 在本机运行离线测试，按版本查阅[设计取舍与实测记录](docs/design/README.md)。 |

## 快速开始

在仓库根目录运行下方命令。只管理本地资料可用**浏览器版**，需要接入模型、调用本机助手或操控桌面时选**桌面版**。

### 浏览器版

需要 **Node.js 24** 或更高版本：

```sh
npm start
```

服务只监听 `127.0.0.1`，默认使用随机端口（`apps/projects/server.mjs`）。浏览器版仅用于本机项目、记录与知识管理；模型连接、模型路由、本机助手派发、桌面操控与自动更新只在桌面版开放。

### 桌面版

准备好 **Node.js 24**。桌面壳基于 Rust + Tauri 2。仓库根目录的 `rust-toolchain.toml` 固定了 **Rust 1.93.0**，`rustup` 会按该版本自动安装。准备好平台所需的 [Tauri 2 前置构建依赖](https://v2.tauri.app/start/prerequisites/) 后运行：

```sh
npm run desktop
```

该命令会先执行 `node scripts/prepare.mjs` 暂存当前平台的 Node 24 运行时与应用图标，再启动桌面应用。

在已有调试产物的 Windows 开发机上，也可以直接从 `src-tauri/target/debug/` 启动 `pharness.exe`；启动时请保留同目录的 `runtime`、`apps` 和 `vendor` 资源目录。

### 查看本机助手

```sh
npm run agents
```

扫描结果只表示发现了助手入口。派发由 Node.js 的 `apps/projects/cast.mjs` 与 `assistants-*.mjs` 执行，不需要 Python 3；仍需安装、登录对应的 CLI。

自 v0.28 起，API 模型可以使用只读工具：在你选定的文件夹里列目录、查找和读取文本文件，以及在打开输入框旁的「联网」后搜索网页（必应，默认关闭，定时运行始终不联网）。读到的文件片段会发给你连接的模型服务；敏感文件、链接和文件夹以外的内容不会读取。普通对话、项目对话和 Bot 共用同一套执行循环，界面显示真实步骤与来源，可随时停止。模型不支持工具时按纯文本回答。

自 v0.22 起，桌面端提供助手席位和共享额度账本。明确耗尽证据会阻止调用；重置时间到期仅允许受控探测，不代表额度已恢复。Bot 派发使用任务包，默认需要审批，任务包变化须重新审包；批准与启动各计一次，同根目标滚动 24 小时上限为 10 次。派发沿用只读 ask 通道，`scene=work` 也不开放写入；回答仅作不可信证据，仍须宿主检查与人工验收。失败后不自动接力或换席；未验证的 neutral 隔离会被拒绝，只读 ask 也不等于进程沙箱。

Bot 可以当总管（工作区实现，尚未发布）：把一个目标拆成最多 6 个子任务，你一次批准整份计划，最多 3 个 worker 并行，结束后由 Bot 汇总。只读任务中，Codex 使用只读沙箱，Claude 只开放读取工具；ACP 助手的写入类权限请求会被拒绝，但它可能不请求，因此每次都要你批准；Antigravity、Qoder、ZCode、OpenClaw 没有已验证的只读模式，不参与派发。worker 说“完成”只是自述；没有说明是否完成的结果要由你复核，不会自动解锁后续任务。

需要改文件时，worker 只在独立副本里改（仅限 Codex 和 Claude），你看过完整差异并点击确认后才合入项目，合入后可以撤销；项目里的文件若已变化则整体拒绝。不会自动提交、推送或安装依赖。

### 桌面版与浏览器版差异

| 能力 | 桌面版（`npm run desktop` / 安装包） | 浏览器版（`npm start` / `server.mjs`） |
| --- | --- | --- |
| **项目空间、任务、历史对话、草稿、导出** | 支持 | 支持 |
| **个人知识库与共享记忆** | 支持 | 支持 |
| **双语界面（SQLite `prefs.lang`）** | 支持（共享） | 支持（共享） |
| **模型连接、自动路由与提示词优化** | 支持 | 不支持 |
| **本机 CLI 助手派发（Node.js）** | 支持 | 不支持 |
| **桌面操控与本机 MCP IPC** | 支持 | 不支持 |
| **自动更新（GitHub Releases）** | 支持（受平台限制） | 不支持 |

## 为什么做 Pharness

助手还在等模型回复，你已经切到下一个项目。回复会落在哪个对话？助手能看到哪个目录？等待时还能继续写草稿吗？

同时使用多个代码目录、模型 API 和本机助手时，这四个问题反复出现。Pharness 从头设计了原生桌面壳、本机 IPC、SQLite 存储、模型路由、桌面操控和更新流程，让个人工作台无需云端托管。

| 日常遇到的问题 | Pharness 的做法 |
| :--- | :--- |
| 选目录、扫描助手或等待模型响应时，整个界面跟着卡住。 | 慢请求还在处理时，其他独立请求可以先返回。 |
| 换模型或助手就得换一套用法，专有格式的笔记也难迁移。 | 统一接入多家服务与本机助手，核验后的笔记保存为标准 Markdown。 |
| 任务、对话、草稿、授权、提示词和笔记散落各处，切换项目容易串台。 | 按目录组织项目，按对话核对权限，发送前可以先打磨提示词。 |
| 自带浏览器内核和多层依赖，既占磁盘和内存，又增加配置与维护成本。 | 复用系统 WebView，直接调用本机已有的 CLI。 |

## 核心优势

文中的 v0.8 等标记对应[逐版设计记录](docs/design/README.md)，桌面安装包另有独立的发布版本号。

### 1. 原生桌面壳与并发 IPC

- **精简底座**：桌面壳基于 Rust + Tauri 2，直接复用系统自带 WebView，不打包整套浏览器内核；本机 Node.js 24 服务通过标准输入输出与桌面壳通信，数据直接写入本地 SQLite。桌面操控另用 `127.0.0.1` 随机端口。
- **并发不阻塞**：v0.8 重写了桌面壳与本地服务之间的 IPC 协议——每行一个 JSON，只按 `\n` 分隔，带请求编号，响应可以乱序返回。选目录、发现助手、连接模型等慢操作不再堵住其他界面请求，同时同类操作（如模型连接与断开、目录选择、助手发现）仍保持先后顺序，避免状态错乱。
- **启动即用**：启动时不阻塞联网、不解密。模型连接与模型列表直接从本地 SQLite 读取，API Key 直到首次实际调用模型时才向系统解密。

v0.8 实测数据（Windows 11、Node 24.19、调试构建、独立数据目录，单位毫秒）：

| 测量场景 | 改动前 | 改动后 |
| --- | ---: | ---: |
| 桌面端：3 秒慢请求期间并发 20 个 `state` 请求（最慢耗时） | 3079 ms | **55 ms** |
| Node 服务：2 秒慢请求期间并发 20 个 `state` 请求（最慢耗时） | 2066 ms | **36 ms** |
| 桌面端单请求耗时（p50 / p95） | 3.4 / 4.6 ms | 3.8 / 5.4 ms |
| Node 服务单请求耗时（p50 / p95） | 0.22 / 0.39 ms | 0.26 / 0.43 ms |

> 单请求多出零点几毫秒的协议编号开销，换来慢请求期间界面操作不再被整段阻塞。详见 [v0.8 设计与实测记录](docs/design/v0.8.md)。

### 2. 模型、本机助手与开放的笔记格式

- **模型侧**：兼容任何提供 `/models` 与 `/chat/completions` 接口的 OpenAI 风格文本服务。导入一次服务地址和 Key，自动发现模型并保存在本地，重启直接可用。同名模型按服务商区分，按任务分级自动选模，并展示上次请求的用量与耗时。
- **模型列表**支持手动添加模型、修改路由属性、启停、删除与刷新对账；遇到 `401`/`403` 自动将连接标记为过期、清除密钥并停止参与路由，遇到 `404`/`410` 自动将已下架模型移出列表。
- **助手侧**：通过 Node.js 适配器兼容 Claude Code、DeepSeek Harness、Gemini / Antigravity、OpenCode 等多种本机 CLI 助手。助手「发现」与「可用性」分开判断；Pi 在没有 ACP 时支持只读文本直连。运行仍需各助手自身的安装与登录，派发不需要 Python 3。
- **知识库侧**：确认核验后直接写入本地笔记目录的标准 Markdown 与本地附件，应用关闭后依然可以脱离 Pharness 独立阅读与维护，不锁定专有格式。

### 3. 按项目和对话隔离工作

- **项目与独立对话分明**：既可以按本机目录划分项目空间、隔离任务与对话，也可以不绑定项目直接发起独立对话（v0.9），两者都具备完整的检索、分支、置顶、归档与导出能力。
- **目录授权**：用全局与项目两级规则控制是否把目录交给本机助手，按「对话 + 目录」记录授权，更换目录或删除对话即刻失效，同时清楚写明能力边界。
- **多任务不串台**：历史对话支持正文搜索、分支、重命名、置顶、归档和 Markdown / JSON 导出，草稿单独保存；后台等待回复期间切换项目或对话不会串消息。自 v0.12 起，恢复中断任务时还会核对进程启动时间，避免崩溃后操作系统复用 PID 导致对话永久卡死。
- **先打磨提示词再动手**：内置提示词优化（v0.10），只编辑提示词、不执行原任务，遇到不确定的小众事实时先检索核实并交给用户确认来源，减少盲猜与返工。

### 4. 轻量运行环境

- **不打包浏览器内核**：Tauri 2 复用操作系统 WebView，不把一整套 Chromium 塞进安装包。
- **直接复用 CLI**：`apps/projects/cast.mjs` 与 `assistants-*.mjs` 通过 Node.js 直接调用本机已安装的助手 CLI，不额外部署调度服务。`vendor/agent-cast` 作为保留 MIT 授权的上游来源继续随包提供，运行时调度不调用其中的 Python 脚本。
- **依赖克制、数据简单**：打包只通过 `scripts/prepare.mjs` 暂存一个 Node 24 运行时，双语界面与自动更新均未新增任何 npm 或 Rust 第三方依赖；工作记录保存在 SQLite，核验后的笔记和附件保存在本地笔记目录。

### 5. 本地存储与外发边界

- 浏览器服务与桌面 IPC 只监听 `127.0.0.1`，默认使用随机端口，桌面端配置严格 CSP（`default-src 'self'` 等）。
- 没有埋点与统计上报；除你主动连接的模型服务、主动触发的提示词事实检索、主动派发的本机助手，以及桌面端在启用自动更新（或手动检查）时访问 GitHub Releases 外，不会主动向外发送任何内容。
- API Key 不明文入库，优先交由系统凭证机制保管；同时把「系统账户边界」「退化文件不加密」「目录权限不是操作系统沙箱」等事实直接写清楚。

### 6. 离线测试与逐版设计记录

核心存储、路由、并发 IPC、提示词优化、知识库、桌面隐私与安全策略、双语覆盖与打包校验均有离线自动化测试覆盖，且 Rust 宿主端也有对应单元测试，并配有三平台 GitHub Actions 工作流。每一次架构取舍与版本变更均沉淀在 [docs/design/README.md](docs/design/README.md)，行为可核对、边界可追溯。

### 7. 后台桌面操控（v0.11 / v0.12）

- **独立虚拟键鼠**：助手对窗口的操作走应用级定向输入（Windows 的 UI Automation 与窗口消息、macOS 的辅助功能与定向进程事件、Linux 的 AT-SPI 与受控定向窗口回退），不移动真实光标、不抢键盘焦点；你在前台用自己的键鼠干活，它在后台操作它的窗口，互不干扰。
- **前台保持不变**：不主动切换或置顶窗口，不显示悬浮窗；所有输入动作经同一条串行队列执行。
- **坐标点击先核对目标控件**：Windows 和 Linux X11 在按坐标点击前重新读取实时界面树，核对坐标处实际控件与风险评估时的控件一致（`expect` 协议）；Linux AT-SPI 不再调用 `grab_focus`。
- **敏感信息保护**：密码框禁止输入；界面文本里的身份证、银行卡、手机号、邮箱自动打码；本地资料夹的值只留在本机，助手只见字段名和 `{{占位符}}`；默认模式下，发送截图前先把识别出的敏感区域用随机噪声覆写再纯黑涂黑（不是马赛克，不可还原），原图只留本地，定位不了敏感区域就不发图。[查看脱敏局限](#文本掩码与截图脱敏)。
- **授权一次就够**：每个对话首次使用时选一次授权（不允许 / 只读 / 可操作），之后助手直接执行，不再逐次弹窗；高危动作默认由 Pharness 自动拦截并记审计，也可在设置里改成逐次确认或放行。所有动作写入本地审计，随时一键停止。

## 桌面架构

桌面壳与 Node 服务通过标准输入输出交换数据，每行一个 JSON 对象。MCP 桥接程序把工具请求转发到桌面服务的 `127.0.0.1` 随机端口，由服务校验令牌与对话权限。

```mermaid
flowchart TD
    shell["Tauri 2"] <-->|stdio · JSON| svc["Node.js 24"]
    svc <--> db[("SQLite")]
    svc -->|核验后写入| notes["本地笔记"]
    mem["AgentsMemory"] -->|只读| svc
    svc <--> route["模型路由"]
    route <--> api["OpenAI 兼容接口<br/>/models<br/>/chat/completions"]
    svc -->|Node.js adapters| cli["Claude Code<br/>OpenCode · dsh"]
    cli -->|MCP| bridge["desktop-mcp.mjs"]
    bridge -->|127.0.0.1| ipc["桌面操控"]
```

浏览器版通过 `server.mjs` 提供本机 HTTP 服务，共用数据库与知识目录，不启动桌面 MCP 端点。

## 功能一览

<details>
<summary><strong>展开查看全部 12 个模块及功能</strong></summary>

| 模块 | 核心能力 |
| --- | --- |
| **项目空间** | 添加本机目录，按项目隔离待办 / 进行中 / 已完成任务；添加目录不会自动读取仓库内容；支持看板与列表视图、搜索、归档以及重新绑定目录。 |
| **独立对话（v0.9）** | 无需绑定项目即可新建对话，同样支持正文检索、分支、重命名、置顶、归档、导出与删除；可随时为对话设置或清除工作目录。 |
| **目录权限（v0.9）** | 控制是否把目录交给本机助手：全局三档（全权限 / 需要授权 / 无权限），项目四档（跟随全局 / 直接允许 / 每次对话授权 / 不提供目录）；按「对话 + 目录」记录授权并支持撤销。 |
| **历史对话** | 新建、保存、搜索正文、创建分支、重命名、置顶、归档、导出 Markdown / JSON；草稿单独持久化；后台回复与切换项目或对话互不串扰。 |
| **提示词优化（v0.10）** | 输入框旁「优化提示词」入口；只编辑提示词，不执行原任务、不写入对话历史、不派发本机助手；支持一键优化与先提问澄清，并在遇到不确定事实时经 Bing RSS 检索核验。 |
| **模型路由** | 兼容 `/models` 与 `/chat/completions`；导入一次自动发现并本地持久化；多服务商并存与同名模型区分；手动增改启停删除、刷新对账、过期清理与下架移除；按任务分级自动选模，显示上次请求用量与耗时。 |
| **本机助手** | 通过 `npm run agents` 查看发现的入口；桌面端按次确认后发送；通过 Node.js 适配器兼容多家本机 CLI 助手（可按 PATH 自动发现，也可用 `PHARNESS_DSH`、`PHARNESS_OPENCODE` 指定可执行文件），Pi 无 ACP 时支持只读文本直连。 |
| **个人知识库** | 从消息点击「收藏到知识库」，或新建摘录、粘贴图片（本机 OCR 识别）；核对文字、分类、出处并填写核验依据后，写入本地笔记目录的 `Pharness/主题/` 目录。 |
| **共享记忆** | 绑定本机 AgentsMemory 根目录，只读查找用户文档与活跃任务，随时可断开，不向记忆库回写内容。 |
| **桌面操控（v0.11 / v0.12）** | 让本机助手查看窗口与界面结构、截图、点击、输入、快捷键与滚动；授权一次后自动执行；应用级后台定向输入，不占用本机键鼠与前台；Windows 和 Linux X11 坐标点击经 `expect` 核对控件；密码框禁止输入、敏感文本打码、本地资料夹占位符、截图不可逆涂黑；高危自动拦截；本地审计与一键停止；Windows / macOS / Linux 三平台适配。 |
| **双语界面（v0.13）** | 全应用中英双语（默认英文），可在「权限与设置」即时切换简体中文；语言保存在本机 SQLite（`prefs.lang`），桌面版与浏览器版共享。 |
| **自动更新（v0.13）** | 基于 GitHub Releases 的 `latest.json` + SHA256 校验；后台静默检查与下载，有运行中任务或待确认操作时不打扰，退出时安装、下次启动生效。 |

</details>

### 双语界面

- **默认语言与切换**：v0.13 起默认使用**英文**（`en`），可随时在 **权限与设置 → 语言 / Language** 中切换为**中文**（`zh`）或切回英文；切换立即生效，不丢失草稿与当前对话状态。
- **跨端共享持久化**：语言设置保存在本机 SQLite 数据库（`prefs.lang`）中，而非浏览器 `localStorage`，桌面版与浏览器版（`server.mjs`）共享同一份设置并在重启后保持。
- **覆盖范围**：导航栏、按钮、弹窗、日期格式、桌面操控四步首次引导、桌面授权与确认条、以及后端与宿主错误提示均随语言切换；用户自己的动态内容（项目名、目录路径、任务标题、对话标题、消息正文）保持原样不翻译。

### 自动更新

v0.13 的自动更新功能没有引入新依赖，使用 GitHub Releases（`Xiranwuxianxi/Pharness`）。发布约定与打包细节见 [docs/design/v0.13.md](docs/design/v0.13.md) 与 [docs/packaging.md](docs/packaging.md)。

在支持自动安装的平台上，桌面版在后台下载更新，核对大小和 SHA256，等工作台空闲才提示。开启自动更新后，已就绪的更新在退出时安装，下次启动生效。Windows 和 macOS 安装包**未签名**。Linux 仅 AppImage 支持自动安装，`.deb` 需手动更新。

<details>
<summary><strong>更新设置、完整性校验与安装流程</strong></summary>

- **清单与完整性校验**：检查更新时读取仓库最新 Release 及其 `latest.json` 清单，仅接受托管在 GitHub 的安装包下载地址，并在流式下载过程中强制校验精确文件大小与 SHA256 哈希；任何不一致或未完成的下载都会被丢弃，不会进入待安装状态。
- **后台静默检查与下载**：桌面端启动后会按周期在后台检查更新（也可在「权限与设置」中点击「检查更新」手动触发），有新版本时自动在后台下载，不弹模态窗打断工作。
- **忙碌时不打扰**：只要存在正在运行的模型/助手任务或待确认的桌面操作，界面就不会弹出更新提示。仅当新版本下载校验就绪且任务空闲时，顶部才会显示非模态提示条。
- **退出时安装，下次启动生效**：Pharness 不会在运行中覆盖自身文件。顶部提示条提供「退出并更新」（干净退出并由脱离进程的平台辅助脚本完成更新）与「忽略此版本」（清理该版本暂存，不再自动下载同一版本，但后续新版本与手动检查仍照常提示）。若更新已就绪且开启了自动更新，你正常退出应用时也会自动安装，下次启动即生效。
- **开关控制**：桌面端可在「权限与设置」查看当前版本、更新状态与上次检查时间，手动触发检查，或直接关闭「自动更新」开关（关闭后不自动检查、不自动下载，退出时也不自动安装）。

</details>

<details>
<summary><strong>各平台更新行为与限制</strong></summary>

| 平台 / 运行模式 | 退出自动安装 | 行为说明与限制 |
| --- | --- | --- |
| **Windows（NSIS `.exe`）** | 支持 | 退出后以静默参数 `/S` 运行暂存的 NSIS 安装包（默认 per-user 安装，不请求 UAC 提权）。当前安装包**未做代码签名**，可能触发 Windows SmartScreen 提示。 |
| **macOS（`.dmg`）** | 支持 | 退出后只读挂载 `.dmg` 并替换目标 `.app` 应用包（先写同目录临时路径再替换，失败保留旧版）。当前构建**未签名且未公证**，可能被 Gatekeeper 拦截。 |
| **Linux（AppImage）** | 有条件支持 | 仅在以 AppImage 方式运行且进程存在 `APPIMAGE` 环境变量时支持退出后自动替换原 AppImage，不进行提权。 |
| **Linux（`.deb` 等其他格式）** | 不支持（手动） | 不调用 `sudo`/`pkexec` 提权安装；在手动安装模式（`installMode === 'manual'`）下仅提示前往 GitHub Release 页面手动下载。 |
| **浏览器版（`server.mjs`）** | 不支持（禁用） | 浏览器版不启动更新检查、不向 GitHub 发起任何请求，也不显示更新入口。 |

</details>

### 目录权限

自 v0.9 起，目录权限决定 Pharness 是否把某个本机目录交给本机助手：

- **全局权限**三档：全权限、需要授权（默认）、无权限。
- **项目权限**四档：跟随全局、直接允许（默认）、每次对话授权、不提供目录。
- **授权与失效**：处于「需要授权」时，对话首次使用某目录前会先要求确认，可选择允许、拒绝或随时撤销。授权按「对话 + 目录」记录；一旦更换目录、清除项目目录或删除对话，对应授权立即失效。没有目录或被拒绝时，助手会在隔离临时目录中运行。
- **不涉及目录的通道**：API 自动路由与 Pi 直连不使用本机目录，不需要目录授权。

> [!WARNING]
> **目录权限不是操作系统沙箱。** 它只决定 Pharness 是否传递目录路径。本机助手以当前系统用户身份运行，可能把读到的内容发送给它自身所用的模型服务；包含敏感内容的项目，请直接选择「不提供目录」。

### 提示词优化

先在「模型路由」连接模型服务，即可使用输入框旁的「优化提示词」（v0.10）。它只修改草稿，不执行任务、不写对话历史，也不派发本机助手。

- **两种模式**：默认为一键优化（`one_click`），不返回 `clarify` 或 `questions`；需要反复对齐细节时，可切换为先提问澄清（`clarify`）。
- **四种判断结果**：模型会按原稿情况输出 `keep`（原文已可用，保持原样）、`rewrite`（最小改写）、`conditional`（存在影响结果的缺口时，给出可用版本或列出 `missing`）、`clarify`（仅在 `clarify` 模式下提出会改变结果的问题）。
- **事实检索核实**：遇到小众或不确定的事实时，会先自动通过 Bing RSS 检索再核实——最多 2 轮，每轮 1–3 条 query，只取标题、链接与摘要，不抓取页面正文。检索产生的来源必须由用户确认后，才允许点击「采用到草稿」；搜索失败或查无结果时按 `conditional` / `missing` 如实说明，不编造事实。注意：触发检索时，查询词会发送给 Bing。

### 桌面操控与隐私

桌面操控（v0.11 / v0.12）让本机助手可以在你授权的对话里操作桌面：查看窗口列表与界面结构（可访问性树）、截图、点击、输入文字、按快捷键和滚动。默认模式为**按对话确认**（初始无读/写权限），每个对话首次使用时由你授权一次（只读或可操作），之后助手直接执行，不再每一步弹窗。

#### 首次使用引导

首次启动会弹出一次四步引导（随当前界面语言显示，v0.13 起默认英文），讲清桌面操控能做什么、内置保护机制，并让你选一次初始模式与当前对话授权；完成后记住不再弹出，设置里可随时点「重新查看引导」。

#### 后台定向输入

Pharness 每次只向一个目标窗口发送操作，不移动真实光标，也不把目标窗口切到前台。应用不支持后台定向输入时，操作会失败，不会退回物理键鼠模拟。

<details>
<summary><strong>虚拟输入队列与各平台调用方式</strong></summary>

- **只用应用级定向输入**：
  - **Windows**：UI Automation 动作（`InvokePattern`/`ValuePattern` 等）与窗口消息（`PostMessage` 的鼠标/键盘/滚轮消息）。
  - **macOS**：辅助功能动作（`AXPress`/`AXValue`）与 `CGEventPostToPid` 定向到目标进程的事件。
  - **Linux X11**：AT-SPI 动作/文本、按坐标点击（先重新读取界面树核对坐标处控件）、滚动条数值滚动；AT-SPI 不再使用 `grab_focus`（需要聚焦才能操作的文本框返回 `background_unsupported`，不抢前台焦点）；只有 AT-SPI 明确返回 `not_found` 时才回退发往目标窗口的 `XSendEvent`（调用方已通过 `expect` 确认具体控件时不回退合成事件）；快捷键用 `xdotool --window <id>`。
  - **Linux Wayland**：仅支持 AT-SPI 应用级操作。
- **不占用你的键鼠**：不使用 `SendInput`、`SetCursorPos`、`mouse_event`、`SetForegroundWindow`、`AXRaise`、`frontmost`、剪贴板粘贴、`xdotool windowactivate`、XTEST、`ydotool`/`wtype`（uinput 虚拟设备）等物理级或抢焦点的方式，不移动真实光标、不抢键盘焦点。
- **不占用你的界面**：不切换前台、不置顶、不弹窗、不显示悬浮球；截图用 `PrintWindow` / `screencapture -l` / 窗口抓图，不把后台窗口提到前面。Pharness 自己的状态条和确认弹窗只在 Pharness 窗口内。
- **只有一套虚拟输入**：所有操作类动作经桌面层同一条串行队列执行，同一时刻最多一个动作。目标窗口由工具参数里的 `windowId` 指定，或由 `focus_window` 记住的「虚拟目标窗口」定向；`focus_window` 只是定向，不做任何系统级窗口激活。
- **不退回物理模拟**：目标应用不响应后台定向输入（例如部分浏览器、Electron、UWP、游戏、画布类程序，或不支持对应无障碍接口的控件）时返回明确错误，**不会**改用会抢你键鼠和前台的方式。

</details>

<details>
<summary><strong>各平台能力、权限、依赖与验证情况</strong></summary>

| 平台 | 读取（窗口/界面树/截图） | 后台操作输入 | 需要的权限或依赖 |
| --- | --- | --- | --- |
| **Windows** | 窗口枚举、UI Automation 界面树、`PrintWindow` 截图 | UIA 动作 + `PostMessage` 鼠标/键盘/滚轮消息 | 无需安装；UIA 访问不了的高权限窗口会如实失败，不绕过 UAC/安全桌面 |
| **macOS** | `CGWindowListCopyWindowInfo`、System Events（只读属性）界面树、`screencapture -l` | `AXPress`/`AXValue` + `CGEventPostToPid` 定向事件 | 系统自带 `osascript`、`screencapture`；需在 系统设置 → 隐私与安全性 → 辅助功能、屏幕录制 中授权（`status` 会给出引导） |
| **Linux X11** | `wmctrl`/`xdotool` 列表、AT-SPI 界面树（需 `python3` + `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core`）、`import`（或 `scrot`/`gnome-screenshot`，后两者无法按后台窗口 ID 抓图）截图 | AT-SPI 动作/文本（不做 `grab_focus`）、按坐标点击（先读取界面树核对控件）、滚动条数值滚动；只有 AT-SPI 明确返回 `not_found` 且未确认具体控件时回退 `python3` `XSendEvent`（点击/滚动）或 `xdotool type --window <id>`（文本）；快捷键用 `xdotool key --window <id>`（部分应用会忽略合成按键） | X11 会话（设置 `DISPLAY` 且非 Wayland）；`wmctrl`、`xdotool`、ImageMagick `import`（或 `scrot`/`gnome-screenshot`）、`python3`（`XSendEvent` 坐标点击与滚动必需）、可选 `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core`（界面树、密码框检测与 AT-SPI 后台操作必需）；缺哪个 `status` 明确列出 |
| **Linux Wayland** | 仅 `grim` / `gnome-screenshot` 全屏截图 | 仅 AT-SPI 应用级点击/输入（需 `python3` + `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core`） | Wayland 会话（`WAYLAND_DISPLAY` 或 `XDG_SESSION_TYPE=wayland`）；`grim` 或 `gnome-screenshot`、可选 `python3` + `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core`；不支持窗口枚举、界面树、窗口定向、坐标点击、全局按键与滚动，`status` 如实说明，建议改用 X11 会话 |

- **Windows** 适配器已在本机与 CI 实测（`node scripts/desktop-smoke.mjs` 自建前台窗口与不激活目标窗口两个 WinForms 窗口，核对能力报告、窗口枚举、界面树、口令/电话掩码、截图脱敏、高危拦截、后台输入/点击/按键/滚动，并通过 20ms 监视进程结合 `GetLastInputInfo` 确认目标窗口未抢前台、无真实用户输入时光标未移动；`node scripts/desktop-check.mjs --input` 另做交互输入自检）。
- **Linux X11** 适配器已在 GitHub Actions 的 Xvfb + openbox 会话里用两个 GTK3 测试窗口实测（界面树、脱敏、策略拦截、AT-SPI 点击与滚动、文本框拒绝抢焦返回 `background_unsupported`、按键调用、截图，且前台窗口和光标不变，见 [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml)），但**尚未在实体 Linux 桌面验收**。
- **macOS** 适配器按上述系统能力实现并通过离线模拟自测，CI 上验证了能力报告、窗口枚举（返回 0 个窗口）与只读截图路径的结构化容错，**尚未在真实 macOS 桌面实测**。

</details>

#### 授权与安全策略

在「权限与设置 → 桌面操控」选择关闭、**按对话确认**（默认）、默认只读或默认可操作。对话授权优先于全局设置。默认情况下，每个对话首次使用时选择不允许、只读或可操作，之后普通操作不逐次弹窗。

| 最低权限 | 可以执行的操作 |
| :--- | :--- |
| **始终可用** | 用 `stop_desktop` 停止所有桌面操作。 |
| **只读** | 查询状态、列出窗口、读取界面树、截图、查看资料夹字段名。 |
| **可操作** | 指定目标窗口、点击、输入文字、按键和滚动。 |

**高危动作**默认自动拦截并记入审计，不弹窗。改为「逐次确认」时，Pharness 在应用内弹窗，60 秒未确认则取消。选择「放行」后会执行操作并保留审计记录。以下情况会触发高危策略。

- **输入文本或点击目标**含有密码、验证码、支付、转账、删除、格式化、重置等关键词。
- **按键**为回车、删除、退格，或带 Ctrl、Alt、Cmd 等修饰键的非导航快捷键。
- **目标窗口**为系统设置、控制面板、注册表、终端、PowerShell、任务管理器、银行或支付页面等。

**目标核对、强制保护与审计**

- **坐标点击先核对控件（`expect` 协议，v0.12）**：在 Windows 和 Linux X11 上，每次按坐标点击前，Pharness 重新读取实时界面树（不使用过期缓存），找出包含该点的最小可用、未隐藏控件，要求适配器核对实际目标与风险评估时的控件一致（`expect`）后才投递：
  - **Windows** 从实际接收点击消息的子窗口出发用 UIA 逐层核对（不用按屏幕叠放顺序取元素的 `FromPoint`，避免目标被遮挡时误判上层窗口）。
  - **Linux X11** 的 AT-SPI 跳过隐藏与不可用子树，同 PID 多窗口按 `wmctrl` 几何消歧（无法确定时返回 `ambiguous` 而不猜测），且密码框检测覆盖同一 PID 的全部窗口。
  - 界面已变化或无法核对时直接拒绝（返回 `stale_ref` / `unverified` / `background_unsupported`），不执行动作、不退回其他点击方式。
  - **已知限制**：界面树有深度 6 / 1000 节点上限，超深控件按坐标点击会被拒绝，请改用控件编号 `ref`；Windows 每次坐标点击多读一次实时界面树约增加 1 秒耗时；GTK3 图标按钮可能暴露更小的子图片控件（需改用 `ref`）；macOS 适配器尚未实现 `expect` 核对。详见 [docs/design/v0.12.md](docs/design/v0.12.md)。
- **永远阻止**：密码框（`password:true` / `IsPassword` / `AXSecureTextField`）值始终为空，禁止向密码框输入任何文本，**任何设置下都不可放行**；UAC/锁屏等系统安全桌面直接拒绝；助手不能操作 Pharness 自己的窗口（防止替用户点授权或确认）。
- **一键停止**：状态条上的停止按钮立即停止桌面操控并取消待确认动作；停止后需你在 Pharness 中手动恢复。
- **本地审计**：每次调用（包括被拒绝、被拦截、被取消）写入本地 `desktop_audit` 表——时间、对话、操作、风险级别、结论、目标窗口与摘要；不记录输入的真实敏感值（`type` 只记占位符原文，命中敏感词只留开头截断）；最多保留最近 1000 条，可在设置里清空。

#### 文本掩码与截图脱敏

- **密码框**：界面树里密码节点的 `value` 永远为空字符串；任何输入尝试直接阻止。
- **界面文本与窗口标题**：`get_ui_tree` 返回前、窗口列表标题、截图标题都会由 harness 掩码——身份证号只留后 4 位、银行卡号只留后 4 位、手机号留前 3 后 4、邮箱用户名首字符加 `•••`；与本地资料夹里任何值相同或包含其值的文本替换为 `•••`。这些处理发生在把结果交给助手之前，模型看不到原文。
- **本地资料夹（字段名 → 值）**：在设置里添加如 `address`、`id_number`、`card` 等字段，值只存在本机 SQLite，工具返回里**只有字段名**（`profile_fields`）。让助手输入时写 `{{address}}` 这类占位符，由 Pharness 在本机替换后再敲进目标窗口；模型、工具结果、待确认弹窗和审计记录里都只会出现占位符原文，真实值不经过模型输出。

| 截图模式 | 助手能收到什么 |
| :--- | :--- |
| **只留本地**（`off`） | 不发送图像。画布、图片、视频、游戏或缺少可访问性信息的应用建议选这一项。 |
| **涂黑敏感区域后发送**（`redacted`，默认） | 涂黑后的 PNG、`redacted: true` 标记与涂黑区域数。若界面树不可用、取不到窗口矩形或不支持该 PNG 格式，只返回说明原因的元数据。Wayland 和缺少 AT-SPI 的 Linux 环境默认收不到截图。 |
| **发送原图**（`full`） | 未处理的原图。设置中会显示红字警告。 |

**涂黑后的区域无法还原。** Pharness 在本机解码 PNG，根据窗口的可访问性树定位密码框、匹配证件号或银行卡号、手机号、邮箱的节点、含本地资料夹值的节点以及已有内容的输入框。根据窗口矩形和图像尺寸换算 DPI 缩放后，每个区域向外扩 4 像素，先用随机字节覆写，再填充不透明纯黑色（`#000000`）。这些区域的原始像素不会进入输出图像。

最近 200 张原图保存在 `<数据目录>/desktop/captures/<uuid>.png`（目录 `0700`，文件 `0600`），缩略图也在本机渲染。

**识别范围受可访问性树限制。** 图片或画布中的敏感信息可能无法识别。模式掩码与资料夹比对不能提供完整的数据防泄漏保护。处理敏感资料时，请关闭桌面操控或保留「按对话确认」。

#### MCP 接入

桌面版启动时在 `127.0.0.1` 随机端口开启本机 IPC 端点，令牌写入 `<数据目录>/desktop/ipc.json`（`0600`，仅当前用户可读）。MCP 入口为 `apps/projects/desktop-mcp.mjs`，通过标准输入输出传输逐行分隔的 JSON-RPC 2.0 消息。

Pharness 派发本机助手时会用 `PHARNESS_CHAT` 传入当前对话编号。每个调用都受该对话的授权与策略约束，未授权对话、错误令牌或跨对话调用都会被拒绝。浏览器版（`npm start`）不启动桌面 IPC，也不开放桌面操控。

| 用途 | MCP 工具 |
| :--- | :--- |
| **查看** | `desktop_status`、`list_windows`、`get_ui_tree`、`screenshot`、`profile_fields` |
| **操作** | `focus_window`、`click`、`type_text`、`press_key`、`scroll` |
| **停止** | `stop_desktop` |

<details>
<summary><strong>在 Claude Code 或其他 CLI 中注册 MCP 服务</strong></summary>

在你用的本机助手里登记这个 MCP 服务即可使用这些工具（`<安装目录>` 换成 Pharness 的实际安装或工作目录）：

```sh
# Claude Code
claude mcp add pharness-desktop -- node "<安装目录>/apps/projects/desktop-mcp.mjs"
```

```jsonc
// 其它支持 MCP stdio 的助手（OpenCode / dsh 等）的等价配置
{ "mcpServers": { "pharness-desktop": { "command": "node", "args": ["<安装目录>/apps/projects/desktop-mcp.mjs"] } } }
```

</details>

### 个人知识库与共享记忆

- **本地笔记目录**：默认使用 Pharness 应用数据目录下的 `notes`（首次启动自动创建），也可在知识库页面绑定已有目录。核验确认后，笔记与附件写入 `Pharness/主题/` 目录，为纯本地 Markdown；发布后可直接用任意文本编辑器维护，Pharness 不做双向同步。
- **AgentsMemory**：可在界面中绑定本地 AgentsMemory 根目录（含 `10_user` 与 `30_tasks`；开发版也可在 Git 忽略的 `.local/settings.json` 中通过 `agentsMemory` 字段指定，初次绑定后以数据库记录为准），仅作只读查询，随时可断开。

## 数据与隐私

> [!IMPORTANT]
> **无遥测。** 数据库与本地资料夹没有应用层静态加密。目录授权只控制路径传递，本机助手以你的系统账户运行，可能将文件内容发给它使用的模型服务。

### 网络与外发边界

- 浏览器服务与桌面 IPC 只监听 `127.0.0.1`，默认使用随机端口；桌面端启用严格 CSP（`default-src 'self'` 等）。
- 应用没有任何统计上报，仅在以下明确场景产生外发网络请求：
  1. 你主动配置并调用的模型 API 服务；
  2. 在「优化提示词」中触发事实核查，或打开「联网」后由 API 模型搜索时，向 Bing 发送 RSS 搜索查询（仅读标题、链接与摘要）；
  3. 你主动派发的本机 CLI 助手（按各助手自身的网络与模型配置运行）；
  4. 桌面版在启用自动更新或手动检查更新时，访问 GitHub Releases 获取清单并下载经校验的安装包。
- 浏览器版（`npm start`）只开放本机项目、记录和知识管理，不开放模型连接、模型路由、本机助手派发、桌面操控或自动更新。

### 本地数据位置

数据库默认保存在当前系统账户的应用数据目录下：

- **Windows**：`%LOCALAPPDATA%\Pharness\projects.sqlite`
- **macOS**：`~/Library/Application Support/Pharness/projects.sqlite`
- **Linux**：`$XDG_DATA_HOME/Pharness/projects.sqlite`（未设置时为 `~/.local/share/Pharness/projects.sqlite`）

数据库、个人笔记与本机助手凭据均不属于源码，删除代码工作目录不会清除这些数据，打包产物也不会写入任何用户数据。应用层目前不提供静态加密。

以下是同一 `<数据目录>` 下的文件和仅保留在内存中的数据。

- **截图原图**：`<数据目录>/desktop/captures/<uuid>.png`（目录 `0700`、文件 `0600`，保留最近 200 张，超出按时间清理）；原图只留本机，默认不随工具结果发给助手。
- **截图/界面缓存**：窗口列表与界面树仅在内存中短期缓存（未脱敏的原始值只用于本机风险判定与截图涂黑），不写入磁盘。
- **桌面 IPC 凭据**：`<数据目录>/desktop/ipc.json`（`0600`，含随机端口与令牌，服务退出时删除），只用于本机 MCP 进程与 Pharness 通信。
- **本地资料夹**（字段名 → 值）：存在 `projects.sqlite` 的 `desktop_profile` 表中，**未加密**，保护边界与数据库其它内容一致（当前系统账户）。审计记录存在 `desktop_audit` 表中，最多保留最近 1000 条，可在设置里清空。
- **更新暂存目录**：`<数据目录>/updates/`（Unix `0700`），保存更新状态、已校验暂存包与退出安装日志；升级完成后下次启动自动清理已安装版本的暂存文件。

### 模型 API Key 保护

仓库不包含任何模型 API Key、本地数据库、本机路径或测试凭据。首次使用请在桌面版「模型路由」中填入自己的兼容服务地址与 Key（本机服务可留空），或者只使用本机助手。

模型连接与模型列表存在 `projects.sqlite` 中，但 API Key 从不明文入库：

- **Windows**：使用当前用户的 DPAPI 加密后保存。
- **macOS**：存入系统登录钥匙串。
- **Linux**：存入 Secret Service（`secret-tool`）。
- **无可用钥匙串时**：退化为数据库同目录下 `model-keys/` 中仅当前用户可读（`0600`）的文件——**这种方式没有加密**。

密钥保护的边界是当前操作系统账户，同一账户下运行的其他程序仍可能取回密钥。在「模型路由」中删除单个连接或点击「全部删除」时，会同步删除对应模型与保存的 Key；密钥被服务端拒绝（`401`/`403`）时也会自动清除。

## 当前边界

- 自动路由覆盖兼容 Chat Completions 的文本模型服务；质量与价格评分均为启发式估计；缓存命中读取服务商返回的用量字段，不提供客户端 KV 缓存引擎。
- 本机助手的「发现」与「可用性」分开；Node.js 派发仍需各 CLI 安装并登录，不需要 Python 3；Pi 无 ACP 时仅支持只读文本直连。Linux 桌面控制仍有上文列出的独立 Python/AT-SPI 依赖。
- 浏览器版（`npm start`）仅用于本机项目、记录和知识管理，不开放模型连接、模型路由、本机助手派发、桌面操控与自动更新。
- 目录权限仅控制 Pharness 是否把目录交给助手，不是操作系统沙箱。
- **桌面操控**只走应用级后台定向输入：目标应用不支持时如实报错，不退回物理键鼠模拟。
- **截图涂黑**依赖可访问性树，画布/图片/视频/游戏等窗口无法自动识别敏感区域（请设为「只留本地」）；脱敏是模式匹配加资料夹比对，不是完整的数据防泄漏系统。
- **坐标点击** `expect` 核对受限于界面树深度 6 / 1000 节点上限（深层控件请改用 `ref`）且 macOS 尚未实现 `expect`。
- **平台验证**仍需真机测试。Linux X11 适配器已在 CI 的 Xvfb + openbox 会话下通过 GTK3 冒烟，但尚未在实体 Linux 桌面验收；macOS 适配器仅通过离线模拟自测与 CI 只读容错检查，尚未在真实 macOS 桌面实测，请分别以对应平台的 `scripts/desktop-check.mjs` 与 `scripts/desktop-smoke.mjs` 实测为准。
- 桌面端安装包目前未签名且未公证（Windows 可能出现 SmartScreen 提示，macOS 可能被 Gatekeeper 拦截）；Linux 自动退出更新仅支持设置 `APPIMAGE` 环境变量的 AppImage，`.deb` 用户需前往 GitHub Releases 手动下载更新。
- 通用 Cordis 宿主、通用 MCP 接入仍在设计中；多助手协作限于用户批准后的 worker，改文件须经用户合入。

## 升级注意

> [!WARNING]
> 跨 `user_version` 升级后的数据库无法被旧版 Pharness 打开。如需保留退回旧版的可能，升级前请先备份 `projects.sqlite`。

SQLite 数据库架构在 v0.9 升级至 `user_version` 2，在 v0.11 升级至 `user_version` 3。v0.12（为 `pending_jobs` 增加可空列 `owner_start` 用于 PID 复用判断）与 v0.13（为 `prefs` 增加可空列 `lang` 保存界面语言）采用向后兼容的幂等补列，保持 `user_version` 为 3：

- 启动时自动在事务内完成迁移（中途失败整体回滚，不会留下损坏的半成品数据库），完整保留原有项目、对话、任务、草稿、置顶、归档与历史消息。
- 从 v0.9 之前升级后，原有项目的目录权限默认设为允许本机助手使用项目目录，全局默认权限调整为「需要授权」。
- v0.11+ 的桌面操控默认按对话确认（初始无读/写权限）；截图默认只在本机把敏感区域不可逆涂黑后发给助手。
- v0.13 首次升级时若 `prefs.lang` 为空，界面默认显示英文，可在「权限与设置」随时切回中文。

## 开发、验证与分发

使用 Node.js 24 即可运行离线测试。运行 Rust 宿主测试前，先暂存运行时和图标。

```sh
# 离线自动化测试（Node 侧）
npm test

# 暂存当前平台 Node 运行时与图标资源
node scripts/prepare.mjs

# Rust 宿主端单元测试
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

- 桌面端三平台构建、打包工作流（[.github/workflows/desktop.yml](.github/workflows/desktop.yml)）与安装验收说明见 [docs/packaging.md](docs/packaging.md)。
- 各版本设计取舍、迁移细节与实测记录见 [docs/design/README.md](docs/design/README.md)。

### 桌面操控自检与冒烟测试

```sh
node scripts/desktop-check.mjs
```

脚本会列出平台能力、窗口、界面树节点数和目标窗口的截图信息（宽高、脱敏状态与原图字节数）。

- **Windows** 会打开一个不激活的临时测试窗口并校验脱敏与涂黑，加 `--input` 还会执行后台输入测试，并核对测试窗口是否始终未被切到前台、真实光标是否在无人操作时保持未移动。
- **macOS 与 Linux** 只对当前前台窗口做只读检查（`--input` 仅在 Windows 生效），运行前请先按[桌面操控与隐私](#桌面操控与隐私)中的平台说明授权或安装依赖。
- **离线模拟**不接触真实桌面，运行命令为 `node --test scripts/desktop-platform-selftest.mjs`，已随 `npm test` 一起运行。

跨平台桌面适配器完整冒烟脚本：

```sh
node scripts/desktop-smoke.mjs
```

- **Windows**：自建两个 WinForms 窗口（前台窗口 + 不激活目标窗口），核对能力报告、窗口枚举、界面树、口令与电话掩码、截图脱敏、高危拦截、元素/坐标点击、输入、按键、滚动，并由后台监视进程核对前台窗口与光标未被劫持。
- **Linux X11**：自建两个 GTK3 测试窗口，核对能力报告、界面树、脱敏、策略拦截、AT-SPI 点击与滚动、非聚焦文本框返回 `background_unsupported`、按键调用与截图，并确认前台窗口和光标始终不变（需要 `python3-gi`、`gir1.2-gtk-3.0`、`gir1.2-atspi-2.0`、`at-spi2-core`、`xdotool`、`wmctrl`、ImageMagick `import` 与窗口管理器；无实体显示器时还需 `xvfb` 与 `dbus-x11`）。
- **macOS**：核对 `status`、`listWindows` 与 `screenshot` 的结构化容错路径（无 TCC 权限的 CI 运行器也能安全运行）。

GitHub Actions 的 [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml) 会在推送到 `main`、PR 以及手动触发时在三平台运行桌面适配器检查（Windows 跑 `desktop-smoke.mjs` + `desktop-check.mjs --input`，Linux 在 Xvfb + openbox 下跑 `desktop-smoke.mjs`，macOS 跑 TCC 容错 `desktop-smoke.mjs`）；[.github/workflows/test.yml](.github/workflows/test.yml) 在同一时机于三平台运行 `npm test`。

## 目录结构

```text
.
├── apps/projects/            # 本地 Node.js 24 后端、SQLite 存储、模型路由/网关、
│   ├── desktop/              #   提示词优化、知识库/共享记忆、桌面操控与 MCP 服务、
│   └── public/               #   前端界面（含 i18n.js、backend-en.js）与自动化测试
├── src-tauri/                # Rust + Tauri 2 原生桌面壳与打包配置
├── scripts/                  # 运行时与图标暂存、助手发现、桌面自检与冒烟脚本
├── vendor/agent-cast/        # 保留的上游来源及 MIT 授权；运行时调度不调用
├── docs/                     # 打包说明（packaging.md）、设计记录（design/）与 README 插图（assets/）
└── .github/workflows/        # 三平台测试（test.yml）、桌面冒烟（desktop-smoke.yml）、打包（desktop.yml）
```

## 与市面产品对比

Pharness 与 OpenClaw、Claude Code、Codex、Cursor、GitHub Copilot、Google Antigravity、Devin、Manus、WorkBuddy、豆包工作、千问办公、AnythingLLM、Open WebUI、Cherry Studio、Jan、Dify、n8n 等产品的定位、能力与边界对比，见 [docs/compare.md](docs/compare.md)。

对比文档也讨论了后续规划，当前已实现的能力见[功能一览](#功能一览)。

## 致谢与授权

- 本机助手调度改编自 [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast)，现已由 Node.js 执行。`vendor/agent-cast` 继续保留上游来源及原始 [MIT 授权](vendor/agent-cast/LICENSE)。
- 桌面打包时暂存的 Node.js 运行时附带对应版本的 `NODE-LICENSE.txt`（位于 `src-tauri/runtime/NODE-LICENSE.txt`）。

---

<p align="center"><a href="docs/compare.md">产品对比</a> &nbsp; · &nbsp; <a href="docs/design/README.md">设计记录</a> &nbsp; · &nbsp; <a href="docs/packaging.md">打包指南</a></p>
<p align="center"><a href="README.md">English</a> &nbsp; | &nbsp; <strong>简体中文</strong></p>
