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

Run it on kothar-ci, where the baseline was recorded; another machine's timings don't compare (bytes do). Timings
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
labelled `kothar-perf`, one PR at a time; others queue. It also builds the PR's base commit in a worktree beside it and
passes it as `--base`, which adds about 7 minutes. Its summary has a table of every number against its baseline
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
