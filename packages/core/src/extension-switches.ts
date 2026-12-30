// Turning extensions on and off: one extension's switch, the master switch for community extensions, the Marketplace's
// switch, what a restart would change, and a community extension installed, updated or uninstalled. Turning a community extension on approves
// its exact files (approvals.ts); those approvals are kept here. The core passes in its extensions, chats and the rest.
import type { Extension, ExtensionContext } from '@kothar/extension-api'
import { type Approval, approvalsUnread, approve, approvePrevious, coversUpdate, filesOf, forget, frozeBefore, logHistory, logInstall, readApprovals, reviewOf, sameFiles } from './approvals.ts'
import type { Chat } from './chat.ts'
import { type Asks, asksBeyond, asksForMore } from './extension-asks.ts'
import type { Settings } from './settings-type.ts'
import { type CommunityEntry, stubOf } from './community-import.ts'
import { installedExtensions } from './installed-items.ts'
import { dropOldVersions, undoUpdate, updateDone } from './kept-version.ts'
import type { openMarketplace } from './marketplace.ts'
import type { Swaps } from './extension-swap.ts'
import { EXTENSION_USES, type ChatState, type ConfirmedUpdate, type CoreMessage, type ExtensionInfo, type RestartChange, type RestartState } from './shared.ts'

export type ExtensionSwitchDeps = {
  garage: string
  /** The core's clock, for the approvals and history it writes. */
  now: () => Date
  settings: Settings
  saveSettings: () => void
  broadcast: (message: CoreMessage) => void
  /** Every extension, which an install adds to and an uninstall takes from. */
  extensions: Extension[]
  /** Community extensions by id, which installs and uninstalls change. */
  community: Map<string, CommunityEntry>
  /** The community extensions this run imported, by id with their name. */
  imported: Map<string, string>
  /** Those installed again since this run imported them. */
  reinstalled: Set<string>
  /** What the user turned on, per community extension, as read at start. */
  approvals: Record<string, Approval>
  canRestart: boolean
  communityOn: () => boolean
  ownSwitch: (extension: Extension) => boolean
  isOn: (extension: Extension) => boolean
  extensionInfo: (extension: Extension) => ExtensionInfo
  saveExtension: (extension: Extension, change: Record<string, unknown>) => void
  checkSetup: (extension: Extension) => Promise<void>
  /** The user turned it on, so its extra download is asked about once it's checked (setup-notices.ts). */
  setupTurnedOn: (extension: Extension) => void
  /** It stopped running: a download it's in the middle of stops, and what the user was told about it goes. */
  stopSetup: (extension: Extension) => void
  startExtension: (extension: Extension) => void
  /** Calls its onStop, then stops the programs it started; whether it stopped cleanly (extension-start-stop.ts). */
  stopExtension: (extension: Extension) => Promise<boolean>
  /** Loads community extensions while Kothar runs (extension-swap.ts). */
  swaps: Pick<Swaps, 'canStart' | 'startWaiting' | 'cancel' | 'betweenVersions' | 'stopped' | 'uninstalled' | 'restartFor'>
  marketplace: Pick<ReturnType<typeof openMarketplace>, 'uninstall'>
  chats: ReadonlyMap<string, Chat>
  familyOf: (chat: Chat) => Chat[]
  shownChats: () => Chat[]
  shownState: (chat: Chat) => ChatState
  setWait: (chat: Chat, extensionId: string, wait: undefined) => void
  extensionsOf: (chat: Chat) => CoreMessage
  /** Why something that needs the extension with this id can't be used now, or undefined while it runs. */
  needs: (id: string) => string | undefined
  /** Runs one of the extension's hooks, showing its error if it throws. */
  callExtension: (extension: Extension, run: () => unknown) => void
  contextOf: (extension: Extension) => ExtensionContext
}

