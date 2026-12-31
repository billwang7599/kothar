---
title: Getting started
description: Install Kothar, turn on an engine, make your first space and get a first reply, step by step.
---

From download to a first reply takes about five minutes. Each step says what you'll see.

Kothar runs on macOS 13 or later on Apple silicon. You also need one coding agent installed and signed in once, such
as Claude Code (`claude`) or Codex (`codex`). Kothar doesn't install engines for you, but step 2 shows the command.

## 1. Download and open Kothar

[Download the latest DMG](https://kothar.sh/download), open it and drag **Kothar** into **Applications**. Then open
Kothar from Applications.

Each time Kothar opens, a few seconds of drifting dots settle into its mark. Once you're set up, Kothar then opens by
itself (a key gets you there sooner). The first time, it waits for **Press any key to continue**, then goes on to
setup, which asks for one thing:
**Pick your AI** (turn on an engine, or sign in to it). If Kothar finds projects or setup from your other agent apps,
one more step asks **Where do you want to start?**: **Import from your setup** brings them over, and **Start new** goes
into Kothar with a clean slate. Otherwise **Continue** lands you straight in Kothar, on Home, where you can ask
**General**, the space every install starts with, or make one for a project with **New space…**. Memory is on from the start; there's nothing to pick. **Skip for now** (or
**Esc**) goes into Kothar as it is, and setup comes back the next time Kothar opens until you've made a space or
finished setup once. After that Kothar always opens straight into your spaces: if your engine is signed out or not
installed, a banner over the chat signs you in or shows the install command.
To open it yourself, use **Open setup** in the command palette (**⌘P**) or **Settings → Engines**. Agents work in a
folder Kothar makes for them, `~/Library/Application Support/Kothar/work`; change it any time in **Settings →
General**.

## 2. Turn on an engine

Under **Pick your AI**, each engine Kothar knows is a card that shows whose AI it is, the
account it works with and where it stands. What to do depends on what the
engine you use says:

- **Ready to use**: click **Turn on**. The card changes to **Ready** with a green tick. If it's the only one that can
  run, it's ticked already, and **Continue** turns it on.
- **Not signed in**: click **Sign in…**, sign in, and come back.
- **Not installed**: click **Set up** and follow the steps: copy the command, paste it in Terminal, and come back. Kothar
  checks by itself; **Check again** does the same.

One engine is enough. Once one is ready, **Continue** takes you on.

