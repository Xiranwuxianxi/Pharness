# Using the workspace

[← Back to Pharness](../../README.md) · [简体中文](workspace.zh-CN.md)

## At a Glance

| Focus | What you can do |
| :--- | :--- |
| **Projects** | Keep tasks, drafts and chats together. Route a prompt to a model or choose an installed CLI assistant. |
| **Files** | Drag a folder or any file into a chat: Pharness finds the original on this computer and reads Word, PowerPoint, Excel, EPUB, PDF, scans and pictures. |
| **Knowledge** | Your companion, chats and projects share one memory. Review sources before saving Markdown notes to the local notes folder. Search AgentsMemory in read-only mode. |
| **Privacy** | Keep history in local SQLite with no telemetry. [See what leaves your machine](privacy.md#network-and-outbound-requests). |
| **Teamwork** | Your companion, standalone chats, project chats and Bots all split work, hand parts to local assistants and models, then check and merge the results. On by default; switch it off in Settings. |
| **Scheduled work** | Say "summarise the changes every Monday morning" in a chat. Pharness creates the task and shows a card to change, pause or delete it. You can also say "tell me the weather every day" without naming a city. |
| **Skills** | Use the built-in Skills, import the ones other tools already have on this computer, or search SkillHub and ClawHub inside the app. |
| **Desktop control** | Work in the foreground while an assistant operates a supported window in the background, leaving your mouse and keyboard free. |
| **Desktop app** | The app uses the system WebView. The bilingual UI and auto-updater add no npm or Rust dependencies. |
| **Verification** | Run offline tests and trace decisions in the [design history](../design/README.md). |

### Inspect Local Assistants

```sh
npm run agents
```

Discovery lists candidates. Dispatch runs in Node.js through `apps/projects/cast.mjs` and `assistants-*.mjs`; it does not require Python 3. Install and sign in to the CLI you want to use.

API models can list, search and read text files in the folder you chose, and create, edit, move or delete them (changes are prepared first and saved only when you click after seeing the full diff; you can undo). They can also look things up on the web by themselves: search, open pages, follow links, and cite what they used. This runs in the background with the Chrome or Edge already on your computer and does not touch your everyday browser. "Web" is on by default. Runs nobody started do not search or open pages. Weather is the exception: only city-level coordinates or a place written in the task are sent. Once files or other private content have been read, a search that carries an email address, phone or ID number you did not write, or a long passage, is shown to you first. So is an address the model made up that could carry content. They are sent only if you approve. When a site wants a sign-in or a human check, the assistant does not work around it; a button appears under the reply and you sign in yourself in a separate window. The parts of files and the page text it reads are sent to your connected model service; sensitive files and links are not read, and outside the chosen folder only what you attached to the conversation can be read — except for your companion, which may look anywhere except private locations (see [Files and Folders](#files-and-folders)). Chats, projects and Bots share one execution loop, which shows real steps and sources and can be stopped at any time. If a model does not support tools, Pharness says so and asks you to choose another one.

Since v0.22, the desktop app has assistant seats and a shared quota ledger. Clear evidence of exhaustion blocks calls; an expired reset time only allows a single probe, which does not mean quota is back. Bot dispatch uses task packages that need your approval by default; if a package changes, it is reviewed again, and each approval and start counts toward a cap of 10 per goal in a rolling 24 hours. Dispatch is read-only analysis by default: it does not change your project files, and its answer is only reference material that still needs your review and acceptance. A failure does not trigger an automatic relay or handoff.

A Bot can act as a coordinator: it decides whether to do the work itself or split it into up to 6 subtasks, with up to 3 assistants working in parallel, and it reports back at the end. The Bot and its read-only helpers share the same limits. Codex runs in its read-only sandbox; before it starts, Pharness turns off and re-checks the MCP servers, plugins, hooks and built-in web access you configured (the sandbox does not cover those, and it can still read files outside the folder). Claude gets reading tools only, limited to the working folder. Assistants without a verified read-only mode cannot be a Bot's main assistant (ordinary chats are unchanged), and an ACP main assistant works only when you click run, never on its own or on a schedule. ACP assistants have write requests refused, but they may not ask, so a plan that depends on them needs your approval. Antigravity, Qoder, ZCode and OpenClaw do not take Bot dispatch. A helper's "done" is only its own claim; results that do not say whether they are finished wait for your review and never unlock later tasks.

In regular and project chats, Codex and Claude keep their restricted startup, while ACP, Antigravity, Qoder, ZCode and OpenClaw can collaborate inside a host-verified isolated copy (an empty copy for text-only tasks). File changes go through conflict checks and become a pending diff; nothing reaches the project until you have seen the full diff and clicked merge, and a merge can be undone. With [Fully Managed mode](../../README.md#fully-managed-mode) on, changes are saved automatically once both models approve them. Bots, scheduled runs, group chats and unattended runs keep the stricter read-only policy: when a Bot needs files changed, only Codex and Claude can edit an isolated copy, and the merge waits for your confirmation. If the project's files changed in the meantime, the whole merge is refused. Nothing is committed, pushed or installed automatically.

## Why Pharness

Switch projects while an assistant is still working. Where will its reply go? Which folder can it see? Can you keep writing while it waits for a model?

Working across repositories, APIs and local assistants exposed four recurring problems. Pharness was built from scratch around those daily tasks, from the native shell and local IPC to SQLite, routing, desktop control and updates. You can run the workspace without cloud hosting.

| Problem | Design choice |
| :--- | :--- |
| Folder pickers, assistant scans and slow model calls can stall the UI. | Independent requests can finish while a slow one is pending. |
| Different vendors and CLIs require different workflows, and proprietary notes are hard to move. | Connect multiple providers and local assistants. Keep verified notes as ordinary Markdown. |
| Scattered tasks, chats, drafts, permissions, prompts and notes make it easy to mix projects. | Bind projects to folders, review access per chat and refine a prompt before sending it. |
| Bundled browser engines and extra services cost disk space, memory and maintenance time. | Use the system WebView and call installed CLI tools directly. |

<a name="2-model-providers-local-assistants-and-portable-notes"></a>

## Model providers, local assistants and portable notes

- **Model routing**: Pick a provider template and paste a key, or enter your own base URL. A custom address detects the API format by default: OpenAI Chat Completions, OpenAI Responses, Anthropic Messages, Google Gemini or Ollama. You can also choose the format yourself. Pharness guesses from the address, and tries another format if it cannot list models. A full endpoint address is recognized at once. Pharness lists the models the service offers and you tick the ones to import; later refreshes keep that selection and never add models you did not choose. Identical names are distinguished by provider. A connection whose key is rejected or whose quota is used up moves as a whole into a waiting area with its key kept, so it can be restored in one click, kept without further prompts, or deleted. A model that disappeared from the service removes only itself. Recovery is never automatic: a background check only marks the connection as restorable and asks. It routes tasks by tier and shows token usage and latency for the last request. The four new formats were tested only with mock services for listing models, full replies, streamed replies and tool round-trips. They were not tried with real accounts one by one. OpenAI Responses does not carry thinking into the next turn. Tool round-trips are unaffected.
- **Catalog management** lets you add, enable, disable or delete models, edit routing attributes and reconcile the list on refresh. A rejected key (`401`/`403`) or exhausted quota moves the whole connection to the waiting area and stops routing to it, with its key kept. A `404`/`410` removes only the delisted model.
- **Local assistants**: Node.js adapters work with Claude Code, DeepSeek Harness, Gemini / Antigravity, OpenCode, and other local CLI assistants. Assistant discovery and availability are evaluated separately; Pi supports read-only plain-text direct calls when ACP is unavailable. Execution requires each assistant's own installation and login; Python 3 is not required for dispatch.
- **Knowledge base**: After verification, Pharness writes standard Markdown notes and local attachments to its own local notes folder. Even if you close or stop using Pharness, your notes remain standalone and portable with no proprietary lock-in.

<a name="3-project-and-conversation-isolation"></a>

## Project and conversation isolation

- **Projects and standalone chats cleanly separated**: Organize tasks and conversations inside project spaces bound to local folders, or start standalone chats (v0.9) without binding a project—both support full-text search, branching, pinning, archiving, and Markdown/JSON export.
- **Explicit folder permissions**: Two-tier rules (global and per-project) control whether a folder path is passed to local assistants. Grants are recorded per `(conversation, folder)` pair, immediately invalidated if the folder changes or the conversation is deleted, and accompanied by clear boundary notices.
- **Independent drafts** stay with each chat. Background replies return to the original conversation even if you switch projects. Since v0.12, interrupted pending jobs also check OS process start times so PID reuse after a crash cannot permanently lock a conversation.
- **Refine prompts before executing**: Built-in prompt optimization (v0.10) rewrites the draft in the composer on one click and can be undone; it never runs the task or dispatches local assistants, and verifies uncertain or niche facts via search before you confirm the sources.

## Features Overview

<details>
<summary><strong>All 14 modules and their capabilities</strong></summary>

| Module | Capabilities |
| --- | --- |
| **Project Spaces** | Link local folders to isolate To Do / In Progress / Done tasks per project. Adding a folder never auto-scans repository files. Supports Board and List views, search, archiving, and folder relinking. |
| **Standalone Chats (v0.9)** | Start conversations without binding a project; supports full-text search, branching, renaming, pinning, archiving, export, deletion, and optional per-chat working folder binding. |
| **Folder Access (v0.9)** | Controls whether local folders are passed to local assistants: 3 global levels (Full Access / Ask Each Chat / No Access) and 4 project levels (Follow global / Allow directly / Ask per conversation / Do not provide folder), with per `(chat, folder)` grants and instant revocation. |
| **Conversations** | Create, save, full-text search, branch, rename, pin, archive, and export to Markdown / JSON; independent draft persistence; background replies never cross-talk when switching projects or chats. |
| **Prompt Optimization (v0.10)** | Available next to the composer. One click rewrites the draft in place and can be undone; a small form appears only when key information is missing. It never runs the task, writes to chat history or dispatches local assistants; Bing RSS factual checks when needed. |
| **Files and Folders** | Drag folders or any file into any conversation (ordinary, project, Bot, companion, side question): Pharness looks for the original on this computer by name, size and modification time and keeps only its path, storing a local copy (up to 300 MB per item) only when the original cannot be found. Reads Word, PowerPoint, Excel, EPUB, PDF, scanned PDFs and pictures (offline system text recognition). Your companion can search and read across the whole computer without choosing a folder first, skipping private locations. |
| **Group Chat (v0.35)** | Let several models and local assistants discuss visibly inside a conversation: members have names and avatars, the host moderates by default and a member can be chosen instead, messages persist and the desktop refreshes live; group speaking is read-only. |
| **Model Routing** | Templates for major providers (paste a key, or use a custom address); a custom address detects among five API formats by default, or you can choose; on import Pharness lists the models on the service so you can tick which ones to add, and later refreshes keep that selection without adding back models you skipped; multi-provider support with provider-scoped duplicate names; manual add/edit/enable/disable/delete and refresh reconciliation; a connection whose key is rejected or quota is used up moves as a whole to a waiting area with its key kept, shows an estimated reset time, and can be restored in one click, kept without further prompts, or deleted; a model that disappeared from the service removes only itself; recovery is never automatic, and a successful background probe only notifies you; task-tiered auto-selection with token usage and latency display. |
| **Local Assistants** | Inspect discovered entries via `npm run agents`; desktop app confirms before sending; Node.js adapters support multiple local CLI assistants (auto-discovered via `PATH` or overridden via `PHARNESS_DSH` / `PHARNESS_OPENCODE`); read-only text fallback for Pi without ACP. |
| **Personal Knowledge Base** | Collect from any message via "Save to Knowledge", or create new excerpts and paste images (with local OCR); review text, category, source, and verification evidence before writing to `Pharness/<Topic>/` under the local notes folder. |
| **Shared Memory** | Bind a local AgentsMemory root folder for read-only lookup of user docs and active tasks; disconnect anytime; never writes back to the memory repository. |
| **Desktop Control (v0.11 / v0.12)** | Let local assistants inspect windows and UI trees, take redacted screenshots, click, type, press keys, and scroll in the background without stealing your mouse, keyboard, or foreground focus; Windows, macOS and Linux X11 check that the target is still the same control before clicking or typing; password blocking, text masking, Local Profile placeholders, irreversible screenshot redaction, high-risk auto-blocking, local audit log, and one-click Stop across Windows, macOS, and Linux. |
| **Bilingual UI (v0.13)** | Full English and Simplified Chinese interface (defaults to English). Switch instantly in Permissions & Settings; stored in local SQLite (`prefs.lang`) and shared between desktop and browser editions. |
| **Auto-Update (v0.13)** | Lightweight GitHub Releases updater with `latest.json` + SHA256 verification. Checks and downloads unobtrusively in the background, never prompts while tasks or confirmations are active, installs on exit, and takes effect on next launch. |

</details>

### Bilingual UI

- **Default & Switching**: Since v0.13, Pharness defaults to **English** (`en`). Switch between English and Simplified Chinese (`zh`) anytime under **Permissions & Settings → Language**. Changes apply immediately without losing drafts or conversation state.
- **Both editions** read `prefs.lang` from local SQLite. The choice persists across restarts and is shared by the desktop app and browser edition (`server.mjs`), independently of browser `localStorage`.
- **Coverage**: Navigation, buttons, dialogs, date formatting, the 4-step desktop onboarding guide, desktop authorization/confirmation banners, and backend/host error messages all follow the selected language. Dynamic user content (project names, directory paths, task titles, conversation titles, and message bodies) is always preserved verbatim.

### Files and Folders

Drag a folder or any file into a conversation — an ordinary chat, a project chat, a Bot, your companion (Aevra) or the side question — and Pharness can read it. The browser does not hand over the real path, so Pharness first looks for the original on this computer by name, size and modification time and records only its path. Only when the original cannot be found does it keep a copy locally, one folder per dropped item and up to 300 MB per item; a copy that no conversation uses any more is deleted after a day. Files that look like passwords or keys are never attached. Dropping into other text fields, such as a task description or a group chat topic, inserts the full path at the cursor. Writing a full path in a message works too (a Windows drive path, or a path under `/home`, `/Users`, `/mnt`, `/media` or `/Volumes`).

- **Readable formats**: Word, PowerPoint, Excel, EPUB and PDF, plus ordinary text files. Scanned PDFs and pictures are read with the offline text recognition built into the system — Windows OCR, macOS Vision; Linux needs `tesseract` and `poppler-utils` installed, and Windows needs an OCR language in Settings. Recognition runs locally and uploads nothing. Old `.doc`, `.xls` and `.ppt` files have to be saved as `.docx`, `.xlsx` and `.pptx` first, and password-protected documents are not read.
- **Your companion needs no folder**: Aevra can look for and read files anywhere on this computer without choosing a folder first, as long as folder access is not set to **No Access** in Settings. Private locations are never read: keys and credentials, browser profiles, AppData, system directories and Pharness's own data. Before it changes files or runs commands in a folder it switches to that folder; changes are still staged and shown to you as a full diff before they are written.
- **A standalone chat without a folder**: the first folder you drop into it becomes its working folder, so the assistant can change files there as well as read them.
- **Open files with a click**: Files on this machine that an answer or a preview mentions become clickable once Pharness has confirmed they exist. Web pages, Markdown, images and source open on the right. Word, spreadsheets, PDF, audio and video open in your default app. Programs and scripts are never run; they are only selected in their folder.
- **What leaves your computer**: the text of a file that is read — including the text recognized from a scan or a picture — is sent to the model service you connected, exactly like the conversation itself.

Limits: documents and pictures up to 150 MB and other files up to 8 MB; up to 200 attached items per conversation; a search inside a folder checks at most 3,000 files, and a search across the computer can stop early on a large disk.

### Prompt Optimization

Connect a provider under **Settings → Models & Assistants** to use **Optimize Prompt** (v0.10) next to the composer. One click rewrites the draft in the composer. It does not send anything, run the task, save a chat message or dispatch a local assistant, and the rewrite can be undone to bring back the text you had.

- **One click, in place**: the draft is edited where you are typing; undo restores your original text.
- **A small form only when key information is missing**: when the draft lacks something that would change the outcome, a short form asks for it; ordinary preferences are not asked about. Once answered, the rewrite is applied.
- **Factual verification**: When encountering niche or uncertain facts, the optimizer runs up to 2 rounds of Bing RSS searches (1–3 queries per round, reading only titles, links, and snippets—never full page bodies). When search sources are used, they are shown to you and the result is applied only after you confirm. If search fails or returns nothing, it says so instead of fabricating facts. Note: triggering factual verification sends search queries to Bing.

### Personal Knowledge Base and Shared Memory

- **Local Notes Folder**: Defaults to the `notes` folder under the Pharness app data directory (created and registered automatically on first launch), or bind any existing folder on the Knowledge Base page. Verified notes and attachments are written under `Pharness/<Topic>/` as plain local Markdown. After publishing, you can edit the files directly with any text editor—Pharness does not perform two-way sync.
- **AgentsMemory**: Bind a local AgentsMemory root folder (containing `10_user` and `30_tasks`) in the UI—or in dev mode via the gitignored `.local/settings.json` `agentsMemory` field (once bound, the database record takes precedence). Access is strictly read-only and can be disconnected anytime.

### Companion glow

A ring of light runs around your companion's card in the sidebar. This is the companion's mark.

- In Settings you can turn it off, or choose very slow, slow, normal, fast or very fast. The default is normal.
- The more work is going on, the faster it turns. The fastest is 4 turns a second.
- A chat that is answering, a background task, and an assistant working in a chat all count as work in progress.
- If the system asks for reduced motion, the light stays still.
- Turning it off only stops the light. The card and the unread count stay.
- Just tell your companion "make the glow a bit faster".

### One shared memory

Your companion, chats and projects share the same conversation memory. What you said in one place is known in another, with no extra copy kept.

- Only relevant items are included. At most 3 items, 500 characters. If nothing matches, nothing is added.
- The interface shows which items were included, and you can remove them one by one.
- Delete a chat, and what was said there is no longer used.
- Within a project, content from other projects is not included automatically—only when you mention that project by name or ask about earlier conversations.
- Items that look like keys are skipped. For long pasted blocks, only the first line is used.
- If you say "last time" or "I said", past conversations can be looked up.
- Turn memory off in Settings, and all of this stops.
- If a web search carries personal details you did not write, or a long passage taken from elsewhere, you are asked first.

### Changing settings in a chat

You can change settings in any chat. Mention your companion, the glow, the theme or settings. A misspelled name still counts.

- Viewing, changing the glow and switching language happen at once.
- In an ordinary chat, Pharness asks before making any other changes.
- If your companion answers through a local assistant such as Claude or Codex, settings can still be changed. Pharness still asks before running commands that widen access. An assistant that cannot do this tells you which item to change.

### Ideas on a new chat

Each new chat shows four ideas. Three continue what you are working on. One is a direction you have not tried. Click one, and the full request is filled into the input box.

- Your connected model generates them from memory on this computer, nine at a time. Ideas you have seen or used are not repeated.
- New ideas are generated automatically at most once every six hours. Refreshing triggers an early request only after the current batch has been used up. Ready ideas show first, so you don't wait.
- If nothing new has been said and unused ideas remain, the model is not asked again.
- If you turn memory off mid-generation, it stops at once and keeps nothing.
- If the input box already has text, Pharness asks before replacing it. Ctrl+Z brings the old text back.
- With memory off, no model connected, or too little chat history, Pharness uses 14 built-in ideas and sends no request.
- Talk about the software itself, such as changing the glow or settings, does not count as current work.

### Weather

Ask about the weather without naming a city. If you give no place, this computer's location is used. Weather lookup needs no key.

- System location is tried first; if it is off, the city is estimated from your public IP address. System location is only available on Windows; macOS and Linux always estimate from the IP address.
- IP-based location is city-level and may point to a nearby city. If the IP region doesn't match the computer's time zone, Pharness warns that a proxy may be on and the place may be wrong.
- Only places you name yourself are used. Any city the model guesses is ignored, and the lookup falls back to this computer's location.
- A place name must be text. Names with digits, slashes or underscores are not sent.
- Scheduled and background runs can look up weather too. They still cannot search or open pages. Only city-level coordinates, or a place written in the task, are sent.
- Turn web access off, and weather stops at once, including the turn already running.
- When a local assistant acts as a Bot, it uses its own web access and does not have this weather lookup.

### New chat

You can start a new chat from the top left of the conversation area, or from the button to the right of the search box above the chat list.

<a name="current-limitations"></a>

## Limitations recorded in earlier milestones

These notes record the limits at the time each capability was documented. See the [design history](../design/README.md) for subsequent changes and release context.

- Auto routing covers text model services on all five API formats; quality and cost scores are heuristic estimates; cache hits reflect provider-reported usage fields rather than a client-side KV cache.
- Local assistant discovery and usability are separate; Node.js dispatch requires each CLI installed and authenticated, without Python 3; Pi without ACP supports read-only text calls only. Linux desktop control has separate Python/AT-SPI requirements listed above.
- Folder permissions only control whether Pharness passes a folder path to local assistants; they are not an OS sandbox. Commands in Fully Managed mode run in a separate [built-in sandbox](../../README.md#fully-managed-mode).
- **Desktop input** uses app-level directed background input only: unsupported applications return errors rather than falling back to physical mouse/keyboard simulation.
- **Screenshot redaction** depends on accessibility trees, so canvases, images, videos, and games cannot be auto-redacted (set screenshots to **Keep local only**). Text masking and profile matching are not a full DLP system.
- **Coordinate clicks** check the target control first; in a deeply nested interface the check may not reach it, and macOS does not support this check yet (see the [Desktop control guide](desktop-control.md)).
- **Reading files**: old `.doc` / `.xls` / `.ppt` files must be saved as `.docx` / `.xlsx` / `.pptx` first, password-protected documents are not read, and scanned PDFs and pictures need the system's offline text recognition (Linux: `tesseract` and `poppler-utils`). Documents and pictures over 150 MB and other files over 8 MB are not read.
- **Physical desktop testing is still pending for Linux and macOS.** Linux X11 passed CI smoke tests under Xvfb + openbox. macOS passed offline simulations and read-only CI checks for error handling. Verify on target hardware with `scripts/desktop-check.mjs` and `scripts/desktop-smoke.mjs`.
- Desktop installers are currently unsigned and not notarized (Windows SmartScreen and macOS Gatekeeper may warn or block). Linux automatic exit-updates apply to AppImage with `APPIMAGE` set only; `.deb` users update manually from GitHub Releases.
- **Permanent permissions (v0.36)** live in `.pharness/permissions.json` inside the selected folder and can be inspected, revoked or cleared anytime; they cover command execution only, outbound network approval and file edits are deliberately excluded, and the permission viewer UI is not built yet.
- **Group chat (v0.35)** is live, but members are limited to enabled models and local assistant seats; arbitrary CLI agents, remote agents and self-built callable agents are not wired yet, and group turns have no dedicated run ledger.
- **Automatic session compaction** is live: when tokens get tight, the oldest run of messages is folded into the summary while the newest messages and the current input stay verbatim; it can be turned off. Unattended runs do not change files, run commands or use the network, except to look up the weather.
