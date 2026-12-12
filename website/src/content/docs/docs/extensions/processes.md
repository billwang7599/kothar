---
title: Processes
description: Dev servers, watchers and other long-running commands that keep going between messages.
---

**Processes** is part of Kothar: always on, with no switch. It lets agents run dev servers, watchers and other commands that
keep going after their turn ends.

## How it works

- Agents start one with `start_process`, read what it printed with `read_output`, and stop it with `stop_process`.
  `list_processes` shows what's running, so they reuse one instead of starting it twice.
- A process belongs to the **space**, not the chat that started it. The **Processes** tab lists them, and a row
  opens its output.
- They stop when you or an agent stops them, the space is archived or deleted, or Kothar quits.
- After a restart, the tab still lists the ones Kothar stopped, with **Run again**. Nothing starts again on its own.

While Processes is on, engines' own background shells (such as Claude Code's) are turned off, since those die with the
session.
