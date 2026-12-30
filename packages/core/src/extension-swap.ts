// Putting a community extension's installed version to work while Kothar runs, so turning one on or updating it needs no
// restart: which ones can, loading it beside everything else (community-import.ts), waiting until the version it
// replaces is quiet (extension-busy.ts), and the swap, which puts the old one back if the new one won't start. What the
// user switched is extension-switches.ts; starting and stopping it, extension-start-stop.ts.
import type { Extension, ExtensionManifest, ExtensionUse } from '@kothar/extension-api'
import { type Approval, filesOf, reviewOf, sameFiles } from './approvals.ts'
import { type CommunityEntry, stubOf } from './community-import.ts'
import { clashOf } from './community-load.ts'
import { onQuiet, setReplaced, usesOfCopy } from './extension-copy.ts'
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
  /** Those installed with other files since this run imported them. */
  reinstalled: Set<string>
  isOn: (extension: Extension) => boolean
  approvalOf: (id: string) => Approval | undefined
  isQuitting: () => boolean
  /** Its code is about to run in this process: errors in it are its own from now on (extension-errors.ts). */
  watch: (install: CommunityInstall) => void
  /** Loads the installed version as a new copy (community-import.ts openLiveLoading). */
  load: (install: CommunityInstall) => Promise<Extension>
  /** Why the copy can't be stopped just now, in words that finish "Updates when …". */
  busy: (extension: Extension) => string | undefined
  isStarted: (extension: Extension) => boolean
  /** Calls its onStop, then stops its programs; whether it stopped cleanly. */
  stop: (extension: Extension) => Promise<boolean>
  /** Starts it, if it's on; why it couldn't. */
  tryStart: (extension: Extension) => Promise<{ error: unknown } | undefined>
  /** Moves its saved settings to the version it's written for; why it couldn't, and how to put them back as they were. */
  moveSettings: (extension: Extension) => { problem?: string; undo: () => void }
  /** What an extension declares changed with the copy that's in its place now (its model roles). */
  placed: (extension: Extension) => void
  /** A version that wasn't loaded took its place among the extensions: it starts, if it's on. */
  arrived: (extension: Extension) => void
  /** An updated version runs in place of the last one: what it shows is drawn again. */
  replaced: (extension: Extension) => void
  /** The new version runs: the old one's files go (kept-version.ts updateDone). */
  settle: (id: string) => void
  /** The new version can't run: the old one's files and approval go back. False when there's nothing to go back to. */
  goBack: (id: string, reason: string) => boolean
  /** What a community extension's row says changed. */
  changed: (id: string) => void
  /** Tells the user. */
  tell: (message: string) => void
  /** How often a copy that waits is looked at again; the end of its own work is heard at once. */
  checkMs?: number
}

// What reaches past Kothar: an extension with any of these can have something going that Kothar can't see.
const OUTSIDE = ['network', 'files', 'run'] as const
const reachesOutside = (uses: readonly ExtensionUse[]) => OUTSIDE.some((use) => uses.includes(use))

// Its own chats load only as Kothar starts (chat-lifecycle.ts loadAll).
const startsWithKothar = (uses: readonly ExtensionUse[]) => uses.includes('chats')

/** A version on its way in. Another one installed, or the extension turned off, ends it. */
type Job = { id: string; critical?: Promise<void> }

const nextTurn = () => new Promise<void>((resolve) => setImmediate(resolve))

