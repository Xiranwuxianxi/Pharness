<h1 align="center">Pharness</h1>

<p align="center"><strong>你的个人 AI 主工作台，带着多个助手一起把事情做完。</strong></p>
<p align="center">桌面端支持 Windows、macOS、Linux · 浏览器版和命令行共用同一份本机数据</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>
<p align="center"><a href="https://github.com/Xiranwuxianxi/Pharness/releases/latest"><strong>下载 Pharness</strong></a> · <a href="#快速开始">快速开始</a></p>

<p align="center">
  <img src="docs/assets/pharness-hero.webp" width="100%" alt="四个不同的工作单元把各自的成果送到中枢，汇成一份交付物">
</p>

<a name="一眼看懂"></a>

## 为什么用 Pharness

你电脑上可能已经装了好几个 AI 助手，也接了几家模型。平时它们各干各的，你在中间来回复制。Pharness 把它们放进同一个工作台：**你说目标，它们分工做，互相检查，把结果交给你。**

- **任何对话都能多智能体协作。** 伙伴、独立对话、项目对话、Bot，在哪里说都一样。
- **伙伴 Aevra 陪你管全局。** 它能看所有项目、在整台电脑上找文件，自己也能动手干活。
- **放手也放心。** 两个不同的模型互审，命令进沙箱，动真实文件前先备份。
- **东西都在你自己电脑上。** 无遥测，零第三方 npm 依赖，不用 Docker。

## 工作台界面

**主工作台** — 对话在中间，文件和网页在右边打开，左边切换项目。

![Pharness 主工作台](docs/assets/screen-main.zh-CN.png)

**多智能体协作** — 看任务分给了谁、谁在做，以及每位助手交回的结果。

![Pharness 多智能体协作界面](docs/assets/screen-crew.zh-CN.png)

> 截图用的是示例数据。做网页那张由演示模型作答；协作那张里，三句宣传语由本机的 Claude、Codex、Gemini 真实写出。

## 特点

### 处处都能多智能体协作

- **不挑地方。** 伙伴、独立对话、项目对话和 Bot 都会按需要把活拆开，分给合适的助手并行做，再核对、合并。简单的事自己直接做，不硬凑人数。
- **用上你已有的助手。** 自动发现本机的 Claude Code、Codex、Gemini / Antigravity、Grok、Kimi、OpenCode、Pi、WorkBuddy、通义千问等，和你接入的模型一起干。
- **只有一个模型也行。** 会给它另开一段全新的上下文，当作子智能体来分担和复查。
- **互不踩脚。** 助手改文件时各用各的副本，交回来先看差异再合并。
- **换人不断档。** 某位助手额度用完或出错，会换个模型或换一位接着做。
- **群聊。** 让几个模型和助手当着你的面讨论一个问题，你可以随时插话，也能指定主持人。
- **过程看得见。** 谁在做、做到哪、用了多久、结果如何，都在对话里。

![你说目标，当前对话拆活，几位助手同时做，成果互相核对，最后合并交付](docs/assets/crew-flow.zh-CN.svg)

### 伙伴 Aevra

