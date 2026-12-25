import { homedir } from 'node:os'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Readable } from 'node:stream'
import type { ChatDetail, Extension, ExtensionContext, SentTurn, SpaceDetail, Usage } from '@kothar/extension-api'
import { randomUUID } from 'node:crypto'
import { openAccounts } from './accounts.ts'
import { retireChat, retireSettings } from './retired-engines.ts'
import { openGroupActions, openGroups } from './groups.ts'
import { openChatLifecycle } from './chat-lifecycle.ts'
import { openActivity } from './activity.ts'
import { openKotharMcp, summaryOf } from './kothar-mcp.ts'
import { openToolFrames } from './tool-frames.ts'
import { agentStartsWorkers, openWorkers, workerInstructionsFor } from './workers.ts'
import { openEngineTools, type Provided } from './engine-tools.ts'
import type { ToolCapability, ToolCost } from './shared.ts'
import { firstSentence, openCorePrompts, toolboxText, type ToolboxGroup } from './core-prompts.ts'
import { toolCostOf } from './tool-cost.ts'
import { openInstructionParts, PARENT_VIEW_FILE } from './instruction-parts.ts'
import { windowView } from './memory.ts'
import { type Fetch, openMarketplace } from './marketplace.ts'
import { readApprovals } from './approvals.ts'
import { type CommunityExtension, type ExtensionHook, valuesOf } from './extensions.ts'
import { connectionOf, extensionsOverRpc, whenAnswered } from './extension-rpc.ts'
import { gatherExtensions } from './community-load.ts'
import { checkSshHosts } from './ssh-hosts.ts'
import {
  attachmentLimitOf,
  editsAnywhere,
  type SshHost,
  type Adapter,
  type ChatEntry,
  type ChatInfo,
  type ChatState,
  type CompletionRequest,
  type CoreMessage,
  type EngineInfo,
  type Machine,
  type MarketKind,
  type MemoryMessage,
  type ExtensionInfo,
  subagentName,
} from './shared.ts'
import { followModels as followChatModels, nameModels, openModels, subagentModels } from './models.ts'
import { openModelRoles } from './model-roles.ts'
import { openProtocol } from './protocol.ts'
import { openExtensionSwitches } from './extension-switches.ts'
import { migrateExtensionSettings, openExtensionSettings } from './extension-settings.ts'
import { openUpgrades } from './extension-upgrades.ts'
import { openPrompts } from './prompts.ts'
import { sentTurnOf } from './sent.ts'
import type { SentInput } from './turn.ts'
import { openPanels } from './panels.ts'
import { openPanelHolds } from './panel-holds.ts'
import { openAppSettings } from './settings.ts'
import { openScrollDebug } from './scroll-debug.ts'
import { openProfiles } from './profiles.ts'
import { parseCarryover } from './carryover.ts'
import { openContext } from './context.ts'
import type { Chat } from './chat.ts'
import { pageOf } from './history.ts'
import { reaches } from './reach.ts'
import { openSpaceMessages, readReplied, saveReplied, UNANSWERED } from './space-messages.ts'
import { lockGarage } from './garage-lock.ts'
import { recordingMachine, stopLeftovers } from './process-records.ts'
import { watchedCall } from './machine.ts'
import { openKeepAwake, type KeepAwakeHold } from './keep-awake.ts'
import { openConnectivity } from './connectivity.ts'
import { openFolderAccess, realOr } from './folder-access.ts'
import { openFileLinks } from './file-links.ts'
import { keepPictures, PICTURES_DIR } from './chat-pictures.ts'
import { openCheckouts } from './checkouts.ts'
import { openSubagentReview } from './subagent-review.ts'
import { openFolderCopies } from './folder-copies.ts'
import { gitModeOf, placeAccess, placesOf } from './folder-modes.ts'
import { migrateToInPlace } from './git-mode-migration.ts'
import { dropMovedOut, MOVED_OUT } from './moved-out.ts'
import { extensionPicture, extensionStorageDir } from './extension-files.ts'
import { openExtensionHosts } from './extension-host.ts'
import { openTurnChanges } from './turn-changes.ts'
import { openTurnFiles } from './turn-files.ts'
import { appendEntries, openSettings, saveChatFile, shareWithStep } from './chat-store.ts'
import { landSaves } from './safe-save.ts'
import { TOOL_IMAGES_DIR } from './tool-image-files.ts'
import { QUEUE_FILE, saveQueue } from './queue-store.ts'
import { HELD_FILE } from './held-store.ts'
import { messageOf } from './util.ts'
import { attachmentHere, isAttachmentName } from './attachment-paths.ts'
import { plainFsError } from './fs-errors.ts'
import { errorKindOf } from './adapters/error-kind.ts'
import { openUsageCommand } from './usage-command.ts'
import { COMMAND_SANDBOX_REFUSAL, openTurns, UNSANDBOXED_NEEDS_EDIT_ANYWHERE } from './turn.ts'
import { openUsage, USAGE_FILE, usedText } from './usage.ts'
import { openMessageEdits } from './message-edits.ts'
import { openUploads } from './uploads.ts'
import { openAcpAgents } from './acp-agents.ts'
import { openImportProjects } from './import-projects.ts'
import { openImportSetup } from './import-setup.ts'
import { openDebugNotices } from './debug-notice.ts'
import { onStreamError } from './stream-errors.ts'
import { STREAMED_FILE } from './streamed-text.ts'
import { openSessionKeys } from './session-keys.ts'
import { extensionSecrets } from './extension-secrets.ts'

const STOP_GRACE_MS = 60_000
// What core.ts unblockSoon listens for: the changes that can let a chat that couldn't start a turn start one.
const UNBLOCKS = new Set<CoreMessage['type']>(['engine.updated', 'engines.updated', 'accounts.updated', 'models.updated', 'chat.updated', 'workFolder.updated'])
// A chat's own files, which extensions' chat storage can't touch. A chat's AGENTS.md isn't one: a space keeps no
// instructions of its own any more, and the memory extension moves an old one into the space's Learned once.
const CHAT_OWN_FILES = ['chat.json', 'log.jsonl', PARENT_VIEW_FILE, QUEUE_FILE, HELD_FILE, STREAMED_FILE, 'attachments', TOOL_IMAGES_DIR, USAGE_FILE]


export type Core = ReturnType<typeof openCore>

type CoreOptions = Parameters<typeof assembleCore>[0]

// The core holds its garage from before it reads anything until it closes (garage-lock.ts), so a second core on the
// same garage fails here and changes nothing.
export function openCore(options: CoreOptions) {
  const { garage, release } = holdGarage(options.garage)
  let core: ReturnType<typeof assembleCore>
  try {
    // What a core that crashed left running stops before anything loads (process-records.ts); this core's own
    // processes are recorded from here on.
    const stopped = stopLeftovers(garage)
    if (stopped.length) {
      console.warn(`Kothar stopped ${stopped.length} process${stopped.length === 1 ? '' : 'es'} an earlier Kothar left running: ${stopped.map((r) => `${r.command} (${r.pgid})`).join(', ')}`)
    }
    core = assembleCore({ ...options, machine: recordingMachine(garage, options.machine) })
  } catch (error) {
    release()
    throw error
  }
  const close = core.close
  core.close = async (force = false) => {
    try {
      await close(force)
    } finally {
      release()
    }
  }
  return core
}

// Makes the garage and takes its lock. A main folder Kothar can't write to (a read-only drive, permissions taken away,
// a full disk) fails here in one plain sentence, for the window Kothar shows when it can't start, not Node's "EACCES:
// permission denied, open …".
function holdGarage(path: string) {
  try {
    mkdirSync(path, { recursive: true })
    const garage = realpathSync(path)
    return { garage, release: lockGarage(garage) }
  } catch (error) {
    const plain = plainFsError(error, path)
    if (!plain) throw error
    throw new Error(`${plain} Kothar keeps its main folder at ${path}, so it can't start until it can write there.`, { cause: error })
  }
}

