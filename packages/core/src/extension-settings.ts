// Extensions in Settings: what the UI shows of each (ExtensionInfo), its settings view, its values and each space's,
// and its setup (checked, installed, cancelled). The core passes in its extensions, settings and chats as plain
// functions; what's installing and each setup's state are kept here.
import type { ModelRoles } from './model-roles.ts'
import type { Extension, ExtensionAction, ExtensionContext, ExtensionMarketKind, ExtensionMarketListing, ExtensionRun } from '@kothar/extension-api'
import type { Approval } from './approvals.ts'
import type { Chat } from './chat.ts'
import type { Settings } from './settings-type.ts'
import type { CommunityEntry } from './community-import.ts'
import { usesOf } from './extension-uses.ts'
import { valuesOf } from './extensions.ts'
import { withOwnIcons } from './icons.ts'
import { failureWords, openSetupNotices, shortWords } from './setup-notices.ts'
import { settingProblem, type ChatInfo, type CoreMessage, type ExtensionInfo, type Machine, type PromptInfo, type SetupState, type UpgradeInfo } from './shared.ts'
import { messageOf } from './util.ts'

export type ExtensionSettingsDeps = {
  settings: Settings
  saveSettings: () => void
  now: () => Date
  broadcast: (message: CoreMessage) => void
  machine: Pick<Machine, 'run'>
  /** Community extensions by id, with what was installed and what loaded. */
  community: ReadonlyMap<string, CommunityEntry>
  /** What the user turned on, per community extension. */
  approvalOf: (id: string) => Approval | undefined
  /** Extensions whose saved settings failed to migrate at load, and why. */
  settingsErrors: ReadonlyMap<string, string>
  isOn: (extension: Extension) => boolean
  ownSwitch: (extension: Extension) => boolean
  extensionValues: (extension: Extension) => ExtensionContext['values']
  /** Whether an extension's background work (onStart) has started. */
  isStarted: (extension: Extension) => boolean
  /** Its one-off upgrades as Settings and its tab show them (extension-upgrades.ts). */
  upgradeOf?: (extension: Extension) => UpgradeInfo | undefined
  contextOf: (extension: Extension) => ExtensionContext
  extensionError: (extension: Extension, error: unknown) => void
  callExtension: (extension: Extension, run: () => unknown) => void
  refreshExtension: (extension: Extension, chatId?: string) => void
  chainOf: (chat: Chat) => Chat[]
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  /** The extension's prompts as its page shows them. */
  promptsOf: (extension: Extension) => PromptInfo[]
  /** Why something that requires the extension with this id can't be used now ("Needs the Browser extension"), or
   * undefined while that extension runs. */
  needs: (id: string) => string | undefined
  /** An extension's own switch, apart from whether what it requires is on. */
  switchedOn: (extension: Extension) => boolean
  /** Whether an update of the running version needs no restart (extension-swap.ts). */
  updatesLive?: (id: string) => boolean
  /** The model roles each extension declares, and why any were left out (model-roles.ts). */
  modelRoles: Pick<ModelRoles, 'of' | 'problemOf'>
  /** The Marketplace catalog's tools or skills, as last read, for the extension that fills that tab. */
  marketListed?: (kind: ExtensionMarketKind) => ExtensionMarketListing[]
}

