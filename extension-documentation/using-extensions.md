# Using extensions

Kothar has two kinds of extensions:

- **Core features** ship with Kothar as parts of it. They aren't listed under **Installed** in Settings: Plan,
  Memory, Skills, MCP servers and Browser each have a page of their own under **Features**, and Reconnect is a section
  of **Settings → Agents**. Their prompts are under **Settings → Agents → Advanced → Prompts**, or on their own page.
- **Community extensions** are written by other people. You install them from the Marketplace or from a folder, and
  manage each on its own page in Settings: they're listed by name under **Installed**, at the bottom of Settings'
  list, as Obsidian lists community plugins. A row is muted while its extension is off, and has a dot while an update
  waits. **Marketplace** comes first under Installed: its page has the Marketplace's switch and **Browse…** at the
  top, then the **Community extensions** switch that guards them all.

## Core features

Memory and Browser have a switch at the top of their page; the others are always on. A core feature switches on
or off without a restart. Chats pick up the change at their next message.

Every community extension gets a page of its own under **Installed** in Settings, as in Obsidian: click its row. Each
page starts with what the extension is (a community extension's
version and author, or for a part of Kothar just its **Learn more** link), its switch, and what it does through the extension API. A setup step installs something the extension needs, such as a browser; Kothar asks about it when you turn the extension on, and keeps a card in the Inbox while it's missing. Its page shows whether the extension is ready,
with an **Install** button when it isn't.

Kothar's core features today (Git, Notes, Bookmarks, Artifacts, Research, Inspector, Podcast, Second opinion and
Account switching used to come with Kothar too; they're community extensions now, installed from the Marketplace, and
some are still described below):

