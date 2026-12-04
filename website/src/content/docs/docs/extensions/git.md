---
title: Git
description: The Git tab, which shows what changed in each checkout of a space and opens its diffs.
---

**Git** is a built-in extension, on by default. It adds a **Git** tab to spaces with git folders. It only reads:
it never commits, pushes or merges.

## The Git tab

- **One card per checkout:** the space's own, then each subagent's, with one plain line on how much changed and its
  pull request, if the GitHub CLI (`gh`) is signed in. Hover a card for the git details.
- **Click a card** to open its files and diffs in a large view, where you can mark each file read and **Collapse all**
  or **Expand all**.
- **Run checks** sits at the top of the tab, beside Refresh. It runs your repo's checks and puts each problem on its
  line in the diff.

## Settings

**Settings → Extensions → Git**:

- **Remove merged checkouts:** deletes a space's checkout and its local branch once it's merged, never one with
  uncommitted changes or one a running chat uses. On by default.
- **Custom check commands:** more commands for **Run checks**, one per line, run with `sh` in the repo's root. Any
  `path:line` they print becomes a problem on that line.
- **Run checks after each turn:** after a turn that changed files. Off by default.

Each space also has **Hide whitespace changes** in its Git tab.