// Builds the core over a garage this process already holds (openCore locks it first): opens each module, wires them
// together with plain functions, loads the chats, and returns what the server and main.ts use. Each module says what it
// does at its top; this function only connects them. A function passed as `(x) => f(x)` refers to something opened
// further down, which runs only after everything is open.
function assembleCore(options: {
  garage: string
  adapters: Adapter[]
  defaultEngine: string
  machine: Machine
  extensions?: Extension[]
  brokenExtensions?: { id: string; loadError: string }[]
  // Extensions installed in the garage from the marketplace or a folder; see loadCommunityExtensions.
  community?: CommunityExtension[]
  stopGraceMs?: number
  // How often a reply's streamed text is saved at most, so a crash keeps it (streamed-text.ts); tests pass a short one.
  streamSaveMs?: number
  // Keeps the computer awake while a chat runs or a model call is out (keep-awake.ts): the desktop app passes Electron's
  // powerSaveBlocker, npm run dev on a Mac caffeinate. Without it, nothing holds. keepAwakeGraceMs is for tests.
  keepAwake?: KeepAwakeHold
  keepAwakeGraceMs?: number
  // After a network error, how long background work and Reconnect wait before their own call tries again
  // (connectivity.ts RETRY_FIRST_MS, doubling); tests pass a shorter one.
  onlineRetryMs?: number
  marketplaceUrl?: string
  githubToken?: string
  fetch?: Fetch
  // Restarts Kothar (the desktop app relaunches; npm run dev's core starts again in its process). Without it, the user
  // restarts Kothar themselves.
  restart?: () => void
  // Opens the user's terminal app at a folder; choice is settings.json's terminal. Tests pass a stub.
  openTerminal?: (dir: string, choice?: string) => Promise<void>
  // Shows a file or folder in Finder (the desktop app: Electron's shell). Without it, `open -R` through the Machine.
  // Tests pass a stub.
  reveal?: (path: string) => Promise<void>
  // The user's home folder and the clock. Core modules get them from here instead of asking the OS, so tests can
  // pass their own.
  home?: string
  now?: () => Date
}) {
  const { defaultEngine, machine, stopGraceMs = STOP_GRACE_MS, home = homedir(), now = () => new Date() } = options
  mkdirSync(options.garage, { recursive: true })
  // Context paths are saved resolved, so attachment paths must be too for a pin to match its file.
  const garage = realpathSync(options.garage)
  const uploads = openUploads(garage, now)
  const keepAwake = openKeepAwake(options.keepAwake, options.keepAwakeGraceMs)
  uploads.sweep()
  // Kept in place: the ACP agents the user adds join and leave it (acp-agents.ts), and every module holds this list.
  const adapters = [...options.adapters]
  const adapterFor = (engine: string) => adapters.find((adapter) => adapter.id === engine)
  // How messages the user reads name an engine: "Claude Code", not its id "claude-code".
  const engineLabel = (engine: string) => adapterFor(engine)?.name ?? engine
  const checkEngine = (engine: string) => {
    if (!adapterFor(engine)) {
      throw new Error(`Unknown engine "${engine}". Pick one of: ${adapters.map((a) => a.id).join(', ')}`)
    }
  }
  checkEngine(defaultEngine)
  const { extensions, extensionChats, builtInIds, community, imported, reinstalled } = gatherExtensions(
    options.extensions ?? [],
    options.community ?? [],
  )
  const marketplace = openMarketplace({
    garage,
    url: options.marketplaceUrl,
    token: options.githubToken,
    fetch: options.fetch,
    builtIn: builtInIds,
  })
  const { settings, save: saveSettings } = openSettings(garage)
  // An extension that left Kothar running again, installed from the Marketplace: its "now in the Marketplace" notice is done with.
  if (MOVED_OUT.filter(({ id }) => community.get(id)?.running !== undefined && dropMovedOut(settings, id)).length) saveSettings()
  // What the user turned on, per community extension (approvals.ts). One whose files aren't those didn't start; its
  // switch goes off, so turning it on again is the user reviewing the new files.
  const savedApprovals = readApprovals(garage) ?? {}
  const heldOn = [...community].filter(([id, c]) => c.held && settings.extensions?.[id]?.enabled === true)
  for (const [id] of heldOn) settings.extensions = { ...settings.extensions, [id]: { ...settings.extensions?.[id], enabled: false } }
  if (heldOn.length) saveSettings()
  const brokenExtensions = options.brokenExtensions ?? []
  // Extensions whose saved settings failed to migrate at load, and why; shown on the extension like a load error.
  const settingsErrors = new Map<string, string>()
  const extensionFor = (id: string) => {
    const extension = extensions.find((m) => m.id === id)
    if (extension) return extension
    const broken = brokenExtensions.find((m) => m.id === id)
    throw new Error(broken ? `The extension ${id} couldn't load: ${broken.loadError}` : `Unknown extension "${id}"`)
  }
  const communityOn = () => settings.communityExtensions === true
  // A community extension's own switch: off until the user turns it on, whatever it says.
  const ownSwitch = (extension: Extension) => settings.extensions?.[extension.id]?.enabled === true
  // Whether an extension runs: a community extension only while community extensions are on too.
  const switchedOn = (extension: Extension) => {
    const saved = settings.extensions?.[extension.id]?.enabled
    if (community.has(extension.id)) return communityOn() && saved === true
    if (extension.alwaysOn) return true
    return typeof saved === 'boolean' ? saved : extension.enabledByDefault
  }
  // Whether an extension runs: its switch is on (switchedOn), and so is every extension it requires, all the way down.
  // A loop of requires runs none of them.
  const runs = (extension: Extension, seen: ReadonlySet<string>): boolean => {
    if (!switchedOn(extension)) return false
    if (!extension.requires?.length) return true
    if (seen.has(extension.id)) return false
    const next = new Set([...seen, extension.id])
    return extension.requires.every((id) => {
      const needed = extensions.find((m) => m.id === id)
      return needed !== undefined && runs(needed, next)
    })
  }
  const isOn = (extension: Extension) => runs(extension, new Set())
  const isOnById = (id: string) => {
    const extension = extensions.find((m) => m.id === id)
    return extension !== undefined && isOn(extension)
  }
  // Why something that needs the extension with this id can't be used now, or undefined while it runs.
  const neededBy = (id: string) => {
    if (isOnById(id)) return undefined
    const name = extensions.find((m) => m.id === id)?.name ?? brokenExtensions.find((m) => m.id === id)?.id ?? id
    return `Needs the ${name} extension`
  }
  const extensionValues = (extension: Extension) =>
    valuesOf(extension, settings.extensions?.[extension.id], extension.settings, isOnById)
  const detected = new Map<string, Omit<EngineInfo, 'id' | 'enabled'>>()
  const isEnabled = (engine: string) => settings.engines[engine] === true
  const engineInfo = (id: string): EngineInfo => {
    const status = detected.get(id) ?? { installed: false, signedIn: false }
    const { name, steering, install, complete, limits, limitResets, usage } = adapterFor(id) ?? {}
    const acp = acpAgents.agentOf(id)
    return {
      id,
      ...(name && { name }),
      enabled: isEnabled(id),
      ...status,
      ...(steering && { steering }),
      ...(acp && { acp }),
      ...(install && { install }),
      ...(complete && { completes: true }),
      ...(limits && { limits: true as const }),
      ...(limitResets && { limitResets }),
      ...(usage && { usageCommand: true as const }),
    }
  }
  const engineInfos = () => adapters.map((adapter) => engineInfo(adapter.id))
  const detectEngine = async (adapter: Adapter) => {
    try {
      detected.set(adapter.id, nameModels(await adapter.detect(machine)))
    } catch (error) {
      detected.set(adapter.id, { installed: false, signedIn: false, detail: messageOf(error) })
    }
    broadcast({ type: 'engine.updated', engine: engineInfo(adapter.id) })
  }
  // The user's ACP agents; detection and chats come in through functions, as they open further down.
  const acpAgents = openAcpAgents({
    settings,
    saveSettings,
    adapters,
    home,
    isBusy: (engine) => [...chats.values()].some((chat) => chat.info.engine === engine && chat.status !== 'idle'),
    async detect(adapter) {
      await detectEngine(adapter)
      models.settle()
      followModels()
    },
    forget(engine) {
      detected.delete(engine)
      models.settle()
      followModels()
    },
    engineInfos,
    broadcast: (message) => broadcast(message),
  })
  // Every engine detected again, for Check again on the setup screen and in Settings → Engines.
  const detectEngines = async () => {
    await Promise.all(adapters.map(detectEngine))
    models.settle()
    followModels()
  }
  const listeners: ((message: CoreMessage) => void)[] = []
  // A chat's extensions (its panels, commands, status lines…) are built again after many changes that leave them as
  // they were, such as each new entry; windows hear them only when they changed. A chat removed, or added again (Home
  // back on), starts over. A window that connects later asks for them (context.get).
  const sentExtensions = new Map<string, string>()
  const broadcast = (message: CoreMessage) => {
    if (message.type === 'chat.extensions') {
      const json = JSON.stringify(message)
      if (sentExtensions.get(message.chatId) === json) return
      sentExtensions.set(message.chatId, json)
    } else if (message.type === 'chat.removed') sentExtensions.delete(message.chatId)
    else if (message.type === 'chat.added') sentExtensions.delete(message.chat.id)
    listeners.forEach((listener) => listener(message))
    if (UNBLOCKS.has(message.type)) unblockSoon()
  }
  // Messages that wait because their chat couldn't start a turn (turn-queue.ts resumeBlocked) are tried again after any
  // change that may let it: an engine turned on or detected again (signed in), an account, a model list, a chat's own
  // model or switches, or the switches every chat takes (Allow all). Once, after what changed has settled.
  let unblocking = false
  const unblockSoon = () => {
    if (unblocking) return
    unblocking = true
    queueMicrotask(() => {
      unblocking = false
      if (!quitting) resumeBlocked()
    })
  }
  // Whether Kothar can reach the internet (connectivity.ts): every window hears when it changes, and once it's back what
  // waited while offline goes (queued messages; background work waiting in whenOnline).
  const connectivity = openConnectivity({
    now,
    ...(options.onlineRetryMs !== undefined && { retryFirstMs: options.onlineRetryMs, retryMaxMs: options.onlineRetryMs * 4 }),
    changed: (state) => broadcast({ type: 'connectivity', connectivity: state }),
    online: () => {
      if (!quitting) resumeQueues()
    },
  })
  // Every window hears what's installed now, and the themes it can show.
  const marketChanged = (kind: MarketKind) => {
    if (kind === 'theme') broadcast({ type: 'themes.updated', themes: marketplace.themes() })
    broadcast({ type: 'market.installed', items: marketplace.installed() })
  }
  // Everything about which engine, model and thinking level runs lives here.
  // Model roles: Kothar's own and the ones extensions declare (Extension.modelRoles).
  const modelRoles = openModelRoles(extensions, isOn)
  for (const [id, problem] of modelRoles.problems) console.error(`Extension ${id}: ${problem}`)
  // Settings that name an engine Kothar no longer offers fall back first (retired-engines.ts).
  if (retireSettings(settings, new Set(adapters.map((a) => a.id)))) saveSettings()
  const models = openModels({ settings, save: saveSettings, engines: engineInfos, defaultEngine, broadcast, roles: modelRoles, now: () => now().getTime() })
  const offersModel = (engine: string, model?: string) => detected.get(engine)?.models?.some((m) => m.id === model) === true
  const checkEnabled = (engine: string) => {
    if (!isEnabled(engine)) throw new Error(`${engineLabel(engine)} is off. Turn it on in Settings.`)
  }
  // Sidebar groups of spaces (groups.json).
  const spaceGroups = openGroups({ garage, broadcast, now })
  const chatsDir = join(garage, 'chats')
  mkdirSync(chatsDir, { recursive: true })
  const {
    workFolder,
    setWorkFolder,
    setEngineEnabled,
    setMemory,
    setPermissionDefault,
    setSshHostsDefault,
    setTerminal,
    setGitMode,
    dismissGitModeNotice,
    dismissMovedOut,
    setEditor,
    setOpenWith,
    chooseOpenWith,
    addOpenWithType,
    renameOpenWithType,
    removeOpenWithType,
    setAttachmentLimit,
    setShowTokens,
    setDebugMode,
    setSpacesSeeEachOther,
    noteSetup,
  } = openAppSettings({
    garage,
    home,
    settings,
    saveSettings,
    broadcast,
    canSandbox: machine.canSandbox,
    adapterFor,
    checkEngine,
    checkEnabled,
    offersModel,
    engineInfo,
    models,
    followModels: () => followModels(),
    startExtensions: () => startExtensions(),
    tokensShownChanged: () => {
      for (const extension of extensions) refreshExtension(extension)
    },
    running: (id) => community.get(id)?.running !== undefined,
    runHelper: (command, args, timeoutMs) => machine.run(command, args, { cwd: home, timeoutMs }),
    now: () => now().getTime(),
  })
  const sessionKeys = openSessionKeys(garage)
  const keyDirs = new Map<string, string>()
  const sandboxIn = (dir: string) => (machine.canSandbox ? { writable: [dir], tmpDir: join(dir, '.tmp') } : undefined)
  const chats = new Map<string, Chat>()
  let quitting = false
  let mcpUrl: string | undefined
  // An engine skipped in model choice until a time (host.skipEngine): chats move off it now, and back once it's over.
  const skipTimers = new Map<string, ReturnType<typeof setTimeout>>()
  const skipEngine = (engine: string, until: number) => {
    models.skip(engine, until)
    clearTimeout(skipTimers.get(engine))
    skipTimers.delete(engine)
    const left = until - now().getTime()
    if (left > 0) {
      const timer = setTimeout(() => (skipTimers.delete(engine), followModels()), Math.min(left + 50, 2 ** 31 - 1))
      timer.unref?.()
      skipTimers.set(engine, timer)
    }
    followModels()
  }
  // See models.ts followModels.
  const followModels = () =>
    followChatModels(chats.values(), {
      runOf: (chat) => models.runOf(chat.info),
      setEngine: (chat, engine) => updateChat(chat, { engine }),
      showRun: (chat) => broadcast({ type: 'chat.updated', chat: withRun(chat) }),
    })
  // Kothar's own named prompts, edited in Settings → Prompts (core-prompts.ts).
  const corePrompts = openCorePrompts({ settings, saveSettings, broadcast })
  // Settings → Agents › Subagents: part of the core (workers.ts).
  const workers = openWorkers({ settings, saveSettings, broadcast, changed: () => startWaitingWorkers() })
  // Settings → Engines → Tools: engines' own tools, switched from Kothar (engine-tools.ts).
  // What Kothar has its own version of: workers stand in for engines' subagents everywhere, since extensions start
  // workers even where agents may not; then each extension that's on and declares what it replaces.
  const providedFor = (): Provided => {
    const provided = new Map<ToolCapability, string>([['subagents', 'Subagents']])
    for (const extension of extensions) {
      if (!extension.replaces?.length || !isOn(extension)) continue
      for (const capability of extension.replaces) if (!provided.has(capability)) provided.set(capability, extension.name)
    }
    return provided
  }
  const engineTools = openEngineTools({
    garage,
    settings,
    saveSettings,
    adapterFor,
    adapters: () => adapters,
    provided: providedFor,
    broadcast,
  })
  const prompts = openPrompts({
    settings,
    saveSettings,
    changed: (extension) => broadcast({ type: 'extension.updated', extension: extensionInfo(extension) }),
  })
  const {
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
    setExtensionValue,
    spaceValuesOf,
    setSpaceValue,
  } = openExtensionSettings({
    settings,
    saveSettings,
    broadcast,
    machine,
    community,
    approvalOf: (id) => approvalOf(id),
    settingsErrors,
    modelRoles,
    isOn,
    ownSwitch,
    extensionValues,
    isStarted: (extension) => startedExtensions.has(extension.id),
    upgradeOf: (extension) => upgrades.infoOf(extension),
    contextOf: (extension) => contextOf(extension),
    extensionError: (extension, error) => extensionError(extension, error),
    callExtension: (extension, run) => callExtension(extension, run),
    refreshExtension: (extension, chatId) => refreshExtension(extension, chatId),
    chainOf: (chat) => chainOf(chat),
    updateChat: (chat, change) => updateChat(chat, change),
    promptsOf: prompts.infoOf,
    needs: neededBy,
    switchedOn,
    // The Marketplace's catalog only while its switch is on; off, Skills and Tools list what's built in and installed.
    marketListed: (kind) => (settings.marketplace === false ? [] : marketplace.listedFor(kind)),
  })
  // A chat as the UI gets it: its saved info plus what it runs now, which the core alone works out.
  const withRun = (chat: Chat) => {
    const run = models.runOf(chat.info)
    chat.shownRun = JSON.stringify(run)
    return { ...chat.info, ...(run && { run }) }
  }
  const state = (chat: Chat): ChatState => {
    const { own, carried } = usageOf(chat)
    return {
      ...withRun(chat),
      status: chat.status,
      ...(canSteer(chat) && { steers: true as const }),
      entries: chat.entries,
      draft: chat.unsavedText,
      queue: chat.queue,
      ...(chat.waits.size && { waits: waitsOf(chat) }),
      ...(own.turns + own.calls > 0 && { usage: { ...own } }),
      ...(carried.turns + carried.calls > 0 && { workersUsage: { ...carried } }),
    }
  }
  // A chat as the UI's views get it: only the latest page of its log, which the UI pages back through (chat.history).
  const shownState = (chat: Chat): ChatState => {
    const { from, entries } = pageOf(chat.entries)
    return { ...state(chat), entries, ...(from > 0 && { from }) }
  }

  // Saving a chat that fails (a full disk, a permission taken away, a read-only drive) never stops it: what couldn't be
  // written stays in memory (Chat.unwritten, infoUnsaved) and goes with the next save that works, and the user is told
  // once, in plain words. Only a chat whose folder is gone throws, so its turn stops the way lostChat (turn.ts) says.
  const couldntSave = (chat: Chat, error: unknown) => {
    if (!existsSync(chat.dir)) throw error
    if (chat.saveTold) return
    chat.saveTold = true
    const why = plainFsError(error, chat.dir) ?? messageOf(error)
    broadcast({
      type: 'error',
      message: `Couldn't save "${chat.info.name}": ${why} Kothar keeps what it couldn't save while it's open and saves it as soon as it can.`,
    })
  }
  const saved = (chat: Chat) => {
    chat.saveTold = undefined
  }
  // later: the disk is flushed without holding up everything else (writeFileLater), only for a change that costs nothing
  // if Kothar crashes a moment after it.
  const saveChat = (chat: Chat, { later = false } = {}) => {
    const failed = (error: unknown) => {
      chat.infoUnsaved = true
      couldntSave(chat, error)
    }
    try {
      if (later) {
        return saveChatFile(chat.dir, chat.info, {
          landed: () => {
            if (!chat.infoUnsaved) saved(chat)
          },
          failed: (error) => {
            // Its folder is gone: the chat was removed, or its next log entry stops the turn (lostChat).
            if (existsSync(chat.dir)) failed(error)
          },
        })
      }
      saveChatFile(chat.dir, chat.info)
      chat.infoUnsaved = undefined
      saved(chat)
    } catch (error) {
      failed(error)
    }
  }
  // Writes what's still waiting (Chat.unwritten, then entry), oldest first, in one append.
  const writeLog = (chat: Chat, entry?: ChatEntry) => {
    const waiting = [...(chat.unwritten ?? []), ...(entry ? [entry] : [])]
    if (!waiting.length) return
    try {
      appendEntries(chat.dir, waiting)
      chat.unwritten = undefined
      if (!chat.infoUnsaved) saved(chat)
    } catch (error) {
      chat.unwritten = waiting
      couldntSave(chat, error)
    }
  }
  // A queue.json left behind (Chat.queueUnsaved) is written again first, so a message already sent from memory can't
  // be read back from the old file and sent a second time on the next launch.
  const saveQueueBehind = (chat: Chat) => {
    if (!chat.queueUnsaved) return
    try {
      saveQueue(chat.dir, chat.queue)
      chat.queueUnsaved = undefined
    } catch {
      // Still can't be written; tried again with the next save.
    }
  }
  const saveBehind = (chat: Chat) => {
    try {
      saveQueueBehind(chat)
      writeLog(chat)
      if (chat.infoUnsaved) saveChat(chat)
    } catch {
      // Its folder is gone.
    }
  }
  const append = (chat: Chat, entry: ChatEntry) => {
    shareWithStep(chat.entries, entry)
    chat.entries.push(entry)
    saveQueueBehind(chat)
    writeLog(chat, entry)
    if (chat.infoUnsaved) saveChat(chat)
    broadcast({ type: 'chat.entry', chatId: chat.info.id, entry })
  }

  // What each turn changed, for the changes line under its reply (turn-changes.ts).
  const turnFiles = openTurnFiles({ machine })
  const turnChanges = openTurnChanges({ now, append, files: turnFiles })

  const accounts = openAccounts({
    garage,
    adapters,
    machine,
    broadcast,
    isBusy: (engine) => [...chats.values()].some((chat) => chat.info.engine === engine && chat.status !== 'idle'),
  })
  void accounts.refresh()

  const extensionServers = (chat: Chat, workDir: string, sandboxed: boolean) => {
    const session = { chat: summaryOf(chat.info), workDir, sandboxed }
    const servers = extensions
      .filter((extension) => isOn(extension) && (!extension.setup || setupReady(extension)))
      .flatMap((extension) => extension.mcpServers?.({ ...session, values: extensionValues(extension) }) ?? [])
    const names = ['kothar', ...servers.map((server) => server.name)]
    const twin = names.find((name, i) => names.indexOf(name) !== i)
    if (twin !== undefined) throw new Error(`Two MCP servers are named "${twin}"`)
    return servers
  }
  const takesMcp = (engine: string) => adapterFor(engine)?.kotharMcp === true && mcpUrl !== undefined
  const chosenWorkFolder = () => {
    if (!settings.workFolder) throw new Error('Choose a work folder first, in Settings → General')
    return settings.workFolder
  }

  // A one-shot call on the model picked for summaries, for extensions (host.complete), run in Home's scratch folder.
  // Each call is listed in the Activity (activity.ts) under request.chatId, with what was sent and the reply.
  const completeFor = async (request: CompletionRequest, from?: Extension) => {
    const { engine, model } = models.memory()
    const chatId = typeof request.chatId === 'string' && chats.has(request.chatId) ? request.chatId : undefined
    const { chatId: _chatId, ...call } = request
    const started = Date.now()
    // What the call used, if the engine says, for its Activity line.
    const used: Usage[] = []
    const record = (outcome: { result?: string; error?: unknown }) =>
      activity.emit(chatId, () => ({
        kind: 'model',
        ...(from && { by: from }),
        title: `Called ${model ?? 'a model'}${engine ? ` on ${adapterFor(engine)?.name ?? engine}` : ''}`,
        ...(model && { model }),
        detail: `${((Date.now() - started) / 1000).toFixed(1)} s${request.schema ? ', asked for JSON' : ''}${usedText(used)}`,
        sections: [
          { label: 'Instructions (system)', text: request.system },
          { label: 'Prompt', text: request.prompt },
        ],
        ...(outcome.result !== undefined && { result: outcome.result }),
        ...(outcome.error !== undefined && { error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) }),
      }))
    try {
      const adapter = engine === undefined ? undefined : adapterFor(engine)
      if (!adapter?.complete || model === undefined) throw new Error('No engine that is on can write summaries')
      checkEnabled(adapter.id)
      const cwd = join(chosenWorkFolder(), 'home')
      mkdirSync(cwd, { recursive: true })
      const sandbox = sandboxIn(cwd)
      const onUsage = (usage: Usage) => {
        used.push(usage)
        recordUsage(chatId === undefined ? undefined : chats.get(chatId), { model, ...usage }, {
          engine: adapter.id,
          source: 'complete',
          extension: from?.id,
        })
      }
      const options = { ...call, cwd, model, ...accounts.sessionFor(adapter.id), ...(sandbox && { sandbox }), onUsage }
      // The computer says it's offline: the call isn't made, and the caller waits for host.whenOnline.
      if (connectivity.osOffline()) throw Object.assign(new Error("You're offline"), { kind: 'offline' })
      // A call the computer slept through rejects with kind 'slept', so callers retry it rather than count a failure;
      // one that failed on the network, with kind 'offline', so they wait until Kothar is back online.
      const result = await keepAwake.during(() => watchedCall(() => adapter.complete!(machine, options), call.timeoutMs)).catch((error: unknown) => {
        const kind = error instanceof Object ? (error as { kind?: unknown }).kind : undefined
        if (kind === undefined && errorKindOf(messageOf(error)) === 'network') {
          connectivity.networkError()
          throw Object.assign(error instanceof Error ? error : new Error(String(error)), { kind: 'offline' })
        }
        throw error
      })
      connectivity.success()
      record({ result })
      return result
    } catch (error) {
      record({ error })
      throw error
    }
  }
  let enginesDetected = false
  // Extensions' background work (onStart) waits until model calls can run: engines detected and a work folder chosen.
  const startedExtensions = new Set<string>()
  // Extensions' one-off upgrades (extension-upgrades.ts): offered in their tab and Settings, run when the user says.
  const upgradesStarted = new Set<string>()
  const upgrades = openUpgrades({
    garage,
    extensions: () => extensions,
    spaces: () => shownChats().filter((chat) => chat.info.parentId === undefined).map((chat) => ({ id: chat.info.id, dir: chat.dir })),
    isOn,
    contextOf: (extension) => contextOf(extension),
    changed: (extension) => broadcast({ type: 'extension.updated', extension: extensionInfo(extension) }),
    error: (extension, error) => extensionError(extension, error),
    now,
  })
  const startExtension = (extension: Extension) => {
    if (quitting || !enginesDetected || !settings.workFolder || !isOn(extension) || startedExtensions.has(extension.id)) return
    if (!upgradesStarted.has(extension.id)) {
      upgradesStarted.add(extension.id)
      upgrades.started(extension)
    }
    if (!extension.onStart) return
    startedExtensions.add(extension.id)
    callExtension(extension, () => extension.onStart!(contextOf(extension)))
  }
  const startExtensions = () => extensions.forEach(startExtension)
  // A hold kept through a restart (ExtensionWait.keep) whose extension isn't on now, or isn't here, ends as endWait
  // would: a subagent reports with its turn's error, queued messages run. One that's on picks its hold up in onStart.
  const letGoOfAwayHolds = () => {
    for (const chat of chats.values()) {
      if (!chat.held) continue
      for (const extensionId of [...chat.waits.keys()]) {
        const extension = extensions.find((e) => e.id === extensionId)
        if (!extension || !isOn(extension)) setWait(chat, extensionId, undefined)
      }
    }
  }
  const stopExtension = (extension: Extension) => {
    if (!startedExtensions.delete(extension.id)) return
    callExtension(extension, () => extension.onStop?.(contextOf(extension)))
    // What it shared with host.provide goes, and those that use it hear.
    dropProvided(extension)
  }
  // The extension that provides memory: the first that's on with one. Without it, the core's window.
  const memoryExtension = () => extensions.find((extension) => isOn(extension) && extension.memory)
  const viewOf = (chat: Chat, messages: MemoryMessage[], tools: boolean) => {
    if (!messages.length) return ''
    const extension = memoryExtension()
    if (extension) {
      try {
        const view: unknown = extension.memory!.view({ chat: detailOf(chat), messages, tools }, contextOf(extension))
        if (typeof view === 'string') return view
        const split = view as { stable?: unknown; recent?: unknown } | null
        if (typeof split?.stable !== 'string' || typeof split.recent !== 'string') {
          throw new Error('memory.view must return text, or { stable, recent } text')
        }
        return { stable: split.stable, recent: split.recent }
      } catch (error) {
        extensionError(extension, error)
      }
    }
    return windowView(messages)
  }
  const chatFor = (chatId: string) => {
    const chat = chats.get(chatId)
    if (!chat || !shown(chat)) throw new Error(`Unknown chat "${chatId}"`)
    return chat
  }

  const extensionChatOf = (chat: Chat) => extensionChats.find((declared) => declared.id === chat.info.id)

  const shown = (chat: Chat) => {
    const owner = extensionChatOf(chainOf(chat)[0]!)?.extension
    return !owner || isOn(owner)
  }

  const shownChats = () => [...chats.values()].filter(shown)

  const parentOf = (chat: Chat) => (chat.info.parentId === undefined ? undefined : chats.get(chat.info.parentId))

  const chainOf = (chat: Chat): Chat[] => {
    const parent = parentOf(chat)
    return parent ? [...chainOf(parent), chat] : [chat]
  }

  // A chat's permission switches, nearest first: its own, then each chat above it (a worker follows its space live),
  // then the defaults in settings.
  const switchesOf = (chat: Chat) => [...chainOf(chat).reverse().map((c) => c.info), settings]

  const familyOf = (chat: Chat): Chat[] => [
    chat,
    ...[...chats.values()].filter((c) => c.info.parentId === chat.info.id).flatMap(familyOf),
  ]

  // model: what its next message runs on, as model choice works it out (models.runOf), with runEngine when that's not
  // its engine: a chat busy with a turn when its model list moves stays on its engine until its next message starts
  // (send), and a chat's own pick on a skipped engine (host.skipEngine) runs on its list meanwhile.
  const detailOf = (chat: Chat): ChatDetail => {
    const run = models.runOf(chat.info)
    return {
      ...summaryOf(chat.info),
      ...(run && { model: run.model }),
      ...(run && run.engine !== chat.info.engine && { runEngine: run.engine }),
      status: chat.status,
      archived: chat.info.archived,
      ...(chat.info.extension && { extension: chat.info.extension }),
      keepsContext: !chainOf(chat)[0]!.info.extension,
      folders: chat.info.folders,
      files: chat.info.files,
      createdAt: chat.info.createdAt,
      ...(chat.info.parentMessages !== undefined && { parentMessages: chat.info.parentMessages }),
    }
  }

  // Whether the space's git folder is checked out (Where agents edit: worktree), as its own pick or the setting says.
  const checkedOut = (space: Chat, folder: string) => gitModeOf([space.info], folder, settings.gitMode) === 'worktree'

  const spaceOf = (chat: Chat): SpaceDetail => {
    const space = chainOf(chat)[0]!
    const { id, name, workDir, folders, worktrees = {}, workerBranches = {} } = space.info
    const workerCheckouts = Object.entries(workerBranches).flatMap(([worker, entry]) =>
      entry.repos.map(({ folder, path, branch, into }) => {
        const counted = entry.changes?.find((c) => c.folder === folder)
        const countFrom = counted?.from
        // Its short name, also for subagents named before names were cut at a word; the rest in about.
        const { name, cut } = subagentName(entry.name)
        return {
          folder,
          path,
          branch,
          from: into,
          worker,
          name,
          ...(cut && { about: entry.name }),
          state: entry.state,
          ...(countFrom && { countFrom }),
          // Where it lands: the branch it sent for review on, and the others' branches it sits on.
          ...(counted?.head !== undefined && { head: counted.head }),
          ...(counted?.pr !== undefined && { pr: counted.pr }),
          ...(counted?.under && { under: counted.under }),
        }
      }),
    )
    return {
      id,
      name,
      ...(workDir && { workDir }),
      folders: folders.map((path) => ({ path, git: existsSync(join(path, '.git')) })),
      // A folder switched to In the folder keeps its old worktree on disk, but the space works in the folder now.
      checkouts: Object.entries(worktrees).filter(([folder]) => checkedOut(space, folder)).map(([folder, { path, branch, from }]) => ({
        folder,
        path,
        branch,
        ...(from && { from }),
      })),
      ...(workerCheckouts.length && { workerCheckouts }),
    }
  }

  // Background errors that retry on their own show only in Debug mode (debug-notice.ts); every other one shows.
  const notice = openDebugNotices({
    debug: () => settings.debugMode === true,
    show: (message, link) => broadcast({ type: 'error', message, ...(link && { settings: link }) }),
  })
  // A line an engine sent that couldn't be handled (stream-errors.ts): the chat goes on, or its turn ends with an error,
  // so the report itself is a background one.
  const stopStreamErrors = onStreamError((message) => void notice(message, { retrying: true }))
  const extensionError = (extension: Extension, error: unknown, options?: { retrying?: boolean }) =>
    void notice(`${extension.name}: ${messageOf(error)}`, options)

  // Runs one of an extension's hooks; a throw or a rejection shows as an error and goes no further.
  const callExtension = (extension: Extension, run: () => unknown) => {
    try {
      const result = run()
      if (result instanceof Promise) result.catch((error) => extensionError(extension, error))
    } catch (error) {
      extensionError(extension, error)
    }
  }

  const watchersOf = (hook: ExtensionHook) => extensions.filter((extension) => isOn(extension) && extension[hook])

  // Usage (usage.ts): a chat's totals, read from its usage.jsonl once and kept up to date as reports come in.
  const { usageOf, recordUsage, chatUsage, keepUsage } = openUsage<Chat>({
    garage,
    now,
    current: (chat) => chats.get(chat.info.id) === chat,
    parentOf,
    chainOf,
    familyOf,
    broadcast,
    quitting: () => quitting,
    detailOf,
    notify: (report) => {
      for (const extension of watchersOf('onUsage')) callExtension(extension, () => extension.onUsage!(report, contextOf(extension)))
    },
  })
  // What Kothar and its extensions do on their own, for extensions that watch (onActivity), such as the Inspector.
  const activity = openActivity<Chat>({
    now,
    // Only chats extensions can reach (chatFor): a removed one, or one whose extension is off, has no Activity.
    chat: (chatId) => {
      const chat = chats.get(chatId)
      return chat && shown(chat) ? chat : undefined
    },
    watchers: () => (quitting ? [] : watchersOf('onActivity')),
    deliver: (extension, event) => callExtension(extension, () => extension.onActivity!(event, contextOf(extension))),
  })
  const callExtensions = (hook: ExtensionHook, run: (extension: Extension, context: ExtensionContext) => unknown) => {
    if (quitting) return
    for (const extension of watchersOf(hook)) callExtension(extension, () => run(extension, contextOf(extension)))
  }

  const { terminalRoots, openTerminalAt, terminalFor, reveal, show } = openFolderAccess({
    garage,
    home,
    machine,
    workFolder: () => settings.workFolder,
    terminal: () => settings.terminal,
    chainOf,
    shownChats,
    ...(options.openTerminal && { openTerminal: options.openTerminal }),
    ...(options.reveal && { reveal: options.reveal }),
  })
  const fileLinks = openFileLinks({
    home,
    machine,
    now,
    chainOf,
    terminalRoots,
    extensionWorkDir: () => join(chosenWorkFolder(), 'home'),
    openTerminalAt,
    show,
    editor: () => ({ choice: settings.editor, command: settings.editorCommand }),
    openWith: () => settings.openWith,
  })

  const seesAll = (chatId: string) => extensionChats.some((chat) => chat.id === chatId && chat.seesAll)
  const spacesSeeEachOther = () => settings.spacesSeeEachOther !== false
  // Whether caller may reach chat, by the rule the core's own reach tools use; both must be chats the user can see.
  const reachable = (callerId: string, chat: Chat) => {
    const caller = chats.get(callerId)
    return !!caller && shown(caller) && shown(chat) && reaches(caller.info, chat.info, seesAll(callerId), spacesSeeEachOther())
  }
  // Messages between spaces and the replies that come back (space-messages.ts).
  const spaceMessages = openSpaceMessages<Chat>({
    on: spacesSeeEachOther,
    chat: (chatId) => {
      const chat = chats.get(chatId)
      return chat && shown(chat) ? chat : undefined
    },
    chats: () => chats.values(),
    enqueue: (chat, message) => enqueue(chat, message),
    deliver: (chat, message) => deliver(chat, message),
    setQueue: (chat, queue) => setQueue(chat, queue),
    replied: (chat) => readReplied(chat.dir),
    setReplied: (chat, replied) => saveReplied(chat.dir, replied),
  })

  const { instructionPartsOf } = openInstructionParts({
    contextItems: (chat) => contextItems(chat),
    // The user's edit of the chat's role prompt (ExtensionChat.prompt), else its instructions.
    roleOf: (chat) => {
      const declared = extensionChatOf(chat)
      if (!declared?.prompt) return declared?.instructions
      try {
        return prompts.textOf(declared.extension, declared.prompt)
      } catch {
        return declared.instructions
      }
    },
    roleOwnerOf: (chat) => extensionChatOf(chat)?.extension.id,
    workerInstructions: (chat) => workerInstructionsFor(chat, workers),
    toolbox: (chat, listing) => toolboxOf(chat, listing),
    detailOf: (chat) => detailOf(chat),
    memoryExtension,
    watchersOf,
    contextOf: (extension) => contextOf(extension),
    extensionError: (extension, error) => extensionError(extension, error),
  })

  const {
    send,
    sendMessage,
    enqueue,
    deliver,
    whyCantStart,
    setQueue,
    editQueued,
    letGo,
    canSteer,
    interrupt,
    respond: respondTurn,
    sshHostAsked,
    answer,
    answeredAlready,
    retry,
    retryFailed,
    continueTurn,
    setWait,
    waitsOf,
    stopSession,
    whenAllStopped,
    requestPermission,
    askQuestions,
    startWaitingWorkers,
    settleAwaiting,
    resumeQueues,
    resumeBlocked,
    previewSections,
  } = openTurns({
    frameOf: (chat, toolId) => toolFrames.take(chat.info.id, toolId),
    onStatus: (chat, status) => keepAwake.set(`chat:${chat.info.id}`, status === 'running' || status === 'stopping'),
    liveRole: modelRoles.live,
    garage,
    home,
    now,
    machine,
    stopGraceMs,
    ...(options.streamSaveMs !== undefined && { streamSaveMs: options.streamSaveMs }),
    isQuitting: () => quitting,
    chats,
    broadcast,
    append,
    detailOf,
    parentOf,
    chainOf,
    familyOf,
    switchesOf,
    checkActive: (chat) => checkActive(chat),
    updateChat: (chat, change, options) => updateChat(chat, change, options),
    removeChats: (family) => removeChats(family),
    extensions,
    isOn,
    contextOf: (extension) => contextOf(extension),
    callExtension,
    callExtensions,
    watchersOf,
    extensionError,
    answerWait: (chat, extensionId, answer) => answerWait(chat, extensionId, answer),
    adapterFor,
    models,
    accounts,
    takesMcp,
    mcpUrl: () => mcpUrl,
    grantMcp: (chatId) => {
      const token = mcp.grant(chatId)
      if (token === undefined) return undefined
      try {
        const dir = sessionKeys.write(token)
        keyDirs.set(token, dir)
        return { token, dir }
      } catch (error) {
        // Without its folder the engine gets the key as before (its environment), rather than no tools.
        console.error('Kothar could not write a session key folder:', error)
        return { token }
      }
    },
    revokeMcp: (token) => {
      mcp.revoke(token)
      const dir = keyDirs.get(token)
      keyDirs.delete(token)
      if (dir) sessionKeys.remove(dir)
    },
    extensionServers,
    workDirOf: (chat) => workDirOf(chat),
    sandboxIn,
    attachmentsDirOf: (chat) => attachmentsDirOf(chat),
    uploads,
    attachmentLimit: () => attachmentLimitOf(settings),
    checkoutOf: (space, folder, workDir, sandboxed, chat) => checkoutOf(space, folder, workDir, sandboxed, chat),
    workerChanges: (chat) => workerChanges(chat),
    settleIdle: (chat) => settleIdle(chat),
    spaceTurnEnded: (chat, error) => spaceMessages.turnEnded(chat, error),
    // Every chat in a space keeps the pictures its replies link in the space's own folder; Home in chats/main.
    keepPictures: (chat, text) =>
      keepPictures(text, { locate: (path) => fileLinks.locate(chat, path), into: join(chainOf(chat)[0]!.dir, PICTURES_DIR), home }),
    copyOf: (space, folder, workDir) =>
      copies.copyOf(space, folder, workDir).finally(() => broadcastContext(space)),
    viewOf,
    instructionPartsOf,
    turnSent: (chat, input) => turnSent(chat, input),
    activity,
    workerLimit: () => workers.limit(),
    engineToolsFor: (chat, engine) => engineTools.sessionFor(engine, providedFor()),
    toolsListed: (engine, names) => engineTools.record(engine, names),
    usage: (chat, usage, engine, turn) => recordUsage(chat, usage, { engine, source: 'turn', turn }),
    limits: (engine, account, windows) => accounts.recordLimits(engine, account, windows, now().toISOString()),
    signedOut: (engine, account) => accounts.markExpired(engine, account),
    offline: connectivity.osOffline,
    reached: (ok) => (ok ? connectivity.success() : connectivity.networkError()),
    modesTaken: (chat) => {
      if (shown(chat)) broadcast(extensionsOf(chat))
    },
    turnChanges,
    turnFiles,
  })

  const { hostFor, contextOf, forgetHost, stopSpawned, toolsOf, dropProvided, runTool } = openExtensionHosts<Chat>({
    garage,
    home,
    now,
    machine,
    chatOwnFiles: CHAT_OWN_FILES,
    isQuitting: () => quitting,
    extensions,
    extensionFor,
    isOn,
    valuesOf: extensionValues,
    usesOf: (extension) => community.get(extension.id)?.manifest.uses,
    extensionError,
    processesChanged: (from, spaceId) =>
      callExtensions('onProcessesChanged', (other, context) =>
        other === from ? undefined : other.onProcessesChanged!(spaceId, context),
      ),
    refresh: (extension, chatId) => refreshExtension(extension, chatId),
    tokensShown: () => settings.showTokens === true,
    chat: (chatId) => chats.get(chatId),
    chatFor,
    shown,
    shownChats,
    allChats: () => [...chats.values(), ...awayChats()],
    detailOf,
    spaceOf,
    reachable,
    createChat: (spec) => createChat(spec),
    createChild: (parentId, spec) => createChild(parentId, spec),
    enqueue: (chat, message) => enqueue(chat, message),
    interrupt: (chat) => interrupt(chat, false),
    // As the buttons under a subagent's report (protocol.ts's worker.review): no card, since the user clicked.
    reviewSubagent: (chat, subagentId, action) => {
      const space = chainOf(chat)[0]!
      checkActive(space)
      return reviewWorker(space, subagentId, action)
    },
    retry,
    continueTurn,
    append,
    changed: (chat, item) => turnChanges.report(chat, item),
    setWait,
    checkWait: (wait) => checkWait(wait),
    spaceValuesOf,
    setSpaceValue,
    updateChat: (chat, change) => updateChat(chat, change),
    commandPlaceOf: (chat) => commandPlaceOf(chat),
    requestPermission: (chat, request, changes) => requestPermission(chat, request, changes),
    askUser: (chat, questions) => askQuestions(chat, questions),
    addContextFile: (chat, path) => addContext(chat, 'files', path),
    addInstruction: (text) => addInstruction(text),
    globalInstructions: () => globalInstructions().text,
    accounts,
    skipEngine,
    engineName: engineLabel,
    run: () => runFor(),
    complete: completeFor,
    whenOnline: () => connectivity.whenOnline(),
    usage: chatUsage,
    activity,
    promptText: prompts.textOf,
    broadcast,
    terminalRoots,
    openTerminalAt,
    reveal,
    openFile: (chat, path, line) => fileLinks.openFile(chat, path, line),
    realOr,
  })

  // Extension panels and commands: which a chat gets, and the views of panels the UI has asked for.
  const { extensionsOf, panelOf, openPanel, openFileIn, panelAction, refreshExtension, answerWait, checkWait, runCommand, runMessageAction, nameMessage, renderDetail, renderNoteView, noteViewAction, flipToggle, forgetChat, panelClosed } =
    openPanels({
      extensions,
      extensionFor,
      isOn,
      contextOf,
      extensionError,
      callExtension,
      settingsViewChanged,
      spaceValuesOf,
      chats,
      chatFor,
      shownChats,
      detailOf,
      broadcast,
      setWait,
      updateChat: (chat, change) => updateChat(chat, change),
    })

  // Which panels each window shows: an extension in a process of its own isn't stopped for idling while one of its
  // panels is on screen.
  const panelHolds = openPanelHolds({ extensionWithId: (id) => extensions.find((extension) => extension.id === id) })

  const { loadAll, awayChats, startupProblems, damagedSpaces, reopenSpace, createChat, createChild, renameChat, archiveChat, moveChat, removeChats, deleteChat } = openChatLifecycle({
    keepUsage,
    spaceCreated: (chat) => upgrades.spaceCreated(chat.dir),
    chats,
    chatsDir,
    home,
    now,
    broadcast,
    extensionChats,
    models,
    liveRole: modelRoles.live,
    checkEngine,
    checkEnabled,
    chatFor,
    parentOf,
    familyOf,
    checkActive: (chat) => checkActive(chat),
    saveChat,
    updateChat: (chat, change) => updateChat(chat, change),
    append,
    shownState,
    detailOf,
    spaceOf,
    viewOf,
    takesMcp,
    callExtensions,
    stopSession,
    forgetChat: (chatId) => {
      keepAwake.set(`chat:${chatId}`, false)
      forgetChat(chatId)
      panelHolds.chatGone(chatId)
    },
    removeWorkDir: (chat) => removeWorkDir(chat),
    queueMessage: (chat, message) => setQueue(chat, [...chat.queue, { id: randomUUID().slice(0, 8), ...message }]),
    spaceGoes: (chat, why) => spaceMessages.unanswered(chat, UNANSWERED[why], chat.queue, why === 'archived'),
    hasGroup: spaceGroups.has,
    ownCheckouts: () => workers.ownCheckouts(),
    newSpacePermissions: () => profiles.forNewSpace(),
  })
  loadAll()
  // A damaged groups.json: the groups spaces still name come back, in sidebar order, for the user to rename.
  spaceGroups.rebuild([...chats.values()].map((c) => c.info))
  // A space Kothar quit on before its reply to another space went back: the reply (or why none comes) is queued now.
  for (const chat of [...chats.values()]) {
    spaceMessages.restarted(chat, (to, message) => setQueue(to, [...to.queue, { id: randomUUID().slice(0, 8), ...message }]))
  }
  const groupActions = openGroupActions({
    groups: spaceGroups,
    chats,
    chatFor,
    updateChat: (chat, change) => updateChat(chat, change),
    moveChat,
  })

  migrateExtensionSettings({ extensions, settings, saveSettings, chats: () => chats.values(), saveChat, settingsErrors, extensionError })
  // An always-on extension's switch from when it had one (Home, Skills, Plan, Usage limits… could be turned off) is
  // dropped once its settings have migrated (a migration may read it, as Usage limits does), so Settings never holds
  // an "off" that does nothing. Its other settings and data stay. switchedOn ignores it until then.
  const switchless = extensions.filter((e) => e.alwaysOn && !community.has(e.id) && settings.extensions?.[e.id]?.enabled !== undefined)
  for (const { id } of switchless) {
    const { enabled: _, ...rest } = settings.extensions![id]!
    settings.extensions = { ...settings.extensions, [id]: rest }
  }
  if (switchless.length) saveSettings()

  const updateChat = (chat: Chat, change: Partial<ChatInfo>, options?: { later?: boolean }) => {
    const merged = Object.entries({ ...chat.info, ...change }).filter(([, value]) => value !== undefined)
    chat.info = Object.fromEntries(merged) as ChatInfo
    saveChat(chat, options)
    broadcast({ type: 'chat.updated', chat: withRun(chat) })
  }
  // A chat on an engine Kothar no longer offers moves to the one that replaces it, with one quiet note.
  for (const chat of chats.values()) {
    retireChat(chat, new Set(adapters.map((a) => a.id)), {
      update: (change) => updateChat(chat, change),
      append: (entry) => append(chat, entry),
      at: now().toISOString(),
    })
  }

  const profiles = openProfiles({
    settings,
    saveSettings,
    settingsChanged: () => broadcast({ type: 'workFolder.updated', workFolder: workFolder() }),
    chats: () => chats.values(),
    updateChat: (chat, change) => updateChat(chat as Chat, change),
  })

  const { setExtensionEnabled, setCommunityExtensions, marketplaceOn, setMarketplace, restartState, communityChanged, uninstallExtension, approvalOf, swapsDone } =
    openExtensionSwitches({
      garage,
      now,
      settings,
      saveSettings,
      broadcast,
      extensions,
      community,
      imported,
      reinstalled,
      approvals: savedApprovals,
      canRestart: options.restart !== undefined,
      communityOn,
      ownSwitch,
      isOn,
      extensionInfo,
      saveExtension,
      checkSetup,
      startExtension,
      stopExtension,
      stopSpawned,
      forgetHost,
      marketplace,
      chats,
      familyOf,
      shownChats,
      shownState,
      setWait,
      extensionsOf,
      needs: neededBy,
      callExtension,
      contextOf,
      swapLive: extensionsOverRpc(),
      // A swapped-in extension's new connection hears whether a window shows its panels.
      refreshExtension: (extension) => {
        panelHolds.sync(extension)
        refreshExtension(extension)
      },
    })

  const setModel = (chat: Chat, engine?: string, model?: string, thinking?: string) => {
    if (chat.status !== 'idle') throw new Error('Wait for the turn to end before changing the model')
    if (model !== undefined) {
      checkEngine(engine ?? chat.info.engine)
      checkEnabled(engine ?? chat.info.engine)
    }
    updateChat(chat, models.choose(chat.info, engine, model, thinking))
  }

  // Approves or denies a request; with trust, first adds the SSH server its card offered (sshHostAsked) to Allowed SSH
  // hosts: the space's own list ("This space") or Settings' ("All spaces"). The lists add up (sshHostsOf), so nothing
  // else needs it. A worker's card writes to its space.
  const respond = (chat: Chat, requestId: string, allow: boolean, trust?: unknown) => {
    if (trust !== undefined) {
      if (trust !== 'space' && trust !== 'global') throw new Error('Always allow takes "space" or "global"')
      if (!allow) throw new Error('Always allow approves the request')
      const host = sshHostAsked(chat, requestId)
      if (!host) throw new Error('This request has no SSH host to always allow')
      const add = (list: SshHost[]) => checkSshHosts(list.some((e) => e.host === host.host && e.key === host.key) ? list : [...list, host])
      if (trust === 'global') setSshHostsDefault(add(settings.sshHosts ?? []))
      else {
        const space = chainOf(chat)[0]!
        updateChat(space, { sshHosts: add(space.info.sshHosts ?? []) })
      }
    }
    respondTurn(chat, requestId, allow)
  }

  const checkActive = (chat: Chat) => {
    if (chat.info.archived) throw new Error('This chat is archived. Unarchive it first.')
  }

  const copies = openFolderCopies<Chat>({ now })
  const {
    contextItems,
    addContext,
    removeContext,
    setFolderMode,
    setChatGitMode,
    copyChanges,
    copyBack,
    broadcastContext,
    addInstruction,
    linkInstructions,
    unlinkInstructions,
    writeInstructions,
    appendInstructions,
    globalInstructions,
  } = openContext({
    garage,
    home,
    settings,
    saveSettings,
    broadcast,
    chainOf,
    familyOf,
    checkActive,
    updateChat,
    extensionsOf,
    copies,
  })


  const attachmentsDirOf = (chat: Chat) => join(chat.dir, 'attachments')

  // A space keeps the folder it got first, so changing the setting moves only new spaces.
  const workDirOf = (chat: Chat) => {
    const space = chainOf(chat)[0]!
    if (space.info.extension) return join(chosenWorkFolder(), 'home')
    if (!space.info.workDir) updateChat(space, { workDir: join(chosenWorkFolder(), space.info.id) })
    return space.info.workDir!
  }

  // /usage typed on its own (usage-command.ts), on any engine: only from the user's own send, never an extension's.
  const usageCommand = openUsageCommand({
    machine,
    adapterFor,
    engineOf: (chat) => models.runOf(chat.info)?.engine ?? chat.info.engine,
    accounts,
    workDirOf: (chat) => workDirOf(chat),
    usedIn: (chat) => ({ ...usageOf(chat).own }),
    append: (chat, entry) => append(chat, entry),
    broadcast: (message) => broadcast(message),
    checkActive: (chat) => checkActive(chat),
    now,
  })

  const { checkoutOf: spaceCheckoutOf, gitAccess, removeWorkDir: removeSpaceWorkDir } = openCheckouts<Chat>({
    machine,
    saveWorktrees: (space, worktrees) => updateChat(space, { worktrees }),
  })

  // Subagent review (subagent-review.ts): subagents' own checkouts, and the review of their changes once they're gone.
  const { checkoutOf, removeWorkDir, workerChanges, reviewWorker, reviewWorkerFor, settleIdle, settleLeftovers, recountWaiting } = openSubagentReview({
    machine,
    now,
    chats,
    current: (chat) => chats.get(chat.info.id) === chat,
    chainOf,
    gitMode: () => settings.gitMode,
    updateChat,
    append,
    broadcast,
    requestPermission,
    spaceCheckoutOf,
    gitAccess,
    removeSpaceWorkDir,
  })

  // Subagents whose branches were still `working` when Kothar last stopped (loadAll has run) are settled; those waiting
  // for review are counted again once the migration below has started (recountWaiting).
  settleLeftovers()

  // An older install moves to In the folder once, a space whose old checkout still holds work staying on it
  // (git-mode-migration.ts).
  migrateToInPlace({
    settings,
    save: saveSettings,
    spaces: [...chats.values()].filter((chat) => chat.info.parentId === undefined && !chat.info.extension),
    updateChat: (space, change) => updateChat(space, change),
    machine,
    changed: () => broadcast({ type: 'workFolder.updated', workFolder: workFolder() }),
  })?.catch((error) => console.error("Kothar couldn't move older spaces to editing in place:", error))

  recountWaiting()

  // Where a command an extension starts for a chat runs, and its sandbox: the chat's own, over the space's work folder
  // and the checkouts it has now. Nothing is checked out for it.
  const commandPlaceOf = async (chat: Chat) => {
    const editAnywhere = editsAnywhere(...switchesOf(chat))
    if (!machine.canSandbox && !editAnywhere && UNSANDBOXED_NEEDS_EDIT_ANYWHERE) {
      throw new Error(COMMAND_SANDBOX_REFUSAL)
    }
    const workDir = workDirOf(chat)
    mkdirSync(workDir, { recursive: true })
    const sandbox = editAnywhere ? undefined : sandboxIn(workDir)
    if (!sandbox) return { workDir }
    const space = chainOf(chat)[0]!
    const worktrees = Object.entries(space.info.worktrees ?? {})
    const access = await Promise.all(
      worktrees
        .filter(([folder, { path }]) => checkedOut(space, folder) && existsSync(folder) && existsSync(path))
        .map(([folder]) => gitAccess(folder, workDir).catch(() => ({ writable: [], readOnly: [] }))),
    )
    const folders = placeAccess(placesOf(contextItems(chat)), home, garage)
    const readOnly = [...access.flatMap((a) => a.readOnly), ...folders.readOnly]
    const jail = {
      ...sandbox,
      writable: [...sandbox.writable, ...access.flatMap((a) => a.writable), ...folders.writable],
      ...(readOnly.length && { readOnly }),
    }
    return { workDir, sandbox: jail }
  }

  const toolFrames = openToolFrames({
    chatFor: (chatId) => chats.get(chatId),
    summaryOf: (chat) => summaryOf(chat.info),
    toolOf: (chat, extensionId, name) => {
      const extension = extensions.find((e) => e.id === extensionId)
      if (!extension || !isOn(extension)) return undefined
      const tool = toolsOf(extension, chat).find((t) => t.name === name)
      return tool && { tool, extension: extension.id, values: extensionValues(extension), host: hostFor(extension) }
    },
    extensionOf: (id) => extensions.find((e) => e.id === id),
    error: (extension, error) => (extension ? extensionError(extension, error) : console.error('Kothar could not show a tool page:', error)),
  })

  const mcp = openKotharMcp({
    // Extensions in processes of their own answer later: ask them once for this chat's tools, then wait (up to
    // SESSION_HOOK_TIMEOUT_MS) only for what had no answer yet. Nothing to wait for with KOTHAR_EXTENSION_RPC off.
    extensionsReady: async (_chatId, ask) => {
      const behind = extensions.filter((extension) => isOn(extension) && connectionOf(extension))
      if (!behind.length) return
      ask()
      await Promise.all(behind.map((extension) => whenAnswered(extension, undefined, true)))
    },
    frameMade: (chatId, call, input, result) => toolFrames.made(chatId, call, input, result),
    chats: () => shownChats().map(state),
    seesAll,
    spacesSeeEachOther,
    message: (fromId, toId, text) => spaceMessages.message(chatFor(fromId), chatFor(toId), text),
    createChild,
    send: (chatId, text) => send(chatFor(chatId), text),
    deliver: (chatId, text) => {
      const chat = chatFor(chatId)
      const idle = chat.status === 'idle'
      // Steered only while the turn runs; while it waits for an approval or is stopping, it's queued.
      const steers = chat.status === 'running' && canSteer(chat)
      sendMessage(chat, text, undefined, steers)
      return idle ? 'sent' : steers ? 'steered' : 'queued'
    },
    stop: (chatId) => interrupt(chatFor(chatId), false),
    clearIdle: (chatId) => {
      interrupt(chatFor(chatId), false)
      return !chats.has(chatId)
    },
    roles: () => modelRoles.for(isOn),
    subagentModels: () => (workers.pickModels() ? subagentModels(engineInfos()) : undefined),
    forget: (chatId, ids) => forget(chatFor(chatId), ids),
    ask: (chatId, questions) => askQuestions(chatFor(chatId), questions),
    asksItself: (chatId) => {
      const chat = chats.get(chatId)
      return !!chat && engineTools.asksItself(chat.info.engine, providedFor())
    },
    reviewWorker: (chatId, workerId, action) => reviewWorkerFor(chatFor(chatId), workerId, action),
    workers: (chatId: string) => {
      const chat = chats.get(chatId)
      return { enabled: !!chat && agentStartsWorkers(chat, workers), limit: workers.limit() }
    },
    extensionTools: (chatId: string, listing?: boolean) =>
      extensions
        .filter(isOn)
        .flatMap((extension) =>
          toolsOf(extension, chatFor(chatId), listing === true).map((tool) => ({
            tool: runTool(extension, chatId, prompts.toolAsSent(extension, tool)),
            values: extensionValues(extension),
            host: hostFor(extension),
            extension: extension.id,
          })),
        ),
  })

  // "What you can use" (core-prompts.ts): the tools the chat's session is offered over Kothar's MCP server, grouped by
  // Kothar's own and each extension's, after the nudge to use them. Some engines (Claude Code) show an agent only the
  // tools' names until it looks one up, so a community extension's line says what it is for (its description's first
  // sentence). Kothar's own need no such line: their names say it, and those with rules send instructions of their own.
  const toolboxOf = (chat: Chat, listing = false) => {
    const offered: { name: string; extension?: string }[] = mcp.toolsFor(chat.info.id, { listing })
    const own = offered.filter((tool) => !tool.extension).map((tool) => tool.name)
    const groups: ToolboxGroup[] = []
    const starts = own.includes('spawn_subagent')
    if (starts) groups.push({ name: 'Subagents', about: '', tools: ['spawn_subagent', ...['review_subagent', 'stop_chat'].filter((name) => own.includes(name))] })
    const reach = ['list_chats', 'read_chat', 'send_message', ...(starts ? [] : ['stop_chat'])].filter((name) => own.includes(name))
    if (reach.length) groups.push({ name: 'Chats', about: 'read and message the chats this one can reach.', tools: reach })
    for (const extension of extensions) {
      const tools = offered.filter((tool) => tool.extension === extension.id).map((tool) => tool.name)
      if (tools.length) groups.push({ name: extension.name, about: community.has(extension.id) ? firstSentence(extension.description) : '', tools })
    }
    return groups.length ? toolboxText(corePrompts.textOf('combine'), groups) : undefined
  }

  // What a turn's session was sent, labelled (sent.ts), for each extension that watches (onTurnSent). Built only when
  // one does, so a turn costs nothing extra otherwise.
  const turnSent = (chat: Chat, input: SentInput) => {
    if (chats.get(chat.info.id) !== chat) return
    const watchers = watchersOf('onTurnSent')
    if (!watchers.length) return
    let sent: SentTurn
    try {
      sent = sentTurnOf(summaryOf(chat.info), now().toISOString(), randomUUID(), input, {
        extension: (id) => extensions.find((extension) => extension.id === id),
        promptsOf: prompts.infoOf,
        engineName: engineLabel,
        memoryOf: () => memoryExtension()?.id,
        toolsOf: (chatId) => mcp.toolsFor(chatId),
      })
    } catch (error) {
      console.error('Kothar could not label what a turn was sent:', error)
      return
    }
    for (const extension of watchers) callExtension(extension, () => extension.onTurnSent!(sent, contextOf(extension)))
  }

  const { deleteMessage, editMessage, undoMessage, forget } = openMessageEdits({
    broadcast,
    shownLog: (chat) => pageOf(chat.entries),
    attachmentsDirOf,
    stageUpload: uploads.stage,
    removed: (chat, removed) => {
      const detail = detailOf(chat)
      callExtensions('onMessagesRemoved', (extension, context) => extension.onMessagesRemoved!({ chat: detail, ...removed }, context))
    },
    enqueue,
    checkActive,
    whyCantStart,
    askUser: (chat, request, requestId) => requestPermission(chat, request, true, { userOnly: true, requestId }),
    note: (chat, text) => append(chat, { at: now().toISOString(), type: 'extension.note', text }),
  })

  // Settings → Tools and context (tool-cost.ts): what a chat's sessions get before its first message, with ≈tokens.
  // Without a chat: the space with the newest activity, else Home. Lists tools without starting anything for them.
  const toolCost = (chatId?: string): ToolCost => {
    const spaces = shownChats().filter((c) => !c.info.parentId && !c.info.worker && !c.info.archived && !extensionChatOf(c))
    const newest = spaces.sort((a, b) => (b.info.doneAt ?? b.info.createdAt).localeCompare(a.info.doneAt ?? a.info.createdAt))[0]
    const chat = (chatId === undefined ? undefined : chats.get(chatId)) ?? newest ?? shownChats().find((c) => !!extensionChatOf(c))
    const nameOf = (id: string) => extensions.find((e) => e.id === id)?.name ?? id
    const declaredOf = (extension: Extension) =>
      (chat && isOn(extension) ? toolsOf(extension, chat, true) : (extension.tools ?? [])).map((tool) => ({
        name: tool.name,
        description: tool.description,
        schema: tool.inputSchema,
      }))
    const declared = extensions.map((extension) => ({ id: extension.id, tools: declaredOf(extension) }))
    if (!chat) return toolCostOf({ instructions: [], tools: [], pending: {}, extensionName: nameOf, declared })
    const engine = chat.info.engine
    const pending: Record<string, string[]> = {}
    for (const extension of extensions) {
      if (!extension.toolsPending || !isOn(extension) || !takesMcp(engine)) continue
      try {
        const names = extension.toolsPending(summaryOf(chat.info), contextOf(extension))
        if (Array.isArray(names) && names.length) pending[extension.id] = names.map(String)
      } catch (error) {
        extensionError(extension, error)
      }
    }
    const { tools: engineOn, noTools } = engineTools.sessionFor(engine, providedFor())
    return toolCostOf({
      chat: { id: chat.info.id, name: chat.info.name, engine, engineName: engineLabel(engine) },
      instructions: previewSections(chat),
      tools: takesMcp(engine) ? mcp.toolsFor(chat.info.id, { listing: true }) : [],
      pending,
      ...(engineOn && !noTools && { engineTools: engineOn.on }),
      extensionName: nameOf,
      declared,
    })
  }

  // Import projects: where the engines worked lately, offered as new spaces, and what the engines and the apps extensions
  // know (Extension.findSetup) have set up.
  const importProjects = openImportProjects({
    adapters: () => adapters,
    machine,
    home,
    kothar: () => [garage, settings.workFolder],
    spaceFolders: () => [...chats.values()].filter((c) => !c.info.parentId && !c.info.worker).flatMap((c) => c.info.folders),
    found: () => watchersOf('findSetup').map((extension) => () => extension.findSetup!(contextOf(extension))),
  })

  // Import from your setup: the picks applied in one go (import-setup.ts).
  const contextChangedEverywhere = () => [...chats.values()].filter((c) => !c.info.parentId && shown(c)).forEach((c) => broadcastContext(c))
  const importSetup = openImportSetup({
    createChat,
    linkInstructions,
    appendInstructions,
    importers: () =>
      watchersOf('importSetup').map((extension) => ({ name: extension.name, run: (picked) => extension.importSetup!(picked, contextOf(extension)) })),
    contextChanged: contextChangedEverywhere,
    projectCommands: async (folders) => {
      const found = await Promise.all(adapters.map((adapter) => adapter.commandsIn?.(machine, folders).catch(() => []) ?? []))
      return found.flat()
    },
  })

  const handle = openProtocol({
    broadcast,
    reportOnline: connectivity.report,
    changesPatch: (chat, key, diff, name) => turnFiles.patch(chat, key, diff, name),
    // Instruction files already linked aren't offered again.
    scanSetup: async () => {
      const found = await importProjects.scan()
      const linked = settings.linkedInstructions ?? []
      return { ...found, setup: { ...found.setup, instructions: found.setup.instructions.filter((f) => !linked.includes(f.path)) } }
    },
    importSetup: importSetup.apply,
    parseCarryover: (text) => parseCarryover(text, { home }),
    unlinkInstructions: (path) => {
      unlinkInstructions(path)
      contextChangedEverywhere()
    },
    toolCost,
    now,
    isQuitting: () => quitting,
    restart: options.restart,
    chatFor,
    shownChats,
    createChat,
    renameChat,
    reopenSpace,
    // Unarchived, a chat runs what waited in its queue meanwhile, such as another space's reply (space-messages.ts).
    archiveChat: (chat, archived) => {
      archiveChat(chat, archived)
      if (!archived && !quitting) resumeQueues()
    },
    moveChat,
    groups: spaceGroups,
    groupActions,
    // A finished subagent kept only for the one deleted goes with nothing left to wait on (turn.ts settleAwaiting).
    deleteChat: (chat) => {
      const parent = parentOf(chat)
      deleteChat(chat)
      if (parent) settleAwaiting(parent)
    },
    updateChat,
    checkActive,
    setModel,
    sendMessage: (chat, text, uploads, steering) => {
      if (!usageCommand.run(chat, text, uploads)) sendMessage(chat, text, uploads, steering, true)
    },
    uploadStaged: (id) => uploads.sizeOf(id) !== undefined,
    retryFailed,
    deleteMessage,
    editMessage,
    editQueued,
    undoMessage,
    // Only Remove on a queued message (protocol.ts chat.unqueue): one from another space tells its sender no answer comes.
    setQueue: (chat, queue) => {
      const removed = chat.queue.filter((q) => !queue.includes(q))
      setQueue(chat, queue)
      spaceMessages.unanswered(chat, UNANSWERED.removed, removed)
      // Removing a message open to edit lets the rest of the queue go (turn-queue.ts editQueued).
      if (removed.some((q) => q.editing)) letGo(chat)
    },
    interrupt,
    respond,
    answer,
    answeredAlready,
    contextItems,
    addContext,
    removeContext,
    setFolderMode,
    setChatGitMode,
    copyChanges,
    copyBack,
    reviewWorker,
    writeInstructions,
    setEngineEnabled,
    detectEngines,
    acpAgents,
    setWorkFolder,
    setPermissionDefault,
    setSshHostsDefault,
    profiles,
    setTerminal,
    setGitMode,
    dismissGitModeNotice,
    dismissMovedOut,
    setMemory,
    workers,
    engineTools,
    corePrompts,
    models,
    followModels,
    accounts,
    extensionFor,
    extensionsOf,
    openPanel,
    panelShown: (client, chatId, extensionId, panelId, place, shown) => {
      if (shown) return panelHolds.shown(client, chatId, extensionId, panelId, place)
      panelHolds.closed(client, chatId, extensionId, panelId, place)
      if (!panelHolds.showing(chatId, extensionId, panelId)) panelClosed(chatId, extensionId, panelId)
    },
    settingsViewShown: (client, extensionId, place, shown) =>
      shown ? panelHolds.settingsShown(client, extensionId, place) : panelHolds.settingsClosed(client, extensionId, place),
    openFileIn,
    panelOf,
    panelAction,
    setSpaceValue,
    runCommand,
    runMessageAction,
    nameMessage,
    renderDetail,
    toolFrames,
    renderNoteView,
    noteViewAction,
    flipToggle,
    answerWait,
    // Settings → Engines → Tools shows which extension stands in for a tool, so it hears the switch too.
    setExtensionEnabled: (extension, enabled) => {
      setExtensionEnabled(extension, enabled)
      if (extension.replaces?.length) engineTools.changed()
    },
    setExtensionValue,
    setPrompt: prompts.set,
    install,
    cancelInstall,
    upgrade: (extension, action) => void upgrades.act(extension, action),
    settingsViewChanged,
    settingsViewAction,
    marketView,
    marketAction,
    marketUninstall,
    marketListedChanged: () => extensions.filter((extension) => extension.marketplace).forEach(settingsViewChanged),
    setCommunityExtensions,
    marketplaceOn,
    debugMode: () => settings.debugMode === true,
    scrollDebug: openScrollDebug({ chatsDir, has: (id) => chats.has(id), debugMode: () => settings.debugMode === true }),
    // Turning the switch on or off changes what Skills and Tools list (the catalog's entries or none), so they list again.
    setMarketplace: (enabled) => {
      setMarketplace(enabled)
      for (const extension of extensions) if (extension.marketplace) settingsViewChanged(extension)
    },
    marketplace,
    builtInIds,
    communityChanged,
    marketChanged,
    uninstallExtension,
    reveal,
    terminalFor,
    fileLinks,
    setEditor,
    setOpenWith,
    chooseOpenWith,
    addOpenWithType,
    renameOpenWithType,
    removeOpenWithType,
    setAttachmentLimit,
    setShowTokens,
    setDebugMode,
    setSpacesSeeEachOther: (on) => {
      const was = spacesSeeEachOther()
      setSpacesSeeEachOther(on)
      if (was && !spacesSeeEachOther()) spaceMessages.turnedOff()
    },
    noteSetup,
  })

  for (const extension of extensions.filter(isOn)) void checkSetup(extension)

  return {
    engines: engineInfos,
    async refreshEngines() {
      await detectEngines()
      enginesDetected = true
      startExtensions()
      letGoOfAwayHolds()
    },
    setEngineEnabled,
    // Keeps the computer from idle-sleeping while a phone uses it (server.ts, phone-presence.ts), by the socket's key.
    holdAwakeForPhone: (key: string, on: boolean) => keepAwake.set(`phone:${key}`, on),
    instructions: globalInstructions,
    extensions: (): ExtensionInfo[] => [
      ...extensions.map(extensionInfo),
      ...brokenExtensions.map(({ id, loadError }) => ({
        id,
        name: id,
        description: '',
        enabled: false,
        settings: [],
        values: {},
        loadError,
      })),
    ],
    modelLists: models.lists,
    groups: spaceGroups.list,
    memory: () => settings.memory ?? {},
    workers: workers.info,
    engineTools: engineTools.info,
    corePrompts: corePrompts.info,
    chats: () => shownChats().map(shownState),
    workFolder,
    setWorkFolder,
    themes: marketplace.themes,
    installed: marketplace.installed,
    communityExtensions: communityOn,
    marketplace: marketplaceOn,
    restart: restartState,
    /** Resolves once community extensions starting without a restart (KOTHAR_EXTENSION_RPC=1) have loaded. */
    extensionSwapsDone: swapsDone,
    accounts: accounts.list,
    refreshAccounts: accounts.refresh,
    onMessage: (listener: (message: CoreMessage) => void) => listeners.push(listener),
    /**
     * A file the window streams ahead of its message (server.ts POST /uploads), refused (UploadTooBig) past the
     * largest attachment in Settings; declaredSize: its Content-Length, so an oversized one is refused before it streams.
     */
    receiveUpload: (body: Readable, declaredSize?: number) => uploads.receive(body, attachmentLimitOf(settings), declaredSize),
    /** A streamed file the window no longer means to send. */
    dropUpload: uploads.drop,
    attachment(chatId: string, file: string) {
      const chat = chats.get(chatId)
      if (!chat) return undefined
      // Only a file this chat sent (or has queued), and only from its attachments folder as it is now, so a moved main
      // folder still shows its pictures (attachment-paths.ts).
      if (!isAttachmentName(file)) return undefined
      const dir = attachmentsDirOf(chat)
      const sent = chat.entries.flatMap((e) => (e.type === 'user.message' ? (e.attachments ?? []) : []))
      const found = [...sent, ...chat.queue.flatMap((q) => q.attachments ?? [])].find((a) => basename(a.path) === file && attachmentHere(dir, a).path === join(dir, file))
      return found && attachmentHere(dir, found)
    },
    // A picture a chat's reply shows inline (file-links.ts image); undefined for an unknown or hidden chat.
    chatImage(chatId: string, path: string) {
      const chat = chats.get(chatId)
      return chat && shown(chat) ? fileLinks.image(chat, path) : undefined
    },
    // A file an extension's file view shows (file-links.ts file, a PDF); undefined for an unknown or hidden chat.
    chatFile(chatId: string, path: string) {
      const chat = chats.get(chatId)
      return chat && shown(chat) ? fileLinks.file(chat, path) : undefined
    },
    // A picture in one of an extension's own folders, for the window to show (extension-files.ts); undefined if it may
    // not be served, or the extension is unknown or off.
    extensionFile(extensionId: string, path: string) {
      const extension = extensions.find((e) => e.id === extensionId)
      if (!extension || !isOn(extension)) return undefined
      const found = extensionPicture(path, {
        storage: extensionStorageDir(garage, extension.id),
        chatDirs: [...chats.values()].map((chat) => chat.dir),
        chatOwnFiles: CHAT_OWN_FILES,
      })
      return 'error' in found ? undefined : found
    },
    // Runs what was queued before Kothar last quit; startCore calls it once the server is up (turn.ts resumeQueues).
    resume: resumeQueues,
    // Whether Kothar can reach the internet, for a window that connects (connectivity.ts).
    connectivity: () => connectivity.state(),
    // What couldn't be loaded at start (a damaged chat), shown to each window that connects until it's fixed.
    startupProblems,
    // Spaces whose files couldn't be read, for the sidebar's "Couldn't open" rows (chat.reopen tries them again).
    damagedSpaces,
    // A window's socket closed: its online report goes with it.
    windowClosed: (client: object) => {
      connectivity.forget(client)
      for (const [chatId, extensionId, panelId] of panelHolds.windowGone(client)) {
        if (!panelHolds.showing(chatId, extensionId, panelId)) panelClosed(chatId, extensionId, panelId)
      }
    },
    serveMcp(url: string) {
      mcpUrl = url
      return mcp.handle
    },
    handle,
    // What extensions keep from agents now (Extension.keepFromAgents), for startCore to keep from every sandbox.
    extensionSecrets: () => extensionSecrets(extensions, garage),
    async close(force = false) {
      quitting = true
      // Before anything is waited on: running turns may take a minute to end, and Kothar may be killed meanwhile.
      landSaves()
      for (const extension of extensions) stopExtension(extension)
      // Extensions in processes of their own end with Kothar, whether or not they have a stop step.
      const extensionProcesses = Promise.all(extensions.map((extension) => connectionOf(extension)?.close()))
      for (const chat of chats.values()) {
        if (chat.status === 'idle') stopSession(chat)
        else interrupt(chat, force)
      }
      connectivity.close()
      try {
        await whenAllStopped()
      } finally {
        keepAwake.close()
      }
      // What was saved since, then one last try at what couldn't be saved; whatever still can't be is lost with this
      // run, as the user was told.
      landSaves()
      for (const chat of chats.values()) saveBehind(chat)
      await extensionProcesses
      await machine.stopAll()
      sessionKeys.close()
      stopStreamErrors()
    },
  }
}
