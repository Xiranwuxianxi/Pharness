<h1 align="center">Pharness</h1>

<p align="center"><strong>Your personal AI workspace for getting a team of assistants to work as one.</strong></p>
<p align="center">Desktop for Windows, macOS and Linux · The browser and CLI share the same local data</p>
<p align="center"><strong>English</strong> · <a href="README.zh-CN.md">简体中文</a></p>
<p align="center"><a href="https://github.com/Xiranwuxianxi/Pharness/releases/latest"><strong>Download Pharness</strong></a> · <a href="#quick-start">Quick Start</a> · <a href="#version-history">Version History</a> · <a href="#whats-next">What's Next</a></p>

<p align="center">
  <img src="docs/assets/pharness-hero.webp" width="100%" alt="Four distinct workstations feed pieces of a single deliverable into a central hub">
</p>

<a name="at-a-glance"></a>

## Why Pharness

You may already have several AI assistants installed and a few model providers connected. Usually each works alone and you copy things between them. Pharness puts them in one workspace: **you set the goal, they split the work, check each other and hand you the result.**

- **Every conversation can use a team of agents.** Your companion, standalone chats, project chats and Bots all work this way.
- **Aevra, your companion, keeps the whole picture.** It sees every project, finds files anywhere on your computer and does hands-on work itself.
- **Let go without losing control.** Two different models review risky steps, commands run in a sandbox, and your real files are backed up before they are touched.
- **Everything stays on your computer.** No telemetry, zero third-party npm dependencies, no Docker.

## Workspace

**Main workspace** — The conversation is in the middle, files and web pages open on the right, and projects are on the left.

![Pharness main workspace](docs/assets/screen-main.png)

**Working as a team** — See who got which part, who is still working and what each one returned.

![Several agents working together in Pharness](docs/assets/screen-crew.png)

**Starter ideas** — Every new chat offers four ideas to drop into the message box: one continuing your work and three you have not tried, including something from recent news.

![Starter ideas in Pharness](docs/assets/screen-ideas.png)

> The screenshots use sample data. A demo model answered in the web page example. In the team example, the three taglines were really written by Claude, Codex and Gemini running locally. The starter ideas shown are preset examples.

## Features

### Teams of agents, everywhere

- **Any conversation.** Your companion, standalone chats, project chats and Bots split work when it helps, run the parts in parallel, then check and merge them. Simple requests are handled directly, without pulling in extra agents.
- **The assistants you already have.** Pharness finds Claude Code, Codex, Gemini / Antigravity, Grok, Kimi, OpenCode, Pi, WorkBuddy, Qwen and others on your computer and works with them alongside your connected models.
- **One model is enough.** It gets a second, fresh context and acts as its own sub-agent for sharing and checking work.
- **No stepping on toes.** Assistants that change files each work in their own copy. You see the differences before anything is merged.
- **Quota fallback.** When an assistant runs out of quota or is rate-limited, a backup model steps in first, then another assistant. When a sign-in is needed, only a usable model of the same assistant steps in. Timeouts, cancellations and file-writing tasks are never handed to another assistant silently.
- **Group chat.** Let several models and assistants discuss a question in front of you. Join in at any time, or choose who leads.
- **Nothing hidden.** Who is working, how far along, how long it took and what came back are all in the conversation.

![You set the goal, the conversation splits it, several assistants work in parallel and check each other, and the result is merged](docs/assets/crew-flow.en.svg)

### Aevra, your companion

