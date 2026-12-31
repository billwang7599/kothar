---
title: Extensions
description: Kothar's core features, their settings, and community extensions from the Marketplace.
---

An **extension** adds panels, commands, tools, prompts or permission rules to Kothar. It's written once and works with
every engine.

Kothar's core features aren't under **Installed** in Settings. **Memory**, **Skills**, **MCP servers** and **Browser** each have a
page of their own, under **Features**, and **Plan** has one under **More**. **Reconnect** is a section of **Settings → Agents**;
Processes has nothing to set. Their prompts are under Agents → More → Prompts.

Settings lists each extension you installed from the Marketplace or a folder under **Installed**, near the end of its
list, by name, as Obsidian lists community plugins. Each row shows the extension's icon (or the first letter of its
name), and it's muted while the extension is off. A dot on a row means an update is waiting. Click a row to open the
extension's page: its switch, its settings, its prompts and tool descriptions (also editable), **Updates**, and
**Uninstall**. **Marketplace** is the first row under Installed: its page has the Marketplace's switch and **Browse…**
at the top, then the switch for community extensions. Themes you installed are
picked in **Settings → Appearance**. Each extension's page also lists **Tools it adds**: every
tool it gives agents, with its first line and, with **Show token counts** on (**Settings → Appearance**), roughly how
many tokens it adds to each message (≈, about 4 characters a token), and the total. An MCP server's tools sit under its name; one that hasn't started yet shows as *not counted
yet*, since Kothar doesn't start a server just to count. An extension that's off lists its tools as they'd be if it
were on. Settings search finds an extension, or a part of Kothar, wherever it is.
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
- **Engine tools:** each engine's own tools, with their switches. These aren't counted, and neither is the
  engine's own prompt or the conversation itself.

The filter finds a tool or part by name or description. Turning an extension or an MCP server off drops its tools
from the total.

## Core features

These come with Kothar. Each one's page or section in Settings has a **Learn more ↗** link to its page here.

