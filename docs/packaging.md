# Pharness 桌面端打包

打包入口为 [desktop.yml](../.github/workflows/desktop.yml)。手动触发时它是一条测试构建流程，尚无三平台安装验收记录：构建只读仓库内容，在 GitHub Actions 里保留产物 14 天，不创建 Release、不提交代码、不推送仓库。仓库允许的最长保存期需要至少为 14 天。推送 `v*` tag 时，同一工作流在四个平台构建成功后额外运行 `release` 任务创建 GitHub Release（见下文「版本发布与自动更新」）。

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
2. 四个任务独立安装工具，执行测试，准备运行时，检查 SQLite、界面和第三方组件，随后调用 Tauri CLI 构建。某个平台失败时，其余任务继续。
3. 在该次运行的 **Artifacts** 下载对应平台的压缩包。产物名格式为 `Pharness-<目标>-<运行编号>-<尝试次数>`（目标对应 `windows-x64`、`macos-arm64`、`macos-x64`、`linux-x64`），压缩包中含安装文件及 `SHA256SUMS`。Windows 使用 `Get-FileHash -Algorithm SHA256` 核对安装程序。macOS 使用 `shasum -a 256 -c SHA256SUMS`，Linux 使用 `sha256sum -c SHA256SUMS`。校验和用于核对传输完整性。
4. 当前没有配置正式的代码签名证书和公证凭据。向用户正式分发前，需要完成 Windows 签名、macOS 嵌套可执行文件和应用的签名、公证及安装验证。保留 Node 的授权文本和 agent-cast 的 LICENSE 与 NOTICE。

## 本机构建

