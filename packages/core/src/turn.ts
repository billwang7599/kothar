// What happens to a chat once it has a message: its turn starts (send), the engine's events come in (one session per
// turn, each with its own handler), steered and queued messages wait for it, and it ends (endTurn), stopped or not.
// The chat's status, waits and queue change here. The core passes in everything else as plain functions; nothing here
// keeps chats.
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import type {
  ChatDetail,
  Extension,
  ExtensionContext,
  ExtensionWait,
  ExtensionWaitAnswer,
  McpServer,
  ModelRole,
  PermissionRequest,
  PermissionVerdict,
  ToolFrameRef,
} from '@kothar/extension-api'
import type { openAccounts } from './accounts.ts'
import type { Chat } from './chat.ts'
import type { Checkout } from './checkouts.ts'
import type { ExtensionHook } from './extensions.ts'
import { placeAccess, placesOf, type FolderPlace } from './folder-modes.ts'
import { summaryOf } from './kothar-mcp.ts'
import { instructionSections, type InstructionParts, type InstructionSection } from './instructions.ts'
import { scrubForgetCall } from './message-edits.ts'
import { continuationParts, memoryInstructionsPart, messageEntries, messagesOf, seededParts, withAttachments, type MemoryView, type PromptPart, type Report } from './memory.ts'
import { attachmentsHere } from './attachment-paths.ts'
import type { openModels } from './models.ts'
import type { Uploads } from './uploads.ts'
import { ALLOW_ALL_RULE, decide, READ_ONLY_REASON, trustableSshHost, type RuledVerdict, type verdictOf } from './permissions.ts'
import type { Activity } from './activity.ts'
import { openTurnQueue } from './turn-queue.ts'
import { isLive, modeKey, pickedModes, sentModes, withToggle } from './composer-toggles.ts'
import {
  allowsAll,
  editsAnywhere,
  failedTurn,
  subagentName,
  tooBigReason,
  type Adapter,
  type Answers,
  type Attachment,
  type ChatEntry,
  type ChatInfo,
  type ChatStatus,
  type ChatWait,
  type CoreMessage,
  type EngineEvent,
  type Machine,
  type MemoryMessage,
  type Question,
  type QueuedMessage,
  type Session,
  type SessionOptions,
  type SshHost,
  type Usage,
  type UsageWindow,
  type WorkerReport,
  COMMAND_SANDBOX_REFUSAL,
  SANDBOX_REFUSAL,
} from './shared.ts'
import { saveHeld } from './held-store.ts'
import { saveToolImages } from './tool-image-files.ts'
import { openStreamedText } from './streamed-text.ts'
import type { TurnChanges } from './turn-changes.ts'
import type { FileRoot, TurnFiles } from './turn-files.ts'
import { messageOf } from './util.ts'
import { doingEvent } from './freeze-log.ts'

// Where the Machine can't sandbox (Linux, Windows for now), a chat runs only once the user allows edits anywhere.
export const UNSANDBOXED_NEEDS_EDIT_ANYWHERE = true
// Why a send or a command is refused there (shared.ts, so the app can offer Allow all beside it).
export { COMMAND_SANDBOX_REFUSAL, SANDBOX_REFUSAL }
// Why a finished subagent kept for its own subagents reported again: it was stopped before they all reported back.
export const STOPPED_AWAITING = 'It was stopped while subagents it started were still working, so they were stopped too and their results are lost.'

type Sandbox = { writable: string[]; tmpDir: string; readOnly?: string[] }

export type TurnDeps = {
  // The page an extension made for a tool call (tool-frames.ts), named on its tool.completed entry.
  frameOf?: (chat: Chat, toolId: string) => ToolFrameRef | undefined
  // Told each status a chat moves to, after it's set: the core keeps the computer awake while one runs (keep-awake.ts).
  onStatus?: (chat: Chat, status: ChatStatus) => void
  // Whether a turn can run on this role: Kothar's own, or one an extension that's on declares (model-roles.ts).
  liveRole: (role: unknown) => boolean
  garage: string
  /** The user's home folder, which permission answers keep secrets in. */
  home: string
  /** The time, for log entries. */
  now: () => Date
  machine: Machine
  stopGraceMs: number
  /** How often a reply's streamed text is saved to its chat's folder at most (streamed-text.ts); tests pass a short one. */
  streamSaveMs?: number
  isQuitting: () => boolean
  chats: ReadonlyMap<string, Chat>
  broadcast: (message: CoreMessage) => void
  append: (chat: Chat, entry: ChatEntry) => void

  // Chats
  detailOf: (chat: Chat) => ChatDetail
  parentOf: (chat: Chat) => Chat | undefined
  chainOf: (chat: Chat) => Chat[]
  familyOf: (chat: Chat) => Chat[]
  switchesOf: (chat: Chat) => Parameters<typeof editsAnywhere>
  checkActive: (chat: Chat) => void
  updateChat: (chat: Chat, change: Partial<ChatInfo>, options?: { later?: boolean }) => void
  removeChats: (family: Chat[]) => void

  // Extensions
  extensions: readonly Extension[]
  isOn: (extension: Extension) => boolean
  contextOf: (extension: Extension) => ExtensionContext
  callExtension: (extension: Extension, run: () => unknown) => void
  callExtensions: (hook: ExtensionHook, run: (extension: Extension, context: ExtensionContext) => unknown) => void
  watchersOf: (hook: ExtensionHook) => Extension[]
  extensionError: (extension: Extension, error: unknown) => void
  answerWait: (chat: Chat, extensionId: string, answer: ExtensionWaitAnswer) => void

  // Engines and sessions
  adapterFor: (engine: string) => Adapter | undefined
  models: Pick<ReturnType<typeof openModels>, 'runOf' | 'whyNot' | 'lists'>
  accounts: Pick<ReturnType<typeof openAccounts>, 'sessionFor' | 'activeOf'>
  takesMcp: (engine: string) => boolean
  mcpUrl: () => string | undefined
  // dir: the session's own folder holding the token (session-keys.ts), when the core could make one.
  grantMcp: (chatId: string) => { token: string; dir?: string } | undefined
  revokeMcp: (token: string) => void
  extensionServers: (chat: Chat, workDir: string, sandboxed: boolean) => McpServer[]

  // Where a session runs
  workDirOf: (chat: Chat) => string
  sandboxIn: (dir: string) => Sandbox | undefined
  attachmentsDirOf: (chat: Chat) => string
  /** Files the window streamed ahead of their message (uploads.ts). */
  uploads: Pick<Uploads, 'sizeOf' | 'take' | 'putBack'>
  /** The largest attachment in Settings, in bytes; undefined for no limit. */
  attachmentLimit: () => number | undefined
  // chat: the chat the turn is for; a worker with its own checkouts gets its own worktree (worker-checkouts.ts).
  checkoutOf: (space: Chat, folder: string, workDir: string, sandboxed: boolean, chat: Chat) => Promise<Checkout>
  // A worker with its own checkouts is reporting: its changes as lines for the lead, if it made any. Undefined (not a
  // promise) for a worker with no checkouts of its own, whose report then goes at once.
  workerChanges?: (chat: Chat) => Promise<Pick<WorkerReport, 'changes' | 'summary'> | undefined> | undefined
  // A space's turn ended: its reply goes back to the spaces whose messages started it (space-messages.ts).
  spaceTurnEnded?: (chat: Chat, error?: string) => void
  copyOf: (space: Chat, folder: string, workDir: string) => Promise<{ path: string }>
  // A reply's text with the pictures it links copied into its space's folder and linked there (chat-pictures.ts).
  keepPictures?: (chat: Chat, text: string) => string

  // What a session is told
  viewOf: (chat: Chat, messages: MemoryMessage[], tools: boolean) => MemoryView
  instructionPartsOf: (chat: Chat, zoomable: boolean, listing?: boolean) => SessionParts
  // What a turn's session was sent, or a message steered into it, for extensions that watch (onTurnSent).
  turnSent?: (chat: Chat, sent: SentInput) => void
  // What Kothar and extensions do on their own (activity.ts): permission answers, how extensions changed a turn.
  activity?: Activity
  /** How many of one chat's children may run at once (Settings → Agents › Subagents; -1 or absent: no limit). */
  workerLimit?: () => number
  // A finished worker stays for its subagents: if none of them will run (a restart cut them off), its changes wait for
  // review meanwhile (subagent-review.ts).
  settleIdle?: (chat: Chat) => void
  // The engine's built-in tools for a chat's session (engine-tools.ts). Absent: the adapter's own defaults.
  engineToolsFor?: (chat: Chat, engine: string) => Pick<SessionOptions, 'tools' | 'noTools'>
  // The engine said which built-in tools its session has.
  toolsListed?: (engine: string, names: string[]) => void
  // The engine reported what the turn's model calls used (turn.usage): saved in the chat's usage file.
  usage?: (chat: Chat, usage: Usage, engine: string, turn?: string) => void
  // The engine said where the usage limits of the account the turn runs on stand (usage.updated).
  limits?: (engine: string, account: string | undefined, windows: UsageWindow[]) => void
  // A turn failed because the login of the account it ran on expired or was refused (errorKind auth).
  signedOut?: (engine: string, account: string | undefined) => void
  // Whether the computer says it's offline (connectivity.ts): messages then wait in the queue, and resumeQueues sends
  // them once it's back.
  offline?: () => boolean
  // A turn reached the engine's service (true) or failed on the network (false), for connectivity.ts.
  reached?: (ok: boolean) => void
  // The user's message took the chat's composer mode, which went back off: the picker redraws.
  modesTaken?: (chat: Chat) => void
  // What each turn changed, for the changes line under its reply (turn-changes.ts): logged once the turn ends.
  turnChanges?: Pick<TurnChanges, 'ended'>
  // The files each turn changes (turn-files.ts): told of each session's folders and each edit before it runs.
  turnFiles?: Pick<TurnFiles, 'opened' | 'edit' | 'command'>
}

