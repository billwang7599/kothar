# Kothar's memory benchmark

How much a coding chat costs in tokens, and whether it still remembers what the user said early on: plain Claude Code
(one long session that compacts itself) against Kothar's memory (a fresh session per message, seeded with a bounded
view of the chat, its older parts as summaries an agent can zoom into).

**Results, with their caveats: [RESULTS.md](RESULTS.md).**

It has three parts:

1. **The replay** (`npm run replay`), the result. It is deterministic: no model runs while it does. It reads frozen
   conversations and recorded model calls and works out, for every message, what each side would send the model.
   Running it twice gives byte-identical output (`npm test` checks). Anyone can rerun it for free, with no Claude
   account.
2. **The quality benchmark** (`npm run quality`, [QUALITY.md](QUALITY.md)): coding tickets late in a long chat,
   graded by hidden tests.
3. **The live check** (`npm run live`), a sanity check. It runs the real Claude engine on your own login: a few
   scripted turns, three times per side, reported as median and spread. It's noisy by nature.

## Setup

The bench is its own npm project inside the Kothar repo, not one of its workspaces. It imports Kothar's memory code
from the repo it sits in, so install both:

```sh
npm ci                  # at the repo root: Kothar's own packages
cd bench && npm ci      # the bench's
npm test                # no model calls
```

**Which Kothar.** Everything imports Kothar's own memory code from this repo; nothing of it is copied here. To
measure another Kothar (an older release, or a branch), point `KOTHAR_DIR` at a checkout of it, for example a git
worktree:

```sh
git worktree add ../kothar-0.5.0 v0.5.0
KOTHAR_DIR=../kothar-0.5.0 npm run replay -- --out results/replay-0.5.0
```

That checkout needs its own `npm ci`. Every report names the Kothar commit it measured. When Kothar's memory code
changes what it asks its summary model, the recorded calls no longer match and the replay stops with `MissingCall`
instead of calling a model: replay the old recordings against the commit they were made on, or record new ones (below).

## The replay

`fixtures/short.jsonl` (38 turns) and `fixtures/long.jsonl` (278 turns) are one scripted coding session in a small
inventory project:

- The user plants 10 facts early: a codename, a staging host and port, a rate limit, a reviewer, a feature flag, an
  error code, a release date, a dev port, a helper's name and its limit, and a preference about exports.
- The work after that is ordinary: reading files, running tests, editing, committing.
- The last three turns ask for the facts back.
- The long session adds 30 rounds of read-only follow-ups before the recall turns. That pushes the chat past the point
  where Kothar starts summarizing.

**The marathon** (`fixtures/marathon.jsonl`, 2,000 turns, `src/marathon.ts`) is for what memory costs over a
long-lived chat. It starts with the same 35 work turns (the first ten facts), then 1,959 generated turns of ordinary
work on a growing project: new modules and functions with tests, reading and explaining code, test runs, greps, data
questions, design discussions, doc comments, commits and quick questions. They're seeded, so the script is the same
every time, but varied, not one block repeated, so summaries behave as on a real chat. Eight more facts are planted
in the middle and late (turns 300 to 1,960), and the last six turns ask for all eighteen. It's opt-in
(`npm run replay -- --marathon`): it needs its own recorded model calls and takes a few minutes.

