import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineProcess, Machine, SpawnOptions } from '../shared.ts'

// Text for an engine that is too long for its command line. Linux takes at most 128 KB, in bytes, for one argument or
// environment variable (MAX_ARG_STRLEN) and refuses to start the process over it: "spawn E2BIG". A long chat's
// instructions, its memory included, get there, soonest in scripts that take three bytes a letter. Longer text goes in a
// file the engine or its launch script reads; anything shorter goes as it always has.

/** The most bytes given as one argument or variable: under Linux's 128 KB, with room for a variable's name. */
export const LAUNCH_TEXT_BYTES = 120 * 1024

export const tooLongToPass = (text: string) => Buffer.byteLength(text) > LAUNCH_TEXT_BYTES

/** For launch scripts: `put "$NAME" "$NAME_FILE"` prints what LaunchFiles.env passed as NAME, byte for byte. */
export const PUT = 'put() { if [ -n "$2" ]; then cat "$2"; else printf %s "$1"; fi; }'

const TEMP_PREFIX = 'kothar-launch-'

const isRunning = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

// What a Kothar that crashed left: its folders carry its pid.
function clearLeftovers() {
  for (const name of readdirSync(tmpdir())) {
    const pid = name.startsWith(TEMP_PREFIX) && Number.parseInt(name.slice(TEMP_PREFIX.length), 10)
    if (!pid || isRunning(pid)) continue
    try {
      rmSync(join(tmpdir(), name), { recursive: true, force: true })
    } catch {
      // Another user's.
    }
  }
}

/**
 * One launch's files, readable by this user only. own: the session's own folder (SessionOptions.kotharMcp.dir), which
 * every other sandbox is denied and the core removes as the session ends, and at its next start after a crash. Without
 * one (a one-shot call), they go in a temp folder of their own, removed once the process started by spawn or run is
 * gone or never started.
 */
export function openLaunchFiles(own?: string) {
  let temp: string | undefined
  const remove = () => {
    if (temp) rmSync(temp, { recursive: true, force: true })
    temp = undefined
  }
  const folder = () => {
    if (own || temp) return own ?? temp!
    clearLeftovers()
    return (temp = mkdtempSync(join(tmpdir(), `${TEMP_PREFIX}${process.pid}-`)))
  }
  /** Saves text as a file and returns its path. */
  const write = (name: string, text: string) => {
    try {
      const file = join(folder(), name)
      writeFileSync(file, text, { mode: 0o600 })
      return file
    } catch (error) {
      remove()
      throw error
    }
  }
  return {
    write,
    /** An option and its text; too long, fileOption and the path of a file holding it. */
    option: (option: string, fileOption: string, name: string, text: string) =>
      tooLongToPass(text) ? [fileOption, write(name, text)] : [option, text],
    /** A variable for a launch script to read with PUT; too long, NAME_FILE with the path of a file holding it. */
    env: (name: string, text: string): Record<string, string> =>
      tooLongToPass(text) ? { [`${name}_FILE`]: write(name, text) } : { [name]: text },
    spawn(machine: Machine, command: string, args: string[], options: SpawnOptions): EngineProcess {
      try {
        const proc = machine.spawn(command, args, options)
        proc.onExit(remove)
        return proc
      } catch (error) {
        remove()
        throw error
      }
    },
    async run(machine: Machine, ...call: Parameters<Machine['run']>) {
      try {
        return await machine.run(...call)
      } finally {
        remove()
      }
    },
  }
}

export type LaunchFiles = ReturnType<typeof openLaunchFiles>
