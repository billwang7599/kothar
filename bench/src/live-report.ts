// npm run live:report [-- --in results/live]: the live check's report, median and spread over its runs. Noisy: read it
// as a sanity check on the replay, not as the result.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import type { LiveExtra, LiveTurn } from './live.ts'
import { FACTS } from './scenario.ts'

const fmt = (n: number) => Math.round(n).toLocaleString('en-US')
const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2
}
const spread = (values: number[]) => `${fmt(Math.min(...values))}–${fmt(Math.max(...values))}`
const stat = (values: number[]) => `${fmt(median(values))} (${spread(values)})`
const readJsonl = <T>(path: string): T[] => {
  try {
    return readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
  } catch {
    return []
  }
}

export function liveReport(dir: string) {
  const rows = readJsonl<LiveTurn>(join(dir, 'turns.jsonl'))
  const extras = readJsonl<LiveExtra>(join(dir, 'extras.jsonl'))
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  const planted = FACTS.filter((f) => meta.planted.includes(f.id))
  const arms = [...new Set(rows.map((r) => r.arm))]
  const out = ['# Live check (noisy)', '']
  out.push(`- ${meta.model}, effort ${meta.effort}, Kothar ${meta.kothar.version} (${meta.kothar.commit.slice(0, 8)}).`)
  out.push(`- Scripted turns ${meta.turns.join(', ')} plus one recall turn asking ${planted.length} facts; ${Math.max(...rows.map((r) => r.run)) + 1} runs per side.`)
  out.push('- Median over runs, with the lowest and highest in brackets. The model picks its own tool calls each run, so the numbers move.', '')
  out.push('| Side | Runs | Tokens sent (input + cache) | Input | Cache read | Cache write | Output | Cost of turns (USD) | Extra calls (in / out) | Total cost with extra calls (USD) | Facts recalled |')
  out.push('|---|---|---|---|---|---|---|---|---|---|---|')
  for (const arm of arms) {
    const runs = [...new Set(rows.filter((r) => r.arm === arm).map((r) => r.run))]
    const per = (key: keyof LiveTurn) => runs.map((run) => rows.filter((r) => r.arm === arm && r.run === run).reduce((s, r) => s + (r[key] as number), 0))
    const recalled = runs.map((run) => {
      const last = rows.filter((r) => r.arm === arm && r.run === run).at(-1)!
      return planted.filter((f) => f.match.every((re) => re.test(last.reply))).length
    })
    const armExtras = runs.map((run) => extras.filter((x) => x.arm === arm && x.run === run))
    const extraIn = armExtras.map((xs) => xs.reduce((s, x) => s + x.inputTokens, 0))
    const extraOut = armExtras.map((xs) => xs.reduce((s, x) => s + x.outputTokens, 0))
    const extra = extraIn.some((n) => n > 0) ? `${stat(extraIn)} / ${stat(extraOut)}` : '0'
    const usd = (values: number[]) => `${median(values).toFixed(3)} (${Math.min(...values).toFixed(3)}–${Math.max(...values).toFixed(3)})`
    const cost = per('costUsd')
    const totalCost = cost.map((c, i) => c + armExtras[i]!.reduce((s, x) => s + x.costUsd, 0))
    const sent = runs.map((run) => rows.filter((r) => r.arm === arm && r.run === run).reduce((s, r) => s + r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens, 0))
    out.push(`| ${arm} | ${runs.length} | ${stat(sent)} | ${stat(per('inputTokens'))} | ${stat(per('cacheReadTokens'))} | ${stat(per('cacheWriteTokens'))} | ${stat(per('outputTokens'))} | ${usd(cost)} | ${extra} | ${usd(totalCost)} | ${recalled.join(', ')} of ${planted.length} |`)
  }
  out.push('', '## Per turn (median of input + cache read + cache write)', '')
  out.push(`| Turn | ${arms.join(' | ')} |`, `|---|${arms.map(() => '---').join('|')}|`)
  const turns = Math.max(...rows.map((r) => r.turn)) + 1
  for (let t = 0; t < turns; t++) {
    const cells = arms.map((arm) => stat(rows.filter((r) => r.arm === arm && r.turn === t).map((r) => r.inputTokens + r.cacheReadTokens + r.cacheWriteTokens)))
    out.push(`| ${t + 1} | ${cells.join(' | ')} |`)
  }
  return out.join('\n') + '\n'
}

if (import.meta.main) {
  const { values } = parseArgs({ options: { in: { type: 'string', default: 'results/live' } } })
  const report = liveReport(values.in)
  writeFileSync(join(values.in, 'report.md'), report)
  process.stdout.write(report)
}
