# Desktop control

[← Back to Pharness](../../README.md) · [简体中文](desktop-control.zh-CN.md)

<a name="7-background-desktop-control-v011--v012"></a>

## Background desktop control (v0.11 / v0.12)

- **Dedicated virtual input without hijacking your mouse or keyboard**: Assistants interact with target windows through app-level directed input (Windows UI Automation + window messages, macOS Accessibility + PID-targeted events, Linux AT-SPI + window-targeted fallback where permitted), without moving your real cursor or stealing keyboard focus. You keep working in the foreground while the assistant operates its target window in the background.
- **Foreground focus**: Never switches foreground focus, raises windows, or pops up floating overlays. All actions serialize through a single queue.
- **Target verification before coordinate clicks**: On Windows, Linux X11, and macOS, Pharness re-reads the UI tree before each coordinate click and checks that the actual control at the coordinates matches the control evaluated for risk (`expect` protocol); Linux AT-SPI no longer uses `grab_focus`.
- **Privacy controls** block password input and mask recognized ID numbers, bank cards, phone numbers and emails in UI text. Assistants see Local Profile field names and `{{placeholders}}`. Values stay local. By default, screenshots leave the device only after detected regions are overwritten with random noise and solid black. If the regions cannot be located, Pharness sends no image. [See redaction limits](#text-masking-and-screenshot-redaction).
- **Authorize once per conversation**: Choose permissions once on first use per chat (Not allowed / Read-only / Control), after which the assistant executes without per-step prompts. High-risk actions are auto-blocked and audited by default (configurable to confirm-each or allow). Every call is logged locally, and a one-click Stop button halts control immediately.

## Desktop Control and Privacy

Desktop Control (v0.11 / v0.12) lets local assistants inspect windows and UI structure (accessibility trees), capture screenshots, click, type text, press keys, and scroll within conversations you authorize. The default mode is **Confirm per chat** (starting with neither read nor control access): you authorize each chat once (Read-only or Control), after which the assistant operates directly without per-step popups.

### First-Time Onboarding

On first launch, a 4-step guide (shown in the current UI language, English by default) explains what Desktop Control can do, summarizes all built-in protections, and lets you choose an initial mode and authorization for the current chat. Once completed it does not pop up again, and you can reopen it anytime from **Permissions & Settings → Desktop Control → View Guide Again**.

### Background Input

Pharness targets one window at a time. It never moves your cursor or brings that window to the front. If an app rejects background input, the action fails without switching to physical input.

<details>
<summary><strong>Virtual input queue and platform APIs</strong></summary>

- **App-level directed input only**:
  - **Windows**: UI Automation actions (`InvokePattern` / `ValuePattern`, etc.) and window messages (`PostMessage` for mouse, keyboard, and wheel events).
  - **macOS**: Accessibility actions (`AXPress` / `AXValue`) and PID-targeted `CGEventPostToPid` events. Before a click or text input, the adapter re-reads the UI tree and checks the target control’s role and name against `expect`; a mismatch is rejected and no action is sent.
  - **Linux X11**: AT-SPI actions/text, coordinate clicks (re-reading the UI tree to verify the control at the coordinates first), and scrollbar value scrolling. AT-SPI no longer uses `grab_focus` (text inputs requiring focus return `background_unsupported` instead of stealing foreground focus). Only when AT-SPI explicitly reports `not_found` does Pharness fall back to window-targeted `XSendEvent` (and never falls back to synthetic events when the caller verified a specific control via `expect`). Shortcuts use `xdotool --window <id>`.
  - **Linux Wayland**: AT-SPI app-level actions only.
- **Never hijacks your input devices**: Never uses `SendInput`, `SetCursorPos`, `mouse_event`, `SetForegroundWindow`, `AXRaise`, `frontmost`, clipboard paste, `xdotool windowactivate`, XTEST, or `ydotool`/`wtype` (uinput virtual devices). Your physical cursor does not move and keyboard focus is not stolen.
- **Never disrupts your screen**: Never activates foreground windows, raises background windows, or shows floating widgets. Screenshots use `PrintWindow` / `screencapture -l` / window capture without raising the target window. Pharness's own status bar and confirmation dialog stay strictly inside the Pharness window.
- **Single virtual input queue**: All control actions execute sequentially through one queue (at most one active action at a time). Target windows are specified by `windowId` or remembered as the virtual target via `focus_window` (`focus_window` only records the target and never activates an OS window).
- **No fallback to physical simulation**: When a target application does not respond to directed background input (for example, some browsers, Electron/UWP apps, games, canvas-based apps, or controls lacking accessibility support), Pharness returns a clear error and **never** falls back to methods that take over your mouse, keyboard, or foreground.

</details>

<details>
<summary><strong>Platform support, permissions and verification results</strong></summary>

| Platform | Read (Windows / UI Tree / Screenshots) | Background Control Input | Required Permissions or Dependencies |
| --- | --- | --- | --- |
| **Windows** | Window enumeration, UI Automation tree, `PrintWindow` capture | UIA actions + `PostMessage` mouse/keyboard/wheel messages | No extra install required. Elevated windows inaccessible to UIA fail honestly without bypassing UAC or secure desktops. |
| **macOS** | `CGWindowListCopyWindowInfo`, read-only System Events UI tree, `screencapture -l` | `AXPress` / `AXValue` + `CGEventPostToPid` targeted events | Built-in `osascript` and `screencapture`; requires granting Accessibility and Screen Recording permissions in System Settings → Privacy & Security (`status` provides guidance). |
| **Linux X11** | `wmctrl` / `xdotool` window list, AT-SPI UI tree (requires `python3`, `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`), ImageMagick `import` (or `scrot` / `gnome-screenshot`, though the latter two cannot capture by background window ID) | AT-SPI actions/text (no `grab_focus`), coordinate click with UI-tree verification, scrollbar scrolling; falls back to `python3` `XSendEvent` (click/scroll) or `xdotool type --window <id>` (text) only when AT-SPI explicitly reports `not_found` and no specific control was verified; shortcuts via `xdotool key --window <id>` (some apps ignore synthetic keys) | X11 session (`DISPLAY` set, non-Wayland); `wmctrl`, `xdotool`, ImageMagick `import` (or `scrot`/`gnome-screenshot`), `python3` (required for `XSendEvent`), optional `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core` (required for UI tree, password detection, and AT-SPI control); `status` lists missing tools explicitly. |
| **Linux Wayland** | Full-screen capture via `grim` or `gnome-screenshot` only | AT-SPI app-level click/text only (requires `python3`, `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`) | Wayland session (`WAYLAND_DISPLAY` or `XDG_SESSION_TYPE=wayland`); `grim` or `gnome-screenshot`, optional AT-SPI packages. Does not support window listing, UI tree, window targeting, coordinate clicks, global keys, or scrolling; `status` reports this honestly and recommends X11. |

- The **Windows** adapter has been verified both locally and in CI (`node scripts/desktop-smoke.mjs` creates two WinForms windows—a foreground window and a non-activating target window—and verifies capability reporting, window enumeration, UI tree, password/phone masking, screenshot redaction, high-risk blocking, background click/type/key/scroll, and zero foreground/cursor theft via a 20 ms watchdog using `GetLastInputInfo`; `node scripts/desktop-check.mjs --input` runs an additional interactive background-input check).
- The **Linux X11** adapter has been verified in GitHub Actions under Xvfb + openbox using two self-created GTK3 test windows (`node scripts/desktop-smoke.mjs`, see [.github/workflows/desktop-smoke.yml](../../.github/workflows/desktop-smoke.yml)), verifying UI tree, redaction, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor—but has **not yet been verified on a physical Linux desktop**.
- The **macOS** adapter is implemented using the system APIs above and passes offline simulation self-tests plus CI TCC-tolerant read-only checks (`status` capability report, `listWindows` returning 0 windows, and structured error handling on `screenshot`), but has **not yet been verified on a real macOS desktop**.

</details>

### Authorization and Security Policy

In **Permissions & Settings → Desktop Control**, choose Off, **Confirm per chat** (default), Read-only by default or Control by default. A chat grant takes precedence. With the default setting, choose Not allowed, Read-only or Control on first use. Ordinary actions then run without repeated prompts.

| Minimum access | Operations |
| :--- | :--- |
| **Always available** | Stop all desktop activity with `stop_desktop`. |
| **Read-only** | Check status, list windows, inspect UI trees, take screenshots and read profile field names. |
| **Control** | Select a target window, click, type, press keys and scroll. |

**High-risk actions** are blocked and logged silently by default. Select **Confirm each** for an in-app prompt that cancels after 60 seconds, or **Allow** to run the action and keep an audit record. Any of these conditions can trigger the policy.

- **Text or click targets** contain keywords such as password, verification code, payment, transfer, delete, format or reset.
- **Keys** include Enter, Delete, Backspace or a non-navigation shortcut with Ctrl, Alt or Cmd.
- **Sensitive windows** include System Settings, Control Panel, Registry Editor, Terminal, PowerShell, Task Manager and banking or payment pages.

**Target checks, safeguards and audit log**

- **Target verification before coordinate clicks (`expect` protocol, v0.12)**: On Windows, Linux X11, and macOS, Pharness reads the live UI tree before each coordinate click and determines the smallest enabled, visible control containing the point. The adapter must verify that the actual target matches the risk-evaluated control (`expect`) before dispatching:
  - On **Windows**, verification traverses UIA starting from the actual child window receiving the message (not screen z-order `FromPoint`, which can hit overlapping windows).
  - On **Linux X11**, AT-SPI skips hidden/disabled subtrees, disambiguates multi-window PIDs by `wmctrl` geometry (returning `ambiguous` when inconclusive), and checks password fields across all windows of the same PID.
  - On **macOS**, the adapter re-reads the current UI and compares role and name using the same format as the UI tree. When `expect` is `null`, only the window itself may be clicked; if the tree cannot be read, a coordinate click is allowed only for a window-level target.
  - If the UI changed or verification cannot succeed, Pharness rejects the click (`stale_ref` / `unverified` / `background_unsupported`) without clicking or falling back.
  - **Known limits**: UI trees are capped at depth 6 / 1000 nodes (deeper controls should be clicked by element `ref`); Windows coordinate clicks add ~1 s for the live UI tree check; GTK3 icon buttons may expose smaller child image controls (use element `ref`). See [docs/design/v0.12.md](../design/v0.12.md).
- **Always blocked**: Password fields (`password:true` / `IsPassword` / `AXSecureTextField`) always report empty values and block any text input **regardless of settings**. UAC prompts, lock screens, and other secure system desktops are always rejected. Assistants cannot operate Pharness's own window (preventing self-approval of permissions or confirmations).
- **Pause for sign-in and verification**: Before any click, text input, or key press—and after reading a UI tree—if the target window is clearly on a sign-in, password entry, two-factor verification, or human verification (CAPTCHA) screen, Pharness skips the action, tells the model to let you finish, and shows the window title, reason, and a **Continue** button in the chat. The next step runs only after you click **Continue** or the screen no longer matches. Detection checks only the current target window's title, password-field roles, and visible control labels (ignoring body text, document prose mentioning "password", or a single standalone "Sign in" button on a normal page). Reads and screenshots keep existing redaction rules and never try to bypass verification.
- **One-click Stop and Esc control reclaim**: Clicking **Stop** on the status bar halts desktop control immediately and cancels pending confirmations. While the assistant is actively operating the computer, pressing physical **Esc** immediately triggers Stop—canceling queued and in-flight actions—on Windows (passive low-level keyboard hook inside the existing daemon process, without swallowing Esc and excluding injected keys) and macOS (hardware HID key state via `CGEventSourceKeyState`, requiring no extra permissions). Listening also covers the gaps between steps of the same reply (for up to two minutes after the last step) and ends within seconds once the reply is finished, with no lingering background process. During that time, pressing Esc in any other window takes back control too. While active on supported platforms, the status bar displays "Press Esc anytime to take back control"; if the listener fails, it reports "Esc unavailable" while keeping the **Stop** button; Linux honestly reports unsupported and hides the prompt. Resuming always requires clicking **Resume** inside Pharness.
- **Local audit log**: Every call (including denied, blocked, and cancelled calls) is recorded in the local `desktop_audit` table with timestamp, chat, operation, risk level, decision, target window, and summary—never storing raw sensitive values (`type` logs placeholder syntax only; keyword-matched text is truncated). Keeps the most recent 1,000 entries and can be cleared in Settings.

### Text Masking and Screenshot Redaction

- **Password fields**: Password node `value` in UI trees is always empty; any attempt to type into a password field is blocked outright.
- **UI text and window titles**: Before returning `get_ui_tree`, `list_windows`, or screenshot metadata, the harness masks ID numbers (last 4 digits kept), bank card numbers (last 4 digits kept), phone numbers (first 3 and last 4 kept), emails (first character of username + `•••`), and any text matching or containing a Local Profile value (replaced with `•••`). Models never see the raw strings.
- **Local Profile (`field -> value`)**: Store entries such as `address`, `id_number`, or `card` in Settings. Values remain strictly in local SQLite, and `profile_fields` exposes **only field names**. When asking an assistant to enter data, it passes `{{address}}` placeholders that Pharness substitutes locally right before typing into the target window—real values never appear in model outputs, tool results, confirmation previews, or audit logs.

| Screenshot mode | What the assistant receives |
| :--- | :--- |
| **Keep local only** (`off`) | No image. Choose this for canvases, images, videos, games or apps without reliable accessibility data. |
| **Redact sensitive areas before sending** (`redacted`, default) | A redacted PNG with `redacted: true` and the number of boxes covered. If the UI tree or window bounds are unavailable or the PNG format is unsupported, only explanatory metadata is sent. This includes Wayland and Linux without AT-SPI. |
| **Send original image** (`full`) | The unredacted image. Settings displays a red warning. |

**Redaction is irreversible.** Pharness decodes the PNG locally and uses the window's accessibility tree to locate password fields, ID/card/phone/email matches, Local Profile values and non-empty text inputs. It maps each box to the image at the current DPI, expands it by 4 px and overwrites the pixels with random bytes followed by solid opaque black (`#000000`). The output contains none of the original pixels from those boxes.

The latest 200 originals stay in `<dataDir>/desktop/captures/<uuid>.png` (directory `0700`, files `0600`). The app renders thumbnails locally.

**Limits** depend on what the accessibility tree exposes. Sensitive content drawn inside images or canvases may go undetected. Pattern masking and profile matching cannot guarantee complete data loss prevention. For sensitive work, disable Desktop Control or keep **Confirm per chat**.

### MCP Integration

The desktop edition opens a random `127.0.0.1` port and stores its IPC token in `<dataDir>/desktop/ipc.json` (`0600`). The MCP entry point, `apps/projects/desktop-mcp.mjs`, uses newline-delimited JSON-RPC 2.0 over stdio.

Pharness passes the active conversation ID to the CLI in `PHARNESS_CHAT`. Each call is subject to that chat's permissions and policy. Invalid tokens, unauthorized chats and cross-chat calls are rejected. When the app is closed, the background service provides this endpoint instead.

| Purpose | MCP tools |
| :--- | :--- |
| **Inspect** | `desktop_status`, `list_windows`, `get_ui_tree`, `screenshot`, `profile_fields` |
| **Control** | `focus_window`, `click`, `type_text`, `press_key`, `scroll` |
| **Stop** | `stop_desktop` |

<details>
<summary><strong>Register the MCP server in Claude Code or another CLI</strong></summary>

Register the MCP server in your local CLI assistant (replace `<install-dir>` with your Pharness installation or repository directory):

```sh
# Claude Code
claude mcp add pharness-desktop -- node "<install-dir>/apps/projects/desktop-mcp.mjs"
```

```jsonc
// Equivalent config for other MCP stdio assistants (OpenCode / dsh, etc.)
{ "mcpServers": { "pharness-desktop": { "command": "node", "args": ["<install-dir>/apps/projects/desktop-mcp.mjs"] } } }
```

</details>
