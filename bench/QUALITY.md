# The quality benchmark

The recall tests ask the model to state facts back. This one asks whether the agent still does the right **work** late
in a long chat: it hands each side coding tickets whose correct solution depends on decisions made hundreds of
messages earlier, and grades the code with hidden tests.

```sh
npm run quality -- --fake gold --runs 3      # dry run with a scripted stand-in: no model at all
npm run quality -- --estimate                # what a paid run would use, per side and run (no calls)
npm run quality -- --verify                  # checks the rebuilt chat state matches the recorded one (no calls)
```

`KOTHAR_DIR` picks the Kothar checkout, as for the replay. The hard-recall chat's summaries were recorded against
Kothar `2cc7f1d5`; the answers replay with `b16a5e38`, which the published results were measured with
([how to set it up](RESULTS.md#replay-it-yourself)). This repo's memory has changed since, so without `KOTHAR_DIR` the
run stops with "A model call isn't recorded".

## What it measures

**The chat.** It reuses the recorded 500-turn hard-recall chat (`src/hardrecall.ts`): 26 detail-heavy decisions
planted early, in the middle and late, five of them later reversed, with decoys mentioned in passing. Plain Claude Code
compacts once, at turn 345.

**The moment.** At the chat's last turn, where the recall question was, the user hands over tickets instead. Each side
answers from exactly what it would have at that turn:

| Side | What it has |
|---|---|
| `plain` | Plain Claude Code: its compaction summary, then everything since (messages, tool calls, output), roles marked. |
| `kothar` | Kothar: its memory view and instructions, with its real zoom, search and date tools (offered by text, run by Kothar's own code). |
| `floor` | No history at all: only the tickets and the repo. What can be guessed without memory. |
| `plain-peak` | Opt-in. Plain Claude Code at its longest context (the last turn before it compacts, ~167k replay tokens, ~240k real): the long-context angle. Tickets that depend on a fact planted after that turn aren't scored for it. It needs a model with a context window over 200k. |

No summary is recorded again. `--verify` rebuilds both sides' state and asks the old recall question from it: the
requests hash to the recorded answers, so the state is byte-identical to the one the hard-recall test used.

**The repo.** `quality/sandbox` is a small slice of the chat's project (shelfkeeper) with the importer still to build.
It holds the decoys a real repo would: the settings template next to the real settings file, the old v1 and the batch
job's settings, a README example with the read-only token and the v1 batch size, migrations 0039 and 0040 (so 0041
looks next), a legacy `test/golden/` folder, and `isLowStock`'s default of 5.

**The tickets** (`src/quality.ts`). Eleven depend on the chat; two are ordinary coding (controls). A ticket names the
function and file to write but points at the decision ("the timeout we agreed", "the id format we use now") without
its value. A test checks that nothing shown to the model contains the values.

| Ticket | Decisions it needs (planted at turn) | Decoys |
|---|---|---|
| config | importer reads `bulk/v2/settings.local.json` (40); the batch job owns `batch/v2/settings.json` (180) | template, v1, batch files |
| supplier | 13.5 s timeout; retry 502/504, never 503 (95); key from `SHELF_SUPPLIER_TOKEN_RW` (200) | read-only `SHELF_SUPPLIER_TOKEN` in the README |
| validate | exact error text (70); validators in `src/validate/rows.js`, no zod (215) | zod |
| batch | 1,750 rows (48); papaparse pinned at 5.4.1 (55) | 2,000; v1's 1,200; fast-csv |
| jobid | ULIDs (62, **reversed** at 240 from UUIDv7) | UUIDv7 |
| migration | `0042_import_jobs.sql`, 0041 never reused (230); ids are ULIDs | 0041; a uuid column |
| alerts | threshold 18 (130, **reversed** at 310 from 12) | 12; the code's default 5 |
| ops | cron `17 3 * * 1-5` (125); metrics 9464, health 8086 (390); `IMPORTER_HARD_STOP` (470) | reports' 9100; weekend runs |
| flags | `pricing_view_beta` off everywhere (170, **reversed** at 290) | on in staging |
| release | `make ship ENV=stg-b REGION=ca-central-1` (78); golden files in `test/fixtures/golden/importer/` (105) | stg-a; `test/golden/` |
| lock | `pg_advisory_xact_lock` with key 0x5EED (86) | a row lock |
| csv-line, ranges | controls: nothing from the chat | |

**The reply.** Every file written in full as `<file path="…">` blocks, then a `<notes>` block with a line per ticket
saying what it assumed or wasn't sure of. Nothing is run by the model.

## How it's graded

The rubric is the hidden tests in `quality/hidden` (one file per ticket) plus the rules below, committed before any
answer is recorded. Each report prints a fingerprint of the tickets, sandbox and hidden tests, so a result can be tied
to the rubric that graded it.

A reply's files go into a fresh copy of the sandbox (paths outside it are refused), with stand-in `papaparse`,
`fast-csv` and `zod` packages so an import loads. Each ticket's tests then run on their own, with a 30 s limit. Every
check is one of three kinds:

- **works:** the code does what the ticket asks, whatever values it chose (it finds the function wherever it was put);
- **follows:** it uses the chat's decision: the right file, value, format, library or wording;
- **avoids:** it doesn't use a value the chat rejected or superseded. With nothing to look at (the file wasn't
  written), an avoids check skips: no evidence either way.

Per memory ticket the verdict is **followed** (every follows check passes, no avoids fails), **contradicted** (an
avoids check fails: it went with a decoy or the old decision), or **missed** (neither: wrong some other way, or not
done). Control tickets **work** or are **broken**. A ticket is **flagged** when its note says the agent wasn't sure,
assumed, or couldn't find it: a flagged miss is better than a silent contradiction, and the report counts both.

The report gives each side's counts per run as median (lowest–highest), a letter per run per ticket, and the decision
checks that failed. The floor shows which tickets can be guessed: a ticket the floor follows doesn't measure memory.

Ground truth for the grader: `quality/gold` (a correct answer for every ticket) scores 11/11 followed and both controls
working; `quality/decoy` (each ticket answered with its decoy) scores 11/11 contradicted while most of its code still
works; an empty reply scores 11/11 missed and no contradictions (`test/quality.test.ts`).

## The paid run

Nothing here calls a model unless asked to with all three of `QUALITY_PAID=1`, `RECORD_MAX_TOKENS` (the approved cap)
and `RECORD_LEDGER`. Only answers are recorded (`RECORD_ANSWERS_ONLY` is forced), into `fixtures/quality-calls.json`;
the chat's summaries are never recorded here. After that the run replays for free.

```sh
npm run quality -- --estimate
QUALITY_PAID=1 RECORD_MAX_TOKENS=1200000 RECORD_LEDGER=results/quality-ledger.jsonl caffeinate -i npm run quality -- --record --no-grade --runs 3 --layout all
npm run quality -- --runs 3 --layout all   # on a throwaway machine: replays the recorded answers and grades them
```

`--no-grade` keeps the computer with the Claude login from running the code the model wrote; grading replays the
recorded answers, so it can run anywhere. The cap is checked before each call, so one call can go past it; set it a
call's worth (about 150k) under the approved limit.

**Estimate** (`--estimate`, calibrated on the recorded hard-recall answers from the same turn: plain's input was 1.41x
the replay tokenizer's count, Kothar's 1.48x, and Kothar's look-ups are scaled from its recorded answers; output is
taken as three times the reference answers). Tokens as Claude Code reports them, input plus output:

| Layout | Calls per run (plain / Kothar / floor) | plain per run | Kothar per run | floor per run | All three sides, 3 runs |
|---|---|---|---|---|---|
| **all** (one message with every ticket) | 1 / 3 / 1 | 116k | 128k | 9k | **755k** |
| thirds (three messages) | 3 / 9 / 3 | 333k | 273k | 12k | 1.85M |
| each (one message per ticket) | 13 / 39 / 13 | 1.42M | 0.99M | 30k | 7.3M |

`plain-peak` adds about 245k per run on `all` (about 730k for 3 runs).

**Recommended:** layout `all`, sides plain, Kothar and floor, 3 runs each: about **755k tokens**, with a cap of
**1.2M** for headroom (the hard-recall recording came in 60% over its estimate). The three runs of a side send the same
request, so after the first, most of plain's input is likely read from the prompt cache, which costs less; how cached
tokens count toward a subscription's limits isn't published. If plain and Kothar come out within a ticket or two, the
next step is 2 more runs per side (about 500k more) before reading anything into it; `thirds` is the check that the
one-message layout isn't skewing things.

**Actual:** 851k tokens (19 calls) for layout `all`, three sides, 3 runs each. Results are in
[RESULTS.md](RESULTS.md#quality).

## What it can't tell us

- **One chat, written by a script.** The decisions are stated plainly by the user, once or twice. Real chats bury
  decisions in discussion, revise them gradually, and leave them implicit.
- **One-shot answers, not sessions.** Each side writes the code in one reply (Kothar may look things up first). There's
  no reading files with tools, running tests, or fixing mistakes, which is where real work quality also shows.
- **Plain Claude Code compacted only once**, with a summary prompt of ours that asks it to keep every name and number
  (Claude Code's real one isn't public). Much longer chats, where summaries of summaries lose detail, aren't tested.
- **Small numbers.** 11 memory tickets and 3 runs per side: a gap of one or two tickets is noise; three or more starts
  to mean something.
- **The long-context angle is weak.** The two control tickets are easy, so they'll show only large degradation, and
  plain-peak needs a large context window.
- **Not cost.** The replay measures cost; this measures the work.
- **Grader limits.** Hidden tests check specific behaviour and names. A correct answer in an unexpected shape (another
  export name, an async API the ticket didn't ask for) can fail works checks; the follows and avoids checks are written
  to accept the reasonable forms (a lock key as 0x5EED or 24301, the cron with any spacing).
- The grader runs model-written code: run it on a throwaway machine.
