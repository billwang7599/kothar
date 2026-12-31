# How to use Kothar

This guide ships with Kothar, so it matches the version you're running. Ask how Kothar works in
any space and its agent reads this first. The full docs are at https://kothar.sh/docs/.

## What Kothar is

Kothar is a desktop app for running coding agents. You bring the engines (coding-agent CLIs such as Claude Code,
Codex, OpenCode and Antigravity, or any agent that speaks the Agent Client Protocol), and Kothar gives you one place
to drive them all. Chats never run out: every chat remembers its whole conversation, whichever engine answers next.
Everything Kothar keeps is plain files in its main folder, `~/Library/Application Support/Kothar/`.

## Home

Kothar opens on **Home** (⌘1, or ⌘⇧I to go there and back), the first row in the sidebar: one place to ask, catch up and
answer.

- The message box at the top starts something in any space: with more than one, **To** picks the space (or **New
  space…**), and your message goes to that space's own chat. It starts on **General** each time. It's for text; for files or commands, open the chat.
- Under it is every card waiting for you, from every space and subagent, then **Replies**: the spaces working on what you
  asked there, and those that finished something you haven't seen. Open one to read the start of the answer and reply
  from there; an answer from the space the message box is on is replied to in that box.
- The ball at the top has a dot for each space (glowing: working; ringed: a new reply; amber: needs you); click one to go
  to it.

## Spaces

A **space** is a named chat for one project or long-running task, with its own folders, files and `AGENTS.md`. Most
work happens in a space.

- **General** is the space Kothar starts you with, for questions and everyday tasks. It's a space like any other: add
  folders, rename it or delete it. There's always at least one space, so the last one can't go. It
  was the Home chat before, with the same history, memory and settings.
- **New space** (⌘N) makes one. Its folder is optional. **File → New space from folder…** (⌘⇧O) picks a folder first,
  and `kothar space .` in a terminal opens the folder you're in.
- **Import from your setup…** (in ⌘P) makes a space for each folder your other agent apps worked in
  lately, and brings over their MCP servers, skills and instruction files.
- Or ask the agent in any space to make one: it shows you the name, folders, permissions and first message, and makes it
  once you say yes.
- Spaces can see each other: ask "what's happening in my other spaces?", have one read another, or send it a message. The
  message shows there as **From** and the space's name, and the reply comes back on its own. If that space is on **Allow
  all**, you see the whole message first and nothing is sent until you click **Send message**. **Always allow** sends it
  and stops asking for that space; undo it from the shield in the sending space's message box. **Settings → Permissions →
  Spaces can see each other** turns all of it off.
- The agent behind a space is its **lead**. It does small tasks itself and hands bigger ones to subagents.
- **Where agents edit** (Settings → General) picks whether agents edit a git folder in place (the default) or on a
  separate branch in a worktree.
- A space's dot shows its status: green while it runs, an amber ring while it waits for you.
- The sidebar sorts spaces by when you last wrote to them: **Today**, **Last 7 days**, **Last 30 days** and **Older**,
  which is folded. An agent working or finishing never moves a space. **Pin** in a space's **⋯** menu keeps it at the
  top, where you drag pinned spaces into your own order. There are no groups or archive any more: spaces that were in
  them are in their date section, and ⌘O finds any space.
- Everything a space keeps is stored together in its own folder; deleting a space deletes all of it.

## Memory

Each message starts a fresh engine session, and Kothar gives it a bounded view of the chat: the latest messages in
full, older ones as short summaries. Agents can zoom back into any summary to read the original messages.

- Memory belongs to the chat, not to a folder, so you can switch engines mid-chat and keep the history.
- Summaries are written in the background by a cheap model through your own engine login.
- The **Memory** tab shows what the chat learned and its history; **How memory works** in it shows what the next session gets. Settings → Memory picks the summary mode.
- Ask an agent to forget something: it shows a card listing what it would remove, and removes it only once you agree.
- Agents keep standing rules and preferences you give them under **Learned**, in front of every session.

## Engines and accounts

An **engine** is a coding-agent CLI that Kothar drives in the background. You never use its own terminal UI.

- Every engine starts off. Turn one on in **Settings → Engines**; each shows **Ready**, **Installed · off**, **Not
  signed in** or **Not installed** (with the command to install it).
- Pick a chat's model and thinking level in its message box, any time it isn't replying. A model brings its engine.
- **Settings → Engines → Accounts** keeps more than one account per engine. Click one to use it. **Add account…**
  signs in or takes an API key.
- When a sign-in expires, the failed message gets a **Sign in again** button.
- Sessions start clean: your engine's own plugins, hooks and personal MCP servers aren't loaded. Add MCP servers in
  Kothar instead.
- The small ring in a chat's top bar shows where the account stands against its usage limits; **Settings → Usage**
  lists every limit, and `/usage` asks the engine.

## Extensions and the Marketplace

