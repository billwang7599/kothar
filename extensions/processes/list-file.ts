// A space's list of processes as its file has it, in the space's processes folder beside the logs.
import { existsSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionStorage } from '@kothar/extension-api'
import { logTail } from './output.ts'
import { endable, type Proc, type Status } from './proc.ts'

// Each space's list, in its processes folder beside the logs.
export const LIST_FILE = 'processes.json'
// A damaged list is kept beside the logs as processes.json.damaged-<when>.
export const DAMAGED_PREFIX = `${LIST_FILE}.damaged-`
// The space's folder for this extension's files, in its chat folder (host.chatStorage), so deleting the space takes them.
export const SPACE_DIR = 'processes'

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

export type SavedList = { is: 'read'; text: string; next: number; entries: unknown[] } | { is: 'missing' } | { is: 'damaged'; text: string }

// A space's list as its file has it. Throws when the file is there but can't be read just now (permissions, too many
// open files), which says nothing about what's in it.
export const readList = (storage: ExtensionStorage): SavedList => {
  const text = storage.read(join(SPACE_DIR, LIST_FILE))
  if (text === undefined) return { is: 'missing' }
  try {
    const data: unknown = JSON.parse(text)
    if (!isRecord(data) || !Array.isArray(data.processes)) return { is: 'damaged', text }
    return { is: 'read', text, next: typeof data.next === 'number' ? data.next : 0, entries: data.processes }
  } catch {
    return { is: 'damaged', text }
  }
}

// Moves a damaged list out of the way, never over one moved earlier. Throws when it can't be moved.
export const moveAside = (dir: string) => {
  const base = join(dir, `${DAMAGED_PREFIX}${new Date().toISOString().replace(/[:.]/g, '-')}`)
  let aside = base
  for (let n = 2; existsSync(aside); n++) aside = `${base}-${n}`
  renameSync(join(dir, LIST_FILE), aside)
}

const LOG_NAME = /^p(\d+)\.log(\.1)?$/
// The highest process number with a log among these files, so a new process never takes over a log that's still there.
export const highestLog = (names: string[]) => Math.max(0, ...names.map((name) => Number(LOG_NAME.exec(name)?.[1] ?? 0)))

const modified = (path: string) => {
  try {
    return statSync(path).mtimeMs
  } catch {
    return undefined
  }
}

export const wasRunning = (saved: Record<string, unknown>) => saved.status === 'running' || saved.halted === true

// An ended process as its list entry has it, or undefined for one that can't be made out.
export const fromSaved = (saved: Record<string, unknown>, spaceId: string, dir: string): Proc | undefined => {
  const { id, name, command, cwd, startedAt } = saved
  if (typeof id !== 'string' || typeof name !== 'string' || typeof command !== 'string' || typeof cwd !== 'string' || typeof startedAt !== 'number') return undefined
  if (!/^p\d+$/.test(id)) return undefined
  const stoppedByQuit = wasRunning(saved)
  const status: Status = stoppedByQuit ? 'stopped' : saved.status === 'exited' ? 'exited' : 'stopped'
  const log = join(dir, `${id}.log`)
  const endedAt = typeof saved.endedAt === 'number' ? saved.endedAt : (modified(log) ?? startedAt)
  const proc: Proc = {
    id,
    name,
    command,
    cwd,
    spaceId,
    startedBy: typeof saved.startedBy === 'string' ? saved.startedBy : '',
    status,
    ...(status === 'exited' && { code: typeof saved.code === 'number' ? saved.code : null }),
    startedAt,
    endedAt,
    ...(typeof saved.port === 'number' && typeof saved.url === 'string' && { port: saved.port, url: saved.url, exact: saved.exact === true }),
    ...((stoppedByQuit || saved.quit === true) && { quit: true }),
    lines: logTail(log),
    partial: '',
    log,
    ...endable(),
  }
  proc.end()
  return proc
}
