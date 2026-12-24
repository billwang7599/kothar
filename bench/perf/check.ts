// The perf ratchet. Runs the suite (run.ts) and compares every metric with baseline.json: a metric worse than its
// baseline by more than its noise margin fails the check. All metrics are lower-is-better.
//
//   node bench/perf/check.ts                     run the suite, compare, exit 1 on any regression
//   node bench/perf/check.ts --from r.json       compare a results file from run.ts --out instead of running
//   node bench/perf/check.ts --update            run (or --from), then lower every number that improved past its margin
//   node bench/perf/check.ts --only bundle       one part only (bundle needs no browser; CI runs it on every PR)
//   node bench/perf/check.ts --summary s.md      also write the comparison as a Markdown table (the PR check's summary)
//   node bench/perf/check.ts --base ../base      judge the streaming frame counts against this built checkout of the
//                                                base commit, run in the same job (paired.ts); the PR check does this
//
// Exit codes: 0 nothing worse, 1 a metric is worse than its baseline, 75 the machine stayed too busy to measure (not a
// result: the PR check reports it as "not measured" rather than as a slowdown).
//
// --update never raises a number: a metric that got worse keeps its baseline (and still fails the check). A new metric
// is added at what it measured. To raise one on purpose (a feature that has to cost something), edit baseline.json by
// hand in its own commit and say why in the PR, so the raise is reviewed rather than slipped in by a command.
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { hostname } from 'node:os'
import { execFileSync } from 'node:child_process'
import { ALPHA, isPaired, pairedRows, type PairedRow } from './paired.ts'

const BASELINE = new URL('./baseline.json', import.meta.url)
const args = process.argv.slice(2)
const flag = (name: string) => args.includes(`--${name}`)
const option = (name: string) => {
  const i = args.indexOf(`--${name}`)
  return i >= 0 ? args[i + 1] : undefined
}

/**
 * How far a metric may be over its baseline before it counts as worse: the larger of a fraction of the baseline and
 * a fixed amount. The first matching rule wins. Sizes come from the spread of 5 runs of the suite on kothar-ci
 * (headless Chromium, CPU slowed 4×, other jobs on the machine): each rule sits a little above the worst spread seen
 * between medians of 3 runs, so a check fails on a real change, not on a busy machine.
 */
export const MARGINS: { test: RegExp; fraction: number; floor: number; why: string }[] = [
  // Bytes are exact: the same source builds the same files.
  { test: /^bundle\./, fraction: 0, floor: 0.5, why: 'build output is deterministic; 0.5 KB absorbs rounding only' },
  // Must stay at zero or go down: the reader's view moving by itself, blank rows, or loading dots while paused.
  { test: /driftPx$/, fraction: 0, floor: 1, why: 'sub-pixel rounding only; any real drift is a bug' },
  // Still bimodal. scroll.blankFrames came mostly from the final fling asking for page after page (16–23) while the
  // first was still waiting to be drawn, which left ~45 frames with no message in view. With one page at a time each
  // way (chat.tsx pageAsked), 9 of 12 runs show 0 and the rest 7–25, when the fling outruns a page that's waiting to
  // be drawn. A run with no blank frames draws real rows during the flings, so its layoutMs and styleMs read higher than a
  // blank one's (on kothar-ci 2026-12-22: blank runs ~495 ms layout, ones with none ~535); compare like with like.
  // Half again of the baseline while it's high; at 0 the floor allows 2 frames of clock slack.
  { test: /(blankFrames|pausedDotsFrames)$/, fraction: 0.5, floor: 2, why: 'bimodal today; 2 frames of slack once at 0' },
  // Extensions in processes of their own (extension-process.ts), no browser, not slowed. Idle ones must all be stopped.
  { test: /^extensions\.leftRunning$/, fraction: 0, floor: 0, why: 'an idle extension left running is a leak; must stay 0' },
  { test: /^extensions\.idleBusyMsPerS$/, fraction: 0, floor: 7, why: 'it sleeps on its socket; CPU is read in 10 ms ticks over 3 s, so two ticks of slack' },
  { test: /^extensions\.idle\w*MB$/, fraction: 0.1, floor: 3, why: 'a fresh Node process: resident size moves a few MB between runs' },
  { test: /^extensions\.firstUseMs$/, fraction: 0.35, floor: 10, why: 'starting a process on a shared machine; medians seen within ~15%' },
  { test: /^extensions\.call\w*Us$/, fraction: 0.4, floor: 15, why: 'a socket round trip on a shared machine; medians seen within ~25%' },
  // Frame times at 60 Hz move in whole frames (16.7 ms) when the machine is busy.
  { test: /frameP50$/, fraction: 0.1, floor: 2, why: 'p50 sits on the 16.7 ms frame; small jitter only' },
  { test: /frameP95$/, fraction: 0.25, floor: 17, why: 'one frame of slack: p95 jumps a whole frame on a busy machine' },
  { test: /(droppedFrames|longFrames|longTasks|dotsFrames)$/, fraction: 0.35, floor: 4, why: 'counts of rare events, spread seen up to ~30%' },
  { test: /longTaskMs$/, fraction: 0.35, floor: 60, why: 'sum of long tasks, spread seen up to ~30%' },
  // Renderer counters: depend on how many frames ran, so they move with timing too.
  { test: /(layouts|styleRecalcs|idleLayouts|idleStyleRecalcs)$/, fraction: 0.2, floor: 5, why: 'follow frame count, spread seen up to ~15%' },
  { test: /(layoutMs|styleMs|scriptMs)$/, fraction: 0.3, floor: 20, why: 'CPU time under a 4× throttle on a shared machine' },
  { test: /(busyMsPerS|idleBusyMsPerS)$/, fraction: 0.3, floor: 3, why: 'CPU time under a 4× throttle on a shared machine' },
  // Popups and space switches: a few frames at 4×; one run in five lands two frames later.
  { test: /^open\./, fraction: 0.25, floor: 34, why: 'two frames of slack: one run in five lands two frames late' },
  { test: /keyToPaint/, fraction: 0.25, floor: 8, why: 'two frames per key; half a frame of slack' },
  { test: /Ms$/, fraction: 0.25, floor: 20, why: 'wall time to paint, slowed 4×; spread seen up to ~20%' },
  { test: /heapMB$/, fraction: 0.05, floor: 1, why: 'after a forced GC the heap is steady within ~2%' },
  { test: /domNodes$/, fraction: 0.05, floor: 50, why: 'what is drawn depends a little on where scrolling settled' },
]

