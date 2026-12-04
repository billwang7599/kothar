---
title: Git
description: The Git tab, which shows what changed in each checkout of a space and reviews its branches.
---

**Git** is a built-in extension, on by default. It adds a **Git** tab to spaces with git folders. It only reads:
it never commits, pushes or merges.

## The Git tab

- **One card per checkout:** the space's own, then each subagent's, with one plain line on how much changed and its
  pull request, if the GitHub CLI (`gh`) is signed in. Hover a card for the git details. A subagent's card counts
  only what that subagent changed, even when its copy sits on top of other work still waiting for your review.
- **Click a card** to open its files and diffs in a large view, where you can mark each file read and **Collapse all**
  or **Expand all**.
- **Run checks** sits at the top of the tab, beside Refresh. It runs your repo's checks and puts each problem on its
  line in the diff.
- **Branches:** under the checkouts, the repo's branches as cards. Branches that build on each other are one card, a
  stack.

## Reviewing branches

Click a branch card to review it, like a pull request, but read from git on your Mac, so it works offline.

- **Whole stack:** a stack opens on all its branches, top first. Each one shows its size and a status: **Ready**,
  **Not pushed**, **Clashes** (its changes conflict with the branch below it) or, with `gh`, **Checks failing**.
  Click one to review it.
- **Overview:** what the branch is for, in its commits' own words, where it stands, and its files. Click a file to jump
  to its changes.
- **Files:** every file's changes in one scroll. Tick a file once you've read it and it folds away. The tick clears if
  the file changes again. **Collapse all** and **Expand all** sit above the files.
- **Commits:** the branch's commits, newest first. Pick one to see only its changes.
- **Try it** switches the space's folder to the branch. The **⋯** menu opens it in Terminal or deletes it.

## Settings

**Settings → Extensions → Git**:

- **Remove merged checkouts:** deletes a space's checkout and its local branch once it's merged, never one with
  uncommitted changes or one a running chat uses. On by default.
- **Custom check commands:** more commands for **Run checks**, one per line, run with `sh` in the repo's root. Any
  `path:line` they print becomes a problem on that line.
- **Run checks after each turn:** after a turn that changed files. Off by default.

Each space also has **Hide whitespace changes** in its Git tab.
