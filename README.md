<h1 align="center">Pharness</h1>

<p align="center">
  <img src="docs/assets/banner.svg" width="100%" alt="Pharness — Your personal agent companion">
</p>

<p align="center"><strong>Your personal agent companion. Simple, efficient and built to last: say what you need, and it gets done with your data on your own computer.</strong></p>

<p align="center"><strong>English</strong> &nbsp; | &nbsp; <a href="README.zh-CN.md">简体中文</a></p>

<p align="center">
  <img src="docs/assets/privacy.svg" alt="Local-first · No telemetry">
  <img src="docs/assets/stack.svg" alt="Tauri 2 · Node.js 24 · SQLite">
</p>

<p align="center"><a href="#quick-start">Quick Start</a> &nbsp; · &nbsp; <a href="#core-strengths">Core Strengths</a> &nbsp; · &nbsp; <a href="#features-overview">Features</a> &nbsp; · &nbsp; <a href="#data-and-privacy">Data and Privacy</a> &nbsp; · &nbsp; <a href="docs/compare.md">Comparison</a> &nbsp; · &nbsp; <a href="docs/design/README.md">Design Docs</a></p>

<details>
<summary><strong>Table of Contents</strong></summary>

- **Start here**  ·  [At a Glance](#at-a-glance) · [Quick Start](#quick-start) · [Browser Edition](#browser-edition) · [Desktop Edition](#desktop-edition) · [Inspect Local Assistants](#inspect-local-assistants)
- **Overview**  ·  [Why Pharness](#why-pharness) · [Core Strengths](#core-strengths) · [Desktop Architecture](#desktop-architecture) · [How It Compares](#how-it-compares)
- **Features**  ·  [Features Overview](#features-overview) · [Bilingual UI](#bilingual-ui) · [Auto-Update](#auto-update) · [Folder Permissions](#folder-permissions) · [Prompt Optimization](#prompt-optimization)
- **Tools**  ·  [Desktop Control and Privacy](#desktop-control-and-privacy) · [MCP Integration](#mcp-integration) · [Personal Knowledge Base and Shared Memory](#personal-knowledge-base-and-shared-memory)
- **Data**  ·  [Data and Privacy](#data-and-privacy) · [Network and Outbound Requests](#network-and-outbound-requests) · [Local Data Locations](#local-data-locations) · [Model API Key Protection](#model-api-key-protection) · [Upgrade Notes](#upgrade-notes)
- **Project**  ·  [Development, Verification and Distribution](#development-verification-and-distribution) · [Desktop Control Self-Check and Smoke Tests](#desktop-control-self-check-and-smoke-tests) · [Repository Structure](#repository-structure) · [Current Limitations](#current-limitations) · [Acknowledgements and Licensing](#acknowledgements-and-licensing)

</details>

## At a Glance

| Focus | What you can do |
| :--- | :--- |
| **Projects** | Keep tasks, drafts and chats together. Route a prompt to a model or choose an installed CLI assistant. |
| **Knowledge** | Review sources before saving Markdown notes to the local notes folder. Search AgentsMemory in read-only mode. |
| **Privacy** | Keep history in local SQLite with no telemetry. [See what leaves your machine](#network-and-outbound-requests). |
| **Teamwork** | The main agent splits work, hands parts to other local assistants and checks the results. On by default; switch it off in Settings. |
| **Scheduled work** | Say "summarise the changes every Monday morning" in a chat. Pharness creates the task and shows a card to change, pause or delete it. |
| **Skills** | Use the built-in Skills, import the ones other tools already have on this computer, or search SkillHub and ClawHub inside the app. |
| **Desktop control** | Work in the foreground while an assistant operates a supported window in the background, leaving your mouse and keyboard free. |
| **Desktop app** | The app uses the system WebView. The bilingual UI and auto-updater add no npm or Rust dependencies. |
| **Verification** | Run offline tests and trace decisions in the [design history](docs/design/README.md). |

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

### Inspect Local Assistants

```sh
npm run agents
```

Discovery lists candidates. Dispatch runs in Node.js through `apps/projects/cast.mjs` and `assistants-*.mjs`; it does not require Python 3. Install and sign in to the CLI you want to use.

API models can list, search and read text files in the folder you chose, and create, edit, move or delete them (changes are prepared first and saved only when you click after seeing the full diff; you can undo). They can also look things up on the web by themselves: search, open pages, follow links, and cite what they used. This runs in the background with the Chrome or Edge already on your computer and does not touch your everyday browser. "Web" is on by default and never used by runs nobody started. Once files or other private content have been read, a new query or an address the model made up is shown to you and sent only if you approve it. When a site wants a sign-in or a human check, the assistant does not work around it; a button appears under the reply and you sign in yourself in a separate window. The parts of files and the page text it reads are sent to your connected model service; sensitive files, links and anything outside the folder are not read. Chats, projects and Bots share one execution loop, which shows real steps and sources and can be stopped at any time. Models without tool support answer in plain text.

Since v0.22, the desktop app exposes assistant seats and a shared quota ledger. Clear exhaustion evidence blocks calls; an expired reset time only permits a controlled probe, not a claim that quota has recovered. Bot dispatch uses task packages, requires approval by default, and rechecks approval when the package changes; approvals and starts each count toward a rolling 24-hour limit of 10 per root goal. Dispatch uses the existing read-only ask channel, including for `scene=work`; answers are untrusted evidence and host checks plus human acceptance are still required. There is no automatic relay or seat switch after failure; unverified neutral isolation is refused, and read-only ask is not a process sandbox.

A Bot can act as a coordinator (implemented in the workspace, not released yet): it decides by itself whether to do the work directly or split it into up to 6 tasks, up to 3 workers run in parallel without asking you to choose, and the Bot reports when they stop. The Bot itself and read-only workers run under the same limits. Codex uses its read-only sandbox, and before it starts Pharness turns off and re-checks your configured MCP servers, plugins, hooks and its built-in web search, which the sandbox does not cover; it can still read files outside the folder. Claude gets reading tools only, inside the working folder. Assistants without a verified read-only mode can no longer be a Bot's main assistant (ordinary chats are unchanged), and an ACP main assistant works only when you click run, never on its own. ACP assistants have write requests refused, but they may not ask, so a plan that depends on them needs your approval. Antigravity, Qoder, ZCode and OpenClaw have no verified read-only mode and take no dispatched work. A worker's "done" is its own statement; results that do not say whether they are finished wait for your review and never unlock later tasks.

When files need changing, a worker edits only an isolated copy (Codex and Claude only). Nothing reaches the project until you have seen the full diff and clicked merge, and a merge can be undone; if the project's files changed meanwhile, the whole merge is refused. Nothing is committed, pushed or installed automatically.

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

## Why Pharness

Switch projects while an assistant is still working. Where will its reply go? Which folder can it see? Can you keep writing while it waits for a model?

Working across repositories, APIs and local assistants exposed four recurring problems. Pharness was built from scratch around those daily tasks, from the native shell and local IPC to SQLite, routing, desktop control and updates. You can run the workspace without cloud hosting.

| Problem | Design choice |
| :--- | :--- |
| Folder pickers, assistant scans and slow model calls can stall the UI. | Independent requests can finish while a slow one is pending. |
| Different vendors and CLIs require different workflows, and proprietary notes are hard to move. | Connect multiple providers and local assistants. Keep verified notes as ordinary Markdown. |
| Scattered tasks, chats, drafts, permissions, prompts and notes make it easy to mix projects. | Bind projects to folders, review access per chat and refine a prompt before sending it. |
| Bundled browser engines and extra services cost disk space, memory and maintenance time. | Use the system WebView and call installed CLI tools directly. |

## Core Strengths

Labels such as v0.8 refer to [design milestones](docs/design/README.md). Desktop releases use separate version numbers.

### 1. Responsive desktop IPC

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

> A fraction of a millisecond in request-ID framing overhead eliminates multi-second UI stalls during slow operations. See [v0.8 design and benchmark notes](docs/design/v0.8.md).

### 2. Model providers, local assistants and portable notes

- **Model routing** supports OpenAI-compatible text APIs with `/models` and `/chat/completions`. Pick a provider template and paste a key, or enter your own base URL. Pharness lists the models the service offers and you tick the ones to import; later refreshes keep that selection and never add models you did not choose. Identical names are distinguished by provider. A connection whose key is rejected or whose quota is used up moves as a whole into a waiting area with its key kept, so it can be restored in one click, kept without further prompts, or deleted. A model that disappeared from the service removes only itself. Recovery is never automatic: a background check only marks the connection as restorable and asks. It routes tasks by tier and shows token usage and latency for the last request.
- **Catalog management** lets you add, enable, disable or delete models, edit routing attributes and reconcile the list on refresh. A `401`/`403` expires the connection, clears the key and stops routing to it. A `404`/`410` removes a delisted model.
- **Local assistants**: Node.js adapters work with Claude Code, DeepSeek Harness, Gemini / Antigravity, OpenCode, and other local CLI assistants. Assistant discovery and availability are evaluated separately; Pi supports read-only plain-text direct calls when ACP is unavailable. Execution requires each assistant's own installation and login; Python 3 is not required for dispatch.
- **Knowledge base**: After verification, Pharness writes standard Markdown notes and local attachments to its own local notes folder. Even if you close or stop using Pharness, your notes remain standalone and portable with no proprietary lock-in.

### 3. Project and conversation isolation

- **Projects and standalone chats cleanly separated**: Organize tasks and conversations inside project spaces bound to local folders, or start standalone chats (v0.9) without binding a project—both support full-text search, branching, pinning, archiving, and Markdown/JSON export.
- **Explicit folder permissions**: Two-tier rules (global and per-project) control whether a folder path is passed to local assistants. Grants are recorded per `(conversation, folder)` pair, immediately invalidated if the folder changes or the conversation is deleted, and accompanied by clear boundary notices.
- **Independent drafts** stay with each chat. Background replies return to the original conversation even if you switch projects. Since v0.12, interrupted pending jobs also check OS process start times so PID reuse after a crash cannot permanently lock a conversation.
- **Refine prompts before executing**: Built-in prompt optimization (v0.10) only edits the prompt without executing the task or dispatching local assistants, and verifies uncertain or niche facts via search before asking you to confirm sources.

### 4. A small runtime footprint

- **No bundled browser engine**: Tauri 2 reuses the OS WebView instead of shipping a full Chromium runtime.
- **No redundant runtime layers**: `apps/projects/cast.mjs` and `assistants-*.mjs` invoke your already-installed CLI assistants from Node.js without an extra orchestration daemon or Python script. `vendor/agent-cast` retains only the upstream `LICENSE` and `NOTICE` for MIT attribution.
- **Restrained dependencies and simple storage**: Packaging stages only a Node 24 runtime via `scripts/prepare.mjs` alongside lightweight repository modules—bilingual support and auto-updating add zero external npm or Rust dependencies. SQLite holds workspace records. Verified notes and attachments live in the local notes folder.

### 5. Local storage and explicit network access

- Local listeners bind only to `127.0.0.1` on random ports by default. The desktop app enforces a strict CSP (`default-src 'self'`, etc.).
- No telemetry or usage analytics. Outbound traffic is limited to connected models, prompt fact checks, assistants you dispatch and desktop updates through GitHub Releases (automatic when enabled, or manual).
- API keys are never written to SQLite in plaintext and are delegated to OS credential protection when available. Security boundaries—including OS user-account scope, unencrypted fallback key files when no keychain is available, and the fact that folder permissions are not an OS sandbox—are documented plainly.

### 6. Offline tests and design history

Core storage, model routing, concurrent IPC, prompt optimization, knowledge base, desktop privacy/security rules, i18n coverage, and packaging checks are covered by offline automated tests, complemented by Rust host unit tests and three-platform GitHub Actions workflows. Every architectural trade-off and version change is recorded in [docs/design/README.md](docs/design/README.md).

### 7. Background desktop control (v0.11 / v0.12)

- **Dedicated virtual input without hijacking your mouse or keyboard**: Assistants interact with target windows through app-level directed input (Windows UI Automation + window messages, macOS Accessibility + PID-targeted events, Linux AT-SPI + window-targeted fallback where permitted), without moving your real cursor or stealing keyboard focus. You keep working in the foreground while the assistant operates its target window in the background.
- **Foreground focus**: Never switches foreground focus, raises windows, or pops up floating overlays. All actions serialize through a single queue.
- **Target verification before coordinate clicks**: On Windows and Linux X11, Pharness re-reads the UI tree before each coordinate click and checks that the actual control at the coordinates matches the control evaluated for risk (`expect` protocol); Linux AT-SPI no longer uses `grab_focus`.
- **Privacy controls** block password input and mask recognized ID numbers, bank cards, phone numbers and emails in UI text. Assistants see Local Profile field names and `{{placeholders}}`. Values stay local. By default, screenshots leave the device only after detected regions are overwritten with random noise and solid black. If the regions cannot be located, Pharness sends no image. [See redaction limits](#text-masking-and-screenshot-redaction).
- **Authorize once per conversation**: Choose permissions once on first use per chat (Not allowed / Read-only / Control), after which the assistant executes without per-step prompts. High-risk actions are auto-blocked and audited by default (configurable to confirm-each or allow). Every call is logged locally, and a one-click Stop button halts control immediately.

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

## Features Overview

<details>
<summary><strong>All 13 modules and their capabilities</strong></summary>

| Module | Capabilities |
| --- | --- |
| **Project Spaces** | Link local folders to isolate To Do / In Progress / Done tasks per project. Adding a folder never auto-scans repository files. Supports Board and List views, search, archiving, and folder relinking. |
| **Standalone Chats (v0.9)** | Start conversations without binding a project; supports full-text search, branching, renaming, pinning, archiving, export, deletion, and optional per-chat working folder binding. |
| **Folder Access (v0.9)** | Controls whether local folders are passed to local assistants: 3 global levels (Full Access / Ask Each Chat / No Access) and 4 project levels (Follow global / Allow directly / Ask per conversation / Do not provide folder), with per `(chat, folder)` grants and instant revocation. |
| **Conversations** | Create, save, full-text search, branch, rename, pin, archive, and export to Markdown / JSON; independent draft persistence; background replies never cross-talk when switching projects or chats. |
| **Prompt Optimization (v0.10)** | Available next to the composer. Edits prompts only without running tasks, writing to chat history, or dispatching local assistants; supports One-click optimize and Ask clarifying questions first, with Bing RSS factual checks when needed. |
| **Group Chat (v0.35)** | Let several models and local assistants discuss visibly inside a conversation: members have names and avatars, the host moderates by default and a member can be chosen instead, messages persist and the desktop refreshes live; group speaking is read-only. |
| **Model Routing** | Templates for major providers (paste a key, or use a custom address); OpenAI-compatible `/models` and `/chat/completions`; import once to auto-discover and persist locally; multi-provider support with provider-scoped duplicate names; manual add/edit/enable/disable/delete, refresh reconciliation, expiry cleanup, and delisted removal; task-tiered auto-selection with token usage and latency display. |
| **Local Assistants** | Inspect discovered entries via `npm run agents`; desktop app confirms before sending; Node.js adapters support multiple local CLI assistants (auto-discovered via `PATH` or overridden via `PHARNESS_DSH` / `PHARNESS_OPENCODE`); read-only text fallback for Pi without ACP. |
| **Personal Knowledge Base** | Collect from any message via "Save to Knowledge", or create new excerpts and paste images (with local OCR); review text, category, source, and verification evidence before writing to `Pharness/<Topic>/` under the local notes folder. |
| **Shared Memory** | Bind a local AgentsMemory root folder for read-only lookup of user docs and active tasks; disconnect anytime; never writes back to the memory repository. |
| **Desktop Control (v0.11 / v0.12)** | Let local assistants inspect windows and UI trees, take redacted screenshots, click, type, press keys, and scroll in the background without stealing your mouse, keyboard, or foreground focus; Windows and Linux X11 verify coordinate clicks via `expect`; password blocking, text masking, Local Profile placeholders, irreversible screenshot redaction, high-risk auto-blocking, local audit log, and one-click Stop across Windows, macOS, and Linux. |
| **Bilingual UI (v0.13)** | Full English and Simplified Chinese interface (defaults to English). Switch instantly in Permissions & Settings; stored in local SQLite (`prefs.lang`) and shared between desktop and browser editions. |
| **Auto-Update (v0.13)** | Lightweight GitHub Releases updater with `latest.json` + SHA256 verification. Checks and downloads unobtrusively in the background, never prompts while tasks or confirmations are active, installs on exit, and takes effect on next launch. |

</details>

### Bilingual UI

- **Default & Switching**: Since v0.13, Pharness defaults to **English** (`en`). Switch between English and Simplified Chinese (`zh`) anytime under **Permissions & Settings → Language**. Changes apply immediately without losing drafts or conversation state.
- **Both editions** read `prefs.lang` from local SQLite. The choice persists across restarts and is shared by the desktop app and browser edition (`server.mjs`), independently of browser `localStorage`.
- **Coverage**: Navigation, buttons, dialogs, date formatting, the 4-step desktop onboarding guide, desktop authorization/confirmation banners, and backend/host error messages all follow the selected language. Dynamic user content (project names, directory paths, task titles, conversation titles, and message bodies) is always preserved verbatim.

### Auto-Update

The v0.13 updater uses GitHub Releases (`Xiranwuxianxi/Pharness`) and adds no dependencies. See [docs/design/v0.13.md](docs/design/v0.13.md) and [docs/packaging.md](docs/packaging.md) for release and packaging specifications.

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

### Folder Permissions

Since v0.9, folder permissions control whether Pharness passes a local directory path to a local assistant:

- **Global permission** (3 levels): Full Access, Ask Each Chat (default), No Access.
- **Project permission** (4 levels): Follow global, Allow directly (default), Ask per conversation, Do not provide folder.
- **Granting & Invalidation**: Under "Ask Each Chat" / "Ask per conversation", the first time a conversation uses a directory Pharness asks you to Allow or Deny (revocable anytime). Grants are stored per `(conversation, folder)` pair; changing the folder, clearing the project folder, or deleting the conversation immediately invalidates the grant. When no folder is provided or access is denied, local assistants run in an isolated temporary directory.
- **Channels without folder access**: API Auto Routing and Pi direct calls do not read local folders and do not require folder authorization.

> [!WARNING]
> **Folder permissions are not an OS sandbox.** They only govern whether Pharness passes a path to the assistant. Local assistants run under your current OS user account and may send files they read to their own cloud model services. For sensitive projects, select **Do not provide folder**.

### Prompt Optimization

Connect a provider under **Settings → Models & Assistants** to use **Optimize Prompt** (v0.10) next to the composer. It edits your draft without running the task, saving a chat message or dispatching a local assistant.

- **Two modes**: Defaults to **One-click optimize** (`one_click`), which never returns `clarify` or `questions`. Switch to **Ask clarifying questions first** (`clarify`) when you want iterative alignment before rewriting.
- **Four outcomes**: Depending on your draft, the optimizer returns `keep` (already ready as-is), `rewrite` (minimal rewrite), `conditional` (usable prompt along with assumptions or `missing` gaps), or `clarify` (only in `clarify` mode, asking questions that change the outcome).
- **Factual verification**: When encountering niche or uncertain facts, the optimizer runs up to 2 rounds of Bing RSS searches (1–3 queries per round, reading only titles, links, and snippets—never full page bodies). When search sources are used, you must explicitly check the confirmation box before applying the result to your draft. If search fails or returns nothing, it reports `conditional` / `missing` honestly instead of fabricating facts. Note: triggering factual verification sends search queries to Bing.

### Desktop Control and Privacy

Desktop Control (v0.11 / v0.12) lets local assistants inspect windows and UI structure (accessibility trees), capture screenshots, click, type text, press keys, and scroll within conversations you authorize. The default mode is **Confirm per chat** (starting with neither read nor control access): you authorize each chat once (Read-only or Control), after which the assistant operates directly without per-step popups.

#### First-Time Onboarding

On first launch, a 4-step guide (shown in the current UI language, English by default) explains what Desktop Control can do, summarizes all built-in protections, and lets you choose an initial mode and authorization for the current chat. Once completed it does not pop up again, and you can reopen it anytime from **Permissions & Settings → Desktop Control → View Guide Again**.

#### Background Input

Pharness targets one window at a time. It never moves your cursor or brings that window to the front. If an app rejects background input, the action fails without switching to physical input.

<details>
<summary><strong>Virtual input queue and platform APIs</strong></summary>

- **App-level directed input only**:
  - **Windows**: UI Automation actions (`InvokePattern` / `ValuePattern`, etc.) and window messages (`PostMessage` for mouse, keyboard, and wheel events).
  - **macOS**: Accessibility actions (`AXPress` / `AXValue`) and PID-targeted `CGEventPostToPid` events.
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
- The **Linux X11** adapter has been verified in GitHub Actions under Xvfb + openbox using two self-created GTK3 test windows (`node scripts/desktop-smoke.mjs`, see [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml)), verifying UI tree, redaction, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor—but has **not yet been verified on a physical Linux desktop**.
- The **macOS** adapter is implemented using the system APIs above and passes offline simulation self-tests plus CI TCC-tolerant read-only checks (`status` capability report, `listWindows` returning 0 windows, and structured error handling on `screenshot`), but has **not yet been verified on a real macOS desktop**.

</details>

#### Authorization and Security Policy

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

- **Target verification before coordinate clicks (`expect` protocol, v0.12)**: On Windows and Linux X11, Pharness reads the live UI tree before each coordinate click and determines the smallest enabled, visible control containing the point. The adapter must verify that the actual target matches the risk-evaluated control (`expect`) before dispatching:
  - On **Windows**, verification traverses UIA starting from the actual child window receiving the message (not screen z-order `FromPoint`, which can hit overlapping windows).
  - On **Linux X11**, AT-SPI skips hidden/disabled subtrees, disambiguates multi-window PIDs by `wmctrl` geometry (returning `ambiguous` when inconclusive), and checks password fields across all windows of the same PID.
  - If the UI changed or verification cannot succeed, Pharness rejects the click (`stale_ref` / `unverified` / `background_unsupported`) without clicking or falling back.
  - **Known limits**: UI trees are capped at depth 6 / 1000 nodes (deeper controls should be clicked by element `ref`); Windows coordinate clicks add ~1 s for the live UI tree check; GTK3 icon buttons may expose smaller child image controls (use element `ref`); the macOS adapter does not yet implement `expect` verification. See [docs/design/v0.12.md](docs/design/v0.12.md).
- **Always blocked**: Password fields (`password:true` / `IsPassword` / `AXSecureTextField`) always report empty values and block any text input **regardless of settings**. UAC prompts, lock screens, and other secure system desktops are always rejected. Assistants cannot operate Pharness's own window (preventing self-approval of permissions or confirmations).
- **One-click Stop**: Clicking **Stop** on the status bar halts all desktop control immediately and cancels pending confirmations; resuming requires manual action inside Pharness.
- **Local audit log**: Every call (including denied, blocked, and cancelled calls) is recorded in the local `desktop_audit` table with timestamp, chat, operation, risk level, decision, target window, and summary—never storing raw sensitive values (`type` logs placeholder syntax only; keyword-matched text is truncated). Keeps the most recent 1,000 entries and can be cleared in Settings.

#### Text Masking and Screenshot Redaction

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

#### MCP Integration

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

### Personal Knowledge Base and Shared Memory

- **Local Notes Folder**: Defaults to the `notes` folder under the Pharness app data directory (created and registered automatically on first launch), or bind any existing folder on the Knowledge Base page. Verified notes and attachments are written under `Pharness/<Topic>/` as plain local Markdown. After publishing, you can edit the files directly with any text editor—Pharness does not perform two-way sync.
- **AgentsMemory**: Bind a local AgentsMemory root folder (containing `10_user` and `30_tasks`) in the UI—or in dev mode via the gitignored `.local/settings.json` `agentsMemory` field (once bound, the database record takes precedence). Access is strictly read-only and can be disconnected anytime.

## Data and Privacy

> [!IMPORTANT]
> **No telemetry.** Pharness does not encrypt the database or Local Profile at rest. Folder grants only govern path sharing. A CLI assistant runs as your OS user and may send file contents to its own provider.

### Network and Outbound Requests

- The browser server and desktop IPC endpoint listen only on `127.0.0.1`, each on a random port by default. The desktop app enforces a strict CSP (`default-src 'self'`, etc.).
- Pharness makes outbound requests only in these cases.
  1. Model API endpoints you explicitly configure and invoke;
  2. Bing RSS queries when triggered inside the Prompt Optimizer (title/link/snippet only);
  3. Looking things up online is a built-in ability the model uses when it needs to (`/config websearch off` disables it). It searches (Bing, then Google; never 360 Search) and opens public pages to read their text and links — by a plain HTTP request first, then the local Chrome or Edge, then a search service you configured with an environment-variable key; the query and the address go to the search site and to the site being opened. every request the page makes is checked before it is sent; the browser only navigates and reads, never clicks, fills in forms or downloads. If agent-browser is installed (`PHARNESS_AGENT_BROWSER` or on `PATH`) and its self-check passes, it drives the local Chrome through a local guard proxy that checks every address; otherwise the built-in browser is used. When a Chinese search finds nothing usable, the model searches again in English;
  4. Local CLI assistants you explicitly dispatch (which use their own network/model settings);
  5. GitHub Releases update checks and package downloads with integrity verification in the desktop edition when auto-update is enabled or triggered manually.
- Once signed in, the browser edition can do everything the app can, so it is only offered on this machine: requests without a sign-in, from other sites or to other addresses are refused. It uses no cookies, and only digests are kept on disk. To sign every browser out, delete `web.json` in the data folder and restart the app.

### Local Data Locations

The SQLite database is stored in your OS user's application data directory by default:

- **Windows**: `%LOCALAPPDATA%\Pharness\projects.sqlite`
- **macOS**: `~/Library/Application Support/Pharness/projects.sqlite`
- **Linux**: `$XDG_DATA_HOME/Pharness/projects.sqlite` (defaults to `~/.local/share/Pharness/projects.sqlite`)

Your database, personal notes, and local assistant credentials live outside the repository. Deleting the source checkout does not erase your data, and release packages never include user data. Application-level encryption at rest is not currently provided.

Pharness also uses the following files in `<dataDir>` and a short-lived memory cache.

- **Original screenshots**: `<dataDir>/desktop/captures/<uuid>.png` (directory `0700`, files `0600`, retains latest 200 files). Originals stay local and are never attached to tool responses by default.
- **Window/UI tree cache**: Short-lived in memory only (unmasked values are used strictly locally for risk evaluation and screenshot redaction, never written to disk).
- **Desktop IPC credentials**: `<dataDir>/desktop/ipc.json` (`0600`, random port + token, deleted on exit) for local MCP communication only.
- **Local Profile (`field -> value`)**: Stored in the `desktop_profile` table in `projects.sqlite` (**unencrypted**, protected by the same OS user-account boundary as the rest of the database). Audit records live in `desktop_audit` (up to 1,000 entries, clearable in Settings).
- **Update staging**: `<dataDir>/updates/` (Unix `0700`) stores update state, staged installer metadata/files, and platform exit-install logs; staged files for completed upgrades are cleaned up on the next launch.

### Model API Key Protection

This repository contains no API keys, local databases, personal paths, or test credentials. On first use in the desktop app, enter your compatible API base URL and key under **Model Routing** (leave key blank for local servers), or use local assistants only.

Connections and model lists are saved in `projects.sqlite`, while API keys are never stored in plaintext in the database:

- **Windows**: Encrypted per current user via Windows DPAPI.
- **macOS**: Stored in the login Keychain.
- **Linux**: Stored via Secret Service (`secret-tool`).
- **Fallback when no keychain is available**: Stored in `model-keys/` beside the database as `0600` files readable only by the current user—**not encrypted**.

The protection boundary is the current OS user account; other software running under the same user account may still retrieve keys. Deleting a connection or clicking **Delete All** removes the associated models and saved keys; keys rejected by the server (`401`/`403`) are also cleared automatically.

## Current Limitations

- Auto routing targets OpenAI Chat Completions text APIs; quality and cost scores are heuristic estimates; cache hits reflect provider-reported usage fields rather than a client-side KV cache.
- Local assistant discovery and usability are separate; Node.js dispatch requires each CLI installed and authenticated, without Python 3; Pi without ACP supports read-only text calls only. Linux desktop control has separate Python/AT-SPI requirements listed above.
- Folder permissions only control whether Pharness passes a folder path to local assistants; they are not an OS sandbox.
- **Desktop input** uses app-level directed background input only: unsupported applications return errors rather than falling back to physical mouse/keyboard simulation.
- **Screenshot redaction** depends on accessibility trees, so canvases, images, videos, and games cannot be auto-redacted (set screenshots to **Keep local only**). Text masking and profile matching are not a full DLP system.
- **Coordinate clicks** use `expect` verification, which is capped by the depth-6 / 1000-node UI tree limit (use element `ref` for deeper controls) and is not yet implemented on macOS.
- **Physical desktop testing is still pending for Linux and macOS.** Linux X11 passed CI smoke tests under Xvfb + openbox. macOS passed offline simulations and read-only CI checks for error handling. Verify on target hardware with `scripts/desktop-check.mjs` and `scripts/desktop-smoke.mjs`.
- Desktop installers are currently unsigned and not notarized (Windows SmartScreen and macOS Gatekeeper may warn or block). Linux automatic exit-updates apply to AppImage with `APPIMAGE` set only; `.deb` users update manually from GitHub Releases.
- **Permanent permissions (v0.36)** live in `.pharness/permissions.json` inside the selected folder and can be inspected, revoked or cleared anytime; they cover command execution only, outbound network approval and file edits are deliberately excluded, and the permission viewer UI is not built yet.
- **Group chat (v0.35)** is live, but members are limited to enabled models and local assistant seats; arbitrary CLI agents, remote agents and self-built callable agents are not wired yet, group turns have no dedicated run ledger, and the formal desktop build was not rebuilt with this round.
- General Cordis host integration, and general-purpose MCP client support remain in design. Multi-assistant work is limited to workers the user approves, and file changes need the user to merge them.
- **Automatic session compaction** is live: when tokens get tight, the oldest run of messages is folded into the summary while the newest messages and the current input stay verbatim; it can be turned off. **Command execution, task checklists, Skills, MCP, shared memory and image input currently have backend foundations and service wiring only, with no UI**; command execution is off by default and never runs unattended; images are stored and retrieved but not yet sent to a model; there is no edit-then-run loop.

## Upgrade Notes

> [!WARNING]
> Databases upgraded across `user_version` steps cannot be opened by older versions of Pharness. Back up `projects.sqlite` before upgrading if you want the option to roll back.

The SQLite schema upgraded to `user_version` 2 in v0.9 and `user_version` 3 in v0.11. v0.12 (adding nullable `pending_jobs.owner_start` for PID-reuse detection) and v0.13 (adding nullable `prefs.lang` for UI language) apply idempotent backward-compatible column additions on startup while keeping `user_version` at 3:

- Migrations run automatically on startup inside transactions (rolling back cleanly on error without leaving a half-migrated database) while preserving all existing projects, chats, tasks, drafts, pins, archives, and messages.
- After upgrading from pre-v0.9, existing projects default to allowing local assistants in the project folder, while global permission defaults to **Ask Each Chat**.
- Desktop Control (v0.11+) defaults to **Confirm per chat** (no read/control access until granted) with irreversible screenshot redaction enabled by default.
- Language (v0.13) defaults to **English** (`en`) when `prefs.lang` is unset; switch to Simplified Chinese anytime in **Permissions & Settings**.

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

- Cross-platform desktop packaging, CI builds ([.github/workflows/desktop.yml](.github/workflows/desktop.yml)), and installation verification instructions: [docs/packaging.md](docs/packaging.md).
- Versioned architecture decisions, migration details, and benchmark records: [docs/design/README.md](docs/design/README.md).

### Desktop Control Self-Check and Smoke Tests

```sh
node scripts/desktop-check.mjs
```

The check reports platform capabilities, open windows, UI tree size and screenshot metadata (dimensions, redaction status and original byte size).

- **Windows** opens a non-activating test window to verify masking and redaction; adding `--input` runs background input tests while checking that the test window never steals foreground focus and the real cursor does not move when idle.
- **macOS and Linux** require the permissions and dependencies listed under [Desktop Control and Privacy](#desktop-control-and-privacy). `desktop-check.mjs` performs a read-only check on the current foreground window (`--input` applies to Windows only).
- **Offline simulations** run without touching your desktop via `node --test scripts/desktop-platform-selftest.mjs`, which is included in `npm test`.

For full cross-platform adapter smoke tests, run:

```sh
node scripts/desktop-smoke.mjs
```

- **Windows**: Creates two WinForms windows (a foreground window and a non-activating target window) to verify capabilities, window listing, UI tree, password/phone masking, screenshot redaction, high-risk blocking, element/coordinate clicks, typing, keys, scrolling, and zero foreground/cursor theft via a background watchdog.
- **Linux X11**: Creates two GTK3 test windows to verify capabilities, UI tree, masking, policy blocking, AT-SPI click/scroll, `background_unsupported` rejection on non-focusable text input, key dispatch, screenshots, and unchanged foreground/cursor (requires `python3-gi`, `gir1.2-gtk-3.0`, `gir1.2-atspi-2.0`, `at-spi2-core`, `xdotool`, `wmctrl`, ImageMagick `import`, and a window manager; plus `xvfb` and `dbus-x11` when headless).
- **macOS**: Verifies `status`, `listWindows`, and structured fault tolerance on `screenshot` (suitable even on CI runners without TCC permissions).

GitHub Actions runs [.github/workflows/desktop-smoke.yml](.github/workflows/desktop-smoke.yml) (Windows: `desktop-smoke.mjs` + `desktop-check.mjs --input`; Linux: `desktop-smoke.mjs` under Xvfb + openbox; macOS: TCC-tolerant `desktop-smoke.mjs`) and [.github/workflows/test.yml](.github/workflows/test.yml) (`npm test` across all three platforms) on pushes to `main`, pull requests, and manual triggers.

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

See the [product characteristics comparison](docs/harness-comparison.en.md) ([简体中文](docs/harness-comparison.md)). The broader historical overview is kept in [docs/compare.md](docs/compare.md).

The comparison also discusses planned work. The [feature overview](#features-overview) describes what is available today.

## Acknowledgements and Licensing

- Local assistant dispatch was adapted from [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast) and now runs in Node.js. Only its [MIT License](vendor/agent-cast/LICENSE) and [NOTICE](vendor/agent-cast/NOTICE) are retained; the original Python script is no longer bundled.
- Desktop builds stage the corresponding Node.js runtime license at `src-tauri/runtime/NODE-LICENSE.txt`.

---

<p align="center"><a href="docs/compare.md">Comparison</a> &nbsp; · &nbsp; <a href="docs/design/README.md">Design Docs</a> &nbsp; · &nbsp; <a href="docs/packaging.md">Packaging</a></p>
<p align="center"><strong>English</strong> &nbsp; | &nbsp; <a href="README.zh-CN.md">简体中文</a></p>

## Command line (CLI)

The desktop app, terminal, scripts and servers without a screen all use the same conversations, tasks, models and memory. Requires Node.js 24.

Run `npm link` once in the repository root to use `pharness` from any folder, or run `node apps/projects/cli.mjs` without installing anything.

```bash
pharness                                 # terminal interface; type / for commands
pharness provider add https://api.example.com/v1   # connect a model; the key is typed hidden, leave empty for a local server
pharness project add .                   # add this folder as a project
pharness exec "add the missing unit tests and run them"
pharness dispatch "write docs for A and check B for security problems"   # several projects and agents in parallel
pharness exec --background "tidy the dependencies"   # keeps running after you close the terminal
pharness task list                       # progress; then task diff|merge|undo <id>
pharness server status                   # background service: start, stop, restart
```

- No external agent is needed. Installed ones such as Claude Code and Codex are detected; choose one with `--agent <id>`.
- Changes stay in an isolated copy until you confirm `pharness task merge <id>`. Nothing is committed to Git for you.
- Output follows the app language. Use `--lang en|zh` to override it.
- `--json` prints one JSON object per line. Exit codes: 0 success, 1 failure, 2 usage, 3 waiting for approval, 4 not found, 5 canceled, 6 timeout, 7 unavailable.
- Pipes and scripts never approve anything for you. `--db <path>` or `PHARNESS_DB` selects the database.

See the [command reference](docs/commands.md), and the [v0.59 design record](docs/design/v0.59-one-core-four-faces.md) (Chinese) for platform support and test results.

## Connectors

The plug icon at the bottom of the sidebar opens one place for connectors, Skills and MCP servers, with a search box that covers all three.

- Services that offer sign-in open your browser; ones that need nothing are under **No key**. The rest ask only for the key they require. No addresses to fill in.
- GitHub uses the `gh` account already signed in on this computer. Without `gh`, paste a token; device sign-in needs a GitHub OAuth App ID that this build does not ship.
- MCP servers can be described in chat and configured by the assistant; secrets go through a private form and never enter the conversation. Pharness never installs packages on its own.
- Software without an official interface (personal WeChat, Meituan, 12306, Taobao, ...) is not connected.