| Extension | On by default | What it does |
|---|---|---|
| Home | Always on | The main chat beside your spaces: your assistant, who sees every space and makes new ones, and Kothar's help. Asked how Kothar works, it reads a guide that ships with each version. An empty Home offers **How do I use Kothar?** and **What are spaces?** as starter questions, sent when clicked. |
| Memory | Yes | Every chat remembers its whole conversation, with older messages as summaries. Its **Learned** list (Memory tab) holds rules the agent notes, and every session gets it. Off, a fresh session sees only the latest messages that fit. |
| Browser | No | Agents browse in your own Chrome, with your logins, with no Chrome extension needed. Connect Chrome once in Settings → Browser, then it works in every space. See [Browser: your own Chrome](#browser-your-own-chrome). |
| Subagents | Yes | Leads can hand a task to a subagent chat, which reports back when it ends. |
| Processes | Always on | Agents can run dev servers and watchers that keep going between messages. Adds a Processes tab. They stop when Kothar quits; after a restart the tab lists them with **Run again**, and nothing starts on its own. |
| Plan | Always on | **Plan first** in the message box's mode menu, for coding sessions. While it's on, the chat is read only: Kothar's sandbox and permission answers refuse edits and commands that change anything, on every engine, and it plans on your Planning models if you've set some. The agent hands in a plan (goal, files, steps, risks, tests), shown in full in the chat with **Approve**, **Edit**, **Choose steps** and **Cancel** under it; the bar above the message box says **Plan ready**, with **Show plan**. Approve turns Plan first off and starts the work. The Plan tab keeps it short: one row with the plan's title (the first line of its goal), its status and a count such as **2 of 5 done**, plus **Approve** while it waits. Click the row to open the whole plan in a popup: the full goal, every step ticked off as the agent goes, files, risks, tests, and Edit, Choose steps and the ⋯ menu (Cancel, Clear). **Choose steps** (under the plan or in the Plan tab) approves only some steps: turn a step's switch off to send it back, add a note, and the agent does the approved ones, marks the rest skipped with your note, and says how it would change them. Its page in Settings (Settings → Plan) hides Plan first, and can stop requiring a tests step. |
| Reconnect | Always on | When a turn ends because the connection dropped or the engine's service was down, wait for it to come back and continue the turn. When a turn hits a usage limit and nothing takes it to another account, pause the chat and continue a minute after the limit resets. |
| Skills | Always on | Saved instructions for kinds of task, in the Agent Skills format (a folder with a SKILL.md), the same on every engine. Agents see a one-line list of the skills that are on and read one when a task fits. You see, write, edit, turn on or off and import them in the Marketplace's **Skills** tab: from a folder, a .zip or .skill file or a GitHub link. You can also **link** a folder, such as Claude Code's `~/.claude/skills`: its skills are used where they are, read again for each message, so changes made there reach agents with no import, on every engine. Kothar keeps no copy and never changes its files; **Make a Kothar copy** copies one to edit. A name in more than one place goes to your Kothar skill first, then linked folders in the order you linked them; the others show as **Shadowed**. Skills from GitHub start off, so you can read them first. The tab also lists any that agents can't use as **Invalid**, with why, to fix or delete. Its page in Settings only counts them, shows their folder and any linked folders, and has **Add skills…**. Type `/` at the start of a message to pick a skill that's on: the list filters as you type, ↑ and ↓ move, Enter or Tab picks it, and Esc closes it. On send, the skill's `SKILL.md` goes to the agent with your message, the same on every engine. `/` followed by anything else, such as `/usr/bin`, is sent as you typed it. |
| MCP servers | Always on | Connect MCP servers (GitHub, Linear, Notion, a filesystem server, …) to your chats, on every engine. Kothar connects to them itself and offers their tools as its own, so keys never reach an engine and every call is asked for and recorded. Pick from a catalog or add your own in the Marketplace's **MCP servers** tab; its page in Settings lists your servers; switch one off for a chat in its MCP tab. See [MCP servers](#mcp-servers). |

### Where Memory keeps its summaries, and cleaning up

Memory writes its summaries into each chat's own folder, beside the chat's log, in Kothar's main folder:

| Mode (Settings → Memory → Older messages) | File |
|---|---|
| Summary tree (the default) | `<main folder>/chats/<chat id>/summaries.jsonl` |
| Rolling summary | `<main folder>/chats/<chat id>/rolling.json` |

On a Mac the main folder is `~/Library/Application Support/Kothar/`. Memory's page in Settings shows the real path, with
a copy button and **Show in Finder**, and how much disk each mode's summaries take.

- **Switching modes deletes nothing.** Kothar summarizes every chat in the new mode right away, reusing what that mode
  had already written, so switching back and forth costs little.
- **Turning Memory off deletes nothing.** Chats then see only their latest messages. Turned on again, Memory carries on
  where it stopped.
- **Deleting a chat deletes its summaries** with it.
- **Delete summaries**, on Memory's page, deletes one mode's files from every chat, subagents' and Home's included. It
  works only for a mode that isn't in use, or for either while Memory is off, and asks first. Chat logs stay. If you
  switch back to that mode later, Kothar writes the summaries again with model calls on your own logins.

### Notes

Notes are yours, as in Obsidian: Markdown files you write and keep, each shared with every space, some or none. They open in a popup over the
chat, with **⌘⇧N** (Ctrl+Shift+N elsewhere; change it in **Settings → Shortcuts**) or **Notes** in the sidebar. Esc
closes it.

- **The popup** lists the notes on the left, the ones shared with this space and with all spaces, with a search box that searches names,
  descriptions and text. The open note is on the right in a live-preview editor: the Markdown is drawn as it reads, and
  its marks show only on the line you're editing. It saves as you type. Opening the popup from its icon or keys starts
  with an empty search, with the note you edited last beside the list. **Sort by** beside the search box orders the
  list by **Last edited**, **Created** or **Title**, and the arrow beside it flips the direction (hover it for the
  direction's name, such as **Newest first** or **A to Z**). At **All** it orders the folders by **Last activity**,
  **Name**, **Notes** or **Created**, with All spaces and this space always on top. While you search, the best matches
  lead, so it hides. Your choice is kept for every chat.
- **Links:** `[[Another note]]` links to a note by name (`[[Name|shown text]]` shows other text). Click it to open
  that note, or to make it if there's none yet; on the line you're editing, ⌘-click. A note for this space alone wins over
  one for all spaces of the same name. Under the editor, **Linked from** lists the notes that link to the open one.
- **Tags:** `#tag` anywhere in a note's text (not in code) tags it. The tags show as a row above the list, the six most
  used with **+N more** for the rest: click one, or a tag in the editor, to list only the notes that have it, and click
  it again to show them all.
- **New note** makes an `Untitled` note in this space (**New note for all spaces**, in **⋯**, for every space).
  The button beside a note's name says where it shows (**All spaces**, **This space**, **Shared with 3 spaces**,
  **Not shared**) and opens a switch per space, plus **All spaces**, to share it; **Done** closes the list.
  To rename a note, press F2 on it in the list or right-click it and choose **Rename**; in the open note, double-click
  its name, press F2 on it or choose **Rename** in its **⋯**. The name turns into a field in place (Enter saves, Esc
  cancels). **Add description…** (or **Edit description…**) in the **⋯** changes its one-line description. **Delete** deletes it at once and offers **Undo**, naming
  any notes that still link to it, until you do something else or close the popup.
- **Add to context** adds the open note to this space's files (its folders panel, from the folder button at the top of the chat), so the space's agents get it in full
  from their next message, as any context file. Remove it there as usual. Home has no context, so no such button.
- **Every note** is in `<main folder>/extensions/notes/<name>.md`, with a `spaces:` line in its front matter: none (or
  `spaces: all`) for every space, `spaces: [<space id>, …]` for some, `spaces: []` for none. Deleting a space keeps
  its notes; ones shared only with it are left **Not shared**. Home sees every note. Space notes from before sharing
  (in `<main folder>/chats/<space id>/notes/`) move into the one folder by themselves, shared with their space; the
  old folder stays as `notes (before sharing)`.
- **Agents** get nothing from your notes in their prompts unless you add one to context. When you ask ("put that in my notes", "what did I write
  about X"), they use `search_notes`, `list_notes`, `read_note`, `write_note` and `delete_note`. A note's file is named
  from its name, so names that differ only in punctuation (`C++ tests`, `C tests`) would share one: the second is
  refused rather than overwriting the first, and the popup refuses a rename to a name already taken. `delete_note`
  deletes only a note with exactly the name given (letter case aside), and when a note for all spaces and one for this space both have
  that name (one for all spaces, one for this space), the agent must say which.

Notes are plain files: you can also open the folder as an Obsidian vault, edit them in any editor, or add a `.md`
file. A file with no name in its `---` front matter is named after the file, or after its first heading when the file
name is a slug such as `supplier-call.md`. An open popup shows such changes within a couple
of seconds.

### Artifacts

A community extension, in [its own repo](https://github.com/billwang7599/kothar-artifacts): install it from the Marketplace
(see [Community extensions](#community-extensions)). It used to come with Kothar; installing it again picks up
everything it kept.

Notes are your documents; artifacts are what agents build for you to look at, use or keep: a page or small app, a React
component, an SVG, a Mermaid diagram, a Markdown document or a code file. Ask for one ("make me a chart of this", "mock
up the settings page") and the agent makes it with a tool instead of pasting it into its reply.

- **Beside the chat:** when an agent makes or updates an artifact, it opens in a panel beside the chat, and a card in
  the chat opens it again. It shows only this space's artifacts (a subagent's are its space's); **← This space** goes to
  their list, searchable.
- **The library:** **Artifacts** in the left sidebar, or **⌘⇧A** (Ctrl+Shift+A elsewhere; change it in **Settings →
  Shortcuts**), opens a popup over the chat on this space's artifacts, newest first; in Home,
  which keeps none, it opens on all spaces. The heading says which. **⋯** beside it picks **All spaces** or any one
  space; search finds one by title, description or type. Opened from its icon or keys, it always starts on this space's list.
  Click one to see it there, and **Open beside chat** moves it into the panel beside the chat you're in. **Sort by**
  beside the search box orders the list by **Last changed**, **Name** or **Created**, and at **All** the spaces by
  **Last activity**, **Name**, **Artifacts** or **Created** (this space always on top); the arrow beside it flips the
  direction. Your choice is kept for every chat.
- **One artifact:** **Preview** draws it, **Code** shows its source, **Changes** what its latest version changed.
  **Copy** and **Download** take it out. Its **⋯** has **Open in browser**, **Rename** and **Delete** (every version,
  after asking). Rename, a double-click on its title or F2 on it turns the title into a field in place; in the list,
  F2 or right-click → **Rename** does the same.
- **Versions:** an agent changing an artifact saves a new version and keeps the old ones. **‹ ›** step through them;
  hover the version for what changed and when. **Restore this version** saves an old one as the newest.
- **Errors:** when a page's script fails, a card above it says so in one line, with the stack trace folded under
  **Details**. **Fix** sends the error to the agent that made that version; **Dismiss** hides it.
- **Sandboxed:** an artifact's scripts run, but in a frame of its own. It can't reach Kothar, your token or your
  files, and it can't load anything from the internet. **Load files from the internet** lets this space's artifacts
  load scripts, styles, fonts, images and media from `https:` sites, such as a chart library from a CDN. It's at the
  bottom of the library's list while the library shows this space, and of this space's list beside the chat. Artifacts still
  can't fetch data or open WebSockets, but each site they load from sees the request, and a page's script could put
  data in the addresses it loads.
- **Open in browser** opens the file in your default browser, outside Kothar's sandbox, where it can reach the web as any
  local page can.
- **Files:** a space's artifacts are in `<main folder>/chats/<space id>/artifacts/<name>/`: `v1.html`, `v2.html`…
  (each type with its own extension) and `artifact.json` (title, type, description, versions). They go when the space
  is deleted. Home keeps none.
- **Agents** make one only when you ask for it ("make an artifact", "make me a page I can open"), and change one only
  when you ask them to. Otherwise they answer in the chat, and code for a coding task goes in files. **Make artifacts** on
  Artifacts' page in Settings (under Installed) switches this to **When useful**, where agents make one whenever you'd want something
  to look at, run or keep. Extensions that save into Artifacts for you, such as Research's reports, aren't affected.
  Agents use `create_artifact`, `update_artifact`, `list_artifacts` and `read_artifact`, which see only their own
  space's; a subagent shares its space's artifacts.

### Inspector

A community extension, in [its own repo](https://github.com/billwang7599/kothar-inspector): install it from the Marketplace
(see [Community extensions](#community-extensions)). It used to come with Kothar; installing it again picks up
everything it kept.

The Inspector shows what Kothar actually sends the engine, so nothing it adds is hidden from you.

- **What was sent:** under each of your messages, a folded **What was sent** row. Click it to see what went out with
  that message, in the chat itself; click again to fold it. It's drawn only when you open it, and a message older than
  the turns kept has no row.
- **Sections, in the order they were sent,** each labelled by who it's from: **Kothar core** (where agents may write,
  folder modes, checkouts), **Context** (your AGENTS.md files and files), each **extension** by name, the
  conversation so far (from Memory, or Kothar's own window), **You** (your message, noted if an extension rewrote it),
  every **tool** Kothar offers with its description, and **how the turn ran** (engine, model, account, sandbox, read only
  and which extension set it). Each shows a rough token count (about 4 characters a token), with a total and **Copy
  all**.
- **What it can't show:** the engine adds its own system prompt and its own tools on top (Claude Code's, Codex's, and so
  on), plus tool results and reminders as the turn goes. The last section, **Added by <engine>, not visible to
  Kothar**, says so. So does a section for each MCP server an extension starts (such as Browser's), whose tools the
  engine asks the server for itself.
- **Editing:** a section from an extension's prompt has an **Edit** link to that prompt on the extension's Settings
  page, under **Prompts**. Change it there; **Reset to default** brings back the extension's own. A prompt you edited
  shows **Edited**, and **Updated default** if the extension changed its default since. Tool descriptions are editable
  the same way. Kothar core's own text is shown but can't be edited, since it carries the safety rules (such as where
  agents may write). An extension's text it doesn't name as a prompt shows **(not editable)**. Every core
  feature names all of its hidden text as prompts, including what it sends models outside your turn (such as Memory's
  summarizer), so its page lists all of it.
- **Where it's kept:** in each chat's folder, so it goes when the chat is deleted. Each chat keeps its latest 30 turns
  (**Turns to keep** on Inspector's page in Settings, under Installed), and text that repeats from turn to turn, such as the instructions, is stored
  once.
- **Activity:** the **Activity** tab lists what Kothar and its extensions did on their own, outside the agent's tool
  calls, newest first, each labelled with who did it and when:
  - **Model calls** outside your turn, such as Memory's summaries and Research's planner, reviewer and writer: the
    model, what it was sent and its reply (folded; open a card to read it).
  - **Permission answers**, allowed or denied, and **which rule decided**: a switch (such as Read anywhere without
    asking), a folder mode, the sandbox, a read-only turn, an extension's policy, or you.
  - **How extensions changed a turn**: made it read only (with the reason the agent is told), ran it on another model
    list, a composer mode that was on, or rewrote your message (before and after).
  - **Subagents and tools**: chats an extension started (such as Research's quiet subagents), messages it sent them,
    and tools it called.
  - **Carrying on**: Reconnect and Usage limits carrying a turn on (with what was sent), account switches, and
    Browser launches and hand-offs.

  **This chat**, **Whole space** (with its subagents, labelled with where each happened) and **Not tied to a chat** (model
  calls and account switches no chat asked for) pick what's listed; the kind buttons filter it. It's kept the same way
  as what was sent: in the chat's folder, for the same number of turns, each long text stored once. The tab draws only
  while it's open.
- **What Activity can't show yet:** engine restarts, and what an engine does inside its own session (its own
  sub-agents, retries and tools), which Kothar sees only as the tool calls the engine reports.
- **Off:** nothing is recorded while the Inspector is off, and Kothar doesn't build the record at all, so turns sent
  then can't be looked at later. Turn it back on to record from the next message.

### Research

A community extension, in [its own repo](https://github.com/billwang7599/kothar-deep-research): install it from the Marketplace
(see [Community extensions](#community-extensions)). It used to come with Kothar; installing it again picks up
everything it kept.

Research answers a question from many web sources and writes a report with numbered citations.

- **Starting one:** turn on the **Research** chip beside Attach in a chat's composer. It's off in each chat until you
  turn it on, and stays on until you turn it off: each message you send then goes to research (a plain "thanks" is just
  answered). Or open **Research** (left sidebar, or **⌘⇧D**), click **New research** and type a question, or ask the
  agent to research something in depth; agents have a `deep_research` tool.
- **The plan:** first it drafts 3 to 8 sub-questions and the kinds of sources to check, and waits: **Start**, **Edit**
  (change the sub-questions in its card in the chat) or **Cancel**. Nothing is searched until you start. Turn off **Ask
  before starting research** on Research's page in Settings (under **Installed**) to skip this.
- **The research:** each sub-question goes to a subagent, listed under the space while it runs, on your **Searching**
  models (Settings → Engines → Models, a list Research adds) unless you pick another list. Planning models are used only
  while Plan is on, since that list is Plan's. Subagents use web search and fetch first, and a browser only
  when a page needs one. Each returns findings: a claim, the exact quote that supports it, and the page. Kothar then
  fetches each page itself and keeps a finding only if the quote is on it. A review step then looks for gaps and
  contradictions and runs one or two more rounds (Standard and Thorough).
- **The report:** an executive summary, sections, notes where sources disagree, a confidence and open questions
  section, and a numbered source list with each page's title, link and the date it was read. Every statement cites a
  kept finding; anything the writer says without one is left out, and the report says how much was. It's saved as an
  artifact if Artifacts is on, else as a note if Notes is on, else as a file in the space's folder, and a card in the chat
  opens it.
- **Research** in the left sidebar, or **⌘⇧D** (Ctrl+Shift+D elsewhere), opens a popup over the chat on this space's
  research, newest first, with each one's status and date; **All spaces** lists every space's and Home's, and Home
  always shows them all. Click a finished one to read its report beside the list, and **Beside chat** keeps it open
  next to the chat while you go on. A running, failed or stopped one opens its chat at its card. Opened from its icon
  or keys, it always starts on this space's list; a report you open again comes back where you were reading. Hover a row for its whole question. In a narrow window the popup shows the list, then the report with
  **‹** and the list's name (**‹ All research**) above it to go back. **Sort by** beside the search box orders a
  space's research by **Started** or **Question**, and at **All** the spaces by **Last activity**, **Name**, **Runs**
  or **Created** (this space always on top, spaces with no research last); the arrow beside it flips the direction.
  Your choice is kept for every chat.
- **New research** says which chat it runs in, where its card shows. Each one starts at the depth set in its settings
  (**Default in Settings**), as the chip and the agent's tool do; pick another for this one beside it.
- **Its card** in the chat follows a run: the plan, then its phase ("Researching 2 of 5"), sources read and time so far.
  **Stop** ends one early, and you still get a report from what was found, marked partial. A finished one's **Open
  report** opens it beside the chat; **⋯** shows the evidence (every finding, kept or dropped, with its quote) or
  deletes it. A failed or stopped one has **Run again**, which researches the same question at the same depth with a
  card of its own (its row in Research has it too); when the error names a place in Settings, a link opens it.
- **Limits:** depth sets how far it goes: Quick (about 3 sub-questions, up to 4 subagents and 12 sources), Standard (4 to 6,
  10 and 30, one follow-up round) and Thorough (6 to 8, 20 and 60, two). **Subagents per research** and **Sources per
  research** in its settings lower those limits for every depth (left empty, each depth keeps its own; a number above a
  depth's limit changes nothing for it). Reaching a cap ends the research with a partial report.
- **Files:** each run's plan, findings and sources are in `<main folder>/extensions/deep-research/runs/<space id>/`, so
  you can check where a claim came from later. They go when the space is deleted.
- **What it can't check:** some sites refuse plain page fetches, and their findings are dropped. PDFs aren't read.

### When the connection drops

Engines retry short drops on their own. When a drop lasts longer, the turn ends with an error, and Reconnect takes over:

- The chat shows **waiting**, with a bar above the composer that says when it checks again and when it gives up, such
  as "Offline. Checking again in 40 s (gives up at 6:30 PM)". A subagent's bar shows in its space too, and the subagent
  doesn't report to its lead yet.
- Kothar checks whether the engine's API answers after 5 seconds, then twice as long each time, up to every 5 minutes.
  Once it answers, the chat continues the turn where it stopped, with its memory.
- An overloaded or unavailable service (errors like 529 or 503) waits the same way, without the network check.
- **Try now** checks at once. **Don't continue**, **Stop** or sending a message ends the wait; your message then runs
  as usual.
- After the longest wait (Settings → Agents → Reconnect, 2 hours by default), or 5 continuations of one message,
  Kothar stops trying and the turn ends with its error, and you get a notification saying so.

A Stop, a usage limit or any other error ends the turn as before.

### MCP servers

The Marketplace's **MCP servers** tab (**Open MCP servers** in **⌘P** or in **Settings → MCP servers**; it opens whether or not the
Marketplace is on) lists a catalog of popular servers: GitHub, Linear, Notion, Sentry, Atlassian, Figma, Stripe,
Supabase, Vercel, Cloudflare Docs, Context7, Exa, Playwright, Filesystem, Fetch, Memory and Brave Search. Pick one
and **Add**. **Add your own server** takes a command to run on your Mac or the address of a remote server (Streamable
HTTP, or SSE for an address ending in `/sse`). **Settings → MCP servers** lists the servers you have,
with their status, and opens each one's card.

- **Kothar is the only MCP client.** Kothar starts or reaches each server itself, and offers its tools to the chat's
  agent through Kothar's own MCP server, named `<server>__<tool>` (such as `github__create_issue`). Claude Code,
  Codex and OpenCode all get them the same way, and none of them is handed the server or its keys.
- **Off until you turn it on.** A server runs nothing until you switch it on: **Add** says so beside it. A server that runs on your Mac shows the
  exact command and who publishes it (**official**, or **community** for one its maker didn't publish) and asks before
  it's turned on.
- **Keys** (API keys and tokens) are kept in `extensions/mcp/secrets.json` in Kothar's main folder, readable by you only. They're
  never written to settings, never shown in full (only their last four characters) and never put in the Activity or the
  Inspector: anything that holds one shows `[secret]`. If that file or the list of servers is ever damaged, Kothar keeps
  it beside the new one, readable by you only, and tells you where.
- **Signing in.** A remote server that uses sign-in (Notion, Sentry, Figma and Vercel, or Linear, Atlassian, Stripe and
  Supabase when you pick **Sign in** over a token) has a **Sign in** button on its card. Your browser opens the server's
  own sign-in page, and Kothar waits on `127.0.0.1` for the answer, once, for up to 5 minutes. It follows the MCP
  authorization spec: it finds the sign-in server from the MCP server's own answer, registers itself as an app, and
  uses PKCE, a resource indicator and a state check. The sign-in is kept with your keys in `secrets.json` and refreshed
  before it expires. If the server refuses a refresh, the card says **Needs sign-in**. **Sign out** forgets it. A server
  that doesn't let other apps register (as GitHub's and Slack's don't) says so: use a token for it instead.
- **Permissions.** Each call to a server's tool shows Kothar's permission card in the chat. A server's **Ask before
  calls** picker (**Every call**, **All but read-only**, **Never**) can let its read-only tools run without asking, or
  all its tools; the Activity records which rule answered. A read-only
  turn (Plan) refuses tools that aren't marked read-only.
- **Where it's on.** Each server's **Spaces** picker puts it in all spaces, or in the chosen spaces listed under it. A
  chat's **MCP** tab turns one off for that chat alone, and a failing server there says what failed, with **Fix in
  Settings**. Changes count from the chat's next message, since the engine lists tools once per
  message; a tool switched off is refused at once.
- **Running.** A server starts the first time it's needed and stops after it's been idle a while (10 minutes; change it
  on the page). If it crashes, the next call starts it again after a short pause; after 5 crashes in a row it stays
  stopped until you press **Restart**. **Test connection** starts it, lists its tools and stops it; what it found
  shows in the server's card, by the button.
- **Activity.** The Inspector's Activity lists each server start, stop, crash and failure, and each tool call with its
  server, input, result and time, and each sign-in started, finished, failed, refreshed or signed out (never a token).
- **Many tools cost tokens.** Every tool's description is sent with every message. Past 60 tools across your servers,
  the page warns you; switch off what a space doesn't need.
- **A remote catalog.** **Catalog address**, under the page's **Advanced**, adds a list in the same JSON format as
  Kothar's own, read from an https address.

### Browser: your own Chrome

Part of Kothar, off until you turn it on in Settings → Browser and connect Chrome once; then it works in
every space, with nothing to set up per space. If you installed it from the Marketplace while it was a community
extension, Kothar's own takes over with everything it kept, and Chrome keeps the extension you loaded.

Agents browse in the Chrome you use every day, with your logins, Google included. Kothar runs no browser of its own
and copies no profile, and by default needs no Chrome extension (Chrome 144 or later):

1. Click **Connect Chrome** in Settings → Browser. Kothar opens `chrome://inspect/#remote-debugging`.
2. Turn on **Allow remote debugging** there, then click **Allow** when Chrome asks. The page turns **Connected**.

Kothar holds one connection, so Chrome asks **Allow?** once each time it starts, and shows its own bar while Kothar is
connected. Kothar connects only when you click Connect Chrome or an agent needs Chrome, never in the background. Until
it's connected, an agent's browser calls fail at once and say so, and the agent asks you instead.

Agents' tabs open in a **Kothar** window of their own. Each tab belongs to the space that opened it: agents open,
read, click, type and close only their own space's tabs, and Kothar refuses calls that read every cookie, change
permissions or close Chrome. Drag a tab to another window to take it back. Popups from an agent's tab, such as a
sign-in, are its space's too.

**The Kothar Chrome extension** is the other way in (**Use the Kothar extension instead** in Settings → Browser). It
puts agents' tabs in one blue **Kothar** tab group in the window you used last, and Chrome stops asking **Allow?**.
Click **Open extensions page** in Settings → Browser, turn on **Developer mode** there and drag in the folder **Show
in Finder** shows (or click **Load unpacked** and pick it). The extension pairs with Kothar by itself; on Windows, or if it doesn't connect, open **Pair by hand** and paste
the code into the extension. It talks only to Kothar on `127.0.0.1` and must present the pairing code, so web pages
can't connect. A Chrome that paired the extension before keeps using it.

**When you're needed.** An agent calls `ask_user_in_browser` (sign in, CAPTCHA, payment) or `show_browser` (look at
this). Its own tab comes to the front in your Chrome, and the chat shows **Show tab** and **Done** (with a notification
if you're away from Kothar). Sign in there yourself, as you always would; agents never ask for passwords or codes.
Click **Done** and the agent carries on, signed in. One chat at a time per space asks you; the next waits its turn.
**Show browser**, in the command palette (⌘K), brings the space's group forward at any time.

**What agents get.** Eleven tools of Kothar's own, about 5,600 characters (roughly 1,600 tokens) in each session that
has the browser: `browser_open` (a URL, or back, forward, reload), `browser_snapshot` (the page as short lines with
refs such as `e12`, in parts of about 12,000 characters, or only what changed; or less of it: one element by ref or
CSS selector, only what's on screen, or only what can be acted on), `browser_find` (the lines that hold some text,
with their refs), `browser_act` (click, hover, check, select, type, drag, upload, press a key, scroll the page or a
box, or wait until some text or an element shows or goes, or the network is quiet; by ref or CSS selector, and several
of these as `steps` in one call, which stops at the first that fails and says once what changed), `browser_type`,
`browser_eval` (JavaScript run in the agent's own tab, its result as JSON),
`browser_tabs`, `browser_screenshot`, `browser_console` (the tab's console since its page loaded),
`browser_network` (its requests, or one in full with its response body), and `browser_cdp`, which sends a raw Chrome
DevTools Protocol command to the agent's own tab for what the others can't do. The console and requests are recorded
only from the first time an agent asks on a tab, the newest 200 of each, in memory. Each chat in a space keeps its
own tab. Every call is listed in the chat's Activity, and **Ask before each browser action** asks before each one.

`browser_cdp` reaches only the agent's own tab and its frames. Kothar refuses, whatever you say: reading or changing
cookies (they hold your logins), clearing a site's data, site permissions, closing or crashing the browser, other tabs
and browser contexts (the whole `Target` domain), anything about the computer (`SystemInfo`) and downloads to a folder
of the agent's choosing. Reading the page and acting on it as you could (DOM, script in the page, input, navigation,
screenshots, its own network traffic) runs without asking. Anything else, such as intercepting requests or ignoring
certificate errors, asks you with a card showing the command. Uploading a file always asks.

## Community extensions

### Turn community extensions on

Community extensions have a master switch, and it starts **off**. While it's off, no community extension runs, whatever
its own switch says.

1. Open **Settings → Marketplace**.
2. Turn on the **Community extensions** switch.
3. Kothar shows what that means. Read it, then confirm.

You can still browse and install extensions while the switch is off. They just won't run.

### Find and install an extension

The **Marketplace** opens in its own window. To open it:

- Press **⌘⇧X** (**Alt+Shift+X** on Windows and Linux). Change it in **Settings → Shortcuts**.
- Or type "marketplace", "extensions" or "themes" in **⌘O** search and press Enter.
- Or click **Browse…** at the top of **Settings → Marketplace**, or in **Settings → Appearance**.

It opens on the category you picked last (the first time, **Extensions**). **Open Skills** and **Open MCP servers** in
**⌘P** open it on those tabs.

With the Marketplace's switch off, Skills and MCP servers still open, in a window called **Skills and MCP servers**: Kothar's
skills and servers and your own, with **Add skill** and **Add server**. The Marketplace's own listings, extensions and
themes wait until you turn it on.

The row at the top holds the categories, a search box and **Sort by**. It's split into categories: **Extensions**,
**MCP servers**, **Themes** and **Skills**; there's no "All". The **⋯** in its title bar picks what's shown
(**Show everything**, **Show installed** or **Show updates**) and how the list looks (**List view**, **Grid view** or
**Compact view**).
While something has an update, a link beside the search (such as "2 updates") lists just those.
Search always looks through every category: the results are grouped under each category's name, and each tab shows how
many it matched. Picking a tab clears the search. The Marketplace lists only community extensions: what comes with
Kothar (Home, Skills, Plan, Memory, MCP server support, Processes, Sign in again, Usage limits) is never listed. Pick an entry in the list to see its details on the right: its versions, its release
notes, and for an extension, the list of what it uses.

- **MCP servers** come from the MCP servers extension's catalog and the Marketplace's own listings. This is where you add them, with their card:
  its key or sign-in, **Turn on** and **Test connection**. See [MCP servers](#mcp-servers).
- **Skills** are your skills library, from the Skills extension, then a small catalog of well-known skills that
  Kothar ships (PDF, Word, spreadsheets, slides, web app testing, debugging and others, each from its author's GitHub
  repo, pinned to a commit Kothar checked, under a licence anyone may use), plus any the Marketplace's catalog lists.
  A listed skill shows its `SKILL.md`, licence and source before you install it, since agents read that text as
  written. Once installed it starts on. Nothing is downloaded until you open a skill or install it.
- While the MCP servers or Skills extension is off, its tab says so and has a button to turn it on.

Click **Install**. For an extension, Kothar first shows what the extension says it uses, such as "Runs programs on your
computer" or "Reads your chats". If you confirm, it downloads the extension from its author's latest GitHub release.

**An extension always arrives turned off.** Installing never runs any of its code.

### Turn an extension on

1. In the Marketplace, pick the extension and click **Turn on…**. Or, in Settings, click its row under **Installed**
   and flip its switch.
2. Kothar shows where the extension comes from and what it says it uses. If **Community extensions** is off, the same
   confirm says so and turns it on too. Confirm.

It starts at once, and turning it off stops it at once. Your chats keep running. Only a few cases still need a restart:

- An extension with a chat of its own starts, and updates, when Kothar restarts.
- One that didn't stop cleanly when it was turned off or updated may have left something running, so it starts again only
  after a restart.

Its row then says so, such as **Starts when Kothar restarts**, beside a **Restart** button. If chats are running, Kothar
asks before restarting, since a restart stops them. Run from source (`npm run dev`), **Restart** restarts the core in
place and the window reconnects.

If an extension fails to load, its row says why.
One that never finishes starting freezes Kothar. Force-quit it and open it again: Kothar leaves that extension off and says
so, and you can turn it on again to try once more.

### Update an extension

Kothar never updates an extension by itself. When an author publishes a new release, the Marketplace shows **Update** on
that entry, and **Show updates** in the **⋯** counts it. **Settings → Marketplace** lists every extension and theme with a
newer version under **Updates**, each with **Update**, and **Update all** when there are two or more.

That page shows what the last check found, and when. Opening it contacts nothing: Kothar checks only when you click
**Check now** or open the Marketplace.

Before you update, click **See changes**. It opens GitHub's comparison between the release you have and the latest
one, so you can read what changed. Updates aren't reviewed by anyone.

Every update asks first. The confirmation shows the versions, a link to the changes on GitHub, and anything the extension
now also asks for (such as running programs), marked as new. **Update all** asks once, listing each item. If one fails, the
rest still update, and its row says why.

- **An extension that was on stays on**, if what arrives is exactly the version and code you were shown, from the same
  repo, and it asks for nothing beyond what you had approved or saw as new. Kothar checks this against the files it
  installed.
- **Otherwise it turns off** until you turn it on again. The popup then names what changed.
- **One that was off stays off.**

The new version starts without a restart if the extension allows it, and the confirmation says which way it goes. While
the extension is in the middle of something, such as an agent using it, a question to you or text you're typing in it, its
row says what the update waits for (**Running 1.0.0. Updates to 1.1.0 when you finish typing in it**), and the old version keeps
working. **Restart** is there if you'd rather not wait. If the new version can't start, Kothar goes back to the old one,
with its settings and your approval as they were, and tells you why.

One that uses the network, files or programs and doesn't say it can be updated this way waits for a restart, and says
so, once for all of them, beside **Restart**. Each update without a restart keeps a little memory (up to a few MB) until
Kothar restarts.

Files changed any other way, such as `main.mjs` edited on disk, don't run either: at the next start Kothar turns the
extension off and says why on its row. Reinstalling a local extension with the same files keeps it on.

Kothar keeps this record as plain files in its main folder:

- `community/approvals.json`: for each extension you turned on, the version, what it uses and the sha256 of its
  `manifest.json` and `main.mjs`.
- `community/history.jsonl`: every install, update, approval, held start and uninstall, one line each, with versions
  and hashes.

Extensions that were already on when Kothar started keeping approvals are approved as they were, once, and marked
`carriedOver`. That includes ones whose own switch was on while **Community extensions** was off.

If `approvals.json` is damaged, Kothar keeps it beside the new one as `approvals.json.damaged-…` and turns off the
extensions it can't vouch for, until you turn each on again.

### Install from a folder

**Install from folder…**, under **⋯** in the Marketplace window's header, copies an extension or a theme from a folder on your computer,
without publishing anything. It's how you try your own extension before you share it.

- **An extension:** a folder with `manifest.json` and a built `main.mjs`.
- **Themes:** a folder with `<id>.json` theme files, in the folder itself or in a `themes/` folder inside it.

Things installed this way are marked **Local**, and the Marketplace never offers to update them. After you change
your extension, build it again and press **Reinstall** to copy it again, then turn it on again.

### Uninstall

Click **Uninstall…** on the extension's page in Settings (its row under **Installed**), or on its entry in the Marketplace. Kothar
deletes the extension's code and nothing else: what you made with it stays, in `extensions/<id>/` in Kothar's main folder and in
each space's own folder, and so do its settings. Install it again to use them.

## The risks

A community extension is code, and it runs inside Kothar with your permissions.

- **Kothar holds an extension to its list.** Every extension lists what it uses. Kothar shows that list before you
  install it, and won't start an extension that uses more than it listed through the extension API.
- **It lists Node's own APIs too.** An extension that reaches the internet, reads or writes your files, or runs
  programs with Node's own APIs must list **Reaches the internet**, **Reads or writes your files** or **Runs programs on
  your computer**. Kothar reads `main.mjs` before starting it and won't start one that uses an unlisted API in plain
  sight.
- **But Kothar can't sandbox it.** The check above catches mistakes, not someone hiding what their code does: an
  extension still runs inside Kothar, and could read your files, read your settings or reach the network without
  listing anything.
- **Review is one-time.** A person reviews an extension when it first joins the Marketplace. Later updates reach you
  without another review.
- **An update can change what an extension does.** Read **See changes** before you update. Kothar runs
  only the version you confirmed, and holds it to what you were shown it asks for.

Turn on only extensions you trust. Themes are different: they're colour files, checked before they install, so they
can't run code. See [Themes](themes.md).
