// The server cost check: what Kothar's core costs per unit of work (server-cost.ts), judged so that doing more work
// never fails it, only work that costs more each, grows worse than linearly, isn't given back, or freezes the core.
//
//   node bench/perf/server-check.ts --base ../base    the short version, against a checkout of the base too: every PR
//   node bench/perf/server-check.ts --full --base …   more sizes, a fresh core for each scenario, 5 rounds: the top of
//                                                     a stack, or on demand
//   without --base                                    this checkout only: CPU is shown, not judged
//   --update                                          then lower every number in server-baseline.json that improved
//   --record                                          start that version's baseline over, for new resources
//   --processes 3                                     core processes a side, in the short version
//   --rounds 2, --summary s.md, --out r.json          rounds in each process (--full: a side), the table as Markdown,
//                                                     each process's numbers
//
// Exit codes: 0 nothing worse, 1 something is, 75 not measured (a busy machine, or not the resources server-env.ts
// needs), 2 it broke. Runs only where the baseline was recorded (kothar-ci), always on the same resources.
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ratchet } from './check.ts'
import { ALPHA, pairedOrder, rankSumP } from './paired.ts'
import { medians, type Metrics } from './server-cost.ts'
import { differences, type Environment } from './server-env.ts'

const BASELINE = new URL('./server-baseline.json', import.meta.url)

/**
 * How each number is judged; the first rule that matches wins.
 * - `paired`: CPU, against the base commit measured in the same job, alternating: worse when the median is over
 *   the base's by the margin and a rank test puts the PR's core processes above the base's.
 * - `fixed`: counts, bytes and heap after a collection, which barely move, against server-baseline.json by the margin.
 * - `limit`: may never pass `max`, whatever the baseline: growth (1 is linear) and the longest freeze.
 * - `shown`: too noisy to judge.
 */
type Rule = { test: RegExp; why: string } & ({ gate: 'paired' | 'fixed'; fraction: number; floor: number } | { gate: 'limit'; max: number } | { gate: 'shown' })
// Margins from the same code run against itself on kothar-ci (docs/performance.md): a round's CPU moves by up to ~5%
// for words and agents and ~12% for tools and messages, medians of six by up to ~7%; counts by under 1%.
export const RULES: Rule[] = [
  { test: /^words\.growth$/, gate: 'limit', max: 1.5, why: 'a word may not cost more in a long reply than in a short one' },
  { test: /\.growth$/, gate: 'limit', max: 2, why: 'a unit may not cost much more at the largest size than at a small one' },
  { test: /^agents\.blockMsEach$/, gate: 'limit', max: 8, why: 'how long starting one turn holds the main thread (~2 ms, disk waits aside), from 32 started at the same instant' },
  { test: /\.blockMs$/, gate: 'limit', max: 150, why: 'a freeze is bad however much is running' },
  { test: /^idle\./, gate: 'fixed', fraction: 0.5, floor: 5, why: 'CPU per second with nothing happening; 0.2–2.4 on the same code' },
  { test: /^words\.cpuMs/, gate: 'paired', fraction: 0.08, floor: 0, why: 'CPU per streamed word' },
  { test: /^(tools|agents)\.cpuMs/, gate: 'paired', fraction: 0.12, floor: 0, why: 'CPU per unit' },
  { test: /^send\.cpuMsPer1000/, gate: 'paired', fraction: 0.1, floor: 0.25, why: 'what a longer chat adds to each message' },
  { test: /^send\.cpuMs/, gate: 'paired', fraction: 0.15, floor: 0, why: 'CPU per message' },
  { test: /^summary\.cpuMs/, gate: 'paired', fraction: 0.3, floor: 0, why: "CPU to sum up one chat; Memory's timers shift some of it between rounds" },
  { test: /RssMB$/, gate: 'shown', why: 'resident memory moves with when it was last given back' },
  { test: /^finished\.|heapKBEach$/, gate: 'fixed', fraction: 0.1, floor: 5, why: 'heap after a collection; a running agent reads 26–30 KB on the same code' },
  { test: /^memory\./, gate: 'fixed', fraction: 0.05, floor: 2, why: 'heap after a collection' },
  { test: /^send\.written/, gate: 'fixed', fraction: 0.1, floor: 2, why: 'bytes written per message; a summary of an earlier turn can land in it' },
  { test: /^send\.|^agents\./, gate: 'fixed', fraction: 0.05, floor: 0.5, why: 'counts of what the core does' },
  { test: /(writes|reads|flushes|processes|frames|sentKB|writtenKB)/, gate: 'fixed', fraction: 0.03, floor: 0.05, why: 'counts of what the core does' },
]

