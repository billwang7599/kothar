// A PR's timed run on kothar-ci (.github/workflows/perf.yml), knowing its stack: gate.ts's plan() decides, this does it.
// The top of a stack is measured against the merge-base with main, so a pass covers every PR below it; a PR below is
// measured only when the top didn't pass, against the PR right below it, to find which one is slow.
//
//   node bench/perf/stack.ts      reads the env perf.yml sets; writes measured= and covered_by= to $GITHUB_OUTPUT
//
// Results of tops are kept in RESULTS on the test server, one small file per head and base commit, so the stack's other
// jobs find them. Nothing is written to GitHub: that would need a write token here, where PRs' code runs.
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { coveredMarkdown, plan, settled, type Outcome, type Pr } from './gate.ts'

const RESULTS = join(homedir(), '.kothar-perf-results')
const KEEP_MS = 14 * 86_400_000
const REPO = fileURLToPath(new URL('../../', import.meta.url))

const DOCS = /(\.md$|^website\/|^docs\/|^extension-documentation\/)/
// What runs in the core's process, or measures it: only that can move the server's cost.
const CORE = /^(packages\/(core|extension-api)\/|extensions\/|bench\/perf\/|package(-lock)?\.json$|\.github\/workflows\/perf\.yml$)/
/** What a change needs measured, by the files it touches. */
export const needs = (files: string[]) => ({ window: files.some((f) => f && !DOCS.test(f)), server: files.some((f) => CORE.test(f)) })

/** One result from the two checks' exit codes (0 pass, 1 worse, 75 not measured); a broken one throws. */
export function outcome(window: number, server: number | undefined): Outcome {
  if (window === 1 || server === 1) return 'slower'
  const broke = [window, server].find((code) => code !== undefined && code !== 0 && code !== 75)
  if (broke !== undefined) throw new Error(`the speed check broke (exit ${broke})`)
  if (window === 75) return 'busy'
  return server === 75 ? 'partial' : 'ok'
}

/** Open PRs as gate.ts takes them, without forks'. */
export const ofThisRepo = (repo: string, pulls: { number: number; head: { sha: string; ref: string; repo: { full_name: string } | null }; base: { ref: string } }[]): Pr[] =>
  pulls.filter((p) => p.head.repo?.full_name === repo).map((p) => ({ number: p.number, head: p.head.sha, branch: p.head.ref, base: p.base.ref }))

