---
title: Memory
description: How every chat remembers its whole conversation, and how to make it forget.
---

Every chat has its own memory. Memory belongs to the chat, not to a folder, and it comes from the built-in
**Memory Tree** extension, which is on by default.

## How it works

Each message starts a fresh engine session. Kothar seeds it with a bounded view of the chat: the latest messages in
full, and older ones as short summaries. A short chat goes in whole.

Summaries are written in the background by a cheap model, through your own engine login, so no extra API key is
needed. By default it's the cheapest model an engine you have on offers (such as Haiku); pick another in **Settings →
Engines → Models → Summaries**. If your pick can't run (its engine is off or the model is gone), the cheapest runs
instead and Settings says so.

**Settings → Extensions → Memory Tree → Older messages** picks how older messages are kept:

| Mode | What it does |
|---|---|
| **Summary tree (zoomable)** (default) | A line per message and per block, finer toward the present. Agents can zoom back into any line to read the original messages. More detail, many more summary calls. |
| **Rolling summary** | One summary of everything older than the latest messages, rewritten as messages leave the view. Few summary calls. |

If you picked a mode yourself before, Kothar keeps it.

**Summaries at once** (same page, default 3) is how many summary calls run at the same time: one per chat first, then
more for a long chat's backlog, so catching up after a long session is quicker. More uses your usage limit faster; 1
runs one call at a time. A rolling summary always takes one call per chat, since each fold builds on the last.

With Memory Tree off, a fresh session sees only the latest messages that fit.

The **⋯ More** menu beside each chat's **Context** heading says which mode its memory uses and how many older messages
are summarized so far, such as "Summary tree · 480 of 600 messages summarized". Pick that line to open Memory Tree's
settings.

## See a chat's memory

The **Memory Tree** tab in the right sidebar shows what the next session will get of the open chat, in two groups:

