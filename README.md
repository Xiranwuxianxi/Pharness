# Pharness

English | [简体中文](README.zh-CN.md)

A local-first personal agent workspace. Manage project folders, tasks, and conversation history in a controlled desktop environment, connect local CLI assistants and OpenAI-compatible model services in one place, curate a verifiable personal knowledge base, and optionally connect a read-only shared memory repository (AgentsMemory).

---

## Why Pharness

When working daily across multiple code directories, several model APIs, and multiple local AI CLI assistants, a practical gap quickly shows up: there are plenty of tools on the market, yet very few can reliably serve as a primary workspace.

Four recurring problems stand out:

- **Not fast enough**: Picking a folder, scanning local assistants, or waiting on a model endpoint freezes the UI and queues local actions behind slow work.
- **Not compatible enough**: Tools either lock you into a single model vendor and cloud platform, force a different workflow for every local CLI assistant, or trap your accumulated notes in a proprietary format.
- **Fragmented management**: Project directories, task tracking, conversation history, drafts, folder permissions, prompt refinement, and long-term notes are scattered across tools—switching projects causes cross-talk, and folder access boundaries for assistants are vague.
- **Heavy and cumbersome**: Many desktop apps bundle an entire browser engine and stack layers of heavy dependencies, consuming disk and memory while costing more effort to configure and maintain than the actual work.

Rather than patching around these compromises, Pharness is built from scratch with a local-first, self-reliant, user-controlled design: from the native desktop shell and local IPC protocol to the SQLite storage layer, model routing, assistant integration, desktop control, and lightweight self-updating—everything is integrated around real daily workflows without cloud hosting or giving up control.

---

## How It Compares

See [docs/compare.md](docs/compare.md) (in Chinese) for a comparison with OpenClaw, Claude Code, Codex, Cursor, GitHub Copilot, Google Antigravity, Devin, Manus, WorkBuddy, Doubao Work, Qwen Work, AnythingLLM, Open WebUI, Cherry Studio, Jan, Dify, n8n, and others.

---

## Core Strengths

### 1. Fast: Native Desktop Shell + Non-Blocking Concurrent IPC

- **Lean foundation**: The desktop shell is built with Rust + Tauri 2, reusing the operating system's built-in WebView instead of bundling Chromium. The backend is a local Node.js 24 service listening only on a random `127.0.0.1` port, persisting directly to local SQLite with zero cloud dependency.
- **Non-blocking concurrency**: v0.8 rewrote the IPC protocol between the desktop shell and the local service—one JSON object per line delimited strictly by `\n`, tagged with request IDs so responses can return out of order. Slow operations (choosing a folder, discovering assistants, connecting to model endpoints) no longer block other UI requests, while same-class operations (such as connecting/disconnecting models, folder selection, and assistant discovery) still preserve order to prevent state races.
- **Ready on launch**: Startup performs no blocking network calls and no key decryption. Saved model connections and model catalogs load directly from local SQLite; API keys are decrypted from OS storage only on the first actual model call.

Measured v0.8 benchmarks (Windows 11, Node 24.19, debug build, isolated data directory, in milliseconds):

| Benchmark Scenario | Before | After |
| --- | ---: | ---: |
| Desktop: 20 concurrent `state` requests during a 3 s slow request (slowest) | 3079 ms | 55 ms |
| Node service: 20 concurrent `state` requests during a 2 s slow request (slowest) | 2066 ms | 36 ms |
| Desktop single-request latency (p50 / p95) | 3.4 / 4.6 ms | 3.8 / 5.4 ms |
| Node service single-request latency (p50 / p95) | 0.22 / 0.39 ms | 0.26 / 0.43 ms |

> Note: A fraction of a millisecond in request-ID framing overhead eliminates multi-second UI stalls during slow operations. See [v0.8 design and benchmark notes](docs/design/v0.8.md).

### 2. Compatible: No Lock-In to Model Vendors, Local Assistants, or Note Formats

- **Model endpoints**: Compatible with any OpenAI-style text API exposing `/models` and `/chat/completions`. Import a base URL and API key once to auto-discover models and store them locally across restarts. Supports multiple providers side by side (disambiguating identically named models by provider), manual model additions, routing attribute edits, enable/disable, deletion, and refresh reconciliation. On `401`/`403`, connections are automatically marked expired, keys are cleared, and routing skips them; on `404`/`410`, removed models are dropped from the catalog. Tasks are auto-routed by tier, with last-request token usage and latency displayed.
- **Local assistants**: Bundles [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast) (MIT license) to work with Claude Code, DeepSeek Harness, Gemini / Antigravity, OpenCode, and other local CLI assistants. Assistant discovery and availability are evaluated separately; Pi supports read-only plain-text direct calls when ACP is unavailable. Execution relies on a local Python 3 installation and each assistant's own installation and login.
- **Knowledge base**: After verification, notes and local attachments are written directly into an Obsidian Vault as standard Markdown. Even if you close or stop using Pharness, your notes remain standalone and portable with no proprietary lock-in.

### 3. Organized: Projects, Conversations, Permissions, and Knowledge in Their Place

