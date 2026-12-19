import { EventEmitter } from 'node:events'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BUSY_CODE, takeLock, type LockOptions } from './ci-lock.mjs'

// A stand-in for flock(1): shared and exclusive locks per file, granted as soon as they're compatible, held until the
// child's stdin closes, dropped when the child is killed. No real process, so the clock can be faked.
function fakeFlock() {
  type Child = EventEmitter & { file: string; mode: string; held: boolean; exitCode: number | null; signalCode: string | null; stdin: { end: () => void }; stdout: EventEmitter; kill: () => void }
  const children: Child[] = []
  const holders = (file: string) => children.filter((c) => c.held && c.file === file)
  const grant = () => {
    for (const c of children) {
      if (c.held || c.exitCode !== null || c.signalCode !== null) continue
      const others = holders(c.file)
      if (others.length && (c.mode === '-x' || others.some((o) => o.mode === '-x'))) continue
      c.held = true
      c.stdout.emit('data', 'locked\n')
    }
  }
  const exit = (c: Child, code: number | null, signal: string | null) => {
    if (c.exitCode !== null || c.signalCode !== null) return
    c.held = false
    c.exitCode = code
    c.signalCode = signal
    c.emit('exit', code, signal)
    grant()
  }
  const spawn: NonNullable<LockOptions['spawn']> = (cmd, args) => {
    expect(cmd).toBe('flock')
    const c = Object.assign(new EventEmitter(), { mode: args[0], file: args[1], held: false, exitCode: null, signalCode: null, stdout: new EventEmitter() }) as Child
    c.stdin = { end: () => queueMicrotask(() => exit(c, 0, null)) }
    c.kill = () => exit(c, null, 'SIGTERM')
    children.push(c)
    queueMicrotask(grant)
    return c
  }
  const live = () => children.filter((c) => c.exitCode === null && c.signalCode === null)
  return { spawn, held: (file: string) => holders(file).map((c) => c.mode), live }
}

const files = { gate: '/locks/gate', run: '/locks/run' }

describe('ci-lock: the timed perf run has kothar-ci to itself', () => {
  let flock: ReturnType<typeof fakeFlock>
  let logs: string[]
  const take = (kind: 'perf' | 'browser', env: Record<string, string> = {}) =>
    takeLock(kind, { available: true, env, lockFiles: () => files, spawn: flock.spawn, log: (line) => logs.push(line) })

  beforeEach(() => {
    vi.useFakeTimers()
    flock = fakeFlock()
    logs = []
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('browser work waits while a perf run holds the lock, and goes once it is let go', async () => {
    const perf = await take('perf')
    expect(perf.held).toBe(true)
    let browserHeld = false
    const browser = take('browser').then((lock) => ((browserHeld = lock.held), lock))
    await vi.advanceTimersByTimeAsync(10 * 60_000)
    expect(browserHeld).toBe(false)
    expect(logs.join('\n')).toMatch(/timed perf run has the machine/)
    await perf.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(browserHeld).toBe(true)
    await (await browser).release()
    expect(flock.live()).toEqual([])
  })

  it('browser runs share it; a perf run waits for them, and later browser work queues behind the perf run', async () => {
    const a = await take('browser')
    const b = await take('browser')
    expect(flock.held(files.run)).toEqual(['-s', '-s'])
    let perfHeld = false
    const perf = take('perf').then((lock) => ((perfHeld = lock.held), lock))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(perfHeld).toBe(false)
    // Arrives while the perf run is waiting: it can't slip in ahead and keep the perf run waiting.
    let lateHeld = false
    const late = take('browser').then((lock) => ((lateHeld = lock.held), lock))
    await a.release()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(perfHeld).toBe(false)
    expect(lateHeld).toBe(false)
    await b.release()
    await vi.advanceTimersByTimeAsync(0)
    expect(perfHeld).toBe(true)
    expect(lateHeld).toBe(false)
    await (await perf).release()
    await vi.advanceTimersByTimeAsync(0)
    expect(lateHeld).toBe(true)
    await (await late).release()
    expect(flock.live()).toEqual([])
  })

  it('a perf run that cannot get the lock in time is "not measured", and leaves nothing held or waiting', async () => {
    const stuck = await take('browser')
    const perf = take('perf', { PERF_LOCK_WAIT: '20' })
    const outcome = perf.then(
      () => 'measured',
      (error) => error.code,
    )
    await vi.advanceTimersByTimeAsync(20 * 60_000 - 1)
    expect(flock.live()).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(1)
    expect(await outcome).toBe(BUSY_CODE)
    await expect(perf).rejects.toThrow(/held the machine's browser lock for 20 min/)
    // Only the stuck browser run is left; the perf run's waiting children were stopped and its gate let go.
    expect(flock.live()).toHaveLength(1)
    expect(flock.held(files.gate)).toEqual([])
    await stuck.release()
  })

  it('browser work that waits too long goes ahead without the lock, and says so', async () => {
    const perf = await take('perf')
    const browser = take('browser', { KOTHAR_CI_LOCK_WAIT: '40' })
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    const lock = await browser
    expect(lock.held).toBe(false)
    expect(logs.join('\n')).toMatch(/still held after 40 min.*going ahead without it/)
    await lock.release()
    await perf.release()
    expect(flock.live()).toEqual([])
  })

  it('does nothing where flock is missing or the lock is off', async () => {
    const spawn = vi.fn()
    const lock = await takeLock('perf', { available: false, spawn })
    expect(lock.held).toBe(false)
    expect(spawn).not.toHaveBeenCalled()
  })
})

// The real thing, where flock(1) exists (kothar-ci, Linux CI). No waiting: the second taker's deadline is now.
const hasFlock = spawnSync('flock', ['--version'], { stdio: 'ignore' }).status === 0
describe.skipIf(!hasFlock)('ci-lock with the real flock', () => {
  it('a held perf lock turns away a perf run with no time to wait, then lets it in once released', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ci-lock-test-'))
    try {
      const env = { KOTHAR_CI_LOCK_DIR: dir, PERF_LOCK_WAIT: '0', KOTHAR_CI_LOCK_WAIT: '0' }
      const first = await takeLock('perf', { env: { ...env, PERF_LOCK_WAIT: '1' } })
      expect(first.held).toBe(true)
      await expect(takeLock('perf', { env })).rejects.toMatchObject({ code: BUSY_CODE })
      const browser = await takeLock('browser', { env, log: () => {} })
      expect(browser.held).toBe(false)
      await first.release()
      const second = await takeLock('perf', { env: { ...env, PERF_LOCK_WAIT: '1' } })
      expect(second.held).toBe(true)
      await second.release()
    } finally {
      if (dir.includes('ci-lock-test-')) rmSync(dir, { recursive: true, force: true })
    }
  })
})
