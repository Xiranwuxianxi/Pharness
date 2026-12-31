# Command line

[← Back to Pharness](../../README.md) · [简体中文](cli.zh-CN.md)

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

See the [command reference](../commands.md), and the [v0.59 design record](../design/v0.59-one-core-four-faces.md) (Chinese) for platform support and test results.
