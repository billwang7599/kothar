// A small system command (ps, getconf) whose answer the core waits for on the spot: nothing else in Kothar moves until
// it's back. It answers in a few ms; one that hangs is killed after a moment and throws, as a failed one does, so each
// caller decides what not knowing means. SIGKILL, as the wait ends only once the command is gone.
import { execFileSync } from 'node:child_process'

export const QUICK_COMMAND_MS = 3000

export const quickCommand = (command: string, args: string[]): string =>
  execFileSync(command, args, {
    encoding: 'utf8',
    // Dates and messages in one known form.
    env: { ...process.env, LC_ALL: 'C' },
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: QUICK_COMMAND_MS,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
  })
