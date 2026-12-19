---
title: FAQ
description: Common questions about Kothar.
---

## Does Kothar include a model or an engine?

No. You bring the engines: Claude Code, Codex, OpenCode, Antigravity or any ACP agent, each signed in with your own account.
Kothar drives them.

## Does it run on Windows or Linux?

The app is built for macOS on Apple Silicon. The core and UI also run on Linux from source, but sandboxing is macOS
only. There an engine runs only once you turn on **Allow edits outside the work folder, asking first**, and commands
ask before they run.

## Is there a released build?

Yes. Builds for macOS 13+ on Apple silicon are on
[GitHub Releases](https://github.com/billwang7599/kothar/releases), and
[this link](https://kothar.sh/download) always downloads the
newest one. To look for a new version, click **Check now** in Settings → General → Updates. Kothar doesn't check by
itself unless you turn on **Check for updates automatically** there (it's off, so Kothar never contacts GitHub on its
own). When a new version is out, Kothar installs it only if you click Update; if you click Not now, you'll find it in
Settings → General → Updates. v0.1.0 came before the updater, so if you have it, download the newest
release by hand once. You can also
[run it from source](/docs/getting-started/#run-from-source).

## Where do I report a bug or ask for a feature?

On GitHub: [open an issue](https://github.com/billwang7599/kothar/issues/new/choose) and pick **Report a bug** or
**Request a feature**. You need a GitHub account. Issues are public, so leave out API keys, tokens and code you can't
share. Kothar is a work in progress, so reports help.

## Where does Kothar keep my data?

In Kothar's **main folder**: `~/Library/Application Support/Kothar/`. Settings, accounts, the global `AGENTS.md` and every chat
with its memory are plain files there (Markdown, JSON, JSONL). Agents work in your **work folder**, `work/` in there
unless you pick another in **Settings → General**.

The changes line under a reply keeps a copy of each file the reply changed, from before and after, in that chat's
`changes/` folder, so its diffs stay as they were. Each chat keeps at most 50 MB of these; the oldest go first, and
their rows keep their line counts.

## Will agents change my own folders?

Only if you let them. Git folders are checked out as worktrees in the work folder, so your checkout, its branch and
config stay untouched. Other folders follow their mode: **Edit in place**, **Work on a copy** or **Read only**. See
[Permissions](/docs/permissions/).

## Will my Mac sleep while agents work?

No. While a reply, a subagent or a memory summary is running, Kothar keeps your Mac from going to sleep, so the work
isn't cut off halfway. The display can still turn off. Once nothing has been running for half a minute, your Mac
sleeps as usual. Closing a laptop's lid still puts it to sleep.

## Why don't my engine's plugins, hooks or MCP servers load?

Sessions start clean on purpose, so every engine sees exactly what Kothar gives it. Add MCP servers with the
**MCP servers** extension and skills with **Skills**, and they work on every engine. Servers you already set up in
Claude Desktop, Claude Code or Cursor can be copied over once: see
[Import from apps you already use](/docs/extensions/#import-from-apps-you-already-use).

## Why is there a cost on my subscription?

Costs are the engines' own figures at API prices. A subscription is billed differently, so read them as a guide. See
[Usage and cost](/docs/usage/).

## Can I use my engine's own plugins or extensions?

Not directly. Kothar extensions work with every engine, so they can't rely on one engine's plugin system. See
[Writing an extension](/docs/writing-an-extension/).

## When something doesn't work

### A bar over the chat says the engine "is not installed" or "is not signed in"

Kothar runs the engine's own CLI, so it has to be on your Mac and signed in. Not signed in: click **Sign in…** in the
bar and finish in your browser. Not installed: copy the command in the bar, run it in a terminal, then click **Check
again**. Until then the message box says what's missing and doesn't send. **Settings → Engines** shows each engine's
status. Or add an account in **Settings → Engines → Accounts**. Until you're set up, **Setup**, at the top of
**Settings → Engines**, opens the setup screen to walk you through both.

### A message failed because the sign-in expired

Click **Sign in again** under the message and finish in the browser. Once it says **Signed in!**, send your message
again. The account keeps its settings and history; there's no need to remove it and add it again. See [Engines → When a
sign-in expires](/docs/engines/#when-a-sign-in-expires).

### "Engine … is off. Turn it on in Settings."

Every engine starts off. Turn the chat's engine on in **Settings → Engines**, or pick another engine in the message box.

### "Choose a work folder first, in Settings → General"

Agents need a work folder to work in. Click **Change…** under **Settings → General → Work folder** and pick one.

### An edit outside the work folder was refused

The tool row says **Denied**, with the rule "Kothar core: the sandbox keeps edits in the work folder", and the agent is
told "Kothar lets this chat edit only inside …". To let agents edit a folder of yours, add it in the space's folders
panel (the folder button at the top of the chat) and set its mode to **Edit in place**. Or put the chat on a profile with **Allow edits outside the work folder,
asking first** on, from the shield in its message box. See [Permissions](/docs/permissions/).

### On Linux: "Kothar can't sandbox engines on this system yet"

The sandbox is macOS only. To run an engine without it, pick **Allow all** from the shield in the chat's message box,
or a profile of your own with **Allow edits outside the work folder, asking first** on. You can make either the default
in **Settings → Permissions**. The message you tried to send stays in the message box, so send it again once you've
picked.

### A bar says "Restart Kothar to apply community extension changes"

Community extensions load when Kothar starts. Click **Restart**. If you run Kothar from source, the bar says **Restart
the dev server** instead: stop `npm run dev` and start it again.

### "The Marketplace is off"

Turn on the **Marketplace** switch in **Settings → General → Extensions**.
Until then, **Browse…** stays greyed out. Your skills and MCP servers don't need it: **⌘⇧X** opens them as **Skills
and tools**, and **Open Skills** and **Open Tools** in **⌘P** work either way.

### "Lost connection to Kothar. Reconnecting…"

The window lost the part of Kothar that runs your chats. It reconnects on its own when that's back, and you can keep
typing meanwhile: your message sends once it's back. If you run from source,
check that `npm run dev` is still running.

### Something in the background keeps failing, but nothing says so

Some background work, such as Memory writing summaries, retries on its own when a call fails: a reply it couldn't
read, or a call that ran out of time. Those errors don't show, since they fix themselves. Turn on **Settings → General
→ Advanced → Debug mode** to see each one, with its whole text. Errors you need to act on, such as a sign-in or a usage
limit, show either way.

### A community extension won't load or does nothing

See the extension [FAQ and troubleshooting](/docs/build/faq/),
which covers the **Couldn't load** errors and what each one means.

## What's the licence?

Kothar's core, app and built-in extensions are under the Functional Source License (FSL-1.1-ALv2): use it,
change it and share it for anything except a competing commercial product. Each version becomes Apache 2.0 two years
after release. The extension API is MIT.
