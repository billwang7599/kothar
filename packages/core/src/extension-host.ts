// What each extension gets from Kothar: its host (ExtensionHost) and context, made once per loaded copy of it and kept, plus
// the commands it starts with host.spawn. The core passes in everything a host reaches as plain functions; nothing here
// keeps chats or settings.
import { checkedActivity, type Activity } from './activity.ts'
import { inputSummary, openToolSteps, readableInput } from './activity-steps.ts'
import { questionsFrom } from './ask-user.ts'
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import type {
  ChatDetail,
  ChatUsage,
  Extension,
  ExtensionAction,
  ExtensionContext,
  ExtensionHost,
  ExtensionNoteCard,
  ExtensionNoteCardButton,
  ExtensionPermissionAnswer,
  ExtensionReport,
  ExtensionTool,
  ExtensionRun,
  ExtensionStorage,
  ExtensionStoredFile,
  ExtensionUse,
  ExtensionValues,
  ExtensionWait,
  PermissionRequest,
  SpaceDetail,
  SubagentReviewAction,
  SubagentReviewResult,
} from '@kothar/extension-api'
import type { openAccounts } from './accounts.ts'
import { isLive, keepsMode, modeKey, toggleOf, withOnly } from './composer-toggles.ts'
import { hostOfCopy, isReplaced, ofCopy, usesOfCopy } from './extension-copy.ts'
import { guardHost, refusalOf, TOOL_USES } from './extension-uses.ts'
import { iconRef } from './icons.ts'
import { summaryOf, workerName } from './kothar-mcp.ts'
import { messagesOf } from './memory.ts'
import { messageAt } from './message-actions.ts'
import type { Answers, ChangeItem, Machine, ChatEntry, ChatInfo, ChatStatus, CompletionRequest, CoreMessage, Question, WorkerReport } from './shared.ts'
import { accountName, estimateTokens, formatTokens, withoutBidiControls } from './shared.ts'
import { timeWords } from './time-words.ts'
import { dropSaves, landSaves, savedFile, writeFileLater } from './safe-save.ts'
import { isOffered } from './tool-offered.ts'
import { messageOf, within, writeFileAtomic } from './util.ts'

// host.reviewSubagent's actions, and how its Activity row words each.
const REVIEW_ACTIONS: readonly unknown[] = ['merge', 'squash', 'keep', 'discard', 'done'] satisfies SubagentReviewAction[]
const REVIEW_VERBS: Record<SubagentReviewAction, string> = { merge: 'Merged', squash: 'Squashed', keep: 'Kept', discard: 'Discarded', done: 'Finished with' }

// A note in the transcript (host.note) and its card, cut to what a line shows; its action is kept to what a click
// would send.
const NOTE_CHARS = 1000
const CARD_CHARS = { title: 120, badge: 30, detail: 60 }
const NOTE_ACTION_BYTES = 4000

function noteAction(action: unknown, panel: string | undefined): ExtensionAction {
  if (panel === undefined) throw new Error('A note’s action goes to one of the extension’s panels: give its panel too')
  const name = (action as { name?: unknown } | null)?.name
  if (typeof name !== 'string' || !name) throw new Error('A note’s action needs a name')
  const json = JSON.stringify(action)
  if (json.length > NOTE_ACTION_BYTES) throw new Error(`A note’s action is at most ${NOTE_ACTION_BYTES} characters of JSON`)
  const { value } = JSON.parse(json) as ExtensionAction
  return { name, ...(value !== undefined && { value }) }
}

const CARD_BUTTONS = 3
const BUTTON_CHARS = { label: 40, hint: 120, keys: 40 }

const oneLine = (value: unknown, max: number) => (value === undefined ? undefined : String(value).replace(/\s+/g, ' ').trim().slice(0, max))

// An asked permission's own button labels (host.requestPermission), checked.
function askButtons(buttons: unknown): NonNullable<PermissionRequest['buttons']> {
  const given = (buttons ?? {}) as Record<string, unknown>
  const allow = oneLine(given.allow, BUTTON_CHARS.label)
  const deny = oneLine(given.deny, BUTTON_CHARS.label)
  if (!allow || !deny) throw new Error('A permission request’s buttons need an allow and a deny label')
  return { allow, deny, ...(given.danger === true && { danger: true }) }
}

// A card's icon buttons: each goes to one of the extension's panels (the note's when it names none), with one of its
// icons, Kothar's or its own.
function cardButtons(buttons: unknown, extension: Pick<Extension, 'name' | 'panels' | 'icons'>, notePanel: string | undefined): ExtensionNoteCardButton[] {
  if (!Array.isArray(buttons)) throw new Error('A note card’s buttons are a list')
  if (buttons.length > CARD_BUTTONS) throw new Error(`A note card has at most ${CARD_BUTTONS} buttons`)
  return buttons.map((button) => {
    const given = (button ?? {}) as Record<string, unknown>
    const label = oneLine(given.label, BUTTON_CHARS.label)
    if (!label) throw new Error('A note card’s button needs a label')
    const icon = iconRef(extension, given.icon)
    if (!icon) throw new Error(`A note card’s button needs an icon, one of Kothar’s or ${extension.name}’s own`)
    const panel = given.panel === undefined ? notePanel : String(given.panel)
    if (panel === undefined) throw new Error('A note card’s button goes to one of the extension’s panels: give its panel, or the note’s')
    if (!extension.panels?.some((p) => p.id === panel)) throw new Error(`${extension.name} has no panel "${panel}"`)
    const hint = oneLine(given.hint, BUTTON_CHARS.hint)
    // The window decides whether they're usable (actions-list.tsx usableKeys); here they're only a short string.
    const keys = oneLine(given.keys, BUTTON_CHARS.keys)
    return {
      label,
      icon,
      action: noteAction(given.action, panel),
      ...(given.panel !== undefined && { panel }),
      ...(given.open === false && { open: false }),
      ...(hint && { hint }),
      ...(keys && { keys }),
    }
  })
}

