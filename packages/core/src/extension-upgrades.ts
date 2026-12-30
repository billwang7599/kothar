// Extensions' one-off upgrades (Extension.upgrades): offered, never run on their own. While one waits, the extension's
// sidebar tab and Settings page say "Update available: …" (ExtensionInfo.upgrade); Update runs every waiting version
// once, in order, in each place it's for; then "Updated: …" offers Undo until dismissed, or until the next start once
// seen. Not now mutes the tab's notice for that version only; Settings keeps Update until it's done.
//
// What's done is plain files, by the storage rule: <garage>/extensions/<id>/upgrades.json for the extension (its
// once-for-Kothar versions, Not now, the last update for Undo, a failure), and chats/<space id>/<id>/upgrades.json
// for each space's. A space made after a version shipped starts with it done (spaceCreated). A damaged one is moved aside
// (damaged-file.ts). What it said was done is then unknown, and an upgrade may not be safe to run twice (its backup would
// be written over), so those versions are offered again only where their own pending says there's something to do.
//
// A run that throws stops there (the places done stay done) and is tried again after a wait (RETRY_MS, longer each
// time) up to RUN_ATTEMPTS times in all, across restarts, since the user asked for it; then it shows its error with
// Try again. Nothing waits on it: the app works as usual.
import { mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Extension, ExtensionContext, ExtensionUpgrade, ExtensionUpgradeWhere } from '@kothar/extension-api'
import { checkNotUnread, readSavedJson, saveJson } from './damaged-file.ts'
import type { UpgradeAction, UpgradeInfo } from './shared.ts'
import { isRecord, messageOf } from './util.ts'

export const UPGRADES_FILE = 'upgrades.json'
export const RUN_ATTEMPTS = 3
const RETRY_MS = 30_000

// '' is Kothar as a whole (an upgrade without per), else a space's id.
type Place = string

// unsure: the file was damaged when this was the newest version, so which up to it were done isn't known.
type ExtensionFile = {
  unsure?: number
  // The once-for-Kothar versions done, up to this one.
  kothar?: number
  // Not now: the sidebar's notice stays hidden until a version past this one waits.
  declined?: number
  // The run that threw: its version, why, how many tries so far, and whether to go on trying (the user asked).
  failed?: { version: number; error: string; attempts: number; at: string; retry?: true }
  // The last update, for "Updated: …" and its Undo: the versions it ran, the places each changed, and whether a window
  // showed it (then it goes at the next start).
  last?: { versions: number[]; changed: Record<string, Place[]>; at: string; seen?: true }
}
type SpaceFile = { unsure?: number; done?: number }

export type UpgradesDeps = {
  garage: string
  extensions: () => readonly Extension[]
  /** Every space (and Home): the top-level chats, with their folders. */
  spaces: () => { id: string; dir: string }[]
  isOn: (extension: Extension) => boolean
  contextOf: (extension: Extension) => ExtensionContext
  /** Its info changed: the windows get it again. */
  changed: (extension: Extension) => void
  error: (extension: Extension, error: unknown) => void
  now: () => Date
  /** setTimeout, unref'd; tests pass their own. */
  later?: (run: () => void, ms: number) => void
  retryMs?: number
}

// What either file must hold to be read; anything else is damage.
const undamaged = <T extends ExtensionFile | SpaceFile>(value: unknown): T | undefined => {
  if (!isRecord(value)) return undefined
  const { last, failed } = value
  const numbers = ['unsure', 'done', 'kothar', 'declined'].every((key) => value[key] === undefined || typeof value[key] === 'number')
  const lastOk = last === undefined || (isRecord(last) && Array.isArray(last.versions) && isRecord(last.changed))
  return numbers && lastOk && (failed === undefined || isRecord(failed)) ? (value as T) : undefined
}
// newest: the latest version the file could have said was done, asked only when it's damaged.
const readJson = <T extends ExtensionFile | SpaceFile>(path: string, newest: () => number): T => {
  const saved = readSavedJson<T>(path, undamaged)
  if (saved.is === 'read') return saved.value
  if (saved.is !== 'damaged') return {} as T
  const file = { unsure: newest() } as T
  try {
    writeJson(path, file)
  } catch {
    // No room for it: the damaged file is safe, and this start still knows.
  }
  return file
}
const writeJson = (path: string, value: object) => {
  mkdirSync(dirname(path), { recursive: true })
  saveJson(path, value)
}
const whole = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0)

