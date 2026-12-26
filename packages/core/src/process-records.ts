// The processes a core started and hasn't seen end, in <garage>/processes.json, so a core that crashed doesn't leave
// engines (or extensions' processes) running unattended, still able to edit files. A quit stops them all
// (machine.stopAll), and the local machine kills its process groups as its process exits; neither runs when the core is
// killed (SIGKILL, a crash in Electron, a power cut). So each start, once the core holds the garage (garage-lock.ts),
// stops what an earlier core recorded and left running, if it's still the same process group.
//
// A record is a process group: its id (the leader's pid), the command asked for, when it started and which process
// started it. A pid can be reused once its process is gone, so a group is stopped only if its leader still runs the
// command and started when recorded (to the second, as ps tells it); with its leader gone, only if every process left
// in the group started after it did and before this core. Only the local machine's processes are recorded; a remote
// machine would keep its own.
//
// A file that's damaged is moved aside (damaged-file.ts), and the records still whole in it are used: a wrong one stops
// nothing, as the check above decides. One that can't be read just now is left alone, and the check waits for the next
// process to start or end, when it's read again. Until then this core's own processes are kept in memory.
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { uptime } from 'node:os'
import { basename, join } from 'node:path'
import { checkNotUnread, readSavedJson, removeSaved } from './damaged-file.ts'
import { quickCommand } from './quick-command.ts'
import type { EngineProcess, Machine } from './shared.ts'

export const PROCESSES_FILE = 'processes.json'
// How far a process's start time, as ps gives it (whole seconds), may sit from when it was recorded.
const START_SLACK_MS = 5000
const LEFTOVER_KILL_GRACE_MS = 5000

export type ProcessRecord = { pgid: number; command: string; startedAt: number; owner: number }

// One line of ps: a process, its group, when it started and its command line.
export type PsRow = { pid: number; pgid: number; startedAt: number; command: string }

const isRecord = (value: unknown): value is ProcessRecord => {
  if (typeof value !== 'object' || value === null) return false
  const { pgid, command, startedAt, owner } = value as Record<string, unknown>
  return Number.isInteger(pgid) && (pgid as number) > 1 && typeof command === 'string' && typeof startedAt === 'number' && Number.isInteger(owner)
}

// aside: where the file was moved, when it was damaged, so records may be missing.
type SavedRecords = { records: ProcessRecord[]; aside?: string }

// What the file holds, or undefined when it's there but can't be read just now. A damaged one is moved aside.
function loadRecords(garage: string): SavedRecords | undefined {
  const saved = readSavedJson(join(garage, PROCESSES_FILE), (value) => (Array.isArray(value) && value.every(isRecord) ? value : undefined))
  if (saved.is === 'unreadable') return undefined
  if (saved.is === 'damaged') return { records: recordsLeftIn(saved.aside), aside: saved.aside }
  return { records: saved.is === 'read' ? saved.value : [] }
}

/** The records in the garage; none when they can't be read just now. */
export const readRecords = (garage: string): ProcessRecord[] => loadRecords(garage)?.records ?? []

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