| Feature | Starts | What it does |
|---|---|---|
| [**Browser**](/docs/extensions/browser/) | Off until you connect Chrome | Agents browse in your own Chrome, with your logins, in a window of their own. Connect once in **Settings → Browser**; no extension needed. |
| [**Spaces and guide**](/docs/spaces/#general) | Always on | The agent in any space can make a new space, once you say yes, and answer how Kothar works from a guide that ships with the app. |
| [**MCP servers**](#your-own-mcp-servers) | Always on | Connects GitHub, Linear, Notion and other MCP servers to every engine. Kothar is their only client, so keys stay in Kothar and each call is asked for and recorded. A server's tool that comes with a page (an MCP App: a chart, form or map) shows it under its call, sandboxed; its button clicks that run tools ask you first, unless the server's **Ask before calls** allows them. **Show MCP Apps in chats**, and each server's **MCP Apps** switch, turn them off. Each space turns servers on or off in its sidebar's **MCP** tab (see [Which spaces get a server](#which-spaces-get-a-server)). |
| [**Memory**](/docs/memory/) | On | Every chat remembers its whole conversation, and keeps what the agent learned in front of every session. |
| [**Plan**](/docs/extensions/plan/) | Always on | Pick **Plan first** in the message box's **+** menu. The agent can only read while it works out a plan. The plan shows in full in the chat, with **Approve**, **Edit**, **Choose steps** and **Cancel** under it; **Choose steps** approves only some steps and sends the rest back with a note. While it waits, the bar above the message box says **Plan ready**, and its **Show plan** button scrolls back up to the plan and highlights it. On the Home screen, the plan's card also has **Approve**, so you can start the work from there. The **Plan** tab ticks off its steps; its row opens the plan in a popup whose list, like Notes', goes from this space's plan to **All**, every space's. |
| [**Processes**](/docs/extensions/processes/) | Always on | Lets agents run dev servers, watchers and other long-running commands that keep going between messages. They belong to the space and stop when it's archived or deleted, or Kothar quits. After a restart the **Processes** tab still lists the ones Kothar stopped, with **Run again**; nothing starts again on its own. |
| [**Reconnect**](/docs/extensions/reconnect/) | Always on | When a turn ends because the connection dropped or the service was down, waits for it to come back and carries on. When it hits a usage limit, pauses the chat and continues after the limit resets. |
| [**Skills**](#skills) | Always on | Saved instructions for particular kinds of task, in the Agent Skills format (a folder with a `SKILL.md`). Agents on every engine see a one-line list and read a skill when a task fits. Type `/` at the start of a message to hand the agent one yourself. |

## Community extensions from Kothar

These used to come with Kothar. Each is a community extension now, in its own repo (MIT), installed from the
Marketplace (⌘⇧X) like any other. If you had one on back then, Kothar offers it once, with an **Install** button, and
everything it kept (its settings, files and chats) is there again once it's installed.

| Extension | Repo | What it does |
|---|---|---|
| [**Account switching**](/docs/extensions/usage-limits/) | [kothar-account-rotation](https://github.com/billwang7599/kothar-account-rotation) | Once it's on, when a turn hits its usage limit, switches to the next saved account, then to the next model in the list on another engine, and carries on. The usage meter and `/usage` are part of Kothar; see [Usage](/docs/usage/). |
| [**Artifacts**](/docs/extensions/artifacts/) | [kothar-artifacts](https://github.com/billwang7599/kothar-artifacts) | Pages, small apps, React components, SVGs, diagrams, documents and code files agents make for you. Kept per space with every version, shown beside the chat, in a library (⌘⇧A) that opens on this space, and run in a sandbox, offline. A setting picks whether agents make them only when you ask or whenever useful. PDFs the space's agents write (with an edit tool, or a command such as pandoc or LaTeX in the space's work folder) show in the same lists and open in the library's PDF viewer, where they are: nothing is copied, and **Remove from Artifacts** leaves the file alone. |
| [**Bookmarks**](/docs/extensions/bookmarks/) | [kothar-bookmarks](https://github.com/billwang7599/kothar-bookmarks) | Bookmark any message, yours or an agent's, and jump back to it from the Bookmarks tab in the right sidebar (⌘⇧B), even when it's far back. Bookmarks are only for you: agents never see them. |
| [**Git**](/docs/extensions/git/) | [kothar-git](https://github.com/billwang7599/kothar-git) | A **Git** tab for spaces with git folders, with each checkout's changes and pull request. |
| [**Inspector**](/docs/extensions/inspector/) | [kothar-inspector](https://github.com/billwang7599/kothar-inspector) | Shows what Kothar actually sent the engine for each message, folded under it, each part labelled by who it's from. Its **Activity** tab lists what Kothar and extensions did on their own: model calls, permission answers, subagents, retries. |
| [**Notes**](/docs/extensions/notes/) | [kothar-notes](https://github.com/billwang7599/kothar-notes) | Your Markdown notes, shared with every space, some or none, in a popup over the chat. |
| [**Podcast**](/docs/extensions/podcast/) | [kothar-podcast](https://github.com/billwang7599/kothar-podcast) | Turns a research report into a short podcast of two hosts talking it through, made on your Mac, and plays it beside the chat with its transcript. |
| [**Research**](/docs/extensions/research/) | [kothar-deep-research](https://github.com/billwang7599/kothar-deep-research) | Turns a question into a cited report: a plan you approve, subagents that search and read the web, and only claims backed by a quote found on their page. Its Research launcher (⌘⇧D) opens on this space's research and reads a finished report in place. A failed or stopped run has **Run again**. A new install starts at the **Quick** depth, the cheapest; deeper runs start more subagents on your own login. Change it in Research's options. |
| [**Second opinion**](#second-opinion) | [kothar-second-opinion](https://github.com/billwang7599/kothar-second-opinion) | A reviewer on a different engine checks a finished change or answer and reports back like any subagent. See [Second opinion](#second-opinion). |

### Second opinion

Install **Second opinion** from the Marketplace and turn it on to have a model from another provider check your
agent's work. Ask for it in your own words ("get a second opinion on this fix"), or pick **Get a second opinion** in the command
palette (⌘P) to review the chat's last reply. A subagent named **Second opinion** starts below the chat. It can only
read, never edit, and its report comes back like any subagent's; your agent then tells you what it found.

It runs on the **Review** list in **Settings → Engines → More**, using the first model there whose engine differs
from the chat's: a chat on Claude Code gets a review from Codex or Antigravity, if you've added one. With an empty
Review list it uses the Chat list. If no model in it runs on another engine, it reviews on the same engine and says so.
The reviewer's instructions are under **Prompts** on its Settings page.

### Other spaces' notes, artifacts and research

The Artifacts library and Research open on the space you're in, with its name at the top: **All › Kothar**.
Click **All**, the ← before it, or press Esc, Backspace or ⌘↑ (when you aren't typing in a box) to go up a level; at **All**, Esc closes the window. There,
each space is a folder with how many items it holds and when one last changed, your space first.

- **Search** looks in the folder you're in. At **All** it looks in every folder and shows where each result is.
- **Opening a popup again** starts on your space, whatever folder you left it in.

Notes has no folders: its list is every note, each row saying which spaces see it. See [Notes](/docs/extensions/notes/).

Each session is told what it can use: Kothar's tools and every extension's, one line each. Agents use them when they
help with what you asked, such as handing a long research run to a subagent, and do simple work themselves. You can
change this text in **Settings → Agents → More → Prompts**.

## Community extensions and themes

Community extensions and themes install from the Marketplace.

1. Open the Marketplace: press **⌘⇧X** (**Alt+Shift+X** on Windows and Linux), type "marketplace" in **⌘O**
   search, or click **Browse…** in **Settings → Marketplace**.
2. Pick a kind at the top: **Extensions**, **MCP servers**, **Themes** or **Skills**. Typing in the search looks
   through all of them. Pick an extension and click **Install**.
3. A short confirm shows its name, kind, publisher and, in one line, what it uses. Click **Install** (or press
   Enter); **Cancel** (or Esc) installs nothing. An extension turns on with it, and turns on **Community extensions**
   too if they're off. Themes, MCP servers and skills ask the same way.

An extension starts at once, and an update takes the old version's place while your agents keep working, if the extension
allows it. When one needs a restart instead, its row says so, beside **Restart**.

The **MCP servers** and **Skills** tabs come from Kothar's MCP servers and Skills features. Adding a server there works
as it does from its Settings page, key or sign-in included. Both tabs list what you have under **Installed**, then the
rest under **Available**.

### Skills

The **Skills** tab is where you see and add skills. **Settings → Skills** counts them, lists the first eight by name
with an on/off switch each, shows their folder and any linked folders, and its **Add skills…** button takes you to the
tab.

- **Installed** lists your skills, each with its one-line description and **On** or **Off**. Pick one to read its
  `SKILL.md`, see where it came from and its folder (**Show in Finder**), and to **Edit**, **Turn off** or
  **Uninstall** it. **Edit** changes its description and instructions in place; the rest of its `SKILL.md` stays as it
  was. Skills are the same in every space. A skill agents can't use, such as one whose `SKILL.md` has no description,
  is marked **Invalid** and says why in red; pick it to see its folder, then fix its `SKILL.md` or **Delete** it.
- Each **linked folder** is listed under **Installed** as **Linked · ~/.claude/skills** (or wherever it is), followed by
  its skills. Pick the folder for **Unlink** and **Show in Finder**; pick one of its skills to turn it on or off, or
  **Make a Kothar copy** to edit it. Kothar never edits or deletes a linked skill's files. A folder that's gone or
  can't be read says so in red, and its skills stop reaching agents until it's back.
- **Available** is a small catalog of well-known skills (PDF, Word, spreadsheets, slides, web app testing, debugging
  and others), each from its author's GitHub repo under an open licence. Picking one shows its `SKILL.md` and licence
  before you click **Install**, and it starts on once installed. Nothing is downloaded until you open one.
- **+ Add skill**, at the top of the list, opens a pane with every other way in:
  - **Write a new skill**: a name, one line on when to use it, and the instructions in Markdown. It's saved as a
    `SKILL.md` in the Agent Skills format, turned on, and picked in the list.
  - **Link a folder**: Claude Code's, Codex's or `~/.agents/skills` skills folder with one click, or any other
    folder (desktop app), or type one. Its skills are used where they are, read again for each message and each time
    an agent reads one, so if something else keeps the folder up to date (by hand or with an automation), agents get
    the latest with no import. Linked skills work on every engine, not only the one whose folder it is. Nothing from
    an engine's folder reaches agents until you link it.
  - **Import from your setup…** also links Cursor's `~/.cursor/skills` and copies Claude Code's slash commands as
    skills, if you tick them: see
    [Getting started](/docs/getting-started/#3-make-a-space-for-your-project).
  - **Import a copy** from a folder or a `.zip` or `.skill` file (desktop app), or type a folder, a file or a GitHub
    link. The copy is yours to edit, and doesn't follow the original. Skills from GitHub links start off, so you can
    read them first.
- When two skills share a name, your Kothar skill wins, then linked folders in the order you linked them. The ones not
  used are listed as **Shadowed**, with which one is used instead.
- The search box searches both your skills and the catalog.

You can also ask an agent to make one ("make a skill for writing release notes"); it saves it with `create_skill`.
Since every space gets a new skill, a card shows you its name, when agents will use it and all of its instructions first.
**Save skill** saves exactly that; **Don't save** saves nothing, and the agent is told. The card is in the chat and on
the Home screen. A chat on **Allow all** saves it without asking.

To install an extension or themes you're working on, click **⋯** in the Marketplace's header, then **Install from
folder…**.

The Marketplace has a switch of its own, **Let Kothar contact the Marketplace**, in **Settings → Marketplace → More**. It's on
unless you turn it off. While it's off, **Browse…** is greyed out and nothing installs from it; what's installed
stays. The same window then opens as **Skills and MCP servers**, with Kothar's and your own: **⌘⇧X**, the app
menu, **⌘P**, "skills" in **⌘O**, and **Add skills…** in **Settings → Skills** all open it. You can
still write, import, edit and delete skills and add MCP servers. Only the Marketplace's listings are hidden.

An extension is code, so it lists what it uses (running programs, reading chats, answering permission requests and so
on). Kothar shows that list before you install it, refuses to start an extension that does more than it listed, and
keeps every community extension off until you turn it on.

A theme is a small JSON file of colours, so it can't change anything else. Kothar ships with **Default** and **Glass**.

Want to build one? See [Writing an extension](/docs/writing-an-extension/).

## Your own MCP servers

To add a server that isn't in the catalog, use **Add your own server**, at the top of **MCP servers** in the Marketplace. **Settings →
MCP servers** lists the servers you have, with their status, and **Add servers…** takes you there. Paste
any of these and click **Check**:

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
unfolds the first match. With no servers added, the tab stays out of the
sidebar; **Show MCP servers** in **⌘P** still opens it. **Add servers…** at the bottom goes to the
MCP servers page in Settings, to its **Add servers…** button, which opens the Marketplace's MCP servers list.

You can also ask the space's agent: it has an `mcp_servers` tool that lists the servers and turns
one on or off for the space. Turning one on shows a permission card first, since it adds tools and may use keys;
turning one off doesn't ask. Changes count from the next message.

A subagent gets the servers its space has. Its MCP servers tab switches them off for that subagent alone (each line
says **on in this space**), and it can't change the space's servers.

### Import from apps you already use

If Claude Desktop, Claude Code or Cursor already has MCP servers set up, a line under **Add your own server** says so,
such as "4 servers to import from Claude Desktop and Cursor · Import". **Import** opens the import list. It shows
each server, with what it runs and where it came from. All are ticked except ones you've already added
(marked **Already added**). Click **Import**. Imported servers go through the same checks as pasted ones, so they get
**Sign in** or **Needs Node.js** too.

Importing is a one-time copy. Kothar never changes those apps' files and doesn't read them again: sessions still start
clean. Environment values and headers are copied too, and ones that look like keys go in Kothar's secrets file.
**Don't ask again** hides the line. **Import from other apps…** stays under **Add your own server**.

Kothar looks in `~/Library/Application Support/Claude/claude_desktop_config.json`, `~/.claude.json` (its own servers
and each project's), `~/.cursor/mcp.json`, and the `.mcp.json` and `.cursor/mcp.json` in your spaces' folders.

**Import from your setup…** (the setup screen, the New space dialog, ⌘P) also offers servers, alongside projects, skills and
instructions, and reads Codex's `~/.codex/config.toml` (`[mcp_servers]`, or `$CODEX_HOME`), Antigravity's
`~/.gemini/config/mcp_config.json` and Gemini CLI's `~/.gemini/settings.json` too. Cursor's servers
(`~/.cursor/mcp.json`) are listed there as **Cursor**, and **Also the servers in the projects you import** adds each
imported project's `.mcp.json` and `.cursor/mcp.json`, read only when you click Import. It reads only config files
in your home folder's app folders. Servers imported there are turned on straight away. Whether each is on in every space is
still your choice under [Which spaces get a server](#which-spaces-get-a-server). A key the other app took from your
shell (`${GITHUB_TOKEN}`) isn't copied: the row says **Needs GITHUB_TOKEN** and you set it under its keys.