// The other extensions that hear when this one switches: those that list it in optionalDependencies or requires, or
// have a setting that requires it.
const dependsOn = (extension: Extension, id: string) =>
  extension.id !== id &&
  (extension.optionalDependencies?.includes(id) === true ||
    extension.requires?.includes(id) === true ||
    extension.settings?.some((setting) => setting.requires === id) === true ||
    extension.spaceSettings?.some((setting) => setting.requires === id) === true)

export function openExtensionSwitches(deps: ExtensionSwitchDeps) {
  const {
    garage,
    now,
    settings,
    saveSettings,
    broadcast,
    extensions,
    community,
    imported,
    reinstalled,
    communityOn,
    ownSwitch,
    isOn,
    extensionInfo,
    saveExtension,
    checkSetup,
    setupTurnedOn,
    stopSetup,
    startExtension,
    stopExtension,
    swaps,
    marketplace,
    chats,
    familyOf,
    shownChats,
    shownState,
    setWait,
    extensionsOf,
    needs,
    callExtension,
    contextOf,
  } = deps
  let approvals = deps.approvals

  // confirmed: what the user was just shown a community extension to ask for, which its files may not go beyond.
  const setExtensionEnabled = (extension: Extension, enabled: boolean, confirmed?: Asks) => {
    if (extension.alwaysOn && !community.has(extension.id)) {
      if (enabled) return
      throw new Error(`${extension.name} is part of Kothar and can't be turned off`)
    }
    if (community.has(extension.id) && !communityOn() && enabled) {
      throw new Error(`Turn on community extensions before turning on ${extension.name}`)
    }
    const family = (extension.chats ?? []).flatMap(({ id }) => {
      const chat = chats.get(id)
      return chat ? familyOf(chat) : []
    })
    const busy = family.find((chat) => chat.status !== 'idle')
    if (busy && !enabled) throw new Error(`Stop "${busy.info.name}" before turning ${extension.name} off`)
    const missing = enabled ? (extension.requires ?? []).filter((id) => needs(id) !== undefined) : []
    if (missing.length) {
      const names = missing.map((id) => extensions.find((m) => m.id === id)?.name ?? id)
      throw new Error(`Turn on ${names.join(' and ')} first: ${extension.name} needs ${missing.length > 1 ? 'them' : 'it'}`)
    }
    checkSettled(extension)
    const changed = isOn(extension) !== enabled
    const from = community.get(extension.id)
    if (from && !enabled) swaps.cancel(extension.id)
    if (from && enabled) {
      // Turning it on approves these exact files; the loader runs nothing else.
      const install = installedExtensions(garage).find((m) => m.manifest.id === extension.id)
      if (install && confirmed && asksForMore(install.manifest, confirmed)) {
        // It was updated or edited since the question was drawn: the window hears what it asks for now, to ask again.
        community.set(extension.id, { ...from, manifest: install.manifest, item: install.item })
        broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
        throw new Error(`${extension.name} changed and now asks for more than you were shown. Turn it on again to see what.`)
      }
      // Turned on again while an update of it still waits: that one can still be undone.
      const waits = install && from.running !== undefined && reviewOf(garage, approvals[extension.id], install) === undefined
      if (install) approvals = { ...approvals, [extension.id]: approve(garage, now, install, waits ? { previous: approvals[extension.id]?.previous } : {}) }
      delete from.held
      delete from.froze
      // Why it couldn't load before is no reason not to try again.
      if (from.running === undefined) delete from.loadError
    }
    if (enabled && changed) setupTurnedOn(extension)
    saveExtension(extension, { enabled })
    if (enabled) void checkSetup(extension)
    // One that isn't loaded yet counts as started once it is (extensionArrived).
    if (changed && !(from && enabled && swaps.canStart(extension.id))) extensionSwitched(extension, enabled, family)
    // Those that require it may start too.
    swaps.startWaiting()
    if (from) restartChanged()
  }
  // Between two versions there's nothing to switch: it takes a moment.
  const checkSettled = ({ id, name }: Extension) => {
    if (swaps.betweenVersions(id)) throw new Error(`${name} is being updated. Try again in a moment.`)
  }

  // What follows an extension starting or stopping to run: its chats show or hide, spawned processes stop, panels
  // update.
  // Whether each extension ran when last switched, so an extension that starts or stops because one it requires did
  // is found (requires can chain).
  const runningNow = new Map(extensions.map((extension) => [extension.id, isOn(extension)]))
  const extensionSwitched = (extension: Extension, enabled: boolean, family = familyOfExtension(extension)) => {
    const changes: { extension: Extension; enabled: boolean }[] = [{ extension, enabled }]
    runningNow.set(extension.id, enabled)
    switched(extension, enabled, family)
    // The extensions that require it start or stop with it, and theirs with them.
    for (let i = 0; i < changes.length; i++) {
      for (const other of extensions) {
        const now = isOn(other)
        if (runningNow.get(other.id) === now || !other.requires?.some((id) => changes.some((c) => c.extension.id === id))) continue
        runningNow.set(other.id, now)
        changes.push({ extension: other, enabled: now })
        switched(other, now, familyOfExtension(other))
        if (now) void checkSetup(other)
      }
    }
    // Then those that still run hear of each switch they depend on, and every dependent's page redraws.
    for (const change of changes) {
      for (const other of extensions.filter((e) => dependsOn(e, change.extension.id))) {
        if (isOn(other) && other.onDependencyChanged && !changes.some((c) => c.extension === other)) {
          callExtension(other, () => other.onDependencyChanged!({ id: change.extension.id, enabled: change.enabled }, contextOf(other)))
        }
        broadcast({ type: 'extension.updated', extension: extensionInfo(other) })
      }
    }
  }
  const switched = (extension: Extension, enabled: boolean, family: Chat[]) => {
    if (!enabled) stopSetup(extension)
    if (!enabled) chats.forEach((chat) => setWait(chat, extension.id, undefined))
    if (enabled) startExtension(extension)
    else swaps.stopped(extension, stopExtension(extension))
    if (enabled) family.toReversed().forEach((chat) => broadcast({ type: 'chat.added', chat: shownState(chat) }))
    else family.forEach((chat) => broadcast({ type: 'chat.removed', chatId: chat.info.id, away: true }))
    if (extension.panels?.length || extension.commands?.length || extension.statusLine || extension.messageActions?.length || extension.composerToggles?.length || extension.noteViews?.length) shownChats().forEach((chat) => broadcast(extensionsOf(chat)))
  }
  /** A community extension's version was loaded while Kothar runs, in place of its stub. */
  const extensionArrived = (extension: Extension) => {
    if (!isOn(extension)) return void runningNow.set(extension.id, false)
    void checkSetup(extension)
    extensionSwitched(extension, true)
  }
  /** An updated version took the place of the one that ran, still on: what it adds to chats and to others is drawn again. */
  const extensionReplaced = (extension: Extension) => {
    runningNow.set(extension.id, isOn(extension))
    void checkSetup(extension)
    shownChats().forEach((chat) => broadcast(extensionsOf(chat)))
    for (const other of extensions.filter((e) => dependsOn(e, extension.id))) broadcast({ type: 'extension.updated', extension: extensionInfo(other) })
  }
  const familyOfExtension = (extension: Extension) =>
    (extension.chats ?? []).flatMap(({ id }) => {
      const chat = chats.get(id)
      return chat ? familyOf(chat) : []
    })

  // The master switch. Off stops every community extension at once; on lets the ones whose own switch is on run, loading
  // any that isn't yet.
  const setCommunityExtensions = (enabled: boolean) => {
    if (communityOn() === enabled) return
    const running = extensions.filter((extension) => community.has(extension.id) && ownSwitch(extension))
    if (!enabled) {
      const busy = running.flatMap((extension) => familyOfExtension(extension)).find((chat) => chat.status !== 'idle')
      if (busy) throw new Error(`Stop "${busy.info.name}" before turning community extensions off`)
      running.forEach(checkSettled)
      running.forEach(({ id }) => swaps.cancel(id))
    }
    settings.communityExtensions = enabled
    saveSettings()
    broadcast({ type: 'communityExtensions.updated', enabled })
    for (const extension of running) {
      if (enabled && swaps.canStart(extension.id)) continue
      if (enabled) void checkSetup(extension)
      extensionSwitched(extension, enabled)
    }
    swaps.startWaiting()
    restartChanged()
  }

  // The Marketplace's switch: off closes the Marketplace (no browsing or installing); what's installed stays, and so
  // does uninstalling it.
  const marketplaceOn = () => settings.marketplace !== false
  const setMarketplace = (enabled: boolean) => {
    if (marketplaceOn() === enabled) return
    if (enabled) delete settings.marketplace
    else settings.marketplace = false
    saveSettings()
    broadcast({ type: 'marketplace.updated', enabled })
  }

  // Community extension code this run doesn't match the settings: what a restart would start, update or stop.
  const restartState = (): RestartState => {
    const changes: RestartChange[] = []
    for (const [id, { manifest }] of community) {
      const extension = extensions.find((m) => m.id === id)
      const change = swaps.restartFor(id, !!extension && isOn(extension))
      if (change) changes.push({ id, name: manifest.name, change })
    }
    for (const [id, name] of imported) if (!community.has(id) && swaps.restartFor(id, false)) changes.push({ id, name, change: 'stop' })
    return { changes, canRestart: deps.canRestart }
  }
  let lastRestart = JSON.stringify(restartState())
  const restartChanged = () => {
    const restart = restartState()
    const text = JSON.stringify(restart)
    if (text === lastRestart) return
    lastRestart = text
    broadcast({ type: 'restart.updated', restart })
  }

  // A community extension was installed or updated. It runs once it's on, and only as the files the user turned on: an update (any change to its files) turns it off until they review it and turn it on again, unless it's exactly
  // the update they confirmed (coversUpdate), which counts as turning it on. One that was off stays off either way.
  // While the list of approvals can't be read, none can be added: the switch is left as it is, and the new files wait.
  // One it's running stays as it is until the new version can take its place (extension-swap.ts).
  const communityChanged = (id: string, confirmed?: ConfirmedUpdate) => {
    // Its files came while the last update was going in: that one ends first.
    const settling = swaps.betweenVersions(id)
    if (settling) return void settling.then(() => communityChanged(id, confirmed))
    swaps.cancel(id)
    const install = installedExtensions(garage).find((m) => m.manifest.id === id)
    if (!install) return
    const known = community.get(id)
    logInstall(garage, now, install, !!known)
    community.set(id, { ...known, manifest: install.manifest, item: install.item })
    const files = filesOf(install.dir)
    // The very files that run, installed again: nothing waits, and an update that did is dropped.
    const runs = known?.running !== undefined && !!known.sha256 && sameFiles(known.sha256, files)
    if (known?.running !== undefined && !runs) reinstalled.add(id)
    else reinstalled.delete(id)
    const at = extensions.findIndex((m) => m.id === id)
    if (at < 0) extensions.push(stubOf(install.manifest))
    else if (!known?.running) extensions[at] = stubOf(install.manifest)
    const extension = extensions.find((m) => m.id === id)!
    // Read again: a list that couldn't be read at start may be back, and one that could may not be there now.
    approvals = { ...readApprovals(garage), ...approvals }
    const unread = approvalsUnread(garage)
    const kept = approvals[id]?.previous ?? approvals[id]
    // What an update of the running version goes back to if it can't start.
    const previous = known?.sha256 && kept && sameFiles(known.sha256, kept.sha256) ? kept : undefined
    if (runs && !unread && approvals[id]?.previous) approvals = { ...approvals, [id]: approvePrevious(garage, id) ?? approvals[id] }
    if (!unread && ownSwitch(extension) && coversUpdate(approvals[id], confirmed, install)) {
      approvals = { ...approvals, [id]: approve(garage, now, install, { reason: 'confirmed with its update', previous }) }
      // Why the old version failed to load says nothing about this one.
      delete community.get(id)!.loadError
    }
    // That the last one froze Kothar says nothing about another version. Other files under the same version may still.
    const entry = community.get(id)!
    const { version } = install.manifest
    if (entry.froze || frozeBefore(approvals[id], version)) {
      const froze = frozeBefore(approvals[id], version) || known?.manifest.version === version
      const changed = froze && !unread && reviewOf(garage, approvals[id], install)
      delete entry.held
      delete entry.froze
      if (froze) entry.froze = true
      if (changed) entry.held = changed
    }
    const review = ownSwitch(extension) && reviewOf(garage, approvals[id], install) !== undefined
    if (review && unread) {
      // The version still running may do only what it was turned on with (extension-copy.ts), not what the new one asks for.
      broadcast({
        type: 'error',
        message:
          `${extension.name} ${install.manifest.version} is installed, but Kothar can't read its list of the extensions you turned on just now, ` +
          `so the new version won't run yet. Restart Kothar, then turn it on again in Settings → ${extension.name}.`,
      })
    } else if (review) {
      setExtensionEnabled(extension, false)
      const { added, background } = asksBeyond(install.manifest, approvals[id])
      const more = [...added.map((use) => EXTENSION_USES[use].toLowerCase()), ...(background ? ["keeps running while it's on"] : [])].join('; ')
      broadcast({
        type: 'error',
        message: more
          ? `${extension.name} was turned off: its update also ${more}. Turn it on again in Settings → ${extension.name} to allow that.`
          : `${extension.name} was turned off: ${install.manifest.version} isn't the version you turned on. ` +
            `Read the changes, then turn it on again in Settings → ${extension.name}.`,
      })
    }
    if (!approvals[id]?.previous) dropOldVersions(garage, id)
    broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
    swaps.startWaiting()
    restartChanged()
  }

  // Turns the extension off and deletes its files. Its storage in <garage>/extensions/<id>/ stays, as a built-in
  // extension's does.
  const uninstallExtension = (id: string) => {
    const extension = extensions.find((m) => m.id === id)
    if (!community.has(id) || !extension) return marketplace.uninstall('extension', id)
    checkSettled(extension)
    swaps.cancel(id)
    if (ownSwitch(extension)) setExtensionEnabled(extension, false)
    const version = community.get(id)?.manifest.version
    marketplace.uninstall('extension', id)
    forget(garage, id)
    const { [id]: _gone, ...rest } = approvals
    approvals = rest
    logHistory(garage, now, { id, event: 'uninstalled', ...(version && { version }) })
    const { enabled: _, ...kept } = settings.extensions?.[id] ?? {}
    settings.extensions = { ...settings.extensions, [id]: kept }
    if (settings.setupNotices) delete settings.setupNotices[id]
    saveSettings()
    community.delete(id)
    extensions.splice(extensions.indexOf(extension), 1)
    swaps.uninstalled(extension)
    broadcast({ type: 'extension.removed', extensionId: id })
    restartChanged()
  }

  return {
    setExtensionEnabled,
    setCommunityExtensions,
    marketplaceOn,
    setMarketplace,
    restartState,
    /** What a restart would change may have changed: windows hear if it did. */
    restartChanged,
    extensionArrived,
    extensionReplaced,
    /** The updated version runs: nothing goes back to the one before it. */
    updateSettled(id: string) {
      const approval = updateDone(garage, id)
      if (approval) approvals = { ...approvals, [id]: approval }
    },
    /** The updated version can't run: the files and approval of the one before it are back. False without one. */
    updateUndone(id: string, reason: string) {
      const approval = undoUpdate(garage, now, id, reason)
      if (approval) approvals = { ...approvals, [id]: approval }
      return approval !== undefined
    },
    communityChanged,
    uninstallExtension,
    approvalOf: (id: string): Approval | undefined => approvals[id],
  }
}
