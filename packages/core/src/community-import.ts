// Loading the community extensions installed in the garage, as Kothar starts and one at a time while it runs: which may
// run, the checks before any of their code does, and the import itself.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import { approvalsFor, approvalsUnread, frozeBefore, logHistory, reviewOf } from './approvals.ts'
import { undoUpdate, updateDone } from './kept-version.ts'
import { copyOf } from './extension-copy.ts'
import { allowedBy } from './extension-asks.ts'
import { noteStarting, stuckExtensions } from './extension-starting.ts'
import { doesUnasked, usesOf } from './extension-uses.ts'
import { loadErrorOf } from './extensions.ts'
import { checkIcons } from './icons.ts'
import { type CommunityInstall, installedExtensions } from './installed-items.ts'
import { EXTENSION_MAIN } from './market-release.ts'
import { openScanCache } from './scan-cache.ts'
import { EXTENSION_USES, FROZE_KOTHAR, type ExtensionSwitching, type InstalledItem } from './shared.ts'

// A community extension installed in the garage. extension is set when this run of Kothar loaded it as it started, which
// happens only for extensions the user turned on; loadError says why one that's on didn't load. held and froze say why
// one wasn't imported at all: its files aren't the ones the user turned on, or it froze Kothar as it last started (kept
// while it's off, too). sha256: its files, as loaded. wentBack: what the user hears when its update couldn't load, so
// this is the version from before it.
export type CommunityExtension = CommunityInstall & { extension?: Extension; loadError?: string; held?: string; froze?: true; sha256?: Record<string, string>; wentBack?: string }

// An extension whose import hasn't ended after this isn't loaded: the ones after it are waiting.
const LOAD_LIMIT_MS = 30_000

// Kothar quitting while an extension's import still has less than this is no sign that it's stuck.
const SLOW_IMPORT_MS = 5000

const UNREAD_LIST = "Kothar can't read its list of the extensions you turned on just now. Restart Kothar to try again."

// Loads <garage>/community/<id>/main.mjs for each extension that's on, and only while its files are the ones the user
// turned on (see approvals.ts). An extension that's off is never imported, so installing one runs none of its code.
// switchedOn is the extension's own switch alone (isOn also needs the Community extensions switch); it decides which
// extensions a garage without approvals yet carries over.
// It runs at startup, before the core opens, so the clock defaults here; tests pass their own.
export async function loadCommunityExtensions(
  garage: string,
  isOn: (id: string) => boolean,
  switchedOn: (id: string) => boolean = isOn,
  // quit: aborted when the user quits before Kothar is up. version: Kothar's, for what it keeps between starts
  // (scan-cache.ts).
  { now = () => new Date(), quit, version }: { now?: () => Date; quit?: AbortSignal; version?: string } = {},
): Promise<CommunityExtension[]> {
  const loaded: CommunityExtension[] = []
  const installs = installedExtensions(garage)
  const approvals = approvalsFor(garage, now, installs, switchedOn)
  const unread = approvalsUnread(garage)
  // Kept in the note until their switches are off (core.ts), so a second one that freezes this start doesn't bring the
  // first back.
  const stuck = stuckExtensions(garage)
  const scans = openScanCache(garage, version)
  for (const install of installs) {
    const { manifest, dir } = install
    const approval = approvals[manifest.id]
    // One replaced by another version since it froze Kothar says nothing about that: this version never tried.
    const froze =
      frozeBefore(approval, manifest.version) || (stuck.includes(manifest.id) && (!approval || approval.version === manifest.version))
    const on = isOn(manifest.id)
    // Off, its files are only looked at when its row has more to say than "Off".
    const review = on || froze ? reviewOf(garage, approval, install) : undefined
    const why = { ...(review && !unread && { held: review }), ...(froze && { froze: true as const }) }
    if (!on) {
      if (approval?.previous) updateDone(garage, manifest.id)
      loaded.push({ ...install, ...why })
      continue
    }
    if (review && unread) {
      // It may well be on the list, so its switch stays on (a held one's goes off) and the next start looks again.
      console.error(`Didn't start the community extension in ${dir}: ${UNREAD_LIST}`)
      logHistory(garage, now, { id: manifest.id, event: 'held', version: manifest.version, reason: UNREAD_LIST })
      loaded.push({ ...install, loadError: UNREAD_LIST })
      continue
    }
    if (review || froze) {
      const reason = [froze && FROZE_KOTHAR, review].filter(Boolean).join(', and ')
      console.error(`Didn't start the community extension in ${dir}: ${reason}`)
      logHistory(garage, now, { id: manifest.id, event: 'held', version: manifest.version, reason })
      loaded.push({ ...install, ...why })
      continue
    }
    // As the built-in ones (extensions.ts), one at a time.
    await nextEventLoopTurn()
    const startedAt = now().getTime()
    const quitting = () => {
      if (now().getTime() - startedAt < SLOW_IMPORT_MS) noteStarting(garage, stuck)
    }
    quit?.addEventListener('abort', quitting)
    noteStarting(garage, [...stuck, manifest.id])
    try {
      loaded.push({ ...install, extension: await importCommunityExtension(install, scans), sha256: approval!.sha256 })
      // Updated before Kothar quit: it runs now.
      if (approval?.previous) updateDone(garage, manifest.id)
    } catch (error) {
      console.error(`Skipped the community extension in ${dir}: ${error instanceof Error ? error.message : error}`)
      loaded.push((await loadPrevious(garage, now, install, error, scans)) ?? { ...install, loadError: loadErrorOf(error, true) })
    } finally {
      quit?.removeEventListener('abort', quitting)
      noteStarting(garage, stuck)
    }
  }
  scans.save()
  return loaded
}