- **Projects and standalone chats cleanly separated**: Organize tasks and conversations inside project spaces bound to local folders, or start standalone chats (v0.9) without binding a project—both support full-text search, branching, pinning, archiving, and Markdown/JSON export.
- **Explicit folder permissions**: Two-tier rules (global and per-project) control whether a folder path is passed to local assistants. Grants are recorded per `(conversation, folder)` pair, immediately invalidated if the folder changes or the conversation is deleted, and accompanied by clear boundary notices.
- **No cross-talk across parallel work**: Drafts persist independently; switching projects or chats while a reply is pending in the background never mixes messages. Since v0.12, interrupted pending jobs also check OS process start times so PID reuse after a crash cannot permanently lock a conversation.
- **Refine prompts before executing**: Built-in prompt optimization (v0.10) only edits the prompt without executing the task or dispatching local assistants, and verifies uncertain or niche facts via search before asking you to confirm sources.

### 4. Lightweight & Compact: Zero Unnecessary Bloat

- **No bundled browser engine**: Tauri 2 reuses the OS WebView instead of shipping a full Chromium runtime.
- **No redundant runtime layers**: The bundled `agent-cast` adapter is a single Python script (`vendor/agent-cast/cast.py`) that invokes your already-installed CLI assistants directly without running an extra orchestration daemon.
- **Restrained dependencies and simple storage**: Packaging stages only a Node 24 runtime via `scripts/prepare.mjs` alongside lightweight repository modules—bilingual support and auto-updating add zero external npm or Rust dependencies. Persistent data is simply a local SQLite database file plus your Obsidian Vault directory.

### 5. Clear Privacy & Boundaries: Local-First, Honest About Limits

- The local backend binds exclusively to a random `127.0.0.1` port, and the desktop app enforces a strict CSP (`default-src 'self'`, etc.).
- Zero telemetry or usage analytics. Outside of model endpoints you explicitly connect, factual checks you trigger in the prompt optimizer, local assistants you dispatch, and (in the desktop app when auto-update is enabled or triggered manually) GitHub Releases update checks, Pharness initiates no outbound traffic.
- API keys are never written to SQLite in plaintext and are delegated to OS credential protection when available. Security boundaries—including OS user-account scope, unencrypted fallback key files when no keychain is available, and the fact that folder permissions are not an OS sandbox—are documented plainly.

### 6. Verifiable: Offline Tests & Complete Design History

Core storage, model routing, concurrent IPC, prompt optimization, knowledge base, desktop privacy/security rules, i18n coverage, and packaging checks are covered by offline automated tests, complemented by Rust host unit tests and three-platform GitHub Actions workflows. Every architectural trade-off and version change is recorded in [docs/design/README.md](docs/design/README.md).

### 7. Trustworthy Desktop Control: Dedicated Virtual Input, Background Execution, Local Privacy (v0.11 / v0.12)

- **Dedicated virtual input without hijacking your mouse or keyboard**: Assistants interact with target windows through app-level directed input (Windows UI Automation + window messages, macOS Accessibility + PID-targeted events, Linux AT-SPI + window-targeted fallback where permitted), without moving your real cursor or stealing keyboard focus. You keep working in the foreground while the assistant operates its target window in the background.
- **No UI intrusion**: Never switches foreground focus, raises windows, or pops up floating overlays. All actions serialize through a single queue.
- **Target verification before coordinate clicks**: Before every coordinate click, Pharness re-reads the UI tree and checks that the actual control at the coordinates matches the control evaluated for risk (`expect` protocol); Linux AT-SPI no longer uses `grab_focus`.
- **Minimize sensitive data exposure to models**: Password fields are always blocked; ID numbers, bank cards, phone numbers, and emails in UI text are masked automatically; Local Profile values stay on your machine while assistants only see field names and `{{placeholders}}`; screenshots have sensitive regions irreversibly overwritten with random noise and solid black (not blur or mosaic) before sending, originals remain local only, and no image is sent if sensitive regions cannot be located.
- **Authorize once per conversation**: Choose permissions once on first use per chat (Not allowed / Read-only / Control), after which the assistant executes without per-step prompts. High-risk actions are auto-blocked and audited by default (configurable to confirm-each or allow). Every call is logged locally, and a one-click Stop button halts control immediately.

---

## Features Overview

