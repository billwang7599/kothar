# Performance

How Kothar's speed is measured and kept from slipping. The rule: every change must match or beat the measured
baseline, and a slowdown blocks it. Why it works this way is in [decisions.md](decisions.md).

`bench/perf/` measures the window in headless Chromium with the CPU slowed 4×, against a throwaway main folder (a
2,000-message chat with code, diffs and shell steps, plus smaller spaces) and the fake engine. It never calls a real
engine or model. Every metric is lower-is-better, and `bench/perf/baseline.json` holds the best each has been.

| Scenario | What it measures |
|---|---|
| `scroll` | Erratic scrolling in the long chat (flicks, momentum, pauses mid-scroll, reversals, older pages loading): frame times, dropped and long frames, long tasks, layouts and style recalcs, frames with loading dots while paused, frames with no message in view, and drift (px the message under the eye moves in the 5 s after scrolling stops away from the bottom) |
| `stream` | A fake reply streaming (`stream.*`), and scrolling up through it as it streams (`scrollWhileStreaming.*`, with drift) |
| `typing` | Keypress to paint in the message box of the long chat |
| `startup` / `intro` | Time to a usable workspace for a set-up user, intro skipped; the intro's frames on its own |
| `open` | Key to paint for ⌘O, ⌘K, Settings, and moving to the next space and back |
| `idle` | Main-thread work per second with nothing happening (CPU not slowed), heap after GC, elements on the page |
| `bundle` | The window's launch JS and CSS, raw and gzipped (no browser) |
| `extensions` | An extension in a process of its own (no browser, CPU not slowed): first use, its idle process's size (resident and its own) and CPU, a call with and without an instant read, and how many of three used once are still running after their idle time (must be 0) |

```sh
npm ci && (cd bench && npm ci)   # bench/ installs Playwright 1.65.2; kothar-ci has its Chromium
npm run perf:check               # builds the UI, runs 5 rounds (~6 min), compares medians, exits 1 on a regression
npm run perf:update              # the same, then lowers each number that improved past its margin; never raises one
cd bench && node perf/check.ts --only scroll,open   # some scenarios only
cd bench && node perf/check.ts --base ~/kothar-base # streaming frame counts against a built checkout of the base, as CI does
```

**On a phone.** `bench/phone/smooth.ts` times what a finger does (sidebars by button and swipe, scrolling, a reply
streaming, the keyboard, opening a space, the first load) in a phone's window with the CPU slowed 4×: each frame's
main-thread work, long tasks, style, layout and paint, and what the socket carried. It has no baseline; run it for two
built checkouts at the same moment and compare. It can't say how many frames a real phone's screen shows.

```sh
cd bench && node phone/smooth.ts --root ~/kothar-base --only button,swipe --runs 3   # and again without --root
```

**The intro.** `bench/perf/intro.ts` times the startup intro frame by frame on a small main folder, a large one, and a
large one whose last quit cut subagents off, with the core in a process of its own: its blocked stretches count too,
since the desktop app runs it on the thread that puts a Mac window's frames on screen. No baseline either; give it two
built checkouts. It needs kothar-ci's fast cores. `--trace <dir>` keeps a Chromium trace and a CPU profile of the core.

```sh
cd bench && node perf/intro.ts --root ~/kothar-base --root .. --runs 3   # ~2 min; --slow 1 for the CPU at full speed
```

Run the suite on kothar-ci, where the baseline was recorded; another machine's timings don't compare (bytes do). Timings
only compare on a quiet machine, so before each scenario the suite waits until at least 85% of the CPU is idle
(`PERF_QUIET_IDLE`), and after 20 minutes (`PERF_QUIET_WAIT`) stops with "machine too busy" rather than a false
regression. The timed run also holds kothar-ci's browser lock alone (`scripts/ci-lock.mjs`): headless browser work
waits while it runs, so wrap any audit or screenshot run there in `node scripts/ci-lock.mjs browser -- <command>`
(the repo's browser scripts take it themselves). Each metric
may be over its baseline by a margin sized from the spread of repeated runs there (`MARGINS` in `bench/perf/check.ts`,
each with its reason).

The streaming frame counts are the exception (`stream.*` and `scrollWhileStreaming.*` dropped and long frames, frame
p50 and p95, long tasks and their time; `bench/perf/paired.ts`). While a reply streams the window's main thread is saturated, so these swing with
the machine, not the code: one job's rounds of the same code read 53 to 212 dropped frames. With `--base <dir>` (a
built checkout of the commit to compare with) the stream scenario runs for that base and for your code alternately,
6 rounds each, and one of these metrics fails only when your median is over the base's median by its margin **and** a
rank test puts your rounds above the base's (p ≤ 0.01). Without `--base` they're shown against `baseline.json` as
"noisy" and don't fail. The CPU time behind them (`scriptMs`, `layoutMs`, `styleMs`, steady within a few percent) keeps
its fixed baseline, so slow creep across many changes still fails there. When a change improves a number, run `perf:update` and commit the new baseline with the change.
If a change truly has to cost something, raise that one number by hand in `baseline.json`, in its own commit, and say
why in the PR.

