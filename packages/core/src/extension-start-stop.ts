// Starting an extension's background work (onStart) and stopping it (onStop): when it may start, what goes once it stops,
// and whether it stopped cleanly. Which extensions run at all is extension-running.ts; what the user switched,
// extension-switches.ts.
import type { Extension, ExtensionContext } from '@kothar/extension-api'
import { noteStarting, stuckExtensions } from './extension-starting.ts'

/** How long an extension's onStop may take. Past it, Kothar goes on without it, and it didn't stop cleanly. */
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
  const upgradesTold = new Set<string>()
  // Those whose onStop hasn't ended yet: one turned on again meanwhile starts after it.
  const stopping = new Map<Extension, Promise<boolean>>()

  const run = (extension: Extension) => {
    if (!upgradesTold.has(extension.id)) {
      upgradesTold.add(extension.id)
      deps.upgradesStarted(extension)
    }
    started.add(extension)
    try {
      const result: unknown = extension.onStart?.(contextOf(extension))
      if (result instanceof Promise) result.catch((error) => extensionError(extension, error))
    } catch (error) {
      extensionError(extension, error)
    }
  }

  const start = (extension: Extension) => {
    if (!ready() || !isOn(extension) || started.has(extension)) return
    const before = stopping.get(extension)
    if (before) return void before.then(() => start(extension))
    // Noted until its code gives the turn back, so one that never does is left off at the next start.
    const noted = community.has(extension.id) && !!(extension.onStart || extension.upgrades)
    // Beside one being imported meanwhile (community-import.ts), whose note stays.
    const others = noted ? stuckExtensions(garage) : []
    if (noted) noteStarting(garage, [...others, extension.id])
    try {
      run(extension)
    } finally {
      if (noted) noteStarting(garage, others)
    }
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
    start,
    startAll: () => extensions.forEach(start),
    stop,
    /** Kothar is quitting: every extension that's on stops, and any still stopping is waited for. */
    stopAll: () => Promise.all([...extensions.filter(isOn).map(stop), ...stopping.values()]),
    isStarted: (extension: Extension) => started.has(extension),
  }
}

/** What stopped says, or false once it takes longer than the limit. */
async function withinLimit(stopped: Promise<boolean>, limitMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), limitMs)))
  try {
    return await Promise.race([stopped, late])
  } finally {
    clearTimeout(timer)
  }
}
