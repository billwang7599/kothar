---
title: Memory
description: How every chat remembers its whole conversation, and how to make it forget.
---

Every chat has its own memory. Memory belongs to the chat, not to a folder, and it comes from **Memory**, one of
Kothar's core features, which is on by default.

## How it works

Each message starts a fresh engine session. Kothar seeds it with a bounded view of the chat: the latest messages in
full, and older ones as short summaries. A short chat goes in whole.

The view comes in two parts, so your engine's prompt cache can do most of the work. The older part stays exactly the
same from message to message, so the engine re-reads it from its cache for a small part of the price. Only the
messages since then are sent new. Every so often, when re-sending those newest messages has cost about as much as
starting over would, Kothar folds them into a fresh older part.

Summaries are written in the background by a cheap model, through your own engine login, so no extra API key is
needed. By default it's the cheapest model an engine you have on offers (such as Haiku); pick another in **Settings →
Engines → More → Summaries**. If your pick can't run (its engine is off or the model is gone), the cheapest runs
instead and Settings says so.

**Settings → Memory → More → Older messages** picks how older messages are kept:

| Mode | What it does |
|---|---|
| **Summary tree** (default) | A line per message and per block, finer toward the present. Agents can zoom back into any line to read the original messages. More detail, many more summary calls. |
| **Rolling summary** | One summary of everything older than the latest messages, rewritten as messages leave the view. Few summary calls. |

If you picked a mode yourself before, Kothar keeps it.

**Messages in full** (same place, default 4) is how many of the latest messages each new session gets word for word,
at least; everything older goes as summaries. You set it on a slider. Fewer makes the agent more forgetful, more costs
more on every message, and an amber line under the slider says so at either end: at 2 (the agent may lose track of what
was just said) and from 15 (about 30% more memory on every message than with 4 in a typical chat, up to about 50%).
It's the default for every chat: change one chat in its **Memory** tab (see below). Subagents take the
number of the chat that started them. It applies to the **Summary tree**; changing it never summarizes anything again,
since summaries are kept per message.

**Summaries at once** (same place, default 3) is how many summary calls run at the same time: one per chat first, then
more for a long chat's backlog, so catching up after a long session is quicker. More uses your usage limit faster; 1
runs one call at a time. A rolling summary always takes one call per chat, since each fold builds on the last.

With Memory off, a fresh session sees only the latest messages that fit.

The **Memory** tab shows what a chat's next session gets of its memory: see below.

## What it costs

Kothar costs less than plain Claude Code on long chats and more on short ones. This is our benchmark's longest chat,
2,000 messages of scripted coding work:

<!-- memory cost graph -->

And all four chats it covers:

<!-- memory cost table -->

**Why long chats cost less.** A plain agent re-reads the whole growing conversation on every message. Kothar's view stays
about the same size, so each message costs about the same however long the chat gets.

**Why short chats cost more.** Every Kothar message starts a fresh session, which pays again to store its setup and its view in
the prompt cache. It takes a long chat to earn that back.

**Why far fewer tokens isn't a far smaller bill.** On the two longest chats Kothar sent 3.6 to 3.7 times fewer tokens,
but most of what plain Claude Code sends is read back from the cache, at about a twentieth of the normal price. More of what
Kothar sends is written to the cache, which costs more than normal input.

### How the test is run

- **The chats** are scripted coding sessions, recorded once. Both sides replay the same messages, tool calls and replies,
  and no model runs during a replay.
- **The price** of each message follows how Anthropic's prompt cache works, at Claude Sonnet 5.5's API prices.
- **Memory's own work is included:** Kothar's background summaries, and plain Claude Code's compaction at its real
  threshold, 167k tokens.
- **Recall came out about even.** Asked for 26 detailed facts at the end of the 500-message chat, Kothar got 25 and 24
  exactly right in two runs, and plain Claude Code 25 in one.

These are early numbers, so read them with this in mind:

- **They're estimates.** The chats are scripted, only Claude Sonnet 5.5 through Claude Code was measured, and tokens are
  counted with an approximate tokenizer.
- **The replies aren't in the totals.** They cost the same on both sides. With them, the savings on the two longest chats
  are about 27% and 29%.