| Module | Capabilities |
| --- | --- |
| **Project Spaces** | Link local folders to isolate To Do / In Progress / Done tasks per project. Adding a folder never auto-scans repository files. Supports Board and List views, search, archiving, and folder relinking. |
| **Standalone Chats (v0.9)** | Start conversations without binding a project; supports full-text search, branching, pinning, archiving, export, deletion, and optional per-chat working folder binding. |
| **Folder Access (v0.9)** | Controls whether local folders are passed to local assistants: 3 global levels (Full Access / Ask Each Chat / No Access) and 4 project levels (Follow global / Allow directly / Ask per conversation / Do not provide folder), with per `(chat, folder)` grants and instant revocation. |
| **Conversations** | Create, save, full-text search, branch, rename, pin, archive, and export to Markdown / JSON; independent draft persistence; background replies never cross-talk when switching projects or chats. |
| **Prompt Optimization (v0.10)** | Available next to the composer. Edits prompts only without running tasks, writing to chat history, or dispatching local assistants; supports One-click optimize and Ask clarifying questions first, with Bing RSS factual checks when needed. |
| **Model Routing** | OpenAI-compatible `/models` and `/chat/completions`; import once to auto-discover and persist locally; multi-provider support with provider-scoped duplicate names; manual add/edit/enable/disable/delete, refresh reconciliation, expiry cleanup, and delisted removal; task-tiered auto-selection with token usage and latency display. |
| **Local Assistants** | Inspect discovered entries via `npm run agents`; desktop app confirms before sending; bundles `agent-cast` for multiple local CLI assistants (auto-discovered via `PATH` or overridden via `PHARNESS_DSH` / `PHARNESS_OPENCODE`); read-only text fallback for Pi without ACP. |
| **Personal Knowledge Base** | Collect from any message via "Save to Knowledge", or create new excerpts and paste images (with local OCR); review text, category, source, and verification evidence before writing to `Pharness/<Topic>/` in your Obsidian Vault. |
| **Shared Memory** | Bind a local AgentsMemory root folder for read-only lookup of user docs and active tasks; disconnect anytime; never writes back to the memory repository. |
| **Desktop Control (v0.11 / v0.12)** | Let local assistants inspect windows and UI trees, take redacted screenshots, click, type, press keys, and scroll in the background without stealing your mouse, keyboard, or foreground focus; coordinate clicks verify target controls via `expect`; password blocking, text masking, Local Profile placeholders, irreversible screenshot redaction, high-risk auto-blocking, local audit log, and one-click Stop across Windows, macOS, and Linux. |
| **Bilingual UI (v0.13)** | Full English and Simplified Chinese interface (defaults to English). Switch instantly in Permissions & Settings; stored in local SQLite (`prefs.lang`) and shared between desktop and browser editions. |
| **Auto-Update (v0.13)** | Lightweight GitHub Releases updater with `latest.json` + SHA256 verification. Checks and downloads unobtrusively in the background, never prompts while tasks or confirmations are active, installs on exit, and takes effect on next launch. |

### Bilingual UI (v0.13)

- **Default & Switching**: Pharness defaults to **English**. Switch between English and Simplified Chinese anytime under **Permissions & Settings → Language**. Changes apply immediately without losing drafts or conversation state.
- **Shared Persistence**: The language preference is stored in local SQLite (`prefs.lang`) rather than browser `localStorage`, so both the desktop app and the browser edition (`server.mjs`) share the same setting across restarts.
- **Coverage**: Navigation, buttons, dialogs, date formatting, the 4-step desktop onboarding guide, desktop authorization/confirmation banners, and backend/host error messages all follow the selected language. Dynamic user content (project names, directory paths, task titles, conversation titles, and message bodies) is always preserved verbatim.

### Auto-Update (v0.13)

Pharness includes a zero-dependency updater built on GitHub Releases (`Xiranwuxianxi/Pharness`). See [docs/design/v0.13.md](docs/design/v0.13.md) and [docs/packaging.md](docs/packaging.md) for release and packaging specifications.

- **Manifest & Integrity Verification**: Update checks fetch the latest GitHub Release and its `latest.json` manifest, verifying that the asset URL is hosted on GitHub and checking both exact byte size and SHA256 hash during streaming download. Any mismatch or incomplete download is discarded and never staged for installation.
- **Silent Background Check & Download**: In the desktop app, checks run periodically in the background (and on demand via **Check for updates** in **Permissions & Settings**). Downloads proceed quietly in the background without modal dialogs.
- **Idle-Only Prompting**: Pharness never displays update prompts while any model/assistant task is running or any desktop confirmation is pending. Only once a verified update is staged and the workspace is idle does a non-modal top banner appear.
- **Install on Exit, Effective Next Launch**: Pharness never overwrites its own files while running. From the banner you can choose **Quit and update** (exits cleanly and launches a detached platform helper to apply the update) or **Skip this version** (removes the staged files and suppresses auto-downloads for that specific version while still notifying on future releases or manual checks). If you simply quit normally while an update is ready and auto-update is enabled, it installs on exit and takes effect on the next launch.
- **Opt-Out Control**: In **Permissions & Settings**, desktop users can inspect the current version, update state, and last check time, trigger a manual check, or toggle **Auto-update** off (disabling background checks, automatic downloads, and exit installation).

#### Platform Update Behavior & Limitations

| Platform / Mode | Automatic Exit Installation | Notes & Limitations |
| --- | --- | --- |
| **Windows (NSIS `.exe`)** | Supported | Runs the staged NSIS installer silently (`/S`, per-user by default) after Pharness exits, without requesting UAC elevation. Installers are currently **unsigned** and may trigger Windows SmartScreen warnings. |
| **macOS (`.dmg`)** | Supported | Mounts the `.dmg` read-only after exit and replaces the `.app` bundle (staging in the same directory first so failures preserve the previous app). Builds are currently **unsigned and not notarized**, so Gatekeeper may block them. |
| **Linux (AppImage)** | Supported (conditional) | Replaces the AppImage atomically after exit **only when running as an AppImage with the `APPIMAGE` environment variable set**. No privilege escalation is performed. |
| **Linux (`.deb` and other formats)** | Not supported (manual) | Does not invoke `sudo` or `pkexec`. In manual-install mode (`installMode === 'manual'`), Pharness only prompts you to download the new package from the GitHub Release page. |
| **Browser Edition (`server.mjs`)** | Not supported (disabled) | The browser edition never checks for updates, makes no GitHub network requests, and hides all update controls. |

### Folder Permissions & Security (v0.9)

Folder permissions control whether Pharness passes a local directory path to a local assistant:

