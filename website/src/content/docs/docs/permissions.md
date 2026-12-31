---
title: Permissions
description: The sandbox, folder modes, permission switches, Allow all, read-only turns, stopping processes by name and SSH hosts.
---

Kothar decides what an agent may do without asking. Anything else shows a card in the chat with **Approve** and
**Deny**. Every tool row then shows its verdict, and an automatic answer says which rule made it.

The card's first line says what the agent wants and where, such as "Run `git push` in storefront", and the line under
it says why it asks. **Approve** allows only this once. Screen readers hear "Approval needed: …" when a card arrives in
the open chat.

From the keyboard, **⌘⇧↩︎** (**Ctrl+Shift+Enter** on Windows and Linux) jumps to the card waiting in the open chat and
focuses **Approve**; press **Enter** to approve. On a red card, such as **Forget**, it focuses the safe button instead.
With nothing waiting in the open chat, it opens the Home screen. **Shift+Tab** from the message box also reaches the
card.

## The sandbox

Agents work in a sandboxed work folder. A space's agent writes only in its own folder in the work folder, in the space's
git folders (or its worktrees of them), in folders set to **Edit in place** and in temporary folders. It can read
elsewhere, and go online.

On macOS the sandbox is part of the system. On Linux Kothar uses [bubblewrap](https://github.com/containers/bubblewrap)
0.5.0 or newer: install it (`sudo apt install bubblewrap` on Debian and Ubuntu), then restart Kothar. Where Kothar can't
sandbox, an engine runs only once you turn on **Allow edits outside the work folder, asking first** or **Allow all**.

On a Mac, nothing an agent runs can put up a macOS authorization or keychain dialog. Keychain logins keep working.

### macOS folder prompts

macOS asks before an app opens Documents, Desktop, Downloads, iCloud Drive, external drives or another app's data, and
it charges a file access to the app that started the program. Engines, `git` and MCP servers all run under Kothar, so
the prompt names Kothar ("Kothar would like to access files in your Documents folder") when an engine first opens such
a folder. The same thing happens in Terminal: run `claude` there and Terminal gets the prompt. Each answer is kept
across updates, but a new folder in another protected place asks again.

To stop these prompts, turn on Full Disk Access for Kothar once: **Settings → General → macOS → Full Disk Access**
shows whether it's on, and **Open System Settings…** opens the page that turns it on. If Kothar isn't in the list, click
**+** and choose it in Applications. Kothar's sandbox still limits where agents write.

## Folder modes

Each attached folder that isn't a git repo has a mode, picked in the space's folders panel (the folder button at the
top of the chat):

| Mode | What agents can do |
|---|---|
| **Edit in place** (default) | Write in the folder itself. Logins, keys and `.env` files in it still ask. With no git history, an edit can't be undone, and an amber line under the mode says so. |
| **Work on a copy** | Work on a copy in the work folder. **Copy changes back** shows what changed and copies your pick back. |
| **Read only** | Read the folder, never write in it. |

Git folders have no mode. Where agents edit them is set in **Settings → General → More → Where agents edit**, or for one folder
by its **Agents edit** choice in the folders panel:

- **In the folder** (the default): agents edit and commit in the folder itself, on the branch it has checked out.
- **On a separate branch**: agents work in a worktree in the work folder, so your own checkout stays untouched until you
  merge.

A git repo with no commits yet has a mode, like any other folder. See [Spaces](/docs/spaces/#spaces).

A folder inside Kothar's main folder, or one that holds it, is always read only, and its mode says so: "Read only: inside
Kothar's main folder (…). Move the project out to let agents write."

## Switches

### From the message box

The shield beside the model in the message box shows the chat's permission profile: hover it for the profile's name.
It's amber when the chat lets agents change or run more without asking than a new space would (Settings' default
profile), and on an amber fill for Allow all. Click it to pick a profile for this chat only, from its next message:

| Profile | What it sets |
|---|---|
| **Always ask** | Agents edit files in the space's folders without asking. Commands, web pages and MCP tools ask you first. Every switch is off. |
| **Read only** | Agents read files on the computer, open web pages and edit files in the space's folders without asking. MCP tools, and commands that do more than read, ask. |
| **Allow within space** | Agents edit files in the space's folders, run commands, open web pages and use MCP tools without asking. Commands can change files only in the space and temporary folders, but a script can go online or read files anywhere. |
| **Allow all** | No sandbox, and nothing asks first: agents can change any file, run commands and use your logins and keys. Picking it asks you first, and the chip turns amber. |

**What every profile has in common.** Edits in the space's folders never ask, on **Always ask** and **Read only** too:
a folder that isn't a git repo can be set to **Read only** in the folders panel, and a git folder to **On a separate
branch**, to keep agents from changing it. Except on **Allow all** and with
**Allow edits outside the work folder, asking first** on, edits anywhere else are refused, not asked about. Some engines
read files, or run commands that only read (such as `ls` or `cat`), without asking Kothar first, on every profile.

**Allow within space** in full. The space is its work folder (with its checkouts) and the folders in its folders panel, by
their real paths, so a path that leads out through `..` or a symlink counts as outside. Its subagents use the same
folders.

- **Without asking:** reads and searches in the space (a search with no path searches where the session runs); edits
  in the work folder and in folders agents edit in place; shell commands, while the chat is sandboxed; web pages and
  web searches; tools of the MCP servers turned on in the space.
- **Asks:** reads and searches outside the space, and reads with no path; shell commands while the chat isn't
  sandboxed; commands that publish or reach the network; logins, keys and `.env` files, even inside the space; the
  Browser's own asks (each action, uploads, DevTools); and anything Allow all alone approves, such as merging or
  discarding a subagent's changes.
- **Refused:** edits outside the space, since the sandbox would fail them anyway, and edits in a Read only folder.
- **What asking doesn't cover:** the sandbox limits where commands write, not what they read or whether they go online.
  Kothar asks when a command itself names a login, a key or a network command such as `curl`. A script the agent runs can
  open the same files, or go online, without asking. Only what Kothar keeps for itself, such as its own access token, is
  hidden from commands. If that's more than you want for a space, pick **Always ask**.
- MCP servers run outside the sandbox, so their tools can change things elsewhere, such as on GitHub.
- On engines that never ask, only the sandbox applies.

Your own profiles from **Settings → Permissions** follow, under **Your profiles**, and **Manage profiles…** opens that
page with the chat's profile picked. A profile is only a set of the switches below: picking one writes its values onto the chat, and
never changes Settings. Changing one of the chat's switches by hand takes it off its profile. When a chat's switches
match no profile, as an older chat's do, the chip says **Custom**, and nothing about the chat changes until you pick one.

**⌘⇧P** (**⌥⇧P** in Firefox, which keeps ⌘⇧P for a private window; **Alt+Shift+P** on Windows and Linux) switches the open chat between Always ask and Read only, never into
Allow all, and a short note with **Undo** says what changed. Change its keys in **Settings → Shortcuts**. **Shift+Tab**
always moves focus back, as in any other field. Some engines never ask before running a tool; for them only the
sandbox and Allow all make a difference.

### Profiles in Settings

**Settings → Permissions** starts with **New spaces start on**: the four profiles that come with Kothar, then yours. Click
one to pick it. It's used from then on by new spaces, and by every space and subagent you haven't set yourself. A space
you've put on a profile from its shield keeps that one. A note with **Undo** puts back the one before. Picking Allow all
asks you first.

**Customize** beside a profile opens what it allows, without picking it: its switches, then its allowed SSH hosts. The
switches for network commands and `.env` files show under **Run commands without asking**, and only while that is on.

- **Kothar's four profiles never change.** Changing a switch or an SSH host on one saves a copy named **Custom** (or
  **Custom 2**…) with your change. If the one you changed was the one new spaces start on, the copy takes its place.
