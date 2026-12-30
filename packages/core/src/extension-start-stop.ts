// Starting an extension's background work (onStart) and stopping it (onStop): when it may start, what goes once it stops,
// and whether it stopped cleanly. Which extensions run at all is extension-running.ts; what the user switched,
// extension-switches.ts.
import type { Extension, ExtensionContext } from '@kothar/extension-api'
import { noteStarting, stuckExtensions } from './extension-starting.ts'

/**
 * How long an extension's onStop may take. Past it, Kothar goes on without it, and it didn't stop cleanly. An updated
 * version's onStart has as long to fail before the one it replaces is gone.
 */
export const STOP_LIMIT_MS = 5000

export type StartStopDeps = {
  garage: string
  extensions: readonly Extension[]
  /** Community extensions by id: only theirs are noted as they start (extension-starting.ts). */
  community: { has: (id: string) => boolean }
  /** Whether background work may start: engines known, a work folder chosen, Kothar not quitting. */
  ready: () => boolean
  isOn: (extension: Extension) => boolean
  contextOf: (extension: Extension) => ExtensionContext
  extensionError: (extension: Extension, error: unknown) => void
  /** Its one-off upgrades hear that it started, once per run. */
  upgradesStarted: (extension: Extension) => void
  /** What it shared with host.provide goes, and those that use it hear. */
  dropProvided: (extension: Extension) => void
  /** Stops the commands it started with host.spawn. */
  stopSpawned: (extension: Extension) => void
  stopLimitMs?: number
}

export function openStartStop(deps: StartStopDeps) {
  const { garage, extensions, community, ready, isOn, contextOf, extensionError, dropProvided, stopSpawned, stopLimitMs = STOP_LIMIT_MS } = deps
  const started = new Set<Extension>()
  // By copy: an updated extension has upgrades of its own.
  const upgradesTold = new WeakSet<Extension>()
  // Those whose onStop hasn't ended yet: one turned on again meanwhile starts after it.
  const stopping = new Map<Extension, Promise<boolean>>()

  // failed: told why its onStart threw or rejected, however long after. Returns a promise of its end, if it takes its time.
  const run = (extension: Extension, failed: (error: unknown) => void): Promise<unknown> | undefined => {
    if (!upgradesTold.has(extension)) {
      upgradesTold.add(extension)
      deps.upgradesStarted(extension)
    }
    started.add(extension)
    try {
      const result: unknown = extension.onStart?.(contextOf(extension))
      if (result instanceof Promise) return result.catch(failed)
    } catch (error) {
      failed(error)
    }
  }

  const start = (extension: Extension, failed = (error: unknown) => extensionError(extension, error)): Promise<unknown> | undefined => {
    if (!ready() || !isOn(extension) || started.has(extension)) return
    const before = stopping.get(extension)
    if (before) return before.then(() => start(extension, failed))
    // Noted until its code gives the turn back, so one that never does is left off at the next start.
    const noted = community.has(extension.id) && !!(extension.onStart || extension.upgrades)
    // Beside one being imported meanwhile (community-import.ts), whose note stays.
    const others = noted ? stuckExtensions(garage) : []
    if (noted) noteStarting(garage, [...others, extension.id])
    try {
      return run(extension, failed)
    } finally {
      if (noted) noteStarting(garage, others)
    }
  }

  /**
   * Starts one that may not work: why its onStart failed, if it did so soon. One still going after the limit has started,
   * and an error it has later is shown as any other's.
   */
  const tryStart = async (extension: Extension): Promise<{ error: unknown } | undefined> => {
    let decided = false
    let failure: { error: unknown } | undefined
    const starting = start(extension, (error) => {
      if (decided) extensionError(extension, error)
      else failure = { error }
    })
    if (starting) await withinLimit(starting.then(() => true), stopLimitMs)
    decided = true
    return failure
  }

  /**
   * Stops an extension that was on: its onStop, then the programs it started. One without an onStart has it called all
   * the same, as its hooks may have begun something; one whose onStart never ran doesn't. Resolves, never rejects, with
   * whether it stopped cleanly: its onStop ended without an error, and in time.
   */
  const stop = (extension: Extension): Promise<boolean> => {
    const again = stopping.get(extension)
    if (again) return again
    const ran = started.delete(extension) || !extension.onStart
    const result = ran ? callStop(extension) : true
    dropProvided(extension)
    if (typeof result === 'boolean') {
      stopSpawned(extension)
      return Promise.resolve(result)
    }
    const ended = withinLimit(result, stopLimitMs).then((clean) => {
      stopSpawned(extension)
      stopping.delete(extension)
      return clean
    })
    stopping.set(extension, ended)
    return ended
  }
  // Its onStop, called now: true or false when it ended at once, else a promise of it.
  const callStop = (extension: Extension): boolean | Promise<boolean> => {
    const failed = (error: unknown) => (extensionError(extension, error), false)
    try {
      const result: unknown = extension.onStop?.(contextOf(extension))
      return result instanceof Promise ? result.then(() => true, failed) : true
    } catch (error) {
      return failed(error)
    }
  }

  return {
    start: (extension: Extension) => void start(extension),
    tryStart,
    startAll: () => extensions.forEach((extension) => void start(extension)),
    stop,
    /** Kothar is quitting: every extension that's on stops, and any still stopping is waited for. */
    stopAll: () => Promise.all([...extensions.filter(isOn).map(stop), ...stopping.values()]),
    isStarted: (extension: Extension) => started.has(extension),
  }
}

/** What ended says, or false once it takes longer than the limit. */
async function withinLimit(ended: Promise<boolean>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), limitMs)))
  try {
    return await Promise.race([ended, late])
  } finally {
    clearTimeout(timer)
  }
}