- **Global permission** (3 levels): Full Access, Ask Each Chat (default), No Access.
- **Project permission** (4 levels): Follow global, Allow directly (default), Ask per conversation, Do not provide folder.
- **Granting & Invalidation**: Under "Ask Each Chat" / "Ask per conversation", the first time a conversation uses a directory Pharness asks you to Allow or Deny (revocable anytime). Grants are stored per `(conversation, folder)` pair; changing the folder, clearing the project folder, or deleting the conversation immediately invalidates the grant. When no folder is provided or access is denied, local assistants run in an isolated temporary directory.
- **Channels without folder access**: API Auto Routing and Pi direct calls do not read local folders and do not require folder authorization.
- **Important boundary**: Folder permissions only control whether Pharness hands the directory path to a local assistant—they are **not an OS sandbox**. Local assistants run under your current OS user account and may send files they read to their own cloud model services. For sensitive projects, select **Do not provide folder**.

### Prompt Optimization (v0.10)

The **Optimize Prompt** button next to the composer only edits prompts—it does not execute your original task, does not write to conversation history, and does not dispatch local assistants (requires a connected provider in **Model Routing**):

- **Two modes**: Defaults to **One-click optimize** (`one_click`), which never returns `clarify` or `questions`. Switch to **Ask clarifying questions first** (`clarify`) when you want iterative alignment before rewriting.
- **Four outcomes**: Depending on your draft, the optimizer returns `keep` (already ready as-is), `rewrite` (minimal rewrite), `conditional` (usable prompt along with assumptions or `missing` gaps), or `clarify` (only in `clarify` mode, asking questions that change the outcome).
- **Factual verification**: When encountering niche or uncertain facts, the optimizer runs up to 2 rounds of Bing RSS searches (1–3 queries per round, reading only titles, links, and snippets—never full page bodies). When search sources are used, you must explicitly check the confirmation box before applying the result to your draft. If search fails or returns nothing, it reports `conditional` / `missing` honestly instead of fabricating facts. Note: triggering factual verification sends search queries to Bing.

### Desktop Control & Privacy Protection (v0.11 / v0.12)

Desktop Control lets local assistants inspect windows and UI structure (accessibility trees), capture screenshots, click, type text, press keys, and scroll within conversations you authorize. The default mode is **Confirm per chat** (starting with neither read nor control access): you authorize each chat once (Read-only or Control), after which the assistant operates directly without per-step popups.

#### Dedicated Virtual Input: Background Operation Without Taking Over Your Mouse, Keyboard, or Foreground

- **App-level directed input only**:
  - **Windows**: UI Automation actions (`InvokePattern` / `ValuePattern`, etc.) and window messages (`PostMessage` for mouse, keyboard, and wheel events).
  - **macOS**: Accessibility actions (`AXPress` / `AXValue`) and PID-targeted `CGEventPostToPid` events.
  - **Linux X11**: AT-SPI actions/text, coordinate clicks (re-reading the UI tree to verify the control at the coordinates first), and scrollbar value scrolling. AT-SPI no longer uses `grab_focus` (text inputs requiring focus return `background_unsupported` instead of stealing foreground focus). Only when AT-SPI explicitly reports `not_found` does Pharness fall back to window-targeted `XSendEvent` (and never falls back to synthetic events when the caller verified a specific control via `expect`). Shortcuts use `xdotool --window <id>`.
  - **Linux Wayland**: AT-SPI app-level actions only.
- **Never hijacks your input devices**: Never uses `SendInput`, `SetCursorPos`, `mouse_event`, `SetForegroundWindow`, `AXRaise`, `frontmost`, clipboard paste, `xdotool windowactivate`, XTEST, or `ydotool`/`wtype` (uinput virtual devices). Your physical cursor does not move and keyboard focus is not stolen.
- **Never disrupts your screen**: Never activates foreground windows, raises background windows, or shows floating widgets. Screenshots use `PrintWindow` / `screencapture -l` / window capture without raising the target window. Pharness's own status bar and confirmation dialog stay strictly inside the Pharness window.
- **Single virtual input queue**: All control actions execute sequentially through one queue (at most one active action at a time). Target windows are specified by `windowId` or remembered as the virtual target via `focus_window` (`focus_window` only records the target and never activates an OS window).
- **No fallback to physical simulation**: When a target application does not respond to directed background input (for example, some browsers, Electron/UWP apps, games, canvas-based apps, or controls lacking accessibility support), Pharness returns a clear error and **never** falls back to methods that take over your mouse, keyboard, or foreground.

