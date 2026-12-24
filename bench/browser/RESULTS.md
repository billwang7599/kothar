# Browser speed bench: results

Full tables: [data/run.md](data/run.md) (raw numbers in [data/kothar-ci.json](data/kothar-ci.json)), where a heavy
read's time goes: [data/axcost.md](data/axcost.md), every DevTools call of one action: [data/trace.md](data/trace.md).

- **Machine:** kothar-ci, Intel Core i5-13500 (8 cores given), 8 GB, Linux; Chrome for Testing 159.0.8154.6
  headless; Node 26.14; 7 rounds, medians unless p95 is named. Run 2026-12-21 under `scripts/ci-lock.mjs browser`.
- **Kothar:** the Browser code at the top of the open PR stack that day (with no-extension connect, self-pairing,
  60 ms post-load quiet). "Kothar" drives Chrome's DevTools port; "Kothar (direct route)" goes through `direct.ts` the
  way it reaches a user's Chrome with no extension. The relay route (Chrome extension) isn't timed: it needs a real,
  paired Chrome.
- **Others, pinned:** `@playwright/mcp` 0.0.88, `chrome-devtools-mcp` 1.17.0, `agent-browser` 0.45.1.
- **Tokens** are characters ÷ 4 everywhere: a rough rule, not a tokenizer.

## Short version

| | Kothar wins | Kothar loses |
|---|---|---|
| Open a page and have its text | Real pages: 1.3–2× faster than all three (HN 785 ms vs 896–1,446) | Small pages: ~2× slower than Playwright and agent-browser (113 vs 53 / 40 ms on /article) |
| Read the page again | Ties or wins on most pages | Python docs: 594 ms vs Playwright's 336 |
| Click | 1.5× faster than DevTools MCP, 3.5–6× faster than Playwright MCP | 2–3× slower than agent-browser (158 vs 62 ms) |
| Type | ~2× faster than DevTools MCP on small pages | 5–10× slower than Playwright MCP (129 vs 15 ms); on heavy pages 645 ms vs Playwright 556, DevTools 245, agent-browser 50 |
| Screenshot | Smallest images; ties on time | DevTools MCP ~13 ms faster |
| New tab | Faster than DevTools MCP | 1.5–3× slower than Playwright and agent-browser |
| Connect | Fastest (70 ms; the MCP servers need 260–360 ms incl. start) | — |
| Tokens per read | 10–100× fewer on big pages (12,000-char cap with a cursor for more) | — |
| Bytes on the wire per read | Small pages | Heavy pages: 4–7× more than Playwright (HN 933 KB vs 187 KB) |

Every tool's click and type effects were on the page when it answered (all 7/7). Kothar never needed an extra read to
see a page's real content; every other tool needs at least one (its open answers with only a title), and on the
`/spa` page Playwright MCP needed 55 more reads and the others 17 before the cards showed. In an agent each of those is
a model turn, which costs seconds, not milliseconds.

## Is the accessibility-tree transfer a real cost on heavy pages? Yes.

On heavy pages it is most of every read, and Kothar pays it on every action, not only on reads.

| Page | Whole Kothar read | getFullAXTree round trip | JSON size Chrome sends | Node parse | Kothar's text building | In-page prototype (one `Runtime.evaluate`) |
|---|---:|---:|---:|---:|---:|---:|
| Hacker News, 544 comments | 581 ms | 442 ms | 12.2 MB | 42 ms | 47 ms | 107 ms |
| Python docs | 577 ms | 537 ms | 14.4 MB | 51 ms | 44 ms | 80 ms |
| GitHub PR, 208 comments | 109 ms | 93 ms | 2.3 MB | 9 ms | 5 ms | 6 ms* |
| IKEA product grid | 33 ms | 26 ms | 0.9 MB | 5 ms | 2.5 ms | 8 ms |
| /spa (3,000 elements) | 100 ms | 85 ms | 2.9 MB | 10 ms | 6 ms | 12 ms |

- 75–93% of a heavy read is Chrome building and sending the full accessibility tree. Kothar's own text building is
  under 10%.