export const marginOf = (name: string) => MARGINS.find((m) => m.test.test(name)) ?? { fraction: 0.25, floor: 1, why: 'default' }
export const allowed = (name: string, base: number) => {
  const m = marginOf(name)
  return base + Math.max(Math.abs(base) * m.fraction, m.floor)
}

type Baseline = { recorded: Record<string, unknown>; metrics: Record<string, number> }

export type Paired = { head: Record<string, number>[]; baseRuns: Record<string, number>[] }

/**
 * Every metric against its baseline. The streaming frame counts (paired.ts) swing with a saturated main thread, not
 * with the code, so they gate only against the base commit measured in the same job (`paired`): their row's base is
 * that run's median and `p` its rank test. Without a same-job base they're shown against the fixed baseline as
 * "noisy" and never fail on their own; their CPU-time neighbours (scriptMs, layoutMs, styleMs) still gate there.
 */
export function compare(baseline: Record<string, number>, measured: Record<string, number>, paired?: Paired) {
  const same = new Map<string, PairedRow>(paired ? pairedRows(paired.head, paired.baseRuns, allowed).map((r) => [r.name, r]) : [])
  const rows = Object.keys({ ...baseline, ...measured }).sort().map((name) => {
    const base = baseline[name]
    const now = measured[name]
    const pair = same.get(name)
    if (pair) return { name, base: pair.base, now: pair.head, limit: pair.limit, p: pair.p, fixed: base, status: pair.worse ? ('worse' as const) : pair.head < pair.base ? ('better' as const) : ('same' as const) }
    if (base === undefined) return { name, base, now, limit: undefined, status: 'new' as const }
    if (now === undefined) return { name, base, now, limit: undefined, status: 'missing' as const }
    const limit = allowed(name, base)
    if (isPaired(name) && now > limit) return { name, base, now, limit, status: 'noisy' as const }
    const status = now > limit ? ('worse' as const) : now < base ? ('better' as const) : ('same' as const)
    return { name, base, now, limit, status }
  })
  return { rows, failed: rows.filter((r) => r.status === 'worse' || r.status === 'missing') }
}

/**
 * The baseline after an update: a number is lowered to what was measured only when it improved by more than its
 * margin, so a lucky quiet run doesn't set a bar the next ordinary run fails; smaller gains add up until they pass it.
 * New metrics are added; none is ever raised.
 */
export function ratchet(baseline: Record<string, number>, measured: Record<string, number>, limitOf = allowed) {
  const next: Record<string, number> = { ...baseline }
  for (const [name, now] of Object.entries(measured)) {
    if (!(name in baseline)) next[name] = now
    else if (now < baseline[name] - (limitOf(name, baseline[name]) - baseline[name])) next[name] = now
  }
  for (const name of Object.keys(next)) if (next[name] > (baseline[name] ?? Infinity)) throw new Error(`refusing to raise ${name}`)
  return next
}