| Platform | Read (Windows / UI Tree / Screenshots) | Background Control Input | Required Permissions or Dependencies |
| --- | --- | --- | --- |
| **Windows** | Window enumeration, UI Automation tree, `PrintWindow` capture | UIA actions + `PostMessage` mouse/keyboard/wheel messages | No extra install required. Elevated windows inaccessible to UIA fail honestly without bypassing UAC or secure desktops. |
| **macOS** | `CGWindowListCopyWindowInfo`, read-only System Events UI tree, `screencapture -l` | `AXPress` / `AXValue` + `CGEventPostToPid` targeted events | Built-in `osascript` and `screencapture`; requires granting Accessibility and Screen Recording permissions in System Settings → Privacy & Security (`status` provides guidance). |
| **Linux X11** | `wmctrl` / `xdotool` window list, AT-SPI UI tree (requires `python3`, `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`), ImageMagick `import` (or `scrot` / `gnome-screenshot`, though the latter two cannot capture by background window ID) | AT-SPI actions/text (no `grab_focus`), coordinate click with UI-tree verification, scrollbar scrolling; falls back to `python3` `XSendEvent` (click/scroll) or `xdotool type --window <id>` (text) only when AT-SPI explicitly reports `not_found` and no specific control was verified; shortcuts via `xdotool key --window <id>` (some apps ignore synthetic keys) | X11 session (`DISPLAY` set, non-Wayland); `wmctrl`, `xdotool`, ImageMagick `import` (or `scrot`/`gnome-screenshot`), `python3` (required for `XSendEvent`), optional `python3-gi` + `gir1.2-atspi-2.0` + `at-spi2-core` (required for UI tree, password detection, and AT-SPI control); `status` lists missing tools explicitly. |
| **Linux Wayland** | Full-screen capture via `grim` or `gnome-screenshot` only | AT-SPI app-level click/text only (requires `python3`, `python3-gi`, `gir1.2-atspi-2.0`, `at-spi2-core`) | Wayland session (`WAYLAND_DISPLAY` or `XDG_SESSION_TYPE=wayland`); `grim` or `gnome-screenshot`, optional AT-SPI packages. Does not support window listing, UI tree, window targeting, coordinate clicks, global keys, or scrolling; `status` reports this honestly and recommends X11. |

> Platform verification note: The **Windows** adapter is verified both locally and in CI (`node scripts/desktop-smoke.mjs` creates two WinForms windows—a foreground window and a non-activating target window—and verifies capability reporting, window enumeration, UI tree, password/phone masking, screenshot redaction, high-risk blocking, background click/type/key/scroll, and zero foreground/cursor theft via a 20 ms watchdog using `GetLastInputInfo`; `node scripts/desktop-check.mjs --input` runs an additional interactive background-input check). The **Linux X11** adapter is verified in GitHub Actions under Xvfb + openbox using two self-created GTK3 test windows (`node scripts/desktop-smoke.mjs`, see [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml)), verifying UI tree, redaction, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor—but has **not yet been verified on a physical Linux desktop**. The **macOS** adapter is implemented using the system APIs above and passes offline simulation self-tests plus CI TCC-tolerant read-only checks (`status` capability report, `listWindows` returning 0 windows, and structured error handling on `screenshot`), but has **not yet been verified on a real macOS desktop**.

#### Authorization & Security Policy

- **Desktop Mode** (**Permissions & Settings → Desktop Control**): Off / Confirm per chat (default) / Read-only by default / Control by default. Effective level is resolved per conversation (per-chat grant overrides the global mode). Read operations (status, window list, UI tree, screenshot, profile field names) require at least Read-only; control operations (focus, click, type, key, scroll) require Control. `stop_desktop` is always allowed.
- **Authorize once per chat**: Under the default "Confirm per chat" mode, you grant Read-only or Control once on a chat's first desktop use; subsequent actions run without per-step prompts.
- **High-risk handling**: Auto-block high-risk (default) / Confirm each high-risk action / Allow high-risk actions. Actions are flagged as high-risk when text or click targets contain sensitive keywords (password, verification code, payment, transfer, delete, format, reset, etc.), when pressing Enter, Delete, Backspace, or non-navigation modified shortcuts (Ctrl/Alt/Cmd), or when targeting sensitive windows (System Settings, Control Panel, Registry Editor, Terminal, PowerShell, Task Manager, banking/payment pages, etc.). Auto-block logs to the audit table without popping up; "Confirm each" shows an in-app confirmation dialog (auto-cancels after 60 s); "Allow" executes while still logging to audit.
- **Target verification before coordinate clicks (`expect` protocol, v0.12)**: Before every coordinate click, Pharness re-reads the live UI tree (never relying on stale cache) and determines the smallest enabled, visible control containing the point. The adapter must verify that the actual target matches the risk-evaluated control (`expect`) before dispatching:
  - On **Windows**, verification traverses UIA starting from the actual child window receiving the message (not screen z-order `FromPoint`, which can hit overlapping windows).
  - On **Linux X11**, AT-SPI skips hidden/disabled subtrees, disambiguates multi-window PIDs by `wmctrl` geometry (returning `ambiguous` when inconclusive), and checks password fields across all windows of the same PID.
  - If the UI changed or verification cannot succeed, Pharness rejects the click (`stale_ref` / `unverified` / `background_unsupported`) without clicking or falling back.
  - **Known limits**: UI trees are capped at depth 6 / 1000 nodes (deeper controls should be clicked by element `ref`); Windows coordinate clicks add ~1 s for the live UI tree check; GTK3 icon buttons may expose smaller child image controls (use element `ref`); the macOS adapter does not yet implement `expect` verification. See [docs/design/v0.12.md](docs/design/v0.12.md).
- **Always blocked**: Password fields (`password:true` / `IsPassword` / `AXSecureTextField`) always report empty values and block any text input **regardless of settings**. UAC prompts, lock screens, and other secure system desktops are always rejected. Assistants cannot operate Pharness's own window (preventing self-approval of permissions or confirmations).
- **One-click Stop**: Clicking **Stop** on the status bar halts all desktop control immediately and cancels pending confirmations; resuming requires manual action inside Pharness.
- **Local audit log**: Every call (including denied, blocked, and cancelled calls) is recorded in the local `desktop_audit` table with timestamp, chat, operation, risk level, decision, target window, and summary—never storing raw sensitive values (`type` logs placeholder syntax only; keyword-matched text is truncated). Keeps the most recent 1,000 entries and can be cleared in Settings.