- **Your own profiles** change as you click, with no Save. Each has a **Name** box, **Duplicate** and **Delete**.
  **New profile**, under **More**, starts from Always ask. Turning Allow all on in a profile asks you first.
- A new install starts on **Allow within space**; an update leaves yours as it is.
- **Custom (your current switches)** shows when Settings' switches match no profile, as they do in a main folder from
  before profiles existed. New spaces start on it, and its switches change
  in place, so nothing is lost; **Save as profile** turns it into a named profile.
- Editing a profile updates every chat on it, from its next message.
- Deleting one moves its chats to Always ask, and each says so above its message box until you click **OK** or pick
  another profile.

Profiles are kept in `settings.json` as `permissionProfiles` and `defaultProfile`, and the default's values as the
top-level switches and `sshHosts`; a chat's `chat.json` keeps the id of the profile it was put on as `profile`.

### Only in the message box

The shield is the one place to pick a chat's profile; the sidebar has no picker and no switches. Hover it for the
profile's name and, for a subagent with no switches of its own, whose profile it follows ("from Storefront"); its menu
says what each profile allows. Profiles are
made and edited in **Settings → Permissions**.

### The switches

Each profile sets these. Hover a switch's name in Settings for what it does in full.

| Switch | On means |
|---|---|
| **Allow edits outside the work folder, asking first** | No sandbox. Edits outside the work folder ask you first, instead of being denied. |
| **Run commands without asking** | Shell commands run without asking, while the chat is sandboxed. They can change files only in the space and temporary folders; a script can still read files anywhere and go online. |
| **Run network commands without asking** | Commands that publish or reach the network (such as `git push`, `curl`, `ssh`) run without asking too. Off, those ask, but a script that goes online by itself doesn't. |
| **Read in the space without asking** | Reads and searches in the space's work folder, checkouts and attached folders run without asking; reads elsewhere ask. Logins and keys still ask. Only matters while Read anywhere is off. |
| **Read anywhere without asking** | Reads outside the work folder, and commands that only read, run without asking. Logins and keys still ask. |
| **Let commands use .env files without asking** | Sandboxed commands may read and edit a project's `.env` files. |
| **Fetch web pages without asking** | Agents read web pages and search without asking. |
| **Use MCP tools without asking** | Tools of the MCP servers turned on in the space run without asking. They run on their own servers, outside the sandbox. Kothar's own tools never ask. |
| **Allow all** | Last, below the others. No sandbox, and every request is approved without asking, logins and keys included. So are an agent's merges and discards of a subagent's changes and its `forget`. Other spaces [ask you before they message a space that's on it](#messages-to-a-space-on-allow-all). Only Read only folders stay read only. |

Turning **Allow all** on asks you first; turning it off doesn't. While it's on, the other switches and the SSH hosts are
hidden and kept for when you turn it off, the line under it says what it does, and an amber chip shows in the chat header. Switch changes apply from the chat's next message.

The header's amber chips, **Allow all** and **Edits anywhere** (or **Not sandboxed**), are buttons: each opens the
message box's shield menu.

## Spaces can see each other

**Settings → Permissions → Spaces can see each other**, under **Spaces**, is on by default: a space's agent can list,
read and search your other spaces and send them messages, and their replies come back to it
([how it works](/docs/spaces/#spaces-that-talk-to-each-other)). It never reaches their subagents and never stops
another space. Off, each space reaches only its own subagents, as before. It counts from each chat's next message.
Kept in `settings.json` as `spacesSeeEachOther: false` while off.

### Messages to a space on Allow all

A space on **Allow all** acts on whatever it's sent, so before another space's agent messages it, a card
shows you which space and the whole message. The card waits in the space that's sending and on the Home screen.

- **Send message** sends this one. The next one asks again.
- **Don't send** sends nothing, and the agent is told.
- **Always allow** sends it, and that space may message this one without asking from then on. It covers only those two,
  in that direction, and it's kept when you rename either one or restart Kothar. Deleting either one forgets it.

To be asked again, click the shield in the sending space's message box and untick the space under **May message without
asking**. It counts at once: messages sent that way that are still waiting aren't delivered, and the agent is told.

A sender that is on Allow all itself isn't asked about. Neither are replies going back to the space that asked, what
you type, or a space's own subagents. If a space is put on Allow all while a message you weren't asked about waits
there, that message isn't delivered.

A space's `chat.json` keeps the spaces it may message as `mayMessage`, by id. If that can't be read, Kothar asks.

### Spaces an agent makes

The agent in any space can make a new one, and asks you first: a card shows the space's name, its folders and files,
what it may do without asking (the profile new spaces start on), and the first message. Nothing is made until you click **Make
space**, and nothing is if any of that changed before you did. Only **Allow all** in the space that asks makes it without
asking.

### Skills an agent saves

Every space gets a new [skill](/docs/extensions/#skills) from its next message, so when an agent wants to save one, a card
shows you all of it, and nothing is saved until you click **Save skill**. The permission switches and extensions can't
answer this card; only **Allow all** in that chat saves a skill without asking.

A skill is a plain file, so an agent that may edit a skills folder you linked, such as in a space whose folder holds it,
can change the skills there as it can any file. Kothar's own skills folder is outside the sandbox's writable folders.

## Read-only turns

Some turns are read only, such as a **Plan first** message while the agent works out its plan. Edits are refused on
every engine, by the sandbox and by Kothar's answers, until you approve the plan.

## Stopping processes by name

Agents never stop processes by name or pattern. A command such as `pkill node` or `killall Electron` matches every
process with that name, not just the agent's own, and can quit your other apps at once: chat apps, music, launchers,
even Kothar's own window.

- **Refused on every profile, Allow all included:** `pkill`, `killall`, and `kill` fed by `pgrep` or `pidof` (as in
  `kill $(pgrep node)` or `pgrep node | xargs kill`), also after `sudo`, `;`, `&&`, `|`, `xargs`, inside `$(…)` or in
  `bash -c "…"`. The agent is told to stop processes by the number it noted when it started them, or with
  `stop_process`. A command that only mentions one, such as `grep pkill` or a file named `pkill-notes.md`, runs as
  usual.
- **Every agent is told the same,** leads and subagents alike, in the instructions every session gets.
- **Where the block applies:** engines that ask Kothar before running a command: Claude Code, Codex, OpenCode,
  Antigravity CLI and other ACP agents. An engine that never asks, such as pi, is held only by the instructions.

## SSH hosts

**Allowed SSH hosts** let `ssh`, `scp` and `rsync` to servers you trust (with the key you name) run without asking.

- Set them on a profile in **Settings → Permissions**, for the spaces on it; the list of the one new spaces start on is
  for all spaces. A space trusts both lists together.
- A card for a command that reaches an SSH server offers **Always allow &lt;host&gt;**, for this space or for all
  spaces. It approves the command and adds the server to that list.