// An updated extension that can't load gives way to the version from before its update, if that was kept.
async function loadPrevious(garage: string, now: () => Date, { manifest }: CommunityInstall, error: unknown, scans: ReturnType<typeof openScanCache>): Promise<CommunityExtension | undefined> {
  const why = loadErrorOf(error, true)
  try {
    const approval = undoUpdate(garage, now, manifest.id, why)
    const install = approval && installedExtensions(garage).find((other) => other.manifest.id === manifest.id)
    if (!install) return undefined
    const back = { ...install, wentBack: `${manifest.name} ${manifest.version} couldn't load, so Kothar went back to ${install.manifest.version}: ${why}` }
    try {
      return { ...back, extension: await importCommunityExtension(install, scans), sha256: approval.sha256 }
    } catch (failed) {
      return { ...back, loadError: loadErrorOf(failed, true) }
    }
  } catch (failed) {
    console.error(`Couldn't put back the last version of ${manifest.id}: ${failed instanceof Error ? failed.message : failed}`)
    return undefined
  }
}

/**
 * Loads one while Kothar runs, once the user turned it on, with the same checks and the same note on disk as at a start.
 * Always a new copy with a state of its own, whatever this run loaded before. Throws why it can't run, in words for the
 * user. One at a time: extension-swap.ts queues them, as the note names whichever is loading now.
 */
export function openLiveLoading(garage: string, now: () => Date) {
  let copies = 0
  let loadingSince: number | undefined
  return {
    async load(install: CommunityInstall): Promise<Extension> {
      const others = stuckExtensions(garage)
      noteStarting(garage, [...others, install.manifest.id])
      loadingSince = now().getTime()
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("it didn't finish loading")), LOAD_LIMIT_MS)
      })
      try {
        return await Promise.race([importCommunityExtension(install, openScanCache(garage, undefined), ++copies), late])
      } catch (error) {
        throw new Error(loadErrorOf(error, true), { cause: error })
      } finally {
        clearTimeout(timer)
        loadingSince = undefined
        noteStarting(garage, others)
      }
    },
    /** Kothar is quitting: one that has only just begun to load is no sign that it's stuck. */
    quitting() {
      if (loadingSince !== undefined && now().getTime() - loadingSince < SLOW_IMPORT_MS) noteStarting(garage, [])
    },
  }
}

// Imports one installed community extension's main.mjs, after the checks that keep code that breaks its manifest from
// running, and returns its Extension. Throws why it can't run. The caller checks the user turned these files on.
// copy: which copy of this run it is, for one loaded after the start.
async function importCommunityExtension({ manifest, dir }: CommunityInstall, scans: ReturnType<typeof openScanCache>, copy?: number): Promise<Extension> {
  // Checked before import, so an extension that would break its list runs none of its code.
  const source = readFileSync(join(dir, EXTENSION_MAIN), 'utf8')
  const hash = createHash('sha256').update(source).digest('hex')
  const found = scans.usesIn(source, hash)
  const unlistedNode = found.node.filter((use) => !manifest.uses.includes(use))
  if (unlistedNode.length) {
    const list = unlistedNode.map((use) => `"${use}" (${EXTENSION_USES[use].toLowerCase()})`).join(', ')
    throw new Error(`its main.mjs uses Node's own APIs for ${list} without listing it in its manifest`)
  }
  // Its host calls too, so one that would be refused mid-chat says so here, in Settings, before it runs.
  const unlistedHost = found.host.filter((use) => !allowedBy(manifest.uses)(use))
  if (unlistedHost.length) {
    const list = unlistedHost.map((use) => `"${use}"`).join(', ')
    throw new Error(
      `${manifest.name} needs an update. It ${doesUnasked(unlistedHost)} without asking to, so Kothar won't start it until an update asks (its manifest's uses need ${list})`,
    )
  }
  // Node keeps every module it imported, so a core restarted in the same process (npm run dev) would get the old main.mjs
  // back; the file's time and contents ask for the one on disk now.
  const at = `${statSync(join(dir, EXTENSION_MAIN)).mtimeMs}-${hash.slice(0, 16)}${copy === undefined ? '' : `-${copy}`}`
  const url = `${pathToFileURL(join(dir, EXTENSION_MAIN)).href}?at=${at}`
  const extension: Extension | undefined = (await import(url)).default
  if (!extension || typeof extension !== 'object') throw new Error('main.mjs has no default export')
  if (extension.id !== manifest.id) throw new Error(`its id "${extension.id}" is not its manifest's "${manifest.id}"`)
  if (extension.settings?.some((s) => s.key === 'enabled')) throw new Error('"enabled" is not a setting key')
  checkIcons(extension)
  const unlisted = usesOf(extension).filter((use) => !manifest.uses.includes(use))
  if (unlisted.length) {
    throw new Error(`it uses ${unlisted.map((use) => `"${use}"`).join(', ')} without listing it in its manifest`)
  }
  return copyOf(extension, manifest.uses)
}

/**
 * A community extension as the core keeps it: what's installed, the version loaded, why it didn't load or start, and
 * whether a version is on its way in right now (extension-swap.ts).
 */
export type CommunityEntry = {
  manifest: ExtensionManifest
  item: InstalledItem
  running?: string
  /** The running version's files, as loaded. */
  sha256?: Record<string, string>
  /** What to tell the user once: its update couldn't load as Kothar started. */
  wentBack?: string
  loadError?: string
  held?: string
  froze?: true
  switching?: ExtensionSwitching
}

/** An extension that didn't load (off, or broken) as a stub with no hooks, so it can still be turned on or off. */
export const stubOf = ({ id, name, description }: ExtensionManifest): Extension => ({ id, name, description, enabledByDefault: false })
