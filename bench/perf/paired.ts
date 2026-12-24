// The streaming frame counts, judged against the PR's base commit measured in the same job instead of a fixed number.
//
// Why: while a reply streams, the window's main thread is saturated (busyMsPerS ≈ 990 of 1000 under the 4× throttle),
// so how many frames come out over 25 ms is a small difference between two large numbers (frame slots in the stream vs
// frames actually drawn). It swings 53–212 between rounds of one job on the same code, and job medians of unchanged code
// read 42, 45, 109, 124 and 160 on different nights, against a fixed baseline of 85. The work behind it doesn't swing:
// stream.scriptMs stayed within ~1% across those rounds, and those CPU-time metrics keep their fixed baseline, so slow
// creep across many PRs is still caught there.
//
// So for these metrics the check runs the base commit and the PR alternately (base, PR, PR, base, …: a load that comes
// or goes mid-job hits both sides alike), several rounds each, and fails a metric only when both hold:
//   1. the PR's median is over the base's median by the metric's usual margin (check.ts MARGINS), and
//   2. a one-sided rank test (exact, ties allowed) says the PR's rounds sit above the base's with p ≤ ALPHA.
// A real slowdown moves every round, so both hold; noise moves single rounds, so the test doesn't pass.

/** Timing-shape metrics of the two streaming scenarios: how the saturated thread's work falls into frames and tasks
 *  moves with the machine, not the code. (Their CPU time, scriptMs/layoutMs/styleMs, stays on the fixed baseline.) */
export const PAIRED = /^(stream|scrollWhileStreaming)\.(droppedFrames|longFrames|frameP50|frameP95|longTasks|longTaskMs)$/
export const isPaired = (name: string) => PAIRED.test(name)

/** One-sided significance needed: at 6 rounds a side that's at most ~9 of the 924 ways to split the 12 rounds. */
export const ALPHA = 0.01

/** Rounds per side in the same-job comparison. */
export const PAIRED_ROUNDS = 6

/** The order of the paired rounds: base first, then the PR twice, base twice…, so a linear drift in load cancels. */
export const pairedOrder = (rounds: number): ('base' | 'head')[] =>
  Array.from({ length: rounds * 2 }, (_, i) => ((i + 1) >> 1) % 2 === 0 ? 'base' : 'head')

export const median = (xs: number[]) => {
  if (!xs.length) return NaN
  const s = [...xs].sort((a, b) => a - b)
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2
}

/** Mid-ranks (1-based) of every value in xs, ties sharing their average rank. */
function ranks(xs: number[]) {
  const order = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0])
  const out = new Array<number>(xs.length)
  for (let i = 0; i < order.length; ) {
    let j = i
    while (j + 1 < order.length && order[j + 1][0] === order[i][0]) j++
    for (let k = i; k <= j; k++) out[order[k][1]] = (i + j) / 2 + 1
    i = j + 1
  }
  return out
}

/**
 * Exact one-sided p that `head` sits above `base`: the share of all ways to split the pooled rounds into two groups of
 * these sizes whose head-side rank sum is at least the one seen (a Wilcoxon rank-sum / Mann–Whitney test by full
 * enumeration, so ties and small samples are exact). 1 when either side is empty.
 */
export function rankSumP(head: number[], base: number[]) {
  const n = head.length
  const m = base.length
  if (!n || !m) return 1
  const r = ranks([...head, ...base])
  const seen = r.slice(0, n).reduce((a, b) => a + b, 0)
  let total = 0
  let atLeast = 0
  // C(n+m, n) splits; at 6 + 6 that's 924, at 10 + 10 about 185k: fine.
  const pick = (start: number, left: number, sum: number) => {
    if (left === 0) {
      total++
      if (sum >= seen - 1e-9) atLeast++
      return
    }
    for (let i = start; i <= r.length - left; i++) pick(i + 1, left - 1, sum + r[i])
  }
  pick(0, n, 0)
  return atLeast / total
}

export type PairedRow = { name: string; head: number; base: number; limit: number; p: number; worse: boolean; headRuns: number[]; baseRuns: number[] }

/**
 * The verdict for one paired metric. `allowed(name, base)` is check.ts's margin rule, applied to the base's median
 * measured now rather than to the fixed baseline.
 */
export function pairedVerdict(name: string, headRuns: number[], baseRuns: number[], allowed: (name: string, base: number) => number): PairedRow {
  const head = median(headRuns)
  const base = median(baseRuns)
  const limit = allowed(name, base)
  const p = rankSumP(headRuns, baseRuns)
  return { name, head, base, limit, p, worse: head > limit && p <= ALPHA, headRuns, baseRuns }
}

/** Every paired metric seen in both sides' rounds. */
export function pairedRows(headRuns: Record<string, number>[], baseRuns: Record<string, number>[], allowed: (name: string, base: number) => number) {
  const names = Object.keys(headRuns[0] ?? {}).filter((k) => isPaired(k) && k in (baseRuns[0] ?? {}))
  return names.sort().map((name) => pairedVerdict(name, headRuns.map((r) => r[name]), baseRuns.map((r) => r[name]), allowed))
}
