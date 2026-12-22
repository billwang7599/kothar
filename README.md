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
  <a href="https://github.com/billwang7599/kothar/releases/latest"><strong>Download for macOS</strong></a> (Apple silicon)
  · <a href="https://kothar.sh">kothar.sh</a>
  · <a href="https://kothar.sh/docs/">Docs</a>
</p>

<p align="center"><img src="website/src/assets/screenshots/overview.webp" alt="Kothar with a space open: Claude Code's reply with its four steps unfolded, syntax highlighting in a code block, and the Changes line under it" width="900"></p>

Kothar is a work in progress, so expect rough edges. Found a bug or want something?
[Open an issue](https://github.com/billwang7599/kothar/issues/new/choose).

## Why

Every coding agent has its own app, its own settings and its own plugins, and none of them work in the others. Kothar
puts them in one window. You bring the agents you already use and pay for, and Kothar gives them the same chats,
memory and extensions.

- **One app for every agent.** Switch a chat from Claude Code to Codex halfway through, and it keeps its history.
- **Memory that works on every agent.** Kothar keeps the conversation itself, so chats can run for months and stay
  cheap. See [Memory](#memory).
- **Community extensions that work on every agent.** Install Git, Notes, Research, themes and more from
  the Marketplace, or publish your own. Each one is written once and runs on all of them. See
  [Community extensions](#community-extensions).

## Get started

1. [Download Kothar](https://github.com/billwang7599/kothar/releases/latest) for a Mac with Apple silicon.
2. Have at least one agent installed and signed in: Claude Code, Codex, OpenCode or Antigravity.
3. Open Kothar and pick your AI. Then make a space for a project folder, or just ask Home.

To run it from source instead, see [CONTRIBUTING.md](CONTRIBUTING.md#running-from-source).

## Community extensions

Kothar's core holds what nearly everyone needs, such as Browser, MCP servers and Memory. Everything else is a community
extension from the **Marketplace**, and anyone can publish one. An extension is written once and works with every agent.

Open the Marketplace with **⌘⇧X**, from Settings, or by searching for it with **⌘O**. It has four tabs:

- **Extensions:** [Git](https://github.com/billwang7599/kothar-git),
  [Notes](https://github.com/billwang7599/kothar-notes),
  [Research](https://github.com/billwang7599/kothar-deep-research),
  [Second opinion](https://github.com/billwang7599/kothar-second-opinion),
  [Artifacts](https://github.com/billwang7599/kothar-artifacts),
  [Bookmarks](https://github.com/billwang7599/kothar-bookmarks),
  [Account switching](https://github.com/billwang7599/kothar-account-rotation),
  [Inspector](https://github.com/billwang7599/kothar-inspector) and
  [Podcast](https://github.com/billwang7599/kothar-podcast).
- **MCP servers:** GitHub, Linear, Notion and more, ready to add. Share one you added yourself as a single file, with
  no code.
- **Themes:** Catppuccin, Nord, Gruvbox, Tokyo Night and more.
- **Skills:** Agent Skills (`SKILL.md` folders) for every agent.

If you used one of these extensions before it moved to the Marketplace, Kothar offers to install it once, and your
data stays where it was.

**Publish your own:** start from [kothar-sample-extension](https://github.com/billwang7599/kothar-sample-extension), read
[Writing an extension](https://kothar.sh/docs/writing-an-extension/), then submit it to the
[Marketplace](https://github.com/billwang7599/kothar-marketplace#submit-a-theme-or-extension).

**Core features:** Home (your assistant and Kothar's help), Plan, Skills, MCP servers, Processes, Reconnect (with Sign
in again) and the usage meter are always on. Memory is on from the start, and you can turn it off. **Browser** lets
agents browse in your own Chrome, with your logins, through the Kothar Chrome extension: set it up once and Chrome
never asks again. Without the extension it still works through Chrome's remote debugging, but Chrome asks you to allow
it each time it starts. It's off until you connect Chrome once in Settings → Browser; then it works in every space.
In Settings these sit under **Features**; **Installed** lists only what you added from the Marketplace, each extension
on a page of its own.

## Memory

**How it works.** Kothar keeps the conversation, not the agent. Every message starts a fresh session with the agent,
and Kothar hands it a view of the chat that stays about the same size: recent messages in full, older ones as short
summaries that cover more the older they are. When the agent needs an exact detail, it opens a summary back up to the
original messages, or searches them. Because Kothar owns the history, memory works the same on every agent, and you
can switch agents mid-chat.

**Why this way.** Kothar is built for chats that last. A plain agent keeps the whole conversation in its context, so
every message costs more than the one before. When the context fills, it shrinks the history into a summary, and later
into a summary of that summary, and exact details wear away. Kothar's view stays about the same size, so the cost per
message stays roughly flat, and the original messages are never lost.

**How it compares with plain Claude Code**, on our replayed benchmark chats:

| | Kothar | Plain Claude Code |
|---|---|---|
| Short chats | costs more | cheaper |
| Kothar becomes cheaper | from about message 136 to 240, depending on the test | |
| Cost at 500 messages | $7.60 (about 30% less) | $10.68 |
| Cost at 2,000 messages | $28.82 (about 31% less) | $41.69 |
| Exact recall, 26 detailed facts at 500 messages | 25 and 24, over two runs | 25 |

Kothar sends about 4 times fewer tokens, but that doesn't make it 4 times cheaper. Re-reading an unchanged
conversation from the cache is cheap, and the part of Kothar's view that changes is billed at a higher price. The
honest claim is that cost per message stays flat however long the chat gets.

These are early numbers: one or two runs per test, and plain Claude Code's own summary step was approximated, because
its exact instructions aren't public. The benchmark code, recordings and full results are in [bench/](bench/), so
anyone can rerun them for free.

## What you get

- **Spaces:** a chat with its own folders and files, for each project. Spaces can read and message each other
  (Settings → Permissions → Spaces can see each other, on by default).
- **Subagents:** an agent hands tasks to helpers that work side by side, each in its own git worktree, and you review
  what they changed.
- **Inbox:** every question and permission request waiting on you, from every chat, in one place.
- **Permissions:** you decide what agents may do without asking. On macOS they work in a sandbox.
- **Usage meter:** tokens, cost and how close you are to your plan's limits, with `/usage` in any chat and a warning
  as you near a limit. A chat that hits a limit pauses and carries on by itself once it resets.
- **Command line:** `kothar` drives the app from a terminal or a script. See [the docs](https://kothar.sh/docs/cli/).

The [docs](https://kothar.sh/docs/) cover each of these.

## Contributing

Pull requests are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers running from source, the checks, the repo layout
and design rules. Building the Mac app is in [packages/desktop/README.md](packages/desktop/README.md), and the website
and docs live in [website/](website/README.md).

## Licence

Kothar is source-available: you can read, run and change all of its code.

- **Kothar's app and its core features:** [Functional Source License 1.1, Apache 2.0 future
  licence](LICENSE.md) (FSL-1.1-ALv2). You may use, copy, change and share it for any purpose except a competing
  commercial product or service. Two years after each version is released, that version becomes Apache 2.0.
- **The extension API (`packages/extension-api`):** [MIT](packages/extension-api/LICENSE), so extensions can use any
  licence they like. Extensions in their own repos, such as
  [kothar-git](https://github.com/billwang7599/kothar-git) and [kothar-notes](https://github.com/billwang7599/kothar-notes),
  are MIT.
