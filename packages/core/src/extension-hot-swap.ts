// Starting, updating and stopping a community extension without restarting Kothar (step 3 of
// docs/plans/out-of-process-extensions.md). Only with KOTHAR_EXTENSION_RPC=1, and only for an extension that adds
// panels, commands, tools and settings and nothing that runs on every turn or in the background (swapBlocker in
// extension-rpc.ts); every other one keeps the restart notice. Built-in extensions are never touched.
//
// Turning one on imports its approved main.mjs (by its contents, so an update is new code) behind the protocol and puts
// it in place of the stub or the old version: the old one gets its stop step and its runner is closed, the new one
// starts, and its open panels, cards and settings view are drawn again. Turning one off stops it and counts it as not
// loaded, so nothing waits for a restart. Node keeps every module it imported, so an old version's code stays in memory
// until Kothar quits; it no longer runs. Step 4 moves each extension to its own process, which ends that too.
import type { Extension } from '@kothar/extension-api'
import type { Approval } from './approvals.ts'
import { reviewOf } from './approvals.ts'
import { connectionOf, swapBlocker } from './extension-rpc.ts'
import { type CommunityEntry, importCommunityExtension } from './community-import.ts'
import { loadErrorOf } from './extensions.ts'
import { CORE_TOOL_NAMES } from './kothar-mcp.ts'
import { installedExtensions } from './installed-items.ts'

export type HotSwapDeps = {
  garage: string
  extensions: Extension[]
  community: Map<string, CommunityEntry>
  imported: Map<string, string>
  reinstalled: Set<string>
  approval: (id: string) => Approval | undefined
  isOn: (extension: Extension) => boolean
  /** Stops the old version: its stop step, its spawned processes, what it provided. */
  stopOld: (extension: Extension) => void
  forgetHost: (id: string) => void
  /** The new version runs: what follows the user's switch (its start step, its chats, its sidebar). */
  started: (extension: Extension) => void
  /** Its open panels, cards and settings view draw again, and its Settings row updates. */
  redraw: (extension: Extension) => void
  /** The load is done: swapped, or not (it can't be swapped after all, or failed), so the caller does what it always
   * did. The restart notice is worked out again either way. */
  settled: (id: string, swapped: boolean) => void
}

