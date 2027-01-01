# Data, privacy and permissions

[← Back to Pharness](../../README.md) · [简体中文](privacy.zh-CN.md)

<a name="5-local-storage-and-explicit-network-access"></a>

## Local storage and explicit network access

- Local listeners bind only to `127.0.0.1` on random ports by default. The desktop app enforces a strict CSP (`default-src 'self'`, etc.).
- No telemetry or usage analytics. Outbound traffic is limited to connected models, prompt fact checks, assistants you dispatch and desktop updates through GitHub Releases (automatic when enabled, or manual).
- API keys are never written to SQLite in plaintext and are delegated to OS credential protection when available. Security boundaries—including OS user-account scope, unencrypted fallback key files when no keychain is available, and the fact that folder permissions are not an OS sandbox—are documented plainly.

## Folder Permissions

Since v0.9, folder permissions control whether Pharness passes a local directory path to a local assistant:

- **Global permission** (3 levels): Full Access, Ask Each Chat (default), No Access.
- **Project permission** (4 levels): Follow global, Allow directly (default), Ask per conversation, Do not provide folder.
- **Granting & Invalidation**: Under "Ask Each Chat" / "Ask per conversation", the first time a conversation uses a directory Pharness asks you to Allow or Deny (revocable anytime). Grants are stored per `(conversation, folder)` pair; changing the folder, clearing the project folder, or deleting the conversation immediately invalidates the grant. When no folder is provided or access is denied, local assistants run in an isolated temporary directory.
- **Channels without folder access**: Pi direct calls do not read local folders and do not require folder authorization. API Auto Routing reads a local folder only after you granted it, and reads attached items only when you added them to the conversation.
- **Attached items**: files and folders you drop into a conversation can be read by that conversation even without a folder grant; a standalone chat that has no folder takes the first folder you drop in as its working folder. Your companion (Aevra) needs no folder at all. See [Files and Folders](workspace.md#files-and-folders).

> [!WARNING]
> **Folder permissions are not an OS sandbox.** They only govern whether Pharness passes a path to the assistant. Local assistants run under your current OS user account and may send files they read to their own cloud model services. For sensitive projects, select **Do not provide folder**.

## Data and Privacy

> [!IMPORTANT]
> **No telemetry.** Pharness does not encrypt the database or Local Profile at rest. Folder grants only govern path sharing. A CLI assistant runs as your OS user and may send file contents to its own provider.

### Memory shared between conversations

- When something you say relates to what you wrote in another conversation, project or with your companion (Aevra), up to 3 short entries (about 500 characters) are sent along to the model in use. Unrelated messages add nothing.
- The context note lists the entries used, and each can be removed. Projects do not share with each other by default. Text that looks like a credential is never included.
- Deleting a conversation removes it from this memory. Turn memory off in Settings or with `/config memory off` to stop all of it.

### Ideas on a new conversation

- The ideas come from the model you are connected to. Up to 12 of your recent messages (72 characters each at most) and up to 8 project names are sent. A new batch is made automatically only when you open a blank conversation and few unseen ideas are left, at least half an hour apart and at most six times a day; asking for another set also makes one.
- With web access on, headlines from public sites are fetched for inspiration: ITHome, SSPAI, Solidot, Hacker News and GitHub. Only titles are read and nothing of yours is sent. Turning web access off stops this.
- Text that looks like a credential is never included. With memory off nothing is sent and only built-in ideas appear.

### Weather and location

- Your location is looked up only when you ask about the weather or which city you are in, or when a scheduled task reports the weather. Windows location is tried first; otherwise `ipwho.is` or `get.geojs.io` is asked which city your connection comes from, so they see your IP address.
- Forecasts come from `open-meteo.com`, which receives coordinates rounded to about 10 km or a place you named. Scheduled runs can do this too, but still cannot search or open pages.
- The location stays in memory for six hours and is not written to the database; a city named in an answer stays in that conversation. Turning web access off stops all of it.

### Network and Outbound Requests

- The browser server and desktop IPC endpoint listen only on `127.0.0.1`, each on a random port by default. The desktop app enforces a strict CSP (`default-src 'self'`, etc.).
- Pharness makes outbound requests only in these cases.
  1. Model API endpoints you explicitly configure and invoke;
  2. Bing RSS queries when triggered inside the Prompt Optimizer (title/link/snippet only);
  3. Looking things up online is a built-in ability the model uses when it needs to (`/config websearch off` disables it). It searches (Parallel and Exa together first, through their public sign-in-free endpoints, sending only the search words and nothing about you; then Bing and Google if that is not enough; never 360 Search. If you configured a search service key, that service is used first and those two are not asked) and opens public pages to read their text and links — by a plain HTTP request first, then the local Chrome or Edge, then a search service you configured with an environment-variable key; the query and the address go to the search site and to the site being opened. every request the page makes is checked before it is sent; the browser only navigates and reads, never clicks, fills in forms or downloads. If agent-browser is installed (`PHARNESS_AGENT_BROWSER` or on `PATH`) and its self-check passes, it drives the local Chrome through a local guard proxy that checks every address; otherwise the built-in browser is used. When a Chinese search finds nothing usable, the model searches again in English;
  4. Local CLI assistants you explicitly dispatch (which use their own network/model settings);
  5. Public headlines for the ideas on a new conversation (see above; off when web access is off);
  6. Location and weather lookups when you ask about the weather or your city (see above);
  7. GitHub Releases update checks and package downloads with integrity verification in the desktop edition when auto-update is enabled or triggered manually.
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
- **Copies of dropped items**: `<dataDir>/dropped/<batch>/` holds copies of items whose original could not be found on this computer (one folder per dropped item, up to 300 MB per item); a copy is deleted a day after the last conversation using it lets go of it.
- **Backups before a command runs**: in Fully Managed mode, before a command touches the real folder, the whole folder is saved to `<dataDir>/folder-backups/` (Unix directories `0700`, files `0600`). This includes files such as `.env` and leaves out rebuildable folders such as `node_modules` and `dist`. Identical content is stored once; at most 20 backups, 14 days and 1 GB are kept, on this computer only.
- **Data export**: Settings can save projects, chats, group chats, run steps, sources, task lists and long-job progress as one JSON file. API keys stay out unless you tick the key option. A backup keeps the newest 1,000 runs, 10,000 run events and 10,000 progress notes, and at most 16 MB of that history. Importing into a library that already has data adds the records with new numbers; a run that was still going is marked interrupted, and an open group chat is closed so it will not keep talking by itself. Older Pharness versions can still read the file: they import the tables they know and leave out group chats and run history.
- **Sandbox copies**: throw-away copies in `<dataDir>/worker-copies/`, removed when the reply ends. Programs in the sandbox can read files on this computer. On Windows they cannot be kept off the network; macOS and Linux cut off the internet and hide key folders.

### Model API Key Protection

This repository contains no API keys, local databases, personal paths, or test credentials. On first use in the desktop app, enter your compatible API base URL and key under **Model Routing** (leave key blank for local servers), or use local assistants only.

Connections and model lists are saved in `projects.sqlite`, while API keys are never stored in plaintext in the database:

- **Windows**: Encrypted per current user via Windows DPAPI.
- **macOS**: Stored in the login Keychain.
- **Linux**: Stored via Secret Service (`secret-tool`).
- **Fallback when no keychain is available**: Stored in `model-keys/` beside the database as `0600` files readable only by the current user—**not encrypted**.

The protection boundary is the current OS user account; other software running under the same user account may still retrieve keys. Deleting a connection or clicking **Delete All** removes the associated models and saved keys; keys rejected by the server (`401`/`403`) are also cleared automatically.

## Upgrade Notes

> [!WARNING]
> Databases upgraded across `user_version` steps cannot be opened by older versions of Pharness. Back up `projects.sqlite` before upgrading if you want the option to roll back.

The SQLite schema upgraded to `user_version` 2 in v0.9 and `user_version` 3 in v0.11. v0.12 (adding nullable `pending_jobs.owner_start` for PID-reuse detection) and v0.13 (adding nullable `prefs.lang` for UI language) apply idempotent backward-compatible column additions on startup while keeping `user_version` at 3:

- Migrations run automatically on startup inside transactions (rolling back cleanly on error without leaving a half-migrated database) while preserving all existing projects, chats, tasks, drafts, pins, archives, and messages.
- After upgrading from pre-v0.9, existing projects default to allowing local assistants in the project folder, while global permission defaults to **Ask Each Chat**.
- Desktop Control (v0.11+) defaults to **Confirm per chat** (no read/control access until granted) with irreversible screenshot redaction enabled by default.
- Language (v0.13) defaults to **English** (`en`) when `prefs.lang` is unset; switch to Simplified Chinese anytime in **Permissions & Settings**.
