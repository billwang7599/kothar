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
needed.

**Settings → Extensions → Memory Tree → Older messages** picks how older messages are kept:

| Mode | What it does |
|---|---|
| **Summary tree (zoomable)** (default) | A line per message and per block, finer toward the present. Agents can zoom back into any line to read the original messages. More detail, many more summary calls. |
| **Rolling summary** | One summary of everything older than the latest messages, rewritten as messages leave the view. Few summary calls. |

If you picked a mode yourself before, Kothar keeps it.

With Memory Tree off, a fresh session sees only the latest messages that fit.

Each chat's **General** tab, in the right sidebar, says which mode its memory uses and how many older messages are
summarized so far, such as "Summary tree · 480 of 600 messages summarized". Click **Memory Tree** there to open its
settings.

## See a chat's memory

The **Memory Tree** tab in the right sidebar shows what the next session will get of the open chat. A strip runs across
the whole log, oldest on the left, coloured by how each part is sent: **In full**, **Summaries**, **Not summarized
yet** (a clipped stand-in until its summary is written), **One line each**, or **Left out**. Under it, each part
lists how many messages it holds, how many characters they are, and how much the session gets of them, in characters
and rough tokens (about four characters a token).

**Open map** opens the whole memory in a larger window:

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

## Learned

Summaries keep what happened, but a rule you gave long ago, such as "never merge without asking", can shrink to a few
words and drop out of sight. An agent only zooms back for something it knows it's missing, and it doesn't know a rule
is gone. **Learned** fixes that: a short list of standing rules and facts that every session of the chat gets in full,
whether or not the agent thinks to look.

Lines get there on their own, with nothing to approve:

- **The agent pins them.** When you state a rule ("always…", "never…", "from now on…"), a preference, a correction, or
  a lasting fact about you or the project, the agent calls its `pin` tool straight away. When you change a rule, it
  replaces the old line, and `unpin` removes one you take back.
- **Kothar notices them.** A little after each turn, the same cheap model that writes summaries reads your new
  messages, each only once, and updates the list. A newer message wins: "actually, do merge #621" replaces "never
  merge" instead of sitting next to it. It never keeps anything that looks like a key, token or password.

Each line says which message it came from, such as `#4812`, and agents can `zoom` to it. Sessions get Learned right
after the chat's own `AGENTS.md`, so your instructions come first and win if the two disagree. A worker gets its lead's
Learned, then its own.

The list stays short, about 2,500 characters. Past that, the cheap model folds similar lines together. No rule is
dropped: a fold that loses one gets it back.

**See and change it** in the **Learned** section of the chat's **Memory Tree** tab:

- **#number** jumps to the message a line came from.
- Click a line, then:
  - **Edit** rewrites it.
  - **Delete** removes it, and Kothar won't add it back.
  - **Move to instructions** puts it in the chat's `AGENTS.md` or the global one. It's then yours, and the agent stops
    managing it.
- **Turn off** stops Learned for that chat: it isn't sent and nothing new is noted.

In **Settings → Extensions → Memory Tree**:

- **Learned** sets whether new chats have it on.
- **Notice rules in new messages** turns off the background pass, so only the agent's `pin` adds lines.

It's kept as `learned.md` in the chat's folder.

## Zoom and date

Agents get two memory tools:

- `zoom` opens a summary line back up, down to a whole message.
- `date` gives the date and time of a message.

A worker can also read its lead's memory, as it was when the worker started.

## Forget something

Ask an agent to forget something, such as "forget the CS343 thing". Its `forget` tool shows a card listing each
message it would remove. Click **Forget** or **Cancel**. With **Allow all** on for the chat, the card is approved
without asking.

Forget removes those messages for good: from the log on disk, their attachments and the chat's memory. Only the chat's
own finished turns can go. A line such as "2 messages forgotten" marks the gap.

## Where it's kept

Memory is plain files in the chat's folder inside Kothar's main folder: its log (`log.jsonl`), its summaries and its
Learned list (`learned.md`). Agents and you can
read them with ordinary tools.
