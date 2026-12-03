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

Memory is plain files in the chat's folder inside Kothar's main folder: its log (`log.jsonl`) and its summaries. Agents and you can
read them with ordinary tools.