export const BUSY_EXIT = 75

/** The scenario that measures a metric, so a failing one can be measured again on its own. */
export const scenarioOf = (name: string) => (name.startsWith('scrollWhileStreaming.') ? 'stream' : name.split('.')[0])

/**
 * A slowdown has to show twice. Another job can start on kothar-ci during a scenario (the quiet wait runs only before
 * it), and that reads as 30–200% worse. So the scenarios behind failing timed metrics are measured again, and only a
 * metric over its limit both times fails; one over only once is shown as noise. Bytes are exact and aren't re-run, and
 * the streaming frame counts keep their first result: they're judged against the base commit run in the same job
 * (paired.ts), or else shown as noisy, never against one run.
 */
export function confirm(first: ReturnType<typeof compare>, second: ReturnType<typeof compare>, rechecked: string[]) {
  const failedFirst = new Set(first.failed.map((r) => r.name))
  const again = new Map(second.rows.map((r) => [r.name, r]))
  const rows = first.rows.map((r) => {
    if (!rechecked.includes(scenarioOf(r.name)) || isPaired(r.name)) return r
    const s = again.get(r.name) ?? { ...r, now: undefined, status: 'missing' as const }
    const bad = (x: { status: string }) => x.status === 'worse' || x.status === 'missing'
    if (bad(s) && failedFirst.has(r.name)) return s
    if (bad(s) || failedFirst.has(r.name)) return { ...s, status: 'noise' as const, first: r.now }
    return s
  })
  return { rows, failed: rows.filter((r) => r.status === 'worse' || r.status === 'missing') }
}

type Row = ReturnType<typeof compare>['rows'][number] | ReturnType<typeof confirm>['rows'][number]
const pOf = (r: Row) => ('p' in r ? r.p : undefined)
const sameJob = (r: Row) => pOf(r) !== undefined

function table(rows: Row[]) {
  const fmt = (n: number | undefined) => (n === undefined ? '—' : String(Math.round(n * 10) / 10))
  const lines = rows.map((r) => `${r.status === 'worse' || r.status === 'missing' ? '✗' : r.status === 'better' ? '↓' : r.status === 'new' ? '+' : r.status === 'noisy' || r.status === 'noise' ? '~' : ' '} ${r.name.padEnd(38)} ${fmt(r.base).padStart(9)} → ${fmt(r.now).padStart(9)}   (limit ${fmt(r.limit)}${sameJob(r) ? `, same-job base, p ${pOf(r)!.toFixed(3)}` : r.status === 'noisy' ? ', noisy: gates only against a same-job base' : ''})`)
  return ['  metric                                  baseline       now', ...lines].join('\n')
}

const num = (n: number | undefined) => (n === undefined ? '—' : String(Math.round(n * 10) / 10))

/** The comparison as Markdown for a PR check's summary: what failed first, then every metric against its baseline. */
export function markdown(rows: Row[], failed: Row[]) {
  const mark = { worse: '❌ worse', missing: '❌ not measured', better: '⬇️ better', same: '✓', new: '➕ new', noisy: '〰️ noisy, not gated', noise: '⚠️ over once, not twice (noise)' } as const
  const why = (r: Row) => (sameJob(r) ? `base commit's median this job ${num(r.base)}, rank test p ${pOf(r)!.toFixed(3)} ≤ ${ALPHA}` : `baseline ${num(r.base)}; ${marginOf(r.name).why}`)
  const head = failed.length
    ? `### ❌ Slower than the baseline: ${failed.length} metric${failed.length === 1 ? '' : 's'}\n\n${failed.map((r) => `- \`${r.name}\`: ${num(r.now)} > limit ${num(r.limit ?? r.base)} (${why(r)})`).join('\n')}\n\nIf this cost is on purpose, raise that number in \`bench/perf/baseline.json\` in its own commit and say why in the PR.`
    : `### ✓ No metric worse than the baseline (${rows.filter((r) => r.status === 'better').length} better)`
  const lines = rows.map((r) => `| \`${r.name}\`${sameJob(r) ? ' †' : ''} | ${num(r.base)} | ${num(r.now)} | ${num(r.limit)} | ${mark[r.status]}${sameJob(r) ? ` (p ${pOf(r)!.toFixed(3)})` : ''} |`)
  const paired = rows.some(sameJob)
    ? `\n† Streaming frame counts swing with the machine, so they're compared with the base commit run in this same job, alternating, ${ALPHA * 100}% rank test (bench/perf/paired.ts): Baseline is the base's median here, and a row fails only when it's over its limit and the test says the PR's rounds really sit higher.\n`
    : rows.some((r) => r.status === 'noisy')
      ? `\n〰️ Streaming frame counts swing with the machine; they gate only against the base commit run in the same job (\`--base\`), so over the fixed baseline they're shown, not failed.\n`
      : ''
  return `${head}\n\nLower is better. A metric fails when it's over its limit (baseline plus its noise margin) twice: a scenario that fails is measured again, and \`Now\` is that second run.\n\n| Metric | Baseline | Now | Limit | |\n|---|--:|--:|--:|---|\n${lines.join('\n')}\n${paired}`
}

