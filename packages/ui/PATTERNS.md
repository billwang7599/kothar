# App patterns

How the app's views are put together and how they behave. The look (tokens, type, motion) and the taste and
principles behind both are in [DESIGN.md](DESIGN.md). Each pattern says what to do, what not to do, and which shared
piece draws it. Extensions get the same patterns through `@kothar/extension-api`, so a core view and an extension's
look alike.

Rules marked **Proposed** change how something works today and wait for the maintainer's yes before any PR builds on them.

## Spacing and density

The spacing scale, padding per container, and when to be calm or dense are in
[DESIGN.md → Whitespace](DESIGN.md#whitespace). In short: a 4 px grid (2 and 6 only inside a control), 16 inside a
pane, 20 between sections, 12 at most inside one.

- One list row is 28 px tall with one line (`h-28` in sidebar-nav.tsx); a row with a subtitle grows, never shrinks
  its text.
- Prefer space to lines. A hairline separates sections only when space alone doesn't (side panel tabs, Settings
  cards).
- Don't: pack a second toolbar row under the first, or stack two muted lines of explanation under a heading.

## Popups

Artifacts, Research, Notes, Memory, Marketplace and Settings are popups. Home isn't: it's a
[view of the main area](#the-inbox-is-a-view). Extension popups use
`PopupFrame` (extension-popups.tsx); the core's own popups match it. They share one layout:

```
┌ Title ──────────────────────────────────── [⤢] [×] ┐   header: the popup's name, Maximise, Close. Nothing else.
│ [Search…        ] [+]  │ Item name                  │   list head: search, then the one "new" action as an icon
│ Sort by Name ▾  ↓      │ quiet meta · line          │   detail head: the item's name and one line of meta,
│ ▸ Item                 │ [Primary ↵]  [Actions ⌘K]  │   then one primary action and the Actions button
│   Item                 │ content                    │
└────────────────────────┴────────────────────────────┘
```

- **Header:** the popup's name only. Refresh, view modes and filters belong to the list or to Actions, not the header.
- **Left list:** search on top, then `SortControl` (extension-sort.tsx), then the rows. The "new" action is one icon
  button beside the search (`+`, named in its `Hint`), not a filled button above it. Settings that apply to the whole
  list (Artifacts' "Load files from the internet") go in the popup's Actions, not under the rows.
- **Scope:** the list shows the current space. To see everything, pick the scope above the search (`This space ▾ /
  All spaces`), one control rather than a back arrow, a breadcrumb and a "This space" pill. In All spaces, spaces
  with nothing in them are left out.
- **Detail head:** the item's name as the title (a short title, never the raw prompt in display type), one line of
  quiet meta (where · when · size), one primary action, and the **Actions ⌘K** button for the rest (Copy, Download,
  Evidence, Copy path, Reveal in Finder, Delete), at the top, not along the bottom edge (Apple advises against
  controls at a window's bottom). Where it was saved is in Actions → Copy path, not a "Saved as /Users/…" line.
- **Empty popup:** a sentence and the one action that fills it ([Empty states](#empty-states)), centred in the
  detail area, not in a popup-sized void.
- **Esc closes the popup**, from any depth. A popup that drills down (Memory's history, a folder path) goes up a level
  with its ← button, Backspace or ⌘↑, never Esc.
- **A way into a popup looks like a control:** a button (Memory's **Browse history**), not only rows that read as a
  legend.
- Don't: give a popup two filled buttons, put the same name in the header and the list head, or open on an empty
  detail when the list has items (open the first one).

### Home is a view

Home (`InboxView`, inbox-view.tsx; the code calls it the Inbox) shows in the main area in the chat's place, since catching up
with the spaces is as much the app's work as talking to one. It's where the window opens, and the only such view so far.
It has what a chat has and nothing of a popup:

- **A header bar like a chat's:** the sidebar's toggle (a phone's list button) and its name. No ×, no Maximise, no right
  sidebar and no toggle for one: those are a chat's.
- **The chat's column width**, in one scroller of the main area's height. The sphere and its line come first, then the
  message box, then the rows; all of it scrolls. With nothing waiting, the sphere is large and the box sits about the
  middle, and the line over it says "Nothing needs you."; nothing under it says so again.
- **One current row in the sidebar.** While it shows, its row is the open one (`aria-current="page"`, the open row's look)
  and no space's is.
- **The chat behind it isn't in view.** What asks "is the user looking at this chat?" goes by `viewed` in main.tsx (unread,
  notifications, keys, commands), never by the selected chat.
- **Leaving it:** any space, or its own shortcut again for the chat behind it, which is as it was left. Esc doesn't: this
  is where the app starts, so there's nothing to go back to. In a field it steps out to its row, with the text kept.
  Popups open over it and close back to it.
- **A launch opens it, a reload comes back to the chat** the user was in (`inbox-shown.ts`).
- **No notification for what its list already shows** while the user has it in view: the window in front, no dialog over
  it. A subagent's failure still tells, as it has no row.

### Home's message box

`InboxCompose` (inbox-compose.tsx) sits over the rows, under the sphere's line, to start something in any space without
leaving. It's made of the composer's own parts (`BOX`, `BOX_TEXT`, `BOX_ROW`, `SendOrStop`) and the chip `Select`.

- **It always names its space:** "Message Storefront" as placeholder and label, and "To", then the picker, from the second
  space on: with one there's nothing to pick. It never shrinks
  to one line as a chat's does by touch. The picker has the spaces in the sidebar's order, then **New space…**; two
  of one name add their folder, or the day they were made. No subagents.
- **The space doesn't change by itself.** The box starts on General (`defaultSpace`: by its id, else the first space
  in the sidebar), and is back there after each send. From the first letter or a pick it holds that one until the message
  goes. If it's deleted meanwhile, the picker reads "Choose
  a space", a line says why, and nothing can be sent until the user picks (Enter goes to the picker).
- **One line under it, in room that's always there**, so nothing moves: why a message can't go (with **Open chat** when
  it's the chat that can), or, offline, that it goes later, until the next letter; otherwise, while the space
  isn't idle, what it's doing and what sending does then (`whileBusy`, inbox-busy.ts): "Storefront is busy. This waits its
  turn.", or "Storefront is working. It will read this next." for one that takes a message mid-turn. Stopped at an
  approval or a question it isn't working: "Answer Storefront below first. It reads this after." What a
  message ends, it says so: a plan takes it as the answer, and a pause for a usage limit ends. It's cut
  before it would need more room (two lines in a narrow column).
- **With no AI that can run**, that line says "Connect an AI to start." with **Set up**, which opens Pick your AI, before
  anything is typed (one that's on is named: "Claude Code isn't signed in."). Send there, in a reply or on a starter opens
  it too, the text kept. It takes the place of a "Sent to" that's only said aloud. A chat with no engine on has the same words and button in its box's place (`needsAi`,
  engine-state.tsx).
- **It sends what the space's own box would send**, and a running space queues it. What only works in a chat stays in the
  box, saying so with **Open chat**: Kothar's own commands (`/model`), and pictures or files when one is pasted or dropped.
  A [reply's box](#sort-filter-and-search) refuses what this one does, by the same check (`useCannotSend`, inbox-send.ts):
  those commands (`/plan` sent as text would let the agent edit), an engine that's off, gone or signed out, and no
  connection to Kothar. Its row stays open with the words in it, and one muted line under them says why.
- **It replies too:** while the answer open under it is from the space it's on, it reads "Reply to General" and that row
  has no box of its own, only **Open chat** and **Done** (`answers`). It then stays pinned to Home's top as the answer
  scrolls. What's sent turns the row into "Working…". The row keeps its own box while that holds words or the cursor, so
  nothing typed is ever hidden. Over another space's answer it stays as it is: each box names its space.
- **Nothing opens or moves under someone writing.** While the box holds words, a reply that comes in stays a closed row,
  and the sphere keeps its size. Nor over what someone reads: a reply opens by itself only while no row is open, neither the
  keys nor the pointer are on another row, and the rows aren't scrolled (`readsElsewhere`, inbox-place.ts). A row that
  comes in over the open one moves the scroll by its height, so the open one stays where it is (`HeldPlace`); with unsent
  words in the box, the box is what stays.
- **What needs the user opens over an answer:** the one card that comes to need them opens by itself, its command and
  **Approve** in view, and an answer that had opened by itself folds for it. Not one the user opened, has words for, or
  has the keys or pointer on, nor once scrolled: then the card is a row over it. It never takes focus.
- **Focus:** at launch, and once setup is done, the box: they can just type. Opened later, Home's first row, so what
  needs the user comes first; with no rows, the box. With another space's reply open, either way, that reply's own box
  (`startsInReply`): an answer typed at once went to General. Not when the message box holds words or has a space picked.
  Once the user is in it or typing, focus stays, and another space's reply that comes in then stays a closed row. Never the box by touch: no keyboard comes up unasked. ↑ from the
  first row goes to the box, ↓ from the end of its text goes back, and so does Esc.
- **With no spaces** the picker is a **New space…** button, and Enter opens the same dialog. The space made there is what the
  box is set to, with the text kept and the user still on Home.

## List rows

One row component everywhere: `ROW_SELECTED`/`ROW_HOVER` (row-states.ts) for core lists, `ExtensionListItem` for
extensions.

```
● Name of the thing that can wrap onto                      3 · 2h
  a second line, never cut
  one quiet subtitle line
```

- **Name:** never truncated; it wraps (`ExtensionListItem.label` wraps by default; `oneLine` is the one exception).
- **Subtitle:** at most one short line (`description`), plain words. Long text belongs to the detail or the options
  page.
- **Detail column:** one short value: a count, a time or a status (`detail`). Not two.
- **Badges:** only for state that changes what the user does (Needs sign-in, Failed, Read-only). Not for kind or
  provenance shown elsewhere ("MCP server" on every row of the MCP servers tab, "Preset" on four of five profiles, "Official").
- Don't: show "0 runs", "No notes" or another zero value on a row; drop the row or the value.

## Toggle rows

Any row with an on/off: Settings, extensions, MCP servers, engines, Context items.

```
Name                                         ( ●) ›
One short line about it
```

- Clicking the row opens its options page; the › says so. **Only the switch toggles.** The switch keeps its own
  focus and Space key, and its click doesn't reach the row.
- Every toggle row opens a page, even when the page holds only the description and a Learn more link, so all rows
  behave the same.
- The full description and the wiki link live at the top of that page.
- Extensions draw this with `ExtensionListItem.button.switch`; the core draws it with `SettingRow` +
  `Switch` (settings/rows.tsx), where a click on the name never flips the switch. A row whose options live elsewhere
  takes `url` instead of `action`: Settings → Skills' rows open the skill's pane in the Marketplace
  (`kothar:marketplace/skill/<id>`), and Esc comes back to the row.
- In a narrow list the switch stays at the row's end and the name wraps beside it, never a switch on a line of its
  own. The switch is the state: don't add an "On"/"Approved" word beside every row; a word marks only the exception
  (such as "Sent back" on a plan step turned off).
- Don't: put an "Options…" button, a gear and a › on the same row, or flip a switch from a click on its name.

### Parts of Kothar in Settings (core pieces)

The parts of Kothar that ship as extensions (Memory, Skills, Plan, MCP servers, Processes, Reconnect, Browser, Spaces and guide)
are never rows under Installed in Settings' list, which lists only what the user installed from the Marketplace. Each sits where
a user would look for it (`placeOf` in `settings/search.ts`):

- **A page of its own** in the nav, beside General and Agents, for the big ones (`OWN_PAGES`: Memory, Skills, MCP
  servers, Browser). The page is the extension's page: a first row with its description's first sentence (the rest
  behind ⓘ), "Learn more ↗" when it has docs (never "Part of Kothar", which says nothing the user acts on) and its
  switch if it has one (Memory, Browser), then its settings, its view and, under More, its prompts and anything
  marked `advanced`. No way back to Extensions. The page shows only while the core has the part.
- **Only what there is to set.** A part ships and updates with Kothar, so its page has none of a community
  extension's vetting: no "Uses" / "What it does", no "Tools it adds" (Settings → Tools and context lists every tool)
  and no Updates row while it's up to date. A one-off upgrade waiting on the user (Memory's Sort Learned rules into
  topics) still shows its Updates row, so Update stays reachable after Not now.
- **A section of Agents** for every other one, only if it has something to set (Reconnect), under More unless it needs the user: a `Section` titled
  with its name, its short line as the hint and "Learn more ↗" as the section's action, then its settings rows. No
  tools list (Tools and context has them) and no first row unless there's a switch or a warning. Its prompts, and
  those of one with nothing to set (Processes), are under Agents › More › Prompts, under its name.
- Old `kothar:settings/extension:<id>` links, and links to its old row (`extensions#setting-extension-<id>`), land on
  its page or section (`pageOf`, `withoutPage`).
- What can still be switched inside one stays switchable there (each MCP server, each skill). No badge, lock icon or
  greyed-out switch says "always on": having no switch says it.

### Per-chat number rows

A number with a default in Settings that one chat can change (Memory's **Messages in full**). One number, never a set
of options. Both places draw it on the same slider (DESIGN.md → Sliders).

```
Messages in full ⓘ                 ━━━━●─────────────   4
From Settings
```

- The name is the setting's, word for word. The number stays visible beside the slider; the trade-off is the ⓘ after
  the name, never hover-only text for the number itself.
- Under the name, one quiet `text-sm` `--muted` line says where the number comes from: **From Settings**, **From
  the chat that started it** (a subagent), or **This chat only** followed by a ghost **Use default** (its tooltip names
  the default). No badge, no reset icon.
- Its stops go one at a time while small, then bigger (`FULL_STEPS`). Picking the default follows it again, so a later
  change in Settings reaches the chat.
- Amber lines under the row warn at either end, following the thumb: too few (the agent may lose track of what was just
  said) and too many (each message sends more memory). In a chat the cost is measured on its own messages; in Settings,
  on a typical chat.
- When something else limits the number (long messages past the char cap), a short muted line under the row says what
  went instead ("Only 3 fit in full now: the latest messages are long."). No warning tone: nothing is wrong.
- Extensions draw it with `ExtensionView` `slider` (with `under` and `warn`), and in Settings with a number setting's
  `slider` and `warn`.

## The sidebar's spaces

- **They sort themselves** (`space-order.ts`): **Pinned** in the user's own order, then **Today**, **Last 7 days**,
  **Last 30 days** and **Older** by when the user last wrote to each. Only the user's message moves a space, never an
  agent's. A section with nothing in it doesn't show. No groups, no archive.
- **Older is folded**, its heading a button with the number of spaces in it and one dot for what the hidden ones are up
  to (needs the user, running, unread, in that order). Someone back after a month, with every space in Older, finds it
  open.
- **Any list of spaces uses that order:** `spaceOrder` (nav.ts) in the window, `bySidebar` (core `shared.ts`) elsewhere.
  A date next to a space is `lastWritten`'s, so it never disagrees with its section.
- **Only pinned rows drag.** Dragging a row out of a date would mean nothing.
- **Nothing moves under the pointer**, or while a space is being named ([INTERACTIONS.md [08]](INTERACTIONS.md)).

## Settings' list

- **Groups under small headings:** App, Agents, Features, Installed (`SETTINGS_GROUPS` in settings/page-list.ts). Each
  heading is the sidebar's section label (`SECTION_LABEL`, as `NAV_LABEL` spaces it), a label and never a tab, so arrow
  keys skip it. A page no group names (an installed extension's) goes under Installed. Four groups at most; a new
  page joins one rather than starting a fifth.
- **More, shut, at the end:** pages few people open (Shortcuts, Plan, Tools and context). Its heading is a button with
  `aria-expanded`, outside the tablist, since a tablist may hold only tabs; its pages are a second tablist, "More
  settings". It stays as the user left it, and opens for that visit when a link, search or ⌘/ goes to one of its pages.
  Shut while one of them is open, it still lists that page, so the current page always has a row.
- **On a phone** the Page menu lists every page under the same headings, More's too. A paired phone's leaves out
  Shortcuts, as it has no keyboard; a link still opens it.
- **Installed: one row per extension,** as Obsidian lists each community plugin's settings. Each community extension
  the user installed is a tab of its own, sorted by name: its own icon, else a letter tile (`ExtensionMark` in
  extension-mark.tsx: the name's first letter in a 16 px hairline square, drawn in the row's text colour, so the row's
  text stays the name; never fetched), then its name, cut with "…" on one line (its whole name in a tooltip only when
  cut). An extension that's off, or every one while Community extensions is off, is muted (`text-faint`, `text-muted`
  on hover and when open), never hidden. An update waiting for the user (offered or failed, and not Not now) adds a
  6 px accent dot at the row's end, with a "Update available" tooltip and the same words as its label. Its page is
  the extension's page: switch, settings, Updates, tools and **Uninstall…**; there's no list page and no ‹ back.
  **Marketplace** is always the first row of the group (so it is never empty). The **Installed** heading
  shows only once an extension is installed: with nothing installed the Marketplace row, which isn't an installed
  extension, sits in the same place, 12 below Features, with no heading. Its page puts the
  Marketplace's switch and Browse… at the very top, then Community extensions, then any moved-out or restart notice.
  Wherever the Marketplace's switch and Browse… appear, they lead the page. Themes are picked in Appearance and uninstalled in the Marketplace.
- **A quiet 16 px icon per page** from the one icon set (`PAGE_ICONS`), in the row's muted text colour, never the
  accent. The title beside it keeps its capitals ("Tools and context").
- **`/` searches:** from anywhere in Settings but a text field, `/` focuses Search settings; the field shows `/` as
  its key until something is typed. ⌘/ stays Shortcuts.
- The palette (⌘P) lists the pages in the same order as the groups.

## Settings rows

- A row's `hint` is **one line** at the page's normal width (about 90 characters). **Proposed:** anything longer
  moves to the options page, the wiki (Learn more) or an `ⓘ` `Hint`. Today many hints run to three or four lines.
- A section's description says what the section is for, once. Don't repeat the page's description in the first
  section ("A space picks its profile from the shield…" appears twice on Permissions).
- A section heading and its only row don't share a name (ENGINE TOOLS → "Engine tools").
- **A prompt is one closed row** (`PromptFold`, `PromptRows` in extensions.tsx): its name, **Edited**, and **Updated
  default** when there's a newer one; opened, its box and Reset. Tool descriptions share one closed row that counts them.
- **What costs usage is never only under More:** Engines keeps the Chat list in view and the other lists under More, but
  names each that has models of its own in one line (**Subagents: Haiku 5.5**), with **Change**.
- **A fold's › belongs to its own line** (`Fold` in rows.tsx): put `group` and `data-open` on the line, never on the
  `<details>`, or every fold inside it draws its › turned.
- **Picking is setting:** a list of choices with a radio (Permissions' **New spaces start on**) applies the one clicked, with
  an **Undo** in a toast, and never asks for a second button such as Make default. What a choice holds opens in place from a
  quiet **Customize ›** beside it, which never picks it; links and search open that too. A switch that only matters while
  another is on shows under that one, and only then; its value is kept.
- A section's text buttons (**Show all**) are `small` ghosts pulled out by their own padding (`-mx-8`), so
  their words end where the card under them ends.
- Rarely changed settings on a page go under its one "More options ›" fold, last on the page.
- Not installed, not signed in, empty: group them under one quiet fold ("5 more engines you can add ›") instead of a
  full block each with its install command.
- Cross-references read as links ("in **Where agents edit**"), not breadcrumbs in brackets
  ("(Settings → General → Where agents edit)").
- **Rows the user adds** (Open files with's file types): a quiet last row with a `Plus` icon and "Add a …" turns into
  a `NameField` where it stood, with a placeholder example (".md"); Enter adds the row, Esc leaves. An added row's
  name is its key (mono for a file type), its control at the right, then its ⋯ (`MoreMenu`: Rename in place,
  Remove last in red). No dialog, no right-click menu.

## Sections and folds

The side panel's tabs and Settings pages are made of sections.

- **Header:** `SECTION_LABEL` kicker (mono capitals) or a fold row: `Chevron`, name, then at the right one value
  (≈tokens or a count) and at most one control (a switch, or ⋯ for its Actions).
- **Default state:** a section holding something the user edits (instructions, About you) starts open; a list that
  can grow (Learned, tools, folders) starts folded once it has more than 8 items. Each fold remembers the
  user's own open or closed state.
- **Folds glide:** `Advanced` and `Fold` do it, and any other `<details>` in Settings takes `useFoldGlide` (rows.tsx).
  Only for a click: search, links and the browser's find open one at once.
- **Max height:** an open list stops at about 8 rows (240 px) and scrolls inside, with `useEdgeFade`'s fade at the
  edge.
- **Long lists sort:** a list that can grow past one screen gets `SortControl`, with the same keys used elsewhere
  (Newest, Name, Most tokens).
- **Two levels at most**
  ([NN/g](https://www.nngroup.com/articles/progressive-disclosure/)): a section and its rows, or a fold and its
  contents. Never a fold inside a fold inside a card.
- **One labelled disclosure per view** for hidden options
  ([Apple](https://developer.apple.com/design/human-interface-guidelines/disclosure-controls)): "More options ›" or
  Settings' "More ›", saying what it reveals. Section folds that group content (Learned, Folders) aren't this; a second
  "More" on the same page is.
- **What waits under More on a Settings page:** a row few people change, or change once. What most people set, what
  keeps them safe and what needs them now stays in view, first what they'd open the page for. A row under More never loses
  its value, and search and links open the fold (`revealSetting`). Moving one: mark it `advanced` in `search-index.ts` too.
- The way to hidden things stays visible: a labelled row, › or button. Never only a hover, gesture or key.

## Actions

One primary action shows; everything else is in the view's **Actions** list. Raycast's lesson
([a fresh look and feel](https://www.raycast.com/blog/a-fresh-look-and-feel)): a hidden action button gets missed, so
the way in stays visible and shows its keys.

```
[Beside chat ↵]  [Actions ⌘K]          ┌ Search actions…        ┐
                                        │ Copy              ⌘C   │
                                        │ Download          ⌘S   │
                                        │ Evidence          ⌘E   │
                                        │ Copy path         ⌥⌘C  │
                                        │ ─────────────────────  │
                                        │ Delete…           ⌘⌫   │
                                        └────────────────────────┘
```

- **Primary:** one filled `Button`, with ↵ as its key where Enter is free. At most one more ghost button for an
  action used nearly every time (Notes' New note); everything else goes in Actions.
- **Actions button:** a ghost `Button` reading "Actions" with its key `⌘K` shown, always in the same place: the
  right of the detail head in popups, the right of a section header in tabs.
- **Actions list:** one shared component, `actions-list.tsx`, fed by the `actions` view (`{ type: 'actions'; label?;
  items }`, whose entries are menu entries with an optional `keys`). It opens on a click or ⌘K (while focus is in its
  popup or dock), takes typing at once to filter by name (fuzzy, one flat list), shows each action's keys, runs the
  chosen one on ↵, and closes on Escape. A list of three or fewer has no field: typing moves the highlight to the entry that starts with it. With its search field showing, it ends with the keys line ([DESIGN.md → Key caps](DESIGN.md#key-caps)). It opens and closes with no animation; only the highlight glides. Danger
  actions sit last, under a divider, in red. Names wrap between words; the keys column gives way first. One that's
  off says why on hover and to screen readers, and by touch under its name. An entry's
  keys run it from anywhere in the popup or dock, unless an app shortcut or text editing has them.
- **Menus:** every dropdown and right-click menu is `Menu` or `ContextMenu` from `menu.tsx`, fed a list of entries
  (`label`, `run`, `danger`, `disabled` with its reason, `checked`, `icon`, `detail`, `keys`, headings and dividers).
  One panel, rows 26 tall with 8 at the sides, names that wrap between words, a gliding wash, no open animation;
  danger rows are red and sit last under a divider; a ticked row is a checked item for screen readers. The ⋯ is always
  `MoreButton`. Never style a Radix menu by hand.
- **A chat's Actions (⌘K):** in the open chat, ⌘K opens its Actions under its name in the header
  (`chat/chat-actions.tsx`), the same panel and rows as a ⋯: for a space its sidebar row's entries (`space-menu.ts`,
  shared, so the two never drift), plus Find in this chat, Show folders and files, the chat's extension commands and
  Stop while it works; Delete… last. Rename turns the header's name into a `NameField` where it stands. The key shows
  in the name's tooltip, never as text in the header. In a popup or dock (focus in it), ⌘K is that view's Actions;
  over a dialog or menu it does nothing.
- **Rows:** a row's secondary actions open the same list from a ⋯ icon (`MoreMenu` in `menu.tsx`, which feeds a
  row's entries to `actions-list.tsx`), shown on the selected row and on hover or
  focus, or from ⌘K while the row is selected. ⋯ and Actions are one component, so a mouse user and a keyboard
  user see the same list. Every ⋯ is a `MoreMenu`: messages, accounts, the sidebar's spaces, the panel's
  hidden tabs (with their icons), an extension's `menu` view and the Marketplace's. The list is flat, and
  never has one entry per target ("Move to Work", "Move to Play"…): they crowd the menu. No menu offers Move up / Move
  down either; a row's place is dragged or moved with ⌥↑ / ⌥↓. A right-click on the same row is a `ContextMenu` with the same entries in the same order. An
  entry whose run opens a field in place (Rename) sets `focuses`, so the closing list leaves focus in the field.
- **Renaming:** always in place, never in a dialog: `NameField` (name-field.tsx) replaces the row's name where it
  stood ([INTERACTIONS.md [30]](INTERACTIONS.md#30-renaming-in-place)). Rename in the ⋯ or right-click, F2, and a
  double-click on rows whose click only selects (spaces) start it. Spaces and every extension list with
  `rename` (Bookmarks, Notes, Artifacts) use it; extensions get it by giving a list `rename` and its rows
  `rename: { value }`. The name of what a popup shows (an open note or artifact) is a `heading` with `rename`: F2 or
  a double-click on it, or a ⋯ / Actions entry `{ label: 'Rename', rename }`, turns it into the same field.
  A name that can't be saved (offline) stays in its field and a toast says why; the field takes the cursor only as it opens.
- **Never four text buttons in a row.** Research's Beside chat, Copy, Download and Evidence become Beside chat
  (primary) and Actions.
- **One look per kind:** every button is `Button` (sentence case). Icon buttons are `Button size="icon"` with a `Hint`
  naming them. Never a bordered button beside borderless ones of the same weight (Artifacts' Open beside chat vs
  Copy, Download). Never a text glyph for an icon (×, ⚙, ↻); use `panel-icons.tsx`.

## Sort, filter and search

- **Search:** one field per list, at the top, placeholder "Search" plus the scope ("Search Checkout service"). Tips
  (`tag:x`, `path:`) go in its `Hint`, not the placeholder, which must never be cut off.
- **Sort:** `SortControl` only: a "Sort by" select plus the asc/desc arrow. Popups and side panel lists share it.
- **Filters:** one control per axis, in one row. The Marketplace's row is its category tabs (first, at the left), the
  search, then `SortControl`. What it shows and how it draws the list are rows in its ⋯ (the shared flat Actions
  list), each naming its own axis ("Show installed", "Grid view") with a tick on the current one; they're set once and
  rarely changed. A list narrowed by Show says so beside the search with a small chip ("Installed ×") that shows everything
  again; while something has an update, a quiet accent link ("2 updates") lists just those.
- **Category tabs:** a list split by category has no "All" tab; one category is always picked (the last one, else the
  first). Search looks through every category at once: while it has text no tab is picked, each tab shows its match
  count in `text-faint`, and the results sit under each category's name (the same group heading as Installed /
  Available). Picking a tab clears the search. Rows never repeat the category name.
- **Installed (Settings' list):** no Category or Sort by: the rows are the extensions, by name (see Settings' list).
  A list the user narrows, rather than browses, may have "All"; the Marketplace's tabs still don't.
- **Marketplace list:** `SortControl` at the end of the filter row: Name (A to Z, the default) or Installed
  (installed first). Kept in `localStorage`; a search's groups and the Installed / Available groups keep the same order.
- **Search previews** (⌘O's message hits, `snippet` in core `search.ts`): one line, starting at a word, never inside
  one, at most about 40 characters before the match so the match shows even at 420 px; the cut is marked "…" (one
  character, never "..."). Blocks a message keeps apart (a heading and its paragraph, list items, table rows) are
  joined with " · ", so "What changed" doesn't run into "I read". The end is cut by CSS with its own ellipsis.
- **Home's groups** are **Needs you**, **Replies** and **Extensions**, each under a muted `text-sm` 600 heading that's
  there whenever its rows are. Needs you's goes with its last card, not with the answered line under it.
- **A row leaves by folding shut** (`LEAVES`, inbox-row.tsx), its group's heading and room with it when it's the last, so
  what's under it glides up. Out of reach from its first frame (`inert`, no `data-inbox-entry`), and the row that has focus
  next, or is being read, keeps its place on screen meanwhile (`holdPlace`, inbox-place.ts).
- **Home's rows** (`InboxRow`, inbox-list.tsx): one row per card, a disclosure button: `Chevron`, the space's name in 600,
  one muted line of what it asks, and how long ago in `text-faint` at the end ("just now", "4m": `rowAgo`, the same in every group). The line says it in plain words
  (`rowLine`): "Approve: run npm run deploy", "Asks: Which style should the list use?", "Plan ready: Tidy the shed"; from
  a subagent, its name first ("Check soil · Approve: …"). A command or path in it is in the code font. It never repeats the space, and is cut with `Text`'s preview, at
  the row's end. Open, it goes (a subagent's name stays): the card under it says it in full, over **Approve**. A space with several cards has a row for each, together. Enter or a click opens the row to the card itself (the
  agent's last line, the card, a ghost **Open chat**; a wait with one plain button, such as **Show plan**, has it as the primary
  at the end of Open chat's line instead of a card, which would be an empty bar), one row at a time, folding open with `MOTION.collapse`; a lone
  card shows open, and stays so when others join it. ↑↓ (Home, End) move focus between rows across groups, and the first
  row has focus when the user opens Home (`focusInbox`; at launch its message box has it). Inside an open card the keys
  are the card's. An extension's wait card under its row holds only its buttons, at the card's end: the row already says
  what waits. Its one primary is the answer only Home shows, when it's marked primary, with the bar's own primary a ghost beside it. A yes is
  offered there only when what it says yes to shows there too: Home doesn't show a plan's steps or risks, so its card has
  **Show plan** alone, which opens the chat at the plan.
- **Home's Replies group** (`ReplyRow`, inbox-reply.tsx) sits under the cards, newest first, under a muted heading:
  a row per space with an answer the user hasn't seen, holding only its latest. None for a space still at work or
  waiting, or one the user stopped; a turn that failed says "Didn't finish" and why. The row is the space's name, the
  start of the answer in plain words and when it finished. It opens to what was asked, the start of the answer as
  Markdown and a box named for the space ("Reply to Storefront"), the message box's own look and round
  Send on one line, with ghost **Open chat** and **Done** under it; from the space Home's own [message box](#homes-message-box) is on, that's the box. Sending, Done and Open chat
  clear the row; opening it doesn't. Read in another window, it goes too, unless the user is answering it here. After Send the next reply opens with its box focused; after Done focus goes to the
  next row. The sent row folds to one line, "Sent", once Kothar has the message, and only then is the answer it replied to
  read. Refused, the row is as it was, its words back in it; offline, it stays as **Waiting to send** until it goes. The box holds the space's own
  draft, so text left in it is in the chat's composer too. An answer that was cut says **Read the rest in chat** in **Open chat**'s place.
- **What's asked from Home's box has its row at once** (`asking`, inbox-asked.ts): the space's name, what was asked
  and "Working…" where the time goes ("Waiting its turn" behind a running turn, "Waiting to
  send" offline, "Waits for your AI" with the space idle and its AI off, signed out or gone). It opens to
  the question and **Open chat**. A message a closed window left unsent has such a row too. That same row becomes the answer, in the place it was asked in, and opens by itself
  only when no row is open, the box holds no words and the user isn't at other rows. It never takes focus or scrolls
  (`still`). While the space needs the user it's under Needs you instead; stopped, it folds to "Stopped"; refused, it goes, as the words are back in the
  box. A space has one row whatever it was asked: the latest. These rows are never counted.
- **A reply's box stays in reach** (`.inbox-reply-bar`, inbox.css): under an answer taller than Home, the box and its
  buttons are pinned to Home's bottom on the page's own colour, the answer scrolling under them, and never leave
  their row. One scroller, no nested one. The box grows to a quarter of what shows of the window, so the answer stays
  readable over a long draft and a phone's keyboard; in a window under 280 px tall it isn't pinned. As that keyboard comes
  up the row goes to the top, so the answer shows over it. Any row that opens comes into view as it
  grows: all of it, or from its name when it's taller than Home.
- **Only what blocks the user is counted**, on Home's sidebar row and the Dock. An unseen reply or download is a 6 px
  accent dot where the count goes, only while there's no count; the row's name for screen readers says which.
- **Home's sphere and its rows** (`InboxFace`, inbox-face.tsx; [DESIGN.md](DESIGN.md#homes-sphere)): the ball
  heads the screen, over one muted line that says the same ("2 running, 1 needs you, 3 replies"), and scrolls away with the
  list. Pointing at a dot gives its space's rows the hover wash; pointing at a row, or moving to it with the keys, lights
  its dot. A dot opens its space's row (the oldest card, else the reply) and moves focus there; with no row it leaves 
  Home for the chat. Dots, rows and the line come from one list (`sphereSpaces`), so they can't disagree.
- **Home's Extensions group** (`SetupRow`, inbox-extensions.tsx) comes last, under a muted heading: a row per
  extension with something to download. Nobody waits on these, so they aren't in the count, and one the user said **Not
  now** to never shows the dot again.
  The row says what it needs, then "Downloading…" with the percentage at its end. What it's for, the progress and a
  failure's reason share one place in the open card, so a download starting or stopping moves nothing.
- **A question that isn't a dialog** (`decline` on a toast): both answers under the words, no ×, and no time limit. Only
  for one the user can leave, which something else keeps (an extension's download: Home). One at a time.
- **A plan's card** is found by its goal and steps (`searchText` of an extension's live card), one row like a message's;
  opening it goes to the card itself.
- **Search groups** (⌘O): a query's message matches sit under their chat's name, a small `text-xs` 600 `--muted`
  heading (`role="presentation"`, wrapping, never cut) that the arrows pass over; the rows under it show only the
  match's line and its time, the chat's name in `sr-only` text for screen readers. A chat whose name matches comes
  first, always as its own row that opens the chat, with its matches under it and no heading repeating its name: the
  user typed a space's name to go there, and Enter must open it whether or not its messages' matches have come yet.
  Then the chats with the most matches, then the newest. ↑↓ walk every row in the order shown.
- Don't: add a list's own sort menu or a second search box.

### MCP servers: ready-made, your own, community

The MCP servers category holds three kinds of server ([Sharing an MCP server](../../extension-documentation/servers.md)):
the ones that come with Kothar, the user's own (Add your own server), and community ones from the Marketplace.

- **Add your own server** is the tab's Add action, above the list, not a row ("by You" read as a server). New servers
  in other apps are offered in one line under it ("3 servers to import from Claude Desktop and Claude Code · Import"),
  not as a badge on a row.
- **Only the unusual is labelled.** Most servers are official, so none says so; a community one says **Community** in
  the muted badge.
- **One row per server.** A community server that runs the same server as a ready-made one (the same address, or the
  same command and package at any version) isn't listed; the ready-made row carries the muted badge **Included** in
  its place, and its pane says who shared it in one muted line. It's the one badge here that isn't state alone: it tells
  the user there's nothing more to add.
- **Share…** is in the ⋯ of a server the user added themselves, never of one from a list. It opens in the server's own
  card, as the turn-on question does: one muted line, a two-field form (What it does, Shared by) with **Make file** and
  **Cancel**; then a muted line saying what was left out (keys, folders on this Mac), the file as code, and **Save
  server.json**, **Copy** and ghost **Done** (Share… again starts from what was typed), with one muted line on how to
  list it and a **How** link.
  Making the file sends nothing; only Save or Copy does anything with it.

## Empty states

```
                 ┌────┐
                 │ ✎  │            a glyph on a lifted tile
                 └────┘
              No notes yet
     What you write down lands here.
```

- `EmptyState` (empty-state.tsx), never hand-made: a glyph from the icon set, one short line saying what's missing, at
  most one quiet line saying what fills it, and at most one button (the action that fills it). Centred in the space it
  fills ([DESIGN.md → Empty states](DESIGN.md#empty-states)).
- A popup holding only an empty state is sized to it (`PopupFrame compact`), not a window-sized box around one line.
- An empty section in a list is hidden, not shown as "No files." under a heading. If the user needs to add the first
  one, show the Add control alone.
- A side panel tab with nothing in it says so in one line. How to get something there goes in a `Hint` or the wiki
  (Plan's tab: "No plan yet", with how to get one on hover).
- Don't: mix button shapes in one empty state (a square button beside rounded suggestion pills).

### Empty chats

```
        What should we work on in Garden planner?
              Agents work in ~/code/garden
 ┌──────────────────────────────────────────────────────────┐
 │ Message                                                  │
 └──────────────────────────────────────────────────────────┘

 Home, until the first message in any space:
              What do you want to get done?
 ┌──────────────────────────────────────────────────────────┐
 │ Message General                                          │
 └──────────────────────────────────────────────────────────┘
     ( How do I use Kothar? ) ( What are spaces? ) ( Plan my week )

```

- **The message box is the action.** An empty chat has no glyph tile and says only what the box can't: an
  invitation, one quieter line on where agents work and, in a space with a folder, the palette's key.
- **Questions to start with are on Home** (`InboxWelcome`), under the message box, sent to General as they're
  clicked whatever the box is set to. They go for good with the first message in any space, and never show in a space.
- **Never repeat what's a step away.** New space is in the sidebar; Add a folder is the header's folder button.
  Don't add a second button for either.
- **Suggestions stay quieter than the box:** hairline pills (`CHIP`) or faint text links, never lifted cards or
  switches on a first screen.

## Counts and badges

- **A count earns its place** when it changes what the user does: unread, waiting, failing. A sidebar launcher shows a
  count only when it's above zero.
- **≈tokens** show wherever an input adds context (Context rows, tools, Learned), right-aligned, `text-faint`, in the
  same `≈1.2k` form as the Context tab. A group header shows the group's total; don't repeat it on its only child.
- **Badges** follow [List rows](#list-rows): state only, never kind. Tones: amber needs you, red failed, green done,
  none for neutral facts.

## Paths, ids and raw text

Apple hides file extensions by default and shows them on request
([file management](https://developer.apple.com/design/human-interface-guidelines/file-management)); we do the same
with paths and ids. Hidden by default, never unreachable.

- **Show the name:** a file shows its name (`totals.ts`), a folder its last segment, a space its name, a research run
  its short title. The full path is in the `Hint` and in Copy path.
- **Long paths** that must show use `PathText` (text-row.tsx), or `PathLabel` inside it where the tooltip is someone
  else's: the folders are cut from the left so the file name stays.
- **Message numbers** (a chat's `#0–15`, `#147`) are ids too: a stretch of a chat or a message is titled by when it
  was written ("Dec 7, 3:35 – 4:10 PM") and who wrote it, with its numbers in the `Hint` (Memory's popup).
- **Ids** (chat ids, slugs, engine ids such as `claude-code`) never show unless the user is a developer looking for
  them, and then only in a tooltip, Actions → Copy id, or a developer-only detail line.
- **Raw input** (a prompt, Markdown source) is never a title. Make a short title from it, and show the full text in
  the detail.
- **Search results** render Markdown as text (no `**` or backticks).

## Passing status

Saving…, Saved, Checking…, a button that says Updating…, a Reset to default that's there only once something changed: it
comes and goes while the user looks elsewhere, so it never moves what's around it.

- **Its room is always there.** Draw it in `Steady` (steady.tsx): one line of text by default; `room` for the longer
  text it stands in for, or a button's other label; `button` for a small button that's there only sometimes. The room is
  CSS only, never measured. `status` makes it a live region.
- **What needs the user may take room,** but first tries the same place: About you's "Not saved" and Keep mine / Use
  theirs fit the status line's own height (24, a small button's), and only wrap on a narrow page.
- A page that asks for something new keeps what it shows until the answer comes (Tools and context, picking another
  space), rather than emptying and growing back.
- `scripts/check-squeeze.mjs` measures it: About you goes through every state and nothing below it may move.

## Status dots

- A dot appears only when something isn't ordinary: amber (needs you), red (failed), the accent shimmer (running),
  or a still accent dot for news that waits on the user (an extension's update, on its row under Installed).
  Idle and done rows have no dot.
- A dot is never the only signal: the row also says it ("Needs sign-in", "Failed: Fix in Settings") or its `Hint`
  does.
- Don't: give every space in the sidebar a grey dot, or show a green dot beside a switch that's already on.

## Notices and toasts

- A notice that stays until it's dealt with is one shared piece (`banners.tsx`), in two shapes: `Banner`, a line across
  the top of a pane (the chat column, an extension's tab), and `Callout`, the same notice boxed in with what it's about
  (a Settings page, the editor, a diff's row with `flush`). Never paste their classes into a new notice.
- A passing state that mustn't move the work, such as the window losing Kothar, is a `Banner` with `floating`: a pill
  8 px under the chat's header, over the transcript, never in the flow (`LostConnection`). It drops 6 px in and fades
  (only fades with Reduce Motion), and leaves the same way. A notice that needs the user stays a line in the flow, except
  that chats can't be saved (a full disk): it comes and goes by itself mid-work, so it's the same pill, square-cornered as
  it can take a few lines, and stays until everything is saved. Never a toast: work is at risk after a toast has gone.
- Three tones, each with one fill, edge and dot: `info` (accent, news that needs nothing), `warning` (amber, needs you,
  always `--color-warning-bg`) and `error` (red, something failed). Words stay in the text colour; the dot carries the
  tone, and the action buttons sit at the end and wrap under the words when narrow.
- It's a `status`; `urgent` makes it an `alert`, for work that's stopped until it changes.
- The chat column's banners show one at a time (`TopBanners`): listed in urgency order (the window rejected, quitting,
  the engine can't run, restart to apply, then news), only the first one there shows, and the next comes once it's
  dealt with. Never stack two lines of notices over the header.
- A notice offers the next step in place when it can, rather than a trip to Settings: the engine banner's **Sign in…**
  runs the sign-in right in the banner (`SignInAgain`, as on the Accounts page), and a missing engine shows its install
  command with Copy and **Check again**. Kothar never runs an install itself. Open Engines is only the fallback.
- A sign-in that fails says why in the engine's words, then **Try again**, which starts a new one at once, and a ghost
  **Dismiss**, wherever `SignInAgain` runs (setup, the banner, a failed message, a saved account).
- A sign-in finished in another browser (an engine on a server, or one started from a paired device) is one step wherever
  a sign-in shows (`SignInCode`, sign-in-code.tsx): "Enter this code on the sign-in page", the code in mono `text-page`,
  whole on one line and selected by one click, with Copy, then primary **Open sign-in page ↗** (a new tab) and
  **Cancel**, and the engine's own words about it in one muted line under them. It never says a browser opened.
- While the chat's engine can't run (on, but not installed or not signed in), the message box says why in its
  placeholder ("Sign in to Claude Code to send") and Send's hint, looks unready (flat, no lift), and stays typeable so
  nothing is lost. Enter keeps the text and shows a toast saying why, never an unrelated error from a turn that can't
  start (`EngineBlockContext`, `blockedWords` in `engine-state.tsx`).
- A toast (`showToast`) reports something the user did or something that broke. It says what happened in plain
  words and offers one action (Retry, Undo, Open). It never shows an exception message ("Cannot read properties of
  undefined"); that goes to the log, behind a "Details" link.
- When the toast's words alone leave the user stuck, a short `detail` line under them says what to do (the sandbox
  refusal on Linux: install or update bubblewrap, then restart Kothar). The full reason stays in the log.
- Toasts stack at the right, above everything below the chat's transcript (`data-toasts-above`: waits, queue, the
  box) and the ↓ button's lane over it (`JUMP_LANE_PX`), so they never cover a button you might want.
- Toasts sit above popups too, and their button works there: a toast raised from a popup (a theme's Undo over the
  Marketplace) shows over it, and pressing it doesn't close the popup (`onToast` in `PopupFrame`). Don't put toasts back
  inside the app's isolated layer, where every popup covers them.
- Over a popup, toasts are still heard and reached by keyboard: their live region is never hidden from screen readers,
  Tab past the popup's last control goes on to the toasts (Shift+Tab before its first, to their last) and Tab off them
  comes back into the popup, and Esc in a toast goes back to where the user was without closing the popup
  (`tabToToasts` on the popup, `escapeClaimed`).
- A toast about one chat may offer the way out for that chat as its one action, named like the control it stands in
  for with an ellipsis ("Allow all…" on the sandbox refusal). It opens that control's own confirm for the chat it came
  from and never makes the change itself. A toast with no chat behind it gets no such button.
- The same toast twice (same words, tone and button) never stacks: the one showing counts it (×2) and its time starts
  over (`withToast` in `state.ts`).
- A setting changed by a key, with nothing else on screen saying so, gets a toast naming the new value and the old one,
  with Undo (the Switch permissions key, ⌘⇧P). Never take a standard focus key such as Shift+Tab for a setting: it
  must always move focus.
- One line per fact. When the window loses Kothar, only the top banner says it; the message box stays typeable, keeps
  its draft and says it sends once Kothar is back. A turn waiting out a dropped connection shows only Reconnect's bar
  above the box, and doesn't badge Home: nothing waits for the user. The red error over it says what happened and
  leaves out "try again" (`errorWords`' `goesOn`), and the box names what it waits for, the connection or the service.
- A problem that lasts (summaries failing) is a status line in its own place (the Memory tab, the sidebar row), not a
  toast that comes back.

## Narrow widths

Checked at 1400, 900, 650 and 450 px ([Width](DESIGN.md#width)).

- Names still wrap, never cut: the chat header's space name included.
- Shortcuts shown inline hide under 900 px; they stay in tooltips and the ⌘K panel. (Sidebar rows show theirs only in
  tooltips, at any width.)
- Two side-by-side columns stack before either gets narrower than 280 px.
- A pane's padding steps from 16 to 12 under 360 px and never lower; text never touches an edge
  ([Narrow widths](DESIGN.md#narrow-widths)). Sizes don't shrink.

## On a paired device

A phone, tablet or other computer that opened Kothar over Tailscale shows what works from there, and nothing that only
works at the computer Kothar runs on.

- **Left out:** what opens something on the computer's screen (Show in Finder, Open in Terminal, an editor), needs its
  file picker or a path typed by hand, or sets something only it can. Gone entirely, with any heading, menu or separator
  it leaves empty; never greyed out. Settings' search and ⌘K leave out the same.
- **A tap still does something:** a file link shows its picture, opens in the viewer or copies its path.
- **One short line** says it's done on the computer, only where someone would look for it (a space's folders, Settings →
  Browser).
- **A sign-in that needs a browser on the computer** (its page goes back to localhost, `localSignIn` on the engine's
  accounts) is the words **Sign in on your computer** where its button would be (`signsInElsewhere`, sign-in-again.tsx),
  and the message box says the same. One that takes a code, or gives one to type into its page (Codex), keeps its
  button. **Add account…** offers what's left: a code or an API key, with the words under the key's field, or alone when
  nothing is left.
- **Keys to press** next to a button go by touch, not device (`touch.css`): a paired laptop has a keyboard.
- **By device, never width:** ask `onPairedDevice()` (`paired-device.ts`); a narrow window on the computer keeps
  everything. Extensions' views go through `deviceView` (`phone/device-view.ts`).

## Setup steps

```
  ━ ·
  PICK YOUR AI
  Turn on one. You can add more later.
  ┌────────────────────────────────────────────────────────┐
  │ Claude Code  Ready                                  ✓  │
  │ By Anthropic. Works with a paid Claude plan.           │
  └────────────────────────────────────────────────────────┘
  ┌────────────────────────────────────────────────────────┐
  │ Codex  Not signed in                       [Sign in…]  │
  │ By OpenAI. Works with a ChatGPT account.               │
  └────────────────────────────────────────────────────────┘
  ┌────────────────────────────────────────────────────────┐
  │ OpenCode  Not installed                       [Close]  │
  │ Works with many AI providers. Some models are free.    │
  │ 1. Install Node.js, if you don’t have it.              │
  │ 2. Open the Terminal app.                              │
  │ 3. Paste this and press Return.                        │
  │    [npm install -g …                            Copy]  │
  │ 4. Come back here. Kothar checks by itself.            │
  └────────────────────────────────────────────────────────┘
  Check again                                       Skip for now
```

- **Setup asks only what Kothar can't work without:** an engine. Where do you want to start? follows only when there's
  something to import. Extensions, tools, Memory and other agents are never in setup; Settings and the
  Marketplace have them later.
- **An engine is a card as wide as the step,** one under the other, so a sign-in's steps or an install command fit on it.
  **Sign in…** signs in right there (`SignInAgain`, as the chat's banner does) and turns the engine on. Only an engine
  that takes just a key, or asks which provider first, opens its accounts in Settings.
- **The only engine that can run is picked already:** installed and signed in, it's ticked and reads "Ready to use", and
  Continue turns it on. With two, the user picks. Skip and Esc turn on nothing.
- **Cards start closed:** the name, where it stands, one plain line (`Adapter.about`: whose AI it is and the account it
  works with, only what the maker's own docs say) and one button. No command, and no amber on Not installed: nothing is
  wrong yet.
- **Not installed is never a dead end:** **Set up** opens the card on how, step by step, one card at a time: what the
  command needs first (`Adapter.needs`), the whole command with Copy, and that Kothar checks by itself, which it does as
  the window gets focus. An API key is mentioned only here. Settings → Engines shows the command without a click.
- **Step dots** sit over the step's heading, in its column, and come and go with the step: never apart in a corner.
  They count only the steps that will show; with one step they keep their room but don't show. The bar above keeps
  its height on the intro, so nothing shifts when Skip setup appears.
- **The way on** sits bottom right: a ghost **Skip for now** until the step has done something, then a primary
  **Continue**. It always works, offline or not.
- **One way past:** no Skip setup in the corner; Skip for now turns into Continue once an AI is ready.
- **Import opens on one line per kind** ("2 MCP servers", ticked), each unfolding to its rows; the tick is for the whole
  kind, and reads as partly on when some are left out. What needs the user ("linear: May ask you to sign in") shows under
  the folded line too, never only inside. "Bring what your old agent knows" is a closed line at the end.
- **Nothing is fetched from outside.** Setup only asks the core what's on this Mac.
- **A reload mid-setup comes back to setup.** The intro doesn't replay, but if the main folder's setup isn't done the
  window opens on the step it was on (Pick your AI, or Where to start), never on Home and never a step back
  (`setup-gate.ts`, `savedSetupStep`).
- **Setup is for new users.** Someone who's been here before (a space of their own, or setup gone through) opens into
  the workspace even when their engine is signed out or not installed: the engine banner over the chat signs in or
  shows the install command (`opensWorkspace`). Only with every engine off does setup open again.
- **Leaving for the app** plays the intro's hand-off: the step's heading, words and card outlines turn into dots that
  draw the app's lines, then the app fades in ([the startup intro](DESIGN.md)). Mark new step text `data-handoff-text`
  and new cards `data-hairline="outline"` so they take part. Without dots (Esc, Skip for now, a click that cuts them
  short), the step's words go first (120 ms) over the screen's own ground, then the ground (240 ms), so setup's words and
  Home's never show together; with Reduce Motion it's one 150 ms fade.

## Checklist for UI PRs

Run it on every PR that changes what the user sees, and say in the PR which items you checked with screenshots.

- [ ] A status or button that comes and goes keeps its room ([Passing status](#passing-status)): `Steady`.
- [ ] One primary (filled) action in each view the PR touches; the rest in Actions (⌘K), whose button shows.
- [ ] Disclosure two levels deep at most; one labelled "More options" per view at most.
- [ ] No zero, empty or "1 of 1" values shown; empty sections hidden.
- [ ] Each name, path or explanation appears once in the view.
- [ ] Names wrap, not cut, at 450 px. No sideways scroll.
- [ ] [Never a collapsed column](DESIGN.md#never-a-collapsed-column): no word split mid-word in UI text
  (`wrap-break-word`, never `wrap-anywhere`/`break-all` outside code, paths and ids); text in a
  row goes through `TextRow`, `Text` and `PathText` ([Text that always fits](DESIGN.md#text-that-always-fits)), never a
  hand-written `truncate`, `whitespace-nowrap` or `min-w-0`. `scripts/check-squeeze.mjs` passes.
- [ ] No raw paths, ids, slugs or Markdown source shown; full values in a `Hint` or Copy.
- [ ] Explanations longer than one line moved to a `Hint`, the options page or the wiki.
- [ ] Shared pieces used: `Button`, `Switch`, `Select`, `Meter`, `SortControl`, `Hint`, `Chevron`, `TextRow`, `Text`, `PathText`, `Steady`, row states,
      `PopupFrame`. No new one-off control where one exists.
- [ ] Toggle rows: row opens, only the switch toggles.
- [ ] A control that only works at the computer is left out [on a paired device](#on-a-paired-device).
- [ ] Spacing on the scale (2, 4, 6, 8, 12, 16, 20, 32, 48); 20 between sections; pane padding 16, never under 12
      ([Whitespace](DESIGN.md#whitespace)).
- [ ] Grouped by space first; no hairline or box where space already groups, no box in a box.
- [ ] Every action reachable by keyboard; focus visible; Escape closes, even with a tooltip showing; focus goes back
      to where it was, only if it fell to the page (never taken from where the user or a popup that took over has
      since put it). A pressed button the new view drops hands focus on (a form drawn in its place, its row, its
      panel, or the message box), never to the page. A form a press opens (Edit, Choose steps) takes the keyboard at
      its first new control; Esc anywhere in it does what its cancel does and lands back on the button that opened
      it; a form drawn without a press never takes focus. A popup that opens another (Settings → Add skills…) gets it back on Esc. Icon buttons have a name; a popover
      or dialog has one too. `npm run a11y:check` passes.
- [ ] Light and dark, before and after shots, at 1400 and 450 px.
- [ ] By touch ([Touch](DESIGN.md#touch)): nothing only on hover, small controls take `touch-hit` and sit 44 px apart from
  their neighbours (no square over another), no key hints, `npm run phone:check` passes.
- [ ] Motion follows [the decisions](DESIGN.md#motion): spring without bounce, nothing animates on things opened
      many times a day, reduced motion checked. Anything that moves has its entry in
      [INTERACTIONS.md](INTERACTIONS.md) and passes [its checklist](INTERACTIONS.md#checklist-for-anything-that-moves).
- [ ] Text sizes only from the [type scale](DESIGN.md#type-scale), three per view at most plus a title; no
      `text-[…px]`.
- [ ] No weight above 700 in content; 800 only in a one-line `display` title.
- [ ] Mono only for code, paths, ids, commands, keys and `label-k`; changing numbers use `tabular-nums`.
- [ ] Rendered Markdown follows [Documents and Markdown in panes](DESIGN.md#documents-and-markdown-in-panes).
- [ ] No new `useEffect` or `useLayoutEffect` ([Effects](DESIGN.md#effects)).

## Why

- **Why an Actions button and not only ⌘K.** A row of four text buttons was the most common clutter. Hiding them behind a key alone fails new users, as Raycast found; a labelled button that shows ⌘K
  teaches the key while it works for the mouse. ⋯ on rows opens the same list, so nobody learns two.
- **Why no animation on menus and ⌘O.** They open dozens of times a day; any delay there is felt every time.
  Raycast does the same. Popups opened less often get a short fade so they don't feel abrupt.
- **Why a row opens and only the switch toggles.** A row that flips when its name is clicked turns things off by
  accident, and leaves no place to click to read more. macOS System Settings works this way, so it's what people
  expect.
- **Why hide zero values.** Ten "0 runs" rows push the one space with research below the fold. A missing row says
  "nothing here" as clearly, with no reading.
- **Why one-line hints.** Settings pages read as walls of grey text. Most-used first, detail on request (principle 2)
  puts the short line on the row and the rest on the options page or the wiki. The one-line limit is our choice.
