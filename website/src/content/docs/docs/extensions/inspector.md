---
title: Inspector
description: See exactly what Kothar sent the engine each turn, and what Kothar and extensions did on their own.
---

**Inspector** is a community extension with [its own repo](https://github.com/billwang7599/kothar-inspector), MIT licensed.
Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart Kothar. It shows what Kothar actually sent the engine, so nothing about a
turn is hidden.

## What was sent

Under each of your messages, a folded **What was sent** row holds everything the session got, each part labelled by
who it's from:

- **Instructions:** Kothar's own rules, each extension's prompts, your `AGENTS.md` files and the chat's memory.
- **Message:** what the engine got as the turn's prompt.
- **Tools, how it ran, and what Kothar can't see,** such as the engine's own prompt.

## Activity

The **Activity** tab lists what Kothar and extensions did on their own: model calls (such as memory summaries),
permission answers and the rule behind each, subagents, retries and more.

## Settings

Inspector's page in **Settings**, under **Installed**, once it's installed:

- **Turns to keep:** how many of each chat's latest turns to keep, for both. 30 by default. They're kept in the chat's
  folder, so they go with the chat.
