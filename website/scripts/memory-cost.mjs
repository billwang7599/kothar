// The numbers behind the Wiki's "What it costs" (src/data/memory-cost.json), taken from the memory benchmark's replay.
// Nothing is drawn by hand or interpolated: every point is a message the replay priced. It needs the bench installed
// (npm ci in bench/) and Node 26. From bench/, with the commands in the Wiki's Memory page run first:
//
//   node ../website/scripts/memory-cost.mjs results/replay/turns.jsonl results/marathon/turns.jsonl
import { readFileSync, writeFileSync } from 'node:fs'
import { fixtureUrl } from '../../bench/src/record-fixture.ts'
import { crossover, cumulative, tokensOf } from '../../bench/src/replay.ts'

// The memory code bench/RESULTS.md was measured with (its KOTHAR_DIR). Change it with the published results.
const KOTHAR = 'b16a5e38'
const CHATS = ['short', 'long', 'hardrecall', 'marathon']
// The chat the graph draws, and how often it takes a point.
const DRAWN = 'marathon'
const STEP = 10
const OUTPUT_USD = 10 / 1e6

const rows = process.argv.slice(2).flatMap((path) => readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line)))
const round = (/** @type {number} */ n) => Number(n.toFixed(4))

/** What the replies cost, the same on both sides, which the replay leaves out of its totals. */
function repliesUsd(/** @type {any} */ chat) {
  const entries = readFileSync(fixtureUrl(chat), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  const written = entries.flatMap((e) => (e.type === 'text.completed' ? [e.text] : e.type === 'tool.started' ? [JSON.stringify(e.input)] : []))
  return round(written.reduce((sum, text) => sum + tokensOf(text), 0) * OUTPUT_USD)
}

const chats = CHATS.map((chat) => {
  const arm = (/** @type {string} */ name) => rows.filter((r) => r.fixture === chat && r.arm === name)
  const [plain, kothar] = [arm('claude-code@167k'), arm('kothar')]
  if (!plain.length || plain.length !== kothar.length) throw new Error(`${chat}: expected the same messages on both sides, got ${plain.length} and ${kothar.length}`)
  const [p, k] = [cumulative(plain), cumulative(kothar)]
  const total = (/** @type {typeof p} */ side) => ({ usd: round(side.at(-1).usd), tokens: side.at(-1).tokens })
  const from = crossover(kothar, plain) ?? null
  const kept = p.map((_, i) => i + 1).filter((n) => n === 1 || n % STEP === 0 || n === from || n === p.length)
  return {
    chat,
    messages: p.length,
    plain: total(p),
    kothar: total(k),
    cheaperFrom: from,
    repliesUsd: repliesUsd(chat),
    ...(chat === DRAWN && { points: kept.map((n) => [n, round(p[n - 1].usd), round(k[n - 1].usd)]) }),
  }
})

const out = new URL('../src/data/memory-cost.json', import.meta.url)
// One chat, and one point, per line.
const text = JSON.stringify({ kothar: KOTHAR, chats }, null, 1).replace(/\[\s+([\d.]+),\s+([\d.]+),\s+([\d.]+)\s+\]/g, '[$1, $2, $3]')
writeFileSync(out, text + '\n')
for (const c of chats) console.log(`${c.messages}: plain $${c.plain.usd.toFixed(2)}, Kothar $${c.kothar.usd.toFixed(2)}, cheaper from ${c.cheaperFrom ?? 'never'}, replies $${c.repliesUsd.toFixed(2)}`)