export function openExtensionSettings(deps: ExtensionSettingsDeps) {
  const {
    settings,
    saveSettings,
    broadcast,
    machine,
    community,
    approvalOf,
    settingsErrors,
    isOn,
    ownSwitch,
    extensionValues,
    isStarted,
    contextOf,
    extensionError,
    callExtension,
    refreshExtension,
    chainOf,
    updateChat,
    needs,
  } = deps
  type SetupStatus = Omit<SetupState, 'description' | 'summary'>
  const setups = new Map<string, SetupStatus>()
  const notices = openSetupNotices({ settings, saveSettings, now: deps.now })
  const upgradeField = (extension: Extension) => {
    const upgrade = deps.upgradeOf?.(extension)
    return upgrade ? { upgrade } : {}
  }
  const installs = new Map<string, AbortController>()
  const extensionInfo = (extension: Extension): ExtensionInfo => {
    const { id, name, description, settings: declared = [] } = extension
    const values = extensionValues(extension)
    const about = extension.setup?.description
    const short = extension.setup?.summary
    const setupSummary = shortWords(typeof short === 'function' ? short(values) : short)
    const setup = extension.setup && {
      description: typeof about === 'function' ? about(values) : about!,
      ...(setupSummary && { summary: setupSummary }),
      ...(setups.get(id) ?? { status: 'checking' }),
    }
    const setupNotice = setup && isOn(extension) ? notices.noticeOf(id, setupSummary) : undefined
    // A community extension shows its own switch; the master switch is beside it in the UI.
    // A built-in one shows its own switch too: one that requires an extension that's off keeps it, greyed (blocked).
    const enabled = community.has(id) ? ownSwitch(extension) : deps.switchedOn(extension)
    const settingsError = [settingsErrors.get(id), deps.modelRoles.problemOf(id)].filter(Boolean).join('. ')
    const modelRoles = deps.isOn(extension) ? deps.modelRoles.of(extension) : []
    const view = settingsViewOf(extension)
    const docs = docsOf(extension)
    const summary = extensionSummary(extension)
    const missing = needsOf(extension)
    const market = marketOf(extension)
    const prompts = deps.promptsOf(extension)
    const fixedInstructions =
      !!(extension.instructions || extension.memory?.instructions) && !prompts.some((prompt) => prompt.where === 'instructions')
    // What's greyed out for an extension that's off: the extension itself, and each setting that needs it.
    const blocked = [...new Set(extension.requires ?? [])].map(needs).filter((reason) => reason !== undefined)
    const blockedSettings = Object.fromEntries(
      declared.flatMap((setting) => {
        const reason = setting.requires === undefined ? undefined : needs(setting.requires)
        return reason === undefined ? [] : [[setting.key, reason]]
      }),
    )
    const info = {
      id,
      name,
      description,
      ...(summary && { summary }),
      ...(docs && { docs }),
      enabled,
      settings: declared,
      values,
      ...(view && { settingsView: view }),
      ...(missing && { needs: missing }),
      ...(market && { market }),
      ...(settingsError && { loadError: settingsError }),
      ...(extension.chats?.length && { ownsChat: true }),
      ...(extension.alwaysOn && !community.has(id) && { alwaysOn: true as const }),
      ...(prompts.length && { prompts }),
      ...(fixedInstructions && { fixedInstructions }),
      ...(extension.requires?.length && { requires: [...extension.requires] }),
      ...(blocked.length && { blocked: blocked.join('. ') }),
      ...(Object.keys(blockedSettings).length && { blockedSettings }),
      // A community extension's are its manifest's (community.uses).
      ...(!community.has(id) && { uses: usesOf(extension) }),
      ...(modelRoles.length && { modelRoles }),
      ...upgradeField(extension),
    }
    const from = community.get(id)
    const { version, author, uses, background } = from?.manifest ?? {}
    const { source, repo, path, tag } = from?.item ?? {}
    const approval = approvalOf(id)
    const communityFields = from && {
      community: {
        version: version!,
        author: author!,
        uses: uses!,
        ...(background === true && { background: true as const }),
        source: source === 'local' ? ('local' as const) : ('marketplace' as const),
        ...(repo && { repo }),
        ...(tag && { tag }),
        ...(path && { path }),
        ...(from.running && { running: from.running }),
        ...(from.switching && { switching: from.switching }),
        ...(deps.updatesLive?.(id) && { updatesLive: true as const }),
        ...(approval && {
          approved: {
            version: approval.version,
            uses: approval.uses,
            ...(approval.tag && { tag: approval.tag }),
            ...(approval.background === true && { background: true as const }),
          },
        }),
        ...(from.held && { held: from.held }),
        ...(from.froze && { froze: true as const }),
      },
      ...(from.loadError && { loadError: from.loadError }),
    }
    return { ...info, ...(setup && { setup }), ...(setupNotice && { setupNotice }), ...communityFields }
  }
  // An extension's settings view, drawn now: a built-in extension's even while it's off, a community one's only while
  // it runs.
  // What a running extension still needs from the user (Extension.needs); a throw counts as nothing.
  const needsOf = (extension: Extension): string | undefined => {
    if (!extension.needs || !isOn(extension)) return undefined
    try {
      const text = extension.needs(contextOf(extension))
      return typeof text === 'string' && text.trim() ? text.trim() : undefined
    } catch {
      return undefined
    }
  }
  const settingsViewOf = (extension: Extension): ExtensionInfo['settingsView'] => {
    if (!extension.settingsView || (community.has(extension.id) && !isOn(extension))) return undefined
    const advanced = extension.settingsView.advanced === true && { advanced: true as const }
    try {
      const view = extension.settingsView.render(contextOf(extension))
      if (view instanceof Promise) throw new Error('A settings view renders synchronously')
      return { view: withOwnIcons(extension, view), ...advanced }
    } catch (error) {
      return { error: messageOf(error), ...advanced }
    }
  }
  // An extension's Marketplace tab: its kind always, its rows only while it runs.
  const marketOf = (extension: Extension): ExtensionInfo['market'] => {
    const section = extension.marketplace
    if (!section) return undefined
    const about = { kind: section.kind, ...(section.empty && { empty: section.empty }), ...(section.uninstall && { uninstall: true as const }) }
    if (!isOn(extension)) return about
    try {
      const items = section.items(deps.marketListed?.(section.kind) ?? [], contextOf(extension))
      if (!Array.isArray(items)) throw new Error('A Marketplace section lists its items synchronously')
      const add = section.add
      const adds = add && typeof add.label === 'string' && typeof add.item === 'string' && !items.some((i) => i.id === add.item)
      const said = adds ? section.offer?.(contextOf(extension)) : undefined
      const offer = said && typeof said.text === 'string' && said.text.trim()
        ? { text: said.text, ...(typeof said.action === 'string' && { action: said.action }) }
        : undefined
      return {
        ...about,
        items,
        ...(adds && { add: { label: add.label, item: add.item, ...(typeof add.hint === 'string' && { hint: add.hint }) } }),
        ...(offer && { offer }),
      }
    } catch (error) {
      return { ...about, error: messageOf(error) }
    }
  }
  const settingsViewChanged = (extension: Extension) => {
    if (extension.settingsView || extension.marketplace || extension.needs) broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
  }
  const marketSection = (extension: Extension) => {
    if (!extension.marketplace || !isOn(extension)) throw new Error(`${extension.name} has no Marketplace tab running`)
    return extension.marketplace
  }
  // The pane of one row in the extension's Marketplace tab, drawn now, or why it couldn't be.
  const marketView = async (extension: Extension, item: string) => {
    const base = { type: 'extension.marketView' as const, extensionId: extension.id, item }
    try {
      return { ...base, view: withOwnIcons(extension, await marketSection(extension).render(item, contextOf(extension))) }
    } catch (error) {
      return { ...base, error: messageOf(error) }
    }
  }
  const marketAction = async (extension: Extension, item: string, action: ExtensionAction) => {
    const section = marketSection(extension)
    if (typeof action?.name !== 'string') throw new Error('A Marketplace action needs a name')
    try {
      await section.onAction?.(action, item, contextOf(extension))
    } catch (error) {
      extensionError(extension, error)
    }
    settingsViewChanged(extension)
    return marketView(extension, item)
  }
  const marketUninstall = async (extension: Extension, item: string) => {
    const section = marketSection(extension)
    if (!section.uninstall) throw new Error(`${extension.name} can't uninstall from the Marketplace`)
    try {
      await section.uninstall(item, contextOf(extension))
    } catch (error) {
      extensionError(extension, error)
    }
    settingsViewChanged(extension)
    return marketView(extension, item)
  }
  const settingsViewAction = async (extension: Extension, action: ExtensionAction) => {
    if (!extension.settingsView || (community.has(extension.id) && !isOn(extension))) {
      throw new Error(`${extension.name} has no settings view`)
    }
    if (typeof action?.name !== 'string') throw new Error('A settings action needs a name')
    try {
      await extension.settingsView.onAction?.(action, contextOf(extension))
    } catch (error) {
      extensionError(extension, error)
    }
    settingsViewChanged(extension)
  }
  const saveExtension = (extension: Extension, change: Record<string, unknown>) => {
    settings.extensions = { ...settings.extensions, [extension.id]: { ...settings.extensions?.[extension.id], ...change } }
    saveSettings()
    broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
  }
  const updated = (extension: Extension) => broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
  const setSetup = (extension: Extension, state: SetupStatus) => {
    setups.set(extension.id, state)
    updated(extension)
  }
  const runFor =
    (signal?: AbortSignal): ExtensionRun =>
    (command, args, options) =>
      // A setup that runs several commands stops at its next one once cancelled.
      signal?.aborted
        ? Promise.reject(new Error('Cancelled'))
        : machine.run(command, args, { cwd: '/', ...options, ...(signal && { signal }) })
  // Each extension's latest check, so an earlier one that ends later changes nothing; what an agent needed while one ran
  // (host.setupNeeded) and how a download just ended, for the check's end to say.
  const checks = new Map<string, symbol>()
  const neededNow = new Map<string, string>()
  const downloaded = new Map<string, { failure?: string; fresh?: boolean }>()
  // Being updated: what's there still works meanwhile, so the setup stays ready.
  const updating = new Set<string>()
  // The extension object an id stands for now, for a question that moves from one extension to another.
  const withSetup = new Map<string, Extension>()
  const updateAll = (ids: string[]) => ids.forEach((id) => updated(withSetup.get(id)!))
  // quiet: it checks behind what shows (an agent just needed it, or an update ended), so a setup that's ready stays
  // ready meanwhile.
  const checkSetup = async (extension: Extension, { quiet = false }: { quiet?: boolean } = {}) => {
    const { id, setup } = extension
    if (!setup || installs.has(id) || !isOn(extension)) return
    const check = Symbol(id)
    checks.set(id, check)
    withSetup.set(id, extension)
    notices.checkStarted(id)
    const { message } = setups.get(id) ?? {}
    if (!quiet) setSetup(extension, { status: 'checking', ...(message && { message }) })
    let checked: SetupStatus
    try {
      const result = await setup.check(runFor(), extensionValues(extension), contextOf(extension))
      checked = { status: result.ready ? 'ready' : 'missing', ...(result.message && { message: result.message }) }
    } catch (error) {
      checked = { status: 'missing', error: messageOf(error) }
    }
    if (checks.get(id) !== check || installs.has(id)) return
    checks.delete(id)
    updating.delete(id)
    const missing = checked.status === 'missing'
    const { failure, fresh = false } = downloaded.get(id) ?? {}
    downloaded.delete(id)
    if (failure && (missing || notices.whyOf(id) === 'outdated')) checked.error = failure
    const needed = neededNow.get(id)
    neededNow.delete(id)
    const others = notices.checked(id, !missing, { ...(needed !== undefined && { needed }), downloadFailed: checked.error !== undefined && failure !== undefined, fresh })
    setSetup(extension, checked)
    updateAll(others)
  }
  const install = (extension: Extension) => {
    if (!extension.setup) throw new Error(`${extension.name} has nothing to install`)
    if (installs.has(extension.id) || updating.has(extension.id)) throw new Error(`${extension.name} is already installing`)
    const update = setups.get(extension.id)?.status === 'ready'
    if (update && notices.whyOf(extension.id) !== 'outdated') throw new Error(`${extension.name} is already installed`)
    if (update) updating.add(extension.id)
    const controller = new AbortController()
    installs.set(extension.id, controller)
    checks.delete(extension.id)
    neededNow.delete(extension.id)
    const { message } = setups.get(extension.id) ?? {}
    notices.downloading(extension.id)
    setSetup(extension, { status: 'installing', ...(message && { message }) })
    const report = ({ text, progress }: { text?: string; progress?: number }) => {
      if (installs.get(extension.id) !== controller || controller.signal.aborted) return
      const change = { ...(text && { progressText: text }), ...(progress !== undefined && { progress }) }
      setSetup(extension, { ...setups.get(extension.id)!, ...change })
    }
    const ended = (failure?: string) => {
      installs.delete(extension.id)
      if (failure === undefined) downloaded.set(extension.id, { fresh: true })
      else if (!controller.signal.aborted) downloaded.set(extension.id, { failure })
      return checkSetup(extension, { quiet: update })
    }
    // Async, so an install that throws at once ends as one that fails later does.
    const step = (update && extension.setup.update) || extension.setup.install
    const run = async () => step.call(extension.setup, runFor(controller.signal), report, extensionValues(extension), contextOf(extension))
    void run().then(() => ended(), (error) => ended(failureWords(messageOf(error))))
  }
  const setExtensionValue = (extension: Extension, key: string, value: unknown) => {
    const setting = extension.settings?.find((s) => s.key === key)
    if (!setting) throw new Error(`${extension.name} has no setting "${key}"`)
    const problem = settingProblem(setting, value)
    if (problem) throw new Error(`${setting.label} ${problem}`)
    const blocked = setting.requires === undefined ? undefined : needs(setting.requires)
    if (blocked) throw new Error(`${setting.label}: ${blocked}`)
    const previous = extensionValues(extension)[key]
    saveExtension(extension, { [key]: value })
    if (isOn(extension)) void checkSetup(extension)
    // An extension with background work hears of it only once that work has started; onStart reads the values itself.
    const running = isOn(extension) && (!extension.onStart || isStarted(extension))
    if (running && previous !== value && extension.onSettingsChanged) {
      callExtension(extension, () => extension.onSettingsChanged!({ key, value, previous }, contextOf(extension)))
      settingsViewChanged(extension)
    }
  }
  // A space's own values for an extension's spaceSettings: the space a worker is in, else the chat itself.
  const spaceChat = (chat: Chat) => chainOf(chat)[0]!
  const spaceValuesOf = (extension: Extension, chat: Chat) =>
    valuesOf(extension, spaceChat(chat).info.extensionValues?.[extension.id], extension.spaceSettings, (id) => !needs(id))
  const setSpaceValue = (extension: Extension, chat: Chat, key: string, value: unknown) => {
    const setting = extension.spaceSettings?.find((s) => s.key === key)
    if (!setting) throw new Error(`${extension.name} has no space setting "${key}"`)
    const problem = settingProblem(setting, value)
    if (problem) throw new Error(`${setting.label} ${problem}`)
    const blocked = setting.requires === undefined ? undefined : needs(setting.requires)
    if (blocked) throw new Error(`${setting.label}: ${blocked}`)
    const space = spaceChat(chat)
    const extensionValues = { ...space.info.extensionValues, [extension.id]: { ...space.info.extensionValues?.[extension.id], [key]: value } }
    updateChat(space, { extensionValues })
    refreshExtension(extension)
  }
  const cancelInstall = (extension: Extension) => installs.get(extension.id)?.abort()
  // The extension stopped running: its download stops, and what the user was told about it goes. A check still running
  // finds itself replaced, so it can't bring back an extension that was uninstalled meanwhile.
  const stopSetup = (extension: Extension) => {
    if (!extension.setup) return
    const { id } = extension
    installs.get(id)?.abort()
    checks.delete(id)
    neededNow.delete(id)
    downloaded.delete(id)
    updating.delete(id)
    setups.delete(id)
    withSetup.set(id, extension)
    updateAll(notices.stopped(id))
  }
  // A community extension turned on for the first time loads at the next start, so its manifest says it has a setup.
  const setupTurnedOn = (extension: Extension) => {
    if (extension.setup || community.get(extension.id)?.manifest.uses.includes('setup')) notices.turnedOn(extension.id)
  }
  const setupNotNow = (extension: Extension) => {
    if (installs.has(extension.id)) return
    // What's there still works, so a failed update it was told to leave says no more in Settings either.
    const state = setups.get(extension.id)
    if (state?.status === 'ready') delete state.error
    try {
      notices.notNow(extension.id)
    } finally {
      updated(extension)
    }
  }
  const setupSeen = (extension: Extension) => {
    if (notices.see(extension.id)) updated(extension)
  }
  // An agent just needed what the setup downloads (host.setupNeeded). Checked before the user hears of it, so the card
  // never says something is missing that's there; while it already says so, there's nothing to check.
  const setupNeeded = (extension: Extension, problem: unknown) => {
    const { id, name, setup } = extension
    const { reason, message, name: what } = (problem ?? {}) as { reason?: unknown; message?: unknown; name?: unknown }
    if (!setup) throw new Error(`${name} has no setup`)
    if (reason !== 'missing' && reason !== 'outdated') throw new Error('host.setupNeeded takes a reason: "missing" or "outdated"')
    if (!isOn(extension) || installs.has(id) || updating.has(id)) return
    if (reason === 'outdated') {
      const named = shortWords(what)
      if (notices.outdated(id, { ...(named && { what: named }), needed: shortWords(message) })) updated(extension)
      return
    }
    if (notices.saysNeeded(id)) return
    neededNow.set(id, shortWords(message))
    if (!checks.has(id)) void checkSetup(extension, { quiet: true })
  }
  // Whether an extension with a setup is ready: its MCP servers run only then.
  const setupReady = (extension: Extension) => setups.get(extension.id)?.status === 'ready' || updating.has(extension.id)

  return {
    extensionInfo,
    settingsViewChanged,
    settingsViewAction,
    marketView,
    marketAction,
    marketUninstall,
    saveExtension,
    runFor,
    checkSetup,
    install,
    cancelInstall,
    setupReady,
    setupTurnedOn,
    stopSetup,
    setupNotNow,
    setupSeen,
    setupNeeded,
    setExtensionValue,
    spaceValuesOf,
    setSpaceValue,
  }
}