#### Keeping Sensitive Information Away from Models

- **Password fields**: Password node `value` in UI trees is always empty; any attempt to type into a password field is blocked outright.
- **UI text and window titles**: Before returning `get_ui_tree`, `list_windows`, or screenshot metadata, the harness masks ID numbers (last 4 digits kept), bank card numbers (last 4 digits kept), phone numbers (first 3 and last 4 kept), emails (first character of username + `•••`), and any text matching or containing a Local Profile value (replaced with `•••`). Models never see the raw strings.
- **Local Profile (`field -> value`)**: Store entries such as `address`, `id_number`, or `card` in Settings. Values remain strictly in local SQLite, and `profile_fields` exposes **only field names**. When asking an assistant to enter data, it passes `{{address}}` placeholders that Pharness substitutes locally right before typing into the target window—real values never appear in model outputs, tool results, confirmation previews, or audit logs.
- **Irreversible screenshot redaction**: Three modes—**Keep local only (`off`)**, **Redact sensitive areas before sending (`redacted`, default)**, and **Send original image (`full`)**.
  - `redacted` (default): Decodes the PNG locally, locates sensitive bounding boxes from the target window's UI tree (password fields, nodes matching ID/card/phone/email patterns, nodes containing Local Profile values, and non-empty text input fields), maps coordinates with DPI scaling and a 4 px outward padding, and for each box **first overwrites the pixels with random bytes and then fills solid opaque black (`#000000`)**. Original pixels never enter the output PNG—this is irreversible destruction, not blur or pixelation. Results include `redacted: true` and the redacted box count.
  - Fail-closed fallback: Under `redacted`, if the UI tree is unavailable (e.g., Linux without AT-SPI or Wayland), window bounds cannot be read, or the PNG format is unsupported, **no image is sent**—only metadata explaining that sensitive regions could not be located. As a result, Linux Wayland receives no screenshot images by default.
  - Original screenshots are stored only locally at `<dataDir>/desktop/captures/<uuid>.png` (directory `0700`, files `0600`, keeping the latest 200 images). Selecting `full` sends unredacted images and displays a red warning in Settings.
  - **Limitations**: Redaction relies on accessibility trees; sensitive content rendered inside canvases, images, videos, games, or apps without accessibility metadata cannot be auto-detected—use **Keep local only** for such windows. Pattern masking and profile matching are not a complete DLP system; turn off Desktop Control or keep "Confirm per chat" when working with sensitive material.

#### First-Time Onboarding

On first launch, a 4-step guide (shown in the current UI language, English by default) explains what Desktop Control can do, summarizes all built-in protections, and lets you choose an initial mode and authorization for the current chat. Once completed it does not pop up again, and you can reopen it anytime from **Permissions & Settings → Desktop Control → View Guide Again**.

#### MCP Integration

When the desktop edition starts, it opens a local IPC endpoint on a random `127.0.0.1` port (storing the token in `<dataDir>/desktop/ipc.json` with `0600` permissions) and exposes a stdio MCP server entry at `apps/projects/desktop-mcp.mjs` (newline-delimited JSON-RPC 2.0). Available tools: `desktop_status`, `list_windows`, `get_ui_tree`, `screenshot`, `profile_fields`, `focus_window`, `click`, `type_text`, `press_key`, `scroll`, and `stop_desktop`.

When Pharness dispatches a local assistant, it injects `PHARNESS_CHAT` (the active conversation ID). Every MCP call is bound to that conversation and enforced against its authorization and policy; unauthorized chats, invalid tokens, or cross-chat calls are rejected. The browser edition (`npm start`) never starts the desktop IPC server and does not expose desktop control.

Register the MCP server in your local CLI assistant (replace `<install-dir>` with your Pharness installation or repository directory):

```sh
# Claude Code
claude mcp add pharness-desktop -- node "<install-dir>/apps/projects/desktop-mcp.mjs"
```

```jsonc
// Equivalent config for other MCP stdio assistants (OpenCode / dsh, etc.)
{ "mcpServers": { "pharness-desktop": { "command": "node", "args": ["<install-dir>/apps/projects/desktop-mcp.mjs"] } } }
```

### Personal Knowledge Base & Shared Memory

- **Obsidian Vault**: Defaults to `~/Pharness/Vault` under your home directory (created and registered automatically on first launch), or bind any existing Vault directory on the Knowledge Base page. Verified notes and attachments are written under `Pharness/<Topic>/`. After publishing, maintain them directly in Obsidian—Pharness does not perform two-way sync.
- **AgentsMemory**: Bind a local AgentsMemory root folder (containing `10_user` and `30_tasks`) in the UI—or in dev mode via the gitignored `.local/settings.json` `agentsMemory` field (once bound, the database record takes precedence). Access is strictly read-only and can be disconnected anytime.

---

## Quick Start

### Desktop Edition vs. Browser Edition

| Capability | Desktop Edition (`npm run desktop` / Installer) | Browser Edition (`npm start` / `server.mjs`) |
| --- | --- | --- |
| Projects, tasks, conversations, drafts, export | Yes | Yes |
| Personal Knowledge Base & Shared Memory | Yes | Yes |
| Bilingual UI (`prefs.lang` in SQLite) | Yes (shared) | Yes (shared) |
| Model connections, Auto Routing & Prompt Optimization | Yes | No |
| Local CLI Assistant dispatch (`agent-cast`) | Yes | No |
| Desktop Control & local MCP IPC | Yes | No |
| Auto-Update (GitHub Releases) | Yes (platform-dependent) | No |

