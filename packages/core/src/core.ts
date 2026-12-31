import { homedir } from 'node:os'
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import type { Readable } from 'node:stream'
import type { ChatDetail, Extension, ExtensionContext, ExtensionTool, SentTurn } from '@kothar/extension-api'
import { randomUUID } from 'node:crypto'
import { openAccounts } from './accounts.ts'
import { retireChat, retireSettings } from './retired-engines.ts'
import { openChatLifecycle } from './chat-lifecycle.ts'
import { openActivity } from './activity.ts'
import { openKotharMcp, summaryOf } from './kothar-mcp.ts'
import { openToolFrames } from './tool-frames.ts'
import { agentStartsWorkers, openWorkers, workerInstructionsFor } from './workers.ts'
import { openEngineTools, type Provided } from './engine-tools.ts'
import type { ToolCapability, ToolCost } from './shared.ts'
import { firstSentence, openCorePrompts, toolboxText, type ToolboxGroup } from './core-prompts.ts'
import { toolCostOf } from './tool-cost.ts'
import { isOffered } from './tool-offered.ts'
import { openInstructionParts, PARENT_VIEW_FILE } from './instruction-parts.ts'
import { windowView } from './memory.ts'
import { lastTurnOf } from './last-turn.ts'
import type { Fetch } from './market-source.ts'
import { openMarketplace } from './marketplace.ts'
import { readApprovals, recordFroze } from './approvals.ts'
import { type CommunityExtension, openLiveLoading } from './community-import.ts'
import { type ExtensionHook, valuesOf } from './extensions.ts'
import { gatherExtensions } from './community-load.ts'
import { checkSshHosts } from './ssh-hosts.ts'
import {
  FROZE_KOTHAR,
  attachmentLimitOf,
  allowsAll,
  editsAnywhere,
  isUnread,
  type SshHost,
  type Adapter,
  type ChatInfo,
  type ChatState,
  type ShownChatInfo,
  type CoreMessage,
  type Machine,
  type MarketKind,
  type MemoryMessage,
  type ExtensionInfo,
} from './shared.ts'
import { followModels as followChatModels, openModels, subagentModels } from './models.ts'
import { openModelRoles } from './model-roles.ts'
import { openProtocol } from './protocol.ts'
import { openStartStop } from './extension-start-stop.ts'
import { noteStarting, stuckExtensions } from './extension-starting.ts'
import { openBusy } from './extension-busy.ts'
import { openSwaps } from './extension-swap.ts'
import { openExtensionSwitches } from './extension-switches.ts'
import { migrateExtensionSettings, openExtensionSettings } from './extension-settings.ts'
import { openUpgrades } from './extension-upgrades.ts'
import { openPrompts } from './prompts.ts'
import { heldQueue } from './put-away.ts'
import { sentTurnOf } from './sent.ts'
import type { SentInput } from './turn.ts'
import { openPanels } from './panels.ts'
import { openPanelHolds } from './panel-holds.ts'
import { openUnsentText } from './unsent-text.ts'
import { openAppSettings } from './settings.ts'
import { openScrollDebug } from './scroll-debug.ts'
import { openProfiles } from './profiles.ts'
import { parseCarryover } from './carryover.ts'
import { openContext } from './context.ts'
import type { Chat } from './chat.ts'
import { pageOf } from './history.ts'
import { reaches } from './reach.ts'
import { openSendConsent } from './send-consent.ts'
import { openSpaceMessages, readReplied, saveReplied, UNANSWERED } from './space-messages.ts'
import { lockGarage } from './garage-lock.ts'
import { leftoverProblem, recordingMachine, stopLeftovers } from './process-records.ts'
import { openOneShotCalls } from './one-shot-calls.ts'
import { openKeepAwake, type KeepAwakeHold } from './keep-awake.ts'
import { openConnectivity } from './connectivity.ts'
import { openFolderAccess, realOr } from './folder-access.ts'
import { openFileLinks } from './file-links.ts'
import { keepPictures, PICTURES_DIR } from './chat-pictures.ts'
import { openCheckouts, SCRATCH_FOLDER } from './checkouts.ts'
import { openSubagentReview } from './subagent-review.ts'
import { openFolderCopies } from './folder-copies.ts'
import { placeAccess, placesOf } from './folder-modes.ts'
import { checkedOut, spaceDetailOf } from './space-detail.ts'
import { migrateToInPlace } from './git-mode-migration.ts'
import { dropMovedOut, MOVED_OUT } from './moved-out.ts'
import { extensionPicture, extensionStorageDir } from './extension-files.ts'
import { isReplaced, ReplacedCopyError } from './extension-copy.ts'
import { openExtensionHosts } from './extension-host.ts'
import { openStartChild } from './start-child.ts'
import { openTurnChanges } from './turn-changes.ts'
import { openTurnFiles } from './turn-files.ts'
import { openChatSaves } from './chat-saves.ts'
import { wroteAtOf } from './wrote-at.ts'
import { openChatTree } from './chat-tree.ts'
import { openEngineStatus } from './engine-status.ts'
import { openEnginesSeen } from './engines-seen.ts'
import { type LogsAhead, readLogsAhead } from './logs-ahead.ts'
import { openExtensionRunning } from './extension-running.ts'
import { openSettings } from './settings-file.ts'
import { landSaves } from './safe-save.ts'
import { TOOL_IMAGES_DIR } from './tool-image-files.ts'
import { QUEUE_FILE } from './queue-store.ts'
import { HELD_FILE } from './held-store.ts'
import { messageOf } from './util.ts'
import { attachmentHere, isAttachmentName } from './attachment-paths.ts'
import { plainFsError, workFolderError } from './fs-errors.ts'
import { openUsageCommand } from './usage-command.ts'
import { COMMAND_SANDBOX_REFUSAL, openTurns, UNSANDBOXED_NEEDS_EDIT_ANYWHERE } from './turn.ts'
import { openUsage, USAGE_FILE, USAGE_KEPT_DIR } from './usage.ts'
import { openMessageEdits } from './message-edits.ts'
import { openHandBacks, owedIds } from './hand-backs.ts'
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
const CHAT_OWN_FILES = ['chat.json', 'log.jsonl', PARENT_VIEW_FILE, QUEUE_FILE, HELD_FILE, STREAMED_FILE, 'attachments', TOOL_IMAGES_DIR, USAGE_FILE, USAGE_KEPT_DIR]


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
    stopLeftovers(garage)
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