// What the core hands on of a turn as its session opens (kind 'turn'), or of a message steered into it ('steer'), for
// sent.ts to label.
export type SentInput =
  | {
      kind: 'turn'
      turn: string
      instructions: InstructionSection[]
      prompt: PromptPart[]
      // The user's message was rewritten by transformMessage on its way.
      rewritten: boolean
      continued: boolean
      engine: string
      model?: string
      thinking?: string
      account?: string
      sandboxed: boolean
      readOnly?: { reason?: string; by?: string }
      role?: { role: ModelRole; by: string; used: boolean }
      kotharMcp: boolean
      mcpServers: string[]
      images: number
      // The engine's own tools turned off for the turn (Settings → Engines → Tools), by its names; none: every one,
      // by a master switch. Absent for an engine whose tools Kothar can't switch.
      engineTools?: { off: string[]; none?: true }
    }
  | { kind: 'steer'; turn: string; text: string; engine: string }

export type AskOptions = { userOnly?: boolean; requestId?: string }

// typed: the user's messages as each was sent, logged one entry each; text and attachments carry them all to the engine.
type TurnInput = { text: string; attachments: Attachment[]; reports: Report[]; continuation?: string; typed?: Typed[] }
export type Typed = { text: string; attachments?: Attachment[]; from?: string; modes?: string[] }

/** A turn ready to start: what it runs on, its prompt, what its session is told, and where it may reach. */
export type TurnPlan = {
  run: ReturnType<ReturnType<typeof openModels>['runOf']>
  adapter: Adapter
  prompt: string
  zoomable: boolean
  attachments: Attachment[]
  workDir: string
  parts: SessionParts
  // The memory view's stable part, which ends the instructions (memoryInstructionsPart), when the view is split.
  memoryPart?: string
  readFiles: string[]
  attachmentsDir: string
  folders: string[]
  repos: string[]
  // The folders that aren't git repos, with their modes (folder-modes.ts).
  places: FolderPlace[]
  sandbox?: Sandbox
  // Extensions made the turn read only (TurnOptions): nothing it reaches is writable, and edits and changing commands
  // are refused with reason.
  readOnly?: { reason?: string }
  // For the Inspector: the prompt in labelled parts, whether the message was rewritten, and who set the turn's options.
  sent?: { parts: PromptPart[]; rewritten: boolean; continued: boolean; readOnlyBy?: string; role?: { role: ModelRole; by: string; used: boolean } }
}

/** What a session is told, but where it runs and its checkouts (buildInstructions). */
export type SessionParts = Omit<InstructionParts, 'workDir' | 'checkouts' | 'folders'>

// The folders a session can change, for its changes line (turn-files.ts): git ones (checkouts, and folders edited in
// place) are compared by status; the rest only name the files edit tools change in them.
function fileRootsOf(plan: Pick<TurnPlan, 'workDir' | 'places'>, checkouts: Checkout[], copies: Record<string, string> = {}): FileRoot[] {
  return [
    ...checkouts.map((c): FileRoot => ({ path: c.worktree.path, folder: c.folder, git: true })),
    ...plan.places.map((place): FileRoot => ({
      path: (place.mode === 'copy' && copies[place.path]) || place.path,
      folder: place.path,
      ...(place.repo && place.mode === 'edit' && { git: true as const }),
    })),
    { path: plan.workDir, folder: plan.workDir },
  ]
}

// Where a turn's session runs and what it's told, once its checkouts are ready: the first checkout (else the work
// folder) as its folder, the other folders it may reach, its sandbox widened by the checkouts' git folders, and every
// attached folder's place for the permission answers.
// copies: each folder set to Work on a copy, by the path of its copy in the work folder.
export function sessionPlaceOf(
  plan: Pick<TurnPlan, 'workDir' | 'parts' | 'attachmentsDir' | 'folders' | 'repos' | 'places' | 'sandbox' | 'readOnly' | 'memoryPart'>,
  checkouts: Checkout[],
  copies: Record<string, string> = {},
) {
  const { workDir, parts, attachmentsDir, folders, repos, sandbox } = plan
  const places = plan.places.map((place) => (place.mode === 'copy' ? { ...place, where: copies[place.path] } : place))
  // A git folder edited in place is where the session starts, as a checkout would be (Where agents edit: In the folder).
  const cwd = checkouts[0]?.worktree.path ?? places.find((place) => place.repo)?.path ?? workDir
  const sections = instructionSections({
    ...parts,
    ...(sandbox && { workDir }),
    checkouts: checkouts.map(({ folder, worktree, own }) => ({ folder, path: worktree.path, branch: worktree.branch, ...(own && { own }) })),
    folders: places,
  })
  // Last of all, so everything before it stays a prefix the engine has cached from the message before.
  if (plan.memoryPart) sections.push({ source: 'core', label: 'The conversation so far', text: plan.memoryPart })
  const instructions = sections.map((section) => section.text).join('\n\n')
  const extraDirs = [
    ...(cwd === workDir ? [] : [workDir]),
    ...checkouts.slice(1).map((c) => c.worktree.path),
    ...folders.filter((folder) => !repos.includes(folder) && copies[folder] === undefined && folder !== cwd),
    ...(existsSync(attachmentsDir) ? [attachmentsDir] : []),
  ]
  const readOnly = [...(sandbox?.readOnly ?? []), ...checkouts.flatMap((c) => c.readOnly)]
  const { readOnly: _, ...rest } = sandbox ?? {}
  // A read-only turn writes only to the sandbox's scratch folder (tmpDir), which the Machine always allows.
  const jail = sandbox && {
    ...rest,
    writable: plan.readOnly ? [] : [...sandbox.writable, ...checkouts.flatMap((c) => c.writable)],
    ...(readOnly.length && { readOnly }),
  }
  const checkoutPlaces = checkouts.map((c): FolderPlace => ({ path: c.folder, mode: 'checkout', where: c.worktree.path }))
  return { cwd, instructions, sections, extraDirs, jail, folderPlaces: [...places, ...checkoutPlaces] }
}

