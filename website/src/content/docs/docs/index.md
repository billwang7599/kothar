---
title: Kothar docs
description: What Kothar is and where to start.
---

Kothar is one place for all your AI agents. Use the ones you already pay for, such as Claude Code or Codex: they share
the same chats, memory and tools, and every chat remembers everything.

Kothar's core holds what nearly everyone needs, such as Browser, MCP servers and Memory, and does the rest with
**extensions**. An extension is written once and works with every
engine.

**New to Kothar?** [Getting started](/docs/getting-started/) takes you from the download to a first reply, step
by step, with pictures of what you'll see.

## Words used in these docs

| Word | Meaning |
|---|---|
| **Engine** | A coding agent Kothar drives: Claude Code, Codex, OpenCode, Antigravity or an ACP agent. |
| **Space** | A named chat with its own folders, files and `AGENTS.md`. Most work happens in a space. |
| **Chat** | A conversation. Each space is a chat, and so are subagents. Chats never run out and survive restarts. |
| **Home** | The screen Kothar opens on: ask any space something, answer what waits for you, and read what came back. |
| **General** | The space Kothar starts you with, for questions and everyday tasks. A space like any other. |
| **Lead** | The agent behind a space. It does small tasks itself and hands bigger ones to subagents. |
| **Subagent** | A chat an agent starts to handle one task beside it. Its report comes back to the agent that started it. |
| **Worktree** | A second working copy of a git project, on its own branch. Each subagent gets one, so its edits never touch yours until they're merged. A space's own agent edits your folder itself, unless you pick **On a separate branch** in **Settings → General → More → Where agents edit**. |
| **MCP** | The [Model Context Protocol](https://modelcontextprotocol.io): how agents reach outside tools and services, such as GitHub or Linear, through an MCP server. |
| **Extension** | Adds panels, commands, tools or rules to Kothar, for every engine at once. |
| **Main folder** | The folder where Kothar keeps settings, accounts and every chat, as plain files: `~/Library/Application Support/Kothar/`. |

## Where to go next

- [Getting started](/docs/getting-started/): from the download to a first reply.
- [Engines](/docs/engines/): turn on an engine and sign in.
- [Permissions](/docs/permissions/): decide what agents may do without asking.
- [Writing an extension](/docs/writing-an-extension/): build your own, with the full API reference.
- [Contribute](/docs/contribute/): run Kothar from source and send a pull request.

Kothar is in early development. The app runs on macOS. The core and UI also run on Linux from source, where the sandbox
needs [bubblewrap](/docs/permissions/#the-sandbox).
