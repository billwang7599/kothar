---
title: Subagents
description: How agents hand tasks to subagents, in your folder or each in its own worktree, and how you review their changes.
---

A **subagent** is a chat an agent starts to handle one task beside it. Subagents let a space's lead keep talking with you
while the work runs. Extensions start subagents for their own work too, such as Research.

## How subagents run

By default an agent does the work itself. It starts a subagent only for a task that runs long or can run beside other
work, or when you ask for one. To change that, edit what agents are told (see below).

- The lead starts a subagent with a task, using its `spawn_subagent` tool (the old name, `spawn_worker`, still works). The subagent shows nested under its space in the sidebar, and you can open it to
  watch.
- When a subagent asks for approval or asks you a question, the card waits in its space above the message box, labelled
  with the subagent, and the space's row turns amber. Answer it there or on the Home screen; the subagent's own view
  links to its space.
- When the subagent finishes, its report joins the lead's queue and wakes it. Nothing polls.
- A subagent's reply at the end of its turn is its report, and then the subagent closes. Each subagent is told so, and told to
  wait for tests, builds and checks before it ends its turn.
- Subagents get the same tools as their lead, except starting subagents of their own: a subagent can't start another.

**Settings → Agents → Subagents** sets:

- **Let agents start subagents**.
- **How many at once**: a slider for each chat, from 1 to 10; every subagent counts, an extension's too. The rest wait.
  New installs start at 2; installs from before keep 4 (one saved with no limit shows No limit until you move it).
  Each subagent may get its own worktree of the repo and runs its own session on your login, so a higher limit uses
  more disk space and more of your usage limits at once.

Under **More** on the same page:

- **Own worktree per subagent** (see below).
- **Agents pick models**: off by default. On, an agent can name the model each subagent runs on, from the models your
  engines offer (engines that are on and signed in). A model it names wins over the subagent models and over any
  model list a task's role would use. A model that isn't available is refused, with the ones that are, and nothing
  starts; it never quietly falls back. Off, agents aren't offered a model at all.

**Subagent models**, there too, opens the list of models subagents run, in **Settings → Engines → More → Models for other
work**. Empty, they use the Chat list.

A subagent's own view, which has no message box, names the model it runs on in its bar: "Subagent of Plans · Sonnet ·
view only".

What agents are told about subagents is under **Settings → Agents → More → Prompts**. **Reset** puts back the
default.

## A worktree for each subagent

In a space with git folders, each subagent gets its own git worktree, on a branch of its own (`kothar-subagent/…`).
Subagents running side by side never edit the same files.

- In a folder edited **In the folder** (Settings → General → More → Where agents edit, the default), the lead works in your
  folder and each subagent's worktree is made from its last commit, so edits you haven't committed aren't in it. Merge
  and Squash put its work onto whatever branch your folder has checked out then. If you have uncommitted edits to a
  file it changed, or staged changes, nothing is merged until you commit or stash them; a conflict undoes the merge.
  Either way its branch waits.
- On a folder set to **On a separate branch**, its worktree is made from the space's checkout and merges back into it.

- A space's **Install command** (at the end of its folders panel, from the folder button at the top of the chat, once the space has a folder) runs in each new worktree first, such as `npm ci`. If it
  fails, the subagent stops and its lead is told.
- An agent can start a subagent with a shared checkout for a task that only reads.
- **Own worktree per subagent** in Settings → Agents → Subagents turns this off for every new subagent.

## Review a subagent's changes

When a subagent reports, what it changed comes with the report and waits for your review, right under it, in plain
words: "Changed 4 files (+25 −22) in its own worktree." Only the subagent's own work counts. A subagent that sent its work
for review on a branch of its own, on top of others still waiting, says so: "Changed 4 files (+25 −22). Sent for review
as “Run checks at the top”, on top of 70 earlier changes still waiting."

| Button | What it does |
|---|---|
| **Merge** | Commits what the subagent left uncommitted and merges its branch into the space's branch. A conflict is undone and reported, and the branch keeps waiting. |
| **Squash** | The same, as one commit on the space's branch. |
| **Keep** | Leaves the branch for later. |
| **Discard…** | Throws the changes away. It asks first. |

A subagent that sent its work for review on a branch of its own doesn't offer Merge or Squash: its work goes in through
that review. **Done, remove its worktree** removes the subagent's worktree and keeps the branch it sent. It waits while
anything in the worktree is uncommitted or not pushed yet, and once that branch is pushed with nothing left behind, the
worktree goes by itself. Merge never brings in anything but the subagent's own work: a branch that also holds others' changes
offers only Keep and Discard, and nothing is merged into the space's copy while it's off its own branch.

The lead can do the same with its `review_subagent` tool (the old name, `review_worker`, still works), but Merge,
Squash and Discard wait for you to approve them on a card. A subagent that changed nothing leaves no branch behind.

