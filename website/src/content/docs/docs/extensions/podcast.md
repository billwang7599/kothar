---
title: Podcast
description: Listen to a research report as a short podcast of two hosts talking it through, made on your Mac.
---

**Podcast** is a community extension with [its own repo](https://github.com/billwang7599/kothar-podcast), MIT licensed.
Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart Kothar. It turns a research report into a short episode, about 6 to 9 minutes,
of two hosts talking it through, so you can listen instead of reading. Everything is made on your Mac: your own engine
writes the script, and a voice on your Mac reads it. Nothing is sent to a voice service.

## Making an episode

Install and turn on **Podcast**, and **Research** too. Then open a finished report from **Research** (⌘⇧D) or from its card
in the chat, and pick **Make podcast**.

A card in the space's chat shows how it's going: writing the script, then recording. You can stop it there, and
**Try again** picks up from the script it already has. When it's done you get a notification, and **Play** opens the
player beside the chat, with the transcript under it.

The player works from the keyboard once you click into it: **Space** plays and pauses, **←** and **→** move 10
seconds, and **<** and **>** change the speed.

Episodes are kept with their space, and deleted with it. Delete one from the **⋯** on its card.

## Voices

- **Natural voices** (on by default) use [Kokoro](https://huggingface.co/hexgrad/Kokoro-82M), a small, free voice
  model that runs on your Mac. The first episode downloads it, about 330 MB in all (the model and the code that runs
  it), and the card shows the progress. It needs npm, which comes with [Node.js](https://nodejs.org). After that, a
  6-minute episode takes about 4 minutes to make.
- With **Natural voices** off, or without npm, your Mac's own voices read it, with nothing to download. They sound
  flatter. The card says when it fell back to them.

Podcast's page in **Settings**, under **Installed**, shows how much space the natural voices take, with a button to delete them. How
the script is written is under **Prompts** on the same page.
