# Results

What the benchmark found so far, comparing Kothar's memory with plain Claude Code. The method is in
[README.md](README.md) and [QUALITY.md](QUALITY.md). Unless a section says otherwise, the numbers come from recordings
in `fixtures/`, so anyone can replay them for free with no Claude account ([set up once](#replay-it-yourself), then the
commands under each section). Where Kothar loses, it says so.

**In short:**

- **Cost:** long chats cost less on Kothar, about 30% less at 500 and at 2,000 messages. Short ones cost more, about
  50% more at 38 messages. Kothar became the cheaper one somewhere between message 136 and 240. In a small live test of
  7 messages, Kothar cost about twice as much.
- **Recall:** about even. Asked for 26 detailed facts, Kothar got 25 and 24 exactly right in two runs, and plain Claude
  Code 25 in one.
- **Work quality:** even, on a test too easy to separate the two.

## Cost

Totals for the whole chat, at Claude Sonnet 5.5's prices:

| Chat | Messages | Plain Claude Code | Kothar | Kothar's cost | Kothar cheaper from |
|---|---|---|---|---|---|
| Short coding session | 38 | $0.27 (1.6M tokens) | $0.41 (1.2M tokens) | **about 50% more** | never |
| Same session, longer | 278 | $4.00 (35.3M) | $3.12 (9.4M) | 22% less | message 167 |
| Hard-recall chat | 500 | $10.68 (96.8M) | $7.60 (26.8M) | 29% less | message 136 |
| Marathon | 2,000 | $41.69 (394.6M) | $28.82 (107.9M) | 31% less | message 240 |

Each message is priced the way Anthropic's prompt cache works ([the cache model](README.md#the-cache-model)). Totals
include memory upkeep: Kothar's background summaries, and plain Claude Code's compaction at its real threshold (167k
tokens).

**Why long chats cost less.** Plain Claude Code re-reads its whole conversation on every message, so each message costs
more as the chat grows. Kothar's view stays about the same size: 12–14k tokens at the end of the marathon, against
plain Claude Code's 65–85k.

**Why short chats cost more.** Every Kothar message starts a fresh session, which pays again to cache its setup and its
memory view. Claude Code also adds about 1,100 tokens of its own to every new session in places Kothar can't move into
the cache (see "The floor" in the [README](README.md)).

**Why the bill doesn't fall as far as the tokens.** At 500 messages Kothar sent 72% fewer tokens, but the whole chat
cost 29% less. Almost everything plain Claude Code sends is the same conversation again, read back from the cache at
about a twentieth of the normal price. Kothar's view changes every few messages, so more of it is written to the cache,
which costs more than normal input. In a long chat, sending so much less outweighs the higher average price.

**Where plain Claude Code can be cheaper.** The replay also runs it with its compaction threshold lowered to 40k, a
setting it doesn't really use. It then costs $2.01 at 278 messages, less than Kothar, because it throws its history
away early. It still recalled the 10 easy facts there; it wasn't tested on detailed ones.

### A very short chat, live

The replay works costs out from a model of the prompt cache. This ran the real thing instead: the same 7 messages, three
times per side, with dollars as Claude Code reported them. The last message asked for 5 facts from earlier.

| Median of 3 runs (lowest–highest) | Plain Claude Code | Kothar |
|---|---|---|
| Cost | **$0.087** ($0.083–0.095) | $0.182 ($0.180–0.183) |
| Input tokens, cached ones included | 350k | **189k** |
| Written to the cache | **6k** | 34k |
| Facts recalled, every run | 5 of 5 | 5 of 5 |

- **Kothar loses clearly on cost:** about twice as much, with no overlap between the runs. It sent 46% fewer tokens but
  wrote over five times as many to the cache, for the reason above: every message is a fresh session.
- **Part of the gap is a head start.** Plain Claude Code's setup was already in the cache at the first message of every
  run. Starting cold would have cost it more.
- **It's small and older:** 3 runs a side on Kothar 0.5.0, with Claude Sonnet 5.5 at low effort. The model picks its own
  tool calls, so the numbers move between runs.
- **It doesn't replay.** Live runs aren't recorded in `fixtures/`. [Run your own](README.md#the-live-check); it uses
  your Claude account.

### Replay it yourself

It needs Node 26. The second checkout is the memory code these numbers were measured with. Kothar's memory has changed a
little since, so replaying today's code gives slightly different totals, and stops with "A model call isn't recorded"
where it asks its models something new. From the repo's folder:

```sh
git worktree add ../kothar-measured b16a5e38
(cd ../kothar-measured && npm ci)
npm ci && cd bench && npm ci
export KOTHAR_DIR=../../kothar-measured
```

Every command on this page runs in `bench/` with that `KOTHAR_DIR`:

```sh
# 38, 278 and 500 messages, with recall graded on recorded answers
npm run replay -- --hardrecall
# 2,000 messages (a few minutes)
npm run replay -- --marathon --only marathon --out results/marathon
```

## Recall

**Easy facts.** The 38-, 278- and 2,000-message chats plant short, distinct facts (a codename, a port, a reviewer).
Both sides keep all of them: plain Claude Code in context, Kothar in its view or one zoom away (at 2,000 messages, 10
of 18 in view and 8 by zoom). Short facts survive summaries well, so these chats say little about detail loss.

**Detailed facts (the hard-recall chat).** 500 messages with 26 detail-heavy facts: exact paths next to look-alikes,
exact wording and numbers, the reason behind a decision, and five decisions that were later reversed. Each side's
model answered once from what that side sends, graded with a rubric written before any answer was recorded.

| 26 detailed facts | Exact | Partly right | Wrong | Didn't know |
|---|---|---|---|---|
| Plain Claude Code | 25 | 1 | 0 | 0 |
| Kothar, first test (flawed, see below) | 20 | 3 | 1 | 2 |
| Kothar, fixed test, before the "dig to originals" change | 24 | 2 | 0 | 0 |
| Kothar, fixed test, with the change, run 1 | 25 | 1 | 0 | 0 |
| Kothar, fixed test, with the change, run 2 | 24 | 2 | 0 | 0 |

- **The first test was unfair to Kothar.** It left out the search tool Kothar always has in real chats and gave it a
  cut-down stand-in for its zoom tool. Every fact Kothar missed was still in its full history; it read one level of
  summaries and stopped. The test now gives Kothar its real memory tools, worded and run by Kothar's own code.
- **The change** tells Kothar that summaries leave out exact paths, numbers and reasons, so it should open the original
  message or say it isn't sure. It made no clear difference here.
- **A weak spot remains.** In every Kothar run, one answer (why a scheduled job skips weekends) gave a summary's
  reworded reason instead of the real one.
- **Cost per answer:** Kothar 80–90k tokens now that it looks things up, against plain Claude Code's 108k.

The first test's answers and the "before the change" run came from earlier versions of the test and of Kothar
(`2cc7f1d5`); the two runs with the change [replay](#replay-it-yourself) from the recordings:

```sh
npm run replay -- --hardrecall                    # Kothar's run 1
npm run replay -- --hardrecall --answer-run 1     # Kothar's run 2
```

A gap of one fact is noise: each side answered only once or twice.

**Tried and not kept: summaries that copy an exact detail or drop it.** To fix that weak spot, we tried a summarizer
rule: copy a reason, name, number, path or quote word for word, or drop it and leave a short pointer such as "cron runs
weekdays (reason given)", never reword it. We re-made the hard-recall chat's summaries with it on the same cheap model
and checked, for free, every summary line covering each of the six facts Kothar had trouble with, and which facts were
still in view at the last message. Two wordings were tried; the goal was no rewording without losing more facts.

| Hard-recall summaries | Facts in view at message 500 (rest one zoom away) | Six problem facts reworded | Pointers left |
|---|---|---|---|
| Kothar's wording (shipped) | **21 of 26** | 3 (cron's reason, the migration file name, the job-id reason) | 8 of 842 lines |
| Try 1: copy or drop | 18 of 26 | **0** | 21 of 849 lines: facts were mostly dropped silently |
| Try 2: copy, or keep a pointer; drop routine requests first | 13 of 26 | 0 | 230 of 866 lines, yet more facts dropped whole |

- **Rewording went away.** In both tries, the reason "Saturday is stocktake" and the file name `0042_import_jobs.sql`
  were copied word for word as far as they went, where Kothar's wording had turned them into "weekend counts
  unreliable" and "0042".
- **But the coarser summaries kept fewer facts.** Told to copy a detail whole or not at all, the summary model mostly
  chose not at all, often dropping the whole fact rather than leaving a pointer. Try 1 dropped four facts from view
  (the job-id format, the error wording, the deploy command, the hash choice) and brought one in (the migration);
  try 2 dropped ten and brought in two (the migration, the token variable). The job-id reversal was gone from every
  summary line in both tries, where Kothar's wording kept it in view. The rule shifts what is kept more than it
  improves it.
- **So the rule isn't in Kothar.** Every fact is still reachable by zoom and search on all three, so recall depends on
  the agent looking, which is what the next change is about.
- **Cost:** re-making the summaries was 1,677 calls to Claude Haiku 5.5, $0.89 as Claude Code reported it ($0.12 of
  that re-recording the 278-message chat, which the replay needs for any change to the summary instructions).

**Kept: "a summary line is a lead, not an answer", measured live.** The agent-side change: before stating an exact
path, number, name, wording or reason from the past, the agent searches for the original message (or zooms to it),
and says it isn't sure if it can't find it. Kothar answered the hard-recall question 5 times with it and 5 times
with the wording it replaced ("zoom down to the message... say you aren't sure"), on the same summaries, view and
harness. Both Kothars show the latest 4 messages in full (Messages in full), so these runs aren't the same view as the
ones in the table above.

| 26 detailed facts, 5 runs each | Exact per run | Exact, all runs | Partly right | Wrong | Didn't know | Look-ups per answer | Tokens per answer (in / out) | Cost, 5 answers |
|---|---|---|---|---|---|---|---|---|
| Plain Claude Code (recorded run) | 25 | - | 1 | 0 | 0 | - | 108k / 2.1k | $0.45 for 1 |
| Kothar, earlier wording | 24, 24, 24, 25, 24 | 121 of 130 | 9 | 0 | 0 | 8.0 searches, 0.2 zooms | 76k / 3.1k | $0.60 |
| Kothar, "lead, not an answer" | 24, 24, 26, 25, 25 | **124 of 130** | 6 | 0 | 0 | 6.6 searches, no zooms | 58k / 2.5k | $0.46 |

The six facts Kothar's summaries lose or reword (exact, of 5 runs):

| Fact | Earlier wording | "Lead, not an answer" |
|---|---|---|
| timeout, token-var, no-zod, job-id | 5 of 5 each | 5 of 5 each |
| migration (full file name `0042_import_jobs.sql`) | 1 of 5 | 3 of 5 |
| cron (the reason: "Saturday is stocktake") | 0 of 5 | 1 of 5 |

- **A small gain, within the noise.** Three more facts right in 130, and one run with all 26 (plain Claude Code's one
  recorded answer had 25). It also answered in fewer rounds and fewer tokens. With 5 runs a side, that's a lean, not
  proof.
- **Never confidently wrong, but still trusting a reworded summary.** No answer on either side was graded wrong. Of
  the "partly right" ones, 5 of 6 (earlier: 8 of 9) were stated as fact: the summary's "weekend counts are
  unreliable" for cron, or the bare number 0042 for the migration. Only one each said it had just the number. The
  agent searched cron only once in 5 runs (that's the run that got it right); when a summary line looks complete, it
  doesn't look further. Four facts were found by search in every run on both sides.
- **Where Kothar still loses:** the cron reason, in 4 of 5 runs. Plain Claude Code's one miss is the same kind (its own
  summary dropped the reason for the lock).
- **Harness fix before grading.** One of the earlier wording's runs asked for a search with the closing tag on a line
  of its own; the test's reader took the request as the final answer (all 26 missing). The reader now accepts that
  form, every other recording reads as before, and the run went on from its recorded call.
- **Usage:** 25 calls to Claude Sonnet 5.5, $1.06 as Claude Code reported it (the summaries and plain Claude Code's
  answer replayed from recordings). These answers aren't committed to `fixtures/`, so this table doesn't replay from
  this repo yet.

## Quality

It asks whether the agent still does the right *work* late in a long chat ([QUALITY.md](QUALITY.md)): at the
hard-recall chat's last message, each side gets 13 small coding tickets in one message (11 that depend on decisions
from the chat, 2 ordinary controls), graded by hidden tests as followed, contradicted or missed. The grader was checked
three ways before any answer was recorded: correct answers score 11 of 11 followed, answers built from the look-alike
traps 11 of 11 contradicted, and empty answers 11 of 11 missed.

| Side | Decisions followed | Contradicted | Missed | Controls working | Said it wasn't sure | Tokens per answer (in / out) |
|---|---|---|---|---|---|---|
| Plain Claude Code | **11 of 11** in every run | 0 | 0 | 2 of 2 | 0 (one run: 1, on a ticket it still got right) | 110k / 10k |
| Kothar | **11 of 11** in every run | 0 | 0 | 2 of 2 | 0 | 134k / 8.5k (median; 3–4 rounds of look-ups) |
| No memory (floor) | 0 of 11 in every run | 0, 0 and 1 | 11, 11 and 10 | 2 of 2 | 5 (4–6) | 4k / 3k |

3 runs per side, layout `all`, Claude Sonnet 5.5 through Claude Code. Rubric fingerprint `2ca774f2f0b1`.

- **No gap.** Both sides followed every decision, including the three that were reversed partway through the chat, and
  never fell for a trap. With no history, the model got none of the 11 right and openly said it couldn't know on 4–6
  of them, so the tickets do depend on the chat. They're just not hard enough to separate the two sides.
- **How Kothar got there.** Its memory view at message 500 doesn't hold these details word for word, so in every run
  it searched its history (18–21 searches and zero to two zooms per run) before writing code. Plain Claude Code had
  them in front of it: its one compaction was at about message 340, and everything after is still in its context.
- **Where Kothar loses here: cost per answer.** Kothar's look-ups are extra rounds, each re-sending its view, so one
  answer took more tokens than plain Claude Code's (134k against 110k) and, once plain's history was in the prompt
  cache, cost more ($0.26–0.44 against $0.11–0.13 as Claude Code reported it; plain's first, uncached answer was
  $0.54). This is the cost of one answer that needs many old details at once; the per-message cost over a whole chat is
  in [Cost](#cost).
- **A harness bug, fixed before grading.** On its first recording, Kothar's side asked for look-ups in forms the test's
  tool-call reader didn't know (`<search>{…}</search>`, an `<invoke>` with no closing tag, and a sentence before the
  calls), so the test took the request itself as the final answer and Kothar would have scored zero. The reader now
  accepts those forms (every earlier recording reads exactly as before), and Kothar's runs continued from their
  recorded first call. The grading rules weren't touched.
- **Usage:** 851k tokens for the whole run (19 calls), against an estimate of 755k and a cap of 1.2M.

What this result can't tell you:

- **One-shot answers.** Each side writes its code in one reply, without running tests or fixing its mistakes.
- **Small numbers.** With 11 tickets, a gap of one or two would be noise. Here there's no gap at all, which means the
  test is too easy at this length rather than that the two are equal everywhere.

Grade it yourself, with no Claude account and the [same set-up](#replay-it-yourself) (the grader runs code the model wrote, so use a throwaway machine):

```sh
npm run quality -- --runs 3 --layout all
```

## What none of this tells you

- **Scripted chats.** Decisions are stated plainly, once or twice. Real chats bury them.
- **Plain Claude Code summarised only once** in the 500-message chat, at message 345, so everything after that was still
  word for word. It used our own summary instructions, which ask it to keep every name and number; Claude Code's real
  ones aren't public and may be less careful. Both may favour it. Detailed facts in much longer chats, where it
  summarises its own summaries again and again, are untested.
- **One model.** Claude Sonnet 5.5 through Claude Code. Other engines and models weren't measured.
- **Approximate token counts.** The replay counts with Anthropic's published tokenizer, which counts current models'
  tokens somewhat low. Both sides are counted the same way, so the comparison holds; absolute numbers are estimates.
- **No idle time.** The replay assumes every message arrives while the cache is still warm. Long pauses cost both
  sides more.
- **Subscription limits.** Anthropic doesn't say how cached tokens count toward a plan's usage limits, so these
  dollar figures may not translate into usage-limit savings.
- **A full context.** Models tend to get less reliable as their context fills up, so Kothar's smaller view might help
  there. Not measured: the quality test ran with plain Claude Code's context at about 110k tokens, and the optional
  `plain-peak` side (its fullest context) was left out to stay within the budget.