async function openPrs(env: NodeJS.ProcessEnv): Promise<Pr[]> {
  const pulls: Parameters<typeof ofThisRepo>[1] = []
  for (let page = 1; ; page++) {
    const res = await fetch(`${env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${env.GITHUB_REPOSITORY}/pulls?state=open&per_page=100&page=${page}`, {
      headers: { authorization: `Bearer ${env.GITHUB_TOKEN}`, accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) throw new Error(`HTTP ${res.status}`)
    const some = (await res.json()) as typeof pulls
    pulls.push(...some)
    if (some.length < 100) return ofThisRepo(env.GITHUB_REPOSITORY!, pulls)
  }
}

const git = (...args: string[]) => execFileSync('git', ['-C', REPO, ...args], { encoding: 'utf8' }).trim()
const isIn = (commit: string, history: string) => spawnSync('git', ['-C', REPO, 'merge-base', '--is-ancestor', commit, history], { stdio: 'ignore' }).status === 0

/** Builds head and base side by side in the job's temp folder and runs both checks under one hold of the machine. */
function measure(head: string, base: string, temp: string, say: (text: string) => void): Outcome {
  const need = needs(git('diff', '--name-only', base, head).split('\n'))
  if (!need.window) return 'docs'
  const dirs = { head: join(temp, 'perf-head'), base: join(temp, 'perf-base') }
  const files = ['perf.md', 'perf.code', 'server.md', 'server.code'].map((name) => join(temp, name))
  const [windowMd, windowCode, serverMd, serverCode] = files as [string, string, string, string]
  const clear = () => {
    for (const dir of Object.values(dirs)) spawnSync('git', ['-C', REPO, 'worktree', 'remove', '--force', dir], { stdio: 'ignore' })
    for (const file of files) rmSync(file, { force: true })
  }
  clear()
  git('worktree', 'prune')
  try {
    for (const [side, commit] of [['head', head], ['base', base]] as const) {
      git('worktree', 'add', '--detach', dirs[side], commit)
      execFileSync('bash', ['-ec', `npm ci && ${side === 'head' ? 'npm ci --prefix bench && ' : ''}npm run build -w @kothar/ui`], { cwd: dirs[side], stdio: 'inherit' })
    }
    // One hold for both, so the second doesn't queue again. A commit from before the server check has none to run.
    const server = need.server && existsSync(join(dirs.head, 'bench/perf/server-check.ts'))
    spawnSync('node', ['../scripts/ci-lock.mjs', 'perf', '--', 'bash', '-c', `
      export KOTHAR_CI_LOCK=off
      node perf/check.ts --runs 5 --base "$BASE_DIR" --summary "$WINDOW_MD"; echo $? > "$WINDOW_CODE"
      ${server ? 'PERF_QUIET_WAIT=5 node perf/server-check.ts --base "$BASE_DIR" --summary "$SERVER_MD"; echo $? > "$SERVER_CODE"' : ''}`],
      { cwd: join(dirs.head, 'bench'), stdio: 'inherit', env: { ...process.env, BASE_DIR: dirs.base, WINDOW_MD: windowMd, WINDOW_CODE: windowCode, SERVER_MD: serverMd, SERVER_CODE: serverCode } })
    for (const file of [windowMd, serverMd]) if (existsSync(file)) say(readFileSync(file, 'utf8') + '\n')
    // No code: the lock never came.
    const code = (file: string, none: number | undefined) => (existsSync(file) ? Number(readFileSync(file, 'utf8')) : none)
    return outcome(code(windowCode, 75)!, code(serverCode, undefined))
  } finally {
    clear()
  }
}

async function main() {
  const env = process.env
  const say = (text: string) => (env.GITHUB_STEP_SUMMARY ? appendFileSync(env.GITHUB_STEP_SUMMARY, text) : process.stdout.write(text))
  const temp = env.RUNNER_TEMP!
  const done = (measured: string, coveredBy?: number) => {
    appendFileSync(env.GITHUB_OUTPUT!, `measured=${measured}\n${coveredBy ? `covered_by=${coveredBy}\n` : ''}`)
    if (measured === 'slower') {
      console.log('::error title=Slower than the baseline::See the job summary for which numbers got worse.')
      process.exit(1)
    }
    if (measured === 'busy') console.log("::warning title=Perf not measured::kothar-ci stayed too busy (or its lock stayed held) for 20 minutes. Not a slowdown; re-run this job when the machine is quiet.")
  }

  const me: Pr = { number: Number(env.PR_NUMBER), head: env.PR_HEAD!, branch: env.PR_BRANCH!, base: env.PR_BASE_BRANCH! }
  // Against the PR below, it's GitHub's merge of the two that's checked out here, so commits only the lower one has don't count.
  const against = () => measure(git('rev-parse', 'HEAD'), env.PR_BASE!, temp, say)
  const mainBase = (pr: Pr) => git('merge-base', `origin/${env.DEFAULT_BRANCH}`, pr.head)
  const fileOf = (pr: Pr) => join(RESULTS, `${pr.head}-${mainBase(pr)}`)
  const outcomeOf = (pr: Pr) => (existsSync(fileOf(pr)) ? (readFileSync(fileOf(pr), 'utf8').trim() as Outcome) : undefined)
  const measureTop = (pr: Pr) => {
    const said: string[] = []
    let result: Outcome = 'broke'
    try {
      result = measure(pr.head, mainBase(pr), temp, (text) => (said.push(text), say(text)))
    } finally {
      writeFileSync(`${fileOf(pr)}.md`, said.join(''))
      writeFileSync(fileOf(pr), result)
    }
    return result
  }
  mkdirSync(RESULTS, { recursive: true })
  for (const name of readdirSync(RESULTS)) if (Date.now() - statSync(join(RESULTS, name)).mtimeMs > KEEP_MS) rmSync(join(RESULTS, name))

  let open: Pr[]
  try {
    open = await openPrs(env)
  } catch (error) {
    console.log(`::warning title=Perf::Can't list the open PRs (${String(error)}), so this one is measured against the PR below it.`)
    delete env.GITHUB_TOKEN
    return done(against())
  }
  // PRs' code runs from here on; it has no use for the token.
  delete env.GITHUB_TOKEN
  // A PR above whose newest commit isn't fetched yet was just pushed: not something to rely on.
  const contains = (a: Pr, b: Pr) => isIn(b.head, a.head)
  const next = () => plan(me, open, contains, outcomeOf)
  let step = next()
  console.log(JSON.stringify(step))
  if (step.do === 'measure' && step.against === 'main') {
    // Another job of the stack may have measured it already. A re-run asks for new numbers.
    const known = env.GITHUB_RUN_ATTEMPT === '1' ? outcomeOf(me) : undefined
    if (!known || !settled(known)) return done(measureTop(me))
    say(`Measured against main in another job of this stack.\n\n${readFileSync(`${fileOf(me)}.md`, 'utf8')}`)
    return done(known)
  }
  // Docs-only changes can't move a timing.
  if (!needs(git('diff', '--name-only', env.PR_BASE!, 'HEAD').split('\n')).window) return done('docs')
  if (step.do === 'top-first') {
    say(`Measuring #${step.top.number}, the top of this stack, against main first: if it passes, it covers this PR.\n\n`)
    try {
      measureTop(step.top)
    } catch (error) {
      // The top's own job says so; it isn't this PR's fault.
      say(`#${step.top.number} broke before it was measured (${String(error)}).\n\n`)
    }
    step = next()
  }
  if (step.do === 'covered') {
    say(coveredMarkdown(String(step.by)))
    return done('covered', step.by)
  }
  if (step.do === 'measure') say(`Measured against the PR below: ${step.why}.\n\n`)
  return done(against())
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