// As the core opens, and as one is loaded later: each extension whose settings are saved at an older version than its
// settingsVersion migrates them, the global values and every space's together, and they're saved with the new version. A throw saves
// nothing and is kept in settingsErrors, shown on the extension like a load error.
export function migrateExtensionSettings(deps: {
  extensions: readonly Extension[]
  settings: Settings
  saveSettings: () => void
  chats: () => Iterable<Chat>
  saveChat: (chat: Chat) => void
  settingsErrors: Map<string, string>
  extensionError: (extension: Extension, error: unknown) => void
}) {
  const { settings } = deps
  for (const extension of deps.extensions) {
    const version = extension.settingsVersion
    const from = settings.extensionVersions?.[extension.id] ?? 0
    if (!version || from >= version) continue
    try {
      if (!extension.migrateSettings) throw new Error(`settingsVersion ${version} needs a migrateSettings`)
      // Run on nothing saved too ({}): a garage from before a default changed may have no values for it yet.
      const global = settings.extensions?.[extension.id]
      const migrated = extension.migrateSettings({ ...global }, from, {})
      const migratedGlobal = global || Object.keys(migrated).length ? migrated : undefined
      const spaces = [...deps.chats()].flatMap((chat) => {
        const saved = chat.info.extensionValues?.[extension.id]
        return saved ? [{ chat, values: extension.migrateSettings!({ ...saved }, from, { spaceId: chat.info.id }) }] : []
      })
      for (const { chat, values } of spaces) {
        chat.info = { ...chat.info, extensionValues: { ...chat.info.extensionValues, [extension.id]: values } }
        deps.saveChat(chat)
      }
      if (migratedGlobal) settings.extensions = { ...settings.extensions, [extension.id]: migratedGlobal }
      settings.extensionVersions = { ...settings.extensionVersions, [extension.id]: version }
      deps.saveSettings()
    } catch (error) {
      deps.settingsErrors.set(extension.id, `Its saved settings couldn't be updated: ${messageOf(error)}`)
      deps.extensionError(extension, error)
    }
  }
}

// An extension's docs page, only as an http(s) address, so a link in Settings can't run script (javascript:) or open a
// file.
/** An extension's one short line for its Settings row (Extension.summary), trimmed; undefined without real text. */
export function extensionSummary(extension: { summary?: unknown }): string | undefined {
  return typeof extension.summary === 'string' && extension.summary.trim() ? extension.summary.trim() : undefined
}

export function docsOf(extension: { docs?: unknown }): string | undefined {
  if (typeof extension.docs !== 'string') return undefined
  try {
    const url = new URL(extension.docs)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : undefined
  } catch {
    return undefined
  }
}