**The hard-recall chat** (`fixtures/hardrecall.jsonl`, 500 turns, `src/hardrecall.ts`) asks whether memory keeps the
details a summary tends to lose. The marathon's facts are short and distinct, and both sides keep all of them. Here 26
detail-heavy facts are planted early, in the middle and late: exact paths next to near-duplicates, exact wording and
numbers, the reason behind a decision, which of two similar options won, and five decisions that were later reversed.
Distractor turns mention the near-duplicates. The filler is the marathon's generator with heavier tool output (more
file reads, longer test runs), so plain Claude Code compacts once, at turn 345, before the late facts. The last turn
asks for all 26. Recall is graded on real answers: each side's model answers from what that side sends, recorded once,
and the replay grades them with the rubric in `src/hardrecall.ts` (GRADING: exact, partial, wrong, missing), written
before any answer was recorded. Kothar answers with its real memory tools (zoom, search, date: their names,
descriptions and input schemas taken from Kothar's memory extension, run by Kothar's own code) and the instructions
Kothar sends with them; a one-shot call has no tools, so they're offered by text (`src/answer.ts`). It's opt-in:
`npm run replay -- --hardrecall`. Its summaries were recorded against Kothar `2cc7f1d5` (the shorter frozen tail), so
any Kothar with the same summarizer and answer instructions replays them, `b16a5e38` for one, which the published
numbers were measured with ([how to set it up](RESULTS.md#replay-it-yourself)); this repo's memory has changed since, and
other memory code needs new calls. `--answer-run N` (Kothar) and `--plain-run N` (plain Claude Code) pick a repeat of the answer, to see the
spread: 0 is the first, and each other number is its own recording. To record only answers, never a summary, set
`RECORD_ANSWERS_ONLY=1`. An answer call is killed after
10 minutes (`RECORD_ANSWER_TIMEOUT_MS`), a summary call after 2 (`RECORD_CALL_TIMEOUT_MS`); rerun the replay and it
goes on from the calls already recorded.

**The quality benchmark** (`npm run quality`, `src/quality.ts`, [QUALITY.md](QUALITY.md)) asks whether the agent still
does the right *work* late in the chat, not just whether it can state facts: at the hard-recall chat's last turn, each
side gets coding tickets in a small sandbox repo whose correct solution depends on the chat's decisions, graded by
hidden tests (`quality/hidden`). It reuses the chat's recorded summaries; its answers are recorded in
`fixtures/quality-calls.json`.

The script is `src/scenario.ts`. `npm run record:fixture` played it once in a fresh copy of the project, running every
tool call for real, and froze the result. Run it again only if the script changes.

For every turn, the replay builds each side's context:

- **Plain Claude Code** carries the whole history: messages, tool calls and their output. When it passes the
  compaction threshold, the history is replaced by a summary. The replay uses two thresholds: 167k, Claude Code's
  real one, and 40k, lowered to show what compaction does (the marathon uses only the real one; it compacts anyway).
  How its auto-compaction is modelled:
  - **When:** at the start of a turn whose history and new message pass the threshold, counted with the replay's
    tokenizer, without the fixed parts. Real Claude Code also compacts mid-turn and counts the whole request; this
    model compacts a little later, which costs plain Claude Code less, not more.
  - **The summary call:** Claude Code compacts inside the session, so the call is priced as one more request on the
    session's cache (the whole history read back, the compaction request written), plus the summary's output at the
    output price. Its text is recorded once as a one-shot call on the session's model, with `COMPACT_SYSTEM`.
  - **After:** the history is just the summary (with Claude Code's reminder and environment around it, as at a
    session's start). Real Claude Code may also re-attach recently read files; leaving them out costs plain Claude
    Code less.
  - The tokenizer counts code and JSON lower than Claude's own: a compaction at 167k replay tokens was 240k-odd real
    tokens. Both sides are counted the same way, so the comparison holds; the absolute counts are approximate.
- **Kothar** builds the prompt its memory sends: `memoryView` and `seededPrompt`, imported from Kothar. After each
  turn, Kothar's own compactor writes the summaries, as Kothar does while the user reads the reply.

Each turn's row also carries its **memory upkeep**: Kothar's background summary calls made after it (as Claude Code
reported their cost when recorded), and plain Claude Code's compaction at its start. The report's running totals
(after 7, 25, 38, 100, 278, 500, 1,000 and 2,000 messages) include it, and name the message from which a side's
running cost stays below plain Claude Code's (at its real threshold).

Each tool call is one more model call with the context so far. Each call is priced the way Anthropic's prompt cache
works (see [The cache model](#the-cache-model)).

Recall, for each fact at the turn that asks for it:

- **in context:** the fact matches inside what that side sends;
- **by zoom** (Kothar only): it doesn't, but a view line covers its message, and `zoom(id, 1)` gives it whole;
- **lost:** neither.

**Model calls.** The summaries (Kothar's, on its summary model) and Claude Code's compaction summary (on the session's
model) come from `fixtures/model-calls.json`, keyed by a hash of what was asked. They were recorded once with
`npm run record:summaries`. The replay never calls a model: a call that isn't recorded makes it fail.

When Kothar's memory code or the fixtures change, new calls are needed. Run `npm run estimate:summaries` to see how
many, then `npm run record:summaries` to make them. Claude Code's real compaction prompt isn't public, so
`COMPACT_SYSTEM` in `src/replay.ts` asks for the same kind of summary.

Recording replaces any email address in a reply with `user@example.invalid` before saving it: Claude Code tells the
model the user's address, and compaction summaries repeat it. `RECORD_MAX_TOKENS` caps what recording spends, counted
across runs in the file `RECORD_LEDGER` names. If a call hits a usage limit, recording saves what it has
and stops; run it again after the limit resets, and it picks up where it stopped. The marathon needs about 2,750 calls,
mostly Kothar's summaries, about 5M tokens and 3 hours on a single login.

### The cache model

`src/cache-model.ts` prices every model call as Anthropic's prompt cache does, from the requests Claude Code 2.1.319
was seen to send (captured once through a local proxy):

- A request is tools, then system, then messages. Claude Code marks the tools and first system block, the last system
  block (where `--append-system-prompt` ends up), and the last block of the last two messages.
- A marked prefix is written to the cache. A later request, in any session on the same account, reads the longest
  earlier-marked prefix it repeats byte for byte, checked at block boundaries up to 20 before each of its marks.
  Everything after that, up to its last mark, is written again. Prefixes under 1,024 tokens aren't cached.
- On a subscription Claude Code marks everything for an hour. A side's adapter may ask for 5 minutes on its message
  marks (Kothar's does, from its cache-friendly change on: `MESSAGES_CACHE_TTL`).
- Prices are Claude Sonnet 5.5's, fitted to the cost Claude Code reports (52 live turns and two one-shot calls, within
  0.05%), per million tokens: input $2, 5-minute cache write $2.50, 1-hour write $4, cache read $0.10, output $10.
  So a token written to an hour's cache costs 40 times one read back from it.
- Entries never expire in the replay: every message is assumed to come within the cache's lifetime. Long pauses cost
  both sides more in real use.
- Both sides' fixed parts (tools, Claude Code's system prompt with Kothar's instructions on Kothar's side, the
  reminder before the first message and the environment after it) are in every request, as token counts measured
  once (`fixtures/fixed-prefix.json`). The two sides offer the model the same built-in tools.
- Kothar's layout comes from its own code: if it splits its memory view (`splitView`, `memoryInstructionsPart`), the
  stable part ends the system prompt and only the rest goes in the prompt; older Kothar sends the whole view in the
  prompt.
- Output tokens are left out: both sides replay the same frozen replies.

**The floor** (`npm run replay -- --floor`) adds a `kothar-floor` row: Kothar's sessions with no memory at all, each
one only the new message. It isn't a real setting; it's the least a fresh Claude Code session per message can cost,
whatever the memory does. Claude Code 2.1.319 adds about 1,100 tokens of its own to every new session (a reminder
before the first message, the environment note after it), on both sides of Kothar's prompt, so no layout of Kothar's
memory gets them read from the cache. No Claude Code switch moves them ahead of the prompt: tried were
`--exclude-dynamic-system-prompt-sections` (moves more into the first message, not less), `--system-prompt`,
`CLAUDE_CODE_SIMPLE_SYSTEM_PROMPT`, sending the prompt as two messages (`shouldQuery: false` merges them back into
one), and `ENABLE_TOOL_SEARCH=false` (drops the tool names from the environment note but puts ~9k tokens of tool
definitions in every call, which costs more). `CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS` trims ~80 tokens but also the
agent's git guidance.

**Tokens** are counted with `@anthropic-ai/tokenizer`, Anthropic's published Claude tokenizer. Current models tokenize
somewhat differently, so the counts are approximate, but they're the same for both sides.

```sh
npm run replay               # results/replay/: turns.jsonl, recall.jsonl, summaries.jsonl, report.md
npm run chart                # results/replay/chart.png (headless Chrome draws it)
```

## The live check

```sh
npm run live -- --turns 0-5 --repeats 3   # results/live/
npm run live:report
```

- **Plain Claude Code** is one `claude -p` stream-json session. It starts clean the way Kothar starts its sessions: no
  saved session, settings, plugins, hooks or personal MCP servers. Its tool requests are allowed.
- **Kothar** is the real core with its Claude Code adapter, in a temporary garage, with Allow all on. It gets 3 seconds
  to finish starting before the first message (an extension that comes up a moment late would change the instructions
  after it). `KOTHAR_ARM` names its side in the results, so two Kothar versions can share a report.
- Both sides offer the model the same built-in tools: Kothar's defaults (`KOTHAR_TOOLS_OFF`).
- Each run gets a new copy of the project, and the two sides take turns going first.
- The model is Claude Sonnet 5.5 at low effort, on whatever account `claude` is signed in to.
- It stops past `--max-tokens` (3M by default).
- Wrap it in `caffeinate -i` on a Mac, so the Mac doesn't sleep mid-run.

## Rules

- **Tests never call a model.** `npm test` runs the determinism check, the hard-recall rubric, the answer parser and
  the quality grader against its scripted reference answers. CI runs them on every PR.
- **Results stay out of git** (`results/` is ignored); what they showed is written up in [RESULTS.md](RESULTS.md).
- Kothar used to keep a smaller offline bench in `bench/memory/` (synthetic chats, token counts estimated at 4
  characters each, no prices). The replay replaced it; its regression check lives on as
  `extensions/memory/budget.test.ts` in Kothar's own test suite.

## Layout

```
src/scenario.ts        the scripted conversation and its facts
src/project.ts         the throwaway project it works in
src/record-fixture.ts  plays the script once, freezes fixtures/*.jsonl
src/replay.ts          the deterministic replay and its report
src/quality*.ts        the quality benchmark: tickets, grader, runner (QUALITY.md)
quality/               its sandbox repo, hidden tests, and scripted reference answers
src/model-cache.ts     recorded model calls, by hash
src/kothar.ts          which Kothar, and the memory code from it
src/chart.ts           the per-turn chart
src/live.ts            the live check; src/live-report.ts its report
test/                  determinism, rubric, parser and grader tests
RESULTS.md             what the bench found, with caveats
```
