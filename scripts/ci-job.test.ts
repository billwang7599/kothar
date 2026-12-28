import { spawnSync } from 'node:child_process'
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { directChild, endJob, jobDir, openJob, runJob, sweep } from './ci-job.mjs'

const HOUR = 3_600_000
let base: string
let env: Record<string, string>
let tmpRoot: string

// Backdate every file in a tree, deepest first (making a file touches its folder).
function age(path: string, hours: number) {
  const st = lstatSync(path)
  if (st.isDirectory()) for (const n of readdirSync(path)) age(join(path, n), hours)
  const t = new Date(Date.now() - hours * HOUR)
  utimesSync(path, t, t)
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// No background maintenance after a commit: its lock file comes and goes while `age` walks the checkout.
const GIT_CONFIG = ['user.name=t', 'user.email=t@example.com', 'commit.gpgsign=false', 'maintenance.auto=false']
const git = (cwd: string, ...args: string[]) =>
  spawnSync('git', [...GIT_CONFIG.flatMap((c) => ['-c', c]), ...args], { cwd, encoding: 'utf8' })

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'ci-job-test-'))
  tmpRoot = join(base, 'tmp')
  mkdirSync(tmpRoot)
  env = { KOTHAR_CI_JOBS: join(base, 'jobs'), PATH: process.env.PATH ?? '' }
})
afterEach(() => {
  rmSync(base, { recursive: true, force: true })
})