Extensions add panels, commands, tools and rules to Kothar, and each one works with every engine.

- Part of Kothar, always on: Spaces and guide, Skills, Plan, MCP servers, Processes and Reconnect. Memory is on by default, and
  Browser is off until you turn it on. They aren't under Installed in Settings: Memory, Skills, MCP servers and Browser
  have Settings pages of their own, Plan's is under More at the end of Settings' list, and Reconnect is in Settings →
  Agents, under More.
- Settings lists each extension you installed from the Marketplace under Installed, by name, each with a page of its
  own (its switch, settings, updates and Uninstall). The switches for community extensions and the Marketplace are in
  Settings → Marketplace.
- Everything else comes from the **Marketplace** (⌘⇧X): Git, Notes, Artifacts, Research, Bookmarks,
  Inspector, Podcast, Second opinion, account switching, and community extensions and themes. Installing one
  turns it on, and it starts at once. Updates don't need a restart either, unless the extension's row says so.
- **MCP servers** connect GitHub, Linear, Notion and others to every engine. Add your own in Settings, and turn each
  on or off per space in the right sidebar's **MCP servers** tab, there once you've added one.
- **Skills** are saved instructions for a kind of task. Agents read one when a task fits; type `/` at the start of a
  message to hand one over yourself. Ask an agent to make one and it shows you the whole skill first; it's saved, for
  every space, once you click **Save skill**.
- **Processes** let agents run dev servers and watchers that keep going between messages.

## Plans

Pick **Plan first** in the message box's **+** menu, or type `/plan`, and send your request. The agent can only read while it works out a
plan, which shows in the chat (its files and tests are folded; click one to open it) with **Approve**, **Edit**,
**Choose steps** and **Cancel** under it. The **Plan** tab, in the right sidebar once
there's a plan, ticks off its steps.

## Subagents

A **subagent** is a chat an agent starts to handle one task beside it, so the lead can keep talking with you.

- Subagents show nested under their space in the sidebar; open one to watch.
- Their questions and approvals wait in their space and on Home.
- When one finishes, its report goes back to the agent that started it.
- Each may get a worktree of its own; you review its changes before they go into your folder.
- **Settings → Agents → Subagents** sets whether agents may start them and how many run at once.

## Permissions

- The shield in the message box picks what agents may do without asking. **Settings → Permissions** keeps profiles.
- Agents run in a sandbox (on Linux it needs bubblewrap 0.5.0 or newer): they write only in their work folder, the folders you gave the space and temporary folders.
- They edit files in the space's folders without asking on every choice, **Always ask** and **Read only** too. The folders panel can set a folder to **Read only**, or a git folder to a separate branch.
- On **Allow within space**, commands run without asking. `git push`, `curl` and similar ask first, but a script can still go online, or read files anywhere, logins and keys included. **Always ask** asks before a script runs.

## Your phone or tablet

- **Settings → Paired devices** lets your phone or tablet open Kothar on this computer, over your own Tailscale network.
  No account and no app store. It's off until you turn on **Let paired devices open Kothar** there.
- You need Tailscale on this computer and on the phone, signed in to the same account, with HTTPS turned on in
  Tailscale. Settings says what's missing.
- Turn it on, then scan the QR code with the phone's camera. On an iPhone or iPad, add Kothar to the Home Screen first,
  open it from there, and enter the code: Home Screen apps don't share Safari's storage. On Android, just tap Pair.
- Each code works once, for 10 minutes. A paired device stays paired. Under Devices, its ⋯ renames it or signs it
  out, which cuts it off at once.
- Agents run on this computer, so the phone can reach it only while it's awake. Turning the switch off shuts every
  device out and removes only Kothar's own entry in Tailscale.
- On a server, run `kothar server expose --tailscale` there, then `kothar server pair` for a code.

## Key shortcuts

On Windows and Linux, use Ctrl for ⌘. **⌘/** lists them all, and each can be changed there.

| Keys | What it does |
|---|---|
| ⌘N | New space |
| ⌘O | Search every space (or **Search**, under Home in the sidebar) |
| ⌘P | Command palette: every action in one list |
| ⌘K | Actions for what's in front of you |
| ⌘F | Find in this chat |
| ⌘↑ / ⌘↓ | Previous or next space |
| ⌘1 | Home |
| ⌘2…⌘9 | Go to a space, from the top of the sidebar down |
| ⌘[ / ⌘] | Show or hide the left or right sidebar |
| ⌘⇧I | Switch between Home and the open chat |
| ⌘⇧↩ | Go to the card waiting for you |
| ⌘⇧X | Marketplace |
| ⌘, | Settings |
| ⌘/ | Keyboard shortcuts |

While a reply runs, **Enter** steers your message into it (on engines that support it), **⌥Enter** queues it for
after the turn, **⌘Enter** interrupts and sends, and **Esc** stops the turn.
