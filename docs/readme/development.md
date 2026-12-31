# Setup, architecture and development

[← Back to Pharness](../../README.md) · [简体中文](development.zh-CN.md)

## Quick Start

From the repository root, start the **browser edition** or the **desktop edition**. **The app, the browser and the command line do the same things.** They share one background service and one set of data, so a change in one shows up in the others right away.

### Browser Edition

Requires **Node.js 24** or newer:

```sh
npm start
```

Your browser opens already signed in. If the app is running, type `/web` in any chat or run `pharness web` in a terminal to open the same Pharness. The address is normally `http://127.0.0.1:4860`, so you can bookmark it; another port is used if that one is taken.

The server only listens on `127.0.0.1`. The code in the link works once, within two minutes. After that the browser stays signed in until it goes unused for 30 days. For a remote machine, run `pharness web link` there, forward the port with `ssh -L 4860:127.0.0.1:4860 <host>`, then open the printed address.

### Desktop Edition

Use **Node.js 24** for the desktop build. The native shell uses Rust and Tauri 2. `rust-toolchain.toml` pins **Rust 1.93.0** (`rustup` installs it automatically). After installing the [Tauri v2 prerequisites](https://v2.tauri.app/start/prerequisites/) for your platform, run:

```sh
npm run desktop
```

This runs `node scripts/prepare.mjs` to stage the platform Node 24 runtime and application icons, then builds and launches the desktop app.

On Windows development machines with an existing debug build, you can also launch `pharness.exe` directly from `src-tauri/target/debug/` (keep the sibling `runtime`, `apps`, and `vendor` resource directories intact).

### Desktop Edition vs. Browser Edition

| Capability | Desktop Edition (`npm run desktop` / Installer) | Browser Edition (`npm start` / `server.mjs`) |
| --- | --- | --- |
| **Projects, tasks, conversations, drafts, export** | Yes | Yes |
| **Personal Knowledge Base & Shared Memory** | Yes | Yes |
| **Bilingual UI (`prefs.lang` in SQLite)** | Yes (shared) | Yes (shared) |
| **Model connections, Auto Routing & Prompt Optimization** | Yes | Yes |
| **Bots, connectors, workbench, web panel** | Yes | Yes |
| **Local CLI Assistant dispatch (Node.js)** | Yes | Yes |
| **Desktop Control & local MCP IPC** | Yes | Yes |
| **Auto-Update (GitHub Releases)** | Yes (platform-dependent) | Check and download while the app is open; install from the app |
| **Tray and close-button behavior** | Yes | Not applicable |

## Core Strengths

Labels such as v0.8 refer to [design milestones](../design/README.md). Desktop releases use separate version numbers.

<a name="1-responsive-desktop-ipc"></a>

### Responsive desktop IPC

- **Lean foundation**: The desktop shell is built with Rust + Tauri 2, reusing the operating system's built-in WebView instead of bundling Chromium. The backend is a local Node.js 24 service backed by SQLite. The shell talks to it over standard input and output. Desktop control uses a separate random port on `127.0.0.1`.
- **Non-blocking concurrency**: v0.8 rewrote the IPC protocol between the desktop shell and the local service—one JSON object per line delimited strictly by `\n`, tagged with request IDs so responses can return out of order. Slow operations (choosing a folder, discovering assistants, connecting to model endpoints) no longer block other UI requests, while same-class operations (such as connecting/disconnecting models, folder selection, and assistant discovery) still preserve order to prevent state races.
- **Ready on launch**: Startup performs no blocking network calls and no key decryption. Saved model connections and model catalogs load directly from local SQLite; API keys are decrypted from OS storage only on the first actual model call.

Measured v0.8 benchmarks (Windows 11, Node 24.19, debug build, isolated data directory, in milliseconds):

| Benchmark Scenario | Before | After |
| --- | ---: | ---: |
| Desktop: 20 concurrent `state` requests during a 3 s slow request (slowest) | 3079 ms | **55 ms** |
| Node service: 20 concurrent `state` requests during a 2 s slow request (slowest) | 2066 ms | **36 ms** |
| Desktop single-request latency (p50 / p95) | 3.4 / 4.6 ms | 3.8 / 5.4 ms |
| Node service single-request latency (p50 / p95) | 0.22 / 0.39 ms | 0.26 / 0.43 ms |

> A fraction of a millisecond in request-ID framing overhead eliminates multi-second UI stalls during slow operations. See [v0.8 design and benchmark notes](../design/v0.8.md).

<a name="4-a-small-runtime-footprint"></a>

### A small runtime footprint

- **No bundled browser engine**: Tauri 2 reuses the OS WebView instead of shipping a full Chromium runtime.
- **No redundant runtime layers**: `apps/projects/cast.mjs` and `assistants-*.mjs` invoke your already-installed CLI assistants from Node.js without an extra orchestration daemon or Python script. `vendor/agent-cast` retains only the upstream `LICENSE` and `NOTICE` for MIT attribution.
- **Restrained dependencies and simple storage**: Packaging stages only a Node 24 runtime via `scripts/prepare.mjs` alongside lightweight repository modules—bilingual support and auto-updating add zero external npm or Rust dependencies. SQLite holds workspace records. Verified notes and attachments live in the local notes folder.

<a name="6-offline-tests-and-design-history"></a>

### Offline tests and design history

Core storage, model routing, concurrent IPC, prompt optimization, knowledge base, desktop privacy/security rules, i18n coverage, and packaging checks are covered by offline automated tests, complemented by Rust host unit tests and three-platform GitHub Actions workflows. Every architectural trade-off and version change is recorded in [docs/design/README.md](../design/README.md).

## Desktop Architecture

The desktop shell exchanges one JSON object per line with the Node service. The MCP bridge forwards tool calls to the desktop service on a random `127.0.0.1` port. The service checks the token and chat permissions.

```mermaid
flowchart TD
    shell["Tauri 2"] <-->|stdio · JSON| svc["Node.js 24"]
    svc <--> db[("SQLite")]
    svc -->|verified notes| notes["Local Notes"]
    mem["AgentsMemory"] -->|read only| svc
    svc <--> route["Model router"]
    route <--> api["OpenAI-compatible API<br/>/models<br/>/chat/completions"]
    svc -->|Node.js adapters| cli["Claude Code<br/>OpenCode · dsh"]
    cli -->|MCP| bridge["desktop-mcp.mjs"]
    bridge -->|127.0.0.1| ipc["Desktop control"]
```

The browser edition is served by the same background service: the app's own while it is open, or one started by `npm start` or `pharness web`. Opening the app takes over a running service, and closing the app hands it back.

## Auto-Update

The v0.13 updater uses GitHub Releases (`Xiranwuxianxi/Pharness`) and adds no dependencies. See [docs/design/v0.13.md](../design/v0.13.md) and [docs/packaging.md](../packaging.md) for release and packaging specifications.

On supported platforms, the desktop app downloads updates in the background, verifies the size and SHA256, and waits for an idle moment to notify you. With auto-update enabled, a staged update installs on exit and takes effect at the next launch. Windows and macOS builds are **unsigned**. On Linux, only AppImage supports automatic installation. Update `.deb` packages manually.

<details>
<summary><strong>Update settings, verification and installation</strong></summary>

- **Manifest & Integrity Verification**: Update checks fetch the latest GitHub Release and its `latest.json` manifest, verifying that the asset URL is hosted on GitHub and checking both exact byte size and SHA256 hash during streaming download. Any mismatch or incomplete download is discarded and never staged for installation.
- **Silent Background Check & Download**: In the desktop app, checks run periodically in the background (and on demand via **Check for updates** in **Permissions & Settings**). Downloads proceed quietly in the background without modal dialogs.
- **Idle-Only Prompting**: Pharness never displays update prompts while any model/assistant task is running or any desktop confirmation is pending. Only once a verified update is staged and the workspace is idle does a non-modal top banner appear.
- **Install on Exit, Effective Next Launch**: Pharness never overwrites its own files while running. From the banner you can choose **Quit and update** (exits cleanly and launches a detached platform helper to apply the update) or **Skip this version** (removes the staged files and suppresses auto-downloads for that specific version while still notifying on future releases or manual checks). If you simply quit normally while an update is ready and auto-update is enabled, it installs on exit and takes effect on the next launch.
- **Opt-Out Control**: In **Permissions & Settings**, desktop users can inspect the current version, update state, and last check time, trigger a manual check, or toggle **Auto-update** off (disabling background checks, automatic downloads, and exit installation).

</details>

<details>
<summary><strong>Platform Update Behavior and Limitations</strong></summary>

| Platform / Mode | Automatic Exit Installation | Notes & Limitations |
| --- | --- | --- |
| **Windows (NSIS `.exe`)** | Supported | Runs the staged NSIS installer silently (`/S`, per-user by default) after Pharness exits, without requesting UAC elevation. Installers are currently **unsigned** and may trigger Windows SmartScreen warnings. |
| **macOS (`.dmg`)** | Supported | Mounts the `.dmg` read-only after exit and replaces the `.app` bundle (staging in the same directory first so failures preserve the previous app). Builds have only a local (ad-hoc) signature, with **no Apple Developer ID and no notarization**, so Gatekeeper may block them. |
| **Linux (AppImage)** | Supported (conditional) | Replaces the AppImage atomically after exit **only when running as an AppImage with the `APPIMAGE` environment variable set**. No privilege escalation is performed. |
| **Linux (`.deb` and other formats)** | Not supported (manual) | Does not invoke `sudo` or `pkexec`. In manual-install mode (`installMode === 'manual'`), Pharness only prompts you to download the new package from the GitHub Release page. |
| **Browser Edition without the app** | Not supported | A background service running on its own never checks for updates, makes no network requests for them, and hides all update controls. |

</details>

## Development, Verification and Distribution

Run `npm test` offline with Node.js 24. For Rust host tests, stage the runtime and icons first.

```sh
# Offline automated tests (Node)
npm test

# Stage current-platform Node runtime and icons
node scripts/prepare.mjs

# Rust desktop host unit tests
cargo test --locked --manifest-path src-tauri/Cargo.toml
```

- Cross-platform desktop packaging, CI builds ([.github/workflows/desktop.yml](../../.github/workflows/desktop.yml)), and installation verification instructions: [docs/packaging.md](../packaging.md).
- Versioned architecture decisions, migration details, and benchmark records: [docs/design/README.md](../design/README.md).

### Desktop Control Self-Check and Smoke Tests

```sh
node scripts/desktop-check.mjs
```

The check reports platform capabilities, open windows, UI tree size and screenshot metadata (dimensions, redaction status and original byte size).

- **Windows** opens a non-activating test window to verify masking and redaction; adding `--input` runs background input tests while checking that the test window never steals foreground focus and the real cursor does not move when idle.
- **macOS and Linux** require the permissions and dependencies listed under [Desktop Control and Privacy](desktop-control.md#desktop-control-and-privacy). `desktop-check.mjs` performs a read-only check on the current foreground window (`--input` applies to Windows only).
- **Offline simulations** run without touching your desktop via `node --test scripts/desktop-platform-selftest.mjs`, which is included in `npm test`.

For full cross-platform adapter smoke tests, run:

```sh
node scripts/desktop-smoke.mjs
```

- **Windows**: Creates two WinForms windows (a foreground window and a non-activating target window) to verify capabilities, window listing, UI tree, password/phone masking, screenshot redaction, high-risk blocking, element/coordinate clicks, typing, keys, scrolling, and zero foreground/cursor theft via a background watchdog.
- **Linux X11**: Creates two GTK3 test windows to verify capabilities, UI tree, masking, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor (requires `python3-gi`, `gir1.2-gtk-3.0`, `gir1.2-atspi-2.0`, `at-spi2-core`, `xdotool`, `wmctrl`, ImageMagick `import`, and a window manager; plus `xvfb` and `dbus-x11` when headless).
- **macOS**: Verifies `status`, `listWindows`, and structured fault tolerance on `screenshot` (suitable even on CI runners without TCC permissions).

GitHub Actions runs [.github/workflows/desktop-smoke.yml](../../.github/workflows/desktop-smoke.yml) (Windows: `desktop-smoke.mjs` + `desktop-check.mjs --input`; Linux: `desktop-smoke.mjs` under Xvfb + openbox; macOS: TCC-tolerant `desktop-smoke.mjs`) and [.github/workflows/test.yml](../../.github/workflows/test.yml) (`npm test` across all three platforms) on pushes to `main`, pull requests, and manual triggers.

## Repository Structure

```text
.
├── apps/projects/            # Local Node.js 24 backend, SQLite store, model router/gateway,
│   ├── desktop/              #   prompt optimizer, knowledge/memory, desktop control & MCP,
│   └── public/               #   frontend UI (including i18n.js & backend-en.js), and tests
├── src-tauri/                # Rust + Tauri 2 native desktop shell and bundle config
├── scripts/                  # Runtime/icon staging, assistant discovery, desktop check/smoke scripts
├── vendor/agent-cast/        # Retained MIT LICENSE and NOTICE attribution only; not used by runtime dispatch
├── docs/                     # Packaging (packaging.md), design history (design/) and README artwork (assets/)
└── .github/workflows/        # CI test suite (test.yml), desktop smoke (desktop-smoke.yml), packaging (desktop.yml)
```

## How It Compares

See the [product characteristics comparison](../harness-comparison.en.md) ([简体中文](../harness-comparison.md)). The broader historical overview is kept in [docs/compare.md](../compare.md).

The comparison also discusses planned work. The [feature overview](workspace.md#features-overview) describes what is available today.