export function openSwaps(deps: SwapDeps) {
  const { garage, extensions, community, imported, reinstalled, isOn, approvalOf, isQuitting, changed, checkMs = 1000 } = deps
  // Those whose onStop hasn't ended, and those that may have left something running: a restart clears it.
  const stopping = new Set<string>()
  const leftRunning = new Set<string>()
  // Uninstalled, without a word on whether anything of them goes on: installed again, they start with Kothar.
  const unsure = new Set<string>()
  // Updates that didn't work out and couldn't be undone either: not tried again until other files come.
  const gaveUp = new Set<string>()
  const jobs = new Map<string, Job>()
  // One after another, as each is noted on disk while its code gets its first turn.
  let queue: Promise<unknown> = Promise.resolve()

  const extensionOf = (id: string) => extensions.find((extension) => extension.id === id)
  const installOf = (id: string) => installedExtensions(garage).find(({ manifest }) => manifest.id === id)
  const usesOf = (extension: Extension) => usesOfCopy(extension) ?? community.get(extension.id)?.manifest.uses ?? []

  /** Whether nothing of a loaded copy goes on once it has stopped: all it has is Kothar's, or it says so (Extension.busy). */
  const clearsUp = (extension: Extension) =>
    !startsWithKothar(usesOf(extension)) && (!reachesOutside(usesOf(extension)) || typeof extension.busy === 'function')

  /** Whether an extension that isn't loaded starts as soon as it's on, without a restart. */
  const canStart = (id: string) => {
    const entry = community.get(id)
    if (!entry || entry.running !== undefined || entry.loadError !== undefined || entry.held || entry.froze) return false
    return !startsWithKothar(entry.manifest.uses) && !leftRunning.has(id) && !unsure.has(id)
  }

  /** Whether an update of the version that's running takes its place without a restart. */
  const canUpdate = (id: string) => {
    const entry = community.get(id)
    const extension = extensionOf(id)
    return !!extension && entry?.running !== undefined && !startsWithKothar(entry.manifest.uses) && !leftRunning.has(id) && clearsUp(extension)
  }

  // An extension that's off, with another version installed since it was loaded: turned on, it starts as that one.
  const unloadStopped = (id: string, entry: CommunityEntry) => {
    const extension = extensionOf(id)
    if (!extension || !reinstalled.has(id) || !canUpdate(id) || isOn(extension) || stopping.has(id) || deps.isStarted(extension)) return
    setReplaced(extension, true)
    extensions[extensions.indexOf(extension)] = stubOf(entry.manifest)
    delete entry.running
    reinstalled.delete(id)
  }

  /** Puts every version that can go in now on its way. Called after anything that may have changed that. */
  const startWaiting = () => {
    for (const [id, entry] of community) {
      unloadStopped(id, entry)
      const extension = extensionOf(id)
      if (!extension || !isOn(extension) || jobs.has(id) || stopping.has(id) || gaveUp.has(id)) continue
      if (!canStart(id) && !(reinstalled.has(id) && canUpdate(id))) continue
      const install = installOf(id)
      // Only the files the user turned on: edited since, or an update they haven't confirmed, they wait.
      if (!install || reviewOf(garage, approvalOf(id), install) !== undefined) continue
      const job: Job = { id }
      jobs.set(id, job)
      show(job, {})
      queue = queue.then(() => bringIn(job, install))
    }
  }

  const show = (job: Job, switching: CommunityEntry['switching']) => {
    const entry = community.get(job.id)
    if (!entry || jobs.get(job.id) !== job || (entry.switching && entry.switching.waitsFor === switching?.waitsFor)) return
    entry.switching = switching
    changed(job.id)
  }
  const finish = (job: Job) => {
    if (jobs.get(job.id) !== job) return
    jobs.delete(job.id)
    delete community.get(job.id)?.switching
    if (!isQuitting()) changed(job.id)
  }
  const wanted = (job: Job) => {
    const extension = extensionOf(job.id)
    return !isQuitting() && jobs.get(job.id) === job && !!extension && isOn(extension)
  }

  // Loads the installed version, then puts it in the place of its stub, or of the version that runs, once that's quiet.
  // Never rejects: what went wrong shows on its row.
  const bringIn = async (job: Job, install: CommunityInstall): Promise<void> => {
    const { id } = job
    try {
      // Looked at again, as its turn may have taken a while.
      if (!wanted(job) || reviewOf(garage, approvalOf(id), install) !== undefined) return finish(job)
      const files = filesOf(install.dir)
      let next: Extension
      try {
        deps.watch(install)
        next = await deps.load(install)
        const clash = clashOf(next, extensions.filter((other) => other.id !== id))
        if (clash) throw new Error(clash)
      } catch (error) {
        if (jobs.get(id) === job) cantLoad(install, error)
        return finish(job)
      }
      // Off again, or another version was installed while this one loaded: that one is on its own way.
      if (jobs.get(id) !== job || !sameFiles(filesOf(install.dir), files)) return finish(job)
      const old = community.get(id)!.running === undefined ? undefined : extensionOf(id)
      if (!old) {
        if (isQuitting()) return
        place(next, install, install.manifest.version, files)
        finish(job)
        return deps.arrived(next)
      }
      // Not in the queue: others go in while this one waits.
      void whenQuiet(job, old).then((quiet) => (quiet ? swap(job, old, next, install, files) : finish(job)))
    } catch (error) {
      console.error(`Couldn't start the community extension ${id}:`, error)
      finish(job)
    }
  }

  // What's in the extension's place from now on.
  const place = (extension: Extension, { manifest, item }: Pick<CommunityInstall, 'manifest' | 'item'>, running: string, sha256: CommunityEntry['sha256']) => {
    const { id } = manifest
    extensions[extensions.findIndex((other) => other.id === id)] = extension
    Object.assign(community.get(id)!, { manifest, item, running, sha256 })
    imported.set(id, manifest.name)
    reinstalled.delete(id)
    deps.placed(extension)
  }

  const cantLoad = ({ manifest, dir }: CommunityInstall, error: unknown) => {
    const entry = community.get(manifest.id)!
    const why = messageOf(error)
    console.error(`Couldn't start the community extension in ${dir}: ${why}`)
    if (entry.running !== undefined) return undo(manifest, `couldn't load`, why)
    imported.set(manifest.id, manifest.name)
    entry.loadError = why
  }

  // The new version is no good: its files make way for those of the version that runs, or runs again.
  const undo = ({ id, name, version }: ExtensionManifest, what: string, why: string) => {
    const entry = community.get(id)!
    try {
      if (!deps.goBack(id, why)) throw new Error('its files are gone')
      const install = installOf(id)
      if (!install) throw new Error('its files are gone')
      Object.assign(entry, { manifest: install.manifest, item: install.item })
      reinstalled.delete(id)
      deps.tell(`${name} ${version} ${what}, so Kothar went back to ${install.manifest.version}: ${why}`)
    } catch (error) {
      // What's on disk is the new version, which the next start tries.
      reinstalled.add(id)
      gaveUp.add(id)
      console.error(`Couldn't put back the last version of ${id}: ${messageOf(error)}`)
      deps.tell(`${name} ${version} ${what}: ${why}`)
    }
  }

  // Resolves once the copy that runs can be stopped (true), or the job is over (false).
  const whenQuiet = async (job: Job, old: Extension): Promise<boolean> => {
    for (;;) {
      // Out of whatever call just ended, so Kothar has done all that follows it.
      await nextTurn()
      if (!wanted(job) || extensionOf(job.id) !== old) return false
      const waitsFor = deps.busy(old)
      if (waitsFor === undefined) return true
      show(job, { waitsFor })
      await changeOf(old)
    }
  }
  const changeOf = (old: Extension) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        stopListening()
        resolve()
      }
      const stopListening = onQuiet(old, done)
      const timer = setTimeout(done, checkMs)
      timer.unref()
    })

  // From here to its end the extension is between two versions: switches and calls wait for it (betweenVersions).
  const swap = async (job: Job, old: Extension, next: Extension, install: CommunityInstall, files: Record<string, string>) => {
    if (!wanted(job)) return finish(job)
    // Something may have begun in the moment since.
    if (deps.busy(old) !== undefined) return void whenQuiet(job, old).then((quiet) => (quiet ? swap(job, old, next, install, files) : finish(job)))
    show(job, {})
    job.critical = exchange(old, next, install, files).catch((error) => console.error(`Couldn't update the community extension ${job.id}:`, error))
    await job.critical
    finish(job)
    startWaiting()
  }

  const exchange = async (old: Extension, next: Extension, install: CommunityInstall, files: Record<string, string>) => {
    const { id } = old
    const entry = community.get(id)!
    const { running, sha256 } = entry
    const clean = await deps.stop(old)
    // Both versions are kept, so the next start has the new one, or the old one if it won't load.
    if (isQuitting()) return
    setReplaced(old, true)
    if (!clean) {
      // Something of it may still run, so nothing new starts beside it.
      leftRunning.add(id)
      extensions[extensions.indexOf(old)] = stubOf(install.manifest)
      delete entry.running
      reinstalled.delete(id)
      deps.placed(old)
      return deps.tell(`${old.name} didn't stop when asked to, so it's off until Kothar restarts. ${install.manifest.version} starts then.`)
    }
    place(next, install, install.manifest.version, files)
    const settings = deps.moveSettings(next)
    const failed = settings.problem === undefined ? await deps.tryStart(next) : { error: settings.problem }
    if (isQuitting()) return
    if (!failed) {
      deps.settle(id)
      return deps.replaced(next)
    }
    await deps.stop(next)
    if (isQuitting()) return
    setReplaced(next, true)
    settings.undo()
    setReplaced(old, false)
    place(old, install, running!, sha256)
    undo(install.manifest, `couldn't start`, messageOf(failed.error))
    const again = await deps.tryStart(old)
    if (again) deps.tell(`${old.name}: ${messageOf(again.error)}`)
    if (!isQuitting()) deps.replaced(old)
  }

  return {
    canStart,
    canUpdate,
    startWaiting,
    /** Other files were installed, or it was turned off: a version still on its way in isn't wanted any more. */
    cancel(id: string) {
      gaveUp.delete(id)
      const job = jobs.get(id)
      if (job && !job.critical) finish(job)
    },
    /** Resolves once the extension isn't between two versions; undefined when it isn't now. */
    betweenVersions: (id: string): Promise<void> | undefined => jobs.get(id)?.critical,
    /** Its code was asked to stop: clean says whether it did (extension-start-stop.ts). */
    stopped(extension: Extension, clean: Promise<boolean>) {
      const { id } = extension
      const entry = community.get(id)
      if (!entry?.running) return
      // One that reaches past Kothar with neither busy nor onStop can't have cleared anything up.
      const tidies = extension.onStop !== undefined || clearsUp(extension)
      stopping.add(id)
      void clean.then((stopped) => {
        stopping.delete(id)
        if (stopped && tidies) leftRunning.delete(id)
        else leftRunning.add(id)
        if (extensionOf(id) !== extension) setReplaced(extension, true)
        if (isQuitting()) return
        startWaiting()
        changed(id)
      })
    },
    /** Its code may not use Kothar any more, once it has stopped. */
    uninstalled(extension: Extension) {
      if (!stopping.has(extension.id)) setReplaced(extension, true)
      // Installed again, another copy of it would run beside whatever it may have left.
      if (!clearsUp(extension)) unsure.add(extension.id)
    },
    /** What only a restart changes, for one that's on: started for the first time, or updated. */
    restartFor(id: string, on: boolean): RestartChange['change'] | undefined {
      const entry = community.get(id)
      if (jobs.has(id) || stopping.has(id)) return undefined
      if (!entry || !on) return leftRunning.has(id) ? 'stop' : undefined
      if (entry.running === undefined) return entry.loadError !== undefined || canStart(id) ? undefined : 'start'
      return reinstalled.has(id) ? 'update' : undefined
    },
  }
}

export type Swaps = ReturnType<typeof openSwaps>
