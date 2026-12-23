# Browser speed bench

How fast Kothar's Browser tools are, and how much an agent has to read, against other browser tools for agents: Microsoft's
[Playwright MCP](https://github.com/microsoft/playwright-mcp), Google's
[Chrome DevTools MCP](https://github.com/ChromeDevTools/chrome-devtools-mcp) and Vercel's
[agent-browser](https://github.com/vercel-labs/agent-browser). No model runs: each tool is called the way an agent
calls it (Kothar's tools as the core calls them, the MCP servers over stdio, agent-browser once per action as a shell
command), on the same pages, in the same headless Chrome.

**Results, with where Kothar loses: [RESULTS.md](RESULTS.md).**

The smaller benches in `extensions/browser/bench/` time Kothar's own tools alone (`speed.ts`, `task.ts`); this one
is for comparing with others and for heavy pages.

## What it runs

- `run.ts`: the comparison. Per round, every tool gets a fresh headless Chrome on a throwaway profile, with a byte
  counter between the tool and Chrome's DevTools port, and the tools take turns in a rotating order. Per page: open,
  read (snapshot), find text, screenshot, and the page's clicks and typing; then a new tab. It reports median and p95
  ms per action, the characters each answer gives the agent (tokens ≈ characters ÷ 4, a rough rule, not a tokenizer),
  the bytes that crossed the DevTools connection, how many extra reads an agent needed before the page's real content
  showed, and whether an action's effect was on the page when the tool answered.
- `axcost.ts`: where the time of one Kothar page read goes on each page: Chrome's `Accessibility.getFullAXTree`
  round trip and answer size, Node's `JSON.parse` of it, Kothar's own text building, and an in-page prototype that
  builds the text with one `Runtime.evaluate` instead.
- `trace.ts`: every DevTools call one Kothar action makes, with when it started and how long Chrome took. The gaps
  are Kothar waiting.
- `fetch-real.ts`: saves local copies of heavy real pages (a Hacker News thread, a GitHub pull request, a long Python
  docs page, an IKEA product grid) into `real/`, as rendered DOM with scripts removed and styles inlined.

### The pages

Local test pages (`pages.ts`, generated, the same bytes every run):

| Path | What |
|---|---|
| `/article` | a ~1,000-word article with links |
| `/docs` | a long docs page: 120-link sidebar, 60 sections with code and tables |
| `/form` | a sign-up form; submit fetches (40 ms) and shows a thank-you line |
| `/spa` | an app shell that fetches (120 ms) and renders 600 cards (~3,000 elements), category buttons, filter-as-you-type |
| `/cookie` | a short story under a fixed cookie banner (`role=dialog`) |

Saved real pages (`real/`, from `fetch-real.ts`; `real/manifest.json` records URL, date, size and hash): they're
other sites' pages, so the HTML isn't committed. Fetch them once (any machine that can reach the sites; Hacker News
refuses some server IPs, so fetch on a laptop and copy `real/` over). The bench serves them from 127.0.0.1, and Chrome
can't reach any other host (`--host-resolver-rules`), so their leftover image and font links fail at once, alike for
every tool.

## Running it

It imports Kothar's Browser code from this repo (`extensions/browser/`), so install the repo first, then this folder's
reference tools:

```sh
npm ci                                  # repo root (the Browser code needs ws)
cd bench/browser && npm ci && cd ../..  # Playwright MCP, Chrome DevTools MCP, agent-browser, pinned
CHROME=<a Chrome or Chromium> node bench/browser/fetch-real.ts            # once, where the sites are reachable
CHROME=<…> node bench/browser/run.ts --rounds 7 --out bench/browser/data/<host>.json > bench/browser/data/run.md
CHROME=<…> node bench/browser/axcost.ts --runs 7 > bench/browser/data/axcost.md
CHROME=<…> node bench/browser/trace.ts /real/hn
```

`--tools` picks tools (`kothar,kothar-direct,playwright,devtools,agent-browser`), `--pages` picks `synthetic`, `real`
or `all`. On kothar-ci, wrap each run in `node scripts/ci-lock.mjs browser -- …` ([docs/performance.md](../../docs/performance.md)) and
use its Chromium: `CHROME=/opt/ms-playwright/chromium-1255/chrome-linux64/chrome`.

## What's fair and what isn't

- **Same browser, same pages, same order rules.** Every tool attaches to a Chrome the bench started; none launches its
  own. The order rotates every round.
- **Kothar runs in this process; the others are separate processes** (MCP over stdio, or a CLI per action). In
  Kothar the engine reaches these tools over MCP too, one local JSON message each way, which isn't counted here. It's
  well under a millisecond per call, so it doesn't change any comparison below.
- **Connect** is from nothing to the first answered call: for the MCP servers it includes starting the server
  (shown apart as "server start"), for agent-browser its daemon. Kothar's connection is made once per Kothar run, so
  its connect matters least.
- **"Open → loaded page text in hand"** is what an agent waits for before it can act on a page: Kothar's
  `browser_open` answers with the page's text; the others answer with a title or nothing and need a snapshot after.
  When a snapshot shows the page before its content arrived (the `/spa` page's "Loading…"), the bench reads again
  until the content shows, and counts those extra reads. In a real agent each extra read is a model turn: seconds,
  not milliseconds.
- **Characters ≠ tokens.** Token counts are characters ÷ 4. Kothar cuts a read at 12,000 characters and gives a
  cursor for the rest; the others return the whole page in one answer.
- **Bytes over the connection** are counted on the wire between the tool and Chrome. Chrome and every client here
  agree on WebSocket compression (`permessage-deflate`), so these are compressed bytes; `axcost.ts` shows the JSON
  size Chrome builds and Node parses.
- **The relay route** (Kothar's Chrome extension) isn't timed: it needs the extension loaded and paired in a real
  Chrome. The direct route (Chrome's Remote debugging switch) is timed as "Kothar (direct route)".
