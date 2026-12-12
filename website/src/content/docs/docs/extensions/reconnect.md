---
title: Reconnect
description: When a turn ends because the connection dropped, wait for it to come back and carry on.
---

**Reconnect** is part of Kothar: always on, with no switch. When a turn ends because the connection dropped or the engine's
service was down, it waits for it to come back and continues the turn where it stopped. It works for spaces, subagents
and Home.

## How it waits

It checks again after 5 seconds, then waits twice as long each time, up to every 5 minutes. If the connection isn't
back within the longest wait, you get a **Reconnect gave up** notice.

## Settings

**Settings → Extensions → Reconnect**:

- **Longest wait (minutes):** 120 by default.

The message it sends to carry on is under **Prompts** on the same page.
