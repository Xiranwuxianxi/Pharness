# 安装、架构与开发

[← 返回首页](../../README.zh-CN.md) · [English](development.md)

## 快速开始

在仓库根目录运行下方命令。**桌面版、浏览器版和命令行功能一样**，共用一个后台和同一份数据，一边改了另外两边马上看到。

### 浏览器版

需要 **Node.js 24** 或更高版本：

```sh
npm start
```

浏览器会自动打开并登录。应用已经开着时，在任意对话里输入 `/web`，或在终端运行 `pharness web`，打开的是同一个 Pharness。地址通常是 `http://127.0.0.1:4860`，可以收藏；端口被占用时会换一个。

服务只监听 `127.0.0.1`。打开链接里的口令两分钟内有效、只能用一次；登录后记在这个浏览器里，30 天不用才失效。远程机器用 SSH 转发端口：在远程运行 `pharness web link`，本机执行 `ssh -L 4860:127.0.0.1:4860 <主机>`，再打开给出的地址。

### 桌面版

准备好 **Node.js 24**。桌面壳基于 Rust + Tauri 2。仓库根目录的 `rust-toolchain.toml` 固定了 **Rust 1.93.0**，`rustup` 会按该版本自动安装。准备好平台所需的 [Tauri 2 前置构建依赖](https://v2.tauri.app/start/prerequisites/) 后运行：

```sh
npm run desktop
```

该命令会先执行 `node scripts/prepare.mjs` 暂存当前平台的 Node 24 运行时与应用图标，再启动桌面应用。

在已有调试产物的 Windows 开发机上，也可以直接从 `src-tauri/target/debug/` 启动 `pharness.exe`；启动时请保留同目录的 `runtime`、`apps` 和 `vendor` 资源目录。

### 桌面版与浏览器版差异

| 能力 | 桌面版（`npm run desktop` / 安装包） | 浏览器版（`npm start` / `server.mjs`） |
| --- | --- | --- |
| **项目空间、任务、历史对话、草稿、导出** | 支持 | 支持 |
| **个人知识库与共享记忆** | 支持 | 支持 |
| **双语界面（SQLite `prefs.lang`）** | 支持（共享） | 支持（共享） |
| **模型连接、自动路由与提示词优化** | 支持 | 支持 |
| **Bot、连接器、工作台、右侧网页面板** | 支持 | 支持 |
| **本机 CLI 助手派发（Node.js）** | 支持 | 支持 |
| **桌面操控与本机 MCP IPC** | 支持 | 支持 |
| **自动更新（GitHub Releases）** | 支持（受平台限制） | 应用开着时能查看和下载，安装在应用里点 |
| **托盘、关闭按钮行为** | 支持 | 不适用 |

## 核心优势

文中的 v0.8 等标记对应[逐版设计记录](../design/README.md)，桌面安装包另有独立的发布版本号。

<a name="1-原生桌面壳与并发-ipc"></a>

### 原生桌面壳与并发 IPC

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

> 单请求多出零点几毫秒的协议编号开销，换来慢请求期间界面操作不再被整段阻塞。详见 [v0.8 设计与实测记录](../design/v0.8.md)。

<a name="4-轻量运行环境"></a>

### 轻量运行环境

- **不打包浏览器内核**：Tauri 2 复用操作系统 WebView，不把一整套 Chromium 塞进安装包。
- **直接复用 CLI**：`apps/projects/cast.mjs` 与 `assistants-*.mjs` 通过 Node.js 直接调用本机已安装的助手 CLI，不额外部署调度服务，也不再依赖 Python 脚本。`vendor/agent-cast` 仅保留上游 `LICENSE` 与 `NOTICE` 以履行 MIT 署名义务。
- **依赖克制、数据简单**：打包只通过 `scripts/prepare.mjs` 暂存一个 Node 24 运行时，双语界面与自动更新均未新增任何 npm 或 Rust 第三方依赖；工作记录保存在 SQLite，核验后的笔记和附件保存在本地笔记目录。

<a name="6-离线测试与逐版设计记录"></a>

### 离线测试与逐版设计记录

核心存储、路由、并发 IPC、提示词优化、知识库、桌面隐私与安全策略、双语覆盖与打包校验均有离线自动化测试覆盖，且 Rust 宿主端也有对应单元测试，并配有三平台 GitHub Actions 工作流。每一次架构取舍与版本变更均沉淀在 [docs/design/README.md](../design/README.md)，行为可核对、边界可追溯。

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

浏览器版由同一个后台提供：应用开着时用应用的后台，没开时 `npm start` 或 `pharness web` 会启动一个。应用打开后会接手这个后台，关闭后再交还。

## 自动更新

v0.13 的自动更新功能没有引入新依赖，使用 GitHub Releases（`Xiranwuxianxi/Pharness`）。发布约定与打包细节见 [docs/design/v0.13.md](../design/v0.13.md) 与 [docs/packaging.md](../packaging.md)。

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
| **macOS（`.dmg`）** | 支持 | 退出后只读挂载 `.dmg` 并替换目标 `.app` 应用包（先写同目录临时路径再替换，失败保留旧版）。当前构建只有本地（ad-hoc）签名，**没有苹果开发者证书，也未公证**，可能被 Gatekeeper 拦截。 |
| **Linux（AppImage）** | 有条件支持 | 仅在以 AppImage 方式运行且进程存在 `APPIMAGE` 环境变量时支持退出后自动替换原 AppImage，不进行提权。 |
| **Linux（`.deb` 等其他格式）** | 不支持（手动） | 不调用 `sudo`/`pkexec` 提权安装；在手动安装模式（`installMode === 'manual'`）下仅提示前往 GitHub Release 页面手动下载。 |
| **没有开应用的浏览器版** | 不支持 | 后台单独运行时不检查更新、不为此联网，也不显示更新入口。 |

</details>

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

- 桌面端三平台构建、打包工作流（[.github/workflows/desktop.yml](../../.github/workflows/desktop.yml)）与安装验收说明见 [docs/packaging.md](../packaging.md)。
- 各版本设计取舍、迁移细节与实测记录见 [docs/design/README.md](../design/README.md)。

### 桌面操控自检与冒烟测试

```sh
node scripts/desktop-check.mjs
```

脚本会列出平台能力、窗口、界面树节点数和目标窗口的截图信息（宽高、脱敏状态与原图字节数）。

- **Windows** 会打开一个不激活的临时测试窗口并校验脱敏与涂黑，加 `--input` 还会执行后台输入测试，并核对测试窗口是否始终未被切到前台、真实光标是否在无人操作时保持未移动。
- **macOS 与 Linux** 只对当前前台窗口做只读检查（`--input` 仅在 Windows 生效），运行前请先按[桌面操控与隐私](desktop-control.zh-CN.md#桌面操控与隐私)中的平台说明授权或安装依赖。
- **离线模拟**不接触真实桌面，运行命令为 `node --test scripts/desktop-platform-selftest.mjs`，已随 `npm test` 一起运行。

跨平台桌面适配器完整冒烟脚本：

```sh
node scripts/desktop-smoke.mjs
```

- **Windows**：自建两个 WinForms 窗口（前台窗口 + 不激活目标窗口），核对能力报告、窗口枚举、界面树、口令与电话掩码、截图脱敏、高危拦截、元素/坐标点击、输入、按键、滚动，并由后台监视进程核对前台窗口与光标未被劫持。
- **Linux X11**：自建两个 GTK3 测试窗口，核对能力报告、界面树、脱敏、策略拦截、AT-SPI 点击与滚动、非聚焦文本框返回 `background_unsupported`、按键调用与截图，并确认前台窗口和光标始终不变（需要 `python3-gi`、`gir1.2-gtk-3.0`、`gir1.2-atspi-2.0`、`at-spi2-core`、`xdotool`、`wmctrl`、ImageMagick `import` 与窗口管理器；无实体显示器时还需 `xvfb` 与 `dbus-x11`）。
- **macOS**：核对 `status`、`listWindows` 与 `screenshot` 的结构化容错路径（无 TCC 权限的 CI 运行器也能安全运行）。

GitHub Actions 的 [.github/workflows/desktop-smoke.yml](../../.github/workflows/desktop-smoke.yml) 会在推送到 `main`、PR 以及手动触发时在三平台运行桌面适配器检查（Windows 跑 `desktop-smoke.mjs` + `desktop-check.mjs --input`，Linux 在 Xvfb + openbox 下跑 `desktop-smoke.mjs`，macOS 跑 TCC 容错 `desktop-smoke.mjs`）；[.github/workflows/test.yml](../../.github/workflows/test.yml) 在同一时机于三平台运行 `npm test`。

## 目录结构

```text
.
├── apps/projects/            # 本地 Node.js 24 后端、SQLite 存储、模型路由/网关、
│   ├── desktop/              #   提示词优化、知识库/共享记忆、桌面操控与 MCP 服务、
│   └── public/               #   前端界面（含 i18n.js、backend-en.js）与自动化测试
├── src-tauri/                # Rust + Tauri 2 原生桌面壳与打包配置
├── scripts/                  # 运行时与图标暂存、助手发现、桌面自检与冒烟脚本
├── vendor/agent-cast/        # 仅保留 MIT LICENSE 与 NOTICE 署名；运行时调度不调用
├── docs/                     # 打包说明（packaging.md）、设计记录（design/）与 README 插图（assets/）
└── .github/workflows/        # 三平台测试（test.yml）、桌面冒烟（desktop-smoke.yml）、打包（desktop.yml）
```

## 与市面产品对比

各产品的中性特点对照见[产品特点对照文档](../harness-comparison.md)（[English](../harness-comparison.en.md)）；更广泛的历史分类资料保留在 [docs/compare.md](../compare.md)。

对比文档也讨论了后续规划，当前已实现的能力见[功能一览](workspace.zh-CN.md#功能一览)。
