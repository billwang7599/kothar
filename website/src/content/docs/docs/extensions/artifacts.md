---
title: Artifacts
description: Pages, small apps, diagrams and documents agents make for you, kept per space with every version.
---

**Artifacts** is a built-in extension, on by default. An artifact is something an agent makes for you to look at, use
or keep: a page or small app, a React component, an SVG, a diagram, a document or a code file.

## Where you see them

- **Beside the chat:** an artifact shows next to the chat it was made in.
- **In the chat:** each new artifact or version leaves a card. Click it to open the library on that artifact, at that
  version.
- **The library** (⌘⇧A, or **Artifacts** in the left sidebar) opens on the space you're in. **All** lists every
  space's.
- **Every version is kept.** Pick an older one to see it, and **Restore this version** to make it current again.

Artifacts run in a sandbox, offline. A space's **Load files from the internet** switch lets their previews load
scripts, styles, fonts and images from https sites, such as a library from a CDN. They still can't fetch data.

PDFs the space's agents write show in the same lists and open in the library's PDF viewer where they are. Nothing is
copied, and **Remove from Artifacts** leaves the file alone.

## Settings

**Settings → Extensions → Artifacts**:

- **Make artifacts:** **Only when asked** (the default) or **When useful**, when agents think one would help.

## Tools agents get

`create_artifact`, `update_artifact`, `list_artifacts` and `read_artifact`.