function noteCard(card: unknown, extension: Pick<Extension, 'name' | 'panels' | 'icons'>, panel: string | undefined): ExtensionNoteCard {
  const given = card as Record<string, unknown> | null
  const field = (key: keyof typeof CARD_CHARS) => oneLine(given?.[key], CARD_CHARS[key])
  const title = field('title')
  if (!title) throw new Error('A note’s card needs a title')
  const badge = field('badge')
  const detail = field('detail')
  const buttons = given?.buttons === undefined ? undefined : cardButtons(given.buttons, extension, panel)
  return { title, ...(badge && { badge }), ...(detail && { detail }), ...(buttons?.length && { buttons }) }
}

// A note's live card: one of the extension's noteViews, for a key of at most 200 characters.
function noteView(extension: Extension, view: unknown): { id: string; key: string } {
  const { id, key } = (view ?? {}) as Record<string, unknown>
  if (typeof id !== 'string' || !extension.noteViews?.some((v) => v.id === id)) {
    throw new Error(`${extension.name} has no note view "${String(id)}"`)
  }
  if (typeof key !== 'string' || !key || key.length > 200) throw new Error('A note view’s key is text of 1 to 200 characters')
  return { id, key }
}

// What an extension reports it changed (host.changed), checked and cut to what the changes line shows. 'file' is the
// core's own kind, so an extension's never passes for a file it didn't diff.
const CHANGE_KIND_CHARS = 40
const CHANGE_LABEL_CHARS = 300
const CHANGE_DETAIL_CHARS = 60
function changeItem(extension: Extension, given: unknown): ChangeItem {
  const change = (given ?? {}) as Record<string, unknown>
  const text = (key: string, max: number) => (typeof change[key] === 'string' ? (change[key] as string).trim().slice(0, max) : '')
  const kind = text('kind', CHANGE_KIND_CHARS).toLowerCase()
  if (!kind) throw new Error('A change needs a kind, such as "note"')
  if (kind === 'file') throw new Error('Files are Kothar’s own changes: report what your extension changed, such as a note')
  const label = text('label', CHANGE_LABEL_CHARS)
  if (!label) throw new Error('A change needs a label naming what changed')
  const plural = text('plural', CHANGE_KIND_CHARS)
  const detail = text('detail', CHANGE_DETAIL_CHARS)
  const whole = (key: string) => {
    const value = change[key]
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : undefined
  }
  const count = whole('count')
  const added = whole('added')
  const removed = whole('removed')
  const panel = change.panel
  if (panel !== undefined && (typeof panel !== 'string' || !extension.panels?.some((p) => p.id === panel))) {
    throw new Error(`${extension.name} has no panel "${String(panel)}"`)
  }
  const action = change.action === undefined ? undefined : noteAction(change.action, panel as string | undefined)
  const view = change.view === undefined ? undefined : noteView(extension, change.view)
  return {
    kind,
    label,
    extension: extension.id,
    ...(plural && { plural }),
    ...(detail && { detail }),
    ...(count !== undefined && count !== 1 && { count }),
    ...(added !== undefined && { added }),
    ...(removed !== undefined && { removed }),
    ...(typeof panel === 'string' && { panel }),
    ...(action && { action }),
    ...(view && { view }),
  }
}

// An extension's notification (host.notify), cut to what a system notification shows anyway.
const NOTIFY_TITLE_CHARS = 120
const NOTIFY_BODY_CHARS = 400

/** What a host needs of a chat. */
export type HostChat = { info: ChatInfo; dir: string; entries: ChatEntry[]; status: ChatStatus; queue?: readonly unknown[]; ending?: boolean; modes?: Set<string>; startingOwn?: boolean }

type Accounts = ReturnType<typeof openAccounts>
type CreateSpec = Parameters<ExtensionHost['createChat']>[0]
type ChildSpec = Omit<CreateSpec, 'parentId' | 'task' | 'name'> & { name: string }
type Place = { workDir: string; sandbox?: Parameters<Machine['spawn']>[2]['sandbox'] }