- Kothar then sends only the first 12,000 characters to the agent, so it moves 12–14 MB to keep about 12 KB.
- Building the text in the page cut the read 5–7× on the two heaviest pages (581 → 107 ms, 577 → 80 ms), with about
  the same text (445 K vs 409 K chars on HN). It's a rough prototype in `axcost.ts`, not Kothar's format: *on the GitHub
  PR it found only 5.7 K chars against Kothar's 59 K, so it misses content there and that row isn't a fair
  comparison.
- On the wire the DevTools socket is compressed, so a heavy read is ~0.9 MB (vs Playwright's 0.19 MB, which builds its
  snapshot in the page). The relay route (Chrome extension → native messaging) wasn't measured. Native messaging is
  plain JSON with no compression, so expect the full 12–14 MB per heavy read there. That's a reasoned guess, not a
  measured one.
- Doing the cut in the page would also make `browser_find` cheaper, since it reads the same tree.

Verdict for research item 3: moving page-text building into the page is worth it on heavy pages (about 0.4–0.5 s
saved per read and per action on HN-sized pages, more over the relay). It makes little difference on ordinary pages
(under 1 MB of tree).

## The biggest slowdowns, with where they come from

1. **Every click and type waits at least 120 ms after the action, then reads the whole page again.**
   `extensions/browser/tools.ts:296` (`afterAction`, `ACTION_QUIET_MS = 120` at `tools.ts:31`) waits for 120 ms with
   no network before answering, even when the action set nothing off. The trace shows typing done in 2 ms, then
   122 ms of waiting (`data/trace.md`, "type into Full name"). That is the whole gap to Playwright MCP (15 ms) and
   agent-browser (57 ms) on typing, and most of the gap on clicks.
2. **After each action, the "what changed" answer re-reads the full accessibility tree.** `snapshot.ts:271`
   (`Accessibility.getFullAXTree`) runs again after every click/type to build the diff, so on HN typing costs 645 ms
   (462 ms of it the tree) where agent-browser takes 50 ms. Same cause as the next item.
3. **Heavy-page reads move the whole accessibility tree to Node.** `snapshot.ts:271`: 12–14 MB of JSON per read on
   HN and Python docs, 442–537 ms. See the table above. Playwright MCP is 1.8× faster on Python docs (336 vs 594 ms)
   because it builds its snapshot in the page.
4. **Opening a small page waits for a quiet network after load.** `client.ts:398` (`settle`), called from
   `tools.ts:524` with `LOADED_QUIET_MS = 60` (`client.ts:204`): on `/article` the trace shows `Page.navigate` back in
   85 ms, then ~65 ms of waiting before the read. That's why small pages open in 70–136 ms against Playwright's
   40–128 and agent-browser's 30–115. (This wait is also why Kothar never answers with an empty "Loading…" page, so
   cutting it has a cost.)
5. **The direct route adds 10–17% on heavy pages** (HN read 617 vs 532 ms, open 886 vs 785 ms). Kothar's client talks to a
   local per-space endpoint that `direct.ts` forwards over its one connection to Chrome, so the 12 MB tree crosses an
   extra hop (likely uncompressed on the local side, since `ws` servers don't compress by default; not checked). It's small next to
   items 2–3 and goes away with them.

## Notes on fairness

- Kothar runs inside the bench process; the others are separate processes over MCP stdio (agent-browser is one CLI
  call per action, with its daemon kept warm). In Kothar the engine reaches the tools over MCP too, which isn't
  counted here; that's well under 1 ms.
- The "snapshot" row on `/spa` isn't a like-for-like comparison: the others' first read lands on the "Loading…" shell
  (about 120 chars, 2 ms), while Kothar's open already waited for the cards and reads 3,000 elements. Compare "open →
  loaded page text in hand" instead.
- Kothar's answers are cut at 12,000 characters with a cursor for the rest; the others return the whole page. The
  token numbers compare what an agent gets per call, not the same content.
- An earlier run (deleted) had a 40 ms Nagle delay from the bench's own byte-counting relay on small messages; the
  relay now sets `TCP_NODELAY`, and these numbers are from the fixed run.
- agent-browser failed to type on the IKEA search box in all 7 runs ("No ref on combobox").