export function openHotSwap(deps: HotSwapDeps) {
  const { garage, extensions, community, imported, reinstalled } = deps
  // The version each extension loaded behind the protocol is, for those that can be swapped.
  const swappable = new WeakMap<Extension, string>()
  const loading = new Map<string, Promise<boolean>>()

  // What this run loaded at startup counts too.
  for (const extension of extensions) {
    const entry = community.get(extension.id)
    const connection = connectionOf(extension)
    if (entry?.running && connection && !swapBlocker(connection.described, entry.manifest)) swappable.set(extension, entry.running)
  }

  const current = (id: string) => extensions.find((extension) => extension.id === id)

  // Whether turning it on can run its installed files now: it isn't loaded, or what's loaded can be swapped.
  const canStart = (id: string) => {
    const entry = community.get(id)
    const extension = current(id)
    if (!entry || !extension) return false
    if (swappable.has(extension)) return true
    // A stub: nothing of it runs (never loaded, failed to load, or an old version already stopped).
    return !entry.running && !connectionOf(extension) && Object.keys(extension).every((key) => STUB_KEYS.has(key))
  }

  // Whether what's loaded is the installed version, so turning it on again needs no new code.
  const upToDate = (id: string) => {
    const extension = current(id)
    const entry = community.get(id)
    return !!extension && !!entry && swappable.get(extension) === entry.manifest.version && !reinstalled.has(id)
  }

  // Turned on (or the Community extensions switch went on with its own on). 'now': what's loaded is the installed
  // version and counts as running again; the caller goes on as for any extension. 'loading': its files load, and
  // settled says how that went. false: it can't run without a restart; the caller does what it always did.
  const turnedOn = (id: string): 'now' | 'loading' | false => {
    if (!canStart(id)) return false
    if (upToDate(id)) {
      const extension = current(id)!
      community.get(id)!.running = swappable.get(extension)!
      imported.set(id, extension.name)
      return 'now'
    }
    void load(id)
    return 'loading'
  }

  // Turned off, uninstalled, or the Community extensions switch went off: the caller has stopped its hooks; its runner
  // closes too, and it no longer counts as loaded, so no restart waits to stop it.
  const turnedOff = (id: string) => {
    const extension = current(id)
    if (!extension || !swappable.has(extension)) return
    void connectionOf(extension)?.close()
    // reinstalled stays: files that changed while it ran load when it's turned on again.
    imported.delete(id)
    const entry = community.get(id)
    if (entry) delete entry.running
  }

  // Its files changed while it ran and are still approved (a reinstall): the new code replaces the old now.
  const changed = (id: string): boolean => {
    const extension = current(id)
    if (!extension || !swappable.has(extension) || !deps.isOn(extension)) return false
    void load(id)
    return true
  }

  const load = (id: string): Promise<boolean> => {
    const running = loading.get(id)
    if (running) return running.then(() => load(id))
    const entry = community.get(id)
    if (entry) entry.starting = true
    const finish = () => {
      loading.delete(id)
      const after = community.get(id)
      if (after) delete after.starting
    }
    const done = swapIn(id).then(
      (swapped) => {
        finish()
        deps.settled(id, swapped)
        return swapped
      },
      (error) => {
        finish()
        console.error(`Couldn't start the community extension ${id}: ${error instanceof Error ? error.message : error}`)
        deps.settled(id, false)
        return false
      },
    )
    loading.set(id, done)
    return done
  }

  const swapIn = async (id: string): Promise<boolean> => {
    const install = installedExtensions(garage).find((one) => one.manifest.id === id)
    const entry = community.get(id)
    if (!install || !entry) return false
    // Only the files the user turned on run, as at startup.
    if (reviewOf(garage, deps.approval(id), install)) return false
    let fresh: Extension
    try {
      fresh = await importCommunityExtension(garage, install, { extensionProcesses: true })
    } catch (error) {
      console.error(`Couldn't start the community extension ${id}: ${error instanceof Error ? error.message : error}`)
      // Uninstalled (or Kothar closed) while it loaded: nothing to show it on.
      const now = community.get(id)
      if (!now) return false
      community.set(id, { ...now, loadError: loadErrorOf(error, true) })
      imported.set(id, install.manifest.name)
      deps.redraw(current(id)!)
      return false
    }
    const connection = connectionOf(fresh)
    const blocker = connection && swapBlocker(connection.described, install.manifest)
    // Loaded, but it hears turns or runs in the background: it waits for a restart, as before. Its code ran on import,
    // which turning it on allowed; nothing calls it.
    if (!connection || blocker) {
      void connection?.close()
      return false
    }
    const clash = (fresh.tools ?? [])
      .map((tool) => tool.name)
      .find((name) => CORE_TOOL_NAMES.includes(name) || extensions.some((other) => other.id !== id && other.tools?.some((tool) => tool.name === name)))
    if (clash) {
      void connection.close()
      const now = community.get(id)
      if (!now) return false
      community.set(id, { ...now, loadError: `its tool or chat "${clash}" is already taken` })
      deps.redraw(current(id)!)
      return false
    }
    const old = current(id)
    // Uninstalled while it loaded.
    if (!old || !community.has(id)) {
      void connection.close()
      return false
    }
    if (connectionOf(old)) {
      deps.stopOld(old)
      void connectionOf(old)!.close()
    }
    deps.forgetHost(id)
    extensions[extensions.indexOf(old)] = fresh
    swappable.set(fresh, install.manifest.version)
    const { loadError: _gone, running: _was, ...kept } = community.get(id)!
    // Turned off while it loaded: it's in place for the next time, but doesn't count as running.
    const on = deps.isOn(fresh)
    community.set(id, { ...kept, manifest: install.manifest, item: install.item, ...(on && { running: install.manifest.version }) })
    reinstalled.delete(id)
    if (on) {
      imported.set(id, install.manifest.name)
      deps.started(fresh)
    } else imported.delete(id)
    deps.redraw(fresh)
    return true
  }

  return {
    turnedOn,
    turnedOff,
    changed,
    /** Whether it's being loaded: the restart notice leaves it out meanwhile. */
    loading: (id: string) => loading.has(id),
    /** Resolves once every load under way is done: for tests and the session-start path. */
    idle: () => Promise.all([...loading.values()]).then(() => {}),
  }
}

// What a stub has (stubOf in community-import.ts): no hooks.
const STUB_KEYS: ReadonlySet<string> = new Set(['id', 'name', 'description', 'enabledByDefault'])