export type HostDeps<C extends HostChat> = {
  garage: string
  /** The user's home folder and the clock, as the core has them. */
  home: string
  now: () => Date
  machine: Pick<Machine, 'spawn'>
  /** The core's own files in a chat's folder, which an extension's chat storage can't touch. */
  chatOwnFiles: string[]
  isQuitting: () => boolean

  // Extensions
  extensions: readonly Extension[]
  extensionFor: (id: string) => Extension
  isOn: (extension: Extension) => boolean
  /** Resolves once an extension that's being swapped for its update is in; undefined when it isn't. */
  betweenVersions: (extensionId: string) => Promise<void> | undefined
  valuesOf: (extension: Extension) => ExtensionContext['values']
  /** What a community extension declared it uses, for one with no list of its own copy's; undefined for a built-in one, which isn't guarded. */
  usesOf: (extension: Extension) => ExtensionUse[] | undefined
  /** An extension's error for the user. retrying: it retries on its own, so it shows only in Debug mode (debug-notice.ts). */
  extensionError: (extension: Extension, error: unknown, options?: { retrying?: boolean }) => void
  /** Tells every other extension a space's processes changed (onProcessesChanged). */
  processesChanged: (from: Extension, spaceId: string) => void
  refresh: (extension: Extension, chatId?: string) => void
  /** An agent needed what the extension's setup downloads (host.setupNeeded). */
  setupNeeded: (extension: Extension, problem: unknown) => void
  /** Show token counts: while off, estimateTokens gives undefined, so extensions show no ≈count. */
  tokensShown: () => boolean

  // Chats
  chat: (chatId: string) => C | undefined
  /** The chat, or a throw if there's none. */
  chatFor: (chatId: string) => C
  shown: (chat: C) => boolean
  shownChats: () => C[]
  /** Every chat in the garage, shown or not, with those waiting for an extension that isn't here (their folder only). */
  allChats: () => { info: { id: string }; dir: string }[]
  detailOf: (chat: C) => ChatDetail
  spaceOf: (chat: C) => SpaceDetail
  reachable: (callerId: string, chat: C) => boolean
  // name is checked by the core (a chat needs one).
  createChat: (spec: Pick<CreateSpec, 'folders' | 'files' | 'engine'> & { name: string }) => ChatInfo
  /** What a space made now may do without asking (host.newSpacePermissions). */
  newSpacePermissions: () => { name: string; about: string }
  createChild: (parentId: string, spec: ChildSpec) => ChatInfo
  /** A child with its task as its first message; when that can't be sent, no child is left and it throws why (start-child.ts). */
  startChild: (parentId: string, spec: ChildSpec, task: string) => ChatInfo
  enqueue: (chat: C, message: { text: string; report?: WorkerReport; from?: string }) => void
  interrupt: (chat: C) => void
  /**
   * Decides on a finished subagent's changes in the chat's space, as the buttons under its report do (subagent-review.ts):
   * the note's text, or a throw with the plain-words reason nothing was done.
   */
  reviewSubagent: (chat: C, subagentId: string, action: SubagentReviewAction) => Promise<string>
  retry: (chat: C) => void
  continueTurn: (chat: C, text: string) => void
  append: (chat: C, entry: ChatEntry) => void
  /** An extension's report of what it changed in the chat's turn (host.changed), for the turn's changes line. */
  changed?: (chat: C, item: ChangeItem) => void
  setWait: (chat: C, extensionId: string, wait: ExtensionWait | undefined) => void
  checkWait: (wait: ExtensionWait) => ExtensionWait
  spaceValuesOf: (extension: Extension, chat: C) => ExtensionValues
  setSpaceValue: (extension: Extension, chat: C, key: string, value: unknown) => void
  /** Saves a change to the chat's info (chat.json) and tells the UI. */
  updateChat: (chat: C, change: Partial<ChatInfo>) => void
  /** Whether the extension shapes the chat's sessions: on, and not left out by the chat's setup. */
  /** Adds a file to the chat's own context (the space's files, in its folders panel), as the user adding it there does. */
  addContextFile: (chat: C, path: string) => void
  /** Adds a line to the global AGENTS.md (host.addInstruction): a space keeps no instructions of its own. */
  addInstruction: (text: string) => void
  /** The global AGENTS.md's text (host.globalInstructions), '' for none. */
  globalInstructions: () => string
  /** An extension's permission request (host.requestPermission), raised in the chat's running turn (turn-asks.ts). */
  requestPermission: (
    chat: C,
    request: Omit<PermissionRequest, 'type' | 'requestId'>,
    changes: boolean,
    options: { userOnly: boolean },
  ) => Promise<ExtensionPermissionAnswer>
  /** An extension's questions (host.askUser), raised in the chat's running turn as ask_user's are (turn-asks.ts). */
  askUser: (chat: C, questions: Question[]) => Promise<Answers | undefined>
  /** Where a command an extension starts for a chat runs, and its sandbox. */
  commandPlaceOf: (chat: C) => Promise<Place>

  // The rest of Kothar
  accounts: Pick<Accounts, 'list' | 'use'>
  /** Passes over an engine in model choice until a time, in ms (host.skipEngine). */
  skipEngine: (engine: string, until: number) => void
  /** How the Activity panel names an engine ("Claude Code"); its id when left out. */
  engineName?: (engine: string) => string
  run: () => ExtensionRun
  /** A model call for an extension (host.complete); from: the extension, for the Activity record. */
  complete: (request: CompletionRequest, from: Extension) => Promise<string>
  /** Resolves once Kothar can reach the internet (connectivity.ts, host.whenOnline). */
  whenOnline: () => Promise<void>
  /** The chat's usage and its space's (host.usage). */
  usage: (chat: C) => ChatUsage
  /** Kothar's activity stream (activity.ts): what extensions do through the host is emitted to it. */
  activity: Activity
  /** One of the extension's prompts as it's sent: the user's edit, else its default. */
  promptText: (extension: Extension, id: string) => string
  broadcast: (message: CoreMessage) => void
  /** Every folder the chat's Open in Terminal may open. */
  terminalRoots: (chat: C) => string[]
  openTerminalAt: (path: string) => Promise<void>
  reveal: (path: unknown) => Promise<void>
  openFile: (chat: C, path: unknown, line?: unknown) => Promise<void>
  /** The real path, or the resolved one if it doesn't exist. */
  realOr: (path: string) => string
}

