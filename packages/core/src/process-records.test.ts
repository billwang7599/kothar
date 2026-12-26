import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fakeMachine, fakeProc } from './adapters/test-machine.ts'
import { createLocalMachine } from './machine.ts'
import {
  leftoverProblem,
  PROCESSES_FILE,
  type ProcessRecord,
  type PsRow,
  readRecords,
  recordingMachine,
  stillOurs,
  stopLeftovers,
} from './process-records.ts'
import { cantPs, needs } from './test-env.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const garage = () => {
  const made = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-procs-')))
  dirs.push(made)
  return made
}
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

const T = Date.parse('2026-11-26T12:00:00Z')
// A process from an earlier Kothar: its pid isn't this test's.
const OTHER = process.pid + 1
const record = (pgid: number, extra: Partial<ProcessRecord> = {}): ProcessRecord => ({
  pgid,
  command: '/usr/local/bin/claude',
  startedAt: T,
  owner: OTHER,
  ...extra,
})
const row = (pid: number, pgid: number, startedAt: number, command = 'claude -p --input-format stream-json'): PsRow => ({
  pid,
  pgid,
  startedAt,
  command,
})
const save = (dir: string, records: ProcessRecord[]) => writeFileSync(join(dir, PROCESSES_FILE), JSON.stringify(records))

describe('stillOurs', () => {
  it('takes a group whose leader runs the command and started when recorded', () => {
    const rows = [row(100, 100, T + 900), row(101, 100, T + 3000, 'bash -c ls')]
    expect(stillOurs(record(100), rows, T + 60_000)).toHaveLength(2)
  })

  it('leaves a reused pid alone: started at another time, or running something else', () => {
    expect(stillOurs(record(100), [row(100, 100, T + 3_600_000)], T + 7_200_000)).toEqual([])
    expect(stillOurs(record(100), [row(100, 100, T, 'vim notes.md')], T + 60_000)).toEqual([])
    expect(stillOurs(record(100), [row(200, 200, T)], T + 60_000)).toEqual([])
  })

  it('with its leader gone, takes what is left only if all of it started after the leader, before this start', () => {
    expect(stillOurs(record(100), [row(101, 100, T + 10_000, 'bash -c make')], T + 60_000)).toHaveLength(1)
    expect(stillOurs(record(100), [row(101, 100, T - 3_600_000, 'bash')], T + 60_000)).toEqual([])
    expect(stillOurs(record(100), [row(101, 100, T + 120_000, 'bash')], T + 60_000)).toEqual([])
  })
})

describe('stopLeftovers', () => {
  it("stops an earlier core's groups that are still its own, keeps this process's records, and forgets the rest", async () => {
    const dir = garage()
    const mine = record(300, { owner: process.pid })
    save(dir, [record(100), record(200), mine])
    const killed: [number, string][] = []
    let rows = [row(100, 100, T), row(200, 200, T + 3_600_000), row(300, 300, T)]
    const stopped = stopLeftovers(dir, {
      list: () => rows,
      kill: (pgid, signal) => killed.push([pgid, signal]) > 0,
      graceMs: 10,
      now: () => T + 60_000,
    })
    expect(stopped.map((r) => r.pgid)).toEqual([100])
    expect(killed).toEqual([[100, 'SIGTERM']])
    expect(readRecords(dir)).toEqual([mine])
    // Still there after the grace: killed outright.
    await until(() => killed.length === 2)
    expect(killed[1]).toEqual([100, 'SIGKILL'])
    rows = []
  })

  it('stops nothing and keeps the records when ps fails', () => {
    const dir = garage()
    save(dir, [record(100)])
    const stopped = stopLeftovers(dir, {
      list: () => {
        throw new Error('no ps')
      },
      kill: () => {
        throw new Error('must not kill')
      },
    })
    expect(stopped).toEqual([])
    expect(readRecords(dir)).toHaveLength(1)
  })
})

describe('recordingMachine', () => {
  it('records what it spawns until it exits, and a later start stops one a crashed core left running', async (context) => {
    needs(context, cantPs)
    const dir = garage()
    const machine = recordingMachine(dir, createLocalMachine({ killGraceMs: 50 }))
    const quick = machine.spawn('/bin/sh', ['-c', 'exit 0'], { cwd: dir })
    let quickDone = false
    quick.onExit(() => (quickDone = true))
    const sleeper = machine.spawn('/bin/sleep', ['30'], { cwd: dir })
    let exited = false
    sleeper.onExit(() => (exited = true))
    await until(() => quickDone)
    const records = readRecords(dir)
    expect(records).toMatchObject([{ pgid: sleeper.pid, command: '/bin/sleep', owner: process.pid }])

    // As though this process were a core that crashed: its records now look like another process's.
    save(dir, records.map((r) => ({ ...r, owner: OTHER })))
    const stopped = stopLeftovers(dir, { graceMs: 50 })
    expect(stopped.map((r) => r.pgid)).toEqual([sleeper.pid])
    await until(() => exited)
    expect(existsSync(join(dir, PROCESSES_FILE))).toBe(false)
  })
})

const root = process.getuid?.() === 0