![Setup's Pick your AI step. Claude Code reads Ready with a green tick; Codex, OpenCode and Antigravity CLI read Not installed, each with a line on what it works with and a Set up button. Check again and Continue are at the bottom.](../../../assets/docs/getting-started/2-setup-light.webp)
![Setup's Pick your AI step. Claude Code reads Ready with a green tick; Codex, OpenCode and Antigravity CLI read Not installed, each with a line on what it works with and a Set up button. Check again and Continue are at the bottom.](../../../assets/docs/getting-started/2-setup-dark.webp)

That's all setup asks. To add an agent of your own, or turn on community extensions such as Git and Notes, use
**Settings → Engines** and **Settings → Marketplace** any time.

## 3. Make a space for your project

A **space** is a project with its own agent, context and history. Click **New space** in the left sidebar (or press
**⌘N**; in a browser tab it's **⌥⇧N**, since the browser keeps ⌘N for a new window). In the **New space** dialog, click **Choose…** and pick your project's folder, or type its path under **Work in a
folder of yours**. The name fills in
from the folder; change it if you like. Click **Create**. Agents edit a git folder in place, as Claude Code
does; to have them work on a branch of their own instead, change **Settings → General → More → Where agents edit**
([spaces](/docs/spaces/)).

Coming from Claude Code, Codex, Antigravity or Cursor? If Kothar finds their setup on this Mac, the step says what it
found, such as **Found 3 projects, 2 MCP servers and your CLAUDE.md from your other agent apps**, and offers **Import
from your setup…** first; **Import from your setup…** in the New space dialog and the command palette opens it too. The dialog has a ticked line for each kind of
thing it found, such as **2 MCP servers**; a kind with nothing in it doesn't show. Untick a line to leave the whole kind
out, or click it to see and pick what's in it:

- **Projects**: the folders those apps worked in lately, newest first, with the apps that worked there. Git repos are
  ticked. Each becomes a space named after its folder. **Add folder…** adds others. Kothar reads only which folder
  each past session ran in and when, never what was said; for Cursor, only which folders it opened lately. A folder
  in Documents, Desktop or Downloads is only listed, not looked inside, until you import it, so macOS doesn't ask for
  access just to show the list.
- **MCP servers**: copied into Kothar and turned on. A server that still needs you says so in amber, under the line or on its row:
  **Needs GITHUB_TOKEN** (a key it took from your shell, which you set in Settings → MCP servers), **May ask you to
  sign in**, or **npx isn't installed**. It imports anyway. Cursor's servers (`~/.cursor/mcp.json`) are here too,
  labelled **Cursor**. **Also the servers in the projects you import** (unticked) adds each imported project's
  `.mcp.json` (Claude Code) and `.cursor/mcp.json`, read only when you click Import.
- **Skills**: each skills folder (including Cursor's `~/.cursor/skills`) is linked, not copied, so agents on every engine see its skills and edits made there
  show up on the next message.
- **Instructions**: your global instruction files (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`)
  are linked for every space, after Kothar's own global `AGENTS.md`. They're read fresh each message and never
  changed by Kothar. Each is listed in **Settings → Agents**, under About you, where you can **Unlink** it.
- **Commands**: Claude Code's slash commands (`~/.claude/commands`), Codex's custom prompts (`~/.codex/prompts`) and
  Cursor's commands (`~/.cursor/commands`), ticked like the rest. Each becomes a skill of Kothar's own with the same
  name, so agents on every engine can use it and it shows in the message box's **/** menu. Because a command is one file, not a skill folder, it's a copy: later edits to the original don't follow. Where a
  command says `$ARGUMENTS` (or `$1`, `$2`), the agent uses the details you give when you ask for it, and asks if
  you gave none. **Also the commands in the projects you import** (unticked) adds each imported project's
  `.claude/commands`, read only when you click Import. It starts unticked because those commands become skills in
  every space.
- **Bring what your old agent knows**: always there, even when nothing else is found. **Copy prompt** copies a short
  prompt; paste it into the agent you used before (Claude Code, Codex, Cursor, Antigravity or any other) and it
  writes out what it knows under fixed headings: **About me**, **Rules**, **Permissions** and **Projects**. Paste its
  answer into the box and click **Read answer**. Kothar reads it on this Mac by those headings, with no model call, so
  nothing leaves the machine. What it found comes back ticked: **About you** and **Rules** lines are added to the end
  of your global `AGENTS.md` under "Imported from …" (the line under them says they go in every message, and how
  many ≈tokens that adds when **Show token counts** is on), and the folders it named that exist join **Projects**. Its **Permissions** are only listed: pasted text
  never grants anything: Kothar uses its own permissions. Lines that look like an API key, token or password are
  dropped, and the dialog says how many. If the answer has none of the headings, you can add it to `AGENTS.md` whole
  and edit it there.

Some things stay behind, and one line under the groups counts them, such as **Left in Claude Code: 7 permission
rules, 2 hooks, 3 subagent definitions**. Kothar uses its own permissions (you choose what agents may do in Settings →
Permissions), never runs another app's hooks, and gives subagents their task from the chat. Click **Import selected**.
The dialog then lists what it did and anything it left out (such as a server you already have), and **Done** opens the
newest project's space. Kothar only reads the other apps' files; it never writes to them. A server's command line or
address shows with any password, key or token in it masked.

The new space opens with **What should we work on in storefront?** (your space's name) in the middle. Its
folder is named at the top of the chat: click it to see the space's folders and files, and the instruction files
agents read from them.

![The New space dialog over Home. Name reads storefront and Work in a folder of yours reads ~/code/storefront, with Import from your setup…, Cancel and Create.](../../../assets/docs/getting-started/3-new-space-light.webp)
![The New space dialog over Home. Name reads storefront and Work in a folder of yours reads ~/code/storefront, with Import from your setup…, Cancel and Create.](../../../assets/docs/getting-started/3-new-space-dark.webp)

## 4. Pick the engine and model

The message box at the bottom shows the model's name, with the thinking level beside it only when you've changed it
from the model's default. Click the model to see every model of every engine that's on, grouped under each engine's
name, and the thinking level in a row under them. Picking a model picks its engine too. The default is fine for a
first message. A long list scrolls, and with more than eight models a search box sits on top: type part of a model's or
an engine's name, use the arrow keys or press Enter for the first match, and Escape clears the search, then closes the
menu. Settings → Engines → Models' Add model menu works the same way.

![The model menu open above the message box: Opus 5.5 is ticked under Claude Code, with Sonnet 5.5 and Haiku 5.5 below it, then a Thinking row with Low, Medium and High. The message box has a + button, the model, the permissions shield and Send.](../../../assets/docs/getting-started/4-model-light.webp)
![The model menu open above the message box: Opus 5.5 is ticked under Claude Code, with Sonnet 5.5 and Haiku 5.5 below it, then a Thinking row with Low, Medium and High. The message box has a + button, the model, the permissions shield and Send.](../../../assets/docs/getting-started/4-model-dark.webp)

## 5. Send a message

Type a message, such as "What does this project do?", and press **Enter**. Your message shows on the right, and the
reply streams in under it: a folded **Thought**, the reply's text, and a row for each tool the agent calls.

Type **/** for your skills, which come first in the list, and for the commands you may know from Claude Code, Codex,
Cursor or Gemini CLI. Those do Kothar's version and are never sent to the agent:

| Type | What it does |
|---|---|
| `/model` | Opens the model menu |
| `/permissions`, `/approvals` | Opens the chat's permissions menu |
| `/plan` | Turns on **Plan first**. `/plan fix the login page` turns it on and sends the rest |
| `/cost`, `/stats` | The same as [`/usage`](/docs/usage/#ask-with-usage) |
| `/resume` | Opens search, to find an earlier chat |
| `/mcp`, `/skills`, `/memory`, `/theme` | Opens that page in Settings |
| `/login`, `/logout`, `/status` | Opens **Settings → Engines**, with your accounts |
| `/tools`, `/context` | Opens **Settings → Tools and context** |
| `/config`, `/settings` | Opens Settings |
| `/add-dir`, `/directory` | Shows the space's folders, where you can add one |
| `/init`, `/review` | Puts a prompt in the message box for you to read and send |
| `/help` | Shows the keyboard shortcuts |
| `/bug`, `/feedback` | Reports a bug |
| `/clear`, `/new`, `/compact` | Nothing to do: Kothar picks what each message sees and keeps it small |

A skill of yours with the same name wins. Apart from `/plan`, a command with words after it, such as "/config is
missing", is sent as an ordinary message. To send a command itself as text, press **Esc** to close the list first.

If Kothar can't send it, for example because no engine is set up yet, a message at the bottom of the window says why.
What you typed stays in the message box, with its files, so you can fix the problem and send it again.

## 6. Approve what needs your OK

A new install starts on **Allow within space**: agents edit files and run commands in the space's folders without
asking, and commands that publish or reach the network, such as `git push`, ask first. So your first message may finish
without a card. To be asked before every command, pick **Always ask** from the shield in the message box.

When something needs your OK, a card shows in the chat. Its first line says what the agent wants to do and where, such
as "Run `git push` in storefront", and the line under it says why it asks. The space's dot in the sidebar turns amber, and the
Home row at the top of the left sidebar counts it.

Click **Approve** to let it run, or **Deny** to refuse. **Approve** allows only this request, so the next one asks
again. From the keyboard, **⌘⇧↩︎** (**Ctrl+Shift+Enter** on Windows and Linux) jumps to the card and
focuses **Approve** without approving it; press **Enter** to approve. To let some things run without asking, see
[Permissions](/docs/permissions/).

![The agent says it is pushing the fix. The card under it reads Run git push in storefront, then Kothar asks before running commands like this one, a folded Details row, and Approve and Deny.](../../../assets/docs/getting-started/5-approve-light.webp)
![The agent says it is pushing the fix. The card under it reads Run git push in storefront, then Kothar asks before running commands like this one, a folded Details row, and Approve and Deny.](../../../assets/docs/getting-started/5-approve-dark.webp)

## 7. Read the reply

The turn finishes, its tool calls fold into one row that says what they did (such as **Read 3 files**), and the reply
stays. Click that row to see each step. Type your next message whenever you like, even while a turn runs.

![The finished reply: a folded Read 3 files row, then an answer describing the storefront project and its files.](../../../assets/docs/getting-started/6-reply-light.webp)
![The finished reply: a folded Read 3 files row, then an answer describing the storefront project and its files.](../../../assets/docs/getting-started/6-reply-dark.webp)

## 8. Where to go next

- [Spaces and Home](/docs/spaces/): the sidebar, context, the Home screen, and steering a running turn.
- [Permissions](/docs/permissions/): what agents may do without asking.
- [Engines](/docs/engines/): accounts, API keys and adding an ACP agent.
- [Extensions](/docs/extensions/): what ships with Kothar and what to turn on.

A space's empty chat shows **⌘P**, the command palette, which reaches everything else. These are the keys worth
knowing; on Windows and Linux, read Ctrl for ⌘:

| Keys | What they do |
|---|---|
| **⌘P** | The command palette: any panel, setting or action, including panels whose icon is hidden, such as Activity |
| **⌘O** | Search your spaces and chats |
| **⌘N** | New space (**⌥⇧N** in a browser tab, where ⌘N opens a browser window) |
| **⌘/** | Every shortcut, each one remappable |

The row reads your own keys, so a shortcut you change in **Settings → Shortcuts** (**⌘/**) shows as changed. Click a
hint to do the same as its keys. One more worth knowing: **⌘K** opens the open chat's actions (rename, pin,
delete and more). See [Search and commands](/docs/spaces/#search-and-commands).

To look for a new version, click **Check now** in **Settings → General → Updates**, or turn on **Check for updates
automatically** there (off by default: Kothar never contacts GitHub on its own). When a new version is out, Kothar asks
whether to install it, and installs it only if you click **Update**. If you
have v0.1.0, which came before that, download the newest release by hand once. Older versions are on
[GitHub Releases](https://github.com/billwang7599/kothar/releases).

## Run from source

To work on Kothar itself, [Contribute](/docs/contribute/) has the setup, the checks and how pull requests work.