/** The extension's upgrades, checked and in version order; a bad list is an error and counts as none. */
export function upgradesOf(extension: Extension): ExtensionUpgrade[] {
  const list = extension.upgrades
  if (list === undefined) return []
  if (!Array.isArray(list)) throw new Error('upgrades must be a list')
  const seen = new Set<number>()
  for (const step of list) {
    if (!step || typeof step !== 'object') throw new Error('Each upgrade is an object')
    if (!whole(step.version)) throw new Error('An upgrade’s version is a whole number, 1 or more')
    if (seen.has(step.version)) throw new Error(`Two upgrades have version ${step.version}`)
    seen.add(step.version)
    if (typeof step.title !== 'string' || !step.title.trim()) throw new Error(`Upgrade ${step.version} needs a title`)
    if (typeof step.done !== 'string' || !step.done.trim()) throw new Error(`Upgrade ${step.version} needs its done line`)
    if (typeof step.run !== 'function') throw new Error(`Upgrade ${step.version} needs a run`)
    if (step.per !== undefined && step.per !== 'space') throw new Error(`Upgrade ${step.version}: per is 'space' or left out`)
  }
  return [...list].sort((a, b) => a.version - b.version)
}

/** "A", "A and B", "A, B and C": the waiting upgrades' titles as one line. */
export const joinTitles = (titles: string[]) =>
  titles.length <= 1 ? (titles[0] ?? '') : `${[titles[0]!, ...titles.slice(1, -1).map(lower)].join(', ')} and ${lower(titles.at(-1)!)}`
const lower = (text: string) => (/^[A-Z][a-z]/.test(text) ? text[0]!.toLowerCase() + text.slice(1) : text)

