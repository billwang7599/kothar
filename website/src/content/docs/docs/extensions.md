---
title: Extensions
description: The built-in extensions, their settings, and community extensions from the marketplace.
---

An **extension** adds panels, commands, tools, prompts or permission rules to Kothar. It's written once and works with
every engine.

**Settings → Extensions** has two tabs. **Built-in** (the first) turns the extensions Kothar ships with on or off.
**Community** has the switch for community extensions, the ones you installed, and the Marketplace. An extension with
settings has an **Options…** button that opens its own page, where its prompts and tool descriptions are also
editable; **‹ Extensions** goes back to the tab you came from. Each extension's page also lists **Tools it adds**: every
tool it gives agents, with its first line and, with **Show token counts** on (**Settings → Appearance**), roughly how
many tokens it adds to each message (≈, about 4 characters a token), and the total. An MCP server's tools sit under its name; one that hasn't started yet shows as *not counted
yet*, since Kothar doesn't start a server just to count. An extension that's off lists its tools as they'd be if it
were on. Settings search finds an extension on either tab.
On and off apply from the next message.

### Tools and context

**Settings → Tools and context** shows what every message in a space starts with, before you type anything. With
**Show token counts** on (**Settings → Appearance**), it shows it in tokens (≈, about 4 characters a token, the same
count everywhere in Kothar). At the top is the total for your latest
space; the menu beside it picks another, since each space's folders, `AGENTS.md` and MCP servers differ. Below,
each source folds open, biggest first:

- **Instructions:** what Kothar tells the agent, part by part: where it may write, how to read its memory, your
  `AGENTS.md` files, and what each extension adds.
- **Kothar** and each extension: the tools it offers, each with its count. MCP servers' tools sit under the
  **MCP servers** extension, by server.
- **Engine tools:** each engine's built-in tools, with their switches. These aren't counted, and neither is the
  engine's own prompt or the conversation itself.

The filter finds a tool or part by name or description. Turning an extension or an MCP server off drops its tools
from the total.

## Built-in extensions

| Extension | Starts | What it does |
|---|---|---|
| **Artifacts** | On | Pages, small apps, React components, SVGs, diagrams, documents and code files agents make for you. Kept per space with every version, shown beside the chat, in a library (⌘⇧A), and run in a sandbox, offline. A setting picks whether agents make them only when you ask or whenever useful. |
| **Browser** | On | Agents browse in your own Chrome, with your logins, through the Kothar Chrome extension: a tab group per space. When a page needs you (a sign-in, a CAPTCHA), its tab comes to the front and you do it there. |
| **Deep Research** | On | Turns a question into a cited report: a plan you approve, workers that search and read the web, and only claims backed by a quote found on their page. Its Research launcher (⌘⇧D) lists this space's research or every space's, and reads a finished report in place. A failed or stopped run has **Run again**. |
| **Git** | On | A **Changes** tab for spaces with git folders: each checkout's branch, the files changed with their diffs, and its pull request if `gh` is signed in. Read only. |
| **Inspector** | On | Shows what Kothar actually sent the engine for each message, folded under it, each part labelled by who it's from. Its **Activity** tab lists what Kothar and extensions did on their own: model calls, permission answers, workers, retries. |
| **MCP servers** | On | Connects GitHub, Linear, Notion and other MCP servers to every engine. Kothar is their only client, so keys stay in Kothar and each call is asked for and recorded. A server's tool that comes with a page (an MCP App: a chart, form or map) shows it under its call, sandboxed; its button clicks that run tools ask you first, unless the server's **Ask before calls** allows them. **Show MCP Apps in chats**, and each server's **MCP Apps** switch, turn them off. |
| **Memory** | On | Every chat remembers its whole conversation. See [Memory](/docs/memory/). |
| **Notes** | On | Your Markdown notes, global or per space, in a popup over the chat (⌘⇧N), with search, pins, tags, `[[links]]` and a live-preview editor. Agents read and write them with tools when you ask. |
| **Plan** | On | Pick **Plan first** in the message box's mode menu. The agent can only read while it works out a plan. You approve, edit or cancel it, or approve only some steps with **Choose steps** and send the rest back with a note. The **Plan** tab ticks off its steps. |
| **Processes** | On | Lets agents run dev servers, watchers and other long-running commands that keep going between messages. They belong to the space and stop when it's archived or deleted, or Kothar quits. After a restart the **Processes** tab still lists the ones Kothar stopped, with **Run again**; nothing starts again on its own. |
| **Reconnect** | On | When a turn ends because the connection dropped or the service was down, waits for it to come back and carries on. |
| **Skills** | On | Saved instructions for particular kinds of task, in the Agent Skills format (a folder with a `SKILL.md`). Agents on every engine see a one-line list and read a skill when a task fits. Type `/` at the start of a message to hand the agent one yourself. |
| **Account rotation** | Off | When a turn hits its account's usage limit, switches to the next saved account and carries on. |
| **Pins** | Off | Pin messages and find them again in the **Pinned** tab. Agents don't see your pins. |

Each session is told what it can use: Kothar's tools and every extension's, one line each. Agents combine them on their
own, such as handing a deep research run to a worker.

## Community extensions and themes

Community extensions and themes install from the Marketplace.

1. Open the Marketplace: press **⌘⇧X** (**Alt+Shift+X** on Windows and Linux), type "marketplace" in **⌘O**
   search, or click **Browse…** in **Settings → Extensions → Community**.
2. Pick a kind at the top: **Extensions**, **Tools** (MCP servers), **Themes** or **Skills**, or **All** to search
   them together. Pick an extension and click **Install**.
3. Click **Turn on…**. One confirm shows where it's from and everything it says it uses, and turns on
   **Community extensions** too if they're off.