describe('ci-job: deletes stay inside the job folder', () => {
  it('refuses empty, dotted, nested and absolute job names', () => {
    for (const name of ['', '.', '..', '../x', 'a/b', '/etc', ' x', '-rf']) expect(() => jobDir(name, env)).toThrow(/bad job name/)
    expect(jobDir('night-fix_1.2', env)).toBe(join(base, 'jobs', 'night-fix_1.2'))
  })

  it('takes only direct children of a root', () => {
    expect(() => directChild('/home/k/jobs', '')).toThrow()
    expect(() => directChild('/home/k/jobs', '..')).toThrow()
    expect(() => directChild('/home/k/jobs', 'a/b')).toThrow()
    expect(directChild('/home/k/jobs', 'a')).toBe('/home/k/jobs/a')
  })

  it("won't use the home folder or / as the jobs folder", () => {
    expect(() => jobDir('x', { KOTHAR_CI_JOBS: '/' })).toThrow(/can't be/)
    expect(() => jobDir('x', { KOTHAR_CI_JOBS: process.env.HOME ?? '/' })).toThrow(/can't be/)
  })
})

describe('ci-job: run and end', () => {
  it('runs with TMPDIR inside the job, passes the exit code on, and stops what the command left running', async () => {
    const dir = openJob('j1', env)
    const script = 'node -e "setInterval(() => {}, 1000)" & echo $! > "$TMPDIR/left.pid"; echo "$TMPDIR" > "$TMPDIR/where"; exit 3'
    const code = await runJob('j1', ['sh', '-c', script], { env, stdio: 'ignore', graceMs: 2000 })
    expect(code).toBe(3)
    const tmp = join(dir, '.ci-job', 'tmp')
    expect(readFileSync(join(tmp, 'where'), 'utf8').trim()).toBe(tmp)
    const left = Number(readFileSync(join(tmp, 'left.pid'), 'utf8'))
    await vi.waitFor(() => expect(alive(left)).toBe(false))
  })

  it('end stops a recorded group that is still running and deletes the folder', async () => {
    const dir = openJob('j2', env)
    // A detached long-runner recorded as the job's group, as `run` records one.
    const { spawn } = await import('node:child_process')
    const child = spawn('node', ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    writeFileSync(join(dir, '.ci-job', 'groups'), `${child.pid}\n`)
    expect(await endJob('j2', { env, graceMs: 2000 })).toBe(true)
    expect(existsSync(dir)).toBe(false)
    await vi.waitFor(() => expect(alive(child.pid!)).toBe(false))
    expect(existsSync(join(base, 'jobs'))).toBe(true)
  })
})

describe('ci-job: sweep', () => {
  it('ends idle jobs and keeps recent ones, KEEP ones and ones a live process uses', async () => {
    const idle = openJob('idle', env)
    writeFileSync(join(idle, 'log.txt'), 'x')
    age(idle, 30)
    openJob('recent', env)
    const keep = openJob('keep', env)
    writeFileSync(join(keep, 'KEEP'), '')
    age(keep, 30)
    const busy = openJob('busy', env)
    age(busy, 30)
    const { removed, kept } = await sweep({ env, tmpRoot, used: new Set([join(busy, 'repo')]) })
    expect(removed).toEqual([idle])
    expect(existsSync(idle)).toBe(false)
    expect(existsSync(jobDir('recent', env))).toBe(true)
    expect(kept.map((k) => [k.path, k.why[0]]).sort()).toEqual([
      [busy, 'a live process uses it'],
      [keep, 'KEEP file'],
    ])
  })

  it('keeps a job whose git checkout has uncommitted changes or commits on no remote', async () => {
    const dirty = openJob('dirty', env)
    mkdirSync(join(dirty, 'repo'))
    git(join(dirty, 'repo'), 'init', '-q')
    writeFileSync(join(dirty, 'repo', 'a.txt'), 'a')
    const local = openJob('local', env)
    mkdirSync(join(local, 'repo'))
    git(join(local, 'repo'), 'init', '-q')
    writeFileSync(join(local, 'repo', 'a.txt'), 'a')
    git(join(local, 'repo'), 'add', '.')
    git(join(local, 'repo'), 'commit', '-qm', 'work')
    age(dirty, 30)
    age(local, 30)
    const { removed, kept } = await sweep({ env, tmpRoot, used: new Set() })
    expect(removed).toEqual([])
    expect(kept.find((k) => k.path === dirty)?.why[0]).toMatch(/uncommitted changes/)
    expect(kept.find((k) => k.path === local)?.why[0]).toMatch(/1 commit\(s\) on no remote/)
  })

  it('clears old temp entries of its own, keeps new or used ones, and a dry run deletes nothing', async () => {
    const old = join(tmpRoot, 'kothar-sandbox-old')
    mkdirSync(join(old, 'c1'), { recursive: true })
    writeFileSync(join(old, 'c1', 'f'), 'x')
    age(old, 72)
    const fresh = join(tmpRoot, 'kothar-sandbox-new')
    mkdirSync(fresh)
    const used = join(tmpRoot, 'chrome-profile')
    mkdirSync(used)
    age(used, 72)
    // An old folder with one file changed recently counts as recent.
    const touched = join(tmpRoot, 'touched')
    mkdirSync(touched)
    writeFileSync(join(touched, 'a'), '')
    age(touched, 72)
    writeFileSync(join(touched, 'b'), '')

    // A job copy someone left in /tmp with uncommitted work stays.
    const copy = join(tmpRoot, 'night-copy')
    mkdirSync(copy)
    git(copy, 'init', '-q')
    writeFileSync(join(copy, 'a.txt'), 'a')
    age(copy, 72)

    const dry = await sweep({ env, tmpRoot, used: new Set([used]), dryRun: true })
    expect(dry.removed).toEqual([old])
    expect(existsSync(old)).toBe(true)

    const real = await sweep({ env, tmpRoot, used: new Set([used]) })
    expect(real.removed).toEqual([old])
    expect(existsSync(old)).toBe(false)
    for (const p of [fresh, used, touched, copy]) expect(existsSync(p)).toBe(true)
    expect(real.kept).toContainEqual({ path: used, why: ['a live process uses it'] })
    expect(real.kept.find((k) => k.path === copy)?.why[0]).toMatch(/uncommitted changes/)
    expect(real.kept).toHaveLength(2)
  })
})