// The records still whole in a damaged file: its good entries, or, when it doesn't parse as a list (cut off, usually),
// each {…} in its text that is one by itself.
function recordsLeftIn(file: string): ProcessRecord[] {
  let text: string
  try {
    text = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const list = parsed(text)
  return (Array.isArray(list) ? list : (text.match(/\{[^{}]*\}/g) ?? []).map(parsed)).filter(isRecord)
}

// Not flushed to disk (saveJson is): this runs at every process start and end, a flush would hold all of Kothar for
// some ms each time, and what it guards against, a power cut, leaves no process running to record.
function writeRecords(garage: string, records: readonly ProcessRecord[]) {
  const file = join(garage, PROCESSES_FILE)
  if (!records.length) return removeSaved(file)
  checkNotUnread(file)
  const temp = `${file}.${process.pid}.tmp`
  writeFileSync(temp, JSON.stringify(records, null, 2) + '\n')
  renameSync(temp, file)
}

// Every process, from ps; throws when ps fails or doesn't answer in time. lstart is the same 24 characters everywhere ("Thu Nov 26 21:58:33 2026") under the C locale.
function listProcesses(): PsRow[] {
  const out = quickCommand('/bin/ps', ['-A', '-o', 'pid=,pgid=,lstart=,command='])
  return out.split('\n').flatMap((line) => {
    const match = /^\s*(\d+)\s+(\d+)\s+(\w{3} \w{3}\s+\d+ [\d:]{8} \d{4})\s+(.*)$/.exec(line)
    if (!match) return []
    const startedAt = Date.parse(match[3]!.replace(/\s+/g, ' '))
    return Number.isNaN(startedAt) ? [] : [{ pid: Number(match[1]), pgid: Number(match[2]), startedAt, command: match[4]! }]
  })
}

/**
 * Whether a recorded group is still the one this record is about, from ps's rows: the processes in it, if so. The
 * command is matched by its file name anywhere in the leader's command line, as a sandboxed engine runs it through
 * sandbox-exec and a script through its interpreter.
 */
export function stillOurs(record: ProcessRecord, rows: readonly PsRow[], before: number): PsRow[] {
  const group = rows.filter((row) => row.pgid === record.pgid)
  if (!group.length) return []
  const near = (row: PsRow) => Math.abs(row.startedAt - record.startedAt) <= START_SLACK_MS
  const leader = group.find((row) => row.pid === record.pgid)
  if (leader) return near(leader) && leader.command.includes(basename(record.command)) ? group : []
  const after = (row: PsRow) => row.startedAt >= record.startedAt - START_SLACK_MS && row.startedAt <= before
  return group.every(after) ? group : []
}

const signalGroup = (pgid: number, signal: NodeJS.Signals) => {
  try {
    process.kill(-pgid, signal)
    return true
  } catch {
    return false
  }
}

export type LeftoverOptions = {
  list?: () => PsRow[]
  kill?: (pgid: number, signal: NodeJS.Signals) => boolean
  graceMs?: number
  now?: () => number
  // When the computer last started, in ms: nothing recorded before it still runs.
  bootedAt?: number
  log?: (message: string) => void
}

// How to check for leftovers. before: when this core started; nothing that started later is an earlier core's.
type Check = Required<Omit<LeftoverOptions, 'now'>> & { before: number }

// Garages whose records couldn't be read when their core started, with the check still to make.
const owed = new Map<string, Check>()
// Garages where an earlier core's process may still run without Kothar knowing it.
const unsure = new Set<string>()

/** What to tell the user when an engine may have been left running that Kothar couldn't check for, or undefined. */
export const leftoverProblem = (garage: string): string | undefined =>
  unsure.has(garage)
    ? "Kothar couldn't check whether an agent from last time is still running. If files change on their own, restart your computer."
    : undefined

// Notes that file (the records, or where they were moved) can't say all that was left running, unless the computer has
// restarted since it was written.
function noteUnsure(garage: string, file: string, bootedAt: number) {
  try {
    if (statSync(file).mtimeMs < bootedAt - START_SLACK_MS) return
  } catch {
    // Can't tell when: it may be from just now.
  }
  unsure.add(garage)
}

// Stops what's left of an earlier core among the records, and returns that and the records to keep: this process's own,
// or all of them when ps can't say what runs.
function checkLeftovers(records: ProcessRecord[], { list, kill, graceMs, before, log }: Check) {
  const left = records.filter((record) => record.owner !== process.pid)
  if (!left.length) return { stopped: [], keep: records }
  let rows: PsRow[]
  try {
    rows = list()
  } catch {
    return { stopped: [], keep: records }
  }
  const stopped = left.filter((record) => stillOurs(record, rows, before).length > 0)
  for (const { pgid } of stopped) kill(pgid, 'SIGTERM')
  if (stopped.length) {
    log(`Kothar stopped ${stopped.length} process${stopped.length === 1 ? '' : 'es'} an earlier Kothar left running: ${stopped.map((r) => `${r.command} (${r.pgid})`).join(', ')}`)
    const timer = setTimeout(() => {
      let after: PsRow[] = []
      try {
        after = list()
      } catch {
        return
      }
      for (const record of stopped) if (stillOurs(record, after, before).length) kill(record.pgid, 'SIGKILL')
    }, graceMs)
    timer.unref?.()
  }
  return { stopped, keep: records.filter((record) => record.owner === process.pid) }
}

/**
 * Stops the groups an earlier core recorded and left running, that are still the same groups (stillOurs): SIGTERM now,
 * SIGKILL after the grace for any still there. Records this process made are left alone: another core in this process
 * (a restart in place, tests) still runs them. Returns the groups it stopped. The file then keeps only this process's
 * records. Without ps, nothing is stopped and the records are kept for a start that has it. When the file can't be read
 * just now, recordingMachine makes the check once it can. Never throws: Kothar starts either way.
 */
export function stopLeftovers(garage: string, options: LeftoverOptions = {}): ProcessRecord[] {
  const {
    list = listProcesses,
    kill = signalGroup,
    graceMs = LEFTOVER_KILL_GRACE_MS,
    now = Date.now,
    bootedAt = Date.now() - uptime() * 1000,
    log = console.warn,
  } = options
  const check: Check = { list, kill, graceMs, bootedAt, log, before: owed.get(garage)?.before ?? now() }
  owed.delete(garage)
  unsure.delete(garage)
  const saved = loadRecords(garage)
  if (!saved) {
    owed.set(garage, check)
    noteUnsure(garage, join(garage, PROCESSES_FILE), bootedAt)
    log(`Kothar can't read ${join(garage, PROCESSES_FILE)} just now, so it checks for processes left running once it can.`)
    return []
  }
  if (saved.aside) noteUnsure(garage, saved.aside, bootedAt)
  const { stopped, keep } = checkLeftovers(saved.records, check)
  if (keep !== saved.records || saved.aside) {
    try {
      writeRecords(garage, keep)
    } catch {
      // The old records stay; the next start finds those processes gone.
    }
  }
  return stopped
}

const same = (a: ProcessRecord, b: ProcessRecord) => a.pgid === b.pgid && a.owner === b.owner && a.startedAt === b.startedAt

/**
 * The machine a core runs on, recording each process group it spawns in the garage until its leader exits. A spawned
 * process the machine doesn't give a pid for (a remote or test machine) isn't recorded. Each change rewrites the file,
 * keeping other cores' records in it (a sibling core of this process). A change that can't be saved is saved with the
 * next one.
 */
export function recordingMachine(garage: string, machine: Machine): Machine {
  // This machine's running processes, and those of its records that are in the file.
  let live: ProcessRecord[] = []
  let written: ProcessRecord[] = []
  const save = () => {
    try {
      const saved = loadRecords(garage)
      if (!saved) return
      let others = saved.records.filter((r) => !written.some((w) => same(w, r)) && !live.some((l) => l.pgid === r.pgid))
      const check = owed.get(garage)
      if (check) {
        owed.delete(garage)
        unsure.delete(garage)
        if (saved.aside) noteUnsure(garage, saved.aside, check.bootedAt)
        others = checkLeftovers(others, check).keep
      }
      writeRecords(garage, [...others, ...live])
      written = live
    } catch {
      // A garage that can't be written stops more than this; the process still runs, recorded in memory only.
    }
  }
  return {
    ...machine,
    spawn(command, args, options): EngineProcess {
      const proc = machine.spawn(command, args, options)
      const pgid = proc.pid
      if (pgid === undefined) return proc
      const record: ProcessRecord = { pgid, command, startedAt: Date.now(), owner: process.pid }
      live = [...live.filter((r) => r.pgid !== pgid), record]
      save()
      proc.onExit(() => {
        live = live.filter((r) => r !== record)
        save()
      })
      return proc
    },
  }
}
