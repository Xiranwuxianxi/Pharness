<h1 align="center">Pharness</h1>

<p align="center"><strong>你的个人 AI 主工作台，带着多个助手一起把事情做完。</strong></p>
<p align="center">桌面端支持 Windows、macOS、Linux · 浏览器版和命令行共用同一份本机数据</p>
<p align="center"><a href="README.md">English</a> · <strong>简体中文</strong></p>
<p align="center"><a href="https://github.com/Xiranwuxianxi/Pharness/releases/latest"><strong>下载 Pharness</strong></a> · <a href="#快速开始">快速开始</a></p>

<p align="center">
  <img src="docs/assets/pharness-hero.webp" width="100%" alt="四个不同的工作单元把各自的成果送到中枢，汇成一份交付物">
</p>

<a name="一眼看懂"></a>

## 核心优势

1. **你提目标，Aevra 带队。** Pharness 默认主动查找本机已有的 AI 助手，比如 Claude Code、Codex、Gemini / Antigravity、Grok、Kimi、OpenCode、Pi、WorkBuddy 和通义千问，再与接入的模型一起协作。主 Agent Aevra 负责拆活、派活、收回核对、合并交付。你可以给它改名。
2. **Aevra 自己也能干活。** 它能按权限在整台电脑上找文件、读 Word、PPT、Excel、PDF 和扫描件，还能先暂存改动再保存，跑命令、查网页、操作桌面应用、安排定时任务。连接器、Skill 和共享记忆也在同一个工作台里。
3. **数据留在本机，托管由你决定。** 工作台数据存在本机，无遥测，零第三方 npm 依赖。[全托管](#全托管)默认关闭，开启后遇到有风险的步骤，要两个不同模型都同意才会执行。

## 工作台界面

**主工作台** — 和 Aevra 对话、切换项目、查看任务进展。

![Pharness 主工作台](docs/assets/screen-main.zh-CN.png)

**多助手协作** — 看任务分给了谁，以及每位助手交回的结果。

![Pharness 多助手协作界面](docs/assets/screen-crew.zh-CN.png)

> 截图用的是示例数据。做网页那张由演示模型作答；协作那张里，三句宣传语由本机的 Claude、Codex、Gemini 真实写出。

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

## Aevra 怎么带队

你把想要的结果告诉 Aevra。它拆分任务，让几位助手并行做，再收回成果安排交叉核对，最后合并并交给你。

![你说目标，Aevra 拆活，几位助手同时做，成果互相核对，最后由 Aevra 合并交付](docs/assets/crew-flow.zh-CN.svg)

本机助手由 Pharness 自研的 Node.js 调度器 `local-agent-cast` 协调。原 agent-cast 的 [MIT 授权与致谢](#致谢与授权)保留在 [`vendor/agent-cast`](vendor/agent-cast)。

## 全托管

全托管**默认关闭**。你亲自确认开启后，允许托管的工作会继续推进，无需每一步都点弹窗。有风险的步骤先由两个不同的模型各自独立审，再互相核对对方的理由。两个都同意才执行，否则 Pharness 会停下来问你。

![有风险的步骤由两个不同的模型独立审，再互相核对理由。都同意才执行，否则停下来问你。](docs/assets/managed-review.zh-CN.svg)

付款、发布、推送、提权和涉及密码的操作始终由你亲自处理。改文件前会保留备份，可以还原。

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
