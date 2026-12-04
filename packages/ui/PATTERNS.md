# App patterns

How the app's views are put together and how they behave. The look (tokens, type, motion) and the taste and
principles behind both are in [DESIGN.md](DESIGN.md). Each pattern says what to do, what not to do, and which shared
piece draws it. Extensions get the same patterns through `@kothar/extension-api`, so a core view and an extension's
look alike.

Rules marked **Proposed** change how something works today and wait for Bill's yes before any PR builds on them.

## Spacing and density

The spacing unit is 1 px (`--spacing` in styles.css), so `gap-8` is 8 px.

| Step | Use |
|---|---|
| 2, 4 | Inside a control: icon to label, badge padding |
| 6, 8 | Between controls in a row; row padding |
| 12, 16 | Between rows' groups; a panel's inner margin |
| 24 | Between sections |
| 32, 48 | Around a page title; an empty state's breathing room |

- Stay on the scale. Odd values (3, 5, 7, 13, 15) are off it; round them in any PR that touches them.
- One list row is 28 px tall with one line (`h-28` in sidebar-nav.tsx); a row with a subtitle grows, never shrinks
  its text.
- Prefer space to lines. A hairline separates sections only when space alone doesn't (side panel tabs, Settings
  cards).
- Don't: pack a second toolbar row under the first, or stack two muted lines of explanation under a heading.

## Popups

Inbox, Artifacts, Research, Notes, Memory Tree, Marketplace and Settings are popups. Extension popups use
`PopupFrame` (extension-popups.tsx); the core's own popups match it. They share one layout:

```
┌ Title ─────────────────────────────── [⤢] [×] ┐   header: the popup's name, Maximise, Close. Nothing else.
│ [Search…        ] [+]  │ Item name    [Primary] │   list head: search, then the one "new" action as an icon
│ Sort by Name ▾  ↓      │ quiet meta · line      │   detail head: the item's name, one primary action, ⋯
│ ▸ Item                 │                        │
│   Item                 │ content                │
└────────────────────────┴────────────────────────┘
```

