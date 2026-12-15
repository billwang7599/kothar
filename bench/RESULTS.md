# Results

What the benchmark found so far, comparing Kothar's memory with plain Claude Code. The method is in
[README.md](README.md) and [QUALITY.md](QUALITY.md). Every number on this page comes from recordings in `fixtures/`,
so anyone can replay it for free with no Claude account (commands under each section). Where Kothar loses, it says so.

**In short:**

- **Short chats cost more on Kothar.** Long chats cost less. Kothar is built for long-lived chats, and that's the
  trade it makes.
- **Break-even is somewhere around message 136 to 240**, depending on the chat.
- **About 30% cheaper at 500 messages and 31% at 2,000.**
- **About 4× fewer tokens, but not 4× cheaper.** Prompt-cache pricing makes plain Claude Code's re-read tokens cheap.
- **Recall of detailed facts is about even** (25 and 24 of 26 exact, against 25), once the test gave Kothar its real
  tools. A first, flawed run had Kothar at 20.
- **The quality test is built but hasn't been run yet.** There are no quality results.

## Cost

Each message's cost is priced the way Anthropic's prompt cache works, at Claude Sonnet 5.5's prices (see
[The cache model](README.md#the-cache-model)). Totals include memory upkeep: Kothar's background summaries and plain
Claude Code's compaction. Plain Claude Code compacts at its real threshold (167k tokens).

| Chat | Messages | Plain Claude Code | Kothar | Kothar cheaper from |
|---|---|---|---|---|
| Short coding session | 38 | $0.27 (1.6M tokens) | $0.41 (1.2M tokens) | never: **Kothar costs about 50% more** |
| Same session, longer | 278 | $4.00 (35.3M) | $3.12 (9.4M) | message 167 |
| Hard-recall chat | 500 | $10.68 (96.8M) | $7.60 (26.8M) | message 136 |
| Marathon | 2,000 | $41.69 (394.6M) | $28.82 (104.5M) | message 240 |

**Why fewer tokens isn't an equally smaller bill.** Claude charges very different prices for different kinds of input.
Reading something back from the prompt cache costs about a twentieth of normal input; writing to the cache costs more
than normal input. Plain Claude Code sends nearly the same conversation every time, so almost everything it sends is a
cheap cache read. Kothar's memory view changes every few messages, so more of what it sends is written to the cache
at the higher price. At 500 messages plain Claude Code paid about 11¢ per million tokens sent, Kothar about 28¢:
3.6× fewer tokens bought a 29% saving.

**Why Kothar still wins long chats.** Plain Claude Code re-reads its whole conversation on every message, so its
cost per message keeps growing with the chat. Kothar's view stays about the same size (12–14k tokens at the end of
the marathon, against plain Claude Code's 65–85k), so its cost per message stays roughly flat.

**Why it loses short chats.** Every Kothar message starts a fresh session, which pays again to cache its setup and
its memory view. Claude Code also adds about 1,100 tokens of its own to every new session in places Kothar can't move
into the cache (see "The floor" in the README).

**One more honest note:** the replay also has plain Claude Code with its compaction threshold lowered to 40k, a
setting it doesn't really use. That version is cheaper than Kothar at 278 messages ($2.01 against $3.12), because it
throws its history away early. It still recalled the 10 easy facts there; it wasn't tested on detailed ones.

```sh
npm run replay                          # 38 and 278 messages
npm run replay -- --hardrecall          # 500 messages, with recall graded on recorded answers
npm run replay -- --marathon            # 2,000 messages (a few minutes)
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
- **The change** (Kothar is told that summaries leave out exact paths, numbers and reasons, so it should open the
  original message or say it isn't sure) made no clear difference on this test.
- **A weak spot remains.** In every Kothar run, one answer (why a scheduled job skips weekends) gave a summary's
  reworded reason instead of the real one. Kothar found facts by searching and never opened an original message.
- **Cost per answer:** Kothar 80–90k tokens now that it looks things up, against plain Claude Code's 108k.

The first test's answers and the "before the change" run came from earlier versions of the test and of Kothar
(`2cc7f1d5`); the two runs with the change replay from this repo:

```sh
npm run replay -- --hardrecall                    # Kothar's run 1
npm run replay -- --hardrecall --answer-run 1     # Kothar's run 2
```

**Caveats that may favour plain Claude Code:**

- At 500 messages it had compacted only once (at message 345), so everything after that was still word for word.
- Its one summary used our own compaction instructions, which ask it to keep every name and number. Claude Code's
  real ones aren't public and may be less careful.
- Much longer chats, where it summarises its own summaries again and again, weren't tested on detailed facts. That's
  where Kothar, which can always go back to the original messages, should do better, but it's unmeasured.
- Each side answered once or twice: a gap of one fact is noise.

## Quality

> **Quality results: pending.** The quality test ([QUALITY.md](QUALITY.md)) is built and checked with scripted
> answers, but no model has taken it yet. Results go here once the paid run is recorded.

It asks whether the agent still does the right *work* late in a long chat: at the hard-recall chat's last message,
each side gets 13 small coding tickets (11 that depend on decisions from the chat, 2 ordinary controls), graded by
hidden tests as followed, contradicted or missed. The grader was checked three ways: correct answers score 11 of 11
followed, answers built from the look-alike traps 11 of 11 contradicted, and empty answers 11 of 11 missed.

## What none of this tells you

- **Scripted chats.** Decisions are stated plainly, once or twice. Real chats bury them.
- **One model.** Claude Sonnet 5.5 through Claude Code. Other engines and models weren't measured.
- **Approximate token counts.** The replay counts with Anthropic's published tokenizer, which counts current models'
  tokens somewhat low. Both sides are counted the same way, so the comparison holds; absolute numbers are estimates.
- **No idle time.** The replay assumes every message arrives while the cache is still warm. Long pauses cost both
  sides more.
- **Subscription limits.** Anthropic doesn't say how cached tokens count toward a plan's usage limits, so these
  dollar figures may not translate into usage-limit savings.
- **Context quality.** Models tend to get less reliable as their context fills up; Kothar's smaller view might help
  there. Not measured yet (the quality test may show some of it).