export function openUpgrades(deps: UpgradesDeps) {
  const later = deps.later ?? ((run, ms) => setTimeout(run, ms).unref?.())
  const retryMs = deps.retryMs ?? RETRY_MS
  const fileOf = (extension: Extension) => join(deps.garage, 'extensions', extension.id, UPGRADES_FILE)
  const spaceFileOf = (dir: string, extension: Extension) => join(dir, extension.id, UPGRADES_FILE)
  const newest = (extension: Extension, per: ExtensionUpgrade['per']) => stepsOf(extension).filter((step) => step.per === per).at(-1)?.version ?? 0
  const read = (extension: Extension) => readJson<ExtensionFile>(fileOf(extension), () => newest(extension, undefined))
  const readSpace = (extension: Extension, dir: string) => readJson<SpaceFile>(spaceFileOf(dir, extension), () => newest(extension, 'space'))
  const write = (extension: Extension, file: ExtensionFile) => writeJson(fileOf(extension), file)
  // Runs going now, by extension id, with the extension's progress line.
  const running = new Map<string, { progress?: string }>()
  // What infoOf worked out, by extension id: it reads a file per space, and Settings asks often. Anything the user or a
  // run does clears it (changed).
  const known = new Map<string, UpgradeInfo>()
  const changed = (extension: Extension) => {
    known.delete(extension.id)
    deps.changed(extension)
  }

  const stepsOf = (extension: Extension) => {
    try {
      return upgradesOf(extension)
    } catch (error) {
      deps.error(extension, error)
      return []
    }
  }
  const whereOf = (place: Place): ExtensionUpgradeWhere => (place ? { spaceId: place } : {})
  const placesOf = (step: ExtensionUpgrade) => (step.per === 'space' ? deps.spaces() : [{ id: '', dir: '' }])
  // A place, with the versions done there and those only pending can tell about (unsure).
  const stateOf = (extension: Extension, place: { id: Place; dir: string }, file: ExtensionFile) => {
    const saved = place.id ? readSpace(extension, place.dir) : { done: file.kothar, unsure: file.unsure }
    return { ...place, done: whole(saved.done), unsure: whole(saved.unsure) }
  }
  const hasWork = (extension: Extension, step: ExtensionUpgrade, place: { id: Place; unsure: number }) => {
    if (!step.pending) return step.version > place.unsure
    try {
      return step.pending(whereOf(place.id), deps.contextOf(extension)) === true
    } catch (error) {
      deps.error(extension, error)
      return false
    }
  }
  /** The versions still to run, each with the places that have something to do. */
  const waiting = (extension: Extension, file = read(extension)) =>
    stepsOf(extension).flatMap((step) => {
      const places = placesOf(step).map((place) => stateOf(extension, place, file)).filter((place) => place.done < step.version)
      return places.length && places.some((place) => hasWork(extension, step, place)) ? [{ step, places }] : []
    })

  function infoOf(extension: Extension): UpgradeInfo | undefined {
    if (!extension.upgrades || !deps.isOn(extension)) return undefined
    const cached = known.get(extension.id)
    if (cached) return cached
    const info = work(extension)
    known.set(extension.id, info)
    return info
  }
  function work(extension: Extension): UpgradeInfo {
    const file = read(extension)
    const steps = stepsOf(extension)
    const run = running.get(extension.id)
    if (run) {
      const titles = waiting(extension, file).map(({ step }) => step.title)
      return { status: 'running', title: joinTitles(titles), ...(run.progress && { progress: run.progress }) }
    }
    const left = waiting(extension, file)
    const failing = file.failed && left.some(({ step }) => step.version === file.failed!.version) ? file.failed : undefined
    if (failing?.retry) return { status: 'running', title: joinTitles(left.map(({ step }) => step.title)), progress: 'Trying again shortly' }
    if (failing) {
      return { status: 'failed', version: failing.version, title: joinTitles(left.map(({ step }) => step.title)), error: failing.error, ...(whole(file.declined) >= failing.version && { muted: true as const }) }
    }
    if (left.length) {
      const version = left.at(-1)!.step.version
      return { status: 'available', version, title: joinTitles(left.map(({ step }) => step.title)), ...(whole(file.declined) >= version && { muted: true as const }) }
    }
    if (file.last) {
      const ran = steps.filter((step) => file.last!.versions.includes(step.version))
      const changed = ran.filter((step) => (file.last!.changed[step.version] ?? []).length)
      if (changed.length) {
        const undo = changed.every((step) => typeof step.undo === 'function')
        return { status: 'done', title: joinTitles(changed.map((step) => step.done)), ...(undo && { undo: true as const }) }
      }
    }
    return { status: 'current' }
  }

  // Runs every waiting version, in order, in each of its places; each place is marked done as it finishes.
  // A retry goes to the extension as it is by then: an update may have replaced it.
  const runAgain = (id: string) => {
    const extension = deps.extensions().find((other) => other.id === id)
    if (extension) void run(extension)
  }
  async function run(extension: Extension) {
    if (running.has(extension.id) || !deps.isOn(extension)) return
    const start = read(extension)
    try {
      checkNotUnread(fileOf(extension))
    } catch (error) {
      // What's done couldn't be recorded, so nothing runs.
      deps.error(extension, error)
      return
    }
    const state: { progress?: string } = {}
    running.set(extension.id, state)
    changed(extension)
    const context = deps.contextOf(extension)
    // An "Updated" not yet seen (a run that failed partway, say) is added to, so its Undo covers both.
    let last: NonNullable<ExtensionFile['last']> = start.last && !start.last.seen ? start.last : { versions: [], changed: {}, at: deps.now().toISOString() }
    let current: ExtensionUpgrade | undefined
    try {
      for (const { step, places } of waiting(extension, start)) {
        current = step
        for (const [index, place] of places.entries()) {
          const where = whereOf(place.id)
          // Which space it's on, until the extension says more.
          if (places.length > 1) {
            state.progress = `${index + 1} of ${places.length} spaces`
            changed(extension)
          }
          let didChange = false
          if (place.id) checkNotUnread(spaceFileOf(place.dir, extension))
          if (hasWork(extension, step, place)) {
            const result = await step.run(where, context, (text) => {
              state.progress = String(text).slice(0, 80)
              changed(extension)
            })
            didChange = !(result && typeof result === 'object' && result.changed === false)
          }
          if (place.id) writeJson(spaceFileOf(place.dir, extension), { ...readSpace(extension, place.dir), done: step.version })
          const file = read(extension)
          const changedHere = didChange ? [...(last.changed[step.version] ?? []), place.id] : (last.changed[step.version] ?? [])
          last = {
            ...last,
            versions: last.versions.includes(step.version) ? last.versions : [...last.versions, step.version],
            changed: { ...last.changed, [step.version]: changedHere },
          }
          write(extension, { ...file, ...(!place.id && { kothar: step.version }), last })
        }
      }
      const { failed: _, ...file } = read(extension)
      write(extension, file)
    } catch (error) {
      const file = read(extension)
      const prior = file.failed
      const attempts = (prior && prior.version === current?.version ? prior.attempts : 0) + 1
      const retry = attempts < RUN_ATTEMPTS
      write(extension, { ...file, failed: { version: current?.version ?? 0, error: messageOf(error), attempts, at: deps.now().toISOString(), ...(retry && { retry: true as const }) } })
      if (retry) later(() => runAgain(extension.id), retryMs * 4 ** (attempts - 1))
    } finally {
      running.delete(extension.id)
      changed(extension)
    }
  }

  async function undo(extension: Extension) {
    const file = read(extension)
    if (!file.last || running.has(extension.id)) return
    const steps = stepsOf(extension).filter((step) => file.last!.versions.includes(step.version)).reverse()
    const context = deps.contextOf(extension)
    for (const step of steps) {
      if (!step.undo) continue
      for (const place of file.last.changed[step.version] ?? []) {
        try {
          await step.undo(whereOf(place), context)
        } catch (error) {
          deps.error(extension, error)
          return
        }
      }
    }
    const { last: _, ...rest } = read(extension)
    write(extension, rest)
    changed(extension)
  }

  return {
    infoOf,
    run,
    undo,
    /** The user's answer from a notice or Settings. */
    act(extension: Extension, action: UpgradeAction) {
      const file = read(extension)
      if (action === 'run') {
        if (file.failed) {
          const { failed: _, ...rest } = file
          write(extension, rest)
        }
        return run(extension)
      }
      if (action === 'undo') return undo(extension)
      if (action === 'decline') {
        const left = waiting(extension, file)
        if (left.length) write(extension, { ...file, declined: left.at(-1)!.step.version })
      } else if (action === 'dismiss') {
        if (!file.last) return
        const { last: _, ...rest } = file
        write(extension, rest)
      } else if (action === 'seen') {
        if (!file.last || file.last.seen) return
        write(extension, { ...file, last: { ...file.last, seen: true } })
        return
      } else return
      changed(extension)
    },
    /**
     * The extension started: what a window saw of its last "Updated" goes, and a run the user started that failed
     * carries on once its wait is over.
     */
    started(extension: Extension) {
      if (!extension.upgrades) return
      const file = read(extension)
      known.delete(extension.id)
      if (file.last?.seen) {
        const { last: _, ...rest } = file
        write(extension, rest)
      }
      const failed = file.failed
      if (failed?.retry) {
        const wait = Date.parse(failed.at) + retryMs * 4 ** (failed.attempts - 1) - deps.now().getTime()
        later(() => runAgain(extension.id), Math.max(0, wait))
      }
    },
    /** A new space has nothing from before: every per-space version is done there. */
    spaceCreated(dir: string) {
      for (const extension of deps.extensions()) {
        const latest = stepsOf(extension).filter((step) => step.per === 'space').at(-1)
        if (!latest) continue
        try {
          writeJson(spaceFileOf(dir, extension), { done: latest.version })
        } catch (error) {
          // A full disk: the space is made all the same, and at worst is offered an upgrade it has no need of.
          console.error(`Kothar couldn't note ${extension.name}'s upgrades as done in ${dir}: ${messageOf(error)}`)
        }
        known.delete(extension.id)
      }
    },
  }
}