export function openTurns(deps: TurnDeps) {
  const {
    garage,
    home,
    now,
    machine,
    stopGraceMs,
    streamSaveMs,
    isQuitting,
    chats,
    broadcast,
    append,
    detailOf,
    parentOf,
    chainOf,
    familyOf,
    switchesOf,
    checkActive,
    updateChat,
    removeChats,
    extensions,
    isOn,
    contextOf,
    callExtension,
    callExtensions,
    watchersOf,
    extensionError,
    answerWait,
    adapterFor,
    models,
    accounts,
    takesMcp,
    mcpUrl,
    grantMcp,
    revokeMcp,
    extensionServers,
    workDirOf,
    sandboxIn,
    attachmentsDirOf,
    checkoutOf,
    copyOf,
    viewOf,
  } = deps
  const allStoppedWaiters: (() => void)[] = []

  const waitsOf = (chat: Chat): ChatWait[] => [...chat.waits].map(([extension, wait]) => ({ extension, ...wait }))
  // An extension's wait, or none: the chat waits while any extension or request does, and runs again once none does.
  const setWait = (chat: Chat, extensionId: string, wait: ExtensionWait | undefined) => {
    if (!wait && !chat.waits.has(extensionId)) return
    if (wait) chat.waits.set(extensionId, wait)
    else chat.waits.delete(extensionId)
    broadcast({ type: 'chat.waits', chatId: chat.info.id, waits: waitsOf(chat) })
    if (wait && chat.ending && !chat.held) {
      chat.held = {}
      setStatus(chat, 'waiting')
    }
    if (wait && chat.status === 'running') setStatus(chat, 'waiting')
    keepHeld(chat)
    if (!wait && chat.held && !chat.waits.size) return release(chat, true)
    if (!wait && chat.status === 'waiting' && !chat.pendingRequests.size && !chat.waits.size) setStatus(chat, 'running')
  }

  // A hold whose waits asked to outlive a restart (ExtensionWait.keep) is saved in the chat's folder (held-store.ts), and
  // removed once it ends. Quitting lets go of every hold in memory but leaves the file, so the next start holds again.
  const keepHeld = (chat: Chat) => {
    if (isQuitting()) return
    const kept = chat.held ? [...chat.waits].filter(([, wait]) => wait.keep === true) : []
    try {
      saveHeld(chat.dir, kept.length ? { ...(chat.held?.error && { error: chat.held.error }), waits: Object.fromEntries(kept) } : undefined)
    } catch (error) {
      console.error(`Kothar couldn't save the hold on ${chat.info.name}:`, error)
    }
  }

  // A chat held after its turn goes idle. finish: it ends as the turn would have (a worker reports and goes, queued
  // messages run); otherwise an extension carries the turn on (continue, retry) and that turn ends it.
  const release = (chat: Chat, finish: boolean) => {
    const held = chat.held
    if (!held) return
    chat.held = undefined
    setStatus(chat, 'idle')
    keepHeld(chat)
    if (finish && !isQuitting()) afterChanges(chat, () => finishTurn(chat, held.error))
  }

  // Runs then once the ended turn's changes line is logged (Chat.finishing), at once if it already is.
  const afterChanges = (chat: Chat, then: () => void) => {
    if (!chat.finishing) return then()
    void chat.finishing.then(() => reportErrors(then))
  }

  const broadcastStatus = (chat: Chat) =>
    broadcast({ type: 'chat.status', chatId: chat.info.id, status: chat.status, ...(canSteer(chat) && { steers: true as const }) })

  const setStatus = (chat: Chat, status: ChatStatus) => {
    if (chat.status === status || (chat.status === 'stopping' && status !== 'idle')) return
    chat.status = status
    if (status === 'idle' && chat.waits.size) {
      chat.waits.clear()
      broadcast({ type: 'chat.waits', chatId: chat.info.id, waits: [] })
    }
    broadcastStatus(chat)
    deps.onStatus?.(chat, status)
    callExtensions('onStatusChanged', (extension, context) => extension.onStatusChanged!(detailOf(chat), status, context))
  }

  const stopSession = (chat: Chat) => {
    clearTimeout(chat.stopTimer)
    chat.stopTimer = undefined
    const session = chat.session
    const steered = canSteer(chat)
    chat.session = undefined
    if (steered) broadcastStatus(chat)
    if (chat.mcpToken) revokeMcp(chat.mcpToken)
    chat.mcpToken = undefined
    session?.close()
  }

  const allStopped = () => [...chats.values()].every((chat) => !chat.session)

  const endTurn = (chat: Chat, ended: Extract<ChatEntry, { type: 'turn.completed' | 'session.ended' }>) => {
    const { limit, account, runModel } = chat
    // The modes the turn was sent with end with it, but stay saved for what carries its message on (ChatInfo.turnModes).
    chat.modes = undefined
    chat.limit = undefined
    // A turn the core stopped for its limit shows the limit, not "Interrupted".
    const { errorKind: engineKind, ...entry } = ended
    const errorKind = limit && entry.error ? 'rate_limit' : engineKind
    const end = { ...entry, ...(limit && entry.error && { error: limit.message }), ...(entry.error && errorKind && { errorKind }) }
    if (chat.unsavedText) completeText(chat, end.at, chat.unsavedText)
    chat.unsavedText = ''
    streamed.drop(chat.info.id)
    append(chat, end)
    stopSession(chat)
    unsteer(chat)
    chat.pendingRequests.clear()
    dropAsks(chat, 'The turn ended before it was answered')
    setStatus(chat, 'idle')
    // Only spaces and Home show unread; a worker is removed once it reports, so it keeps no read state. A turn cut off
    // by quitting didn't finish, so it isn't unread after the restart.
    if (!chat.info.worker && !isQuitting()) updateChat(chat, { doneAt: end.at }, { later: true })
    if (allStopped()) allStoppedWaiters.splice(0).forEach((resolve) => resolve())
    if (isQuitting()) return
    const turn = chat.turn ?? { text: '', tools: [] }
    chat.turn = undefined
    const detail = detailOf(chat)
    const files = [...new Set(turn.tools.flatMap((t) => (t.kind === 'edit' && t.path ? [t.path] : [])))]
    const resetsAt = end.error && errorKind === 'rate_limit' ? limit?.resetsAt : undefined
    const summary = { chat: detail, ...(end.error && { error: end.error, ...(errorKind && { errorKind }) }), ...(resetsAt && { resetsAt }), ...turn, files }
    const sessionError = end.type === 'session.ended' ? end.error : undefined
    chat.ending = true
    try {
      callExtensions('onSessionEnded', (extension, context) =>
        extension.onSessionEnded!({ chat: detail, ...(sessionError && { error: sessionError }) }, context),
      )
      callExtensions('onTurnCompleted', (extension, context) => extension.onTurnCompleted!(summary, context))
    } finally {
      chat.ending = false
    }
    // After onTurnCompleted, so what extensions report there (Memory's saved rules) joins the turn's line.
    const changed = deps.turnChanges?.ended(chat)
    // Its files take a moment (a git status): until the line is logged, the chat is finishing, and a message sent now
    // queues instead of starting a turn the line would land in. A line that can't be written (the chat's folder is
    // gone) is told as a failed write is; the turn still finishes.
    if (changed) {
      const finishing: Promise<void> = changed
        .catch((error: unknown) => lostChat(chat, error))
        .finally(() => {
          if (chat.finishing === finishing) chat.finishing = undefined
        })
      chat.finishing = finishing
    }
    if (chat.held) {
      chat.held.error = end.error
      keepHeld(chat)
    }
    if (limit) reportLimit(chat, account, runModel, limit)
    // An extension sent the message again, so the turn goes on, or holds the chat until it does or lets go.
    if (chat.status !== 'idle') return
    // The turn's changes line is logged before what follows (a report, queued messages), so it sits under its reply.
    afterChanges(chat, () => finishTurn(chat, end.error))
  }

  // What follows a turn that's over: a worker reports and goes, queued messages run. A worker with its own checkouts
  // first sums up what it changed there, for its report.
  const finishTurn = (chat: Chat, error?: string) => {
    const reports = chat.info.worker && !chat.info.quiet && parentOf(chat)
    const changes = reports ? deps.workerChanges?.(chat) : undefined
    if (!changes) return finishWith(chat, error)
    changes.then(
      (changes) => finishWith(chat, error, changes),
      () => finishWith(chat, error),
    )
  }

  // A report (a subagent's, or another space's reply) for a chat that may not be able to run now: it waits in that
  // chat's queue, saved, and goes once the chat can start (turn-queue.ts resumeBlocked). The user hears why, once.
  const deliver = (to: Chat, message: Omit<QueuedMessage, 'id'>) => {
    const why = enqueue(to, message, [], true)
    if (why === undefined) return
    const from = message.report?.name ?? 'A subagent'
    const what = message.report?.space?.reply ? `"${from}" answered. The answer` : `"${from}" finished. Its report`
    broadcast({ type: 'error', message: `${what} waits in "${to.info.name}" and goes once it can run. ${why}` })
  }

  const finishWith = (chat: Chat, error?: string, changes?: Pick<WorkerReport, 'changes' | 'summary'>) => {
    // Deleted while its changes were summed up: it's gone, as a worker deleted mid-turn is.
    if (!chats.has(chat.info.id) || isQuitting()) return
    const parent = chat.info.worker && !chat.info.quiet ? parentOf(chat) : undefined
    if (parent) reportErrors(() => deliver(parent, reportOf(chat, error, changes)))
    if (!chat.info.worker && deps.spaceTurnEnded) reportErrors(() => deps.spaceTurnEnded!(chat, error))
    showReport(chat, error)
    // Only an idle chat sends its queue: one a message already started (or an extension holds) sends it when that ends.
    if (chat.queue.length && chat.status === 'idle' && !chat.finishing && !offline()) reportErrors(() => sendQueue(chat))
    // Workers are there for one task: once the lead has their reply, they go. The reply lives on in the lead's log.
    // One whose subagents haven't all reported stays until they have: their reports wake it, and its next reply goes
    // to its lead. A Stop takes them down with it, as before.
    const stopped = chat.stopAsked === true
    chat.stopAsked = undefined
    if (!chat.info.worker || chat.status !== 'idle') return
    if (!stopped && childrenOf(chat).length) {
      chat.awaitingChildren = true
      deps.settleIdle?.(chat)
      startWaitingWorkers(chat.info.parentId)
      return
    }
    leave(chat)
  }

  const stopAwaiting = (chat: Chat) => {
    if (!chats.has(chat.info.id) || isQuitting()) return
    const parent = chat.info.quiet ? undefined : parentOf(chat)
    if (parent) reportErrors(() => deliver(parent, reportOf(chat, STOPPED_AWAITING)))
    leave(chat)
  }

  const childrenOf = (chat: Chat) => [...chats.values()].filter((c) => c.info.parentId === chat.info.id)

  // A finished worker goes, with whatever is still below it. Its lead, if it's a finished worker kept only for this
  // one, goes too once nothing is left for it to hear.
  const leave = (chat: Chat) => {
    const parent = parentOf(chat)
    removeChats(familyOf(chat))
    startWaitingWorkers(chat.info.parentId)
    if (parent) settleAwaiting(parent)
  }

  // A worker kept for its subagents (Chat.awaitingChildren) goes once the last of them has: a quiet one, which wakes
  // nobody, or one whose report it already ran. One still running, held, finishing or with a report queued stays.
  const settleAwaiting = (chat: Chat) => {
    if (!chat.awaitingChildren || !chats.has(chat.info.id) || isQuitting()) return
    if (chat.status !== 'idle' || chat.finishing || chat.held || chat.queue.length || childrenOf(chat).length) return
    leave(chat)
  }

  // A write for an engine event failed. If the chat's folder is gone, its session stops and it goes idle; either way
  // the user sees why, and the core runs on. A worker with no folder can do nothing more, so it leaves the way a
  // finished one does, with its lead told why. A space or Home stays listed, idle, so the user decides what to do.
  const lostChat = (chat: Chat, error: unknown) => {
    const gone = !existsSync(chat.dir)
    broadcast({
      type: 'error',
      message: gone
        ? `"${chat.info.name}" stopped: its folder ${chat.dir} is gone (${messageOf(error)})`
        : `"${chat.info.name}": ${messageOf(error)}`,
    })
    if (!gone) return
    stopSession(chat)
    chat.pendingRequests.clear()
    dropAsks(chat, 'The chat stopped before it was answered')
    chat.turn = undefined
    setStatus(chat, 'idle')
    if (allStopped()) allStoppedWaiters.splice(0).forEach((resolve) => resolve())
    if (!chat.info.worker || !chats.has(chat.info.id)) return
    const parent = chat.info.quiet ? undefined : parentOf(chat)
    if (parent) reportErrors(() => deliver(parent, reportOf(chat, `its folder ${chat.dir} is gone`)))
    showReport(chat, `its folder ${chat.dir} is gone`)
    chat.stopAsked = undefined
    // It can't be woken without its folder, so subagents it started go on under its lead, who gets their reports.
    const lead = parentOf(chat)
    if (lead) for (const child of childrenOf(chat)) reportErrors(() => updateChat(child, { parentId: lead.info.id }))
    leave(chat)
  }

  const reportErrors = (run: () => void) => {
    try {
      run()
    } catch (error) {
      broadcast({ type: 'error', message: messageOf(error) })
    }
  }

  // A quiet worker that shows its report (ChatInfo.showReport): logged in its parent's transcript for the user, as a
  // quiet report that neither queues for the parent's agent nor wakes it.
  const showReport = (chat: Chat, error?: string) => {
    if (!chat.info.quiet || !chat.info.showReport) return
    const parent = parentOf(chat)
    if (!parent) return
    const { text, report } = reportOf(chat, error)
    reportErrors(() => append(parent, { at: now().toISOString(), type: 'worker.report', text, ...report, quiet: true }))
  }

  const reportOf = (chat: Chat, error?: string, changes?: Pick<WorkerReport, 'changes' | 'summary'>) => {
    const asked = chat.entries.findLastIndex((e) => e.type === 'user.message')
    const reply = chat.entries.slice(asked + 1).findLast((e) => e.type === 'text.completed')
    const text = reply?.type === 'text.completed' ? reply.text : ''
    const { changes: lines, summary } = changes ?? {}
    const { name } = subagentName(chat.info.name)
    // Its whole task, when its name is that task cut short: the message it was started with.
    const first = chat.entries.find((e) => e.type === 'user.message')
    const started = first?.type === 'user.message' ? first.text.replace(/\s+/g, ' ').trim() : ''
    const fromTask = subagentName(started)
    const task = fromTask.cut && fromTask.name === name ? started : undefined
    return {
      text,
      report: { chatId: chat.info.id, name, ...(task && { task }), ...(error && { error }), ...(lines?.length && { changes: lines }), ...(summary?.length && { summary }), upTo: chat.entries.length },
    }
  }

  // Whether an extension reacts to a limit now (Extension.watchesLimits). One that throws counts as yes, as before it
  // could say: its onLimitReached runs and shows any error.
  const watches = (extension: Extension) => {
    try {
      return extension.watchesLimits?.(contextOf(extension)) !== false
    } catch {
      return true
    }
  }
  const limitWatchers = () => extensions.filter((extension) => isOn(extension) && extension.onLimitReached && watches(extension))

  const reportLimit = (
    chat: Chat,
    account: string | undefined,
    model: string | undefined,
    { message, resetsAt }: NonNullable<Chat['limit']>,
  ) => {
    const engine = chat.runEngine ?? chat.info.engine
    const limit = {
      chat: summaryOf(chat.info),
      engine,
      ...(account !== undefined && { account }),
      ...(model !== undefined && { model }),
      message,
      output: chat.produced === true,
      ...(resetsAt && { resetsAt }),
    }
    for (const extension of limitWatchers()) {
      callExtension(extension, () => extension.onLimitReached!(limit, contextOf(extension)))
    }
  }

  // A turn's input is the worker reports and the message it started with, logged together at its start.
  const retry = (chat: Chat) => {
    // A message steered into the turn isn't what started it.
    const isInput = (e: ChatEntry) => (e.type === 'user.message' && !e.midTurn) || (e.type === 'worker.report' && !e.quiet)
    const end = chat.entries.findLastIndex(isInput)
    if (end < 0) throw new Error(`${chat.info.name} has no message to send again`)
    const together = (e?: ChatEntry) => e !== undefined && isInput(e) && e.at === chat.entries[end]!.at
    let start = end
    while (together(chat.entries[start - 1])) start--
    // In the modes the turn ran in, less any an extension has turned off since (an approved plan's).
    const modes = chat.info.turnModes
    const again = chat.entries.slice(start, end + 1).map((e): QueuedMessage => {
      const id = randomBytes(4).toString('hex')
      if (e.type === 'worker.report') {
        const { chatId, name, task, error, from, space } = e
        return {
          id,
          text: e.text,
          ...(modes && { modes }),
          report: { chatId, name, ...(task !== undefined && { task }), ...(error !== undefined && { error }), ...(from !== undefined && { from }), ...(space && { space }) },
        }
      }
      const { text, from } = e as Extract<ChatEntry, { type: 'user.message' }>
      // Its files where they are now, should the main folder have moved since it was sent.
      const attachments = attachmentsHere(attachmentsDirOf(chat), (e as Extract<ChatEntry, { type: 'user.message' }>).attachments)
      return { id, text, ...(attachments && { attachments }), ...(from !== undefined && { from }), ...(modes && { modes }) }
    })
    setQueue(chat, [...again, ...chat.queue])
    release(chat, false)
    // Offline, Try again's messages wait in the queue and go once Kothar is back online; while the last turn's changes
    // line is made, they go once it's logged (finishWith).
    if (chat.status === 'idle' && !chat.finishing && !offline()) sendQueue(chat)
  }

  // The user's Try again: the failed turn that ended at entry runs again, only while nothing has run or waits since.
  const retryFailed = (chat: Chat, entry: number) => {
    if (chat.status !== 'idle' || chat.held || chat.queue.length || chat.waits.size) return
    if (failedTurn(chat.entries)?.end !== entry) return
    // Refused before anything is queued, so a turn that can't start leaves nothing behind to run later by surprise.
    const why = whyCantStart(chat)
    if (why) throw new Error(why)
    retry(chat)
  }

  // Carries on a turn that stopped part way, as a turn of its own in the modes that one ran in; queued messages wait for
  // it.
  const continueTurn = (chat: Chat, text: string) => {
    if (!text.trim()) throw new Error('A continuation needs a prompt')
    release(chat, false)
    if (chat.status !== 'idle') throw new Error(`${chat.info.name} is still running`)
    afterChanges(chat, () => {
      // Another turn may have started while the last one's changes line was made: it keeps its own modes, and send refuses.
      if (chat.status === 'idle') chat.modes = chat.info.turnModes && new Set(chat.info.turnModes)
      try {
        send(chat, '', [], [], text)
      } catch (error) {
        if (chat.status === 'idle') chat.modes = undefined
        throw error
      }
    })
  }

  // Each extension's text transform in turn; one that throws leaves the text as it was.
  // How extensions shaped a turn as it opened: read only, another model list, and the composer toggles that were on.
  const recordTurnChanges = (chat: Chat, sent: NonNullable<TurnPlan['sent']>, readOnly: TurnPlan['readOnly']) => {
    const activity = deps.activity
    if (!activity?.listening(chat.info.id)) return
    const extensionOf = (id: string) => watchersOf('turnOptions').find((extension) => extension.id === id)
    if (readOnly && sent.readOnlyBy) {
      activity.emit(chat.info.id, () => ({
        kind: 'turn',
        ...(extensionOf(sent.readOnlyBy!) && { by: extensionOf(sent.readOnlyBy!) }),
        title: 'Made this turn read only',
        ...(readOnly.reason && { detail: `Told the agent when it tries a change: ${readOnly.reason}` }),
      }))
    }
    if (sent.role) {
      const { role, by, used } = sent.role
      activity.emit(chat.info.id, () => ({
        kind: 'turn',
        ...(extensionOf(by) && { by: extensionOf(by) }),
        title: used ? `Ran this turn on the ${role} model list` : `Asked for the ${role} model list, which is empty, so the chat’s own model ran`,
      }))
    }
    for (const extension of deps.extensions.filter((e) => e.composerToggles?.length && deps.isOn(e))) {
      const on = extension.composerToggles!.filter((toggle) => isLive(chat, extension, toggle))
      if (!on.length) continue
      activity.emit(chat.info.id, () => ({
        kind: 'turn',
        by: extension,
        title: `Mode for this turn: ${on.map((toggle) => toggle.label).join(', ')}`,
      }))
    }
  }

  // Requests left to the user, by id, so their answer is recorded with what was asked.
  const asked = new Map<string, PermissionRequest>()
  // The SSH server each request left to the user could be always allowed by (trustableSshHost), by id.
  const sshHostsAsked = new Map<string, SshHost>()
  // Permission requests an extension raised (host.requestPermission), by id: answered here, not by the engine.
  const extensionAsks = new Map<string, { chat: Chat; resolve: (verdict: RuledVerdict) => void }>()
  // Questions Kothar raised itself (ask_user, host.askUser), by id: answered here, not by the engine.
  const ownQuestions = new Map<string, { chat: Chat; resolve: (answers: Answers | undefined) => void }>()
  // Requests only the user (or Allow all) may answer (AskOptions.userOnly), by id, until they're raised.
  const userOnly = new Set<string>()
  // Each chat's live session events, for an extension's request to go through as an engine's does.
  const liveEvents = new WeakMap<Chat, ReturnType<typeof sessionEvents>>()
  const respondTo = (session: Session | undefined, requestId: string, verdict: RuledVerdict) => {
    const own = extensionAsks.get(requestId)
    if (!own) return session?.respond(requestId, verdict.allow, verdict.message)
    extensionAsks.delete(requestId)
    own.resolve(verdict)
  }
  // The turn ended or the chat stopped with an extension's request unanswered: it's denied.
  const dropAsks = (chat: Chat, why: string) => {
    for (const [requestId, own] of extensionAsks) {
      if (own.chat !== chat) continue
      extensionAsks.delete(requestId)
      own.resolve({ allow: false, message: why, rule: why })
    }
    for (const [requestId, own] of ownQuestions) {
      if (own.chat !== chat) continue
      ownQuestions.delete(requestId)
      own.resolve(undefined)
    }
  }
  const recordPermission = (chat: Chat, request: PermissionRequest, allow: boolean, rule: string, message?: string) =>
    deps.activity?.emit(chat.info.id, () => ({
      kind: 'permission',
      title: `${allow ? 'Allowed' : 'Denied'}: ${request.summary || request.name}`,
      decision: allow ? 'allowed' : 'denied',
      rule,
      detail: [
        `${request.name} (${request.kind})`,
        ...(request.path !== undefined ? [`Path: ${request.path}`] : []),
        ...(request.command !== undefined ? [`Command: ${request.command}`] : []),
        ...(message ? [`Told the agent: ${message}`] : []),
      ].join('\n'),
    }))

  // The prefixes of the modes the turn was sent with (ExtensionComposerToggle.prefix), before the message, in the
  // order the extensions load.
  const withModePrefixes = (chat: Chat, text: string) => {
    if (!text || !chat.modes?.size) return text
    const prefixes = deps.extensions.flatMap((extension) =>
      deps.isOn(extension)
        ? (extension.composerToggles ?? []).flatMap((toggle) =>
            chat.modes!.has(modeKey(extension.id, toggle.id)) && typeof toggle.prefix === 'string' && toggle.prefix.trim() ? [toggle.prefix.trim()] : [],
          )
        : [],
    )
    return prefixes.length ? [...prefixes, text].join('\n\n') : text
  }

  const transformed = (hook: 'transformMessage' | 'transformOutput', chat: Chat, text: string) =>
    watchersOf(hook).reduce((current, extension) => {
      try {
        const next = extension[hook]!(current, detailOf(chat), contextOf(extension))
        if (typeof next !== 'string') throw new Error(`${hook} must return text`)
        if (hook === 'transformMessage' && next !== current) {
          deps.activity?.emit(chat.info.id, () => ({
            kind: 'turn',
            by: extension,
            title: 'Rewrote your message before it was sent',
            sections: [
              { label: 'Before', text: current },
              { label: 'As sent', text: next },
            ],
          }))
        }
        return next
      } catch (error) {
        extensionError(extension, error)
        return current
      }
    }, text)

  // The running replies' streamed text, kept in their chats' folders until it's finished, so a crash keeps it.
  const streamed = openStreamedText(streamSaveMs)

  const completeText = (chat: Chat, at: string, text: string) => {
    streamed.drop(chat.info.id)
    const shown = transformed('transformOutput', chat, text)
    let done = shown
    try {
      done = deps.keepPictures?.(chat, shown) ?? shown
    } catch {}
    if (chat.turn) chat.turn.text = done
    append(chat, { at, type: 'text.completed', text: done })
  }

  // How the turn runs, from every extension that's on for the chat (Extension.turnOptions): read only if any says so,
  // on the first role named. Only ever stricter, or another model list.
  const turnOptionsOf = (chat: Chat): { readOnly?: { reason?: string }; role?: ModelRole; by: { readOnly?: string; role?: string } } => {
    let readOnly: { reason?: string } | undefined
    let role: ModelRole | undefined
    const by: { readOnly?: string; role?: string } = {}
    for (const extension of watchersOf('turnOptions')) {
      try {
        const options = extension.turnOptions!(detailOf(chat), contextOf(extension))
        if (options === undefined || options === null) continue
        if (typeof options !== 'object') throw new Error('turnOptions must return an object or nothing')
        if (options.readOnly === true && !readOnly) {
          readOnly = typeof options.reason === 'string' && options.reason.trim() ? { reason: options.reason.trim() } : {}
          by.readOnly = extension.id
        }
        if (role === undefined && options.role !== undefined) {
          if (!deps.liveRole(options.role)) throw new Error(`Unknown model role "${String(options.role)}"`)
          role = options.role
          by.role = extension.id
        }
      } catch (error) {
        extensionError(extension, error)
      }
    }
    return { ...(readOnly && { readOnly }), ...(role && { role }), by }
  }

  // The first extension with a verdict answers; an extension's promise is waited for before asking the next.
  const extensionVerdict = (
    request: PermissionRequest,
    chat: Chat,
  ): RuledVerdict | undefined | Promise<RuledVerdict | undefined> => {
    const watchers = watchersOf('onPermissionRequested')
    const checked = (extension: Extension, verdict: PermissionVerdict | undefined) => {
      if (verdict === undefined || verdict === null) return undefined
      if (typeof verdict.allow === 'boolean') return { ...verdict, rule: `Extension: ${extension.name}` }
      extensionError(extension, new Error('A permission verdict needs allow: true or false'))
      return undefined
    }
    const ask = (from: number): RuledVerdict | undefined | Promise<RuledVerdict | undefined> => {
      for (let i = from; i < watchers.length; i++) {
        const extension = watchers[i]!
        let answer: ReturnType<NonNullable<Extension['onPermissionRequested']>>
        try {
          answer = extension.onPermissionRequested!(request, detailOf(chat), contextOf(extension))
        } catch (error) {
          extensionError(extension, error)
          continue
        }
        if (answer instanceof Promise) {
          return answer.then(
            (verdict) => checked(extension, verdict) ?? ask(i + 1),
            (error) => (extensionError(extension, error), ask(i + 1)),
          )
        }
        const verdict = checked(extension, answer)
        if (verdict) return verdict
      }
      return undefined
    }
    return ask(0)
  }

  // Runs from Stop's grace timer too, where a throw would leave the chat stopping for good: a chat whose folder is
  // gone goes the way lostChat sends it.
  const forceStop = (chat: Chat) => {
    try {
      endTurn(chat, { at: now().toISOString(), type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' })
    } catch (error) {
      lostChat(chat, error)
    }
  }

  // A turn starts in four steps: send checks the chat can run, logs the message, works out what the session is told,
  // then checks out the space's git folders and opens the turn's session (openSession).
  // A continuation is a prompt from Kothar, not the user: it isn't logged, and the turn it starts carries on the last.
  const send = (
    chat: Chat,
    text: string,
    attachments: Attachment[] = [],
    reports: Report[] = [],
    continuation?: string,
    typed?: Typed[],
  ) => {
    const { readOnly, role, by } = turnOptionsOf(chat)
    const { run, adapter, editAnywhere, roleUsed } = checkCanStart(chat, role)
    const workDir = workDirOf(chat)
    mkdirSync(workDir, { recursive: true })
    const { prompt, zoomable, parts, memoryPart, rewritten } = logTurn(chat, adapter, { text, attachments, reports, continuation, typed })
    const session = planSession(chat, workDir, zoomable, editAnywhere)
    const sent = {
      parts,
      rewritten,
      continued: continuation !== undefined,
      ...(by.readOnly && { readOnlyBy: by.readOnly }),
      ...(role && by.role && { role: { role, by: by.role, used: roleUsed } }),
    }
    const plan: TurnPlan = { run, adapter, prompt, zoomable, attachments, ...session, ...(memoryPart && { memoryPart }), ...(readOnly && { readOnly }), sent }
    const start = (checkouts: Checkout[], copies: Record<string, string> = {}) => openSession(chat, plan, checkouts, copies)
    const { repos, places, sandbox } = plan
    const copied = places.filter((place) => place.mode === 'copy').map((place) => place.path)

    const turn = ++chat.turns
    if (!repos.length && !copied.length) return start([])
    const space = chainOf(chat)[0]!
    const stillStarting = () => chat.turns === turn && chat.status === 'running' && !chat.session && !isQuitting()
    // Checkouts and copies are made once, before the first session that needs them, and kept.
    const prepare = async () => {
      const checkouts: Checkout[] = []
      for (const folder of repos) checkouts.push(await checkoutOf(space, folder, workDir, sandbox !== undefined, chat))
      const copies: Record<string, string> = {}
      for (const folder of copied) copies[folder] = (await copyOf(space, folder, workDir)).path
      return { checkouts, copies }
    }
    prepare().then(
      ({ checkouts, copies }) => stillStarting() && start(checkouts, copies),
      (error) => {
        if (!stillStarting()) return
        endTurn(chat, { at: now().toISOString(), type: 'turn.completed', error: messageOf(error) })
      },
    )
  }

  // Whether the chat can take a turn now, and on what. Throws why not. role: an extension's model list for this turn
  // (TurnOptions), used when it has models that can run; the chat keeps its own engine and model.
  const checkCanStart = (chat: Chat, role?: ModelRole) => {
    const { run, roleRun, editAnywhere } = startChecks(chat, role)
    // A chat that follows its list moves to the engine it picks; one whose own pick is on a skipped engine
    // (host.skipEngine) runs this turn on its list and keeps its pick for later.
    if (run && !roleRun && run.engine !== chat.info.engine && chat.info.model === undefined) updateChat(chat, { engine: run.engine })
    const adapter = adapterFor(run?.engine ?? chat.info.engine)!
    return { run, adapter, editAnywhere, roleUsed: roleRun !== undefined }
  }
  // checkCanStart's checks alone, changing nothing.
  const startChecks = (chat: Chat, role?: ModelRole) => {
    if (isQuitting()) throw new Error('Kothar is quitting')
    if (chat.status !== 'idle') throw new Error('A turn is already running in this chat')
    checkActive(chat)
    const roleRun = role && models.lists()[role]?.length ? models.runOf({ engine: chat.info.engine, role }) : undefined
    const run = roleRun ?? models.runOf(chat.info)
    const cant = run ? undefined : models.whyNot(chat.info)
    if (cant) throw new Error(cant)
    const editAnywhere = editsAnywhere(...switchesOf(chat))
    if (!machine.canSandbox && !editAnywhere && UNSANDBOXED_NEEDS_EDIT_ANYWHERE) {
      // Why, beside the same words: refusedForSandbox matches them exactly (protocol.ts sends it as detail).
      throw Object.assign(new Error(SANDBOX_REFUSAL), machine.whyNoSandbox && { detail: machine.whyNoSandbox })
    }
    return { run, roleRun, editAnywhere }
  }
  // Why the chat can't start a turn now, or undefined if it can: asked before something is taken out to be sent (Edit),
  // or before a waiting queue is tried. Its own model first; only if that can't run, the list an extension picks for
  // the turn (TurnOptions.role), as send would use it.
  const whyCantStart = (chat: Chat) => {
    try {
      startChecks(chat)
      return undefined
    } catch {
      try {
        startChecks(chat, turnOptionsOf(chat).role)
        return undefined
      } catch (error) {
        return messageOf(error)
      }
    }
  }

  // Logs the turn's input and makes the prompt that carries it with the chat's memory. The chat runs from here.
  const logTurn = (chat: Chat, adapter: Adapter, input: TurnInput) => {
    const { text, attachments, reports, continuation, typed } = input
    const rewrite = text ? transformed('transformMessage', chat, withModePrefixes(chat, text)) : text
    const message = withAttachments(rewrite, attachments)
    const zoomable = takesMcp(adapter.id)
    const view = viewOf(chat, messagesOf(chat.entries), zoomable)
    chat.seen = messageEntries(chat.entries)
    const parts = continuation ? continuationParts(view, withModePrefixes(chat, continuation)) : seededParts(view, message, reports)
    const prompt = parts.map((part) => part.text).join('\n\n')
    const memoryPart = memoryInstructionsPart(view)
    const at = now().toISOString()
    if (!continuation) {
      chat.produced = false
      for (const { text, report } of reports) append(chat, { at, type: 'worker.report', text, ...report })
      const messages: Typed[] = typed?.length ? typed : text || attachments.length || !reports.length ? [{ text, attachments }] : []
      for (const m of messages) {
        const { text, attachments, from, modes } = m
        append(chat, { at, type: 'user.message', text, ...(attachments?.length && { attachments }), ...(from !== undefined && { from }), ...(modes && { modes }) })
      }
    }
    chat.turn = { text: '', tools: [] }
    chat.cutOff = undefined
    setStatus(chat, 'running')
    const started = { chat: detailOf(chat), text: continuation ?? text, continued: continuation !== undefined }
    callExtensions('onTurnStarted', (extension, context) => extension.onTurnStarted!(started, context))
    return { prompt, zoomable, parts, memoryPart, rewritten: !continuation && rewrite !== text }
  }

  // What the session is told, and the folders it reaches.
  const planSession = (chat: Chat, workDir: string, zoomable: boolean, editAnywhere: boolean, listing = false) => {
    const parts = listing ? deps.instructionPartsOf(chat, zoomable, true) : deps.instructionPartsOf(chat, zoomable)
    const { items } = parts
    const readFiles = items.flatMap((item) => (item.binary ? [item.path] : []))
    const attachmentsDir = attachmentsDirOf(chat)
    const folders = items.flatMap((item) => (item.section === 'folders' ? [item.path] : []))
    const repos = items.flatMap((item) => (item.section === 'folders' && item.git ? [item.path] : []))
    const places = placesOf(items)
    const base = editAnywhere ? undefined : sandboxIn(workDir)
    const access = placeAccess(places, home, garage)
    const sandbox = base && {
      ...base,
      writable: [...base.writable, ...access.writable],
      ...(access.readOnly.length && { readOnly: access.readOnly }),
    }
    return { workDir, parts, readFiles, attachmentsDir, folders, repos, places, sandbox }
  }

  // The turn's session, once its checkouts are ready: where it runs (sessionPlaceOf), how each event it sends is handled
  // (sessionEvents), and starting it. Its session and tools live here, one per turn.
  const openSession = (chat: Chat, plan: TurnPlan, checkouts: Checkout[], copies: Record<string, string>) => {
    const { run, adapter, prompt, zoomable, attachments, workDir, readFiles } = plan
    const { cwd, instructions, sections, extraDirs, jail, folderPlaces } = sessionPlaceOf(plan, checkouts, copies)
    deps.turnFiles?.opened(chat, cwd, fileRootsOf(plan, checkouts, copies))
    // Read at each request, so a switch flipped mid-turn counts at once. Folder modes count from the next turn, as
    // the sandbox does.
    const { readOnly } = plan
    const permissionsOf = () => ({
      cwd,
      workDir,
      sandboxed: !!jail,
      switches: switchesOf(chat),
      home,
      garage,
      folders: folderPlaces,
      ...(readOnly && { readOnly }),
    })
    const events = sessionEvents(chat, adapter.id, permissionsOf)
    liveEvents.set(chat, events)
    try {
      const key = zoomable ? grantMcp(chat.info.id) : undefined
      chat.mcpToken = key?.token
      const url = mcpUrl()
      const kotharMcp = url && key ? { url, ...key } : undefined
      // The key's folder is kept from every sandbox but this session's own.
      const sandbox = jail && key?.dir ? { ...jail, own: key.dir } : jail
      const { model, thinking } = run ?? {}
      const mcpServers = adapter.kotharMcp ? extensionServers(chat, workDir, jail !== undefined) : []
      const images = imagesFor(adapter, attachments)
      const options = {
        cwd,
        instructions,
        ...(extraDirs.length && { extraDirs }),
        ...(readFiles.length && { readFiles }),
        ...accounts.sessionFor(adapter.id),
        ...(kotharMcp && { kotharMcp }),
        ...(mcpServers.length && { mcpServers }),
        ...(model && { model }),
        ...(thinking && { thinking }),
        ...(sandbox && { sandbox }),
        ...(readOnly && { readOnly: true }),
        ...deps.engineToolsFor?.(chat, adapter.id),
      }
      chat.account = accounts.activeOf(adapter.id)
      chat.runEngine = adapter.id
      chat.runModel = model
      chat.sentTurn = randomBytes(6).toString('hex')
      const { sent } = plan
      if (deps.turnSent && sent) {
        deps.turnSent(chat, {
          kind: 'turn',
          turn: chat.sentTurn,
          instructions: sections,
          prompt: sent.parts,
          rewritten: sent.rewritten,
          continued: sent.continued,
          engine: adapter.id,
          ...(model && { model }),
          ...(thinking && { thinking }),
          ...(chat.account && { account: chat.account }),
          sandboxed: !!jail,
          ...(readOnly && { readOnly: { ...readOnly, ...(sent.readOnlyBy && { by: sent.readOnlyBy }) } }),
          ...(sent.role && { role: sent.role }),
          kotharMcp: !!kotharMcp,
          mcpServers: mcpServers.map((server) => server.name),
          images: images?.length ?? 0,
          ...(options.tools && { engineTools: { off: options.tools.off, ...(options.noTools && { none: true as const }) } }),
        })
      }
      if (sent && !sent.continued) recordTurnChanges(chat, sent, readOnly)
      const session = adapter.start(machine, options, events.emit)
      events.ref.session = session
      if (chat.status === 'idle') return session.close()
      chat.session = session
      if (canSteer(chat)) broadcastStatus(chat)
      session.prompt(prompt, images)
    } catch (error) {
      if (chat.status === 'idle') return
      endTurn(chat, { at: now().toISOString(), type: 'turn.completed', error: String(error) })
    }
  }

  // Handles the events one session sends for chat: tools tracked for the turn summary, text streamed and saved, steers,
  // limits, questions, and permission requests answered by the core's rules, then extensions, else the user. Events
  // from any other session than ref.session (an older turn's, or one that never became the chat's) are dropped.
  const sessionEvents = (chat: Chat, engine: string, permissionsOf: () => Parameters<typeof verdictOf>[1]) => {
    const ref: { session?: Session } = {}
    // Where each tool sits in chat.turn.tools, counting from 1.
    const toolIds = new Map<string, number>()
    // Engine events arrive from an adapter's stdout handler, where a throw would take the whole app down. A write
    // that fails (the chat's folder was deleted under it, say) is reported instead; with the folder gone, the chat's
    // session stops.
    const guarded = (run: () => void) => {
      try {
        run()
      } catch (error) {
        lostChat(chat, error)
      }
    }
    const handleEvent = (sent: EngineEvent) => {
      if (chat.session !== ref.session) return
      // A tool result's pictures go to the chat's folder first, so extensions, the log and the window get paths.
      const event: EngineEvent =
        sent.type === 'tool.completed' && sent.images
          ? (({ images, ...rest }) => {
              const saved = saveToolImages(chat.dir, sent.toolId, images ?? [])
              return saved.length ? { ...rest, images: saved } : rest
            })(sent)
          : sent.type === 'tool.started'
            ? scrubForgetCall(sent)
            : sent
      const at = now().toISOString()
      for (const extension of watchersOf('onEvent')) callExtension(extension, () => extension.onEvent!(detailOf(chat), event, contextOf(extension)))
      if (event.type === 'tools.listed') return deps.toolsListed?.(engine, event.names)
      if (event.type === 'turn.usage') return deps.usage?.(chat, event.usage, engine, chat.sentTurn)
      // Where the account's limits stand is the account's, not the chat's: never in its log.
      if (event.type === 'usage.updated') return deps.limits?.(engine, chat.account, event.windows)
      if (event.type === 'tool.started') {
        const { name, kind, summary, path } = event
        if (kind === 'edit' && path !== undefined) deps.turnFiles?.edit(chat, path)
        if (kind === 'shell') deps.turnFiles?.command(chat)
        chat.turn?.tools.push({ name, kind, summary, ...(path !== undefined && { path }) })
        toolIds.set(event.toolId, chat.turn?.tools.length ?? 0)
      }
      if (event.type === 'tool.completed' && event.isError) {
        const tool = chat.turn?.tools[(toolIds.get(event.toolId) ?? 0) - 1]
        if (tool) tool.isError = true
      }
      if ((event.type === 'turn.completed' || event.type === 'session.ended') && event.errorKind === 'auth') deps.signedOut?.(engine, chat.account)
      if ((event.type === 'turn.completed' || event.type === 'session.ended') && event.errorKind === 'network') deps.reached?.(false)
      if (event.type === 'turn.completed' && !event.error) deps.reached?.(true)
      if (event.type === 'turn.completed' || event.type === 'session.ended') return endTurn(chat, { at, ...event })
      if (event.type === 'steer.landed') return landSteer(chat, event.id, at)
      if (event.type === 'steer.returned') return unsteer(chat, event.id)
      if (['text.delta', 'text.completed', 'thinking.delta', 'tool.started'].includes(event.type)) chat.produced = true
      if (event.type === 'text.delta') {
        chat.unsavedText += event.text
        streamed.add(chat.info.id, chat.dir, event.text)
        broadcast({ type: 'chat.delta', chatId: chat.info.id, text: event.text })
        return
      }
      if (event.type === 'thinking.delta') {
        broadcast({ type: 'chat.thinking', chatId: chat.info.id, text: event.text })
        return
      }
      if (event.type === 'text.completed') {
        chat.unsavedText = ''
        return completeText(chat, at, event.text)
      }
      if (event.type === 'permission.requested') {
        // The server the card may offer to always allow; kept with the request, so respond can save it.
        const sshHost = trustableSshHost(event, permissionsOf())
        append(chat, { at, ...event, ...(sshHost && { sshHost }) })
        if (sshHost) sshHostsAsked.set(event.requestId, sshHost)
      } else if (event.type === 'tool.completed') {
        const frame = deps.frameOf?.(chat, event.toolId)
        append(chat, { at, ...event, ...(frame && { frame }) })
      } else append(chat, { at, ...event })
      if (event.type === 'limit.reached') {
        const { message, resetsAt } = event
        chat.limit ??= { message, ...(resetsAt && { resetsAt }) }
        // An engine may wait out the limit; an extension that reacts to it gets the chat idle.
        if (limitWatchers().length) interrupt(chat, false, false)
        return
      }
      if (event.type === 'question.asked') {
        chat.pendingRequests.set(event.requestId, 'question')
        return setStatus(chat, 'waiting')
      }
      if (event.type !== 'permission.requested') return
      if (event.kind === 'edit' && event.path !== undefined) {
        const tool = chat.turn?.tools[(toolIds.get(event.toolId ?? '') ?? 0) - 1]
        if (tool && tool.path === undefined) tool.path = event.path
        deps.turnFiles?.edit(chat, event.path)
      }
      const { requestId } = event
      const settle = (verdict: RuledVerdict | undefined) => {
        if (!verdict) {
          chat.pendingRequests.set(requestId, 'permission')
          asked.set(requestId, event)
          return setStatus(chat, 'waiting')
        }
        chat.pendingRequests.delete(requestId)
        sshHostsAsked.delete(requestId)
        const resolvedAt = now().toISOString()
        append(chat, { at: resolvedAt, type: 'permission.resolved', requestId, allow: verdict.allow, auto: true })
        recordPermission(chat, event, verdict.allow, verdict.rule, verdict.message)
        respondTo(ref.session, requestId, verdict)
      }
      // Asked of the user alone (forget, review_subagent): no rule or extension answers it. Allow all does, since it
      // approves everything; in a read-only turn the card still asks.
      if (userOnly.delete(requestId)) {
        const { switches, readOnly } = permissionsOf()
        return settle(!readOnly && allowsAll(...switches) ? { allow: true, rule: ALLOW_ALL_RULE } : undefined)
      }
      // The freeze log (freeze-log.ts) names this step, the tool and the command's length if this check never ends.
      const checked = doingEvent('checking a command', chat.info.id, event)
      let own: ReturnType<typeof decide>
      try {
        own = decide(event, permissionsOf())
      } finally {
        checked()
      }
      // The core's denials stand, and so does Allow all; otherwise an extension's policy goes first.
      if (own?.allow === false || own?.rule === ALLOW_ALL_RULE) return settle(own)
      const fromExtensions = extensionVerdict(event, chat)
      if (!(fromExtensions instanceof Promise)) return settle(fromExtensions ?? own)
      // Pending, so the user can still answer it while an extension decides; whoever answers first wins.
      chat.pendingRequests.set(requestId, 'permission')
      void fromExtensions.then((verdict) => {
        if (chat.session !== ref.session || chat.pendingRequests.get(requestId) !== 'permission') return
        guarded(() => settle(verdict ?? own))
      })
    }
    const emit = (event: EngineEvent) => {
      const handled = doingEvent('handling engine output', chat.info.id, event)
      try {
        guarded(() => handleEvent(event))
      } finally {
        handled()
      }
    }
    // An extension's request (host.requestPermission), raised in this session as if the engine had: the core's rules,
    // extensions' policies, else the user's card, and the Activity record. changes: what it does may change something,
    // so a read-only turn refuses it.
    // ask.userOnly: only the user answers it, or Allow all outside a read-only turn (forget, review_subagent); a read-only
    // turn doesn't refuse it. requestId: the caller's own id for it.
    const ask = (request: Omit<PermissionRequest, 'type' | 'requestId'>, changes: boolean, options: AskOptions = {}) =>
      new Promise<RuledVerdict>((resolve) => {
        const requestId = options.requestId ?? `x-${randomBytes(6).toString('hex')}`
        const event = { type: 'permission.requested' as const, ...request, requestId }
        const readOnly = permissionsOf().readOnly
        if (options.userOnly) userOnly.add(requestId)
        else if (readOnly && changes) {
          const message = readOnly.reason?.trim() || READ_ONLY_REASON
          recordPermission(chat, event, false, 'Read-only turn', message)
          return resolve({ allow: false, message, rule: 'Read-only turn' })
        }
        extensionAsks.set(event.requestId, { chat, resolve })
        emit(event)
      })
    // A question Kothar asks in this session (ask_user, host.askUser), shown as the engine's own questions are.
    const askQuestions = (questions: Question[]) =>
      new Promise<Answers | undefined>((resolve) => {
        const requestId = `q-${randomBytes(6).toString('hex')}`
        ownQuestions.set(requestId, { chat, resolve })
        emit({ type: 'question.asked', requestId, questions })
      })
    return { ref, emit, ask, askQuestions }
  }

  const offline = () => deps.offline?.() === true

  // The queue and steering (turn-queue.ts).
  const { editQueued, letGo, imagesFor, canSteer, takesIn, steer, landSteer, unsteer, setQueue, sendQueue, startWaitingWorkers, resumeQueues, resumeBlocked, enqueue } = openTurnQueue({
    chats,
    broadcast,
    append,
    updateChat,
    adapterFor,
    isQuitting,
    checkActive,
    turnSent: deps.turnSent,
    activity: deps.activity,
    workerLimit: deps.workerLimit,
    offline,
    send: (chat, text, attachments, reports, continuation, typed) => send(chat, text, attachments, reports, continuation, typed),
    transformed,
    withModePrefixes,
    whyCantStart: (chat) => whyCantStart(chat),
  })

  // byUser: typed by the user (protocol.ts chat.send), so it can be edited while it waits; not an agent's deliver.
  // sent: the modes it was sent with, for one that arrives late (chat.send's modes); the picked ones are left alone then.
  // Returns whether it was steered into the running turn.
  const sendMessage = (chat: Chat, rawText: unknown, uploads: unknown, steering = false, byUser = false, sent?: unknown): boolean => {
    const withModes = deps.extensions.filter((e) => e.composerToggles?.length && deps.isOn(e))
    const own = sent === undefined ? undefined : sentModes(sent, withModes)
    if (uploads !== undefined && !Array.isArray(uploads)) throw new Error('Attachments must be a list')
    // Checked in full before anything is saved, each file against the largest attachment in Settings. A file streamed
    // ahead (uploadId) is moved into place, never read.
    const files = (uploads ?? []).map((upload: Record<string, unknown> | undefined) => {
      const { name, mimeType, base64, uploadId } = upload ?? {}
      if (typeof name !== 'string' || typeof mimeType !== 'string' || (typeof base64 !== 'string' && typeof uploadId !== 'string')) {
        throw new Error('Each attachment needs a name, a type and its contents')
      }
      const type = mimeType || 'application/octet-stream'
      const limit = deps.attachmentLimit()
      const checkSize = (size: number) => {
        const tooBig = tooBigReason(name, size, limit)
        if (tooBig) throw new Error(tooBig)
      }
      if (typeof base64 === 'string') {
        const bytes = Buffer.from(base64, 'base64')
        checkSize(bytes.length)
        return { name, mimeType: type, size: bytes.length, uploadId: undefined as string | undefined, save: (path: string) => writeFileSync(path, bytes, { flag: 'wx' }) }
      }
      const size = deps.uploads.sizeOf(uploadId)
      if (size === undefined) throw new Error(`${name} is no longer waiting to be sent. Attach it again`)
      checkSize(size)
      return { name, mimeType: type, size, uploadId: String(uploadId), save: (path: string) => deps.uploads.take(uploadId, path) }
    })
    const text = typeof rawText === 'string' && rawText.trim() ? rawText : ''
    if (!text && !files.length) throw new Error('Message is empty')

    const dir = attachmentsDirOf(chat)
    if (files.length) mkdirSync(dir, { recursive: true })
    // Each saved file's upload, so a message the core refuses gives its files back to be sent again.
    const taken = new Map<string, string>()
    const attachments = files.map(({ name, mimeType, size, uploadId, save }): Attachment => {
      // oxlint-disable-next-line no-control-regex -- strips control characters from file names on purpose
      const clean = basename(name).replace(/[\x00-\x1f\x7f\\]/g, '').replace(/^[.\s]+/, '').trim() || 'attachment'
      const dot = clean.lastIndexOf('.')
      const [stem, extension] = dot > 0 ? [clean.slice(0, dot), clean.slice(dot)] : [clean, '']
      for (let copy = 1; ; copy++) {
        const path = join(dir, copy === 1 ? clean : `${stem}-${copy}${extension}`)
        try {
          save(path)
          if (uploadId !== undefined) taken.set(path, uploadId)
          return { name, path, mimeType, size }
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
      }
    })
    // The mode picked in the composer goes with this message, and only this one: once it's taken, the composer is back
    // to no mode. The extensions it's taken from are those on for the chat, so a mode left waiting while its extension
    // is off stays picked.
    const picked = own ? [] : pickedModes(chat.info, withModes)
    const modes = own ?? picked.map(({ extension, toggle }) => modeKey(extension.id, toggle.id))
    // Taken before the turn starts, so the composer is already back to no mode while it runs; put back if the message
    // couldn't be sent.
    const before = chat.info.toggles
    const setModes = (toggles: typeof before) => {
      if (!picked.length) return
      updateChat(chat, { toggles })
      deps.modesTaken?.(chat)
    }
    const takeModes = () => {
      let toggles = chat.info.toggles
      for (const { extension, toggle } of picked) toggles = withToggle({ toggles }, extension, toggle, false)
      setModes(toggles)
    }
    try {
      const message = { text, ...(attachments.length && { attachments }), ...(modes.length && { modes }), ...(byUser && { byUser: true as const }) }
      // A chat held after its turn queues the message first, so it runs once the extension lets go.
      takeModes()
      if (chat.held) {
        enqueue(chat, message)
        for (const extensionId of [...chat.waits.keys()]) answerWait(chat, extensionId, { message: text })
        return false
      }
      // A message sent while extensions wait on the user answers them too; it still goes to the agent.
      for (const extensionId of chat.waits.keys()) answerWait(chat, extensionId, { message: text })
      if (steering && takesIn(chat, message)) {
        checkActive(chat)
        steer(chat, message)
        return true
      }
      enqueue(chat, message)
      return false
    } catch (error) {
      setModes(before)
      for (const { path } of attachments) {
        const uploadId = taken.get(path)
        if (uploadId !== undefined) deps.uploads.putBack(uploadId, path)
        rmSync(path, { force: true })
      }
      throw error
    }
  }

  // asked: a Stop from the user, a lead or an extension, rather than Kothar's own (a usage limit an extension takes on).
  const interrupt = (chat: Chat, force: boolean, asked = true) => {
    // Stop on a finished worker kept for its subagents: they stop and go with it, and its lead hears so.
    if (asked && chat.awaitingChildren && chat.status === 'idle' && !chat.session && !chat.held) return stopAwaiting(chat)
    // Stop on a worker a restart cut off: nothing runs and its lead was told, so it goes, its changes left for review.
    if (asked && chat.cutOff && chat.status === 'idle' && !chat.session && !chat.queue.length) return leave(chat)
    if (asked && (chat.status !== 'idle' || chat.held)) chat.stopAsked = true
    // Stop on a chat an extension holds after its turn: nothing runs, so it ends now.
    if (chat.held && !chat.session) return release(chat, true)
    if (!chat.session && (chat.status === 'running' || chat.status === 'stopping')) return forceStop(chat)
    if (!chat.session) return
    if (force) return forceStop(chat)
    if (chat.status === 'stopping') return
    setStatus(chat, 'stopping')
    chat.stopTimer = setTimeout(() => forceStop(chat), stopGraceMs)
    chat.session.interrupt()
  }

  // Whether a card was answered already, here or in another window: its request is no longer pending and the log has
  // its answer. A second window a step behind can still click it; that click is told so quietly (protocol.ts) rather
  // than refused with an error.
  const answeredAlready = (chat: Chat, requestId: string, kind: 'permission' | 'question') => {
    if (chat.session && chat.pendingRequests.get(requestId) === kind) return false
    const type = kind === 'question' ? 'question.resolved' : 'permission.resolved'
    return chat.entries.findLastIndex((e) => e.type === type && e.requestId === requestId) >= 0
  }

  const settle = (chat: Chat, entry: Extract<ChatEntry, { type: 'permission.resolved' | 'question.resolved' }>) => {
    const kind = entry.type === 'question.resolved' ? 'question' : 'permission'
    if (!chat.session || chat.pendingRequests.get(entry.requestId) !== kind) {
      // No id: the user reads this, and it means nothing to them.
      throw new Error(`No pending ${kind === 'question' ? kind : 'permission request'}: it isn't waiting for an answer any more`)
    }
    chat.pendingRequests.delete(entry.requestId)
    append(chat, entry)
    if (chat.pendingRequests.size === 0 && chat.waits.size === 0) setStatus(chat, 'running')
    return chat.session
  }

  const respond = (chat: Chat, requestId: string, allow: boolean) => {
    const entry = { at: now().toISOString(), type: 'permission.resolved' as const, requestId, allow }
    respondTo(settle(chat, entry), requestId, { allow, rule: 'You' })
    const request = asked.get(requestId)
    asked.delete(requestId)
    sshHostsAsked.delete(requestId)
    if (request) recordPermission(chat, request, allow, 'You')
  }

  const answer = (chat: Chat, requestId: string, answers: unknown) => {
    const valid = (list: unknown) => Array.isArray(list) && list.every((text) => typeof text === 'string')
    const isObject = typeof answers === 'object' && answers !== null && !Array.isArray(answers)
    if (answers !== undefined && !(isObject && Object.values(answers).every(valid))) {
      throw new Error('Answers must give each question a list of choices')
    }
    const given = answers as Answers | undefined
    const entry = { at: now().toISOString(), type: 'question.resolved' as const, requestId }
    const session = settle(chat, { ...entry, ...(given && { answers: given }) })
    const own = ownQuestions.get(requestId)
    if (!own) return session.answer?.(requestId, given)
    ownQuestions.delete(requestId)
    own.resolve(given)
  }

  // Resolves once no chat has a session, as when Kothar quits.
  const whenAllStopped = () =>
    allStopped() ? Promise.resolve() : new Promise<void>((resolve) => allStoppedWaiters.push(resolve))

  // host.requestPermission: only while the chat has a session to ask in.
  const requestPermission = (chat: Chat, request: Omit<PermissionRequest, 'type' | 'requestId'>, changes: boolean, options?: AskOptions) => {
    const events = liveEvents.get(chat)
    if (!chat.session || !events || events.ref.session !== chat.session) {
      return Promise.reject(new Error(`${chat.info.name} has no turn running to ask in`))
    }
    return events.ask(request, changes, options)
  }

  // ask_user and host.askUser: only while the chat has a session to ask in. Resolves undefined when it goes unanswered.
  const askQuestions = (chat: Chat, questions: Question[]) => {
    const events = liveEvents.get(chat)
    if (!chat.session || !events || events.ref.session !== chat.session) {
      return Promise.reject(new Error(`${chat.info.name} has no turn running to ask in`))
    }
    return events.askQuestions(questions)
  }

  // The instructions the chat's next session would get, in labelled parts, without starting anything (Settings → Tools
  // and context): as a turn joins them, with each git folder's worktree as saved, or where it would be made.
  const previewSections = (chat: Chat) => {
    let workDir: string
    try {
      workDir = workDirOf(chat)
    } catch {
      // No work folder chosen yet: counted at where it would be named.
      workDir = join('work', chat.info.id)
    }
    const zoomable = takesMcp(chat.info.engine)
    const plan = planSession(chat, workDir, zoomable, editsAnywhere(...switchesOf(chat)), true)
    const saved = chainOf(chat)[0]?.info.worktrees ?? {}
    const checkouts = plan.repos.map((folder): Checkout => ({
      folder,
      worktree: saved[folder] ?? { path: join(workDir, basename(folder)), branch: `kothar/${basename(folder)}` },
      writable: [],
      readOnly: [],
    }))
    return sessionPlaceOf(plan, checkouts).sections
  }

  return {
    previewSections,
    // The SSH server a pending request's card offers to always allow, if any.
    sshHostAsked: (chat: Chat, requestId: string) =>
      chat.pendingRequests.get(requestId) === 'permission' ? sshHostsAsked.get(requestId) : undefined,
    requestPermission,
    askQuestions,
    startWaitingWorkers,
    settleAwaiting,
    send,
    sendMessage,
    enqueue,
    deliver,
    whyCantStart,
    setQueue,
    editQueued,
    letGo,
    resumeQueues,
    resumeBlocked,
    canSteer,
    interrupt,
    respond,
    answer,
    answeredAlready,
    retry,
    retryFailed,
    continueTurn,
    setStatus,
    setWait,
    waitsOf,
    stopSession,
    whenAllStopped,
  }
}