describe('a processes.json that is damaged or can’t be read', () => {
  // A crashed core's engine is group 100, still running; this core's own processes get the pids after 900.
  const open = (options: { bootedAt?: number } = {}) => {
    const dir = garage()
    const file = join(dir, PROCESSES_FILE)
    const killed: [number, string][] = []
    const list = vi.fn(() => [row(100, 100, T), row(200, 200, T, 'vim notes.md'), row(901, 901, T + 60_000)])
    const start = () =>
      stopLeftovers(dir, {
        list,
        kill: (pgid, signal) => killed.push([pgid, signal]) > 0,
        graceMs: 0,
        now: () => T + 30_000,
        log: () => {},
        bootedAt: 0,
        ...options,
      }).map((r) => r.pgid)
    let pid = 900
    const machine = recordingMachine(dir, { ...fakeMachine().machine, spawn: () => running.at(-1)!.proc })
    const running: ReturnType<typeof fakeProc>[] = []
    const run = () => {
      const fake = fakeProc()
      fake.proc.pid = ++pid
      running.push(fake)
      machine.spawn('claude', [], { cwd: dir })
      return { pid, exit: () => fake.exit(0) }
    }
    const asides = () => readdirSync(dir).filter((name) => name.startsWith(`${PROCESSES_FILE}.damaged-`)).map((name) => readFileSync(join(dir, name), 'utf8'))
    const saved = () => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as ProcessRecord[]).map((r) => r.pgid) : [])
    return { dir, file, killed, list, start, run, asides, saved }
  }
  const terms = (killed: [number, string][]) => killed.filter(([, signal]) => signal === 'SIGTERM').map(([pgid]) => pgid)

  it.each([
    ['cut off', `${JSON.stringify([record(100), record(300)], null, 2).slice(0, -30)}`],
    ['not a list', JSON.stringify({ processes: [record(100)] })],
    ['one bad entry among good ones', JSON.stringify([record(100), { pgid: 'x' }, null, record(300)])],
  ])('%s: kept aside, its whole records still checked, and the user told', (_, text) => {
    const t = open()
    writeFileSync(t.file, text)
    expect(t.start()).toEqual([100])
    expect(terms(t.killed)).toEqual([100])
    t.run()
    expect(t.saved()).toEqual([901])
    expect(t.asides()).toEqual([text])
    expect(leftoverProblem(t.dir)).toContain("couldn't check whether an agent from last time is still running")
  })

  it.each([['nothing whole in it', '[{"pgid": 100, "command": "claude", "star'], ['empty', ''], ['a record with a damaged pid', '[{"pgid":1,"command":"claude","startedAt":0,"owner":5}]']])(
    '%s: stops nothing on a guess, and is kept aside',
    (_, text) => {
      const t = open()
      writeFileSync(t.file, text)
      expect(t.start()).toEqual([])
      t.run()
      expect(t.killed).toEqual([])
      expect(t.list).not.toHaveBeenCalled()
      expect(t.asides()).toEqual([text])
      expect(leftoverProblem(t.dir)).toBeDefined()
    },
  )

  it('says nothing about a file damaged before the computer last started: nothing in it still runs', () => {
    const t = open({ bootedAt: T })
    writeFileSync(t.file, '[{')
    utimesSync(t.file, new Date(T - 60_000), new Date(T - 60_000))
    expect(t.start()).toEqual([])
    expect(t.asides()).toEqual(['[{'])
    expect(leftoverProblem(t.dir)).toBeUndefined()
  })

  it('keeps the whole records of a damaged file for the next start when ps fails', () => {
    const t = open()
    writeFileSync(t.file, `${JSON.stringify([record(100)]).slice(0, -1)},{"pg`)
    t.list.mockImplementation(() => {
      throw new Error('no ps')
    })
    expect(t.start()).toEqual([])
    expect(t.saved()).toEqual([100])
  })

  it.skipIf(root)('can’t be read just now: left alone, and checked with the first change after it reads again', () => {
    const t = open()
    save(t.dir, [record(100), record(200)])
    const was = readFileSync(t.file, 'utf8')
    chmodSync(t.file, 0)
    expect(t.start()).toEqual([])
    expect(leftoverProblem(t.dir)).toBeDefined()
    const first = t.run()
    const second = t.run()
    first.exit()
    expect(t.list).not.toHaveBeenCalled()
    chmodSync(t.file, 0o600)
    expect(readFileSync(t.file, 'utf8')).toBe(was)
    expect(t.asides()).toEqual([])

    const third = t.run()
    // Only the crashed core's engine: not a reused pid, and none of this core's own.
    expect(terms(t.killed)).toEqual([100])
    expect(t.saved()).toEqual([second.pid, third.pid])
    expect(leftoverProblem(t.dir)).toBeUndefined()
    // Made once: later changes ask ps nothing.
    t.list.mockClear()
    second.exit()
    third.exit()
    expect(t.list).not.toHaveBeenCalled()
    expect(existsSync(t.file)).toBe(false)
  })

  it.skipIf(root)('a late check leaves a process of this core alone, even under a pid the old file names', () => {
    const t = open()
    save(t.dir, [record(901), record(902, { startedAt: T + 60_000 })])
    chmodSync(t.file, 0)
    t.start()
    t.run()
    chmodSync(t.file, 0o600)
    t.run()
    expect(t.killed).toEqual([])
    expect(t.saved()).toEqual([901, 902])
  })

  it.skipIf(root)('one that stops being readable while Kothar runs is brought up to date once it reads again', () => {
    const t = open()
    t.start()
    const first = t.run()
    chmodSync(t.file, 0)
    first.exit()
    t.run()
    expect(statSync(t.file).mode & 0o777).toBe(0)
    chmodSync(t.file, 0o600)
    t.run()
    expect(t.saved()).toEqual([902, 903])
  })

  it('a good file costs one ps at most, none without leftovers, and isn’t written at a start with none', () => {
    const t = open()
    save(t.dir, [record(300, { owner: process.pid })])
    const { ino, mtimeMs } = statSync(t.file)
    expect(t.start()).toEqual([])
    expect(t.list).not.toHaveBeenCalled()
    expect(statSync(t.file)).toMatchObject({ ino, mtimeMs })
    expect(leftoverProblem(t.dir)).toBeUndefined()
  })
})
