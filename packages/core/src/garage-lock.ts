import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { uptime, userInfo } from 'node:os'
import { basename, join } from 'node:path'

// One process per garage. A second Kothar on the same garage would load every chat the first is running, end their
// turns as "Kothar quit" and sweep their workers' folders away under them. So a core holds <garage>/kothar.lock (its
// pid, a token and when its process started) from before it reads anything until it closes. A lock whose process is
// gone is stale and taken over. So is one whose pid now belongs to another process: written before the computer last
// started (a crash, then a restart, hands old pids to new processes), or naming a start time that pid's process
// doesn't have. Without that, Kothar refused to open after a crash and a restart, saying it was already running.
// Cores in one process share it (a restart in place, tests reopening a garage); the last to close removes it.
// The lock also says what holds it (the app and where it is, or a command in a terminal) and for which Mac user, so
// "already running" can say where the other copy is.

export const LOCK_FILE = 'kothar.lock'

/** The `code` on the error lockGarage throws when another live Kothar holds the garage, so callers needn't match its wording. */
export const ALREADY_RUNNING = 'KOTHAR_ALREADY_RUNNING'

const alreadyRunning = (message: string) => Object.assign(new Error(message), { code: ALREADY_RUNNING })

/** What a running Kothar is, as its lock says: the app (its path) or the command it was started with, and its user. */
export type Copy = { app?: string; command?: string; user?: string }

type Holder = { pid: number; token: string; startedAt?: number } & Copy

// How far a process's start, as ps gives it (whole seconds), may sit from what its lock says.
const START_SLACK_MS = 5000

/** When the process with this pid started, from ps, or undefined when ps can't say (no such process, no ps). */
export function processStartedAt(pid: number): number | undefined {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', env: { ...process.env, LC_ALL: 'C' } })
    const at = Date.parse(out.trim().replace(/\s+/g, ' '))
    return Number.isNaN(at) ? undefined : at
  } catch {
    return undefined
  }
}

export type LockOptions = {
  // When the computer last started, in ms: a lock written before it is from a process that's gone.
  bootedAt?: number
  // When the process with a pid started (processStartedAt), to tell a reused pid from the core that wrote the lock.
  startOf?: (pid: number) => number | undefined
  // What this copy is, written in the lock (thisCopy).
  self?: Copy
}

/** What this process is: the app bundle it runs from, else how it was started in a terminal, and the Mac user. */
export function thisCopy(): Copy {
  const app = /^(.*?\.app)\/Contents\//.exec(process.execPath)?.[1]
  const script = process.env.npm_lifecycle_event
  const command = app ? undefined : script ? `npm run ${script}` : basename(process.execPath)
  let user: string | undefined
  try {
    user = userInfo().username
  } catch {
    user = undefined
  }
  return { ...(app && { app }), ...(command && { command }), ...(user && { user }) }
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined)

/** Where the other copy is, in a sentence: "It's the Kothar app at /Applications/Kothar.app (process 123)." */
export function otherCopyWords(holder: { pid: number } & Copy, me: Copy = thisCopy()): string {
  const app = text(holder.app)
  const command = text(holder.command)
  const user = text(holder.user)
  const what = app ? `the Kothar app at ${app}` : command ? `Kothar started in a terminal with ${command}` : undefined
  const who = user && me.user && user !== me.user ? `, run by the Mac user ${user}` : ''
  return what ? `It's ${what} (process ${holder.pid}${who}).` : `It's process ${holder.pid}${who}.`
}

// The garages this process holds, by their lock file: the token written there, and how many cores hold it.
const held = new Map<string, { token: string; cores: number }>()

const lockFileOf = (garage: string) => join(garage, LOCK_FILE)

const readHolder = (file: string): Holder | undefined => {
  try {
    const { pid, token, startedAt, app, command, user } = JSON.parse(readFileSync(file, 'utf8'))
    if (!Number.isInteger(pid) || pid <= 0) return undefined
    const copy = { app: text(app), command: text(command), user: text(user) }
    return {
      pid,
      token: String(token),
      ...(typeof startedAt === 'number' && Number.isFinite(startedAt) && { startedAt }),
      ...(copy.app && { app: copy.app }),
      ...(copy.command && { command: copy.command }),
      ...(copy.user && { user: copy.user }),
    }
  } catch {
    return undefined
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it exists, it's just not ours to signal.
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// When the lock file was last written, or undefined when it can't be read.
const writtenAt = (file: string) => {
  try {
    return statSync(file).mtimeMs
  } catch {
    return undefined
  }
}

// Whether a live core holds the garage. A lock with this pid counts only while this process holds it: otherwise it's
// from an older process that had our pid. Another pid counts while its process runs, unless the lock is older than the
// computer's last start, or that process started at another time than the lock says (its pid was reused). When ps
// can't say, a running pid counts, so two cores never share a garage.
const live = (file: string, holder: Holder | undefined, options: Required<LockOptions>): holder is Holder => {
  if (!holder) return false
  if (holder.pid === process.pid) return held.get(file)?.token === holder.token
  if (!alive(holder.pid)) return false
  const written = writtenAt(file)
  if (written !== undefined && written < options.bootedAt - START_SLACK_MS) return false
  if (holder.startedAt === undefined) return true
  const started = options.startOf(holder.pid)
  return started === undefined || Math.abs(started - holder.startedAt) <= START_SLACK_MS
}

// When this process started, as written in the lock.
const ownStart = () => Math.round(Date.now() - process.uptime() * 1000)

/**
 * Takes the garage for this core, or throws if a live core holds it, changing nothing. Returns the release, which
 * removes the lock only while it's still this core's.
 */
export function lockGarage(garage: string, lockOptions: LockOptions = {}): () => void {
  const options: Required<LockOptions> = {
    bootedAt: lockOptions.bootedAt ?? Date.now() - uptime() * 1000,
    startOf: lockOptions.startOf ?? processStartedAt,
    self: lockOptions.self ?? thisCopy(),
  }
  const file = lockFileOf(garage)
  const ours = held.get(file)
  if (ours && readHolder(file)?.token === ours.token) {
    ours.cores++
    return releaseOf(file, ours.token)
  }
  const token = randomBytes(16).toString('hex')
  const write = () => writeFileSync(file, JSON.stringify({ pid: process.pid, token, startedAt: ownStart(), ...options.self }) + '\n', { flag: 'wx' })
  for (let attempt = 0; ; attempt++) {
    try {
      write()
      break
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const holder = readHolder(file)
      if (live(file, holder, options)) throw alreadyRunning(`Kothar is already running on this main folder: ${garage}. ${otherCopyWords(holder, options.self)}`)
      // Another core took the stale lock over between our read and our write.
      if (attempt > 0) throw alreadyRunning(`Kothar is already running on this main folder: ${garage}`)
      try {
        unlinkSync(file)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
  }
  held.set(file, { token, cores: 1 })
  return releaseOf(file, token)
}

const releaseOf = (file: string, token: string) => {
  let released = false
  return () => {
    const ours = held.get(file)
    if (released || ours?.token !== token) return
    released = true
    if (--ours.cores > 0) return
    held.delete(file)
    if (readHolder(file)?.token !== token) return
    try {
      unlinkSync(file)
    } catch {
      // Gone already.
    }
  }
}