在当前目标系统原生环境安装 [Tauri 前置工具](https://v2.tauri.app/start/prerequisites/)、Node 24 和 Rust（仓库根目录的 rust-toolchain.toml 固定 1.93.0，rustup 会自动安装）。在仓库根目录执行以下命令。首次安装 CLI 和获取依赖需要联网。

```sh
npm test
node scripts/prepare.mjs
npm exec --yes --package=@tauri-apps/cli@2.13.1 -- tauri build --ci --bundles nsis -- --locked
```

在 macOS 将 `nsis` 换成 `dmg`，在 Linux 换成 `deb,appimage`。产物位于 `src-tauri/target/release/bundle/`。工作流使用 Cargo.lock 锁定 Rust 依赖，Tauri CLI 固定为 `@tauri-apps/cli@2.13.1`，Node 跟踪 24 的兼容版本。严格复现需要同时记录运行器镜像、具体 Node、Rust 和 Tauri CLI 版本。手工构建时请在打包前将对应 Node 版本的完整 LICENSE 放进 `src-tauri/runtime/NODE-LICENSE.txt`。CI 会按实际运行时版本自动补齐该文件。

图标和安装界面配图由 `node scripts/brand-art.mjs` 画出，成品已提交；改了样子才需要重跑。

## 安装验收

- 在没有开发环境、没有预装 Node 的干净系统上安装。确认应用可启动、离线打开本地项目、关闭后子进程退出。首次启动时允许项目列表为空。
- 检查安装资源中的 `runtime/node`（Windows 为 `node.exe`）有执行权限，`apps/projects/` 下服务模块齐全，且 `vendor/agent-cast/` 仅包含 `LICENSE` 与 `NOTICE`（不再随包携带 `cast.py` 等未使用的上游文件）。验证全新安装和从旧版升级都能运行。
- 使用包含中文和空格的两个同名目录。验证任务、对话、草稿互相隔离，重启后可恢复。模拟目录失联和权限拒绝，检查不会改写原项目。迁移前备份应用数据并测试还原。
- 本地协作需要已经安装、登录的助手 CLI；助手调度由随包 Node 执行，不需要 Python 3（Linux 桌面操控另有 Python/AT-SPI 依赖）。桌面环境的 PATH 可能不同于交互式终端。缺少依赖时，应能继续管理本地数据。Linux 系统文件夹选择器依赖 Zenity，缺失时可粘贴绝对路径。
- Linux 应在目标发行版实测 WebKitGTK、FUSE 与文件执行权限。GitHub 下载的压缩包可能丢失 AppImage 的执行权限，运行前检查并按需执行 `chmod +x 文件名.AppImage`。
- 每次验收记录提交号、产物散列、系统版本、CPU 架构、安装、升级、卸载与数据恢复结果。构建成功只能确认生成了安装文件。

## 版本发布与自动更新

桌面版自带更新器（`apps/projects/updater.mjs`，纯 Node，无新增依赖）：启动约 15 秒后及之后每 6 小时查询 `https://api.github.com/repos/Xiranwuxianxi/Pharness/releases/latest`，发现更高版本就在后台下载本平台安装包，校验大小与 SHA-256 后暂存；用户退出应用时由脱离进程的辅助脚本安装，下次启动即为新版本。运行中不安装、不弹窗；没有开应用、只有后台服务时不检查更新，也不为此联网。

### 版本号四处同步

发布前以下四处必须是同一个 `X.Y.Z`（`apps/projects/updater.test.mjs` 断言前三处与 `VERSION` 相等，`release` 任务也会再按 tag 核对一次）：

- `package.json` 的 `version`
- `src-tauri/tauri.conf.json` 的 `version`
- `src-tauri/Cargo.toml` 的 `[package] version`（改后在本机运行一次 `cargo build` 或 `cargo test`，让 `Cargo.lock` 里 `pharness` 的版本同步；CI 使用 `--locked`，不同步会失败）
- `apps/projects/updater.mjs` 的 `export const VERSION`

### 发布前检查

1. 本机 `npm test` 全部通过；`cargo test --locked --manifest-path src-tauri/Cargo.toml` 全部通过（本地需先运行 `node scripts/prepare.mjs` 暂存 `src-tauri/runtime/`，或至少建好该目录，否则 `tauri-build` 找不到资源）。
2. 在待发布提交上手动运行一次 **Desktop packages**，确认三平台四个任务全部成功，并按下文「安装验收」抽查安装包。
3. 可选：在 `docs/releases/vX.Y.Z.md` 写本次更新说明（纯文本）。该文件存在时，内容同时写入 `latest.json` 的 `notes` 和 Release 正文；不存在时 `notes` 为空，Release 正文由 GitHub 自动生成。

### tag 发布流程

```sh
git tag vX.Y.Z        # 与四处版本号一致
git push origin vX.Y.Z
```

推送 tag 会触发 `desktop.yml`：四个构建任务照常产出 artifacts；全部成功后，`release` 任务（`permissions: contents: write`，另需 `actions: read` 才能下载本次运行的 artifacts）依次执行：

1. 校验 tag 去掉 `v` 后与上述四处版本一致，不一致则失败。
2. 用 `gh run download` 下载本次运行、本次尝试的四个 artifacts（`Pharness-<目标>-<运行编号>-<尝试次数>`）。
3. 运行 `node scripts/release-manifest.mjs --tag vX.Y.Z --dir artifacts --out latest.json`：递归扫描 Tauri 产物名 `Pharness_<版本>_x64-setup.exe`、`Pharness_<版本>_aarch64.dmg`、`Pharness_<版本>_x64.dmg`、`Pharness_<版本>_amd64.AppImage`，计算 sha256 与大小；缺任一平台、同一平台出现两个不同文件，或文件名版本与 tag 不符，都会失败。
4. 用 `gh release create vX.Y.Z --verify-tag` 上传全部安装包（含 `.deb`）、`latest.json` 与合并后的 `SHA256SUMS`。

任一平台构建失败都不会创建 Release。修复后请用 **Re-run all jobs** 重跑整次运行：只重跑失败任务会让各 artifact 的尝试次数不一致，`release` 任务会因缺资产而失败（不会发布残缺的 Release）。同名 Release 已存在时 `gh release create` 也会失败，需要先在 GitHub 上删除旧 Release，或改用新版本号。

### `latest.json` 格式

```json
{
  "version": "0.13.0",
  "pubDate": "2026-12-27T00:00:00Z",
  "notes": "本次更新说明（纯文本，可含换行）",
  "assets": {
    "linux-x64": {"name": "Pharness_0.13.0_amd64.AppImage", "sha256": "<64 位小写十六进制>", "size": 123},
    "macos-arm64": {"name": "Pharness_0.13.0_aarch64.dmg", "sha256": "…", "size": 123},
    "macos-x64": {"name": "Pharness_0.13.0_x64.dmg", "sha256": "…", "size": 123},
    "windows-x64": {"name": "Pharness_0.13.0_x64-setup.exe", "sha256": "…", "size": 123}
  }
}
```

实际文件为 2 空格缩进、LF 结尾，`assets` 键按字母排序。文件里只有校验信息和文件名；更新器从 Release API 的 `assets[].browser_download_url` 按文件名查找下载地址，且只接受 `https://github.com/…` 或 `https://….githubusercontent.com/…`。`latest.json` 最大 64 KB，安装包最大 500 MB；版本必须是 `X.Y.Z` 且严格大于当前版本才会下载。

### 三平台退出安装

更新文件放在应用数据目录下的 `updates/`（Windows `%LOCALAPPDATA%\Pharness\updates`，macOS `~/Library/Application Support/Pharness/updates`，Linux `$XDG_DATA_HOME/Pharness/updates`；Unix 上权限为 `0700`）。下载先写 `<版本>/<文件名>.part`，校验通过后才改名并写 `staged.json`。退出时，Rust 宿主向服务请求 `updateExit`，拿到 `{program,args}` 后以脱离进程的方式启动（Windows 用 `CREATE_NO_WINDOW | DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP`，Unix 用独立进程组，标准输入输出均为空），再按原流程关闭服务。请求超过 3 秒或任何一步失败，都会直接退出，不影响关闭。

| 平台 | 方式 | 条件与限制 |
| --- | --- | --- |
| Windows x64 | `powershell.exe -File apply-update.ps1 -AppPid <pid>`：等待应用进程退出（最多 60 秒），再 `Start-Process <安装包> -ArgumentList '/S' -Wait` 静默安装 | 不请求提权，适用于默认的当前用户安装；安装包未签名，用户手动运行时可能出现 SmartScreen 提示 |
| macOS | `/bin/sh apply-update.sh <pid> <Pharness.app 路径>`：等待退出后用 `hdiutil attach` 只读挂载 dmg，`ditto` 复制到同目录的临时名，再替换旧 `.app`（失败时还原旧应用），最后 `hdiutil detach` | `.app` 路径由宿主根据当前可执行文件传入，取不到时不安装。应用未签名、未公证，Gatekeeper 可能要求用户在「系统设置 → 隐私与安全性」中重新允许；应用所在目录必须对当前用户可写（只读卷或需要管理员权限的位置会失败） |
| Linux AppImage | `/bin/sh apply-update.sh <pid> <AppImage 路径>`：等待退出后复制为 `<AppImage>.new`、`chmod +x`，再 `mv -f` 覆盖 | 只有进程环境变量 `APPIMAGE` 非空（由 AppImage 运行时设置）且与下载时记录的路径一致才安装；不提权，AppImage 所在目录需要可写 |
| Linux deb 等 | 不下载、不安装 | `installMode` 为 `manual`，界面只提示到 GitHub Release 页面手动下载；不使用 pkexec/sudo |

辅助脚本把结果写入同目录的 `install.log`（`ok 0` 或 `fail <原因或退出码>`）。下次启动时：当前版本不低于暂存版本即视为安装成功，清理暂存目录，并在状态中给出一次 `lastInstalled`；版本未变且日志记录失败，则删除暂存、报 `error.code = write`，该版本不再自动重试（用户手动「检查更新」可以再试）。

用户可以在设置里关闭自动更新（`updateSetEnabled`），关闭后不自动检查、不下载，退出时也不安装；「忽略此版本」（`updateDismiss`）会删除该版本的暂存，之后只提示更新的版本。

### 回滚

更新器只升级，不降级。需要回滚时，从 GitHub Releases 下载旧版本安装包手动重装（Windows 运行旧版 `-setup.exe`，macOS 用旧 dmg 中的 `.app` 覆盖，Linux 替换 AppImage 或 `sudo apt install ./旧版.deb`），并在设置里关闭自动更新，或对新版本点「忽略此版本」，否则下次检查还会下载新版本。用户数据（SQLite、知识库、密钥）不在安装目录内，重装不影响；跨版本回滚前仍建议先备份应用数据目录。

## 桌面能力冒烟

[desktop-smoke.yml](../.github/workflows/desktop-smoke.yml) 独立于打包流程，在推送 main、PR 以及手动触发时检查三平台桌面适配器：Windows 跑 `scripts/desktop-check.mjs --input`，Linux 在 Xvfb + openbox 下跑 `scripts/desktop-smoke.mjs`（自建 GTK3 测试窗口，核对界面树、脱敏、策略拦截、后台输入/点击/按键调用/滚动与截图，并确认前台窗口和光标不变），macOS 跑 `scripts/desktop-smoke.mjs` 核对能力报告与只读路径的容错。冒烟只验证桌面适配器，不生成安装产物。

## 自动化测试

[test.yml](../.github/workflows/test.yml) 在推送 main、PR 以及手动触发时于 windows-2025、macos-15、ubuntu-22.04 运行 `npm test`（纯 Node，不安装依赖，不碰真实桌面）。打包工作流里也保留同样的测试步骤，作为手动触发时的前置检查。

## 参考

- [GitHub 原生运行器](https://docs.github.com/en/actions/reference/runners/github-hosted-runners)
- [Tauri CLI](https://v2.tauri.app/reference/cli/) 和 [GitHub Actions 构建](https://v2.tauri.app/distribute/pipelines/github/)
- [Linux AppImage 兼容基线](https://v2.tauri.app/distribute/appimage/)
- [GitHub 构建产物](https://github.com/actions/upload-artifact)
