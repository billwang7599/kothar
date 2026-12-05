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

Each chat's **General** tab, in the right sidebar, says which mode its memory uses and how many older messages are
summarized so far, such as "Rolling summary · 32 older messages summarized". Click **Memory** there to open its
settings.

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

Memory is plain files in the chat's folder inside Kothar's main folder: its log (`log.jsonl`) and its summaries. Agents and you can
read them with ordinary tools.
