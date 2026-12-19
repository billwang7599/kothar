---
title: Git
description: The Git tab, which shows what changed in each checkout of a space and reviews its branches.
---

**Git** is a community extension with [its own repo](https://github.com/billwang7599/kothar-git), MIT licensed.
Install it from the Marketplace (⌘⇧X), then **Turn on…** and restart Kothar. It adds a **Git** tab to spaces with git folders. It only reads:
it never commits, pushes or merges.

## The Git tab

- **One card per checkout:** the space's own, then each subagent's worktree, with one plain line on how much changed and its
  pull request, if the GitHub CLI (`gh`) is signed in. Hover a card for the git details. A subagent's card counts
  only what that subagent changed, even when its worktree sits on top of other work still waiting for your review.
- **Click a card** to review it the way you'd review a pull request (see below). Every checkout of the space is
  listed down the side of that view, so you can switch between them.
- **Run checks** sits at the top of the tab, beside Refresh. It runs your repo's checks and puts each problem on its
  line in the diff.
- **Branches:** under the checkouts, the repo's branches as cards. Branches that build on each other are one card, a
  stack.

## Reviewing changes

Every card opens the same review, like a pull request's page but read from git on your Mac, so it works offline.

- **Overview:** what the work is for, in its commits' own words, the checks' results, and its files. A subagent's
  worktree also says what to do with its work. Click a file to jump to its changes.
- **Files:** every file's changes in one scroll, including work not committed yet, which is marked **not committed**.
  Tick a file once you've read it and it folds away. The tick clears if the file changes again. **Collapse all** and
  **Expand all** sit above the files. Click a line to comment on it; **Send** gives all your comments to the space's
  agent in one message.
- **Commits:** shown when there are commits, newest first. Pick one to see only its changes.

A subagent's review shows only what that subagent changed.

## Reviewing branches

Click a branch card to review it the same way.

- **Whole stack:** a stack opens on all its branches, top first. Each one shows its size and a status: **Ready**,
  **Not pushed**, **Clashes** (its changes conflict with the branch below it) or, with `gh`, **Checks failing**.
  Click one to review it.
- **Overview, Files and Commits** work as above, for that one branch, with where it stands against the branch below.
- **Try it** switches the space's folder to the branch. The **⋯** menu opens it in Terminal or deletes it.

## Settings

Git's page in **Settings**, under **Installed**, once it's installed:

- **Remove merged checkouts:** deletes a space's checkout and its local branch once it's merged, never one with
  uncommitted changes or one a running chat uses. On by default.
- **Custom check commands:** more commands for **Run checks**, one per line, run with `sh` in the repo's root. Any
  `path:line` they print becomes a problem on that line.
- **Run checks after each turn:** after a turn that changed files. Off by default.

Each space also has **Hide whitespace changes** in its Git tab.
