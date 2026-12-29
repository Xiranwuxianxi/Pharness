# Codex, Claude Code, Orca, T3 Code and Pharness: product characteristics

[简体中文](harness-comparison.md) · English

Verified on 2026-12-29. Information about third-party products comes from their official documentation and public repositories. Information about Pharness comes from this repository and its acceptance records. This document describes positioning, workflows and capability status. It does not rank products or treat a feature description as a result from a controlled task comparison. Availability depends on the version, interface, account, configuration and execution environment.

The committed Pharness baseline examined for this comparison is `e43f29b`. Uncommitted implementations in the working tree are not thereby released capabilities.

These products all organize work between people and agents, with different points of emphasis. Some center on a coding executor; others organize multiple executors and working environments. Pharness is being developed around personal goals, work evidence and long-term context. Their capabilities overlap, so these descriptions are not exclusive categories.

## At a glance

| Product | Main organizing approach | Characteristics described in its documentation |
| --- | --- | --- |
| Codex | Engineering tasks across the terminal, editor and OpenAI product interfaces | Coding, validation, code review, multiple agents and cloud task workflows; distinguish the CLI from other interfaces |
| Claude Code | A coding executor combined with project extension mechanisms | File operations, command execution, project instructions, Skills, MCP, hooks, subagents and plugins |
| Orca | Workspaces that organize multiple agents, worktrees and Bots | A workbench for multiple executors, diff review, Bot memory and triggers, remote and mobile collaboration |
| T3 Code | A shared console connected to installed coding agents | Existing logins and subscriptions, shared threads, desktop/Web/phone interfaces, worktrees and Git operations |
| Pharness | A local workbench connecting personal tasks, models, assistants and execution evidence | Model connections, changes in controlled copies, approval and run ledgers are implemented; the complete real-project loop and long-term collaboration remain under acceptance |

## Codex: execution, validation and review around engineering tasks

Codex provides terminal, editor and OpenAI product interfaces. The open-source Codex CLI runs locally; the broader product also includes desktop and cloud forms. A capability description needs to be matched to its interface: the persistence of a cloud task does not establish that a local CLI task will continue after the computer shuts down. [CLI repository](https://github.com/openai/codex/blob/main/README.md)

The official product page describes bug fixes, refactoring, feature development and code review. It also describes parallel agents, validation using browser or computer tools, and reusable cloud engineering environments. Its workflow involves assigning work, observing and steering execution, then reviewing the result. [Official product page](https://openai.com/codex/)

Task execution, validation and review can each be examined, along with how the different interfaces carry work forward. The scope of the open-source CLI and that of the complete product service should also be considered separately; one does not establish the other.

## Claude Code: project context and extensions for coding work

Claude Code can read code, edit files, run commands and connect development tools. Its official interfaces include the terminal, IDE, desktop and browser. Account, provider and integration requirements depend on the interface being used. [Official overview](https://code.claude.com/docs/en/overview)

Its extension mechanisms have distinct roles: `CLAUDE.md` supplies persistent project instructions; Skills supply reusable knowledge and workflows; MCP connects external tools; hooks run configured actions at lifecycle events; subagents handle local work in separate contexts; and plugins package these capabilities for distribution. [Feature and extension overview](https://code.claude.com/docs/en/features-overview)

These mechanisms can support project conventions, specialist tasks and parallel collaboration. A description should also explain how context is loaded, how tools receive permission and where execution boundaries lie. Prompt instructions and enforced permissions are separate layers.

## Orca: workspaces, multiple executors and continuing Bot work

Here, Orca means [stablyai/orca and orca.dev](https://github.com/stablyai/orca), rather than other products with the same name. Its public repository centers on workspaces that organize agent sessions, terminals, separate worktrees, diff review, a browser and Git operations. It also describes remote execution and mobile collaboration. [Official repository](https://github.com/stablyai/orca/blob/main/README.md)

Orca Bots add names, responsibilities, memory and automations. The documented workflow lets a Bot receive work through conversations, schedules or connected collaboration channels, use agents that the user has already installed and signed into, and ask the user when a decision is needed. [Bots quickstart](https://orca.dev/docs/bots)

Structured orchestration distinguishes Runs, Tasks, Dispatches, workers, messages and decision gates. The CLI documentation explicitly labels this part experimental, so the installed version and available interface need to be checked. [Orchestration documentation](https://orca.dev/docs/cli/orchestration)

Orca can be understood through workspace organization, coordination between executors and the way Bots carry work across time. Specific restrictions still depend on the executor and configuration; a unified workbench does not establish uniform underlying permissions. [Bot security boundaries](https://orca.dev/docs/bots/security)

## T3 Code: a shared console for existing coding agents

T3 Code describes itself as an open-source control plane for coding agents. Its README explains that it drives agents already configured and signed into on the user's machine, reusing their subscriptions rather than reselling model tokens. It supports executors such as Claude Code and Codex, and also provides ACP integration. [Official repository](https://github.com/pingdotgg/t3code/blob/main/README.md)

It brings threads, executor selection and review into a shared interface, with desktop, Web and phone access. A common server presents threads to clients. Threads can use separate worktrees, with diff review, commits, pushes and PR operations organized in the workflow.

The console and the underlying executor should be considered separately: the console connects and presents work, while the selected agent also determines model access, authentication and execution capabilities. Cross-device access requires appropriate connection configuration; a phone interface does not imply that a local task migrates to execution on the phone.

## Pharness: personal goals, reviewable changes and long-term context

Pharness is being developed as a local-first personal Harness. It brings together API models, installed CLI assistants, projects, standalone conversations, tasks and memory, with records that allow changes, tests, approval and recovery to be checked.

Its current status is described in separate stages:

- **Implemented with regression coverage:** projects and standalone conversations, model connections and dynamic prompt policies, a CLI using the shared service layer, staged changes and diff review, command validation in the same controlled copy, apply/undo, and a read-only long-running task kernel with budgets and state records. The companion has a persistent conversation and an index of run summaries. [Prompt policy design](design/v0.39.1-prompt-policy.md), [long-running task boundaries](design/v0.43.md)
- **Under real-project acceptance:** using the production service/harness to read, modify, fix failures, run tests, review diffs, approve and apply changes, and undo them. The first real-model run exposed search-path contract and edit-matching problems. Small substitute tests or a model's final response cannot establish success for the complete chain. [Real-project acceptance gates](design/v0.45-real-project-acceptance.md)
- **Continuing development:** complete long-term goal execution, on-demand companion retrieval across Harness tasks, artifacts and memory, and a capability center for connectors, plugins, Skills and MCP. The current read-only kernel, run-summary index and connector catalog each represent intermediate milestones. [Priority and delivery approach](design/v0.46-priority-clarification.md)

These stages distinguish what has been implemented from what still needs verification. They do not establish feature equivalence, quality differences or performance relationships with other products.

## How to read this comparison

The characteristics above provide starting points for examining workflows: how work is assigned, how context is organized, where execution happens, how agents divide responsibilities, what survives failure, and how the user reviews and continues work.

A comparison of actual outcomes should fix the task, source snapshot, acceptance commands and comparable budgets, then record configuration differences, completion quality, recovery, usage and human intervention. Official descriptions, source implementations, regression tests, real tasks and installation experience are different forms of evidence and should be recorded separately, rather than replaced by one aggregate score.

The comparison body is maintained in documentation, with entry links in the READMEs. The broader [historical product overview](compare.md) remains available in Chinese; statements not rechecked in this comparison retain their original time context.