- **In every message**: **Learned** (see [Pinned](#pinned)), and how many of the latest messages go in full and how
  many older ones go as summaries or one line.
- **In the full history**: the whole log and how each part reaches the next session.

### Reading In the full history

The block starts with the chat's mode (**Summary tree** or **Rolling summary**) and how many messages its log holds.
Under that, a strip runs across the whole log, from `#0` on the left to the latest message on the right, coloured by
how each part reaches the next session. Each part's width is its share of the messages, not of the text.

Then one row per kind of part, such as **Summaries: 12,240 messages, 12.6M chars → 32k sent (~8.1k tokens)**. That
reads: those messages hold 12.6 million characters as written, and the next session gets 32 thousand characters of
them, about 8.1 thousand tokens. Tokens here are a rough count, characters divided by four, not an engine's tokenizer.

| Row | What the session gets |
|---|---|
| **In full** | The latest messages word for word. Your latest message always goes in full, and so does the agent's reply to it, then the newest messages back to about 40,000 characters. A message over 4,000 characters is cut there, with a note that the agent can `zoom` it for the rest. |
| **Summaries** | Lines the cheap model wrote. Older messages are grouped into blocks that double in size the further back they go (1, 2, 4, 8… messages), so a long chat stays a few hundred lines. If the lines would pass about 48,000 characters, the blocks grow faster. In **Rolling summary** mode, it's the one summary of everything older. |
| **One line each** | Lines no model wrote: a short message in its own words (up to 280 characters), or two short neighbours joined. These need no summary. |
| **Not summarized yet** | Blocks whose summary isn't written yet. Until it is, the session gets a clipped stand-in built from the start of what's inside, marked *not summarized yet: zoom it*, so the agent knows to open it if it matters. |
| **Left out** | Rolling summary only: messages newer than the summary but too far back for the one-line list. The agent sees only that they exist and can zoom them by number. |

**Next session: ~18k tokens of memory (72k of 12.7M chars)** is the sum of those rows: what this chat's history adds to
the next message, before your instructions, Pinned and tools. A short chat that fits says **This chat fits in full**
instead.

**8 summaries still to write** (Summary tree only) counts the blocks of the tree, at every size, that have no line yet. It's a queue, not
an error. After each turn, once the chat has been quiet for 2 seconds, a chat of more than 20,000 characters gets its
missing summaries written in the background: the newest chat first, up to 24 blocks (or 60,000 characters) a call, and
each block only once both its halves have lines. If a call fails, the next one sends half as many and the chat waits
longer between tries (from 10 seconds up to 10 minutes). A block that fails three times on its own keeps its stand-in
as its line. Meanwhile nothing is lost: the agent gets the stand-in, and `zoom` always reads the original messages.
The calls use the model picked for summaries, on your own login.

Each row of the tab opens the whole memory in a larger window, at that part:

- **Summary tree:** a chart of the tree. Messages run left to right, oldest first. Each row is a level of the tree:
  blocks of 512 messages at the top, then 256, and so on down. Every block shows the start of its summary. The bottom
  row, **Next session**, is what the next session gets: its summary lines, then the latest messages in full. Colours
  say how each block reaches it: **Sent as a summary**, **Not summarized yet** (a clipped stand-in goes instead),
  **Sent in full**, **Kept for zoom** (not sent, but an agent can zoom into it), or **Summary not written**. Click a
  block, or move with the arrow keys and press Enter, to read its whole summary, its size and the `zoom(id, n)` call an
  agent would use. The blocks inside it light up. **Zoom into messages** lists its original messages, and **Chart this
  block** redraws the chart from that block down. **Latest messages** charts the newest part of the chat, and
  **Whole chat** goes back. In a narrow window the chart becomes a list, grouped by level.
- **Rolling summary:** the summary and the messages it covers, then the messages after it, one line each, then the
  latest in full. Pick any of them to read it.

A short chat says it fits in full: nothing is summarized yet. The map only reads: it never writes or asks for summaries.

## Pinned

Summaries keep what happened, but a rule you gave long ago, such as "never merge without asking", can shrink to a few
words and drop out of sight. An agent only zooms back for something it knows it's missing, and it doesn't know a rule
is gone. **Pinned** fixes that: a short list of messages, rules and facts that every session of the chat gets in full,
whether or not the agent thinks to look.

Things get pinned three ways:

- **You pin a message.** Hover a message, yours or the agent's, and click the pin beside **Copy**. Click it again to
  unpin. A long message is cut to about 500 characters in the list; its number opens it whole, and agents can `zoom`
  to it.
- **The agent notes a rule (Learned).** When you state a rule ("always…", "never…", "from now on…"), a preference or a correction,
  or core context every session needs (what the project is, your role, the stack), the agent calls its `learn` tool
  straight away, with nothing to approve. When you change a rule, it replaces the old one, and `forget_learned` forgets
  one you take back or one that's out of date. Ask it to "remember this" and it notes it too.
- **Kothar notices rules (if you turn it on).** A little after each turn, the same cheap model that writes summaries
  reads your new messages, each only once, and updates the agent's rules. That's one small model call per turn on
  your own login, so it's off for new installs; turn it on under **Notice rules in new messages** (below). A newer message wins: "actually, do merge #621" replaces
  "never merge" instead of sitting next to it. It never keeps anything that looks like a key, token or password.

Pinned is sent to every session, so it stays small. The test for a line is: would a session that doesn't know it get
something wrong, even though you never mention it? "Never merge PRs" and "the project is a TypeScript desktop app"
pass. Events, purchases, plans, dates, one-time personal details and task status don't, such as "started a Spotify
Family plan, billed on the 3rd": memory keeps those, and the agent zooms to them when the topic comes up.

Messages you pin are yours: the cheap model never rewrites, folds or removes them.

Sessions get
Learned, then Pinned, right after the chat's own `AGENTS.md`, so your instructions come first and win if they disagree.
A subagent gets the Pinned and Learned of the chat that started it, then its own.

The agent's rules stay short, about 2,500 characters. Past that, the cheap model folds similar rules together, and a
fold that loses a rule gets it back. If the model can't fit them, you get one warning and nothing is lost: every rule
is still used, new messages are still checked for rules, and it tries again only once the list is shorter (or after a
restart). If the whole list is still too long for a session, the oldest pinned messages are
sent shorter, then as a pointer the agent can `zoom` to. The list itself keeps them as they were.

**See and change it** in two places:

- **Pinned**, under **This space** in the chat's **Context** tab, holds only the messages you pinned, one row each by
  number, such as `#4812`. Hover a number to see the message's first line; click it to open the whole message in the
  chat. **Unpin** on its row removes it (so does the pin beside that message). With **Show token counts** on, each row
  shows its ≈tokens, and the header what they add to every message. Learned isn't listed or counted there.
  With nothing pinned, the row says just **Nothing pinned**, and its switch shows once you pin something.
- **Learned**, under **In every message** in the chat's **Memory Tree** tab, holds what the agent noted itself, as
  text, with the `#number` of the message it came from on one line under it (and its ≈tokens, with **Show token
  counts** on). The header shows how many (and their ≈tokens). **Sort by** orders them Newest, A–Z, or Most tokens
  (called **Longest** while token counts are off, as it then goes by length). Your pinned messages aren't listed or counted there. The agent forgets its own items once they're out of date. Click one, and its controls open right
  under it (its `#number` there opens the message):
  - **Forget** removes it. The agent won't note a forgotten item again.
  - **Edit** rewrites it.
  - **Move to…** puts it in **About you** (your rules, which every chat gets) or this space's **Space
    instructions**. It's then yours, and the agent stops managing it.
- **Turn off**, on Pinned or on Learned, stops that one for the chat. Off on Learned, nothing new is noted either.

In **Settings → Extensions → Memory Tree**:

- **Learned** sets whether new chats have Learned on. Pinned is its own extension, **Pinned**, on by default.
- **Notice rules in new messages** turns the background pass on or off. It's off for new installs; installs from
  before it changed keep it as they had it. Off, only the agent's `learn` adds to Learned. While it's on, the
  same row shows:
  - Checkboxes for what it looks for: **Rules and preferences**, **Corrections**, and **Facts about you and the
    project**. Untick one and the model is told to skip that kind.
  - **What counts as a rule**: the text the model gets, which you can edit, with **Reset to default**. Your edit is
    used from the next turn. The reply format it asks for stays fixed, so an edit can't break it.

It's kept as `pinned.md` in the chat's folder. Chats from before Pinned keep everything: their Learned rules
(`learned.md`) and the messages pinned with the old Pins extension (`pins.json`) move into `pinned.md` the first time
the chat is opened.

## Zoom and date

Agents get two memory tools:

- `zoom` opens a summary line back up, down to a whole message.
- `date` gives the date and time of a message.

A subagent can also read the memory of the chat that started it, as it was when the subagent started.

## Forget something

Ask an agent to forget something, such as "forget the CS343 thing". Its `forget` tool shows a card listing each
message it would remove. Click **Forget** or **Cancel**. With **Allow all** on for the chat, the card is approved
without asking.

Forget removes those messages for good: from the log on disk, their attachments and the chat's memory. Only the chat's
own finished turns can go. A line such as "2 messages forgotten" marks the gap.

## Where it's kept

Memory is plain files in the chat's folder inside Kothar's main folder: its log (`log.jsonl`), its summaries and its
Pinned list (`pinned.md`). Agents and you can
read them with ordinary tools.