export const ruleOf = (name: string) => {
  const rule = RULES.find((r) => r.test.test(name))
  if (!rule) throw new Error(`${name} has no rule in server-check.ts`)
  return rule
}
const allowed = (name: string, from: number) => {
  const rule = ruleOf(name)
  return 'floor' in rule ? from + Math.max(Math.abs(from) * rule.fraction, rule.floor) : from
}

export type Row = { name: string; gate: Rule['gate']; now?: number; from?: number; limit?: number; p?: number; status: 'ok' | 'worse' | 'missing' | 'new' | 'crept' | 'shown'; why: string }
export type Recorded = { recorded: Record<string, unknown>; environment?: Environment; metrics: Metrics }
/** Each version's own numbers: they measure the same units at different sizes. */
export type Baseline = Partial<Record<'quick' | 'full', Recorded>>

/**
 * The rank test's limit for this many samples a side. A sample is a core process of its own: rounds in one process share
 * its luck, so counting each of them made the same code look different. With three processes a side the most the test
 * can say is 1 in 20, when every one of the PR's is above every one of the base's, so that's what is asked for; the
 * margin has to be passed too. Two a side can't say anything (1 in 6), so nothing is judged worse on them.
 */
export const alphaFor = (head: number, base: number) => (Math.min(head, base) < 5 ? 0.05 : ALPHA)

/**
 * Every number's verdict. baseline is absent when it was recorded on other resources: what's judged against it is then
 * left out, and the rest, measured in this job, still counts. A number the baseline has but this run lacks fails.
 * head and base hold one entry for each core process.
 */
export function judge(baseline: Metrics | undefined, head: Metrics[], base: Metrics[] = []): Row[] {
  const now = medians(head)
  const then = medians(base)
  return [...new Set([...Object.keys(baseline ?? {}), ...Object.keys(now)])].sort().map((name): Row => {
    const rule = ruleOf(name)
    const row = { name, gate: rule.gate, now: now[name], from: baseline?.[name], why: rule.why }
    if (row.now === undefined) return { ...row, status: 'missing' }
    if (rule.gate === 'limit') return { ...row, limit: rule.max, status: row.now > rule.max ? 'worse' : 'ok' }
    if (rule.gate === 'shown') return { ...row, status: 'shown' }
    if (rule.gate === 'paired' && then[name] !== undefined) {
      const limit = allowed(name, then[name])
      const p = rankSumP(head.map((r) => r[name]!), base.map((r) => r[name]!))
      if (row.now > limit && p <= alphaFor(head.length, base.length)) return { ...row, from: then[name], limit, p, status: 'worse' }
      // Within its margin of the base, but well over what was recorded: many small steps, or a changed machine.
      const crept = row.from !== undefined && row.now > allowed(name, allowed(name, row.from))
      return { ...row, from: then[name], limit, p, status: crept ? 'crept' : 'ok' }
    }
    if (rule.gate === 'paired') return { ...row, status: 'shown' }
    if (row.from === undefined) return { ...row, status: 'new' }
    const limit = allowed(name, row.from)
    return { ...row, limit, status: row.now > limit ? 'worse' : 'ok' }
  })
}
export const failures = (rows: Row[]) => rows.filter((r) => r.status === 'worse' || r.status === 'missing')

const num = (n: number | undefined) => (n === undefined ? '—' : String(Number(n.toPrecision(4))))
const MARK = { ok: '✓', worse: '❌ worse', missing: '❌ not measured', new: '➕ new', crept: '⚠️ over the recorded baseline, not over the base', shown: 'shown only' }

export function markdown(rows: Row[], environment: Environment, notes: string[] = []) {
  const failed = failures(rows)
  const against = (r: Row) => (r.p !== undefined ? `the base commit's ${num(r.from)} in this job` : r.gate === 'limit' ? 'a fixed limit' : `the baseline's ${num(r.from)}`)
  return [
    failed.length ? `### ❌ The server costs more per unit of work: ${failed.length} number${failed.length === 1 ? '' : 's'}` : '### ✓ The server costs no more per unit of work',
    ...failed.map((r) => `- \`${r.name}\`: ${num(r.now)} > limit ${num(r.limit)} (against ${against(r)}; ${r.why})`),
    ...(failed.length ? ['', 'If this cost is on purpose, raise that number in `bench/perf/server-baseline.json` in its own commit and say why in the PR.'] : []),
    ...notes.map((note) => `\n⚠️ ${note}`),
    '',
    '| Per unit | From | Now | Limit | |',
    '|---|--:|--:|--:|---|',
    ...rows.map((r) => `| \`${r.name}\`${r.p !== undefined ? ' †' : ''} | ${num(r.from)} | ${num(r.now)} | ${num(r.limit)} | ${MARK[r.status]} |`),
    '',
    `† CPU, against the base commit run in this same job, alternating, each core process counted once (rank test). Measured on ${environment.cpu}: core on ${environment.cores} cores, harness on ${environment.harnessCores}, ${environment.memoryMB} MB at most, ${environment.heapMB} MB heap, Node ${environment.node}.`,
    '',
  ].join('\n')
}

