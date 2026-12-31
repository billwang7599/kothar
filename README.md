<p align="center">
  <img src="packages/desktop/assets/icon.png" alt="Kothar's icon: a black stencil K on a muted blue tile" width="128" height="128">
</p>

<h1 align="center">Kothar</h1>

<p align="center"><strong>One desktop app for every coding agent.</strong><br>
Run Claude Code, Codex, OpenCode and Antigravity in one place, with memory and extensions that work on all of them.</p>

<p align="center">
  <a href="https://github.com/billwang7599/kothar/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/billwang7599/kothar?label=release"></a>
  <a href="https://github.com/billwang7599/kothar/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/billwang7599/kothar/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE.md"><img alt="Licence: FSL-1.1-ALv2" src="https://img.shields.io/badge/licence-FSL--1.1--ALv2-blue"></a>
</p>

<p align="center">
  <a href="https://github.com/billwang7599/kothar/releases/latest"><strong>Download for macOS</strong></a> (macOS 13 or later, Apple silicon)
  · <a href="https://kothar.sh">kothar.sh</a>
  · <a href="https://kothar.sh/docs/">Docs</a>
</p>

<p align="center"><img src="website/src/assets/screenshots/overview.webp" alt="Kothar with a space open: Claude Code's reply with its four steps unfolded, one of them a diff, and a code block with syntax highlighting" width="900"></p>

Kothar is a work in progress, so expect rough edges. [Open an
issue](https://github.com/billwang7599/kothar/issues/new/choose) for a bug or an idea.

## Philosophy

- **Any provider.** Use the agents you already pay for: Claude Code, Codex, OpenCode, Antigravity or any ACP agent.
  Switch halfway through a chat and it keeps its history, because Kothar holds the conversation, not the agent.
- **Everything in one place.** Every coding agent has its own app, settings and plugins, and none of them work in the
  others. In Kothar, your projects, chats, memory and tools share one window, and an extension you add once works with
  every agent.
- **Source-available.** Read the code, change it and share it. Each version becomes Apache 2.0 after two years. See the
  [licence](#licence) for the one limit.

## Cost-effective over long chats

Plain Claude Code re-reads the whole conversation on every message, so each one costs more as the chat grows. Kothar
sends the latest messages in full and the older ones as summaries, so a message costs about the same however long the
chat gets. Nothing is lost: the agent can open any summary back up to the original messages.

| Chat length | Plain Claude Code | Kothar | |
|---|---|---|---|
| 38 messages | $0.27 | $0.41 | about 50% more |
| 500 messages | $10.68 | $7.60 | **about 30% less** |
| 2,000 messages | $41.69 | $28.82 | **about 30% less** |

In our tests Kothar became the cheaper one somewhere between message 136 and 240. These are early estimates from
scripted chats; the [full results](bench/RESULTS.md) cover the method, the limits and how to rerun them.

## Get started

1. [Download Kothar](https://github.com/billwang7599/kothar/releases/latest) for a Mac with Apple silicon, on macOS 13 or later.
2. Have at least one agent installed and signed in: Claude Code, Codex, OpenCode or Antigravity.
3. Open Kothar and pick your AI. Then make a space for a project folder, or just ask General.

Kothar is free and has no account of its own. You use your agents' own plans or API keys, and your messages go to the
provider you pick, such as Anthropic for Claude Code. The [FAQ](https://kothar.sh/docs/faq/) says what Kothar stores and
where, and what it doesn't protect you from.

Or [run it from source](CONTRIBUTING.md#running-from-source).

## What you get

- **Spaces:** a chat with its own folders and files, for each project. **General**, for everything else, is there from the start.
- **Subagents:** an agent hands off tasks that run side by side, each in its own git worktree, and you review the
  changes.
- **Browser:** agents browse in your own Chrome, with your logins, once you connect it in Settings → Browser.
- **Plan, Skills and MCP servers:** the same ones for every agent.
- **Home:** ask any space something, and answer every question, permission request and new reply, in one place.
- **Permissions:** you decide what agents may do without asking. They work in a sandbox unless you turn it off.
- **Usage meter:** tokens, cost and how close you are to your plan's limits. A chat that hits a limit carries on by
  itself once it resets.
- **Command line:** [`kothar`](https://kothar.sh/docs/cli/) drives the app from a terminal or a script.

The [docs](https://kothar.sh/docs/) cover each of these.

## Community extensions

Everything else is an extension from the Marketplace (**⌘⇧X**), such as
[Git](https://github.com/billwang7599/kothar-git), [Notes](https://github.com/billwang7599/kothar-notes),
[Research](https://github.com/billwang7599/kothar-deep-research),
[Artifacts](https://github.com/billwang7599/kothar-artifacts) and
[Second opinion](https://github.com/billwang7599/kothar-second-opinion). It also has themes, skills and ready-made MCP
servers.

**Publish your own:** start from the [sample extension](https://github.com/billwang7599/kothar-sample-extension), read
[Writing an extension](https://kothar.sh/docs/writing-an-extension/), then
[submit it](https://github.com/billwang7599/kothar-marketplace#submit-a-theme-or-extension).

## Contributing

Found a security problem? Report it [privately](.github/SECURITY.md), not in an issue.

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers running from source, the checks and the repo
layout.

## Licence

Kothar is source-available.

- **The app:** [FSL-1.1-ALv2](LICENSE.md). Use, copy, change and share it for anything except a competing commercial
  product or service. Each version becomes Apache 2.0 two years after its release.
- **The extension API** (`packages/extension-api`): [MIT](packages/extension-api/LICENSE), so extensions can use any
  licence.