- **Header:** the popup's name only. Refresh, view modes and filters belong to the list or to ⋯, not the header.
- **Left list:** search on top, then `SortControl` (extension-sort.tsx), then the rows. The "new" action is one icon
  button beside the search (`+`, named in its `Hint`), not a filled button above it. Settings that apply to the whole
  list (Artifacts' "Load files from the internet") go in the list's ⋯ menu, not under the rows.
- **Scope:** the list shows the current space. To see everything, pick the scope above the search (`This space ▾ /
  All spaces`), one control rather than a back arrow, a breadcrumb and a "This space" pill. In All spaces, spaces
  with nothing in them are left out.
- **Detail head:** the item's name as the title (a short title, never the raw prompt in display type), one line of
  quiet meta (where · when · size), one primary action, and ⋯ for the rest (Copy, Download, Evidence, Reveal in
  Finder, Delete). Where it was saved goes in ⋯ → Copy path, not a "Saved as /Users/…" line.
- **Empty popup:** a sentence and the one action that fills it ([Empty states](#empty-states)), centred in the
  detail area, not in a popup-sized void.
- Don't: give a popup two filled buttons, put the same name in the header and the list head, or open on an empty
  detail when the list has items (open the first one).

## List rows

One row component everywhere: `ROW_SELECTED`/`ROW_HOVER` (row-states.ts) for core lists, `ExtensionListItem` for
extensions.

```
● Name of the thing that can wrap onto                      3 · 2h
  a second line, never cut
  one quiet subtitle line
```

- **Name:** never truncated; it wraps. **Proposed:** `ExtensionListItem.label` wraps by default (today it's cut
  unless `wrap: true`).
- **Subtitle:** at most one short line (`description`), plain words. Long text belongs to the detail or the options
  page.
- **Detail column:** one short value: a count, a time or a status (`detail`). Not two.
- **Badges:** only for state that changes what the user does (Needs sign-in, Failed, Read-only). Not for kind or
  provenance shown elsewhere ("Tool" on every row of the Tools tab, "Built in" on four of five profiles, "Official").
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
- Extensions draw this with `ExtensionListItem.button.switch` (proposed by MCPTOGGLE); the core draws it with
  `SettingRow` + `Switch` (settings/rows.tsx). Today clicking a `SettingRow`'s name flips its switch; that goes.
- Don't: put an "Options…" button, a gear and a › on the same row, or flip a switch from a click on its name.

## Settings rows

- A row's `hint` is **one line** at the page's normal width (about 90 characters). **Proposed:** anything longer
  moves to the options page, the wiki (Learn more) or an `ⓘ` `Hint`. Today many hints run to three or four lines.
- A section's description says what the section is for, once. Don't repeat the page's description in the first
  section ("A space picks its profile from the shield…" appears twice on Permissions).
- A section heading and its only row don't share a name (ENGINE TOOLS → "Engine tools").
- Not installed, not signed in, empty: group them under one quiet fold ("5 more engines you can add ›") instead of a
  full block each with its install command.
- Cross-references read as links ("in **Where agents edit**"), not breadcrumbs in brackets
  ("(Settings → General → Where agents edit)").

## Sections and folds

The side panel's tabs and Settings pages are made of sections.

- **Header:** `SECTION_LABEL` kicker (mono capitals) or a fold row: `Chevron`, name, then at the right one value
  (≈tokens or a count) and at most one control (a switch or ⋯).
- **Default state:** a section holding something the user edits (instructions, About you) starts open; a list that
  can grow (Learned, Pinned, tools, folders) starts folded once it has more than 8 items. Each fold remembers the
  user's own open or closed state.
- **Max height:** an open list stops at about 8 rows (240 px) and scrolls inside, with `useEdgeFade`'s fade at the
  edge.
- **Long lists sort:** a list that can grow past one screen gets `SortControl`, with the same keys used elsewhere
  (Newest, Name, Most tokens).
- Don't: nest a fold inside a fold inside a card. Two levels at most, and the inner one has no border box.

## Toolbars and actions

- **Text, icon or ⋯:** the view's primary action is a filled text `Button`. One or two other frequent actions are
  ghost text buttons, or icon buttons if the icon is universal (copy, close, refresh). Anything else goes in ⋯.
- **Four or more actions in a row is too many.** Research's Beside chat, Copy, Download and Evidence become: Beside
  chat (primary), ⋯ → Copy, Download, Evidence, Copy path.
- **⌘K action panel.** **Proposed** (Raycast): every view with ⋯ also opens it with ⌘K, as a searchable list of the
  same actions with their keys. ⋯ and ⌘K show the same list, so a mouse user and a keyboard user see the same
  thing. Needs one shared component and an extension API field; no PR yet.
- **One look per kind:** every button is `Button` (sentence case). Icon buttons are `Button size="icon"` with a
  `Hint` naming them. Never a bordered button beside borderless ones of the same weight (Artifacts' Open beside
  chat vs Copy, Download).
- Don't: write a text glyph for an icon (×, ⚙, ↻); use `panel-icons.tsx`.

## Sort, filter and search

- **Search:** one field per list, at the top, placeholder "Search" plus the scope ("Search Checkout service"). Tips
  (`tag:x`, `path:`) go in its `Hint`, not the placeholder, which must never be cut off.
- **Sort:** `SortControl` only: a "Sort by" select plus the asc/desc arrow. Popups and side panel lists share it.
- **Filters:** one control per axis. Marketplace's search, List/Grid/Compact, "Everything ▾" and the All /
  Extensions / Tools / Themes / Skills tabs make four; keep the kind tabs and search, and move the view mode and
  "Everything" into ⋯.
- Don't: add a list's own sort menu or a second search box.

## Empty states

```
        Nothing needs you.
   Approvals and questions land here.
```

- One short line saying what's missing, at most one quiet line saying what fills it, and at most one button (the
  action that fills it). Centred in the space it fills.
- An empty section in a list is hidden, not shown as "No files." under a heading. If the user needs to add the first
  one, show the Add control alone.
- A side panel tab with nothing in it says so in one line. How to get something there goes in a `Hint` or the wiki
  (Plan's "Pick Plan first in the message box's Mode menu…" is three lines).
- Don't: mix button shapes in one empty state (Home's square "New space…" beside rounded suggestion pills).

## Counts and badges

- **A count earns its place** when it changes what the user does: unread, waiting, failing. A sidebar launcher shows a
  count only when it's above zero.
- **≈tokens** show wherever an input adds context (Context rows, tools, Pinned), right-aligned, `text-faint`, in the
  same `≈1.2k` form as the Context tab. A group header shows the group's total; don't repeat it on its only child.
- **Badges** follow [List rows](#list-rows): state only, never kind. Tones: amber needs you, red failed, green done,
  none for neutral facts.

## Paths, ids and raw text

- **Show the name:** a file shows its name (`totals.ts`), a folder its last segment, a space its name, a research run
  its short title. The full path is in the `Hint` and in Copy path.
- **Long paths** that must show use `PathLabel` (path-label.tsx), cut from the left of the folders so the file name
  stays.
- **Ids** (chat ids, slugs, engine ids such as `claude-code`) never show unless the user is a developer looking for
  them, and then only in a tooltip or a Copy.
- **Raw input** (a prompt, Markdown source) is never a title. Make a short title from it, and show the full text in
  the detail.
- **Search results** render Markdown as text (no `**` or backticks).

## Status dots

- A dot appears only when something isn't ordinary: amber (needs you), red (failed), the accent shimmer (running).
  Idle and done rows have no dot.
- A dot is never the only signal: the row also says it ("Needs sign-in", "Failed: Fix in Settings") or its `Hint`
  does.
- Don't: give every space in the sidebar a grey dot, or show a green dot beside a switch that's already on.

## Notices and toasts

- A toast (`showToast`) reports something the user did or something that broke. It says what happened in plain
  words and offers one action (Retry, Undo, Open). It never shows an exception message ("Cannot read properties of
  undefined"); that goes to the log, behind a "Details" link.
- A problem that lasts (summaries failing) is a status line in its own place (the Memory tab, the sidebar row), not a
  toast that comes back.

## Narrow widths

Checked at 1400, 900, 650 and 450 px ([Width](DESIGN.md#width)).

- Names still wrap, never cut: the chat header's space name included.
- Shortcuts shown inline in sidebar rows hide under 900 px; they stay in tooltips and the ⌘K panel.
- Two side-by-side columns stack before either gets narrower than 280 px.

## Checklist for UI PRs

Run it on every PR that changes what the user sees, and say in the PR which items you checked with screenshots.

- [ ] One primary (filled) action in each view the PR touches.
- [ ] No zero, empty or "1 of 1" values shown; empty sections hidden.
- [ ] Each name, path or explanation appears once in the view.
- [ ] Names wrap, not cut, at 450 px. No sideways scroll.
- [ ] No raw paths, ids, slugs or Markdown source shown; full values in a `Hint` or Copy.
- [ ] Explanations longer than one line moved to a `Hint`, the options page or the wiki.
- [ ] Shared pieces used: `Button`, `Switch`, `Select`, `SortControl`, `Hint`, `Chevron`, `PathLabel`, row states,
      `PopupFrame`. No new one-off control where one exists.
- [ ] Toggle rows: row opens, only the switch toggles.
- [ ] Spacing on the scale (2, 4, 6, 8, 12, 16, 24, 32, 48).
- [ ] Every action reachable by keyboard; focus visible; Escape closes.
- [ ] Light and dark, before and after shots, at 1400 and 450 px.
- [ ] Reduced motion checked if anything animates.
- [ ] No new `useEffect` or `useLayoutEffect` ([Effects](DESIGN.md#effects)).

## Why

- **Why ⋯ before ⌘K.** A row of four text buttons was the most common clutter in the audit (2026-12-04). ⋯ fixes that
  today with what exists; ⌘K adds the keyboard path on top, and both show one list so nobody learns two.
- **Why a row opens and only the switch toggles.** A row that flips when its name is clicked turns things off by
  accident, and leaves no place to click to read more. macOS System Settings works this way, so it's what people
  expect.
- **Why hide zero values.** Ten "0 runs" rows push the one space with research below the fold. A missing row says
  "nothing here" as clearly, with no reading.
- **Why one-line hints.** Settings pages read as walls of grey text. Apple's own Settings keep the short line and put
  the rest in a footnote or help page; the wiki is ours.