4. Click **Restart**. Extensions load when Kothar starts.

**Tools** and **Skills** come from the MCP servers and Skills extensions. Adding a tool there works as it does in that
extension's Settings page, key or sign-in included. **Skills** lists your own skills first, then a small catalog of
well-known ones (PDF, Word, spreadsheets, slides, web app testing, debugging and others), each from its author's
GitHub repo under an open licence. A skill from the catalog shows its `SKILL.md` and licence before you install it,
and starts on once installed. Nothing is downloaded until you open one.

To install an extension or themes you're working on, click **⋯** in the Marketplace's header, then **Install from
folder…**.

The Marketplace has a switch of its own, at the top of **Settings → Extensions** and in **Get started**. It's on
unless you turn it off. While it's off, **Browse…** is greyed out and nothing installs from it; what's installed
stays.

An extension is code, so it lists what it uses (running programs, reading chats, answering permission requests and so
on). Kothar shows that list before you install it, refuses to start an extension that does more than it listed, and
keeps every community extension off until you turn it on.

A theme is a small JSON file of colours, so it can't change anything else. Kothar ships with **Default** and **Glass**.

Want to build one? See [Writing an extension](/docs/writing-an-extension/).

## Your own MCP servers

To add a server that isn't in the catalog, use **Add your own server**, the first row of **Tools** (it's also under
**Add a server** in **Settings → Extensions → MCP servers**). Paste any of these and click **Check**:

- its address, such as `https://mcp.example.com/mcp` (one ending in `/sse` is added as an SSE server);
- the JSON from its README: `{"mcpServers": {…}}`, a bare `"name": {…}`, or one server's `{"command": …}` or
  `{"url": …}`. A snippet with several servers adds them all;
- the command that runs it: `npx -y …`, `uvx …`, `docker run …`, or a `claude mcp add …` line.

Kothar shows what it will add, named from the snippet, the package or the address, and **Edit details** changes the
name, environment or headers. Values whose names hold KEY, TOKEN or SECRET, and an `Authorization` header, go in the
secrets file, not your settings. A server you add starts off until you turn it on with its switch.

After adding a remote server, Kothar asks it what it needs. If it wants you to sign in, its row shows **Sign in**,
which opens its own sign-in page in your browser. If it wants a token, paste it under **Authorization**. If it can't be
reached, its row says why.

A server that runs on your Mac needs its runtime: Node.js for `npx`, uv for `uvx`, Docker for `docker`. Kothar checks
when you add the server and when you turn it on. If the runtime is missing, the row says **Needs Node.js** (or uv, or
Docker) and Kothar won't start the server. **Install** sets up Node.js or uv with Homebrew if you have it, or with
their official installers otherwise. For Docker, the row links to its download.

### Which spaces get a server

In Settings, each server is one row: its name, a line under it, and one switch, **On in every space**. The line says
where it's on (**On in every space**, **On in every space but Docs**, **On in Docs and Site**, or **Off**) and how
many tools it has. When the server can't work yet it says what it needs instead: **Needs keys** (type them in its
options), **Needs sign-in** (with **Sign in** in place of the switch), or **Needs Node.js** (with **Install**).

- **Switch on**: every space gets it, including ones you make later, except a space that turned it off for itself.
- **Switch off**: no space gets it, until one turns it on for itself.

The first time you turn on a server that runs on your Mac, its options open and ask whether it may run there, with
what it runs.

Click a row to open its options: what it runs or reaches, **Test connection**, **Ask before calls**, its keys, its
tools, and **Spaces**, every space with its own switch. Those switches are the same as each space's own, below, so a
space can have a server the row's switch has off, or skip one it has on.

Each space then decides for itself in the **MCP servers** tab of its sidebar. It lists every server that's on in
Settings, in the same order, one row each: the server's name, a short line under it, and a switch that turns it on or
off for the whole space. The line says how many tools it has and where it's on: **every space** (its default) or
**this space only** (this space turned it on). It says **Off** when it's off here, and what went wrong (such as
**Needs sign-in**) when it can't run, with **Fix in Settings** in place of the switch. Right after you flip a switch,
the line reads **From your next message** until you send one. Only the switch turns a server on or off.

Click a server's row to unfold its tools in place, with **Open in Settings** under them. With 7 or more servers, a
**Search servers** box sits at the top: it filters the rows by name as you type, Down arrow moves into them, and Enter
unfolds the first match. With no servers at all, the tab says so, with **Add servers in Settings**.

You can also ask the space's agent: it has an `mcp_servers` tool that lists the servers and turns
one on or off for the space. Turning one on shows a permission card first, since it adds tools and may use keys;
turning one off doesn't ask. Changes count from the next message.

A subagent gets the servers its space has. Its MCP servers tab switches them off for that subagent alone (each line
says **on in this space**), and it can't change the space's servers.

### Import from apps you already use

If Claude Desktop, Claude Code or Cursor already has MCP servers set up, **Add your own server** says so in one line,
such as "4 to import from Claude Desktop, Cursor", and its pane opens on the import list. It shows
each server, with what it runs and where it came from. All are ticked except ones you've already added
(marked **Already added**). Click **Import**. Imported servers go through the same checks as pasted ones, so they get
**Sign in** or **Needs Node.js** too.

Importing is a one-time copy. Kothar never changes those apps' files and doesn't read them again: sessions still start
clean. Environment values and headers are copied too, and ones that look like keys go in Kothar's secrets file.
**Don't ask again** hides the offer. **Import from other apps…** stays under **Add your own server** and in
Settings.

Kothar looks in `~/Library/Application Support/Claude/claude_desktop_config.json`, `~/.claude.json` (its own servers
and each project's), `~/.cursor/mcp.json`, and the `.mcp.json` and `.cursor/mcp.json` in your spaces' folders.