export function openExtensionHosts<C extends HostChat>(deps: HostDeps<C>) {
  const { chatFor, extensionError } = deps
  // By its Extension object, so a copy that was replaced never gets its successor's (extension-copy.ts).
  const hosts = new WeakMap<Extension, ExtensionHost>()
  const usesOf = (extension: Extension) => usesOfCopy(extension) ?? deps.usesOf(extension)
  // The tools each extension calls through host.callTool while the agent's call to one of its own runs, as one step.
  const toolSteps = openToolSteps(deps.activity)

  // What each extension has running from host.spawn, so turning the extension off stops it.
  const spawned = new WeakMap<Extension, Set<{ kill(): void }>>()
  const stopSpawned = (extension: Extension) => {
    for (const proc of spawned.get(extension) ?? []) proc.kill()
  }
  const spawnFor =
    (extension: Extension): ExtensionHost['spawn'] =>
    async (command, args, options = {}) => {
      const check = () => {
        if (deps.isQuitting()) throw new Error('Kothar is quitting')
        if (!deps.isOn(extension) || isReplaced(extension)) throw new Error(`${extension.name} is off`)
      }
      check()
      const chat = options.chat === undefined ? undefined : chatFor(options.chat)
      const place = chat ? await deps.commandPlaceOf(chat) : undefined
      // It may have been turned off meanwhile: nothing would stop this one then.
      check()
      const cwd = options.cwd ?? place?.workDir ?? '/'
      const proc = deps.machine.spawn(command, args, {
        cwd,
        ...(options.env && { env: options.env }),
        ...(place?.sandbox && { sandbox: place.sandbox }),
      })
      const running = spawned.get(extension) ?? new Set()
      spawned.set(extension, running)
      running.add(proc)
      proc.onExit(() => running.delete(proc))
      // Nothing reads its stdin, but some watchers stop when it closes, so it stays open.
      return {
        onOutput: (listener) => proc.onStdout(listener),
        onExit: (listener) => proc.onExit(listener),
        stop: () => proc.kill(),
      }
    }

  const contextOf = (extension: Extension): ExtensionContext => ({ values: deps.valuesOf(extension), host: hostFor(extension) })

  // Capabilities extensions share (host.provide, host.use): by name, each provider in the order it provided. use gets
  // the first that runs.
  const provided = new Map<string, { extension: Extension; api: unknown }[]>()
  const providerOf = (name: string) => provided.get(name)?.find((p) => deps.isOn(p.extension))
  // Tells each running extension that lists the capability in optionalDependencies whether host.use finds it now.
  const capabilityChanged = (name: string, from: Extension) => {
    const enabled = providerOf(name) !== undefined
    for (const other of deps.extensions) {
      if (other === from || !deps.isOn(other) || !other.onDependencyChanged || !other.optionalDependencies?.includes(name)) continue
      try {
        const done = other.onDependencyChanged({ id: name, enabled }, contextOf(other))
        if (done instanceof Promise) done.catch((error) => extensionError(other, error))
      } catch (error) {
        extensionError(other, error)
      }
    }
  }
  // The extension stopped (or is uninstalled): what it provided is withdrawn, and those that use it hear.
  const dropProvided = (extension: Extension) => {
    for (const [name, list] of provided) {
      const kept = list.filter((p) => p.extension !== extension)
      if (kept.length === list.length) continue
      if (kept.length) provided.set(name, kept)
      else provided.delete(name)
      capabilityChanged(name, extension)
    }
  }

  // The extension's tools for a chat: its fixed ones, then those it makes for the chat (toolsFor). A toolsFor that
  // throws shows its error and adds none. listing: only counting them (Extension.toolsFor), no session starting.
  const toolsOf = (extension: Extension, chat: C, listing = false): ExtensionTool[] => {
    const fixed = extension.tools ?? []
    if (!extension.toolsFor) return fixed
    try {
      const made = listing
        ? extension.toolsFor(summaryOf(chat.info), contextOf(extension), { listing: true })
        : extension.toolsFor(summaryOf(chat.info), contextOf(extension))
      if (!Array.isArray(made)) throw new Error('toolsFor must return a list of tools')
      return [...fixed, ...ofCopy(extension, made, 'tool')]
    } catch (error) {
      extensionError(extension, error)
      return fixed
    }
  }
  const hostFor = (extension: Extension): ExtensionHost => {
    const known = hosts.get(extension)
    if (known) return known
    const dir = join(deps.garage, 'extensions', extension.id)
    const chatStorageOf = (chat: { dir: string }) => storageAt(chat.dir, `${extension.name}'s files in this chat`, deps.chatOwnFiles, { whileDirExists: true })
    const host: ExtensionHost = {
      createChat({ name: given, folders, files, engine, parentId, role, quiet, showReport, task, checkout, avoidEngine }) {
        if (task !== undefined && (typeof task !== 'string' || !task.trim())) throw new Error('A subagent’s task is text')
        const name = (given ?? (task === undefined ? '' : workerName(task))) as string
        if (parentId === undefined) {
          if (task !== undefined) throw new Error('Only a subagent (with parentId) takes a task')
          if (role !== undefined) throw new Error('Only a child chat (with parentId) takes a role')
          if (quiet !== undefined) throw new Error('Only a child chat (with parentId) can be quiet')
          if (showReport !== undefined) throw new Error('Only a quiet child chat can show its report')
          if (checkout !== undefined) throw new Error('Only a child chat (with parentId) takes a checkout')
          if (avoidEngine !== undefined) throw new Error('Only a child chat (with parentId) takes avoidEngine')
          return deps.createChat({ name, folders, files, engine })
        }
        if (showReport === true && quiet !== true) throw new Error('Only a quiet child chat can show its report')
        if (avoidEngine !== undefined && (typeof avoidEngine !== 'string' || engine !== undefined)) {
          throw new Error('avoidEngine is an engine id, for a child chat with no engine of its own')
        }
        const shows = quiet === true && showReport === true
        const spec: ChildSpec = {
          name,
          engine,
          role,
          folders,
          files,
          ...(quiet === true && { quiet }),
          ...(shows && { showReport }),
          ...(checkout !== undefined && { checkout }),
          ...(avoidEngine !== undefined && { avoidEngine }),
        }
        // Its task goes as its first message, as spawn_subagent's does; over the limit it waits for a slot (turn.ts).
        const info = task === undefined ? deps.createChild(String(parentId), spec) : deps.startChild(String(parentId), spec, task)
        // Said only now, so one that couldn't start isn't said to have. One still waiting to start is only added.
        const did = deps.chat(info.id)?.queue?.length ? 'Added' : 'Started'
        deps.activity.emit(String(parentId), () => ({
          kind: 'worker',
          by: extension,
          title: `${did} ${quiet === true ? (shows ? 'a quiet subagent, shown in the chat' : 'a quiet subagent') : 'a subagent'}: ${info.name}`,
          ...(role !== undefined && { detail: `On the ${role} model list` }),
          ...(task !== undefined && { sections: [{ label: 'Its task', text: task }] }),
        }))
        return info
      },
      send(chatId, text) {
        const chat = chatFor(chatId)
        deps.enqueue(chat, { text, from: extension.id })
        // A worker's goes under its parent too: a finished worker's chat (and its folder) is removed.
        deps.activity.emit(chat.info.parentId ?? chat.info.id, () => ({
          kind: 'worker',
          by: extension,
          title: `Sent ${chat.info.name} a message`,
          sections: [{ label: 'The message', text: String(text) }],
        }))
      },
      report(chatId, report) {
        const chat = chatFor(chatId)
        const { name, text, error } = (report ?? {}) as Partial<ExtensionReport>
        if (typeof name !== 'string' || !name.trim()) throw new Error('A report needs a name')
        if (typeof text !== 'string') throw new Error('A report needs its text')
        const err = typeof error === 'string' && error ? error : undefined
        deps.enqueue(chat, { text, report: { chatId: extension.id, name: name.trim(), from: extension.id, ...(err && { error: err }) } })
        deps.activity.emit(chat.info.id, () => ({
          kind: 'worker',
          by: extension,
          title: `Reported to the chat: ${name.trim()}`,
          sections: [{ label: 'The report', text }],
        }))
      },
      chats: () => deps.shownChats().map(deps.detailOf),
      chat(chatId) {
        const chat = deps.chat(chatId)
        return chat && deps.shown(chat) ? deps.detailOf(chat) : undefined
      },
      read(chatId, options) {
        const { entries } = chatFor(chatId)
        const last = options?.last
        return last === undefined ? [...entries] : last > 0 ? entries.slice(-last) : []
      },
      space(chatId) {
        const chat = deps.chat(chatId)
        return chat && deps.shown(chat) ? deps.spaceOf(chat) : undefined
      },
      spaceValues: (chatId) => deps.spaceValuesOf(extension, chatFor(chatId)),
      setSpaceValue: (chatId, key, value) => deps.setSpaceValue(extension, chatFor(chatId), String(key), value),
      reaches(callerId, chatId) {
        const chat = deps.chat(String(chatId))
        return !!chat && deps.reachable(String(callerId), chat)
      },
      reachable: (callerId) =>
        deps
          .shownChats()
          .filter((chat) => deps.reachable(String(callerId), chat))
          .map(deps.detailOf),
      interrupt: (chatId) => deps.interrupt(chatFor(chatId)),
      async reviewSubagent(chatId, subagentId, action): Promise<SubagentReviewResult> {
        const chat = deps.chat(String(chatId))
        if (!chat || !deps.shown(chat)) return { ok: false, reason: `There's no chat "${String(chatId)}"` }
        if (!REVIEW_ACTIONS.includes(action)) return { ok: false, reason: 'Merge, squash, keep, discard or done' }
        try {
          const text = await deps.reviewSubagent(chat, String(subagentId), action)
          deps.activity.emit(deps.spaceOf(chat).id, () => ({
            kind: 'worker',
            by: extension,
            title: `${REVIEW_VERBS[action]} a subagent's changes`,
            sections: [{ label: 'What happened', text }],
          }))
          return { ok: true, text }
        } catch (error) {
          return { ok: false, reason: messageOf(error) }
        }
      },
      accounts(engine) {
        const found = deps.accounts.list().find((state) => state.engine === engine)
        if (!found) return undefined
        const list = found.accounts.map((account) => ({
          id: account.id,
          name: accountName(account),
          ...(account.signedIn !== undefined && { signedIn: account.signedIn }),
          ...(account.provider !== undefined && { provider: account.provider }),
        }))
        return { engine, active: found.active, accounts: list }
      },
      useAccount(engine, accountId) {
        deps.accounts.use(engine, accountId)
        const name = deps.engineName?.(engine) ?? engine
        deps.activity.emit(undefined, () => ({ kind: 'account', by: extension, title: `Switched ${name} to the account ${accountId}` }))
      },
      skipEngine(engine, until) {
        const at = Date.parse(String(until))
        if (typeof engine !== 'string' || !engine) throw new Error('skipEngine needs an engine id')
        if (!Number.isFinite(at)) throw new Error(`skipEngine needs an ISO time, not "${String(until)}"`)
        deps.skipEngine(engine, at)
        const over = at <= deps.now().getTime()
        const name = deps.engineName?.(engine) ?? engine
        deps.activity.emit(undefined, () => ({
          kind: 'account',
          by: extension,
          title: over ? `Stopped skipping ${name}` : `Skipped ${name} in model choice until ${new Date(at).toISOString()}`,
        }))
      },
      retry(chatId) {
        const chat = chatFor(chatId)
        deps.retry(chat)
        deps.activity.emit(chat.info.id, () => ({ kind: 'retry', by: extension, title: 'Ran the turn again' }))
      },
      continue(chatId, text) {
        const chat = chatFor(chatId)
        deps.continueTurn(chat, text)
        deps.activity.emit(chat.info.id, () => ({
          kind: 'retry',
          by: extension,
          title: 'Carried the turn on',
          sections: [{ label: 'Sent to carry it on', text: String(text) }],
        }))
      },
      note(chatId, text, options) {
        const panel = options?.panel
        if (panel !== undefined && !extension.panels?.some((p) => p.id === panel)) {
          throw new Error(`${extension.name} has no panel "${panel}"`)
        }
        const action = options?.action === undefined ? undefined : noteAction(options.action, panel)
        const card = options?.card === undefined ? undefined : noteCard(options.card, extension, panel)
        const view = options?.view === undefined ? undefined : noteView(extension, options.view)
        if (view && (card || panel !== undefined)) throw new Error('A note with a view is a card of its own: give it no card or panel')
        const at = deps.now().toISOString()
        deps.append(chatFor(chatId), {
          at,
          type: 'extension.note',
          text: String(text).slice(0, NOTE_CHARS),
          ...(panel !== undefined && { extension: extension.id, panel }),
          ...(action && { action }),
          ...(card && { card }),
          // A card is the extension's even without a panel, so the transcript can say whose it is.
          ...(card && panel === undefined && { extension: extension.id }),
          ...(view && { extension: extension.id, view }),
          ...(options?.replacesError === true && { replacesError: true }),
        })
      },
      changed(chatId, change) {
        deps.changed?.(chatFor(chatId), changeItem(extension, change))
      },
      error: (text, options) => extensionError(extension, String(text), options?.retrying === true ? { retrying: true } : undefined),
      // The UI decides whether it shows (Settings → Appearance → Notifications) and draws it as the system's notification.
      notify({ chatId, title, body }) {
        const chat = chatId === undefined ? undefined : chatFor(String(chatId))
        deps.broadcast({
          type: 'notify',
          extension: extension.id,
          title: String(title).slice(0, NOTIFY_TITLE_CHARS),
          body: String(body ?? '').slice(0, NOTIFY_BODY_CHARS),
          ...(chat && { chatId: chat.info.id }),
        })
      },
      run: deps.run(),
      spawn: spawnFor(extension),
      storage: storageAt(dir, `${extension.name}'s storage`),
      chatStorage: (chatId) => chatStorageOf(chatFor(chatId)),
      estimateTokens: (text) => {
        if (!deps.tokensShown()) return undefined
        const tokens = estimateTokens(String(text ?? ''))
        return { tokens, label: formatTokens(tokens) }
      },
      everyChatStorage: () => deps.allChats().map((chat) => ({ chatId: chat.info.id, storage: chatStorageOf(chat) })),
      home: deps.home,
      now: () => deps.now(),
      time: timeWords(() => deps.now()),
      messages: (chatId) => messagesOf(chatFor(chatId).entries),
      message: (chatId, entry) => messageAt(chatFor(chatId).entries, Number(entry)),
      complete: (request) => deps.complete(request, extension),
      whenOnline: () => deps.whenOnline(),
      usage: (chatId) => deps.usage(chatFor(String(chatId))),
      refresh: (chatId) => deps.refresh(extension, chatId),
      setupNeeded: (problem) => deps.setupNeeded(extension, problem),
      showPanel(chatId, panel) {
        const chat = chatFor(String(chatId))
        const found = extension.panels?.find((p) => p.id === panel)
        if (!found) throw new Error(`${extension.name} has no panel "${panel}"`)
        // A popup would take over the window, so only a dock or a tab opens this way. A header popover opens only from
        // its button.
        if (found.placement === 'popup' || found.placement === 'header' || !deps.isOn(extension)) return
        deps.broadcast({
          type: 'extension.panel.show',
          chatId: chat.info.id,
          extension: extension.id,
          panel: found.id,
          placement: found.placement === 'dock' ? 'dock' : 'tab',
        })
      },
      closePanel(chatId, panel) {
        const chat = chatFor(String(chatId))
        const found = extension.panels?.find((p) => p.id === panel)
        if (!found) throw new Error(`${extension.name} has no panel "${panel}"`)
        // A tab has nothing to close: it stays among the right sidebar's tabs.
        if (found.placement !== 'popup' && found.placement !== 'dock') return
        deps.broadcast({ type: 'extension.panel.close', chatId: chat.info.id, extension: extension.id, panel: found.id, placement: found.placement })
      },
      openChat(chatId, options) {
        const chat = deps.chat(String(chatId))
        if (!chat || !deps.shown(chat)) throw new Error(`Unknown chat "${chatId}"`)
        const panel = options?.panel
        if (panel !== undefined) {
          const found = extension.panels?.find((p) => p.id === panel)
          if (found?.placement !== 'dock') throw new Error(`${extension.name} has no dock panel "${panel}"`)
        }
        const entry = options?.entry
        if (entry !== undefined && !(Number.isInteger(entry) && entry >= 0)) throw new Error(`Not a log entry: ${entry}`)
        if (!deps.isOn(extension)) return
        deps.broadcast({
          type: 'extension.chat.open',
          chatId: chat.info.id,
          extension: extension.id,
          ...(entry !== undefined && { entry }),
          ...(panel !== undefined && { panel }),
        })
      },
      wait(chatId, wait) {
        const chat = chatFor(chatId)
        if (!['running', 'waiting'].includes(chat.status) && !chat.ending) {
          throw new Error('A chat waits for the user only while its turn runs, or as it ends (onTurnCompleted)')
        }
        deps.setWait(chat, extension.id, deps.checkWait(wait))
      },
      endWait: (chatId) => deps.setWait(chatFor(chatId), extension.id, undefined),
      processes: (spaceId) =>
        deps.extensions
          .filter((other) => other !== extension && deps.isOn(other) && other.processes)
          .flatMap((other) => {
            try {
              return other.processes!(String(spaceId), contextOf(other)).map((row) => ({ ...row, extension: other.id }))
            } catch (error) {
              extensionError(other, error)
              return []
            }
          }),
      async processAction(spaceId, extensionId, key, action) {
        const other = deps.extensionFor(String(extensionId))
        if (!deps.isOn(other)) throw new Error(`${other.name} is off`)
        await other.onProcessAction?.(String(spaceId), String(key), String(action), contextOf(other))
      },
      processesChanged: (spaceId) => deps.processesChanged(extension, String(spaceId)),
      // Only inside a folder some chat could open: an extension can't open a terminal anywhere it likes.
      async openTerminal(path) {
        const real = deps.realOr(String(path))
        const roots = deps.shownChats().flatMap(deps.terminalRoots).map(deps.realOr)
        if (!isAbsolute(String(path)) || !roots.some((root) => within(real, root))) {
          throw new Error(`${path} isn't inside a space's folders, work folder or checkouts`)
        }
        await deps.openTerminalAt(real)
      },
      reveal: (path) => deps.reveal(path),
      openInEditor: (chatId, path, line) => deps.openFile(chatFor(String(chatId)), path, line),
      // A worker's goes to its space, which owns the context its workers see.
      async callTool(chatId, name, input) {
        const chat = chatFor(String(chatId))
        const caller = summaryOf(chat.info)
        const find = () => {
          for (const owner of deps.extensions) {
            const tool = deps.isOn(owner) ? toolsOf(owner, chat).find((t) => t.name === name && isOffered(owner, t, caller, extensionError)) : undefined
            if (tool) return { owner, tool }
          }
        }
        let found = find()
        // Being swapped for an update: the call goes to it as it is afterwards.
        const updated = found && deps.betweenVersions(found.owner.id)
        if (updated) {
          await updated
          found = find()
        }
        if (!found) throw new Error(`No tool "${name}" is on for ${chat.info.name}`)
        const { owner, tool } = found
        // A community extension reaches a core feature that acts as the user (Browser) only if it asked to, so the
        // confirm the user agreed to named it. Built-in extensions (no listed uses) aren't guarded.
        const needs = Object.hasOwn(TOOL_USES, owner.id) ? TOOL_USES[owner.id] : undefined
        const listed = usesOf(extension)
        if (needs && listed && !listed.includes(needs)) throw new Error(refusalOf(extension.name, 'callTool', needs))
        if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new Error('A tool takes an object as its input')
        const step = toolSteps.step(extension, chat.info.id, owner, name, input)
        const record = (outcome: { result?: unknown; error?: unknown }) =>
          step ? step.done(outcome) : deps.activity.emit(chat.info.id, () => ({
            kind: 'tool',
            by: extension,
            title: `Called ${owner === extension ? 'its own' : `${owner.name}’s`} tool ${name}${Object.keys(input).length ? ` · ${inputSummary(input)}` : ''}`,
            sections: [{ label: 'Input', text: readableInput(input) }],
            ...('result' in outcome && { result: typeof outcome.result === 'string' ? outcome.result : JSON.stringify(outcome.result) ?? '' }),
            ...('error' in outcome && { error: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) }),
          }))
        try {
          const result = await tool.run(input, { caller, values: deps.valuesOf(owner), host: hostFor(owner), ...(step && { signal: step.signal }) })
          record({ result })
          return result
        } catch (error) {
          record({ error })
          throw error
        }
      },
      requestPermission(chatId, request, options = {}) {
        const chat = chatFor(String(chatId))
        if (typeof request !== 'object' || request === null) return Promise.reject(new Error('A permission request is an object'))
        const { name, summary, kind = 'mcp', input, path, command, buttons } = request
        if (typeof name !== 'string' || !name.trim() || typeof summary !== 'string') {
          return Promise.reject(new Error('A permission request needs a name and a summary'))
        }
        let labels: PermissionRequest['buttons']
        try {
          labels = buttons === undefined ? undefined : askButtons(buttons)
        } catch (error) {
          return Promise.reject(error)
        }
        const asked = {
          // With its own buttons the name is the card's sentence, so nothing in it may turn how that reads.
          name: labels ? withoutBidiControls(name) : name,
          summary,
          kind,
          input: input ?? {},
          ...(typeof path === 'string' && { path }),
          ...(typeof command === 'string' && { command }),
          ...(labels && { buttons: labels }),
        }
        return deps.requestPermission(chat, asked, options.changes !== false, { userOnly: options.userOnly === true })
      },
      askUser(chatId, questions) {
        const chat = chatFor(String(chatId))
        try {
          return deps.askUser(chat, questionsFrom(questions))
        } catch (error) {
          return Promise.reject(error)
        }
      },
      extensionEnabled(id) {
        const other = deps.extensions.find((m) => m.id === String(id))
        return !!other && deps.isOn(other)
      },
      provide(name, api) {
        const capability = String(name)
        if (!extension.provides?.includes(capability)) {
          throw new Error(`${extension.name} provides "${capability}" without declaring it: list it in its provides`)
        }
        if (!deps.isOn(extension)) throw new Error(`${extension.name} is off`)
        const others = (provided.get(capability) ?? []).filter((p) => p.extension !== extension)
        const had = providerOf(capability)
        provided.set(capability, [...others, { extension, api: ofCopy(extension, api, 'other') }])
        if (!had) capabilityChanged(capability, extension)
      },
      use: <T,>(name: string) => providerOf(String(name))?.api as T | undefined,
      toggled(chatId, toggle, options) {
        const chat = chatFor(String(chatId))
        const found = toggleOf(extension, toggle)
        return options?.lastMessage === true ? keepsMode(chat.info, extension, found) : isLive(chat, extension, found)
      },
      prompt: (id) => deps.promptText(extension, String(id)),
      activity(input) {
        const checked = checkedActivity(input)
        const chatId = checked.chatId === undefined ? undefined : chatFor(String(checked.chatId)).info.id
        deps.activity.emit(chatId, () => ({ ...checked, by: extension }))
      },
      setToggle(chatId, toggle, on, options) {
        const chat = chatFor(String(chatId))
        const found = toggleOf(extension, toggle)
        if (typeof on !== 'boolean') throw new Error('A composer toggle is on or off')
        const lastMessage = options?.lastMessage === true
        if (on && lastMessage) throw new Error('A mode can only be ended for the last message, not turned on')
        // Off also ends it for the message it was sent with: its running turn, and whatever carries that on.
        if (!on) {
          const key = modeKey(extension.id, found.id)
          chat.modes?.delete(key)
          const kept = chat.info.turnModes?.filter((mode) => mode !== key)
          if (kept?.length !== chat.info.turnModes?.length) deps.updateChat(chat, { turnModes: kept?.length ? kept : undefined })
        }
        if (lastMessage) return
        if (chat.info.toggles?.[extension.id]?.[found.id] === on) return
        // On turns any other mode off: only one is picked at a time.
        const { toggles, others } = withOnly(chat.info, deps.extensions, extension, found, on)
        deps.updateChat(chat, { toggles })
        for (const changed of new Set([extension, ...others.map((o) => o.extension)])) {
          if (deps.isOn(changed) && deps.shown(chat)) deps.refresh(changed, chat.info.id)
        }
      },
      addContextFile: (chatId, path) => deps.addContextFile(chatFor(deps.spaceOf(chatFor(String(chatId))).id), String(path)),
      // chatId is no longer used: a space keeps no instructions of its own, so every line goes to the global ones.
      addInstruction: (text) => deps.addInstruction(String(text)),
      globalInstructions: () => deps.globalInstructions(),
      newSpacePermissions: () => deps.newSpacePermissions(),
    }
    const uses = usesOf(extension)
    const given = uses ? hostOfCopy(extension, guardHost(host, extension, uses)) : host
    hosts.set(extension, given)
    return given
  }

  // The agent's call to one of the extension's own tools, so what that call runs through host.callTool reads as one step.
  const runTool = (extension: Extension, chatId: string, tool: ExtensionTool): ExtensionTool => ({
    ...tool,
    run: (input, call) => toolSteps.run(extension, chatId, tool.name, input, () => tool.run(input, call), call.signal),
  })
  return { hostFor, contextOf, stopSpawned, toolsOf, dropProvided, runTool }
}

