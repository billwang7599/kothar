// Putting a community extension's installed version to work while Kothar runs, so turning one on needs no restart: which
// ones can, loading it beside everything else (community-import.ts), and what's told once it's in. What the user
// switched is extension-switches.ts; starting and stopping it, extension-start-stop.ts.
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import { type Approval, filesOf, reviewOf, sameFiles } from './approvals.ts'
import type { CommunityEntry } from './community-import.ts'
import { clashOf } from './community-load.ts'
import { setReplaced } from './extension-copy.ts'
import { type CommunityInstall, installedExtensions } from './installed-items.ts'
import type { RestartChange } from './shared.ts'
import { messageOf } from './util.ts'

export type SwapDeps = {
  garage: string
  /** Every extension, in order: a new version takes its old one's (or its stub's) place. */
  extensions: Extension[]
  /** Community extensions by id, whose state here says what's happening to each. */
  community: Map<string, CommunityEntry>
  /** The community extensions this run imported, whether or not they loaded, by id with their name. */
  imported: Map<string, string>
  /** Those installed again since this run imported them. */
  reinstalled: Set<string>
  isOn: (extension: Extension) => boolean
  approvalOf: (id: string) => Approval | undefined
  isQuitting: () => boolean
  /** Its code is about to run in this process: errors in it are its own from now on (extension-errors.ts). */
  watch: (install: CommunityInstall) => void
  /** Loads the installed version as a new copy (community-import.ts openLiveLoading). */
  load: (install: CommunityInstall) => Promise<Extension>
  /** A version took its place among the extensions: it starts, if it's on. */
  arrived: (extension: Extension) => void
  /** What a community extension's row says changed. */
  changed: (id: string) => void
}

// What reaches past Kothar: an extension with any of these can have something going that Kothar can't see.
const OUTSIDE = ['network', 'files', 'run'] as const
const reachesOutside = ({ uses }: Pick<ExtensionManifest, 'uses'>) => OUTSIDE.some((use) => uses.includes(use))

// Its own chats load only as Kothar starts (chat-lifecycle.ts loadAll).
const startsWithKothar = ({ uses }: Pick<ExtensionManifest, 'uses'>) => uses.includes('chats')

export function openSwaps(deps: SwapDeps) {
  const { garage, extensions, community, imported, reinstalled, isOn, approvalOf, isQuitting, changed } = deps
  // Those whose onStop hasn't ended, and those that may have left something running: a restart clears it.
  const stopping = new Set<string>()
  const leftRunning = new Set<string>()
  // One after another, as each is noted on disk while its code gets its first turn.
  let queue: Promise<unknown> = Promise.resolve()

  const extensionOf = (id: string) => extensions.find((extension) => extension.id === id)
  const installOf = (id: string) => installedExtensions(garage).find(({ manifest }) => manifest.id === id)

  /** Whether an extension that isn't loaded starts as soon as it's on, without a restart. */
  const canStart = (id: string) => {
    const entry = community.get(id)
    if (!entry || entry.running !== undefined || entry.loadError !== undefined || entry.held || entry.froze) return false
    return !startsWithKothar(entry.manifest) && !leftRunning.has(id)
  }

  /** Starts every extension that's on, isn't loaded and can start now. Called after anything that may have changed that. */
  const startWaiting = () => {
    for (const [id, entry] of community) {
      const extension = extensionOf(id)
      if (!extension || !isOn(extension) || entry.switching || stopping.has(id) || !canStart(id)) continue
      entry.switching = {}
      changed(id)
      queue = queue.then(() => bringIn(id))
    }
  }

  // Loads the installed version and puts it in its stub's place. Never rejects: what went wrong shows on its row.
  const bringIn = async (id: string): Promise<void> => {
    const install = installOf(id)
    const wanted = () => {
      const extension = extensionOf(id)
      return !isQuitting() && community.has(id) && !!extension && isOn(extension)
    }
    try {
      // Only the files the user turned on: edited since, they wait to be turned on again.
      if (!install || !wanted() || reviewOf(garage, approvalOf(id), install) !== undefined) return
      const files = filesOf(install.dir)
      let extension: Extension
      try {
        deps.watch(install)
        extension = await deps.load(install)
        const clash = clashOf(extension, extensions.filter((other) => other.id !== id))
        if (clash) throw new Error(clash)
      } catch (error) {
        const entry = community.get(id)
        if (!entry) return
        imported.set(id, install.manifest.name)
        entry.loadError = messageOf(error)
        return console.error(`Couldn't start the community extension in ${install.dir}: ${entry.loadError}`)
      }
      const entry = community.get(id)
      const at = extensions.findIndex((other) => other.id === id)
      if (isQuitting() || !entry || at < 0) return
      // Another version was installed while this one loaded: that one it is.
      if (!sameFiles(filesOf(install.dir), files)) return bringIn(id)
      extensions[at] = extension
      entry.running = install.manifest.version
      imported.set(id, install.manifest.name)
      reinstalled.delete(id)
      delete entry.switching
      deps.arrived(extension)
    } catch (error) {
      console.error(`Couldn't start the community extension ${id}:`, error)
    } finally {
      delete community.get(id)?.switching
      if (!isQuitting()) changed(id)
    }
  }

  return {
    canStart,
    startWaiting,
    /** Its code was asked to stop: clean says whether it did (extension-start-stop.ts). */
    stopped(extension: Extension, clean: Promise<boolean>) {
      const { id } = extension
      const entry = community.get(id)
      if (!entry?.running) return
      // An extension that reaches past Kothar and has no onStop can't have cleared anything up.
      const tidies = extension.onStop !== undefined || !reachesOutside(entry.manifest)
      stopping.add(id)
      void clean.then((stopped) => {
        stopping.delete(id)
        if (stopped && tidies) leftRunning.delete(id)
        else leftRunning.add(id)
        if (extensionOf(id) !== extension) setReplaced(extension, true)
        if (isQuitting()) return
        changed(id)
        startWaiting()
      })
    },
    /** Its code may not use Kothar any more, once it has stopped. */
    uninstalled(extension: Extension) {
      if (!stopping.has(extension.id)) setReplaced(extension, true)
    },
    /** What only a restart changes, for one that's on: started for the first time, or updated. */
    restartFor(id: string, on: boolean): RestartChange['change'] | undefined {
      const entry = community.get(id)
      if (entry?.switching || stopping.has(id)) return undefined
      if (!entry || !on) return leftRunning.has(id) ? 'stop' : undefined
      if (entry.running === undefined) return entry.loadError !== undefined || canStart(id) ? undefined : 'start'
      return reinstalled.has(id) ? 'update' : undefined
    },
  }
}

export type Swaps = ReturnType<typeof openSwaps>
