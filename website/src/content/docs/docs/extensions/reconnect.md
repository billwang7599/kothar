---
title: Reconnect
description: When a turn ends because the connection dropped or a usage limit was hit, wait it out and carry on.
---

**Reconnect** is part of Kothar: always on, with no switch. When a turn ends because the connection dropped or the engine's
service was down, it waits for it to come back and continues the turn where it stopped. When a turn stops at your
account's usage limit, it pauses the chat until the limit resets and continues then. It works for spaces, subagents
and Home.

## How it waits

It checks again after 5 seconds, then waits twice as long each time, up to every 5 minutes. If the connection isn't
back within the longest wait, you get a **Reconnect gave up** notice.

## Usage limits

When a turn hits a usage limit and nothing else takes it past it (such as [Account switching](/docs/extensions/usage-limits/)
moving it to another account), the chat pauses. One quiet line above the message box says when it goes on:

> Paused for usage limit · resumes at 7:31 AM

That's a minute after the time the engine said the limit resets. Kothar only uses what the engine reported; it never
asks a service. If Account switching (1.2.2 or later) is on and another of your accounts or engines resets sooner, the
line shows that time instead. At that time the chat continues where it stopped. A subagent reports to its lead only after that, so
its lead isn't woken early.

- **Resume now** tries at once, such as after you used a free limit reset. If the limit hasn't reset, it pauses again.
- **Cancel** ends the turn as it is. So do **Stop** and sending the chat a message, which then runs instead.
- The pause survives quitting Kothar. If the time passed while Kothar was closed, or while your Mac slept, the chat
  continues within about a minute of it starting or waking, once.
- If the engine didn't say when the limit resets, the line says so, and Kothar tries again after 15 minutes, then
  waits twice as long each time, up to every 2 hours. After 8 tries it stops and tells you.

A paused chat isn't counted on the Home row and shows no amber dot: nothing is waiting on you.

## Settings

**Settings → Agents → Reconnect**:

- **Longest wait (minutes):** 120 by default.

The messages it sends to carry on are under **Prompts** on the same page.
