import { spawn, type ChildProcess } from 'node:child_process'
import { chmodSync, mkdtempSync, realpathSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ALREADY_RUNNING, LOCK_FILE, lockGarage, otherCopyWords, processStartedAt, thisCopy } from './garage-lock.ts'
import { openCore } from './core.ts'
import { createFakeAdapter } from './adapters/fake.ts'
import { fakeMachine } from './adapters/test-machine.ts'
import { needs } from './test-env.ts'

const dirs: string[] = []
const children: ChildProcess[] = []
const releases: (() => void)[] = []

const tempGarage = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-lock-')))
  dirs.push(dir)
  return dir
}

// Another live process, standing in for one that got an old Kothar's pid.
const otherProcess = () => {
  const child = spawn('sleep', ['60'], { stdio: 'ignore' })
  children.push(child)
  return child.pid!
}

const writeLock = (garage: string, holder: object) => writeFileSync(join(garage, LOCK_FILE), JSON.stringify(holder) + '\n')

afterEach(() => {
  for (const release of releases.splice(0)) release()
  for (const child of children.splice(0)) child.kill()
  for (const dir of dirs.splice(0)) {
    chmodSync(dir, 0o755)
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('the garage lock after a crash', () => {
  it('takes over a lock written before the computer last started, though its pid now runs something else', () => {
    const garage = tempGarage()
    writeLock(garage, { pid: otherProcess(), token: 'before-restart' })
    // Written a day before the computer started.
    const bootedAt = Date.now() - 60 * 60_000
    const dayBefore = new Date(bootedAt - 24 * 60 * 60_000)
    utimesSync(join(garage, LOCK_FILE), dayBefore, dayBefore)

    releases.push(lockGarage(garage, { bootedAt }))
    expect(JSON.parse(readFileSync(join(garage, LOCK_FILE), 'utf8')).pid).toBe(process.pid)
  })

  it('takes over a lock whose pid was reused by a process that started at another time', () => {
    const garage = tempGarage()
    const pid = otherProcess()
    writeLock(garage, { pid, token: 'reused', startedAt: Date.now() - 3 * 60 * 60_000 })

    releases.push(lockGarage(garage, { bootedAt: 0, startOf: () => Date.now() }))
    expect(JSON.parse(readFileSync(join(garage, LOCK_FILE), 'utf8')).pid).toBe(process.pid)
  })

  it('still refuses while the core that wrote the lock runs', () => {
    const garage = tempGarage()
    const pid = otherProcess()
    const startedAt = Date.now()
    writeLock(garage, { pid, token: 'theirs', startedAt })

    expect(() => lockGarage(garage, { bootedAt: 0, startOf: () => startedAt + 1000 })).toThrow(
      expect.objectContaining({ code: ALREADY_RUNNING }),
    )
    // ps can't say: a running pid still counts.
    expect(() => lockGarage(garage, { bootedAt: 0, startOf: () => undefined })).toThrow(
      expect.objectContaining({ code: ALREADY_RUNNING }),
    )
  })

  it('writes when its process started, and ps agrees with it', () => {
    const garage = tempGarage()
    releases.push(lockGarage(garage))
    const { startedAt } = JSON.parse(readFileSync(join(garage, LOCK_FILE), 'utf8'))
    expect(Math.abs(startedAt - processStartedAt(process.pid)!)).toBeLessThanOrEqual(5000)
  })
})

describe('where the other copy is', () => {
  const me = { app: '/Applications/Kothar.app', user: 'bill' }

  it('names the app and its process when the Kothar app holds the main folder', () => {
    const garage = tempGarage()
    const pid = otherProcess()
    writeLock(garage, { pid, token: 'theirs', app: '/Applications/Kothar.app', user: 'bill' })
    expect(() => lockGarage(garage, { bootedAt: 0, self: me })).toThrow(
      `Kothar is already running on this main folder: ${garage}. It's the Kothar app at /Applications/Kothar.app (process ${pid}).`,
    )
  })

  it('names the terminal command, and the Mac user when it is someone else', () => {
    const garage = tempGarage()
    const pid = otherProcess()
    writeLock(garage, { pid, token: 'theirs', command: 'npm run dev', user: 'sam' })
    expect(() => lockGarage(garage, { bootedAt: 0, self: me })).toThrow(
      `It's Kothar started in a terminal with npm run dev (process ${pid}, run by the Mac user sam).`,
    )
  })

  it('falls back to the process alone for a lock that says nothing more', () => {
    expect(otherCopyWords({ pid: 42 }, me)).toBe("It's process 42.")
    expect(otherCopyWords({ pid: 42, app: '  ', user: 'bill' }, me)).toBe("It's process 42.")
  })

  it('writes what it is into its own lock', () => {
    const garage = tempGarage()
    releases.push(lockGarage(garage, { self: { command: 'npm run dev', user: 'bill' } }))
    expect(JSON.parse(readFileSync(join(garage, LOCK_FILE), 'utf8'))).toMatchObject({ pid: process.pid, command: 'npm run dev', user: 'bill' })
    // Outside an app bundle (as tests run), it's the command that started it.
    expect(thisCopy()).toMatchObject({ command: expect.any(String) })
    expect(thisCopy()).not.toHaveProperty('app')
  })
})

describe('a main folder Kothar cannot write to', () => {
  it('fails to start with one plain sentence naming the folder', (context) => {
    // Root can write anywhere, so a read-only folder doesn't stop it.
    needs(context, process.getuid?.() === 0 ? 'runs as root' : undefined)
    const garage = tempGarage()
    chmodSync(garage, 0o555)
    const adapter = createFakeAdapter()
    const open = () => openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: fakeMachine().machine })
    expect(open).toThrow(`Kothar doesn't have permission to use ${join(garage, LOCK_FILE)}.`)
    expect(open).toThrow(/can't start until it can write there/)
    expect(open).not.toThrow(/EACCES/)
  })
})