/**
 * Takes the garage and reads its chats' logs in small pieces (logs-ahead.ts), for openCore's logs. Kothar holds the
 * garage from here on; release it once openCore, which holds it for itself, is done or won't be called.
 */
export async function holdAndReadLogs(path: string, signal?: AbortSignal) {
  const { garage, release } = holdGarage(path)
  try {
    return { logs: await readLogsAhead(join(garage, 'chats'), signal), release }
  } catch (error) {
    release()
    throw error
  }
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
  // The chats' logs, when the host read them first (holdAndReadLogs).
  logs?: LogsAhead
  adapters: Adapter[]
  defaultEngine: string
  machine: Machine
  // Makes the first space, General, in a main folder with no chats (startCore).
  firstSpace?: boolean
  extensions?: Extension[]
  brokenExtensions?: { id: string; loadError: string }[]
  // Extensions installed in the garage from the marketplace or a folder; see loadCommunityExtensions.
  community?: CommunityExtension[]
  stopGraceMs?: number
  // The longest an extension's onStop is waited for (extension-start-stop.ts); tests pass a short one.
  extensionStopMs?: number
  // The longest a turn's agent waits for extensions still busy in onTurnStarted (turn-start-wait.ts).
  turnStartWaitMs?: number
  // How often a reply's streamed text is saved at most, so a crash keeps it (streamed-text.ts); tests pass a short one.
  streamSaveMs?: number
  // Keeps the computer awake while a chat runs or a model call is out (keep-awake.ts): the desktop app passes Electron's
  // powerSaveBlocker, npm run dev on a Mac caffeinate. Without it, nothing holds. keepAwakeGraceMs is for tests.
  keepAwake?: KeepAwakeHold
  keepAwakeGraceMs?: number
  // After a network error, how long background work and Reconnect wait before their own call tries again
  // (connectivity.ts RETRY_FIRST_MS, doubling); tests pass a shorter one.
  onlineRetryMs?: number
  // How often a community extension's update looks again at whether the running version is still busy (extension-swap.ts).
  extensionCheckMs?: number
  // Told each community extension about to be loaded while Kothar runs, for the host to know its errors (extension-errors.ts).
  watchExtension?: (extension: { id: string; name: string; dir: string }) => void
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
  const { defaultEngine, machine, stopGraceMs = STOP_GRACE_MS, turnStartWaitMs, home = homedir(), now = () => new Date() } = options
  mkdirSync(options.garage, { recursive: true })
  // Context paths are saved resolved, so attachment paths must be too for a pin to match its file.
  const garage = realpathSync(options.garage)
  const uploads = openUploads(garage, now)
  const handBacks = openHandBacks({ stage: uploads.stage, now })
  const keepAwake = openKeepAwake(options.keepAwake, options.keepAwakeGraceMs)
  uploads.sweep()
  // Kept in place: the ACP agents the user adds join and leave it (acp-agents.ts), and every module holds this list.
  const adapters = [...options.adapters]
  const adapterFor = (engine: string) => adapters.find((adapter) => adapter.id === engine)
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
    now: () => now().getTime(),
    builtIn: builtInIds,
    // Until the update runs (kept-version.ts).
    keepsOld: (id) => community.get(id)?.running !== undefined,
  })
  const { settings, save: saveSettings } = openSettings(garage)
  // An extension that left Kothar running again, installed from the Marketplace: its "now in the Marketplace" notice is done with.
  if (MOVED_OUT.filter(({ id }) => community.get(id)?.running !== undefined && dropMovedOut(settings, id)).length) saveSettings()
  // What the user turned on, per community extension (approvals.ts). One whose files aren't those, or that froze the last
  // start, didn't start; its switch goes off, so turning it on again is the user reviewing the new files, or trying again.
  const heldOn = [...community].filter(([id, c]) => (c.held || c.froze) && settings.extensions?.[id]?.enabled === true)
  for (const [id] of heldOn) settings.extensions = { ...settings.extensions, [id]: { ...settings.extensions?.[id], enabled: false } }
  if (heldOn.length) saveSettings()
  // Those the last start never got past, told once (startupNotices). Why they're off is kept before the note of it goes.
  let frozeLastStart = stuckExtensions(garage).filter((id) => community.get(id)?.froze)
  recordFroze(garage, frozeLastStart)
  if (community.size) noteStarting(garage, [])
  const savedApprovals = readApprovals(garage) ?? {}
  const brokenExtensions = options.brokenExtensions ?? []
  // Extensions whose saved settings failed to migrate at load, and why; shown on the extension like a load error.
  const settingsErrors = new Map<string, string>()
  const { extensionById, extensionFor, communityOn, ownSwitch, switchedOn, isOn, isOnById, neededBy } = openExtensionRunning({
    extensions,
    community,
    brokenExtensions,
    settings,
  })
  const extensionValues = (extension: Extension) =>
    valuesOf(extension, settings.extensions?.[extension.id], extension.settings, isOnById)
  const chats = new Map<string, Chat>()
  const { parentOf, chainOf, spaceChatOf, childrenOf, familyOf, switchesOf, engineBusy } = openChatTree({ chats, settings })
  const { engineLabel, checkEnabled, engineInfo, engineInfos, detectEngine, unsure, toAsk, keepSeen, forgetEngine, offersModel } = openEngineStatus({
    adapters,
    adapterFor,
    machine,
    settings,
    acpAgentOf: (engine) => acpAgents.agentOf(engine),
    localModelsOf: (engine) => accounts.localModelsOf(engine),
    broadcast: (message) => broadcast(message),
    seen: openEnginesSeen(garage),
  })
  // The user's ACP agents; detection and chats come in through functions, as they open further down.
  const acpAgents = openAcpAgents({
    settings,
    saveSettings,
    adapters,
    home,
    isBusy: engineBusy,
    async detect(adapter) {
      await detectEngine(adapter)
      enginesAnswered()
    },
    forget(engine) {
      forgetEngine(engine)
      enginesAnswered()
    },
    engineInfos,
    broadcast: (message) => broadcast(message),
  })
  // Every engine detected again and its accounts read again, for Check again (setup, Settings → Engines, the banner over a
  // chat): a sign-in done in a terminal shows in the account, which the window goes by.
  const detectEngines = async () => {
    await Promise.all([accounts.refresh(), ...adapters.map(detectEngine)])
    enginesAnswered()
  }
  // An engine turned on is asked then, as a start leaves out the ones that are off: what it said last shows until it
  // answers. Before the start has asked any (askEngines), it's about to be.
  const setEngineEnabled = (engine: string, enabled: boolean) => {
    const wasOn = settings.engines[engine] === true
    saveEngineEnabled(engine, enabled)
    const adapter = adapterFor(engine)
    if (!enabled || wasOn || !startAsked || !adapter) return
    void Promise.all([accounts.refresh((id) => id === engine), detectEngine(adapter)]).then(enginesAnswered)
  }
  // Model lists and chats turn to what the engines answered, and the next start opens on it. Not once Kothar is quitting:
  // an engine stopped before it could answer would count as not installed.
  const enginesAnswered = () => {
    if (quitting) return
    models.settle()
    followModels()
    keepSeen()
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
    if (message.type === 'chat.entry' || message.type === 'chat.queue' || message.type === 'chat.log') tellWroteAt(message.chatId)
  }
  // The user wrote to a space (or deleted what they last wrote): windows sort it by its new time.
  const tellWroteAt = (chatId: string) => {
    const chat = chats.get(chatId)
    const before = chat?.shownWroteAt
    if (!chat || before === undefined) return
    if (wroteAtOf(chat) === before) return
    broadcast({ type: 'chat.updated', chat: withRun(chat) })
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
      if (!quitting && !askingEngines) resumeQueues()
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
  for (const { id } of extensions) {
    const problem = modelRoles.problemOf(id)
    if (problem) console.error(`Extension ${id}: ${problem}`)
  }
  // Settings that name an engine Kothar no longer offers fall back first (retired-engines.ts).
  if (retireSettings(settings, new Set(adapters.map((a) => a.id)))) saveSettings()
  const models = openModels({ settings, save: saveSettings, engines: engineInfos, defaultEngine, broadcast, roles: modelRoles, now: () => now().getTime() })
  const chatsDir = join(garage, 'chats')
  mkdirSync(chatsDir, { recursive: true })
  const {
    workFolder,
    setWorkFolder,
    setEngineEnabled: saveEngineEnabled,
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
    setupTurnedOn,
    stopSetup,
    setupNotNow,
    setupSeen,
    setupNeeded,
    setExtensionValue,
    spaceValuesOf,
    setSpaceValue,
  } = openExtensionSettings({
    settings,
    saveSettings,
    now,
    broadcast,
    machine,
    community,
    approvalOf: (id) => approvalOf(id),
    updatesLive: (id) => swaps.canUpdate(id),
    settingsErrors,
    modelRoles,
    isOn,
    ownSwitch,
    extensionValues,
    isStarted: (extension) => isStarted(extension),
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
  // While its last turn is unseen, also what that was about, for the Inbox (last-turn.ts).
  const withRun = (chat: Chat): ShownChatInfo => {
    const run = models.runOf(chat.info)
    chat.shownRun = JSON.stringify(run)
    const lastTurn = !chat.info.worker && isUnread(chat.info) ? lastTurnOf(chat.entries, chat.info.doneAt) : undefined
    const space = chat.info.parentId === undefined && !chat.info.extension
    chat.shownWroteAt = space ? wroteAtOf(chat) : undefined
    return { ...chat.info, ...(run && { run }), ...(lastTurn && { lastTurn }), ...(chat.shownWroteAt && { wroteAt: chat.shownWroteAt }) }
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
      ...(owedIds(chat).length && { handedBack: owedIds(chat) }),
      ...(chat.info.worker && { cutOff: chat.cutOff === true }),
      ...(own.turns + own.calls > 0 && { usage: { ...own } }),
      ...(carried.turns + carried.calls > 0 && { workersUsage: { ...carried } }),
    }
  }
  // A chat as the UI's views get it: only the latest page of its log, which the UI pages back through (chat.history).
  const shownState = (chat: Chat): ChatState => {
    const { from, entries } = pageOf(chat.entries)
    return { ...state(chat), entries, ...(from > 0 && { from }) }
  }

  const { append, saveChat, saveBehind, couldntSave, saved, unsaved, stopRetrying } = openChatSaves({ broadcast, chats: () => chats.values() })

  // What each turn changed, for the changes line under its reply (turn-changes.ts).
  const turnFiles = openTurnFiles({ machine })
  const turnChanges = openTurnChanges({ now, append, files: turnFiles })

  const accounts = openAccounts({
    garage,
    adapters,
    machine,
    broadcast,
    isBusy: engineBusy,
    localModelsChanged(engine) {
      broadcast({ type: 'engine.updated', engine: engineInfo(engine) })
      models.settle()
      followModels()
    },
  })
  void accounts.refresh((engine) => toAsk().some((adapter) => adapter.id === engine))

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

  let enginesKnown = false
  // From the start's first question to an engine until all have answered: queues wait (resume).
  let askingEngines = false
  // The start has asked its engines (askEngines).
  let startAsked = false
  // Extensions' one-off upgrades (extension-upgrades.ts): offered in their tab and Settings, run when the user says.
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
  // Extensions' background work (onStart) waits until model calls can run: engines known (now, or from the last start) and
  // a work folder chosen.
  const {
    start: startExtension,
    tryStart: tryStartExtension,
    startAll: startExtensions,
    stop: stopExtension,
    stopAll: stopExtensions,
    isStarted,
  } = openStartStop({
    garage,
    extensions,
    community,
    ready: () => !quitting && enginesKnown && !!settings.workFolder,
    isOn,
    contextOf: (extension) => contextOf(extension),
    extensionError: (extension, error) => extensionError(extension, error),
    upgradesStarted: (extension) => upgrades.started(extension),
    dropProvided: (extension) => dropProvided(extension),
    stopSpawned: (extension) => stopSpawned(extension),
    ...(options.extensionStopMs !== undefined && { stopLimitMs: options.extensionStopMs }),
  })
  // At start: asks the engines that are on, and any whose last answer can't stand for it (engine-status.ts toAsk). known:
  // once every engine is, by its answer now or, for one that was ready or is off, its last one: a window can open and
  // extensions have started. answered: once all that were asked have answered, so what they said may run (resume).
  const askEngines = () => {
    askingEngines = true
    startAsked = true
    const waitFor = unsure()
    const asked = new Map(toAsk().map((adapter) => [adapter, detectEngine(adapter)]))
    const known = Promise.all(waitFor.map((adapter) => asked.get(adapter))).then(() => {
      if (quitting) return
      models.settle()
      followModels()
      enginesKnown = true
      startExtensions()
    })
    const answered = known.then(() => Promise.all(asked.values())).then(() => {
      askingEngines = false
      if (quitting) return
      enginesAnswered()
      letGoOfAwayHolds()
    })
    return { known, answered }
  }
  // A hold kept through a restart (ExtensionWait.keep) whose extension isn't on now, or isn't here, ends as endWait
  // would: a subagent reports with its turn's error, queued messages run. One that's on picks its hold up in onStart.
  const letGoOfAwayHolds = () => {
    for (const chat of chats.values()) {
      if (!chat.held) continue
      for (const extensionId of [...chat.waits.keys()]) {
        const extension = extensionById(extensionId)
        if (!extension || !isOn(extension)) setWait(chat, extensionId, undefined)
      }
    }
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
    const owner = extensionChatOf(spaceChatOf(chat))?.extension
    return !owner || isOn(owner)
  }

  const shownChats = () => [...chats.values()].filter(shown)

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
      keepsContext: !spaceChatOf(chat).info.extension,
      folders: chat.info.folders,
      files: chat.info.files,
      createdAt: chat.info.createdAt,
      ...(chat.info.parentMessages !== undefined && { parentMessages: chat.info.parentMessages }),
    }
  }

  const spaceOf = (chat: Chat) => spaceDetailOf(spaceChatOf(chat).info, settings.gitMode)

  // Background errors that retry on their own show only in Debug mode (debug-notice.ts); every other one shows.
  const notice = openDebugNotices({
    debug: () => settings.debugMode === true,
    show: (message, link) => broadcast({ type: 'error', message, ...(link && { settings: link }) }),
  })
  // A line an engine sent that couldn't be handled (stream-errors.ts): the chat goes on, or its turn ends with an error,
  // so the report itself is a background one.
  const stopStreamErrors = onStreamError((message) => void notice(message, { retrying: true }))
  // One that was replaced or uninstalled has nothing left to say (extension-copy.ts).
  const extensionError = (extension: Extension, error: unknown, options?: { retrying?: boolean }) =>
    void (isReplaced(extension) || error instanceof ReplacedCopyError || notice(`${extension.name}: ${messageOf(error)}`, options))

  // Runs one of an extension's hooks; a throw or a rejection shows as an error and goes no further. Gives back a promise
  // that never rejects when the hook takes its time, nothing when it's done.
  const callExtension = (extension: Extension, run: () => unknown): Promise<unknown> | undefined => {
    try {
      const result = run()
      if (result instanceof Promise) return result.catch((error) => extensionError(extension, error))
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
  const { complete } = openOneShotCalls({
    chats,
    machine,
    now,
    models,
    adapterFor,
    checkEnabled,
    chosenWorkFolder,
    sandboxIn,
    accounts,
    connectivity,
    keepAwake,
    activity,
    recordUsage,
  })
  const callExtensions = (hook: ExtensionHook, run: (extension: Extension, context: ExtensionContext) => unknown) =>
    quitting ? [] : watchersOf(hook).flatMap((extension) => callExtension(extension, () => run(extension, contextOf(extension))) ?? [])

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
    extensionWorkDir: () => join(chosenWorkFolder(), SCRATCH_FOLDER),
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
  // The user's yes to what a chat sends one on Allow all (send-consent.ts).
  const sendConsent = openSendConsent<Chat>({
    // A chat an extension owns is asked about its own subagents too; a space's own are its to message.
    asksFirst: (from, to) => !to.info.worker || seesAll(from.info.id),
    allowsAll: (chat) => allowsAll(...switchesOf(chat)),
    ask: (chat, request, alwaysMessage) => requestPermission(chat, request, true, { userOnly: true, ...(alwaysMessage && { alwaysMessage }) }),
    chats: () => chats.values(),
    save: (chat, mayMessage) => updateChat(chat, { mayMessage }),
  })
  // Messages between spaces and the replies that come back (space-messages.ts).
  const spaceMessages = openSpaceMessages<Chat>({
    open: (senderId) => spacesSeeEachOther() || seesAll(senderId),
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
    needsYes: (sender, space) => sendConsent.missing(sender, space),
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
    whyCantSend,
    setQueue,
    editQueued,
    letGo,
    canSteer,
    interrupt,
    respond: respondTurn,
    sshHostAsked,
    messageAsked,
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
    onStatus: (chat, status) => {
      keepAwake.set(`chat:${chat.info.id}`, status === 'running' || status === 'stopping')
      if (status === 'stopping') mcp.stopCalls(chat.info.id)
    },
    liveRole: modelRoles.live,
    garage,
    home,
    now,
    machine,
    stopGraceMs,
    ...(turnStartWaitMs !== undefined && { turnStartWaitMs }),
    ...(options.streamSaveMs !== undefined && { streamSaveMs: options.streamSaveMs }),
    isQuitting: () => quitting,
    chats,
    broadcast,
    append,
    saves: { couldntSave, saved },
    detailOf,
    parentOf,
    chainOf,
    familyOf,
    switchesOf,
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
    makeWorkDir: (chat) => makeWorkDir(chat),
    sandboxIn,
    attachmentsDirOf: (chat) => attachmentsDirOf(chat),
    uploads,
    attachmentLimit: () => attachmentLimitOf(settings),
    checkoutOf: (...args) => checkoutOf(...args),
    workerChanges: (chat) => workerChanges(chat),
    settleIdle: (chat) => settleIdle(chat),
    spaceTurnEnded: (chat, error) => spaceMessages.turnEnded(chat, error),
    answersElsewhere: (chat) => spaceMessages.answersElsewhere(chat),
    // Every chat in a space keeps the pictures its replies link in the space's own folder.
    keepPictures: (chat, text) =>
      keepPictures(text, { locate: (path) => fileLinks.locate(chat, path), into: join(spaceChatOf(chat).dir, PICTURES_DIR), home }),
    copyOf: (space, folder, workDir) =>
      copies.copyOf(space, folder, workDir).finally(() => broadcastContext(space)),
    viewOf,
    instructionPartsOf,
    refreshMissing: (chat) => refreshMissing(chat),
    turnSent: (chat, input) => turnSent(chat, input),
    userWrote: (chat) => takeOut(chat),
    activity,
    workerLimit: () => workers.limit(),
    delivers: (chat, queue) => spaceMessages.delivers(chat, queue),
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

  const { hostFor, contextOf, stopSpawned, toolsOf, dropProvided, runTool } = openExtensionHosts<Chat>({
    garage,
    home,
    now,
    machine,
    chatOwnFiles: CHAT_OWN_FILES,
    isQuitting: () => quitting,
    extensions,
    extensionFor,
    isOn,
    betweenVersions: (id) => swaps.betweenVersions(id),
    valuesOf: extensionValues,
    usesOf: (extension) => community.get(extension.id)?.manifest.uses,
    extensionError,
    processesChanged: (from, spaceId) =>
      callExtensions('onProcessesChanged', (other, context) =>
        other === from ? undefined : other.onProcessesChanged!(spaceId, context),
      ),
    refresh: (extension, chatId) => refreshExtension(extension, chatId),
    setupNeeded,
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
    newSpacePermissions: () => profiles.newSpaceWords(),
    createChild: (parentId, spec) => createChild(parentId, spec),
    startChild: (parentId, spec, task) => startChild(parentId, spec, (chatId) => void enqueue(chatFor(chatId), { text: task })),
    enqueue: (chat, message) => enqueue(chat, message),
    interrupt: (chat) => interrupt(chat, false),
    // As the buttons under a subagent's report (protocol.ts's worker.review): no card, since the user clicked.
    reviewSubagent: (chat, subagentId, action) => {
      const space = spaceChatOf(chat)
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
    requestPermission: (chat, request, changes, options) => requestPermission(chat, request, changes, options),
    askUser: (chat, questions) => askQuestions(chat, questions),
    addContextFile: (chat, path) => addContext(chat, 'files', path),
    addInstruction: (text) => addInstruction(text),
    globalInstructions: () => globalInstructions()?.text ?? '',
    accounts,
    skipEngine,
    engineName: engineLabel,
    run: () => runFor(),
    complete,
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
  const { extensionsOf, panelOf, openPanel, openFileIn, panelAction, refreshExtension, answerWait, checkWait, runCommand, runMessageAction, nameMessage, renderDetail, renderNoteView, cardText, noteViewAction, flipToggle, forgetChat, panelClosed } =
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

  // Which panels each window shows: one is drawn again on host.refresh only while some window shows it.
  const panelHolds = openPanelHolds()
  const unsentText = openUnsentText()

  const { loadAll, awayChats, leftOut, startupProblems, damagedSpaces, reopenSpace, makeFirstSpace, createChat, createChild, renameChat, takeOut, nothingWaits, moveChat, removeChats, deleteChat } = openChatLifecycle({
    keepUsage,
    spaceCreated: (chat) => upgrades.spaceCreated(chat.dir),
    chats,
    chatsDir,
    settings,
    ...(options.logs && { logs: options.logs }),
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
    childrenOf,
    familyOf,
    saveChat,
    handBacks,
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
      sendConsent.forget(chatId)
      panelHolds.chatGone(chatId)
    },
    removeWorkDir: (chat) => removeWorkDir(chat),
    queueMessage: (chat, message) => setQueue(chat, heldQueue(chat.info, [...chat.queue, { id: randomUUID().slice(0, 8), ...message }])),
    setQueue: (chat, queue) => setQueue(chat, queue),
    spaceGoes: (chat) => spaceMessages.unanswered(chat, UNANSWERED.deleted, chat.queue),
    ownCheckouts: () => workers.ownCheckouts(),
    newSpacePermissions: () => profiles.forNewSpace(),
  })
  const startChild = openStartChild({ createChild, chat: (chatId) => chats.get(chatId), familyOf, removeChats })
  loadAll()
  // A space Kothar quit on before its reply to another space went back: the reply (or why none comes) is queued now.
  for (const chat of [...chats.values()]) {
    spaceMessages.restarted(chat, (to, message) => setQueue(to, heldQueue(to.info, [...to.queue, { id: randomUUID().slice(0, 8), ...message }])))
  }

  const migrateSettingsOf = (some: readonly Extension[], failed = extensionError) =>
    migrateExtensionSettings({ extensions: some, settings, saveSettings, chats: () => chats.values(), saveChat, settingsErrors, extensionError: failed })
  migrateSettingsOf(extensions)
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

  const liveLoading = openLiveLoading(garage, now)
  // One version's settings moved to another's (Extension.migrateSettings), and how to put back what was saved.
  const moveSettingsOf = (extension: Extension, failed?: typeof extensionError) => {
    const { id } = extension
    const [saved, version, errorBefore] = [settings.extensions?.[id], settings.extensionVersions?.[id], settingsErrors.get(id)]
    const spaces = [...chats.values()].flatMap((chat) => (chat.info.extensionValues?.[id] ? [{ chat, values: chat.info.extensionValues[id] }] : []))
    settingsErrors.delete(id)
    migrateSettingsOf([extension], failed)
    const problem = settingsErrors.get(id)
    return {
      ...(problem !== undefined && { problem }),
      undo() {
        if (errorBefore === undefined) settingsErrors.delete(id)
        else settingsErrors.set(id, errorBefore)
        settings.extensions = { ...settings.extensions, [id]: saved ?? {} }
        const { [id]: _, ...versions } = settings.extensionVersions ?? {}
        settings.extensionVersions = { ...versions, ...(version !== undefined && { [id]: version }) }
        saveSettings()
        for (const { chat, values } of spaces) {
          if (chats.get(chat.info.id) !== chat || chat.info.extensionValues?.[id] === values) continue
          chat.info = { ...chat.info, extensionValues: { ...chat.info.extensionValues, [id]: values } }
          saveChat(chat)
        }
      },
    }
  }
  const swaps = openSwaps({
    garage,
    extensions,
    community,
    imported,
    reinstalled,
    isOn,
    approvalOf: (id) => approvalOf(id),
    isQuitting: () => quitting,
    watch: ({ manifest: { id, name }, dir }) => options.watchExtension?.({ id, name, dir }),
    load: liveLoading.load,
    arrived(extension) {
      moveSettingsOf(extension)
      dismissMovedOut(extension.id)
      extensionArrived(extension)
    },
    busy: openBusy({
      contextOf,
      chatName: (chatId) => chats.get(chatId)?.info.name,
      heldBy: (extensionId) => [...chats.values()].filter((chat) => chat.waits.has(extensionId)).map((chat) => chat.info.name),
      popupOpen: (extensionId) => panelHolds.shownIn(extensionId, 'popup'),
      unsentIn: unsentText.in,
    }),
    isStarted,
    stop: stopExtension,
    tryStart: tryStartExtension,
    // Why one couldn't is said with what came of it.
    moveSettings: (extension) => moveSettingsOf(extension, () => {}),
    placed(extension) {
      modelRoles.readAgain()
      if (extension.replaces?.length) engineTools.changed()
    },
    replaced(extension) {
      extensionReplaced(extension)
      refreshExtension(extension)
    },
    settle: (id) => updateSettled(id),
    goBack: (id, reason) => updateUndone(id, reason),
    tell: (message) => broadcast({ type: 'error', message }),
    ...(options.extensionCheckMs !== undefined && { checkMs: options.extensionCheckMs }),
    changed(id) {
      const extension = extensionById(id)
      if (extension) broadcast({ type: 'extension.updated', extension: extensionInfo(extension) })
      restartChanged()
    },
  })
  const { setExtensionEnabled, setCommunityExtensions, marketplaceOn, setMarketplace, restartState, restartChanged, extensionArrived, extensionReplaced, updateSettled, updateUndone, communityChanged, uninstallExtension, approvalOf } =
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
      needs: neededBy,
      callExtension,
      contextOf,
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
  // else needs it. A worker's card writes to its space. With always, first lets the chat message the space its card
  // named (messageAsked) from now on.
  const respond = (chat: Chat, requestId: string, allow: boolean, trust?: unknown, always?: unknown) => {
    if (always !== undefined) {
      const space = messageAsked(chat, requestId)
      if (always !== true || !allow || !space) throw new Error('This request has nothing to always allow')
      // One deleted while the card waited was forgotten already.
      if (chats.has(space.chatId)) sendConsent.allowAlways(chat, space.chatId)
    }
    if (trust !== undefined) {
      if (trust !== 'space' && trust !== 'global') throw new Error('Always allow takes "space" or "global"')
      if (!allow) throw new Error('Always allow approves the request')
      const host = sshHostAsked(chat, requestId)
      if (!host) throw new Error('This request has no SSH host to always allow')
      const add = (list: SshHost[]) => checkSshHosts(list.some((e) => e.host === host.host && e.key === host.key) ? list : [...list, host])
      if (trust === 'global') setSshHostsDefault(add(settings.sshHosts ?? []))
      else {
        const space = spaceChatOf(chat)
        updateChat(space, { sshHosts: add(space.info.sshHosts ?? []) })
      }
    }
    respondTurn(chat, requestId, allow)
  }

  const copies = openFolderCopies<Chat>({ now, note: (chat, text) => append(chat, { at: now().toISOString(), type: 'extension.note', text }) })
  const {
    contextItems,
    refreshMissing,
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
    updateChat,
    extensionsOf,
    copies,
  })


  const attachmentsDirOf = (chat: Chat) => join(chat.dir, 'attachments')

  // A space keeps the folder it got first, so changing the setting moves only new spaces.
  const workDirOf = (chat: Chat) => {
    const space = spaceChatOf(chat)
    if (space.info.extension) return join(chosenWorkFolder(), SCRATCH_FOLDER)
    if (!space.info.workDir) updateChat(space, { workDir: join(chosenWorkFolder(), space.info.id) })
    return space.info.workDir!
  }
  // The chat's work folder, made if it isn't there yet: what everything that runs in it asks for. One that can't be made
  // throws in plain words; the saved path stays as it is, so it works again once the folder can be made.
  const makeWorkDir = (chat: Chat) => {
    const workDir = workDirOf(chat)
    try {
      mkdirSync(workDir, { recursive: true })
      return workDir
    } catch (error) {
      const { info } = spaceChatOf(chat)
      const follows = info.extension !== undefined
      const why = workFolderError(error, workDir, { whose: follows ? info.name : 'this space', follows, chosen: settings.workFolder, home, exists: existsSync })
      throw why ? new Error(why, { cause: error }) : error
    }
  }

  // /usage typed on its own (usage-command.ts), on any engine: only from the user's own send, never an extension's.
  const usageCommand = openUsageCommand({
    machine,
    adapterFor,
    engineOf: (chat) => models.runOf(chat.info)?.engine ?? chat.info.engine,
    accounts,
    makeWorkDir,
    usedIn: (chat) => ({ ...usageOf(chat).own }),
    append: (chat, entry) => append(chat, entry),
    broadcast: (message) => broadcast(message),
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
    childrenOf,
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
    const workDir = makeWorkDir(chat)
    const sandbox = editAnywhere ? undefined : sandboxIn(workDir)
    if (!sandbox) return { workDir }
    const space = spaceChatOf(chat)
    const worktrees = Object.entries(space.info.worktrees ?? {})
    const access = await Promise.all(
      worktrees
        .filter(([folder, { path }]) => checkedOut(space.info, folder, settings.gitMode) && existsSync(folder) && existsSync(path))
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
      const extension = extensionById(extensionId)
      if (!extension || !isOn(extension)) return undefined
      const tool = toolsOf(extension, chat).find((t) => t.name === name)
      return tool && { tool, extension: extension.id, values: extensionValues(extension), host: hostFor(extension) }
    },
    extensionOf: extensionById,
    error: (extension, error) => (extension ? extensionError(extension, error) : console.error('Kothar could not show a tool page:', error)),
  })

  // A call that reaches a tool as its extension is swapped for an update waits, then goes to the tool as it is now.
  const throughUpdates = (extension: Extension, chatId: string, tool: ExtensionTool): ExtensionTool => {
    if (!community.has(extension.id)) return tool
    return {
      ...tool,
      async run(input, call) {
        await swaps.betweenVersions(extension.id)
        const now = extensionById(extension.id)
        if (!now || now === extension) return tool.run(input, call)
        const found = isOn(now) ? toolsOf(now, chatFor(chatId)).find((other) => other.name === tool.name) : undefined
        if (!found) throw new Error(`${extension.name} was just updated or turned off, and has no "${tool.name}" now`)
        return runTool(now, chatId, found).run(input, { ...call, values: extensionValues(now), host: hostFor(now) })
      },
    }
  }

  const mcp = openKotharMcp({
    frameMade: (chatId, call, input, result) => toolFrames.made(chatId, call, input, result),
    chats: () => shownChats().map(state),
    chat: (chatId, chat = chats.get(chatId)) => (chat && shown(chat) ? state(chat) : undefined),
    seesAll,
    spacesSeeEachOther,
    message: (fromId, toId, text, allowed) => spaceMessages.message(chatFor(fromId), chatFor(toId), text, allowed),
    mayMessage: async (fromId, toId, text) => {
      const [from, to] = [chatFor(fromId), chatFor(toId)]
      // What can't be sent anyway is refused before the user is asked.
      if (!to.info.worker) spaceMessages.checkHops(from, to)
      return sendConsent.ask(from, to, text)
    },
    startChild: (parentId, spec, task) => startChild(parentId, spec, (chatId) => send(chatFor(chatId), task)),
    deliver: (chatId, text) => {
      const chat = chatFor(chatId)
      const idle = chat.status === 'idle'
      // Steered only while the turn runs; while it waits for an approval or is stopping, it's queued.
      const steered = sendMessage(chat, text, undefined, chat.status === 'running')
      return idle ? 'sent' : steered ? 'steered' : 'queued'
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
            tool: {
              ...throughUpdates(extension, chatId, runTool(extension, chatId, prompts.toolAsSent(extension, tool))),
              offered: (caller) => isOffered(extension, tool, caller, extensionError),
            },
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
        extension: extensionById,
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

  const { deleteMessage, editMessage, undoMessage, forget, settled: editsSettled } = openMessageEdits({
    broadcast,
    shownLog: (chat) => pageOf(chat.entries),
    attachmentsDirOf,
    handBacks,
    removed: (chat, removed) => {
      const detail = detailOf(chat)
      callExtensions('onMessagesRemoved', (extension, context) => extension.onMessagesRemoved!({ chat: detail, ...removed }, context))
      // The Inbox may quote what's gone.
      if (isUnread(chat.info)) broadcast({ type: 'chat.updated', chat: withRun(chat) })
    },
    enqueue,
    isQuitting: () => quitting,
    isGone: (chat) => chats.get(chat.info.id) !== chat,
    whyCantStart: whyCantSend,
    askUser: (chat, request, requestId) => requestPermission(chat, request, true, { userOnly: true, requestId }),
    note: (chat, text) => append(chat, { at: now().toISOString(), type: 'extension.note', text }),
  })

  // Settings → Tools and context (tool-cost.ts): what a chat's sessions get before its first message, with ≈tokens.
  // Without a chat: the space with the newest activity. Lists tools without starting anything for them.
  const toolCost = (chatId?: string): ToolCost => {
    const spaces = shownChats().filter((c) => !c.info.parentId && !c.info.worker && !extensionChatOf(c))
    const newest = spaces.sort((a, b) => (b.info.doneAt ?? b.info.createdAt).localeCompare(a.info.doneAt ?? a.info.createdAt))[0]
    const chat = (chatId === undefined ? undefined : chats.get(chatId)) ?? newest ?? shownChats().find((c) => !!extensionChatOf(c))
    const nameOf = (id: string) => extensionById(id)?.name ?? id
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
    projectServers: async (folders) => {
      // Each under its engine's name, as Import lists the engines' other servers.
      const found = await Promise.all(
        adapters.map(async (adapter) => ((await adapter.serversIn?.(machine, folders).catch(() => [])) ?? []).map((s) => ({ ...s, app: s.app ?? adapter.name ?? adapter.id }))),
      )
      return found.flat()
    },
  })

  const handle = openProtocol({
    broadcast,
    reportOnline: connectivity.report,
    unsentText: unsentText.set,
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
    moveChat,
    // A finished subagent kept only for the one deleted goes with nothing left to wait on (turn.ts settleAwaiting).
    deleteChat: (chat) => {
      const parent = parentOf(chat)
      deleteChat(chat)
      if (parent) settleAwaiting(parent)
    },
    updateChat,
    askBeforeMessaging: (chat, to) => sendConsent.askAgain(chat, String(to)),
    setModel,
    sendMessage: (chat, text, uploads, steering, modes, id) => {
      if (!usageCommand.run(chat, text, uploads)) sendMessage(chat, text, uploads, steering, true, modes, id)
    },
    notOpen: (id) => {
      const chat = chats.get(id)
      if (chat) return shown(chat) ? undefined : { name: chat.info.name }
      return leftOut(id)
    },
    uploadStaged: (id) => uploads.sizeOf(id) !== undefined,
    handBacks,
    retryFailed,
    deleteMessage,
    editMessage,
    editQueued,
    undoMessage,
    // Only Remove on a queued message (protocol.ts chat.unqueue): one from another space tells its sender no answer comes.
    setQueue: (chat, queue) => {
      const removed = chat.queue.filter((q) => !queue.includes(q))
      setQueue(chat, queue)
      nothingWaits(chat)
      spaceMessages.unanswered(chat, UNANSWERED.removed, removed)
      // Removing a message open to edit lets the rest of the queue go (turn-queue.ts editQueued).
      if (removed.some((q) => q.editing)) letGo(chat)
    },
    interrupt: (chat, force) => interrupt(chat, force, true, true),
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
    cardText,
    noteViewAction,
    flipToggle,
    answerWait,
    // Settings → Engines → Tools shows which extension stands in for a tool, so it hears the switch too.
    setExtensionEnabled: (extension, enabled, confirmed) => {
      setExtensionEnabled(extension, enabled, confirmed)
      if (extension.replaces?.length) engineTools.changed()
    },
    setExtensionValue,
    setPrompt: prompts.set,
    install,
    cancelInstall,
    setupNotNow,
    setupSeen,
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

  if (options.firstSpace === true) makeFirstSpace()

  for (const extension of extensions.filter(isOn)) void checkSetup(extension)

  return {
    engines: engineInfos,
    askEngines,
    /** askEngines, waiting for every answer. */
    refreshEngines: () => askEngines().answered,
    setEngineEnabled,
    // Keeps the computer from idle-sleeping while a phone uses it (device-sockets.ts, phone-presence.ts), by the socket's key.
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
    /** An extension's error that reached nobody (extension-errors.ts), shown as its other failures are. */
    extensionFailed(id: string, error: unknown) {
      const extension = extensionById(id)
      if (extension) extensionError(extension, error)
    },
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
      const extension = extensionById(extensionId)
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
    // What windows say while a chat can't be saved (chat-saves.ts); undefined when every one is.
    unsaved,
    // Whether Kothar can reach the internet, for a window that connects (connectivity.ts).
    connectivity: () => connectivity.state(),
    // What couldn't be loaded at start (a damaged chat) or checked (an engine left running), shown to each window that
    // connects until it's fixed.
    startupProblems: () => [...startupProblems(), leftoverProblem(garage)].filter((problem) => problem !== undefined),
    // What the user hears once, in the first window that opens in this run: the community extensions the last start never
    // got past, now off. Settings keeps saying why.
    startupNotices() {
      const off = frozeLastStart.map((id) => community.get(id)).filter((entry) => entry?.froze)
      frozeLastStart = []
      const wentBack = [...community.values()].flatMap((entry) => entry.wentBack ?? [])
      for (const entry of community.values()) delete entry.wentBack
      return [...off.map((entry) => `${entry!.manifest.name} is off: ${FROZE_KOTHAR}. Turn it on again in Settings.`), ...wentBack]
    },
    // Spaces whose files couldn't be read, for the sidebar's "Couldn't open" rows (chat.reopen tries them again).
    damagedSpaces,
    // A window's socket closed: its online report goes with it.
    windowClosed: (client: object) => {
      connectivity.forget(client)
      unsentText.windowGone(client)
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
      liveLoading.quitting()
      // Before anything is waited on: running turns may take a minute to end, and Kothar may be killed meanwhile.
      landSaves()
      const extensionsStopped = stopExtensions()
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
      await extensionsStopped
      // A message being deleted from a long chat is gone before Kothar is.
      await editsSettled()
      // What was saved since, then one last try at what couldn't be saved; whatever still can't be is lost with this
      // run, as the user was told.
      landSaves()
      stopRetrying()
      for (const chat of chats.values()) saveBehind(chat)
      await machine.stopAll()
      sessionKeys.close()
      stopStreamErrors()
    },
  }
}