The **Git** tab shows the space's checkout and then, under **Subagent worktrees**, each subagent's worktree, each as a
card of its own. A subagent's card is titled by the name its task gave it, such as **MEMSPLIT2**, or else by its name,
cut after a whole word when it's long; hover a cut title for the whole name. Beside it, **waiting for your review** means it's done and its changes wait for **Merge**, **Squash**,
**Keep** or **Discard** under its report; **still working** and **kept for later** say the rest. Under the title, one
line says what changed and where it stands, only when that matters: "5 files changed · +63 −15 · not pushed". Its pull
request is the next line while it's open or just merged: "Pull request #763 · open · checks passing". A closed pull
request isn't shown. Comments you haven't sent and
problems the checks found are counted beside the title. A worktree with no changed files of its own but commits on its branch says how far it's
ahead, such as "3 commits ahead of main", and one with only a pull request shows just that. A clean checkout with
neither says **No changes**. A folder that is no
longer a git repo, such as a subagent's checkout whose worktree was pruned, isn't listed. Hover a card for what the
lines leave out: a subagent's whole name, the folder, and the git details, such as the branch, what the changes are
counted against, and commits not pushed or not pulled yet. The round arrow at the top looks at git and the pull
requests again.

The tab lists no files: click anywhere on a card (or Tab to it and press Enter) to open that checkout's files and
diffs in a large view. Once you've written review comments, **Send N comments**, at the foot of the tab, sends them all
to the space's agent in one message.

The large view has the files on the left and a file's diff beside them:

- Each checkout's files fold under its name. **Collapse all** (the arrows above the list) folds every checkout at once;
  once all are folded it becomes **Expand all**.
- The files are one list, committed or not. When some changes are committed and some aren't, **All / By commit** at the
  top splits the list into **Not committed yet** and **Committed since** the branch's start. A file changed both ways
  has a row for each, marked **not committed** and **committed**. Hover a file to see whether it's staged.

- Long runs of unchanged lines fold to one row, such as **⋯ 42 unchanged lines**. Click it to open it.
- Lock files, minified files, source maps, and files `.gitattributes` marks `linguist-generated` or `-diff` start
  folded, with their counts. **Show diff** opens one.
- **Hide whitespace-only changes**, in **⋯** above the list, leaves out lines whose only change is spaces or tabs. The
  space remembers it.
- The **checkmark** above a file's diff ticks it off as read (or press V in its diff), and turns the accent colour.
  Once you've read some, the checkout's status line, on its card and in the large view, counts them ("3 of 7 read"). A
  tick clears if the file changes again, or once the file is no longer in the list.
- Each file's row in the list has its own checkmark, so you can tick files off without opening them; clicking a ticked
  one again takes the tick off.
- **Open in editor** opens the file in the editor you picked in Settings. Click a line's number, or press O on it, to
  open the file at that line.
- **Deleting a comment** you haven't sent shows **Undo** for a few seconds.

**Run checks**, at the foot of the tab or in **⋯** in the large view, runs the repo's own linters and type checkers in its checkout and shows what they
find on the diff:

- It runs ESLint, Biome and `tsc` for JavaScript and TypeScript, Ruff, mypy and Pyright for Python, `cargo clippy` for
  Rust and `go vet` for Go, each only when the repo is set up for it (its config file, or its entry in `package.json`
  or `pyproject.toml`) and the tool is installed, in the repo's `node_modules` or virtualenv or on your `PATH`. Kothar
  never installs anything; a tool the repo uses but you haven't installed is listed as not run. Add your own commands,
  such as `npm run lint`, under **Custom check commands** on Git's page in **Settings**, under **Installed**: any `path:line:col` in what
  they print becomes a problem.
- Checks run only when you click, unless you turn on **Run checks after each turn** there. **Stop checks** ends a run;
  what it found so far is kept. Each tool has a time limit, and one that fails shows its own error, with its output
  under **Details**, while the others' results still show.
- A problem on a line of the diff shows under that line, with the tool and its rule. One inside a folded run is counted
  on the fold's row, and one elsewhere in a changed file is listed under its diff. File rows count them ("2 errors,
  1 warning"), and so do the repo's heading and its block in the tab. Press N in a diff to go to the next problem, or Shift+N to the previous
  one, across files.
- Problems in files the change didn't touch are listed after the files, under **In files this change didn't touch**.
  Kothar doesn't run the checks on the base too, so it can't tell whether the change caused them. Click one to open it
  in your editor at its line.
- **Comment** on a problem, **Comment on all** of a file's, or **Add all as comments** makes them review comments on
  their lines. **Send** then sends them with your other comments; nothing is sent by itself.
- Once files change after a run, its results stay but say **From before the latest change**, with **Run again**. Lines
  may have moved, so the problems are listed, not shown under lines.

## After a restart

A subagent cut off by a quit or crash stays. Its lead gets a report saying so, so it can carry the subagent on or start
another. The subagent stays until it's carried on and reports, or you pick **Remove subagent** in the ⋯ menu of its row
in the sidebar. Its own chat ends with a line saying Kothar closed while it was working.
