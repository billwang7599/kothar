<p align="center">
  <img src="packages/desktop/assets/icon.png" alt="Kothar's icon: a black stencil K on a muted blue tile" width="128" height="128">
</p>

<h1 align="center">Kothar</h1>

<p align="center"><strong>One desktop app for every coding agent.</strong><br>
Run Claude Code, Codex, OpenCode and Antigravity side by side, with extensions you write once that work on all of them.</p>

<p align="center">
  <a href="https://github.com/billwang7599/kothar/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/billwang7599/kothar?label=release"></a>
  <a href="https://github.com/billwang7599/kothar/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/billwang7599/kothar/actions/workflows/ci.yml/badge.svg"></a>
  <a href="LICENSE.md"><img alt="Licence: FSL-1.1-ALv2" src="https://img.shields.io/badge/licence-FSL--1.1--ALv2-blue"></a>
</p>

<p align="center">Kothar is a work in progress, so expect rough edges. Found a bug or want something?
<a href="https://github.com/billwang7599/kothar/issues/new/choose">Open an issue</a>.</p>

<p align="center">
  <a href="https://github.com/billwang7599/kothar/releases/latest"><strong>Download for macOS</strong></a> (Apple silicon)
  · <a href="https://kothar.sh">kothar.sh</a>
  · <a href="https://kothar.sh/docs/">Docs</a>
</p>

<p align="center"><img src="website/src/assets/screenshots/overview.webp" alt="Kothar with a space open: Claude Code's reply streaming beside its tool calls and the Context panel" width="900"></p>

## Why

Every coding agent has its own app, its own settings and its own plugins, and a plugin for one doesn't work in the
others. Kothar puts them in one window. You bring the engines you already use and pay for, and Kothar gives them the
same chats, memory, permissions, subagents and extensions.

- **One place for all of them.** Switch a chat from Claude Code to Codex without losing its history.
- **Agents in parallel.** A lead agent edits your folder in place, as Claude Code does, and hands tasks to subagents.
  Each subagent works on a git worktree of its own, and you review its changes with Merge, Squash, Keep or Discard.
- **Extensions that work on every engine.** Notes, Artifacts, Research, a browser in your own Chrome, MCP servers
  and more, all written against one public API.

If Kothar is useful to you, a ⭐ on GitHub helps more people find it.

## What it does