### Browser Edition

Requires **Node.js 24** or newer:

```sh
npm start
```

The server binds only to a random port on `127.0.0.1` (`apps/projects/server.mjs`). The browser edition is scoped to local project, conversation, and knowledge management; model connections, model routing, local assistant dispatch, desktop control, and auto-updates are desktop-only.

### Desktop Edition

Built with Rust + Tauri 2. `rust-toolchain.toml` pins **Rust 1.93.0** (`rustup` installs it automatically). After installing the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform, run:

```sh
npm run desktop
```

This runs `node scripts/prepare.mjs` to stage the platform Node 24 runtime and application icons, then builds and launches the desktop app.

On Windows development machines with an existing debug build, you can also launch `pharness.exe` directly from `src-tauri/target/debug/` (keep the sibling `runtime`, `apps`, and `vendor` resource directories intact).

### Inspect Local Assistants

```sh
npm run agents
```

### Desktop Control Self-Check & Smoke Tests

```sh
node scripts/desktop-check.mjs
```

Prints platform capability status, window list, UI tree node count, and target window screenshot metadata (dimensions, redaction status, original byte size). On Windows, it opens a non-activating test window to verify masking and redaction; adding `--input` runs background input tests while checking that the test window never steals foreground focus and the real cursor does not move when idle. On macOS and Linux, `desktop-check.mjs` performs a read-only check on the current foreground window (`--input` applies to Windows only). Offline simulation tests (without touching the real desktop) run via `node --test scripts/desktop-platform-selftest.mjs`, which is included in `npm test`.

For full cross-platform adapter smoke tests, run:

```sh
node scripts/desktop-smoke.mjs
```

- **Windows**: Creates two WinForms windows (a foreground window and a non-activating target window) to verify capabilities, window listing, UI tree, password/phone masking, screenshot redaction, high-risk blocking, element/coordinate clicks, typing, keys, scrolling, and zero foreground/cursor theft via a background watchdog.
- **Linux X11**: Creates two GTK3 test windows to verify capabilities, UI tree, masking, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor (requires `python3-gi`, `gir1.2-gtk-3.0`, `gir1.2-atspi-2.0`, `at-spi2-core`, `xdotool`, `wmctrl`, ImageMagick `import`, and a window manager; plus `xvfb` and `dbus-x11` when headless).
- **macOS**: Verifies `status`, `listWindows`, and structured fault tolerance on `screenshot` (suitable even on CI runners without TCC permissions).

GitHub Actions runs [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml) (Windows: `desktop-smoke.mjs` + `desktop-check.mjs --input`; Linux: `desktop-smoke.mjs` under Xvfb + openbox; macOS: TCC-tolerant `desktop-smoke.mjs`) and [.github/workflows/test.yml](.github/workflows/test.yml) (`npm test` across all three platforms) on pushes to `main`, pull requests, and manual triggers.

---

## Data & Privacy

### Local Data Locations

The SQLite database is stored in your OS user's application data directory by default:

- **Windows**: `%LOCALAPPDATA%\Pharness\projects.sqlite`
- **macOS**: `~/Library/Application Support/Pharness/projects.sqlite`
- **Linux**: `$XDG_DATA_HOME/Pharness/projects.sqlite` (defaults to `~/.local/share/Pharness/projects.sqlite`)

Your database, personal notes, and local assistant credentials live outside the repository. Deleting the source checkout does not erase your data, and release packages never include user data. Application-level encryption at rest is not currently provided.

Related files stored under the same `<dataDir>` directory:

- **Original screenshots**: `<dataDir>/desktop/captures/<uuid>.png` (directory `0700`, files `0600`, retains latest 200 files). Originals stay local and are never attached to tool responses by default.
- **Window/UI tree cache**: Short-lived in memory only (unmasked values are used strictly locally for risk evaluation and screenshot redaction, never written to disk).
- **Desktop IPC credentials**: `<dataDir>/desktop/ipc.json` (`0600`, random port + token, deleted on exit) for local MCP communication only.
- **Local Profile (`field -> value`)**: Stored in the `desktop_profile` table in `projects.sqlite` (**unencrypted**, protected by the same OS user-account boundary as the rest of the database). Audit records live in `desktop_audit` (up to 1,000 entries, clearable in Settings).
- **Update staging**: `<dataDir>/updates/` (Unix `0700`) stores update state, staged installer metadata/files, and platform exit-install logs; staged files for completed upgrades are cleaned up on the next launch.

### Network & Outbound Boundaries

- The local service listens only on a random `127.0.0.1` port; the desktop app enforces strict CSP (`default-src 'self'`, etc.).
- Zero analytics or telemetry. Outbound network calls happen only for:
  1. Model API endpoints you explicitly configure and invoke;
  2. Bing RSS factual verification queries when triggered inside the Prompt Optimizer (title/link/snippet only; queries are sent to Bing);
  3. Local CLI assistants you explicitly dispatch (which use their own network/model settings);
  4. GitHub Releases update checks and verified package downloads in the desktop edition when auto-update is enabled or triggered manually.
- The browser edition (`npm start`) never opens model connections, model routing, local assistant dispatch, desktop IPC, or update checks.

