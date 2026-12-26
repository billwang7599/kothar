// A process as Kothar keeps it, and how its running time and its end are put into words.
import type { ExtensionProcess } from '@kothar/extension-api'

export type Status = 'running' | 'exited' | 'stopped'

export type Proc = {
  id: string
  name: string
  command: string
  cwd: string
  spaceId: string
  // The chat that started it, as it was named then.
  startedBy: string
  // start_process's notify: 'exit': the chat to wake with what it printed once it exits on its own.
  notify?: string
  status: Status
  code?: number | null
  startedAt: number
  endedAt?: number
  port?: number
  url?: string
  // The address came from a full URL, which a later line doesn't replace; a bare host:port (a database it connects
  // to, say) gives way to the first URL.
  exact?: boolean
  lines: string[]
  partial: string
  // The last chunk ended in \r, so a \n opening the next is the same line break.
  afterCr?: boolean
  log: string
  // Asked to stop; before it has a handle, it's stopped as soon as it gets one.
  stopping?: boolean
  restarting?: boolean
  // Still running when Kothar stopped Processes (quitting or turned off); kept in the list file until the next start.
  halted?: boolean
  // Stopped when Kothar quit: listed after a restart with Run again.
  quit?: boolean
  handle?: ExtensionProcess
  ended: Promise<void>
  end: () => void
}

export const endable = () => {
  let end = () => {}
  const ended = new Promise<void>((resolve) => (end = resolve))
  return { ended, end }
}

export function duration(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m ${s % 60}s`
  const h = Math.floor(m / 60)
  return h < 24 ? `${h}h ${m % 60}m` : `${Math.floor(h / 24)}d ${h % 24}h`
}

// Exit codes a shell gives a command a signal killed (128 + the signal), by name, for the ones worth naming.
const SIGNALS: Record<number, string> = { 1: 'SIGHUP', 2: 'SIGINT', 6: 'SIGABRT', 9: 'SIGKILL', 15: 'SIGTERM' }

// The line for the space when a process ended without Kothar stopping it, or nothing for a clean exit. code is null when
// a signal killed it directly; a shell running it reports 128 + the signal.
export function endNote(name: string, code: number | null) {
  if (code === 0) return undefined
  if (code === null) return `${name} was killed outside Kothar`
  const signal = code > 128 ? SIGNALS[code - 128] : undefined
  if (signal) return `${name} was killed outside Kothar (${signal})`
  return `${name} exited with code ${code}`
}

// How many of its last lines a process's exit message carries (notify: 'exit').
export const NOTIFY_LINES = 20

// The message that wakes the chat that asked to hear when a process exits, like a worker's report.
export function exitMessage(proc: Pick<Proc, 'id' | 'name' | 'command'>, code: number | null, output: string) {
  const how = code === null ? 'was killed' : `exited with code ${code}`
  const shown = output ? `Its last lines:\n\n${output}` : 'It printed nothing.'
  return `[Process "${proc.name}" (${proc.id}) ${how}: ${proc.command}]\n\n${shown}`
}
