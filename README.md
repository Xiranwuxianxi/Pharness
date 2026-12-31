<h1 align="center">Pharness</h1>

<p align="center"><strong>Your personal AI workspace for getting a team of assistants to work as one.</strong></p>
<p align="center">Desktop for Windows, macOS and Linux · The browser and CLI share the same local data</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center"><a href="https://github.com/Xiranwuxianxi/Pharness/releases/latest"><strong>Download Pharness</strong></a> · <a href="#quick-start">Quick Start</a></p>

<p align="center">
  <img src="docs/assets/pharness-hero.webp" width="100%" alt="Four distinct workstations feed pieces of a single deliverable into a central hub">
</p>

<a name="at-a-glance"></a>

## Core Strengths

1. **One lead agent, a team at your fingertips.** By default, Pharness looks for AI assistants already on your computer, such as Claude Code, Codex, Gemini / Antigravity, Grok, Kimi, OpenCode, Pi, WorkBuddy and Qwen. Aevra, your lead agent, brings them together with the models you connect. It breaks down the goal, assigns work, checks the results and merges them into a deliverable. You can rename Aevra.
2. **Aevra can do the work itself.** It can find files across your computer and read Word, PowerPoint, Excel, PDF and scans, within your access settings. It can stage file edits for review, run commands, browse, operate desktop apps and schedule work. Connectors, Skills and shared memory are available in the same workspace.
3. **Local data, with delegation on your terms.** Workspace data lives on your machine, with no telemetry and zero third-party npm dependencies. [Fully Managed mode](#fully-managed-mode) is off by default. When you enable it, two different models have to agree before a risky step can proceed.

## In the Workspace

**Main workspace** — Talk to Aevra, switch projects and review work in progress.

![Pharness main workspace](docs/assets/screen-main.png)

**Team collaboration** — Follow assignments and review what each assistant hands back.

![Pharness team collaboration view](docs/assets/screen-crew.png)

> Screenshots use sample data. A demo model answered in the first one; in the second, the three lines were written by the real Claude, Codex and Gemini assistants on the machine.

## Quick Start

### Desktop Edition

[Download the installer for your platform](https://github.com/Xiranwuxianxi/Pharness/releases/latest). Open Pharness, connect a model or use a supported local assistant, then give Aevra a goal. See the [source build instructions](docs/readme/development.md#desktop-edition) for the Node.js, Rust and Tauri requirements.

### Browser Edition

From the repository root, with **Node.js 24 or later**:

```sh
npm start
```

This opens the local workspace in your browser. If the desktop app is already running, type `/web` in a chat or run `pharness web` to open the same workspace.

### Inspect Local Assistants

Run `npm run agents` in the repository to see what Pharness found. Local CLI assistants need their own installation and sign-in. For a terminal or headless workflow, see the [CLI guide](docs/readme/cli.md).

## How Aevra Coordinates the Team

Give Aevra an outcome. It splits and assigns the work, runs independent tasks in parallel, brings the results back for cross-checks, then merges the verified work and hands it back to you.

![You set the goal, Aevra splits the work, assistants work in parallel, results are cross-checked, and Aevra merges and delivers](docs/assets/crew-flow.en.svg)

Pharness coordinates local assistants through its own Node.js `local-agent-cast` dispatcher. The [MIT notice and license](#acknowledgements-and-licensing) for the original agent-cast are kept in [`vendor/agent-cast`](vendor/agent-cast).

## Fully Managed Mode

Fully Managed mode starts **off**. Once you explicitly enable it, eligible work proceeds without approval pop-ups at each step. Two different models independently review a risky step, then each checks the other's reasoning. The step runs only if both agree to approve it. Otherwise Pharness pauses and asks you.

![A risky step goes to two different models for independent review. They cross-check each other's reasoning. Two approvals allow execution. Otherwise Pharness stops and asks you.](docs/assets/managed-review.en.svg)

Payments, publishing, pushes, privilege escalation and actions involving passwords always stay under your direct control. Pharness backs up files before changing them so you can restore the originals.

## Guides

| Guide | What it covers |
| --- | --- |
| <a name="why-pharness"></a><a name="2-model-providers-local-assistants-and-portable-notes"></a><a name="3-project-and-conversation-isolation"></a><a name="features-overview"></a><a name="bilingual-ui"></a><a name="files-and-folders"></a><a name="prompt-optimization"></a><a name="personal-knowledge-base-and-shared-memory"></a><a name="current-limitations"></a>[Workspace and features](docs/readme/workspace.md) | Files, models, assistant dispatch and shared memory |
| <a name="7-background-desktop-control-v011--v012"></a><a name="desktop-control-and-privacy"></a><a name="first-time-onboarding"></a><a name="background-input"></a><a name="authorization-and-security-policy"></a><a name="text-masking-and-screenshot-redaction"></a><a name="mcp-integration"></a>[Desktop control](docs/readme/desktop-control.md) | Background input, screenshot redaction and desktop MCP |
| <a name="5-local-storage-and-explicit-network-access"></a><a name="folder-permissions"></a><a name="data-and-privacy"></a><a name="network-and-outbound-requests"></a><a name="local-data-locations"></a><a name="model-api-key-protection"></a><a name="upgrade-notes"></a>[Data and privacy](docs/readme/privacy.md) | Outbound requests, local storage, credentials and folder permissions |
| <a name="command-line-cli"></a>[Command line](docs/readme/cli.md) | Terminal, scripts and headless workflows |
| <a name="connectors"></a>[Connectors, Skills and MCP](docs/readme/connectors.md) | Sign-in, service connections and MCP setup |
| <a name="desktop-edition-vs-browser-edition"></a><a name="1-responsive-desktop-ipc"></a><a name="4-a-small-runtime-footprint"></a><a name="6-offline-tests-and-design-history"></a><a name="desktop-architecture"></a><a name="auto-update"></a><a name="development-verification-and-distribution"></a><a name="desktop-control-self-check-and-smoke-tests"></a><a name="repository-structure"></a><a name="how-it-compares"></a>[Setup and development](docs/readme/development.md) | Source builds, architecture, testing and [packaging](docs/packaging.md) |

[Design history](docs/design/README.md)

## Acknowledgements and Licensing

- Pharness's Node.js dispatcher was adapted from [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast). [`vendor/agent-cast`](vendor/agent-cast) retains the upstream [MIT License](vendor/agent-cast/LICENSE) and [NOTICE](vendor/agent-cast/NOTICE). The original Python script is no longer bundled.
- Desktop builds stage the matching Node.js runtime license at `src-tauri/runtime/NODE-LICENSE.txt`.