**On every PR.** The **Perf / perf-timing** check runs the suite (5 rounds) on kothar-ci through a self-hosted runner
labelled `kothar-perf`, one PR at a time; others queue. It also builds the commit it compares with in a worktree beside
it and passes it as `--base`, which adds about 7 minutes. Its summary has a table of every number against its baseline
and limit. It fails on a slowdown that shows twice: a scenario over its limit is measured again (without the base;
the streaming frame counts keep their same-job result), since another job starting mid-run reads as 30–200% worse;
it passes without measuring when only docs changed; and when the machine stays too
busy for 20 minutes it passes with a "Perf not measured" warning, since that isn't a slowdown: re-run the job later.
It runs only for branches in this repo, never for forks. If kothar-ci is down it never blocks: a small job on GitHub's
runners first asks whether the `kothar-perf` runner is online (20 s cap) and, when it isn't, the check passes with
"speed check skipped: test server down" in its summary. A run that loses kothar-ci mid-way passes the same way ("test
server dropped mid-run"); only a measured slowdown, or a step that broke with the server still up, fails. Seeing the
runner needs the `PERF_RUNNER_TOKEN` secret (a fine-grained token with Administration: read on this repo); without it
the check runs as before and waits in the queue while kothar-ci is down. Re-run the workflow once it's back.

## Stacked PRs

A stack is measured once when its top is fast enough (`plan` in `bench/perf/gate.ts`, carried out by
`bench/perf/stack.ts`):

- **The top** (no open PR is based on its branch) is measured against the merge-base with `main`, so its result is
  about the whole stack. A PR with no stack is its own top.
- **A PR below it** isn't measured when an open PR above it, found by following base branches up, has all its commits
  and passed against main. Its check passes with "Not measured: covered by #N at the top of the stack". Only a full
  pass covers: not a busy machine, a server cost that couldn't be measured, a docs-only result or a skipped run.
- **When the top is slower, or couldn't be measured**, the PRs below are each measured against the PR right below them,
  which finds the slow one.
- **A push** gives a PR a new head. If the top doesn't contain it, it's no longer covered; if it's the top that was
  pushed, the top is measured again.

There's one runner and its queue can't be reordered, so jobs never wait for the top's. The decision is made on kothar-ci
when a job's turn comes, and the first of a stack to get there measures the top's code itself; the rest read its result
from `~/.kothar-perf-results` there and finish in seconds. (`perf-gate` waits a minute first, so that a stack opened
or pushed at once is all there.) Re-running a top's job measures it again. PRs from forks are never followed.

What this lets through until the top is looked at closely: a slowdown in one PR that a speed-up elsewhere in the stack
makes up for, and several small ones that together stay within the margins. If only the lower part of a stack is
merged, `main` has a combination that was never measured by itself.

## What the server costs

The checks above cover the window. `bench/perf/server-check.ts` covers Kothar's core, the background server that runs
chats and agents. It never limits how much work there is: running more agents or longer chats may use more CPU and
memory. What it guards is the cost of each unit:

| Numbers | What they measure | Fails when |
|---|---|---|
| `words.*`, `tools.*`, `agents.*`, `send.*`, `summary.*` CPU | CPU for 1,000 more streamed words, one more tool call, one more agent running at once, one message in a short and in a very long chat, summing up one chat | over the base commit's by its margin, in a rank test of core processes run alternately in the same job |
| The same scenarios' counts (`writes`, `reads`, `flushes`, `processes`, `frames`, `sentKB`, `writtenKB`) | Files written and read, waits for the disk (`fsync`, which stops everything else), programs started, messages and bytes sent, per unit | over `server-baseline.json` by its margin |
| `memory.*`, `agents.heapKBEach`, `finished.keptKBEach` | Heap after a collection: per chat, per 1,000 messages, per running agent, and what a finished agent leaves behind | over `server-baseline.json` by its margin |
| `*.growth` | A unit's cost at the largest size over its cost at the smallest: 1 is linear | over a fixed limit |
| `*.blockMs`, `idle.cpuMsPerS` | The longest freeze of the main thread, and CPU with nothing happening | over a fixed limit, or the baseline for idle |

Every cost is the slope between runs of different sizes, so fixed cost cancels out and a bigger total can't fail it. The
core runs in a process of its own with a scripted engine (`server-core.ts`, `server-load.ts`), so the harness's CPU
and memory don't count, and no real engine or model is called.

```sh
cd bench
node perf/server-check.ts --base ~/kothar-base          # the short version, as every PR runs it (~2 min)
node perf/server-check.ts --full --base ~/kothar-base   # more sizes, a fresh core per scenario (12 min)
node perf/server-check.ts [--full] --record             # record that version's baseline again
```

Run the full version at the top of a stack, or when the short one leaves you unsure.

**Each process counts once.** The same code costs up to about 10% more or less in one core process than in another, for
as long as that process lives. So the short version starts three processes a side, each measured twice, and the rank
test compares processes, not rounds: a number fails when all three of the PR's are above all three of the base's (by
chance, at most 1 time in 20) and their median is over the margin too. With one process a side and six rounds in it,
that luck looked like a real difference.

**What the short version can tell.** These were read with one process a side. With the same code on both sides, its medians differed by up to 1.5% for streamed
words, 2% for agents and 7% for tool calls and messages in four runs, and nothing failed. It failed on +19% CPU per streamed word, on
2.5 ms more per message for every 5,000 messages in the chat, and on 8 KB kept per finished agent, each put in on
purpose; twice the agents passed. It can miss a rise smaller than a margin (`RULES` in `server-check.ts`: 8% for words,
12% for tools and agents, 15% for messages, 30% for summaries), and a cost that shows only past its sizes: 45,000 words
in a turn, 900 tool calls, 32 agents, 8,000 messages in a chat. Forced writes to disk (`fsync`) are counted
as `flushes` but not carried out, since how long one takes is the disk's doing: a real freeze is longer by that wait.

**Always the same resources** (`server-env.ts`). kothar-ci has fast and slow cores, and the same work takes about 25%
more CPU time on a slow one: over five rounds of the same code, the CPU per agent varied by 5% on fixed cores and by 29%
without. So the core always gets two fast physical cores, the harness a third, and Node a fixed
heap. Work by others on those cores, or on their other threads, voids a round, which is then run again. When all that
can't be had the result is "not measured", never a pass on less, and a baseline from other resources is never compared
with.