### Model API Key Protection

This repository contains no API keys, local databases, personal paths, or test credentials. On first use in the desktop app, enter your compatible API base URL and key under **Model Routing** (leave key blank for local servers), or use local assistants only.

Connections and model lists are saved in `projects.sqlite`, while API keys are never stored in plaintext in the database:

- **Windows**: Encrypted per current user via Windows DPAPI.
- **macOS**: Stored in the login Keychain.
- **Linux**: Stored via Secret Service (`secret-tool`).
- **Fallback when no keychain is available**: Stored in `model-keys/` beside the database as `0600` files readable only by the current user—**not encrypted**.

The protection boundary is the current OS user account; other software running under the same user account may still retrieve keys. Deleting a connection or clicking **Delete All** removes the associated models and saved keys; keys rejected by the server (`401`/`403`) are also cleared automatically.

---

## Upgrade Notes

The SQLite schema upgraded to `user_version` 2 in v0.9 and `user_version` 3 in v0.11. v0.12 (adding nullable `pending_jobs.owner_start` for PID-reuse detection) and v0.13 (adding nullable `prefs.lang` for UI language) apply idempotent backward-compatible column additions on startup while keeping `user_version` at 3:

- Migrations run automatically on startup inside transactions (rolling back cleanly on error without leaving a half-migrated database) while preserving all existing projects, chats, tasks, drafts, pins, archives, and messages.
- After upgrading from pre-v0.9, existing projects default to allowing local assistants in the project folder, while global permission defaults to **Ask Each Chat**.
- Desktop Control (v0.11+) defaults to **Confirm per chat** (no read/control access until granted) with irreversible screenshot redaction enabled by default.
- Language (v0.13) defaults to **English** (`en`) when `prefs.lang` is unset; switch to Simplified Chinese anytime in **Permissions & Settings**.
- Databases upgraded across `user_version` steps cannot be opened by older versions of Pharness. Back up `projects.sqlite` before upgrading if you want the option to roll back.

---

## Development, Verification & Distribution

```sh
# Offline automated tests (Node)
npm test

# Rust desktop host unit tests
cargo test --locked --manifest-path src-tauri/Cargo.toml

# Stage current-platform Node runtime and icons
node scripts/prepare.mjs
```

- Cross-platform desktop packaging, CI builds ([.github/workflows/desktop.yml](.github/workflows/desktop.yml)), and installation verification instructions: [docs/packaging.md](docs/packaging.md).
- Versioned architecture decisions, migration details, and benchmark records: [docs/design/README.md](docs/design/README.md).

---

## Repository Structure

```text
.
├── apps/projects/            # Local Node.js 24 backend, SQLite store, model router/gateway,
│   ├── desktop/              #   prompt optimizer, knowledge/memory, desktop control & MCP,
│   └── public/               #   frontend UI (including i18n.js & backend-en.js), and tests
├── src-tauri/                # Rust + Tauri 2 native desktop shell and bundle config
├── scripts/                  # Runtime/icon staging, assistant discovery, desktop check/smoke scripts
├── vendor/agent-cast/        # Bundled MIT-licensed local CLI assistant adapter
├── docs/                     # Packaging guide (packaging.md) and versioned design docs (design/)
└── .github/workflows/        # CI test suite (test.yml), desktop smoke (desktop-smoke.yml), packaging (desktop.yml)
```

---

## Current Limitations

- Auto routing targets OpenAI Chat Completions text APIs; quality and cost scores are heuristic estimates; cache hits reflect provider-reported usage fields rather than a client-side KV cache.
- Local assistant discovery and usability are separate; dispatching requires local Python 3 plus each CLI installed and authenticated; Pi without ACP supports read-only text calls only.
- Browser mode (`npm start`) covers local project, conversation, and knowledge management only—model routing, local assistant dispatch, desktop control, and auto-updates are desktop-only.
- Folder permissions only control whether Pharness passes a folder path to local assistants; they are not an OS sandbox.
- Desktop Control uses app-level directed background input only: unsupported applications return errors rather than falling back to physical mouse/keyboard simulation. Screenshot redaction depends on accessibility trees, so canvases, images, videos, and games cannot be auto-redacted (set screenshots to **Keep local only**). Text masking and profile matching are not a full DLP system. Coordinate click `expect` verification is capped by the depth-6 / 1000-node UI tree limit (use element `ref` for deeper controls) and is not yet implemented on macOS. The Linux X11 adapter has passed CI smoke tests under Xvfb + openbox but not yet on a physical Linux desktop; the macOS adapter has passed offline simulation and CI read-only fault-tolerance checks but not yet on a real macOS desktop—verify on target hardware with `scripts/desktop-check.mjs` and `scripts/desktop-smoke.mjs`.
- Desktop installers are currently unsigned and not notarized (Windows SmartScreen and macOS Gatekeeper may warn or block). Linux automatic exit-updates apply to AppImage with `APPIMAGE` set only; `.deb` users update manually from GitHub Releases.
- General Cordis host integration, general-purpose MCP client support, and automated multi-agent orchestration remain in design.

---

## Acknowledgements & Licensing

- The bundled local assistant dispatcher is adapted from [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast), retaining its original [MIT License](vendor/agent-cast/LICENSE).
- Desktop builds stage the corresponding Node.js runtime license at `src-tauri/runtime/NODE-LICENSE.txt`.