- 常驻在侧栏顶部，管所有项目和任务。名字可以改。
- 不用先选文件夹，直接说“找一下上个月的报价单”，它就在整台电脑上找。
- 能读写文件、跑命令、查网页、操作桌面应用，也能操控 Pharness 自己：建项目、派任务、改设置。
- 需要你点头的事会先问；你也可以[全托管](#全托管)给它。

### 文件

- 把文件夹或任意文件拖进任何对话就能用。
- 能读 Word、PowerPoint、Excel、EPUB、PDF、扫描件和图片，文字识别在本机完成。
- 改动先放在副本里，看过差异再保存，保存后还能撤销。
- 回答里提到的网页、文档、图片，点一下就打开。网页和 Markdown 直接在右边看。

### 上网与浏览器

- 问天气不用说在哪个城市，它自己认；定时播报也行。
- 自己判断要不要查资料，搜索、打开网页、顺着链接往下查，最后给出处。
- 内置网页面板，要登录的网站由你自己登录，它不碰密码。
- 可以按你的意思点按钮、填表单，提交前先问你。

### 桌面操控

- 在后台操作窗口，不占用你的鼠标键盘，也不抢前台。
- 密码框禁止输入，截图里的敏感内容会涂黑，高危操作自动拦下，一键停止。

### 模型

- 选厂商模板，只填密钥就能用。自定义地址自动识别协议：OpenAI Chat、OpenAI Responses、Anthropic、Gemini、Ollama。
- 按任务难度自动选模型；额度用完的连接进等待区，恢复后一键启用。
- 输入框旁能一键优化提示词，不满意就撤销。

### 连接器、Skill 与 MCP

- 一个能力中心，一个搜索框。能登录的直接登录，不用填网址。
- 从 SkillHub、ClawHub 搜索安装 Skill，或一键导入本机其他工具已有的。
- 想接新服务，在对话里说一句，助手帮你配。密钥走单独的私密表单，不进对话。

### Bot 与定时任务

- 说一句“每周一早上总结改动”，任务就建好了，随时能改、能停。
- Bot 有自己的角色、长期笔记和目标，能盯着文件夹和进展，做完了告诉你。
- 复杂的目标，Bot 会自己当总管，拆给多个助手并行做。

### 记忆与知识

- 重要的事实和偏好可以记下来，下次接着用。
- 伙伴、对话、项目共用一套记忆：在哪儿说过，换个地方也认得。只带相关的，不浪费用量。
- 笔记是普通的 Markdown 文件，离开 Pharness 也能打开。

### 一份数据，三种用法

- **桌面版、浏览器版、命令行**连的是同一个本机后台，实时同步。
- 命令行能对话、派任务、写脚本，也有终端界面。
- 桌面版复用系统自带的网页组件，不另带浏览器内核；底部显示真实的内存和 CPU 占用。
- 中英文双语，自动更新。

## 快速开始

### 桌面版

[下载对应平台的安装包](https://github.com/Xiranwuxianxi/Pharness/releases/latest)。打开 Pharness，接入模型或使用已支持的本机助手，然后把目标告诉 Aevra。从源码启动所需的 Node.js、Rust 和 Tauri 环境见[构建说明](docs/readme/development.zh-CN.md#桌面版)。

### 浏览器版

装好 **Node.js 24 或更新版本**后，在仓库根目录运行：

```sh
npm start
```

浏览器会打开本机工作台。如果桌面版已经在运行，在对话中输入 `/web`，或在终端运行 `pharness web`，就能打开同一个工作台。

### 查看本机助手

在仓库里运行 `npm run agents`，可以查看发现了哪些助手。本机 CLI 助手需要各自安装并登录。终端和无图形界面的用法见[命令行指南](docs/readme/cli.zh-CN.md)。

## 全托管

全托管**默认关闭**。你亲自确认开启后，允许托管的工作会继续推进，无需每一步都点弹窗。有风险的步骤先由两个不同的模型各自独立审，再互相核对对方的理由。两个都同意才执行，否则 Pharness 会停下来问你。

![有风险的步骤由两个不同的模型独立审，再互相核对理由。都同意才执行，否则停下来问你。](docs/assets/managed-review.zh-CN.svg)

命令在**自带的沙箱**里跑：不用安装，不需要 Docker，也没有常驻程序。来了命令才开，在一次性的副本里运行；能读电脑上的文件，但改不了、删不掉副本以外的文件，回答结束就关掉。它改出来的文件会带回来审过再保存，也能撤销。Git、装依赖这类必须动真实文件夹的命令，会先自动备份，点一下就能还原。沙箱只有一个开关。

付款、发布、推送、提权和涉及密码的操作始终由你亲自处理。Windows 上的沙箱拦不住联网和读取；macOS 和 Linux 还会断开外网、挡住密钥目录。

## 使用指南

| 指南 | 内容 |
| --- | --- |
| <a name="为什么做-pharness"></a><a name="2-模型本机助手与开放的笔记格式"></a><a name="3-按项目和对话隔离工作"></a><a name="功能一览"></a><a name="双语界面"></a><a name="文件与文件夹"></a><a name="提示词优化"></a><a name="个人知识库与共享记忆"></a><a name="当前边界"></a>[工作台与功能](docs/readme/workspace.zh-CN.md) | 文件、模型、助手调度与共享记忆 |
| <a name="7-后台桌面操控v011--v012"></a><a name="桌面操控与隐私"></a><a name="首次使用引导"></a><a name="后台定向输入"></a><a name="授权与安全策略"></a><a name="文本掩码与截图脱敏"></a><a name="mcp-接入"></a>[桌面操控](docs/readme/desktop-control.zh-CN.md) | 后台操控、截图脱敏与桌面 MCP |
| <a name="5-本地存储与外发边界"></a><a name="目录权限"></a><a name="数据与隐私"></a><a name="网络与外发边界"></a><a name="本地数据位置"></a><a name="模型-api-key-保护"></a><a name="升级注意"></a>[数据与隐私](docs/readme/privacy.zh-CN.md) | 外发请求、本地存储、密钥与目录授权 |
| <a name="命令行cli"></a>[命令行](docs/readme/cli.zh-CN.md) | 终端、脚本与无界面运行 |
| <a name="连接器"></a>[连接器、Skill 与 MCP](docs/readme/connectors.zh-CN.md) | 登录、服务连接与 MCP 设置 |
| <a name="桌面版与浏览器版差异"></a><a name="1-原生桌面壳与并发-ipc"></a><a name="4-轻量运行环境"></a><a name="6-离线测试与逐版设计记录"></a><a name="桌面架构"></a><a name="自动更新"></a><a name="开发验证与分发"></a><a name="桌面操控自检与冒烟测试"></a><a name="目录结构"></a><a name="与市面产品对比"></a>[安装与开发](docs/readme/development.zh-CN.md) | 源码运行、架构、测试与[打包](docs/packaging.md) |

[逐版设计记录](docs/design/README.md)

## 致谢与授权

- 本机助手调度改编自 [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast)，现已由 Node.js 执行。[`vendor/agent-cast`](vendor/agent-cast) 保留原始 [MIT 授权](vendor/agent-cast/LICENSE)和 [NOTICE](vendor/agent-cast/NOTICE)，原 Python 脚本不再随包分发。
- 桌面打包时会暂存对应版本的 Node.js 运行时授权文件，位于 `src-tauri/runtime/NODE-LICENSE.txt`。