async function main() {
  const args = process.argv.slice(2)
  const option = (name: string) => (args.includes(`--${name}`) ? args[args.indexOf(`--${name}`) + 1] : undefined)
  const summary = option('summary')
  const version = args.includes('--full') ? 'full' : 'quick'
  const file: Baseline = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {}
  const saved = file[version] ?? { recorded: {}, metrics: {} }
  const cost = await import('./server-cost.ts')
  const { openBench } = await import('./server-env.ts')
  const { takeLock } = await import('../../scripts/ci-lock.mjs')
  const { waitForQuiet } = await import('./run.ts')

  const rounds = Number(option('rounds') ?? (version === 'full' ? 5 : cost.QUICK_ROUNDS))
  const processes = Number(option('processes') ?? cost.QUICK_PROCESSES)
  let head: Metrics[] = []
  let base: Metrics[] = []
  let seconds = 0
  let environment: Environment
  let lock: Awaited<ReturnType<typeof takeLock>> | undefined
  try {
    lock = await takeLock('perf')
    await waitForQuiet()
    const bench = await openBench()
    environment = bench.environment
    const baseRoot = option('base') && realpathSync(option('base')!)
    const started = Date.now()
    if (version === 'quick') ({ head, base } = await cost.quick(bench, { head: cost.REPO, ...(baseRoot && { base: baseRoot }) }, rounds, processes))
    else {
      const order = baseRoot ? pairedOrder(rounds) : Array.from({ length: rounds }, () => 'head' as const)
      for (const side of order) (side === 'base' ? base : head).push(await cost.round({ root: side === 'base' ? baseRoot! : cost.REPO, bench }, Object.keys(cost.TIMED)))
      // Heap barely moves between rounds, and is judged against the recorded baseline: two rounds, this checkout only.
      for (let i = 0; i < Math.min(2, head.length); i++) Object.assign(head[i]!, await cost.round({ root: cost.REPO, bench }, Object.keys(cost.UNTIMED)))
    }
    seconds = Math.round((Date.now() - started) / 1000)
  } catch (error) {
    if ((error as { code?: string }).code !== 'PERF_MACHINE_BUSY') throw error
    const why = (error as Error).message
    console.log(`Not measured: ${why}`)
    if (summary) writeFileSync(summary, `### ⚪ Server cost not measured\n\n${why}\n\nThis isn't a slowdown and doesn't block the PR.\n`)
    process.exit(75)
  } finally {
    cost.dropSaves()
    await lock?.release()
  }

  const differs = saved.environment ? differences(saved.environment, environment) : []
  const notes = differs.length ? [`The baseline was recorded on other resources (${differs.join('; ')}), so nothing was compared with it. Record it again here with \`--record\`.`] : []
  const rows = judge(differs.length ? undefined : saved.metrics, head, base)
  const text = markdown(rows, environment, notes)
  console.log(`${text}\nMeasured in ${seconds} s (${version}).`)
  if (summary) writeFileSync(summary, text)
  if (option('out')) writeFileSync(option('out')!, JSON.stringify({ environment, seconds, head, base }, null, 2))
  if (args.includes('--update') || args.includes('--record')) {
    // --record starts over, for new resources; --update only ever lowers.
    const fresh = args.includes('--record')
    if (differs.length && !fresh) throw new Error('refusing to update a baseline recorded on other resources; use --record')
    const measured = Object.fromEntries(rows.flatMap((r) => (r.now === undefined || r.gate === 'limit' || r.gate === 'shown' ? [] : [[r.name, Number(medians(head)[r.name]!.toPrecision(4))]])))
    const commit = process.env.PERF_COMMIT ?? execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    const metrics = fresh ? measured : ratchet(saved.metrics, measured, allowed)
    writeFileSync(BASELINE, JSON.stringify({ ...file, [version]: { recorded: { updated: new Date().toISOString().slice(0, 10), commit, rounds, seconds }, environment, metrics } }, null, 2) + '\n')
  }
  if (failures(rows).length) process.exit(1)
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error)
    process.exit(2)
  })
}