- Always at the top of the sidebar, looking after all projects and tasks. You can rename it.
- The light around its card shows how busy it is: the more it is doing, the faster it turns. Tell Aevra to speed it up or slow it down.
- No need to choose a folder first. Say "find last month's quote" and it searches your computer, automatically skipping credentials, browser profiles and system folders.
- Reads and changes files, runs commands, browses the web, operates desktop apps and controls Pharness itself: creating projects and handing out tasks.
- To change a setting, just say so in any conversation. No need to open Settings.
- It asks before steps that need your approval, or you can hand the job over in [Fully Managed mode](#fully-managed-mode).

### Files

- Drop a folder or any file into any conversation.
- Reads Word, PowerPoint, Excel, EPUB, PDF, scans and images. Text recognition runs on your computer.
- Changes go into a copy first. Review the differences, save them, and undo them later if you want.
- Click a web page, document or image mentioned in an answer to open it. Web pages and Markdown open right beside the chat.

### Web and browser

- Ask about the weather without naming a city. It finds out where you are, and scheduled reports work too.
- Decides by itself when to look something up, then searches, opens pages, follows links and cites its sources.
- Search needs no sign-in and no key. Every question is looked up live with several services, merged, ranked and dated, with newer pages first when you ask about something recent.
- Built-in web panel. You sign in to websites yourself, and it never handles your password.
- Clicks buttons and fills in forms for you, and asks before submitting.

### Desktop control

- Works in windows in the background, without taking your mouse, your keyboard or the foreground.
- Password fields are off limits, sensitive parts of screenshots are blacked out, dangerous actions are blocked, and one click stops everything.

### Models

- Pick a provider template and enter only the key; if the service has no model list, enter a model name too. Custom addresses auto-detect five API formats: OpenAI Chat, OpenAI Responses, Anthropic, Gemini and Ollama. The latter four were tested with mock services, not yet with real accounts one by one.
- Chooses a model by task difficulty. Connections that run out of quota move to a waiting area until you restore them with one click.
- Lower token usage: the instructions and tool list stay the same within a conversation, so provider prompt caches can hit, and memory is sent only when relevant.
- Long conversations look after themselves: the limit follows what the model really supports, up to 400k tokens on automatic, and at 80% the AI summarizes the older part.
- One click beside the message box improves your prompt, and undo brings the original back.

### Connectors, Skills and MCP

- One place and one search box. Sign in where sign-in is supported, with no addresses to type.
- Search and install Skills from SkillHub and ClawHub, or import the ones your other tools already have.
- To add a service, just ask in a conversation. Keys go through a separate private form, never into the chat.

### Bots and scheduled work

- Say "summarize the changes every Monday morning" and the task is set up. Change or stop it at any time.
- Bots have their own role, long-term notes and goals. They can watch folders and progress and tell you when something is done.
- For larger goals, a Bot leads by itself and shares the work among several assistants.

### Memory and knowledge

- Keep important facts and preferences and reuse them next time.
- Your companion, chats and projects share one memory: say it once and it is known everywhere. Only relevant items are sent, with no extra copy kept. Deleting a chat stops using what was said there, and you can see which items were included and remove them one by one.
- Every new chat opens with four starter ideas: one picking up your ongoing work and three new ones, including one inspired by recent news. Ideas you have seen stay away until everything has been shown. Click one to put the full request into the message box, or ask for another batch.
- After each answer you also get up to three short suggestions for what to say next. Click one to fill the message box, or just ask to turn them off.
- Your connected model comes up with the starter ideas from memory on this computer. Headlines come from public feeds (IThome, sspai, Solidot, Hacker News and GitHub), and those requests carry nothing about you. With memory off, only built-in ideas appear and no request is sent.
- Notes are plain Markdown files that open without Pharness.

### One set of data, three ways to use it

- The **desktop app, browser and command line** share one local service and stay in sync.
- The command line can chat, hand out tasks and run in scripts, and has a terminal interface.
- The desktop app uses the system's own web view instead of shipping a browser engine, and shows real memory and CPU use at the bottom.
- English and Chinese, with automatic updates.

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

## Fully Managed Mode

Fully Managed mode starts **off**. Once you explicitly enable it, eligible work proceeds without approval pop-ups at each step. Two models from different providers independently review a risky step, then cross-check each other's reasoning. The step runs only if both agree. If either disagrees, or two different providers aren't available, Pharness falls back to asking you step by step.

![A risky step goes to two different models for independent review. They cross-check each other's reasoning. Two approvals allow execution. Otherwise Pharness stops and asks you.](docs/assets/managed-review.en.svg)

Commands run in a **built-in sandbox**: nothing to install, no Docker, no resident process. It starts with the first command in a throw-away copy and is cleaned up when the reply ends. It can read files on your computer while real files stay untouched; files that tests or builds write along the way are not brought back. Changes made inside come back and are saved automatically only after both models approve them, with one-click undo. Commands that must touch the real folder, such as Git or installing packages, get an automatic backup first, with Restore one click away. One switch turns the sandbox on and off.

Payments, publishing, pushes, privilege escalation, actions involving passwords, `git clean`, Git history rewrites and content too large to review always stay under your direct control. On Windows the sandbox cannot block network access or reading, and it cannot block deletion in the few folders another tool has already made writable to low-privilege programs; that is why real files are backed up before they are touched. On macOS and Linux it also cuts off the internet and hides key folders; on the few Linux distributions that cannot create a sandbox, Pharness backs up or asks you first.

<a name="version-history"></a>

## Version History

### 0.6.1 (current)

| Area | What changed |
| --- | --- |
| **Picking up again** | A cut-off answer continues from where it stopped instead of starting over. After Pharness closes or crashes, background tasks continue the next time it starts; those that had already run commands or used outside services wait for you. |
| **Privacy** | When improving a prompt, a search that might carry something private is no longer sent, and you are told. With web search off, nothing is sent. |
| **Backups** | Now include group chats, the steps and sources behind each answer, checklists and the progress log of long-running goals. |
| **Computer control** | It stops and hands over to you at sign-ins, passwords and codes. On Windows and macOS, press Esc at any time to take back control. macOS now checks the target before clicking or typing. |
| **License** | Open source under AGPL-3.0. The name and icon are not included. |

See the [0.6.1 release notes](docs/releases/v0.6.1.md) for the full list.

### 0.6.0 (2027-01-01)

| Area | What changed |
| --- | --- |
| **Fully Managed mode** | New, and off by default. Two models from different providers review each risky step on their own. It runs only if both agree; otherwise Pharness stops and asks you. |
| **Safety** | A built-in sandbox with nothing to install and no Docker. Commands that must touch the real folder get an automatic backup first, with one-click restore. |
| **Files** | Drop files and folders into any conversation. Click a file mentioned in an answer to open it; web pages, Markdown, images and source code open beside the chat. |
| **Search** | No sign-in and no key. Questions are looked up live with Parallel, Exa and public sources such as Wikipedia, then merged, ranked and dated. It asks first when a search might carry something private. |
| **This computer** | Checks which programs are installed or running, and can operate them from ordinary conversations after asking you the first time. |
| **Ideas** | Four in every new chat: usually one continuing your work, one from recent news and the rest new directions. Most answers also suggest up to three things to say next. |
| **Weather** | No need to name a city, and scheduled reports work too. |
| **Memory** | Your companion, chats and projects share one memory. Only related items are sent; you can see which ones and remove them one by one. |
| **Long conversations** | The limit follows the model's real context window, up to 400k tokens on automatic. At about 80% the older part is summarized, and original messages are kept. |
| **Long tasks** | Conversations, background tasks and long-running goals no longer stop at a step, time or token count. When one approach keeps finding nothing new, it changes direction and goes on. If a model runs out of quota the next one continues from the same point; work stops only when none has quota left. |
| **Models** | Most provider templates need only a key, custom addresses support five API formats, and connections with no quota or an invalid key move to a waiting area. |
| **Local assistants** | When a model is out of quota, the same assistant switches to one that works; some also do this when a model needs a sign-in. Ask every ready assistant at once, and hold group chats with up to 20 members. |
| **Reliability** | Instructions and tools stay the same on every turn, so the model is far less likely to forget what it can do halfway through. |
| **Chat** | Resend unanswered messages, see each step and the total time, quote a passage, ask on the side and press Ctrl+K to find chats and actions. One attach button, and no extra confirmation when sending. |
| **Installer** | Sharper icons, our own artwork, and setup in English or Chinese. |

**Before you update:** your projects, chats and settings are kept, though backing up first is still a good idea. On Windows the sandbox cannot block network access, reading files, or deletion in the few folders another tool has already opened up. Anthropic, Gemini, Ollama and OpenAI Responses were tested with simulated services only. The interface has been checked by hand on Windows only; on macOS and Linux only automated tests without the interface were run. See the full [0.6.0 release notes](docs/releases/v0.6.0.md).

<details>
<summary><strong>Earlier versions</strong></summary>

**0.5.0** (2026-12-31)

- Connect outside services by asking, with 140 in the catalog at the time. Keys go into a private form the model cannot see.
- Mail for Gmail, QQ Mail, NetEase, iCloud and others: it reads mail and saves drafts, and you press send.
- The main agent can run Pharness and programs on your computer, and hand work to sub-agents.
- Web pages open beside the chat in tabs shared by you and the AI.
- The desktop app, browser and command line share one background service and stay in sync.
- A new main window with chat in the middle, files on the right and real memory and CPU use at the bottom.

See the full [0.5.0 release notes](docs/releases/v0.5.0.md).

**0.4.0** (2026-12-30)

- The workbench can search a project and create, rename and delete files.
- Tasks arriving from chat apps are stored on this computer, survive a restart and get signed replies.
- Connectors can sign in through the browser, with encrypted tokens you can revoke.
- It can operate the browser already on your computer instead of bundling one.
- Fixed mismatched errors in the Windows background service.

**0.3.0** (2026-12-30, tag only, no installers)

- Answers appear word by word.
- A step that keeps repeating without progress is stopped and another approach is tried.
- A lasting usage ledger by day and by model.
- A three-pane workbench, debates between assistants and automatic switching when quota runs out.
- Assistants changing the same Git repository each work in an isolated folder.

**0.2.0** (2026-12-29)

- Aevra, the always-present companion.
- Connectors, Skills and MCP in one place.
- Desktop control recognizes text and blacks out sensitive areas. Takeover mode is off by default.
- Canceling a task ends its whole group of programs, and commands are checked more strictly.

**0.1.0** (2026-12-26)

- The first desktop version: projects and chats, model connections and automatic selection, local assistants, Bots and scheduled tasks.
- Knowledge base and shared memory, prompt optimization and background desktop control.
- English and Chinese, data export and import, and automatic updates.

</details>

<a name="whats-next"></a>

## What's Next

### Better long tasks

Step limits and switching between models are already fixed in 0.6.0. These parts are **not done yet**.

| Today | Planned |
| --- | --- |
| Being stuck is judged by whether new results came back, or by the model's own report | Pharness also checks progress against the goal itself |
| Each step of a long-running goal carries only a short text record | A clear record of what is done, what is left and the evidence, so work survives a restart or a change of assistant |
| Long-running goals can only read: no file changes, no web search or pages | File changes in a copy and web lookups within the permissions you give, saved after you confirm |
| One long-running goal moves forward at a time | Several goals that do not affect each other can run together |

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

<a name="acknowledgements-and-licensing"></a>

## License

Pharness is open source under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).

- **You may** use, study, change, share and sell it, including at work.
- **In return**, if you distribute a modified version, or let people use one over a network, you must offer those users its source code under the same license.
- **The name and icon are not included.** "Pharness" and the "P" icon are not licensed under the AGPL. Give a modified version you distribute its own name and icon. See [Name and Icon](TRADEMARKS.md).

Copyright (C) 2026-2027 Xiranya. This is a summary; the [license text](LICENSE) is what applies. Third-party parts keep their own licenses.

## Acknowledgements

- Pharness's Node.js dispatcher was adapted from [agent-cast](https://github.com/KKKKhazix/khazix-skills/tree/main/agent-cast). [`vendor/agent-cast`](vendor/agent-cast) retains the upstream [MIT License](vendor/agent-cast/LICENSE) and [NOTICE](vendor/agent-cast/NOTICE). The original Python script is no longer bundled.
- Desktop builds stage the matching Node.js runtime license at `src-tauri/runtime/NODE-LICENSE.txt`.
