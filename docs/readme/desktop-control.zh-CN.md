# 桌面操控

[← 返回首页](../../README.zh-CN.md) · [English](desktop-control.md)

<a name="7-后台桌面操控v011--v012"></a>

## 后台桌面操控（v0.11 / v0.12）

- **独立虚拟键鼠**：助手对窗口的操作走应用级定向输入（Windows 的 UI Automation 与窗口消息、macOS 的辅助功能与定向进程事件、Linux 的 AT-SPI 与受控定向窗口回退），不移动真实光标、不抢键盘焦点；你在前台用自己的键鼠干活，它在后台操作它的窗口，互不干扰。
- **前台保持不变**：不主动切换或置顶窗口，不显示悬浮窗；所有输入动作经同一条串行队列执行。
- **坐标点击先核对目标控件**：Windows、Linux X11 和 macOS 在按坐标点击前重新读取实时界面树，核对坐标处实际控件与风险评估时的控件一致（`expect` 协议）；Linux AT-SPI 不再调用 `grab_focus`。
- **敏感信息保护**：密码框禁止输入；界面文本里的身份证、银行卡、手机号、邮箱自动打码；本地资料夹的值只留在本机，助手只见字段名和 `{{占位符}}`；默认模式下，发送截图前先把识别出的敏感区域用随机噪声覆写再纯黑涂黑（不是马赛克，不可还原），原图只留本地，定位不了敏感区域就不发图。[查看脱敏局限](#文本掩码与截图脱敏)。
- **授权一次就够**：每个对话首次使用时选一次授权（不允许 / 只读 / 可操作），之后助手直接执行，不再逐次弹窗；高危动作默认由 Pharness 自动拦截并记审计，也可在设置里改成逐次确认或放行。所有动作写入本地审计，随时一键停止。

## 桌面操控与隐私

桌面操控（v0.11 / v0.12）让本机助手可以在你授权的对话里操作桌面：查看窗口列表与界面结构（可访问性树）、截图、点击、输入文字、按快捷键和滚动。默认模式为**按对话确认**（初始无读/写权限），每个对话首次使用时由你授权一次（只读或可操作），之后助手直接执行，不再每一步弹窗。

### 首次使用引导

首次启动会弹出一次四步引导（随当前界面语言显示，v0.13 起默认英文），讲清桌面操控能做什么、内置保护机制，并让你选一次初始模式；单个对话的授权在输入框旁的「权限」里改；完成后记住不再弹出，设置里可随时点「重新查看引导」。

### 后台定向输入

Pharness 每次只向一个目标窗口发送操作，不移动真实光标，也不把目标窗口切到前台。应用不支持后台定向输入时，操作会失败，不会退回物理键鼠模拟。

<details>
<summary><strong>虚拟输入队列与各平台调用方式</strong></summary>

- **只用应用级定向输入**：
  - **Windows**：UI Automation 动作（`InvokePattern`/`ValuePattern` 等）与窗口消息（`PostMessage` 的鼠标/键盘/滚轮消息）。
  - **macOS**：辅助功能动作（`AXPress`/`AXValue`）与 `CGEventPostToPid` 定向到目标进程的事件；点击和输入前按 `expect` 重新读取界面树，核对目标控件的角色和名称，不一致则拒绝且不执行动作。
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
- **Linux X11** 适配器已在 GitHub Actions 的 Xvfb + openbox 会话里用两个 GTK3 测试窗口实测（界面树、脱敏、策略拦截、AT-SPI 点击与滚动、文本框拒绝抢焦返回 `background_unsupported`、按键调用、截图，且前台窗口和光标不变，见 [.github/workflows/desktop-smoke.yml](../../.github/workflows/desktop-smoke.yml)），但**尚未在实体 Linux 桌面验收**。
- **macOS** 适配器按上述系统能力实现并通过离线模拟自测，CI 上验证了能力报告、窗口枚举（返回 0 个窗口）与只读截图路径的结构化容错，**尚未在真实 macOS 桌面实测**。

</details>

### 授权与安全策略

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

- **坐标点击先核对控件（`expect` 协议，v0.12）**：在 Windows、Linux X11 和 macOS 上，每次按坐标点击前，Pharness 重新读取实时界面树（不使用过期缓存），找出包含该点的最小可用、未隐藏控件，要求适配器核对实际目标与风险评估时的控件一致（`expect`）后才投递：
  - **Windows** 从实际接收点击消息的子窗口出发用 UIA 逐层核对（不用按屏幕叠放顺序取元素的 `FromPoint`，避免目标被遮挡时误判上层窗口）。
  - **Linux X11** 的 AT-SPI 跳过隐藏与不可用子树，同 PID 多窗口按 `wmctrl` 几何消歧（无法确定时返回 `ambiguous` 而不猜测），且密码框检测覆盖同一 PID 的全部窗口。
  - **macOS** 在真正点击或输入前，用当前界面按与读取界面树相同的角色、名称格式重新取到目标控件再比较；`expect` 为 `null` 时只允许点在窗口本身，读不到界面树时也只有窗口级目标才允许坐标点击退路。
  - 界面已变化或无法核对时直接拒绝（返回 `stale_ref` / `unverified` / `background_unsupported`），不执行动作、不退回其他点击方式。
  - **已知限制**：界面树有深度 6 / 1000 节点上限，超深控件按坐标点击会被拒绝，请改用控件编号 `ref`；Windows 每次坐标点击多读一次实时界面树约增加 1 秒耗时；GTK3 图标按钮可能暴露更小的子图片控件（需改用 `ref`）。详见 [docs/design/v0.12.md](../design/v0.12.md)。
- **永远阻止**：密码框（`password:true` / `IsPassword` / `AXSecureTextField`）值始终为空，禁止向密码框输入任何文本，**任何设置下都不可放行**；UAC/锁屏等系统安全桌面直接拒绝；助手不能操作 Pharness 自己的窗口（防止替用户点授权或确认）。
- **登录与验证码自动暂停**：每次执行点击、输入、按键前以及读取界面树后，若目标窗口明显处于登录、输入密码、两步验证或人机验证，Pharness 不执行动作，返回「请你来完成」给模型，并在对话中显示暂停的窗口名、原因与「继续」按钮；用户处理完点「继续」或离开该验证界面后才能继续下一步。判断只依据当前目标窗口标题、密码框角色与可见控件文字，不扫描正文内容，普通页面上单个「登录」按钮或文档正文提到「密码」不会误停；读取与截图仍照原有脱敏规则，绝不尝试绕过验证。
- **一键停止与 Esc 收回控制**：状态条上的停止按钮立即停止桌面操控并取消待确认动作；在 AI 正在操作电脑期间，Windows（复用常驻适配器进程的低级键盘钩子，被动监听、不吞按键、排除注入按键）和 macOS（读取硬件 HID 按键状态 `CGEventSourceKeyState`，不申请额外权限）支持按实体 **Esc** 立即收回控制、取消排队与在途动作。同一轮回答里两步之间也在监听（最后一步之后最多两分钟），这一轮结束后几秒内关闭，不留后台进程；这段时间在别的窗口按 Esc 同样会收回控制；状态条在支持且操作中时提示「按 Esc 可随时收回控制」，监听失败时如实提示「Esc 不可用」但仍保留停止按钮，Linux 如实返回不支持且界面不展示无效提示。停止或收回后需你在 Pharness 中手动点「恢复」。
- **本地审计**：每次调用（包括被拒绝、被拦截、被取消）写入本地 `desktop_audit` 表——时间、对话、操作、风险级别、结论、目标窗口与摘要；不记录输入的真实敏感值（`type` 只记占位符原文，命中敏感词只留开头截断）；最多保留最近 1000 条，可在设置里清空。

### 文本掩码与截图脱敏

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

### MCP 接入

桌面版启动时在 `127.0.0.1` 随机端口开启本机 IPC 端点，令牌写入 `<数据目录>/desktop/ipc.json`（`0600`，仅当前用户可读）。MCP 入口为 `apps/projects/desktop-mcp.mjs`，通过标准输入输出传输逐行分隔的 JSON-RPC 2.0 消息。

Pharness 派发本机助手时会用 `PHARNESS_CHAT` 传入当前对话编号。每个调用都受该对话的授权与策略约束，未授权对话、错误令牌或跨对话调用都会被拒绝。没有开应用时，后台服务同样提供这个入口。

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