export const busyMarkdown = (message: string) =>
  `### ⚪ Not measured: the test machine stayed busy\n\n${message}\n\nThis isn't a slowdown and doesn't block the PR. Re-run this job once kothar-ci is quiet to get the numbers.\n`

async function main() {
  const baseline: Baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : { recorded: {}, metrics: {} }
  const from = option('from')
  const summary = option('summary')
  // --only bundle,scroll: just those scenarios, compared against just their part of the baseline.
  const only = (option('only') ?? '').split(',').filter(Boolean)
  const runs = Number(option('runs') ?? 3)
  const measure = async (scenarios: string[], base: string) => {
    try {
      return await (await import('./run.ts')).runSuite(runs, scenarios, base)
    } catch (e) {
      if ((e as { code?: string })?.code !== 'PERF_MACHINE_BUSY') throw e
      console.log(`Not measured: ${(e as Error).message}`)
      if (summary) writeFileSync(summary, busyMarkdown((e as Error).message))
      process.exit(BUSY_EXIT)
    }
  }
  const results = from ? JSON.parse(readFileSync(from, 'utf8')) : await measure(only, option('base') ?? '')
  const measured: Record<string, number> = results.metrics
  if (!Object.keys(measured).length) throw new Error('the suite measured nothing')
  const scope = only.length ? Object.fromEntries(Object.entries(baseline.metrics).filter(([name]) => only.some((o) => name.startsWith(`${o}.`) || (o === 'stream' && name.startsWith('scrollWhileStreaming.'))))) : baseline.metrics
  const first = compare(scope, measured, results.paired)
  let { rows, failed }: { rows: Row[]; failed: Row[] } = first
  // Measured again without the base: the streaming frame counts keep their first, same-job result (confirm).
  const recheck = [...new Set(first.failed.filter((r) => !isPaired(r.name)).map((r) => scenarioOf(r.name)))].filter((s) => s !== 'bundle')
  if (!from && recheck.length) {
    console.log(table(first.rows))
    console.log(`\nOver the limit in ${recheck.join(', ')}; measuring ${recheck.length === 1 ? 'it' : 'them'} again to rule out a busy machine…\n`)
    ;({ rows, failed } = confirm(first, compare(scope, { ...measured, ...(await measure(recheck, '')).metrics }), recheck))
  }
  console.log(table(rows))
  if (summary) writeFileSync(summary, markdown(rows, failed))
  if (flag('update')) {
    const metrics = ratchet(baseline.metrics, measured)
    const commit = (() => {
      try {
        return execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      } catch {
        return process.env.PERF_COMMIT ?? 'unknown'
      }
    })()
    const recorded = { ...baseline.recorded, updated: new Date().toISOString().slice(0, 10), commit: process.env.PERF_COMMIT ?? commit, machine: hostname(), throttle: results.throttle, runs: results.runs?.length }
    writeFileSync(BASELINE, JSON.stringify({ recorded, metrics }, null, 2) + '\n')
    const lowered = Object.keys(metrics).filter((name) => name in baseline.metrics && metrics[name] < baseline.metrics[name]).length
    const added = rows.filter((r) => r.status === 'new').length
    console.log(`\nbaseline.json: ${lowered} lowered, ${added} added, nothing raised.`)
  }
  if (failed.length) {
    console.log(`\n${failed.length} metric(s) worse than baseline:\n${failed.map((r) => `  ${r.name}: ${r.now ?? 'not measured'} > ${r.limit === undefined ? r.base : Math.round(r.limit * 10) / 10} (${sameJob(r) ? `same-job base ${r.base}, p ${pOf(r)!.toFixed(3)}` : `baseline ${r.base}; ${marginOf(r.name).why}`})`).join('\n')}`)
    process.exit(1)
  }
  console.log('\nNo metric worse than baseline.')
}

if (import.meta.url === `file://${process.argv[1]}`) await main()
