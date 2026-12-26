// The small system commands the core waits for on the spot: each has a time limit, and running out of it never frees
// another copy's lock, stops a process or loosens the sandbox.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCK_FILE, lockGarage, processStartedAt } from './garage-lock.ts'
import { sandboxed, userTempLookup } from './machine.ts'
import { PROCESSES_FILE, readRecords, stopLeftovers } from './process-records.ts'

vi.mock('node:child_process', { spy: true })

const timedOut = () => {
  throw Object.assign(new Error('spawnSync /bin/ps ETIMEDOUT'), { code: 'ETIMEDOUT' })
}

const dirs: string[] = []
const garage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-quick-')))
  dirs.push(dir)
  return dir
}
beforeEach(() => void vi.mocked(execFileSync).mockReset())
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('ps and getconf', () => {
  it('are killed when they hang, each of them', async () => {
    // A machine.ts of its own: it asks getconf again only a minute after one that failed, as another test's does.
    vi.resetModules()
    const { sandboxed } = await import('./machine.ts')
    vi.mocked(execFileSync).mockReturnValue('')
    processStartedAt(1)
    const dir = garage()
    writeFileSync(join(dir, PROCESSES_FILE), JSON.stringify([{ pgid: 100, command: 'claude', startedAt: 0, owner: 1 }]))
    stopLeftovers(dir, { kill: () => false })
    sandboxed('true', [], { writable: [], tmpDir: join(dir, 'tmp') }, 'darwin')
    const calls = vi.mocked(execFileSync).mock.calls
    expect(calls.map(([command]) => command)).toEqual(['/bin/ps', '/bin/ps', '/usr/bin/getconf'])
    // SIGTERM can be ignored, and the wait goes on until the command is gone.
    for (const [, , options] of calls) expect(options).toMatchObject({ timeout: expect.any(Number), killSignal: 'SIGKILL' })
  })
})

describe('a ps that hangs', () => {
  it("leaves another running copy's lock alone", () => {
    vi.mocked(execFileSync).mockImplementation(timedOut)
    const dir = garage()
    // The test's parent: another process that runs.
    const lock = JSON.stringify({ pid: process.ppid, token: 'theirs', startedAt: Date.now() - 1000 })
    writeFileSync(join(dir, LOCK_FILE), lock)
    expect(() => lockGarage(dir)).toThrow(/already running/)
    expect(readFileSync(join(dir, LOCK_FILE), 'utf8')).toBe(lock)
  })

  it('stops no process, and keeps the records for the next start', () => {
    vi.mocked(execFileSync).mockImplementation(timedOut)
    const dir = garage()
    writeFileSync(join(dir, PROCESSES_FILE), JSON.stringify([{ pgid: 100, command: 'claude', startedAt: 0, owner: 1 }]))
    const kill = vi.fn(() => true)
    expect(stopLeftovers(dir, { kill })).toEqual([])
    expect(kill).not.toHaveBeenCalled()
    expect(readRecords(dir)).toHaveLength(1)
  })
})

describe('the per-user temp folder in the Mac sandbox', () => {
  it('is left out while getconf fails or gives no folder, and asked for again after a minute', () => {
    let now = 0
    const answers = [timedOut, () => '\n', () => '/', () => '/var/folders/ab/T/\n']
    const ask = vi.fn(() => answers[ask.mock.calls.length - 1]!())
    const folder = userTempLookup(ask, () => now)
    for (let asked = 1; asked <= 3; asked++) {
      expect(folder()).toBeUndefined()
      // Not at every start: each would wait for a getconf that hangs.
      expect(folder()).toBeUndefined()
      expect(ask).toHaveBeenCalledTimes(asked)
      now += 60_000
    }
    expect(folder()).toBe('/var/folders/ab/T/')
    now += 3_600_000
    expect(folder()).toBe('/var/folders/ab/T/')
    expect(ask).toHaveBeenCalledTimes(4)
  })

  it('leaves a sandbox that may write to its own folders only', () => {
    vi.mocked(execFileSync).mockImplementation(timedOut)
    const dir = garage()
    const { args } = sandboxed('true', [], { writable: [], tmpDir: join(dir, 'tmp') }, 'darwin')
    const writable = args.filter((arg) => /^W\d+=/.test(arg))
    expect(writable).toEqual([`W0=${join(dir, 'tmp')}`])
    expect(existsSync(join(dir, 'tmp'))).toBe(true)
  })
})
