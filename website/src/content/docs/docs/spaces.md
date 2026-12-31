---
title: Spaces and Home
description: How spaces and Home work, and how to give a space its context.
---

## Spaces

A **space** is a named chat with its own folders, files and `AGENTS.md`. Give each project or long-running task its
own space.

- **New space** in the sidebar (⌘N, or ⌥⇧N in a browser tab, where the browser keeps ⌘N) makes one. **Work in a folder of yours** is optional: type a path, click **Choose…** to pick
  one, or leave it empty. A space with no folder keeps its files in a folder of its own until you add one with
  the folder button at the top of the chat, which says **Add a folder**. **File → New space from
  folder…** (⌘⇧O) goes straight to picking a folder. From a terminal,
  [`kothar space .`](/docs/cli/#kothar-space) opens the folder you're in as a space, making it the first time.
- **Import from your setup…** makes several spaces at once, one per folder, and brings over your other agent apps'
  MCP servers, skills folders and global instruction files (Cursor's included) in the same click, plus what your old
  agent knows about you from a prompt you paste into it (see
  [Getting started](/docs/getting-started/#3-make-a-space-for-your-project)). It lists the folders Claude Code and Codex
  worked in lately (from their own history: only each session's folder and time), newest first, with git repos
  ticked. **Add folder…** adds others. Find it in the **New space** dialog, on the screen with no space open, and in
  the command palette (⌘P). A folder in Documents, Desktop or Downloads isn't looked inside until you import it, so
  macOS doesn't ask for access just to show the list.
- Every install starts with one space, [**General**](#general).
- The agent in any space can make a new one for you. A card first shows its name, folders, files, permissions and first
  message, and nothing is made until you click **Make space** ([more](/docs/permissions/#spaces-an-agent-makes)).
- The agent behind a space is its **lead**. It does small tasks itself and hands bigger ones to
  [subagents](/docs/subagents/).
- Each space has its own folder inside your work folder, for the agents' scratch files. Where they edit a git
  folder is your choice, in **Settings → General → More → Where agents edit**:
  - **In the folder** (the default): agents edit and commit in the folder itself, on whatever branch
    it has checked out, as Claude Code does. Each subagent gets a worktree of its own, made from the last commit (so
    edits you haven't committed aren't in it), and you review its changes before they go into the folder
    ([subagents](/docs/subagents/)).
  - **On a separate branch**: Kothar checks the folder out in the space's work folder as a git worktree, on a
    `kothar/<space>` branch, so your own checkout stays untouched until you merge. Subagents can each get their own
    branch, reviewed before it's merged ([subagents](/docs/subagents/)).
  - Older installs used **On a separate branch**. They move to **In the folder** once, with a notice. A
    space whose old copy still holds work (edits not committed, commits not merged, or a subagent's changes waiting)
    stays on its copy until you switch that folder yourself. Old copies and branches are never deleted.

  A space can pick differently for one folder: in its folders panel (the folder button at the top of the chat), the
  folder's **Agents edit** choice. It counts
  from the space's next message.
- Each space's dot in the sidebar shows its status: green and blinking while it runs, a hollow amber ring while it
  waits for you, grey and blinking while it stops. A space with a reply you haven't read is in bold. With reduced
  motion on in your system settings, the dots hold still.
- The sidebar sorts your spaces by when you last wrote to them: **Today**, **Last 7 days**, **Last 30 days** and
  **Older**. Writing to a space, from its chat, Home or a paired device, moves it to the top. An agent working,
  finishing or messaging another space never moves one, and nothing moves while your pointer is over the list.
- **Older** is folded. Click it to open it. Folded, it shows how many spaces it holds, and a dot when one of them is
  running, waiting for you or has a reply you haven't read.
- **Pin** in a space's **⋯** menu keeps it at the top, under **Pinned**. Put pinned spaces in your own order by dragging,
  or with **⌥↑** / **⌥↓**.
- Kothar 0.6.3 and before had groups and an archive. Those spaces are now in their date section. If you go back to
  0.6.3, your groups are as you left them, and so are archived spaces you haven't written to or pinned since.
- There's always one space to work in, so the last one can't be deleted; its **⋯** menu says so.
- Everything a space keeps (its chats, uploads, pictures, artifacts, research and process logs) is stored together,
  in its own folder in Kothar's main folder. Renaming a space moves nothing, two spaces can share a name, and
  deleting a space deletes all of it. Only what you share across spaces, such as notes and skills, is kept apart.

## Spaces that talk to each other

A space's agent can look at your other spaces and ask them things, so one project can check how another did
something without you copying it across.

- It can list your other spaces, read what was said in them and search them, [General](#general) included. It never sees their subagents.
- It can send another space a message. That message shows in the other space as its own block, **From** and the
  sending space's name, never as something you wrote. If that space is idle, it starts working on it; if it's busy,
  the message waits for its current reply to end.
- When that reply ends, it goes back to the space that asked, shown there as **Reply from** and the space's name, and
  wakes it the way a subagent's report wakes its lead. So both spaces show who asked what, and what came back.
- A space can never stop another space. Messages back and forth stop after 3 in a row, so two spaces can't keep
  waking each other; the agent is told, and tells you instead.
- **Settings → Permissions → Spaces can see each other** turns this off. Off, each space reaches only its own
  subagents.

## Search and commands

- **⌘O** (**Ctrl+O** on Windows and Linux) searches every space by name and by what was said in them. The
  messages it finds are grouped by chat, each group under the chat's name: a chat whose name matches comes first, then
  the chats with the most matches. **↑** and **↓** go through every match in order, and **Enter** opens the chat at it.
- **⌘K** (**Ctrl+K**) opens the actions for the chat you're in, under its name at the top: **Rename** (the name turns
  into a field where it is), **Find in this chat**, **Show folders and files**, **Pin**,
  what its extensions add, **Stop** while it works, and **Delete…**. They're the same as in its sidebar row's **⋯**.
  Type to filter, then **Enter** runs one. In a popup or a panel with an **Actions** button, ⌘K opens that one instead.
- **⌘F** (**Ctrl+F**) finds words in the chat you're reading, its whole history included, even the parts that haven't
  loaded yet. Every match is marked and the current one is filled in; the bar counts them (**3 of 12**). **Enter** goes
  to the next match and **Shift+Enter** to the one before, then **Esc** closes the bar and puts you back in the message
  box. That Esc never stops a running reply. Find looks at what you and the agent wrote, not at tool calls.
- **⌘P** (**Ctrl+P**) opens the command palette: every action in one list. Type to filter it, even with letters
  skipped ("lft sdbr" finds the left sidebar), then press **Enter** to run one or **Esc** to close it. It lists:
  - the open space's panels, such as Git, Memory, Notes or Activity, including those of extensions you add
  - commands the space's extensions offer
  - each Settings page, and with something typed, the settings that match
  - the sidebars, new spaces, the light, dark and system themes, the Marketplace, the Home screen and bug reports
- Each row shows its keys when it has some. With nothing typed, the commands you ran last come first.

## Sidebar navigation

The left sidebar starts with the launchers: the **Home** screen first, then any that community extensions add, such as
**Artifacts**, **Research** and **Notes**, each opening its popup. Your spaces come under them. The right sidebar's tabs are the panels extensions add, such as **Git**
and **Memory**.

- **Settings → Appearance → Sidebar navigation** picks how each sidebar shows them: **List** (a row per item, named,
  with its keys) or **Icons** (a compact row of icons, names and keys on hover). The left starts as a list and the
  right as icons.
- A sidebar shows its tab bar only when there are two tabs or more to pick from. The left sidebar's only tab is
  usually Spaces, so it has none; drag a tab from the right onto the left sidebar and its bar shows, with **Spaces**
  first.
- Put the rows in any order: drag one (it lifts and the others slide aside), or press **⌥↑** / **⌥↓** on a focused
  row. This works for the left sidebar's **Home**, **Artifacts**, **Research** and **Notes** and for the right sidebar's tabs, as a list or as icons (**⌥←** / **⌥→** there). Each
  item's shortcut goes with it. Once you've changed the order, **Reset order** in **Settings → Appearance → More → Icons**
  puts it back.
- Drag an icon onto the other sidebar to move it there. A launcher moved to the right sidebar sits among its tabs. The
  Home screen stays on the left.
- Each space remembers which tab each sidebar had open, so a coding space comes back to **Git** and a research space
  to **Memory**. A new space opens on the tab you used last. A subagent's chat shows its space's tabs. If a
  space's tab belongs to an extension you've turned off, the sidebar shows its first tab until you turn it back on.
  Where you've moved icons, and their order, is the same in every space. A new extension's tab shows where it would
  out of the box, and an extension you turn off and on again comes back to its place.

- To hide icons you don't use, go to **Settings → Appearance → More → Icons**, which lists every icon with a switch.
  **Show all** brings them all back.
- A hidden icon's panel still opens from **⌘P** and from its shortcut. While it's open, its icon stays in the row.
- Spaces can't be hidden.
- **Activity**, from the Inspector extension, starts hidden, since most people never need it. Open it from **⌘P**,
  or turn its icon on in **Settings → Appearance → More → Icons**.
- **Settings → Appearance → Text size** and **Font**, and **Font weight** under **More**, set the text for the whole app.
  - **Font:** a bundled one (**Default** is Archivo, then **System**, **Inter** and **Atkinson Hyperlegible**), any font
    installed on your computer (listed under **Installed fonts**, each shown in itself), or **Custom…** to type a name.
    Nothing gets installed into Kothar. Code keeps its monospace font.
  - **Text size:** 12 to 20 px (13 px is the default), or **Custom…** for 9 to 32 px.
  - **Font weight:** **Light 300** to **Bold 700**, only the weights the font has. Bold text and headings stay as much
    heavier as before. If a new font lacks the weight you picked, the nearest one is used.
  - All three are kept in this window, like the theme.
- **Settings → Appearance → Chat width** is a slider from 480 to 960 px (560 px is the default, marked with a tick).
  The open chat resizes as you drag. ←/→ move 20 px, Shift+←/→ 80 px. **Reset**, or a double-click on the slider,
  goes back to 560. In a narrow window the chat still fills what room it has.

## The Home screen

Kothar opens on **Home**: the one place to ask something, catch up and answer. Under its message box come the cards that
stop an agent until you answer, from every space and every subagent: permission requests, questions, and bars an
extension shows while it waits for you (such as a plan to approve). Under them, **Replies** lists the spaces that
finished something you haven't seen. It shows in the main area, where a chat does. Reloading the window keeps you in the
chat you were in.

- Open it with the **Home** row, the first row at the top of the left sidebar (above Artifacts, Research and Notes), or
  **⌘1** (**Ctrl+1**). **⌘⇧I** (**Ctrl+Shift+E** on Windows and Linux, where Ctrl+Shift+I opens the developer tools)
  goes there and back. The row shows how many cards wait. With none waiting, a small dot means there are new replies, or
  an extension needs a download. It's there with or without a chat open, and it can't be hidden.
- Pick any space to leave it, or press **⌘⇧I** again to go back to the chat you were in, which is as you left it.
  While you're on the Home screen, a reply that finishes in that chat is new, as in any other space.
- **⌘⇧↩︎** (**Ctrl+Shift+Enter**) goes to the card waiting in the open chat, or opens the Home screen when the cards
  wait elsewhere. See [Permissions](/docs/permissions/).
- Cards are grouped by space, the one waiting longest first. Each is one short row: its space, one line of what it
  asks ("Approve: run npm test", "Asks: Which style?", "Plan ready: Tidy the shed"), and how long it has waited. One
  from a subagent starts with its name. **↑** and **↓** move between the rows and **Enter** opens one to its card: the
  agent's last line and the same buttons as in the chat. An answer in either place answers both. The one card that
  needs you opens by itself, unless you're busy with an answer under it. A plan's card also has **Approve**, beside
  **Show plan**, so you can approve it without opening the chat; to edit it, choose steps or cancel it, use **Show
  plan**.
- **Open chat**, under an open card, goes to the card in its chat.
- When several chats need you, or several finish, the one notification they share opens the Home screen. There's no
  notification for what you can already see here.
- At the top is a ball of dots with a bright dot for each space: it glows while the space works, has a ring when there's a
  new reply, and stands off the ball in amber when the space needs you. Point at a dot to see its name and its row; click it
  to open that row, or the space's chat if it has none. The line under the ball says the same in words.

### Start something new

- The message box at the top starts something in any space without leaving the Home screen. Once you have more than
  one space, **To** shows which it goes to: [**General**](#general), until you pick another, and again once you've sent. **New space…**, at the end of that list,
  makes one and keeps what you typed.
- Your message goes to that space's own chat, as if you had typed it there, with that space's AI, model and permissions.
  If the space is busy or waiting, a line under the box says so before you send, and what your message will do: wait its
  turn, join what the space is doing, or go in once you've answered the space's approval or question.
- Once sent, it shows under **Replies** as **Working…**, and that row becomes the answer. If you ask one space twice, its
  row shows the latest.
- Until General has its first message, a few questions to start with wait under the box, sent to General when you click
  one. When you're new, a line also names a few **community extensions** to try (Git, Notes, Research); click one to see
  it in the Marketplace. Nothing is downloaded until you install one.
- What you haven't sent is kept, apart from what you were typing in that space's chat. If the space is deleted
  before you send, Kothar asks you to choose another.
- It's for text. To send pictures or files, or use a command such as `/model`, open the space's chat.

### Replies

- Each space has one row with its latest answer, newest first. Open it to see what you asked, the start of the answer and
  a box to reply in. Your reply goes to that space's own chat, as if you had typed it there.
- An answer from the space the message box at the top is on has no box of its own: reply in that one, which then reads
  **Reply to** and the space's name.
- **Send** clears the row and opens the next one, so you can go through them all without leaving the Home screen. If
  Kothar can't take your reply, the row and your words stay. Offline, the row says **Waiting to send** until it goes.
  **Done** clears a row without replying, and **Open chat** (**Read the rest in chat** when there's more) goes to the
  full answer. Only opening a row doesn't clear it.
- A reply you started and didn't send is kept, and is in that space's message box too. To attach files, use **Open chat**.
- When a space asks another something, only the one you asked gets a row: the answer goes back
  to it. The other is listed if it needs you, or if you wrote to it in the same turn.
- A space isn't listed while it's still working or waiting, if you stopped it, or if you were watching when it finished.
  One that failed is listed, and says what went wrong.
  Subagents report to their space, so they have no row of their own.
- The start of the answer is taken from the chat as it is. Kothar doesn't ask a model for a summary, so it costs nothing.

## Chats never run out

A chat is an endless conversation. Each message starts a fresh engine session fed the chat's
[memory](/docs/memory/), so a chat never fills up and survives restarts. Quitting or crashing loses no work: queued
messages are saved and sent when Kothar starts again.

## Writing a message

- **↑** in an empty message box brings back the last message you sent in this chat, with its quotes as cards. Press
  it again for older ones. **↓**, with the cursor at the end, steps forward and then back to what the box had before.
  Edit a message you brought back and it's your draft: Enter sends it. With text in the box, the arrows only move
  the cursor.
- A very large paste (over 16,000 characters or 300 lines, such as a long log) is attached as a text file,
  **Pasted text.txt**, so the box stays quick to type in. The agent gets it like any attached file. Press **⌘Z**
  (**Ctrl+Z**) right after to put the text in the box instead, or remove the file with its **×**.
- **⌘S** (**Ctrl+S**) stashes your draft: its text and quotes are set aside and the box empties, so you can send
  something else first. **⌘S** in the empty box brings the newest one back, and so does **Stashed** beside the
  attach button. Each chat keeps its own stashes (up to 20) in this window, and attached files stay in the box. It's
  also in the command palette, and you can change its keys in **Settings → Shortcuts**.

## While a turn runs

- **Enter** steers your message into the running turn at its next step, on engines that support it. On other
  engines, while the turn is stopping, or while an extension holds the chat (such as the plan's Approve bar), it
  queues the message until the turn ends.
- **Send and Stop share one round button.** While a turn runs and the box is empty, it's **Stop**. Type something
  (or attach a file) and it turns into **Send**, which does the same as Enter; its hover hint says which. **Esc** in
  the message box stops the turn either way.
- **⌥Enter** queues it until the turn ends.
- Everything queued goes to the engine as one next turn, but each message keeps its own bubble. Editing one of them
  runs that turn again with the messages queued before it; the ones after it go, as with any edit.
- **⌘Enter** (**Ctrl+Enter** on Windows and Linux) interrupts the turn and sends your message. With nothing
  typed or queued it does nothing.
- Each waiting message has a **×**: a queued one can always be removed, and a steered one can be taken back until
  the engine reads it (Claude Code only; on Codex a steered message can't be taken back).
- **Stop** (or **Esc**) asks the engine to stop. While it stops, the button blinks **Stopping…**; click it again to
  force the stop.
- The shield chip beside the model picks the chat's permission profile: **Always ask**, **Read only**, **Allow
  within space**, **Allow all** or one of your own. **⌘⇧P** (**⌥⇧P** in Firefox, which keeps ⌘⇧P for a private window; **Alt+Shift+P** on Windows and Linux) switches between Always ask and Read only. See
  [From the message box](/docs/permissions/#from-the-message-box).

## Reading the chat

- When you send a message, it moves near the top and stays put while the reply arrives under it. Once the reply
  passes the bottom, a button jumps to the latest. Scroll yourself and the chat stops holding your message.
- Select text in the chat and press **⌘'** (**Ctrl+'** on Windows and Linux), or click **Quote**, to quote it. The
  quote shows as a card above the message box, which stays empty for your reply. Quote several passages and each gets
  its own card; the same passage isn't added twice. Click a card to jump to the message it came from, and remove it
  with its **×**, **Delete** on a focused card, or **Backspace** in an empty message box. Quotes are kept with your
  draft. The agent gets them as Markdown quotes before your text, and your sent message shows them as the same cards.
- **⌘⇧L** (**Ctrl+Shift+L**) moves the focus to the newest message, so Tab goes on from there.
- From a message, **↑** and **↓** move to the one before or after it, and **Home** and **End** go to the first and the
  last. The message box and other text fields keep their arrow keys.
- When a turn ends, its steps fold into a row that says what they did, such as **Edited 2 files, ran 3 commands ·
  2 failed**. Text the agent writes is never folded: when it writes between tool calls, each stretch of steps between
  its texts gets its own row, and a stretch of a single step stays as it is. Failed steps stay in view under the
  folded row; click the row to see every step.
- A reply that changed something gets one quiet line under it saying what, such as **3 files · 1 note · 1 rule
  changed +42 −7**. It stays when the steps fold, it's still there after a restart, and agents never see it. Click it
  to open the list:
  - A **file** shows lines added and removed. Click it to see its changes right there: the file before the reply
    against how it was when the reply ended, so a later edit doesn't change the record. **Open file** opens it in your
    editor. Files an agent's commands changed (a formatter, say) are listed too, in a git folder. Binary files and files
    over 1 MB show as changed, with no lines.
  - A **note** or **artifact** opens where it lives. A **rule** the agent noted keeps its **Undo**.
  - If the extension that made a change is off or not installed, its row still shows, faint, and says so.

  A reply that changed just one thing says it whole on the line, such as **Edited pager.ts +3 −2**, and opens straight
  to it. **↑** and **↓** move through the open list, and **Esc** folds it.
- Click a tool call's row to unfold it. The paths inside it are file links (see [In the chat](#in-the-chat)).
- A shell command in a reply has a **Run** button, which asks the agent to run it with its usual approvals. In the
  latest reply, you can tick its open tasks and click **Reply with N ticked**, or press **⌘↩︎** (**Ctrl+Enter**) on a
  task. For a moment afterwards, Run (or a line under the reply) says **Sent**, **Steered** or **Queued**,
  whichever happened.
- **⌘⇧K** (**Alt+Shift+K** on Windows and Linux) goes to the newest reply's first Run button or task. **Enter** runs,
  **Space** ticks and Tab goes on to the next one.
- Change any of these keys in **Settings → Shortcuts**, which **⌘/** (**Ctrl+/**) opens.

## Folders, files and what agents read

A space's **folders and files** open from the folder button at the top of the chat, next to its name. The button names
the space's first folder (**+2** if there are more), or says **Add a folder** in an empty space. Its panel holds:

1. The space's **folders**. Click a folder to see where agents edit it, its checkout, **Open in Terminal** and
   **Remove**. Under each folder, a quiet line names the instruction files agents read from it, such as **Agents also
   read AGENTS.md, CLAUDE.md**. Each name opens the file. Kothar reads a folder's own `AGENTS.md`, `CLAUDE.md`,
   `CLAUDE.local.md`, `GEMINI.md` and `.cursorrules`, in that order, then Cursor's rules in `.cursor/rules` that apply
   always, fresh for every message, so a repo set up for Claude Code, Gemini or Cursor works as it is. A file that's a
   link to, or a copy of, one above it is read once. Only the folder's top level counts. Edit them in the folder.
2. Its **files**. Text files are pasted in full; other files go by path.
3. **Add folder…** and **Add files…** (or a typed path in a browser tab). You can also drop folders and files on the
   button or the panel.
4. The **work folder** and the **install command** for subagents' own worktrees.

Everything here reaches every message; nothing is switched off for one chat. Changes apply from the next message.

A space has no instructions of its own: what you tell it, it remembers through its [memory](/docs/memory/) (its
**Learned** list keeps the rules every message gets). Your instructions for every chat are **About you**, in
**Settings → Agents**, along with any instruction files linked from another app by Import from your setup, such as
`~/.claude/CLAUDE.md`, each with **Unlink**. What agents may do is the shield chip's in the message box, the one place a
chat's permission profile is picked.

**Settings → Tools and context** shows what every message of a space starts with: Kothar's rules, the tools, About you,
the instruction files read from each folder, attached files and Learned. Token counts are hidden unless you turn on
**Show token counts** in **Settings → Appearance → More**; then each line shows roughly how many tokens it adds
(≈, about 4 characters a token), and a folder in the folders panel shows what its instruction files add.

You can also attach files to a message with the **+** in the message box, by pasting, or by dropping them on the chat. Each file can
be up to 200 MB; change that in **Settings → General → More → Largest attachment**, up to no limit at all. Each file shows
its size, and the composer warns when a file is over 20 MB or the files are over 75 MB together, since big files are
slow to send and use a lot of context if an agent reads them. With the limit above 500 MB, a file over 500 MB asks
before it's attached. Pictures over 20 MB reach the agent as a file path rather than as a picture.

## General

**General** is the space every install starts with, for questions and everyday tasks. It's a space like any other: add
folders to it, rename it, pin it or delete it (once you have another space). If you delete it, Kothar
doesn't make it again.

- Ask it, or any space, how Kothar works. The agent answers from a guide that ships with each version of Kothar, so it
  matches the app you have.
- Home's message box writes to it unless you pick another space.
- Other spaces can read it, as they can any space, while **Spaces can see each other** is on.
- **⌘1** opens Home, and **⌘2** to **⌘9** (**Ctrl** on Windows and Linux) go to your other spaces from the top of the
  sidebar down, as they're listed right now. General has no number, since Home's box writes to it. Pin a space to keep its number.

<a id="home"></a>

### If you had the Home chat

Kothar 0.6.3 and before had a special chat called Home. It's General now, or **Home chat** if you already had a space
called General.

- Its history, memory, files, permissions and subagents are as they were.
- If you had edited its role in Settings, what you wrote is in what it has [learned](/docs/memory/).
- It has folders and files of its own, a **⋯** menu and processes, as any space does.
- It sees your other spaces while **Spaces can see each other** is on, and can no longer stop them. Other spaces can now
  read it too.
- If you go back to 0.6.3, it's the Home chat again, with everything said since.

## In the chat

- A path to a file in the chat's folders is a link. With the Git extension on and the file in one of the chat's git
  folders, click (or Enter) opens the **Changes** pop-out at that line: its diff if the file changed, or the file
  itself, marked **No changes**, with **Open in editor**. Otherwise click opens it as **Settings → General → Open
  files with** says. ⌘-click (Ctrl-click on Windows and Linux) shows it in Finder; right-click lists the rest:
  Changes, your editor, Terminal, Finder and **Copy path**.
- A path to a file elsewhere on your Mac, such as Downloads, is a link too. Click (or Enter) shows it in Finder;
  ⌘-click or right-click → **Open…** asks before opening it in its app, since it's outside the chat's folders.
- **Open files with** has a row for each kind of file, and every row starts on your Mac's default app (so a PDF opens
  in Preview):
  - **Code and text**: the default app, an editor (it opens at the line), **Terminal** at the file's folder, or your
    own command.
  - **PDFs**, **Pictures** and **Everything else**: the default app, an app your Mac says can open that kind, or
    **Other app…** to choose any app.
  - **Add a file type** adds a row for one type, such as `.md` → Obsidian, which comes before every other row. Rename
    or remove it from its ⋯.
- Images an agent writes as `![caption](path)` show inline, from anywhere on your Mac. When the reply arrives,
  Kothar copies each picture into the space's own folder, so it keeps showing as it was then, even after the file is
  changed, moved or deleted, or the subagent copy it was in is cleaned up. Deleting the space deletes them. Pictures
  over 20 MB, or files that aren't really pictures, get a short note instead. A file that was already gone says
  **Image not found**.
- Replies render math with KaTeX, bundled so nothing loads from the web.
- A table, code block or formula wider than the chat scrolls sideways inside itself, and its edge fades while there's
  more to see. A code block with a line too long to fit has **Wrap lines** next to **Copy code**.
  These buttons show when you point at the block or Tab to them, and fade away while you select its text.

## Narrow windows

In a narrow window a sidebar opens over the chat. **⌘[** and **⌘]** (**Ctrl+[** and **Ctrl+]** on Windows and Linux)
open the left and right sidebars. **Esc** or the sidebar's close button closes it, and the focus goes back to where
you were.
