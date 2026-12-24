---
title: Artifacts
description: Pages, small apps, diagrams and documents agents make for you, kept per space with every version.
---

**Artifacts** is a community extension with [its own repo](https://github.com/billwang7599/kothar-artifacts), MIT licensed.
Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart Kothar. An artifact is something an agent makes for you to look at, use
or keep: a page or small app, a React component, an SVG, a diagram, a document or a code file. Agents make an
interactive page by default, one you can click, scroll and type in, unless a diagram, document, table or code file
clearly fits better.

## Where you see them

- **Beside the chat:** an artifact shows next to the chat it was made in.
- **In the chat:** each new artifact or version leaves a card. Click it to open the library on that artifact, at that
  version.
- **Expand** (the arrows on a page's card and in its header, or ⌘⇧F, Ctrl+Shift+F elsewhere, also in its Actions list) opens the page filling the window, to use at full size.
  Esc closes it.
- **Open in browser** (the arrow leaving a box) opens a page or SVG in your browser, where it can reach the web. React
  components and diagrams need Kothar to draw them, so they only expand.
- **The library** (⌘⇧A, or **Artifacts** in the left sidebar) opens on the space you're in. **All** lists every
  space's.
- **Every version is kept.** Pick an older one to see it, and **Restore this version** to make it current again.

Artifacts run in a sandbox, offline. A space's **Load files from the internet** switch lets their previews load
scripts, styles, fonts and images from https sites, such as a library from a CDN. They still can't fetch data.

PDFs the space's agents write show in the same lists and open in the library's PDF viewer where they are. Nothing is
copied, and **Remove from Artifacts** leaves the file alone.

## Settings

Artifacts' page in **Settings**, under **Installed**, once it's installed:

- **Make artifacts:** **Only when asked** (the default) or **When useful**, when agents think one would help.

## Tools agents get

`create_artifact`, `update_artifact`, `list_artifacts` and `read_artifact`.