- **Looking things up isn't either.** When an agent opens or searches older messages, that message costs more. One answer
  that needed many old details cost more on Kothar than on plain Claude Code, once plain's history was cached.
- **Compacting sooner can be cheaper.** Set to compact at 40k tokens, plain Claude Code cost $2.01 on the 278-message
  chat, less than Kothar.
- **No long pauses.** The test assumes the cache is still warm at every message. Pauses cost both sides more.
- **On a subscription,** these dollars may not match how your usage limits are counted.

You can rerun it for free, without a Claude account. It needs Node 26, and the second checkout is the memory code these
numbers were measured with; memory has changed a little since, so newer code gives slightly different totals.

```sh
git clone https://github.com/billwang7599/kothar && cd kothar
git worktree add ../kothar-measured b16a5e38
(cd ../kothar-measured && npm ci)
npm ci && cd bench && npm ci
export KOTHAR_DIR=../../kothar-measured
# 38, 278 and 500 messages
npm run replay -- --hardrecall
# 2,000 messages (a few minutes)
npm run replay -- --marathon --only marathon --out results/marathon
```

The full method is in the [benchmark's README](https://github.com/billwang7599/kothar/blob/main/bench/README.md), and
every result, including where Kothar loses, in
[RESULTS.md](https://github.com/billwang7599/kothar/blob/main/bench/RESULTS.md).

## See a chat's memory

The **Memory** tab in the right sidebar starts with **Learned** (see [Learned](#learned)) and **Browse history**, which
opens every message and summary of the chat. Under them, **How memory works** unfolds what the next session will get of
the open chat, and stays unfolded in every chat until you fold it again:

- **Messages in full**: how many of the latest messages go word for word. Under its name it says **Default** while the chat follows Settings, **From the chat that
  started it** in a subagent, or **This chat only** with **Use default** once you've changed it. Its slider changes
  it for this chat alone: one at a time up to 10, then in bigger steps up to 100 (arrow keys, Page Up/Down and
  Home/End work too). From 15 the amber line under it measures this chat's own messages: how much more memory each
  message would send than with 4. A chat whose latest messages are very
  long may fit fewer than you asked for (about 24,000 characters at most); a short note under the row says how many
  went. With **Rolling summary** the row only says how many go in full.
- **The map**: the whole log and how each part reaches the next session.

### What memory holds: the conversation

With **Summary tree**, memory is the conversation: your messages, the agent's replies, subagents' reports and notes
such as a turn that ended early. The agent's tool calls and their output (every command, file read and edit) are
saved, but they're never summarized and never sent with a new message, not even the latest turn's. In a busy chat
that's about three of every four entries, so the counts here are much smaller than the log, and summaries cost about
a quarter of what they would.

When the agent needs an exact command, path or output from an earlier turn, it zooms into that reply with
`tools: true` (see [Zoom, date and search](#zoom-date-and-search)). Messages keep their numbers, so the tool calls show
as gaps between them. Summaries written before this change still apply, so nothing is summarized again.

### Reading the map

It starts with the chat's mode (**Summary tree** or **Rolling summary**) and how many messages of the
conversation it holds (tool calls aren't counted).
Under that, a strip runs across the whole log, from `#0` on the left to the latest message on the right: an estimate,
with one band per way of sending, oldest first, each as wide as its share of the messages (not of the text). Recent
messages are sharp, older ones fade into broader summaries. It's drawn from a few totals, so it costs the same for any
length of chat; the larger window shows the detail.

Then one row per kind of part, a couple of words and a count, such as **Summarized · 12,240**. Point at a row, or move
to it with the keyboard, for one sentence on what it means. With **Show token counts** on (Settings →
Appearance; off by default), each row also gives its size, such as **12.6M chars, sent as ≈8.1k tokens**: those
messages hold 12.6 million characters as written, and the next session gets about 8.1 thousand tokens of them. Tokens
here are a rough count, characters divided by four, not an engine's tokenizer. While the setting is off, the tab and
the larger window show no token or character counts.

| Row | What the session gets |
|---|---|
| **Word for word** | The latest messages, sent as written. Your latest message always goes in full, and so does the agent's reply to it, then the newest messages: every message since the older part was last refreshed, plus the latest **Messages in full** before that (at least that many in all, and at most about 24,000 characters of them). A message over 4,000 characters is cut there, with a note that the agent can `zoom` it for the rest. |
| **Summarized** | Lines the cheap model wrote. Older messages are grouped into blocks that double in size the further back they go (1, 2, 4, 8… messages), so a long chat stays a few hundred lines. If the lines would pass about 48,000 characters, the blocks grow faster. In **Rolling summary** mode, it's the one summary of everything older. |
| **One line each** | Lines no model wrote: a short message in its own words (up to 280 characters), or two short neighbours joined. These need no summary. |
| **Not summarized yet** | Blocks whose summary isn't written yet. Until it is, the session gets a clipped stand-in built from the start of what's inside, marked *not summarized yet: zoom it*, so the agent knows to open it if it matters. |
| **Left out** | Rolling summary only: messages newer than the summary but too far back for the one-line list. The agent sees only that they exist and can zoom them by number. |

**Next session: ≈18k tokens of memory** (with Show token counts on) is the sum of those rows: what this chat's history
adds to the next message, before your instructions, Learned and tools. A short chat that fits says **This chat fits in full**
instead.

**Some older messages aren't summarized yet** (Summary tree only) shows while the next session would get a stand-in for
some older lines. It's a queue, not an error, and it has no count: the tree has a summary for every message, every pair,
every four and so on, about twice as many as the messages, and most of them aren't what the next session reads. The
**Not summarized yet** row says how many messages wait. After each turn, once the chat has been quiet for 2 seconds, a
chat of more than 20,000 characters gets its missing summaries written in the background: the newest chat first, up to
24 blocks (or 60,000 characters) a call, and each block only once both its halves have lines. If a call fails, the next
one sends half as many and the chat waits longer between tries (from 10 seconds up to 10 minutes). A block that fails
three times on its own keeps its stand-in as its line. Meanwhile nothing is lost: the agent gets the stand-in, and
`zoom` always reads the original messages.
The calls use the model picked for summaries, on your own login.

Each row of the tab opens the whole memory in a larger window, at that part:

- **Summary tree:** an explorer of the chat's history. At the top, where you are (**Whole chat** at first), then a bar
  of the stretch you're in, split into at most 16 groups that follow the summary tree's blocks (groups of 1,024
  messages in a chat of 14,000, say). Each group is coloured by how most of it reaches the next session, with the same
  names as the tab. Under the bar, each group's summary, in order.
  - **Zoom in:** click a group on the bar or in the list, or move with the arrow keys and press Enter. Drag across
    several groups on the bar to zoom into all of them at once. Inside a group, its own summary comes first, with the
    `zoom(id, n)` call an agent would use, then its groups.
  - **Messages:** once a stretch is 64 messages or fewer, it lists its messages instead, 20 at a time (**Show 20
    more**). Pick one to read it whole; **Older** and **Newer** step to its neighbours.
  - **Back out:** Esc, Backspace or ⌘↑ goes up one level, and the group you came from stays picked, so the keyboard
    is where you left it. Click any level of the path at the top to jump back to it. At **Whole chat**, Esc closes the
    window.

  Only the groups on screen are read, so the window opens as fast on a chat of 15,000 messages as on one of 200. In a
  narrow window the bar becomes a list.
- **Rolling summary:** the summary and the messages it covers, then the messages after it, one line each, then the
  latest in full. Pick any of them to read it.

A short chat says it fits in full: nothing is summarized yet. The map only reads: it never writes or asks for summaries.

## Learned

Summaries keep what happened, but a rule you gave long ago, such as "never merge without asking", can shrink to a few
words and drop out of sight. An agent only zooms back for something it knows it's missing, and it doesn't know a rule
is gone. **Learned** fixes that: a short list of rules and facts that every session of the chat gets in full, whether
or not the agent thinks to look.

Rules get into Learned two ways:

- **The agent notes a rule.** When you state a rule ("always…", "never…", "from now on…"), a preference or a correction,
  or core context every session needs (what the project is, your role, the stack), the agent calls its `learn` tool
  straight away, with nothing to approve, and files it under a topic. When you change a rule, it replaces the old one,
  and `forget_learned` forgets one you take back or one that's out of date. Ask it to "remember this" and it notes it
  too.
- **Kothar notices rules (if you turn it on).** A little after each turn, the same cheap model that writes summaries
  reads your new messages, each only once, and updates the agent's rules. That's one small model call per turn on
  your own login, so it's off for new installs; turn it on under **Notice rules in new messages** (below). A newer message wins: "actually, do merge #621" replaces
  "never merge" instead of sitting next to it. It never keeps anything that looks like a key, token or password.

Whatever the agent notes or forgets in a turn shows on the quiet **changes line** under its reply, with the files and
notes the turn changed: "Remembered: …" (or "Updated memory", "Forgot") and an **Undo** for each, which takes it back.
Clicking a rule opens it in the Memory tab. Replies from before this kept their old bordered card, which works the same.

Learned is sent to every session, so it stays small. The test for a line is: would a session that doesn't know it get
something wrong, even though you never mention it? "Never merge PRs" and "the project is a TypeScript desktop app"
pass. Events, purchases, plans, dates, one-time personal details and task status don't, such as "started a Spotify
Family plan, billed on the 3rd": memory keeps those, and the agent zooms to them when the topic comes up.

Sessions get Learned right after the chat's own `AGENTS.md`, so your instructions come first and win if they disagree.
A subagent gets the Learned of the chat that started it, then its own.

### Topics, repeats and Tidy

Rules are grouped under a few short **topics**, such as *Talking to you*, *Design*, *PRs & git* or *Project*. The
agent gets them grouped the same way, and the Memory tab shows each topic as its own small list. Rules from before
topics existed sit under **General** until you run Tidy.

Each rule the agent notes is checked once against the rules in its topic (and General), with one call to the cheap
model on your own login. If it repeats a rule or changes one, it takes that rule's place, keeping both sources, so
the same rule doesn't pile up three times. If the check fails, for example because you've hit your usage limit, the
rule is simply kept as noted, with no warning.

Learned is never cut to fit a size, and every session gets the whole list. Once the rules pass about 4,000 characters
(source tags aren't counted), or some are still unsorted, the Memory tab shows a quiet line with **Tidy**. Tidy sorts
unsorted rules into topics, then merges repeats one topic at a time, and shows you the result: how many rules become
how many, each merged rule marked, and the list as it is now, folded underneath. **Keep** writes it (the old list is
saved as `learned-items.before-tidy.md` first). **Discard** leaves everything as it was. Nothing changes until you
pick one, and a waiting result is still there after a restart. A topic whose call fails stays as it was.

### Nothing twice: your instructions come first

Learned never keeps a rule your own instructions (**Settings → Agents → About you**) already say, since every session
gets those anyway. Only those global instructions count, not a folder's `AGENTS.md`.

- **When the agent notes a rule:** a rule your instructions say word for word isn't kept at all. Otherwise the check
  above also reads your instructions, in the same call, and takes the rule out again if they already say it in other
  words. The rule's row on the changes line under the reply says **Already in your instructions**, and its **Undo**
  keeps the rule anyway.
- **When you Tidy:** each topic's call reads your instructions too. Rules they already say are listed under **Leaving
  Learned** in the result, each with a short reason. A rule that disagrees with your instructions is marked
  **Conflicts**: your instructions win, so it goes too, but you see it first. Nothing goes until you press **Keep**,
  and the old list is saved first as usual. A rule your instructions say word for word also offers Tidy on its own.

With no global instructions, all of this works exactly as before. Your instructions add about a quarter of their size
in tokens to each check (characters / 4, cut at 8,000 characters), on the same cheap model.

To mark a message so you can find it again, without sending it to any agent, use
[Bookmarks](/docs/extensions/bookmarks/).

**See and change it** at the top of the chat's **Memory** tab. It holds what the agent noted, as
text, grouped by topic, with its ≈tokens under it while **Show token counts** is on; hover one to see which message it
came from. The header shows how many (and their ≈tokens). **Sort by** orders them Newest, A–Z, or Most tokens
(called **Longest** while token counts are off, as it then goes by length). The agent forgets its own items once
they're out of date. Click one, and its controls open right under it (**Go to message** there opens the message it came from):

- **Forget** removes it. The agent won't note a forgotten item again.
- **Edit** rewrites it, or moves it to another topic (leave the topic empty for General).
- **Move to About you** puts it in **About you** (your rules, which every chat gets). It's then yours, and the agent
  stops managing it.

A space has no instructions of its own, so Learned is where it keeps what you told it. If a space had its own
instructions from before (the old Context tab's **Space instructions**), Kothar moved them into its Learned once, line
by line, and kept the old file beside it as `AGENTS.migrated.md`, so nothing you wrote is lost.

**Turn off** on Learned stops it for the chat, and nothing new is noted either.

In **Settings → Memory**:

- **Remember my rules and preferences** sets whether new chats have Learned on.
- **Notice rules in new messages**, under **More**, turns the background pass on or off. It's off for new installs; installs from
  before it changed keep it as they had it. Off, only the agent's `learn` adds to Learned. While it's on, the
  same row shows:
  - Checkboxes for what it looks for: **Rules and preferences**, **Corrections**, and **Facts about you and the
    project**. Untick one and the model is told to skip that kind.
  - **Edit what counts as a rule…**: opens the text the model gets, which you can edit, with **Reset to default**.
    Your edit is used from the next turn. The reply format it asks for stays fixed, so an edit can't break it.

It's kept as `learned-items.md` in the chat's folder, one `## Topic` heading over each topic's rules (no headings
while there are no topics yet). Chats from before it moved there keep everything: their rules
(from `learned.md`, or from the `pinned.md` they once shared with pinned messages) move in the first time the chat is
opened.

### Pinned is now Bookmarks

Earlier versions had **Pinned**: messages you pinned were sent in full to every session of the chat. It's gone.
Marking a message is now a [bookmark](/docs/extensions/bookmarks/), a place to jump back to that no agent ever sees.
Messages you had pinned became bookmarks the first time each chat opened. For a rule every session should get, tell
the agent (it notes it in Learned), or put it in **About you** if every space should get it.

## Zoom, date and search

Agents get three memory tools:

- `zoom` opens a summary line back up, down to a whole message. A reply comes back on its own; with `tools: true`
  it comes with its turn's tool calls and their output, each cut at 2,000 characters (zoom the call's own number for
  all of it), paged like any long message.
- `date` gives the date and time of a message.
- `search` finds exact words in the chat's whole history: every saved message, tool output included, and every
  summary line. All the words must match, in any case; words in "quotes" must appear together as written. It lists
  the best matches, newest first among equals, each with its message number, date and a short excerpt, so the agent
  can `zoom` straight to it. A match inside a tool call or its output names the reply it belongs to, with the `zoom`
  call (`tools: true`) that shows it. It can narrow to a range of messages.

To find a specific detail, such as a name, an error or a decision, the agent searches first and then zooms into what
it found. If nothing matches, it tries other words, then walks down the summary tree. For broad questions, such as
"what happened last week", it uses `zoom` and `date`.

Summary lines can leave out or reword an exact detail, such as a reason, name, number or path. So the agent treats a
line as a lead, not an answer: before it states an exact detail from the past, it searches for the original message
(or zooms to it) and takes the detail from there. If it can't find it, it says it isn't sure. It doesn't always look:
when a line seems complete, such as a reason that was reworded, the agent can still repeat it. On Kothar's
[memory benchmark](https://github.com/billwang7599/kothar/blob/main/bench/RESULTS.md) this rule helped a little.

Search runs on your Mac over what memory already holds. It makes no model calls and sends nothing anywhere. On a chat
of about 15,000 messages it takes a few milliseconds for a rare word and well under a tenth of a second for common ones.
With **Rolling summary**, it searches the messages only.

A subagent can also read the memory of the chat that started it, as it was when the subagent started: `zoom`, `date`
and `search` each take `parent: true` for that.

## Forget something

Ask an agent to forget something, such as "forget the Q3 budget thing". Its `forget` tool shows a card listing each
message it would remove. Click **Forget** or **Cancel**. With **Allow all** on for the chat, the card is approved
without asking.

Forget removes those messages for good: from the log on disk, their attachments and the chat's memory. Only the chat's
own finished turns can go. A line such as "2 messages forgotten" marks the gap.

## Where it's kept

Memory is plain files in the chat's folder inside Kothar's main folder: its log (`log.jsonl`), its summaries and its
Learned list (`learned-items.md`). Agents and you can
read them with ordinary tools.
