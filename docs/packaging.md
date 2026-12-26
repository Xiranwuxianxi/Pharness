# Pharness 桌面端打包

打包入口为 [desktop.yml](../.github/workflows/desktop.yml)。这是一条手动测试构建流程，尚无三平台安装验收记录。构建只读仓库内容，在 GitHub Actions 里保留产物 14 天，不创建 Release、不提交代码、不推送仓库。仓库允许的最长保存期需要至少为 14 天。

## 构建矩阵

| 目标 | 原生运行器 | 安装文件 |
| --- | --- | --- |
| Windows x64 | windows-2025 | NSIS 安装程序 `.exe` |
| macOS Apple Silicon | macos-15 | arm64 `.dmg` |
| macOS Intel | macos-15-intel | x64 `.dmg` |
| Linux x64 | ubuntu-22.04 | `.deb` 和 `.AppImage` |

每个平台运行同一个准备脚本。该脚本会复制构建机器正在使用的 Node 可执行文件，因此 macOS 两种架构分别打包。即使只把 Rust 主程序编译成通用二进制，Node 仍是单架构。工作流会核对 Rust 和 Node 的架构。

## 手动触发和下载

1. 将工作流纳入仓库默认分支后，打开 **Actions → Desktop packages → Run workflow**，选择待验证分支。不要在未审查的代码上运行。
2. 四个任务独立安装工具，执行测试，生成应用图标与运行时，检查 SQLite、界面和第三方组件，随后调用 Tauri CLI 构建。某个平台失败时，其余任务继续。
3. 在该次运行的 **Artifacts** 下载对应平台的压缩包。产物名格式为 `Pharness-<目标>-<运行编号>-<尝试次数>`（目标对应 `windows-x64`、`macos-arm64`、`macos-x64`、`linux-x64`），压缩包中含安装文件及 `SHA256SUMS`。Windows 使用 `Get-FileHash -Algorithm SHA256` 核对安装程序。macOS 使用 `shasum -a 256 -c SHA256SUMS`，Linux 使用 `sha256sum -c SHA256SUMS`。校验和用于核对传输完整性。
4. 当前没有配置正式的代码签名证书和公证凭据。向用户正式分发前，需要完成 Windows 签名、macOS 嵌套可执行文件和应用的签名、公证及安装验证。保留 Node 的授权文本和 agent-cast 的 LICENSE。

## 本机构建

在当前目标系统原生环境安装 [Tauri 前置工具](https://v2.tauri.app/start/prerequisites/)、Node 24 和 Rust（仓库根目录的 rust-toolchain.toml 固定 1.93.0，rustup 会自动安装）。在仓库根目录执行以下命令。首次安装 CLI 和获取依赖需要联网。

```sh
npm test
node scripts/prepare.mjs
npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --ci --bundles nsis -- --locked
```

在 macOS 将 `nsis` 换成 `dmg`，在 Linux 换成 `deb,appimage`。产物位于 `src-tauri/target/release/bundle/`。工作流使用 Cargo.lock 锁定 Rust 依赖，Tauri CLI 固定为 `@tauri-apps/cli@2.13.1`，Node 跟踪 24 的兼容版本。严格复现需要同时记录运行器镜像、具体 Node、Rust 和 Tauri CLI 版本。手工构建时请在打包前将对应 Node 版本的完整 LICENSE 放进 `src-tauri/runtime/NODE-LICENSE.txt`。CI 会按实际运行时版本自动补齐该文件。

## 安装验收

- 在没有开发环境、没有预装 Node 的干净系统上安装。确认应用可启动、离线打开本地项目、关闭后子进程退出。首次启动时允许项目列表为空。
- 检查安装资源中的 `runtime/node`（Windows 为 `node.exe`）有执行权限，`apps/projects/` 下服务模块齐全，且 `vendor/agent-cast/` 内包含脚本、场景与授权文本。验证全新安装和从旧版升级都能运行。
- 使用包含中文和空格的两个同名目录。验证任务、对话、草稿互相隔离，重启后可恢复。模拟目录失联和权限拒绝，检查不会改写原项目。迁移前备份应用数据并测试还原。
- 本地协作需要可访问的 Python 3 和已经安装、登录的助手 CLI。桌面环境的 PATH 可能不同于交互式终端。缺少依赖时，应能继续管理本地数据。Linux 系统文件夹选择器依赖 Zenity，缺失时可粘贴绝对路径。
- Linux 应在目标发行版实测 WebKitGTK、FUSE 与文件执行权限。GitHub 下载的压缩包可能丢失 AppImage 的执行权限，运行前检查并按需执行 `chmod +x 文件名.AppImage`。
- 每次验收记录提交号、产物散列、系统版本、CPU 架构、安装、升级、卸载与数据恢复结果。构建成功只能确认生成了安装文件。

## 桌面能力冒烟

[desktop-smoke.yml](../.github/workflows/desktop-smoke.yml) 独立于打包流程，在推送 main、PR 以及手动触发时检查三平台桌面适配器：Windows 跑 `scripts/desktop-check.mjs --input`，Linux 在 Xvfb + openbox 下跑 `scripts/desktop-smoke.mjs`（自建 GTK3 测试窗口，核对界面树、脱敏、策略拦截、后台输入/点击/按键调用/滚动与截图，并确认前台窗口和光标不变），macOS 跑 `scripts/desktop-smoke.mjs` 核对能力报告与只读路径的容错。冒烟只验证桌面适配器，不生成安装产物。

## 自动化测试

[test.yml](../.github/workflows/test.yml) 在推送 main、PR 以及手动触发时于 windows-2025、macos-15、ubuntu-22.04 运行 `npm test`（纯 Node，不安装依赖，不碰真实桌面）。打包工作流里也保留同样的测试步骤，作为手动触发时的前置检查。

## 参考

- [GitHub 原生运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- [Tauri CLI](https://v2.tauri.app/reference/cli/) 和 [GitHub Actions 构建](https://v2.tauri.app/distribute/pipelines/github/)
- [Linux AppImage 兼容基线](https://v2.tauri.app/distribute/appimage/)
- [GitHub 构建产物](https://github.com/actions/upload-artifact)
