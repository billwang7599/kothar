---
title: FAQ
description: Common questions about Kothar.
---

## If I use Claude in Kothar, do my messages still go to Anthropic?

Yes. Kothar runs Claude Code, Anthropic's own program, on your Mac, signed in as you. Your messages and the files the
agent reads go to Anthropic, just as they do from a terminal. Pick Codex and they go to OpenAI instead. Kothar isn't a
shield: it doesn't hide you from a provider or change its rules.

- **Kothar has no server in between** and no account. The engine on your Mac talks to its maker directly.
- **An engine may send its maker usage data of its own.** Claude Code does by default, and Kothar doesn't change that. If
  you've [opted out](https://code.claude.com/docs/en/data-usage), under `env` in `~/.claude/settings.json` or in your
  shell, that counts in Kothar too. Restart Kothar after changing it.
- **What you gain is the choice.** Your chats, memory and tools are in Kothar, so you can switch to another engine, in the
  middle of a chat if you like, and keep them. The new engine's maker then gets the parts of the chat it's sent.
- **Memory's summaries go to the model that writes them:** by default the cheapest your engines offer, such as Haiku.
- **To keep messages on your own computer,** use a [local model](/docs/engines/#local-models), and pick a local one for
  **Summaries** too.

## Does Kothar itself collect anything?

Kothar has no telemetry or analytics of its own. It looks for a new version only when you ask, unless you turn on
**Check for updates automatically**. It does go online for things you use: the Marketplace, web pages an agent opens, MCP
servers you add. When it starts, it also asks each engine you've turned on whether it's ready, and the engine may contact
its maker to answer. It asks one that's off only when you turn it on or click **Check again**, when it's newly installed,
or while none is on. Community extensions run with your permissions and can go online, so install ones you trust.

The code is public, so you can [check](https://github.com/billwang7599/kothar).

## Does Kothar cost money?

Kothar is free to download and use. You pay for the engines as you do now: your Claude or ChatGPT plan, an API key, or
nothing for a local model.

How much of them it uses depends on the chat. In our test, long chats cost about 30% less than in plain Claude Code (500
messages and up), and short ones cost more: a 38-message chat cost about 50% more. See
[What it costs](/docs/memory/#what-it-costs).

## Is Kothar open source?

No, it's **source-available**. All of the app's code is [on GitHub](https://github.com/billwang7599/kothar), and you can
read it, change it and share it. The licence, FSL-1.1-ALv2, has one limit that open source doesn't allow: you can't offer
Kothar, or something built from it, as a commercial product or service that competes with it. Each version becomes Apache
2.0, which is open source, two years after its release. The extension API is MIT, so your extensions can have any licence.

## Does Kothar include a model or an engine?

No. You bring the engines: Claude Code, Codex, OpenCode, Antigravity or any ACP agent, each signed in with your own account.
Kothar drives them.

## Does it run on Windows or Linux?

Not as an app. Kothar is a Mac app for now, for macOS 13 or later on Apple silicon (M1 or later). It doesn't run on Intel
Macs, and there's no Windows version. The core and UI also run on Linux from source. There Kothar sandboxes engines with
bubblewrap 0.5.0 or newer. Without it, an engine runs only once you turn on **Allow edits outside
the work folder, asking first** or **Allow all**. See [The sandbox](/docs/permissions/#the-sandbox).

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

## What does Kothar store, and where?

In Kothar's **main folder**: `~/Library/Application Support/Kothar/`. Settings, accounts, the global `AGENTS.md` and every chat
with its memory are plain files there (Markdown, JSON, JSONL). They aren't encrypted: API keys you add are in a plain file
too, which only your Mac user can read. Engines keep their own logins where they always do. Agents work in your **work folder**, `work/` in there
unless you pick another in **Settings → General**.

The changes line under a reply keeps a copy of each file the reply changed, from before and after, in that chat's
`changes/` folder, so its diffs stay as they were. Each chat keeps at most 50 MB of these; the oldest go first, and
their rows keep their line counts.

## How do I back up or move my chats?

Everything is in the main folder, so copy that folder.

1. Quit Kothar (**⌘Q**), so nothing is written while you copy.
2. In Finder, choose **Go → Go to Folder…**, paste `~/Library/Application Support/`, and copy the **Kothar** folder
   somewhere safe. If you picked another work folder in **Settings → General**, copy that too. Your own project folders
   aren't in either one.

Keep the copy private: it holds your chats, and any API keys you saved in Kothar.

To bring it back, quit Kothar and put the folder back in the same place, in place of the one there.

To move to another Mac, merge or commit what agents left in [worktrees](/docs/subagents/#a-worktree-for-each-subagent)
and copy your projects over too. Then put the **Kothar** folder in the same place there before you first open Kothar.
You may have to sign in to your engines again, since some keep their logins outside it.

Use the same Mac username and keep projects at the same paths, because Kothar remembers folders by their full path. With a
different username you can still read your old chats, but sending in those spaces fails: choose a new work folder in
**Settings → General**, then make new spaces to carry on.

## How do I uninstall Kothar?

To remove only the app, quit Kothar (**⌘Q**) and drag it from Applications to the Trash. Your chats and settings stay, and
they're there if you install Kothar again.

To erase everything as well:

1. **Clean up inside Kothar first,** if you used these. Turn off **Let paired devices open Kothar** in **Settings →
   Paired devices**, which takes Kothar out of Tailscale. Turn Browser off in **Settings →
   Browser**, then remove the Kothar extension at `chrome://extensions`. Remove accounts you added in **Settings → Engines → Accounts**, which signs them out.
2. **Save agents' unfinished work.** The main folder holds the work folder, where worktrees and folder copies live.
   Commit or merge what you want from them, and copy out anything agents made in a space with no folder.
3. **Quit Kothar** and drag it to the Trash.
4. **Delete the main folder,** `~/Library/Application Support/Kothar/`. **This deletes every chat, setting and saved
   account, and any uncommitted work in those worktrees.** Emptying the Trash makes it final, so
   [back it up](#how-do-i-back-up-or-move-my-chats) first if you're unsure.
5. **Delete what's left:** `~/Library/Application Support/Kothar Desktop/` (the window's own settings), the work folder if
   you picked another, and in `~/Library/Caches/` the folders with `kothar` in their name.

Your projects, their branches and your engines stay. If a project still lists an old worktree, run `git worktree prune` in
it. On a computer where you installed Kothar's server, run `install-server.sh` again with `--uninstall`. It keeps the chats there and
says which folder to delete.

## Will agents change my own folders?

Yes, the folders you add to a space. By default its agent edits them directly, git folders included, on whatever branch
is checked out. So commit work you care about first.

- **Git folders:** to keep your own checkout untouched, set **Settings → General → More → Where agents edit** to **On a separate
  branch** before you send a message. Agents then work in a worktree, on a branch you merge. One folder can differ from
  the rest: use its **Agents edit** choice in the space's folders panel. Subagents get worktrees of their own either way,
  unless you turn that off.
- **Other folders** follow their mode: **Edit in place** (the default), **Work on a copy** or **Read only**.

See [Spaces](/docs/spaces/#spaces) and [Permissions](/docs/permissions/#folder-modes).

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

The tool row says **Blocked** and "This file is outside the space's folders", and the agent is told "Kothar lets this
chat edit only inside …". To let agents edit a folder of yours, press **Add folder…** there and add it in the space's folders
panel (the folder button at the top of the chat) and set its mode to **Edit in place**. Or put the chat on a profile with **Allow edits outside the work folder,
asking first** on, from the shield in its message box. See [Permissions](/docs/permissions/).

### On Linux: "Kothar can't sandbox engines on this system yet"

Kothar sandboxes with bubblewrap on Linux, and it's missing, older than 0.5.0 or not allowed to run here. Install or
update it (`sudo apt install bubblewrap` on Debian and Ubuntu), then restart Kothar. If it still fails, the
terminal or log Kothar runs in says why.

To run an engine without the sandbox, pick **Allow all** from the shield in the chat's message box, or a profile of your own with **Allow edits outside the work folder, asking first** on. You can make either the default
in **Settings → Permissions**. The message you tried to send stays in the message box, so send it again once you've
picked.

### A bar says "Restart Kothar to apply changes to…"

Most community extensions start, stop and update while Kothar runs. The bar names the ones that can't: one with a chat
of its own, one whose update needs a restart, or one that didn't stop cleanly. Click **Restart**. Kothar asks first if chats are running, since a restart stops them.

### "The Marketplace is off"

Turn on **Let Kothar contact the Marketplace** in **Settings → Marketplace → More**.
Until then, **Browse…** stays greyed out. Your skills and MCP servers don't need it: **⌘⇧X** opens them as **Skills
and MCP servers**, and **Open Skills** and **Open MCP servers** in **⌘P** work either way.

### "Lost connection to Kothar. Reconnecting…"

The window lost the part of Kothar that runs your chats. It reconnects on its own when that's back, and you can keep
typing meanwhile: your message sends once it's back. If you run from source,
check that `npm run dev` is still running.

### Something in the background keeps failing, but nothing says so

Some background work, such as Memory writing summaries, retries on its own when a call fails: a reply it couldn't
read, or a call that ran out of time. Those errors don't show, since they fix themselves. Turn on **Settings → General
→ More → Debug mode** to see each one, with its whole text. Errors you need to act on, such as a sign-in or a usage
limit, show either way.

### A community extension won't load or does nothing

See the extension [FAQ and troubleshooting](/docs/build/faq/),
which covers the **Couldn't load** errors and what each one means.
