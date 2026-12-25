// The timed perf check's gate and verdict (.github/workflows/perf.yml), so a down test machine never blocks a PR.
//
// The timed run needs kothar-ci's self-hosted runner (label `kothar-perf`). When kothar-ci is off, a job for that
// runner would sit queued for a day and a run cut off by the machine going away would read as a failure; neither says
// anything about speed. So two small jobs on GitHub's own runners wrap the timed one:
//
//   node perf/gate.ts probe     before: is a `kothar-perf` runner online? Prints run=true|false for $GITHUB_OUTPUT.
//                               Offline (or GitHub's runner list can't be reached in PERF_GATE_TIMEOUT s, default 20):
//                               run=false and "speed check skipped: test server down" in the job summary.
//   node perf/gate.ts verdict   after: the PR's Perf / perf-timing check. Fails only on a measured slowdown or on a run
//                               that broke on its own; a run the machine dropped mid-way passes as skipped.
//
// It also decides which PRs of a stack are measured at all (plan, run by stack.ts on the test server): when the top
// passes against main, the PRs below it are covered.
//
// Reading the runner list needs a token with the repo's Administration: read permission, which GitHub's job token
// can't have: the PERF_RUNNER_TOKEN secret. Without it the gate can't tell, so the timed job runs as it always did
// (and waits in the queue while kothar-ci is down), with a warning saying what to add.
import { appendFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

export const LABEL = 'kothar-perf'
export const DOWN_NOTE = 'speed check skipped: test server down'

type Env = Record<string, string | undefined>
export type Runner = { name: string; status: string; labels: { name: string }[] }
export type Probe = { kind: 'runners'; runners: Runner[] } | { kind: 'no-token' } | { kind: 'denied'; status: number } | { kind: 'unreachable'; message: string }
export type Gate = { run: boolean; summary: string; warning?: string }

/** What the gate decides from what the probe saw. Only "no runner online" or "GitHub not reachable" skips the run. */
export function decide(probe: Probe, label = LABEL): Gate {
  if (probe.kind === 'no-token')
    return { run: true, summary: '', warning: `PERF_RUNNER_TOKEN isn't set, so the gate can't see whether kothar-ci is up: the speed check runs as before and waits in the queue while it's down. Add the secret (a fine-grained token for this repo with Administration: read) to skip instead.` }
  if (probe.kind === 'denied')
    return { run: true, summary: '', warning: `PERF_RUNNER_TOKEN can't read this repo's runners (HTTP ${probe.status}): the speed check runs as before. Give the token Administration: read on this repo.` }
  if (probe.kind === 'unreachable')
    return { run: false, summary: skippedMarkdown(`GitHub's runner list didn't answer (${probe.message}), so whether kothar-ci is up can't be checked.`) }
  const mine = probe.runners.filter((r) => r.labels.some((l) => l.name === label))
  if (mine.some((r) => r.status === 'online')) return { run: true, summary: '' }
  const seen = mine.length ? `The \`${label}\` runner (${mine.map((r) => r.name).join(', ')}) is offline.` : `No runner labelled \`${label}\` is registered.`
  return { run: false, summary: skippedMarkdown(seen) }
}

export const DROPPED_NOTE = 'speed check skipped: test server dropped mid-run'
export const skippedMarkdown = (why: string, note = DOWN_NOTE) =>
  `### ⚪ ${note[0].toUpperCase()}${note.slice(1)}\n\n${why}\n\nThis isn't a slowdown and doesn't block the PR. Re-run the workflow once kothar-ci is back to get the numbers.\n`

/** Every runner on the repo, or why that couldn't be read. Bounded by timeoutMs in total, pages included. */
export async function probe(env: Env = process.env, timeoutMs = Number(env.PERF_GATE_TIMEOUT ?? '20') * 1000): Promise<Probe> {
  const token = env.PERF_RUNNER_TOKEN
  if (!token) return { kind: 'no-token' }
  const api = env.GITHUB_API_URL ?? 'https://api.github.com'
  const signal = AbortSignal.timeout(timeoutMs)
  const runners: Runner[] = []
  try {
    for (let page = 1; page <= 10; page++) {
      const res = await fetch(`${api}/repos/${env.GITHUB_REPOSITORY}/actions/runners?per_page=100&page=${page}`, {
        headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
        signal,
      })
      if (res.status === 401 || res.status === 403 || res.status === 404) return { kind: 'denied', status: res.status }
      if (!res.ok) return { kind: 'unreachable', message: `HTTP ${res.status}` }
      const body = (await res.json()) as { runners: Runner[]; total_count: number }
      runners.push(...body.runners)
      if (runners.length >= body.total_count || !body.runners.length) break
    }
    return { kind: 'runners', runners }
  } catch (e) {
    const err = e as Error
    return { kind: 'unreachable', message: err.name === 'TimeoutError' ? `no answer in ${timeoutMs / 1000} s` : (err.cause as Error)?.message ?? err.message }
  }
}

// ── Stacks: when the top passes, the PRs below it needn't be measured ─────────────────────────────────────────────

/** An open PR of this repo (never a fork's: its code would run on the test server). */
export type Pr = { number: number; head: string; branch: string; base: string }
/** What a measured PR read, kept on the test server by head and base commit. `partial`: the window passed, but the
 *  server's cost couldn't be measured. `broke`: a build or check failed to run. */
export type Outcome = 'ok' | 'slower' | 'busy' | 'partial' | 'docs' | 'broke'
export type Plan =
  | { do: 'covered'; by: number }
  /** Measure the PR above first, against main: if it passes, it covers this one; if not, this one is measured itself. */
  | { do: 'top-first'; top: Pr }
  /** Against the merge-base with main when it's the top of its stack, else against the PR below it. */
  | { do: 'measure'; against: 'main' | 'below'; why: string }

/** Every open PR stacked on this one, nearest first, following base branches up. */
export function above(pr: Pr, open: Pr[]): Pr[] {
  const found: Pr[] = []
  for (let from = [pr]; from.length; ) {
    from = open.filter((p) => p.number !== pr.number && !found.includes(p) && from.some((below) => p.base === below.branch))
    found.push(...from)
  }
  return found
}

/**
 * What a PR's timed job does, decided on the test server when its turn comes, so results that came in while it waited
 * count. `contains(a, b)`: commit a has commit b in its history. `outcomeOf(pr)`: what the PR's current head read
 * against the merge-base with main, if it was measured.
 *
 * Only a full pass against main covers: measured against the PR right below, a passing top says nothing about the rest.
 * There's one runner and no way to reorder its queue, so instead of waiting for the top's own job, whichever job of the
 * stack comes first measures the top; its result counts for all of them.
 */
export function plan(pr: Pr, open: Pr[], contains: (a: Pr, b: Pr) => boolean, outcomeOf: (pr: Pr) => Outcome | undefined): Plan {
  const higher = above(pr, open)
  if (!higher.length) return { do: 'measure', against: 'main', why: 'the top of its stack' }
  const holding = higher.filter((p) => contains(p, pr))
  const passed = holding.findLast((p) => outcomeOf(p) === 'ok')
  if (passed) return { do: 'covered', by: passed.number }
  // The highest that hold this one: a stack can fork, and one above may be behind.
  const tops = holding.filter((p) => !holding.some((q) => q.base === p.branch))
  const waiting = tops.find((p) => outcomeOf(p) === undefined)
  if (waiting) return { do: 'top-first', top: waiting }
  if (tops.length) return { do: 'measure', against: 'below', why: `#${tops[0]!.number} at the top of the stack didn't pass (${outcomeOf(tops[0]!)})` }
  return { do: 'measure', against: 'below', why: "no PR above has this PR's newest commit" }
}

/** Whether a top's own job can take the result another job of its stack read, rather than measuring again. */
export const settled = (read: Outcome | undefined) => read === 'ok' || read === 'slower' || read === 'docs'

export const coveredNote = (by: string) => `Not measured: covered by #${by} at the top of the stack`
export const coveredMarkdown = (by: string) =>
  `### ✓ ${coveredNote(by)}\n\n#${by} has every commit of this PR and passed the speed check against main, so the stack as a whole is no slower. A slowdown here that another PR in the stack makes up for doesn't show.\n`

export type Step = { name: string; conclusion: string | null }
export type Verdict = { pass: boolean; summary: string }

/**
 * The PR check's result from the timed job. `measured` is what the timed job's last step wrote: `slower`, `ok`, `busy`,
 * `docs` or `covered` (by #coveredBy, plan()); it's empty when the job never got that far. Then the job either broke on its own (a step failed: fail,
 * as before) or lost its machine (no step failed, GitHub says the runner lost contact, or the runner is offline now:
 * skipped, never a fail). Only a measured slowdown or a real breakage fails.
 */
export function verdict(input: { gateRun: string; result: string; measured: string; coveredBy?: string; steps?: Step[]; annotations?: string[]; runnerOnline?: boolean }): Verdict {
  const { gateRun, result, measured } = input
  if (gateRun !== 'true') return { pass: true, summary: '' }
  if (measured === 'slower') return { pass: false, summary: '' }
  if (measured === 'covered') return { pass: true, summary: coveredMarkdown(input.coveredBy ?? '?') }
  if (measured || result === 'success') return { pass: true, summary: '' }
  if (result === 'skipped') return { pass: true, summary: '' }
  const lost = (input.annotations ?? []).some((a) => /lost communication|received a shutdown signal/i.test(a))
  const stepFailed = (input.steps ?? []).some((s) => s.conclusion === 'failure')
  if (lost || input.runnerOnline === false || !stepFailed)
    return { pass: true, summary: skippedMarkdown('kothar-ci went away while the speed check was running, before it measured anything.', DROPPED_NOTE) }
  return { pass: false, summary: `### ❌ The speed check broke before it measured\n\nA step of the timed job failed on kothar-ci (see its log). This isn't a measured slowdown, but it isn't a pass either: fix the step or re-run.\n` }
}

async function gh(path: string, token: string | undefined, env: Env) {
  if (!token) return undefined
  try {
    const res = await fetch(`${env.GITHUB_API_URL ?? 'https://api.github.com'}${path}`, {
      headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(20_000),
    })
    return res.ok ? await res.json() : undefined
  } catch {
    return undefined
  }
}

async function main() {
  const env = process.env
  const write = (file: string | undefined, text: string) => (file ? appendFileSync(file, text) : process.stdout.write(text))
  const mode = process.argv[2]
  if (mode === 'probe') {
    const seen = await probe(env)
    const gate = decide(seen)
    if (gate.warning) console.log(`::warning title=Perf gate::${gate.warning}`)
    if (gate.summary) write(env.GITHUB_STEP_SUMMARY, gate.summary)
    console.log(gate.run ? 'kothar-ci is up (or the gate can not tell): the timed check runs.' : DOWN_NOTE)
    write(env.GITHUB_OUTPUT, `run=${gate.run}\n`)
    return
  }
  if (mode === 'verdict') {
    const repo = env.GITHUB_REPOSITORY
    const input = { gateRun: env.GATE_RUN ?? '', result: env.MEASURE_RESULT ?? '', measured: env.MEASURE_VERDICT ?? '', coveredBy: env.COVERED_BY } as Parameters<typeof verdict>[0]
    // Only look closer when the timed job ended without a verdict of its own.
    if (input.gateRun === 'true' && !input.measured && input.result !== 'success' && input.result !== 'skipped') {
      const jobs = (await gh(`/repos/${repo}/actions/runs/${env.GITHUB_RUN_ID}/attempts/${env.GITHUB_RUN_ATTEMPT ?? 1}/jobs?per_page=100`, env.GITHUB_TOKEN, env))?.jobs as { id: number; name: string; steps?: Step[] }[] | undefined
      const job = jobs?.find((j) => j.name === (env.MEASURE_JOB ?? 'perf-run'))
      input.steps = job?.steps
      if (job) input.annotations = ((await gh(`/repos/${repo}/check-runs/${job.id}/annotations`, env.GITHUB_TOKEN, env)) as { message: string }[] | undefined)?.map((a) => a.message)
      const seen = await probe(env)
      if (seen.kind === 'runners') input.runnerOnline = seen.runners.some((r) => r.status === 'online' && r.labels.some((l) => l.name === LABEL))
    }
    const v = verdict(input)
    if (v.summary) write(env.GITHUB_STEP_SUMMARY, v.summary)
    if (!v.pass) {
      console.log(input.measured === 'slower' ? '::error title=Slower than the baseline::See the perf-run job summary for which numbers got worse.' : '::error title=Speed check broke::A step of the timed job failed; see its log.')
      process.exit(1)
    }
    console.log(input.measured === 'covered' ? coveredNote(input.coveredBy ?? '?') : v.summary ? DROPPED_NOTE : input.gateRun === 'true' ? 'Speed check passed.' : 'Not run: see the gate job.')
    return
  }
  console.error('usage: node perf/gate.ts probe|verdict')
  process.exit(2)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
