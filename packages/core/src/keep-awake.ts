import { spawn } from 'node:child_process'

/**
 * Keeps the computer from sleeping while agents work, so a reply or a memory summary isn't cut off mid-call by sleep.
 * hold() starts the host's sleep blocker and returns what releases it: the desktop app passes Electron's
 * powerSaveBlocker ('prevent-app-suspension', so the display may still sleep), npm run dev on a Mac caffeinate.
 * Without a hold the core does nothing.
 */
export type KeepAwakeHold = () => () => void

// Bridges the gap between back-to-back work (a turn ending and the next queued message, a subagent reporting and its
// lead waking), so the blocker isn't dropped and taken again every few seconds.
export const KEEP_AWAKE_GRACE_MS = 30_000

export type KeepAwake = ReturnType<typeof openKeepAwake>

// Reference counted by key: a chat holds `chat:<id>` while it runs, each model call a key of its own. The blocker is
// held while any key is, and let go KEEP_AWAKE_GRACE_MS after the last one ends; one key set twice counts once, and
// ending a key that isn't held does nothing, so overlapping work can't release early or leak.
export function openKeepAwake(hold: KeepAwakeHold | undefined, graceMs = KEEP_AWAKE_GRACE_MS) {
  const busy = new Set<string>()
  let release: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let closed = false

  const letGo = () => {
    clearTimeout(timer)
    timer = undefined
    const done = release
    release = undefined
    try {
      done?.()
    } catch (error) {
      console.warn(`Kothar couldn't let the computer sleep again: ${error instanceof Error ? error.message : error}`)
    }
  }

  const set = (key: string, on: boolean) => {
    if (!hold || closed || busy.has(key) === on) return
    if (on) {
      busy.add(key)
      clearTimeout(timer)
      timer = undefined
      if (release) return
      try {
        release = hold()
      } catch (error) {
        console.warn(`Kothar couldn't keep the computer awake: ${error instanceof Error ? error.message : error}`)
      }
      return
    }
    busy.delete(key)
    if (busy.size || !release) return
    timer = setTimeout(letGo, graceMs)
    timer.unref?.()
  }

  let calls = 0
  return {
    set,
    // Holds the computer awake while work runs, whether it resolves or throws.
    async during<T>(work: () => Promise<T>): Promise<T> {
      const key = `call:${++calls}`
      set(key, true)
      try {
        return await work()
      } finally {
        set(key, false)
      }
    },
    held: () => release !== undefined,
    // Lets go at once, for when the core closes; nothing holds after this.
    close() {
      closed = true
      busy.clear()
      letGo()
    },
  }
}

// npm run dev on a Mac: caffeinate -i (idle sleep only; the display may still sleep), stopped by its own PID. -w ties it
// to this process, so it ends by itself if the core dies before letting go.
export const caffeinateHold: KeepAwakeHold = () => {
  const child = spawn('caffeinate', ['-i', '-w', String(process.pid)], { stdio: 'ignore' })
  child.on('error', (error) => console.warn(`Kothar couldn't keep the computer awake: ${error.message}`))
  return () => {
    if (child.exitCode === null && child.signalCode === null) child.kill()
  }
}