// Plain files under dir, by relative name; names can't leave it or reach the core's own files in it. whileDirExists:
// dir is a chat's folder, which only the core makes, so writes after the chat is removed are dropped.
export const storageAt = (dir: string, what: string, reserved: string[] = [], { whileDirExists = false } = {}): ExtensionStorage => {
  const isReserved = (top: string) => reserved.some((own) => own.toLowerCase() === top.toLowerCase())
  const fileOf = (name: string) => {
    const path = resolve(dir, String(name))
    const top = path.slice(dir.length + 1).split(sep)[0]!
    if (path === dir || !within(path, dir) || isReserved(top)) throw new Error(`"${name}" is outside ${what}`)
    return path
  }
  const writable = (name: string) => {
    const path = fileOf(name)
    if (whileDirExists && !existsSync(dir)) return undefined
    mkdirSync(dirname(path), { recursive: true })
    return path
  }
  return {
    dir,
    read(name) {
      try {
        return readFileSync(savedFile(fileOf(name)), 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
    // Whole files are written safely (writeFileAtomic), so a crash never leaves an extension half a file.
    // later: without waiting for the disk (writeFileLater); what's still waiting reads, lists and appends as written.
    write(name, text, options) {
      const path = writable(name)
      if (!path) return
      if (!options?.later) return writeFileAtomic(path, text)
      writeFileLater(path, text, { failed: (error) => console.error(`Kothar couldn't save ${path}: ${messageOf(error)}`) })
    },
    append(name, text) {
      const path = writable(name)
      if (!path) return
      landSaves(path)
      appendFileSync(path, text)
    },
    remove(name) {
      const path = fileOf(name)
      dropSaves(path)
      rmSync(path, { force: true })
    },
    list(folder) {
      const at = folder === undefined || folder === '' ? dir : fileOf(folder)
      landSaves(at)
      let names: string[]
      try {
        names = readdirSync(at)
      } catch (error) {
        if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return []
        throw error
      }
      return names
        .filter((name) => at !== dir || !isReserved(name))
        .sort()
        .flatMap((name): ExtensionStoredFile[] => {
          try {
            const stat = lstatSync(join(at, name))
            return stat.isFile() ? [{ name, size: stat.size }] : []
          } catch {
            return []
          }
        })
    },
  }
}