- **Engines:** Claude Code, Codex, OpenCode and Antigravity, with saved accounts for each, plus any agent that speaks the
  [Agent Client Protocol](https://agentclientprotocol.com), added in Settings → Engines.
- **Spaces:** a space is a chat with its own folders, files and `AGENTS.md`; a folder is optional. Its lead agent
  streams replies, tool calls and permission requests. Chats survive a restart, and quitting or crashing loses no
  queued messages or subagents.
- **Inbox:** every permission request and question waiting on you, from every space and subagent, in one popup (⌘⇧I).
- **Home:** the main chat, a personal assistant that sees every space and can make new ones.
- **Subagents:** a lead runs tasks in parallel, each on its own branch and worktree of the repo. Their changes come back with their
  report for you to review.
- **Memory Tree:** every chat remembers its whole conversation, as summaries an agent can zoom back into. Ask an agent to
  forget something and it removes it for good, after you confirm.
- **Permissions and sandboxing (macOS):** agents work in a sandboxed work folder. Switches decide what runs without
  asking, per space or everywhere, including trusted SSH hosts. Each attached folder can be edited in place, worked on
  as a copy, or kept read only.
- **Engine tools:** every built-in tool of Claude Code and OpenCode has a switch in Settings.
- **Usage:** tokens and cost per turn, as each engine reports them, totalled in the chat header.
- **In the chat:** clickable file paths that open in your editor, inline images, and LaTeX math.
- **Themes:** Default and Glass, with more in the Marketplace.
- **Command line:** `kothar` drives a running Kothar from a terminal or script. See [Command line](#command-line).
- **Updates, when you say so:** the Mac app tells you when a new release is out and installs it only if you click
  Update. Not now hides it; Settings → General → Updates and Kothar → Check for Updates… still offer it.

The [docs on kothar.sh](https://kothar.sh/docs/) cover each of these in detail.

## Extensions

An extension is written once and works with every engine. It can add panels, commands and tools, react to chats and
turns, answer permission requests and rewrite messages, all through Kothar's public extension API.

Built in (in [`extensions/`](extensions/README.md)):

| Extension | What it does | On by default |
|---|---|---|
| Artifacts | Pages, small apps, diagrams and documents agents make, kept per space with every version | Yes |
| Bookmarks | Bookmark any message and jump back to it from the right sidebar; agents never see them | Yes |
| Browser | Lets agents browse in your own Chrome, with your logins, through the Kothar Chrome extension | Yes |
| Research | Long, multi-source research that ends in a cited report | Yes |
| Git | A Git tab with each checkout's branch, diffs and pull request ([its own repo](https://github.com/billwang7599/kothar-git)) | Yes |
| Inspector | Shows exactly what Kothar sent the engine each turn, and an Activity log | Yes |
| MCP servers | Connects GitHub, Linear, Notion and other MCP servers to every engine, with keys kept in Kothar | Yes |
| Memory Tree | Summaries that let every chat remember its whole conversation, and Learned: rules every session gets | Yes |
| Notes | Obsidian-style Markdown notes in a popup (⌘⇧N), with `[[links]]`, tags and search ([its own repo](https://github.com/billwang7599/kothar-notes)) | Yes |
| Plan | A Plan first mode: the agent only reads until you approve its plan | Yes |
| Processes | Dev servers and watchers that keep running between messages | Yes |
| Reconnect | Carries a turn on when the connection or the engine's service comes back | Yes |
| Skills | Agent Skills (`SKILL.md` folders) on every engine | Yes |
| Usage limits | At a usage limit, switches to your next saved account, then to the next model in your list on another engine | No |

Community extensions and themes install from the **Marketplace** (⌘⇧X, or **Browse…** in Settings → Extensions → Community). It has its own
switch there, on unless you turn it off; while it's off, ⌘⇧X opens your own and the built-in
skills and tools as **Skills and tools**, and nothing installs from it.
Each item lists what it uses through the API, Kothar shows that list before you install it, and every community
extension stays off until you click **Turn on…** in the Marketplace and confirm.

**Write your own:** start from the template [kothar-sample-mod](https://github.com/billwang7599/kothar-sample-mod)
(or [kothar-themes](https://github.com/billwang7599/kothar-themes#make-your-own-theme) for a theme), try it with
**⋯ → Install from folder…** in the Marketplace, then
[submit it to the catalog](https://github.com/billwang7599/kothar-marketplace#submit-a-theme-or-extension). The
[extension documentation](https://kothar.sh/docs/writing-an-extension/) covers building and publishing, with the full
API reference.

## Command line

`kothar` drives a running Kothar (the app or `npm run dev`) from a terminal or a script. It isn't in the DMG yet: run
it from a clone with `npm run kothar -- <command>`, or put it on your path with `npm link -w @kothar/cli`.

```sh
kothar list                          # spaces and their workers, with status (--json for scripts)
kothar space .                       # open this folder's space in the window, like code .
                                     # (makes it the first time)
kothar new ~/code/app --name App     # make a new space on a folder; prints its id
kothar send App "fix the failing test" --wait
                                     # stream the reply; exit when the turn ends
kothar status App                    # status, engine, model, queue, what it's waiting for
kothar read App --last 5             # the latest messages (--tools adds tool calls)
kothar stop App                      # stop the running turn
kothar approve App                   # approve the permission request it's waiting on (or deny)
```

A chat is named by its id, the start of one, or a space's name; Home is `home`. `send --wait` exits 0 when the turn
ends, 1 if it failed, 3 when it stops at a permission request or a question (the chat keeps waiting for `approve`,
`deny` or the app), and 4 after `--timeout`. `--approve` approves every request during the wait; leave it off unless
you'd have clicked Approve on all of them anyway. Ctrl+C leaves the turn running.

## Status

[The newest release](https://github.com/billwang7599/kothar/releases/latest) is a DMG for Macs with Apple silicon,
and Kothar tells you when a new one is out. v0.1.0 had no
updater, so if you have it, download the newest release by hand once. It also runs from source, in a browser tab or as the
desktop app; see [Running from source](CONTRIBUTING.md#running-from-source).

Not built yet: Intel Mac and Windows/Linux builds, sandboxing outside macOS, remote machines, and sync.

## Building the Mac app

`npm run package` builds `packages/desktop/release/Kothar-<version>-arm64.dmg` (Apple silicon), plus the zip and
`latest-mac.yml` that the updater reads from a release. With a Developer ID
certificate in your keychain and a `kothar-notary` notarytool profile, it signs the app and the DMG, notarizes them
and staples the tickets. Without those, it's ad-hoc signed, which runs on the Mac that built it; elsewhere macOS blocks
it until it's opened with right-click → Open. The first line of the build says which. One-time setup, other ways to
give credentials and how to verify: [packages/desktop/README.md](packages/desktop/README.md).

To try a build beside your own Kothar, give it a throwaway main folder:
`KOTHAR_GARAGE=/tmp/k/main KOTHAR_WORK=/tmp/k/work KOTHAR_USER_DATA=/tmp/k/data KOTHAR_PORT=4391 packages/desktop/release/mac-arm64/Kothar.app/Contents/MacOS/Kothar`.

## Contributing

Pull requests are welcome. For bugs and ideas, [open an issue](https://github.com/billwang7599/kothar/issues/new/choose).
[CONTRIBUTING.md](CONTRIBUTING.md) covers running from source, the checks, the repo layout, design rules and how to add
an engine or an extension. The website and user docs live in
[website/](website/README.md).

## Licence

Kothar is source-available: you can read, run and change all of its code.

- **Kothar's core, app and built-in extensions:** [Functional Source License 1.1, Apache 2.0 future licence](LICENSE.md)
  (FSL-1.1-ALv2). You may use, copy, modify and redistribute it for any purpose except a competing commercial
  product or service. Two years after each version is released, that version becomes Apache 2.0.
- **Git and Notes, which come with Kothar but live in their own repos
  ([kothar-git](https://github.com/billwang7599/kothar-git), [kothar-notes](https://github.com/billwang7599/kothar-notes)):** MIT.
- **The extension API (`packages/extension-api`):** [MIT](packages/extension-api/LICENSE), so extensions can use any
  licence they like.
