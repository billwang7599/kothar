import type { ToastItem, ToastRequest } from './controls.tsx'
import { CARD_OF_TOOL, kotharToolName } from './tool-labels.ts'
import type { ExtensionAction, ExtensionNoteCard, ExtensionView, TurnErrorKind, LimitsReport } from '@kothar/extension-api'
import { bySpaceOrder, CORE_MODEL_ROLES, defaultLevel, estimateTokens, GLOBAL_CONTEXT, levelsOf, looksBinary, NO_LISTS, refusedForSandbox, ROLE_NAMES, subagentName } from '@kothar/core/shared'
import { allowAllAction } from './chat/allow-all-request.ts'
import type {
  RestartState,
  Connectivity,
  ChangeItem,
  Answers,
  Attachment,
  InstalledItem,
  MarketEntry,
  MarketKind,
  CatalogKind,
  ChatEntry,
  ChatInfo,
  ChatState,
  ChatStatus,
  LastTurn,
  CommandInfo,
  StatusLineInfo,
  MessageActionInfo,
  MessageDetailInfo,
  FileOpenerInfo,
  NoteViewInfo,
  ComposerToggleInfo,
  ContextItem,
  CoreMessage,
  EngineAccounts,
  EngineInfo,
  MemorySettings,
  ModelLists,
  Run,
  SpaceGroup,
  WorkersSettings,
  EngineToolsSettings,
  PromptInfo,
  ExtensionInfo,
  PanelTab,
  QueuedMessage,
  Question,
  SearchHit,
  ThemeFile,
  ToolKind,
  EditDiff,
  ToolFrameRef,
  WorkFolder,
  ChatWait,
  UsageTotals,
  WorkerReviewed,
} from '@kothar/core/shared'

export type Permission = {
  requestId: string
  name: string
  toolKind: ToolKind
  summary: string
  input: unknown
  // The edit's or read's path and the command, as the engine gave them, for the card's lead line.
  path?: string
  command?: string
  outcome: 'pending' | 'allowed' | 'denied' | 'cancelled'
  auto?: true
  // The SSH server the card offers to always allow (the core's sshHost on the request).
  sshHost?: { host: string; key?: string }
  // The space the card offers to let this chat message without asking (the core's alwaysMessage on the request).
  alwaysMessage?: { chatId: string; name: string }
  // The card's own labels for Approve and Deny (forget's Forget and Cancel); such a card asks in its name's words.
  // danger: the yes can't be undone, so it's red.
  buttons?: { allow: string; deny: string; danger?: boolean }
  // This window's answer came after another window's (the core's request.answered): the card says so, quietly.
  elsewhere?: true
}

// entry: where a message (the user's, a report or a reply) or a note is in the chat's log, for extensions' message
// actions and jumps to it; absent when the view can't tell.
export type Item =
  | { kind: 'user'; text: string; attachments?: Attachment[]; midTurn?: true; entry?: number }
  // from: an extension's report of its own background work (such as a research run), not a worker's.
  // reviewed: what the user did with its changes since (merged, squashed, discarded), from Kothar's note saying so.
  // task: a subagent's whole task when its name is that task cut short (WorkerReport.task).
  // space: a message from another space (chatId, name are that space's), or with reply, its answer to this chat's.
  | { kind: 'report'; chatId: string; name: string; task?: string; text: string; error?: string; from?: string; summary?: string[]; reviewed?: WorkerReviewed; space?: { reply?: true }; entry?: number }
  | { kind: 'text'; text: string; entry?: number }
  | { kind: 'thinking'; text: string }
  | {
      kind: 'tool'
      toolId: string
      name: string
      summary: string
      // What the call is for, in the words every engine shares, and the file it's about, as the adapter said: what a
      // turn's folded steps are worded by (step-summary.ts). Absent on items built without them (some tests).
      toolKind?: ToolKind
      path?: string
      // When it started (ms), from its log entry: what a running call's live time counts from.
      since?: number
      // The call's full arguments, as the engine sent them: shown when a labelled row is open.
      input?: unknown
      state: 'running' | 'waiting' | 'done' | 'error' | 'stopped'
      output: string
      // Pictures the result carried, saved in the chat's folder: their paths.
      images?: string[]
      // The page an extension showed under the call, such as an MCP App.
      frame?: ToolFrameRef
      // What an edit call changed, as its engine reported it: the start's, replaced by the result's when it has some.
      diffs?: EditDiff[]
      permission?: Permission
    }
  | ({ kind: 'permission' } & Permission)
  | {
      kind: 'question'
      requestId: string
      questions: Question[]
      outcome: 'pending' | 'answered' | 'skipped' | 'cancelled'
      answers?: Answers
      // As Permission's: another window answered it first.
      elsewhere?: true
    }
  // errorKind: why it failed, when the entry says (error-words.ts reads the text otherwise).
  // byUser: the user's own Stop (a quit is saved as "Interrupted" too).
  | { kind: 'error'; text: string; errorKind?: TurnErrorKind; byUser?: true; entry?: number }
  // extension and panel: clicking the note opens that extension's panel, then sends it action. card: drawn as a card,
  // kept in view when the turn's steps fold.
  // view: a live card the extension draws (ExtensionNoteView).
  | {
      kind: 'note'
      text: string
      extension?: string
      panel?: string
      action?: ExtensionAction
      card?: ExtensionNoteCard
      view?: { id: string; key: string }
      // Says how the chat got past the error its turn ended with (a usage limit it switched around): drawn in that
      // error's place, which then doesn't show, and kept in view when the turn's steps fold.
      replacesError?: true
      // Where it is in the log, so a jump to it (host.openChat with its entry, such as Plan's Show plan) lands on it.
      entry?: number
    }

  // What a turn changed (turn.changes): the quiet changes line under its reply (chat/changes-line.tsx).
  | { kind: 'changes'; key: string; items: ChangeItem[]; entry?: number }

  // What /usage said for the chat's engine and account (usage.report), or why it couldn't. checking: still running,
  // shown until the report is logged (never logged itself).
  | {
      kind: 'usage'
      engine: string
      engineName?: string
      accountName?: string
      report?: LimitsReport
      error?: string
      noLimits?: 'engine' | 'account'
      used?: UsageTotals
      checking?: true
      entry?: number
    }

// Thinking as it streams in: never logged, but kept with the entries so items can be rebuilt from them.
export type Shown = ChatEntry | { type: 'thinking.shown'; text: string }

export type ChatView = ChatInfo & {
  // What its latest turn was about, only while the user hasn't seen it (core last-turn.ts), for the Inbox.
  lastTurn?: LastTurn
  // What the chat runs now, as the core picked it; absent when nothing can run.
  run?: Run
  status: ChatStatus
  steers?: true
  items: Item[]
  // The part of the log loaded so far (the latest page, and older ones as the view scrolls up), where it starts in
  // the log, and how many items older pages have added in front, so the items shown before keep their place.
  entries?: Shown[]
  from?: number
  shift?: number
  // A part of a long chat loaded apart from the latest part, while the view is far back in it (chat.tsx keeps only
  // what's near the view): it ends before `from`, the entries between it and the latest part aren't loaded.
  window?: Slice
  // How many pages have come in each way (chat.history, by `before` or `after`), drawn or not: the view asks for one
  // page at a time each way, and the next only once this count has moved in what it draws (chat.tsx keepWindow).
  // skip: pages asked for by `after` and still on their way that the view no longer wants (skipPage).
  paged?: { before: number; after: number; skip?: number[] }
  draft: string
  queue: QueuedMessage[]
  waits?: ChatWait[]
  // The usage its engines reported, its own (chat.usage), and its removed workers' (workersUsage); usage.tsx adds up a
  // space's.
  usage?: UsageTotals
  workersUsage?: UsageTotals
  // Whether a restart cut this subagent off, with nothing run in it since (ChatState.cutOff).
  cutOff?: boolean
  // How this window's last save of a queued message went (chat.queueEdited), for its edit box (queued-messages.tsx).
  queueEdited?: { id: string; error?: string; nonce: number }
}

export type State = {
  connected: boolean
  rejected: boolean
  loaded: boolean
  engines: EngineInfo[]
  accounts: EngineAccounts[]
  chats: ChatView[]
  selectedId: string
  extensions: ExtensionInfo[]
  modelLists: ModelLists
  // Which model writes memory summaries (Settings → Engines → More → Summaries); empty for the cheapest.
  memory: MemorySettings
  // The sidebar's groups of spaces, top to bottom.
  groups: SpaceGroup[]
  // Settings → Workers; absent until the core's snapshot arrives.
  workers?: WorkersSettings
  // Settings → Engines → Tools; absent until the core's snapshot arrives.
  engineTools?: EngineToolsSettings
  // Kothar's own prompts (Settings → Prompts); absent until the core's snapshot arrives.
  corePrompts?: PromptInfo[]
  workFolder: WorkFolder
  // Installed marketplace themes; absent until the core's snapshot arrives.
  themes?: ThemeFile[]
  // Everything installed from the marketplace or a folder; absent until the core's snapshot arrives.
  installed?: InstalledItem[]
  // The marketplace's catalog, absent until asked for and answered; and the last failed install of each item (by
  // marketKey), counted so the same error twice still reads as a new answer. checkedAt: when it was last looked up, in ms;
  // saved: read from disk, with nothing asked of the network; last: the list there was before one that failed.
  catalog?: Catalog & { error?: string; saved?: true; last?: Catalog }
  marketFailures: Record<string, { error: string; count: number }>
  // The pane of each row in an extension's Marketplace tab, as last drawn, by `${extension id}:${item}`.
  marketViews: Record<string, { view?: ExtensionView; error?: string }>
  // The master switch for community extensions, and the community extension changes that wait for a restart.
  communityExtensions: boolean
  // The Marketplace's switch: while it's off the Marketplace doesn't open.
  marketplace: boolean
  restart: RestartState
  // Whether the core can reach the internet (core connectivity.ts): offline, messages wait and send once it's back.
  connectivity: Connectivity
  // The core's answer to the last Install from folder, counted so the same answer twice still reads as new.
  localInstall?: { path: string; count: number } & ({ kind: MarketKind; ids: string[] } | { error: string })
  // The core's latest answer to the search palette.
  search?: { id: number; query: string; hits: SearchHit[] }
  // The selected chat's context, and its extension panels and commands. Switching chats shows the next chat's from the
  // caches below at once; a chat not seen yet borrows the last chat's, marked stale, until its own arrive (follow).
  context?: { chatId: string; items: ContextItem[]; stale?: true }
  extensionUi?: ExtensionUi
  // Every chat's context and extension UI as the core last sent them, so switching back to a chat draws it at once.
  contexts: Record<string, ContextItem[]>
  // The global AGENTS.md (About you), from the snapshot and kept current by context.file, for Settings → Agents.
  aboutYou?: ContextItem
  extensionUis: Record<string, ExtensionUi>
  // The views of the panels chats have opened (panelKey). Stale: borrowed from the last chat until this chat's arrives.
  panelViews: Record<string, PanelView>
  // The views of message details the user unfolded (detailKey): chat, extension, detail and entry; and of extensions'
  // live cards in transcripts (noteViewKey).
  detailViews: Record<string, PanelView>
  // Why Open in Terminal last failed, by terminalKey; a later success clears it.
  terminalErrors: Record<string, string>
  toasts: ToastItem[]
  nextToastId: number
}

export type ExtensionUi = {
  chatId: string
  panels: PanelTab[]
  commands: CommandInfo[]
  statusLines?: StatusLineInfo[]
  messageActions?: MessageActionInfo[]
  messageDetails?: MessageDetailInfo[]
  toggles?: ComposerToggleInfo[]
  noteViews?: NoteViewInfo[]
  fileOpener?: FileOpenerInfo
  stale?: true
}

export type PanelView = { view?: ExtensionView; error?: string; stale?: true }

export type Action =
  | CoreMessage
  | { type: 'connection'; connected: boolean; rejected?: boolean }
  | { type: 'select'; chatId: string }
  // behind: a space made while the user is in the Inbox and not by them, so it doesn't take the place of their chat.
  | (Extract<CoreMessage, { type: 'chat.added' }> & { behind?: true })
  // The view lets go of log entries `from` up to `to` (state.ts unloaded).
  | { type: 'chat.unload'; chatId: string; from: number; to: number }
  // The view no longer wants the page it asked for by `after` (skipPage).
  | { type: 'chat.skip'; chatId: string; after: number }
  | { type: 'toast'; toast: ToastRequest }
  | { type: 'toast.dismiss'; id: number }

export const initialState: State = {
  connected: false,
  rejected: false,
  loaded: false,
  engines: [],
  accounts: [],
  chats: [],
  selectedId: '',
  extensions: [],
  modelLists: NO_LISTS,
  memory: {},
  groups: [],
  workFolder: { defaultPath: '', canSandbox: true },
  marketFailures: {},
  marketViews: {},
  communityExtensions: false,
  marketplace: true,
  restart: { changes: [], canRestart: false },
  connectivity: { offline: false },
  contexts: {},
  extensionUis: {},
  panelViews: {},
  detailViews: {},
  terminalErrors: {},
  toasts: [],
  nextToastId: 1,
}

/**
 * Adds a toast. One saying the same as a toast already shown (same words, kind and button) isn't stacked under it: that
 * toast counts it (×2) and starts its time again, so two sends refused for one reason read as one toast.
 */
const withToast = (state: State, toast: ToastRequest): State => {
  const kind = toast.kind ?? 'error'
  const same = state.toasts.find((t) => t.message === toast.message && (t.kind ?? 'error') === kind && t.action?.label === toast.action?.label)
  if (same) {
    const merged = { ...same, ...(toast.action && { action: toast.action }), count: (same.count ?? 1) + 1 }
    return { ...state, toasts: state.toasts.map((t) => (t === same ? merged : t)) }
  }
  return { ...state, toasts: [...state.toasts, { kind, ...toast, id: state.nextToastId }], nextToastId: state.nextToastId + 1 }
}

const cancel = <P extends { outcome: string }>(p: P): P => (p.outcome === 'pending' ? { ...p, outcome: 'cancelled' } : p)

// Logs from before reports had their own entry carry them as user messages in this form.
const OLD_REPORT = /^\[subagent "(.*)" \(([0-9a-f]+)\)\] ([\s\S]*?)(?: \(The turn ended early: (.*)\))?$/
const NO_REPLY = '(No reply)'

// logged: where the entry is in the chat's log.
type Report = Extract<Item, { kind: 'report' }>
const doneOf = ({ worker: _, ...done }: { worker: string } & WorkerReviewed): WorkerReviewed => done

/**
 * The items with one more entry shown. An entry that can't be read (a known type of an odd shape) is logged and shows
 * nothing, so it never takes the rest of its chat, or the whole snapshot, with it.
 */
function applyEntry(items: Item[], entry: Shown, logged?: number): Item[] {
  try {
    return withEntry(items, entry, logged)
  } catch (error) {
    console.error(`Kothar: a ${entry?.type} entry couldn't be shown`, error)
    return items
  }
}

function withEntry(items: Item[], entry: Shown, logged?: number): Item[] {
  const at = logged === undefined ? {} : { entry: logged }
  // The turn ran again with a message that already shows.
  if ('again' in entry && entry.again) return items
  switch (entry.type) {
    case 'thinking.shown': {
      const last = items.at(-1)
      return last?.kind === 'thinking'
        ? [...items.slice(0, -1), { kind: 'thinking', text: last.text + entry.text }]
        : [...items, { kind: 'thinking', text: entry.text }]
    }
    case 'user.message': {
      const { text, attachments } = entry
      const old = attachments ? null : OLD_REPORT.exec(text)
      if (old) {
        const [, name, chatId, reply, error] = old as unknown as string[]
        const replyText = reply === NO_REPLY ? '' : reply!
        return [...items, { kind: 'report', chatId: chatId!, name: name!, text: replyText, ...(error && { error }), ...at }]
      }
      return [
        ...items,
        { kind: 'user', text, ...(attachments && { attachments }), ...(entry.midTurn && { midTurn: true }), ...at },
      ]
    }
    case 'worker.report': {
      const { chatId, text, error, from, summary, task, space } = entry
      // A subagent's short name, also for reports from before names were cut at a word; an extension's or a space's
      // is its own.
      const name = from === undefined && !space ? subagentName(entry.name).name : entry.name
      return [
        ...items,
        {
          kind: 'report',
          chatId,
          name,
          ...(from === undefined && !space && task && { task }),
          text,
          ...(error && { error }),
          ...(from !== undefined && { from }),
          ...(summary?.length && { summary }),
          ...(space && { space: space.reply ? { reply: true as const } : {} }),
          ...at,
        },
      ]
    }
    case 'text.completed':
      return [...items, { kind: 'text', text: entry.text, ...at }]
    case 'tool.started':
      return [
        ...items,
        {
          kind: 'tool',
          toolId: entry.toolId,
          name: entry.name,
          summary: entry.summary,
          ...(entry.kind && { toolKind: entry.kind }),
          ...(entry.path && { path: entry.path }),
          ...(!Number.isNaN(Date.parse(entry.at)) && { since: Date.parse(entry.at) }),
          ...(entry.input !== undefined && { input: entry.input }),
          ...(entry.diffs?.length && { diffs: entry.diffs }),
          state: 'running',
          output: '',
        },
      ]
    case 'tool.completed':
      return items.map((i) =>
        i.kind === 'tool' && i.toolId === entry.toolId
          ? {
              ...i,
              state: entry.stopped ? 'stopped' : entry.isError ? 'error' : 'done',
              output: entry.output,
              ...(entry.images?.some((image) => image.path) && {
                images: entry.images.flatMap((image) => (image.path ? [image.path] : [])),
              }),
              ...(entry.frame && { frame: entry.frame }),
              ...(entry.diffs?.length && { diffs: entry.diffs }),
            }
          : i,
      )
    case 'permission.requested': {
      const { requestId, name, kind: toolKind, summary, input, toolId, sshHost, alwaysMessage, buttons, path, command } = entry
      const permission: Permission = {
        requestId,
        name,
        toolKind,
        summary,
        input,
        ...(path !== undefined && { path }),
        ...(command !== undefined && { command }),
        outcome: 'pending',
        ...(sshHost && { sshHost }),
        ...(alwaysMessage && { alwaysMessage }),
        ...(buttons && { buttons }),
      }
      const own = (i: Item) => i.kind === 'tool' && i.toolId === toolId
      if (!items.some(own)) return [...items, { kind: 'permission', ...permission }]
      return items.map((i) =>
        i.kind === 'tool' && own(i) ? { ...i, state: i.state === 'running' ? 'waiting' : i.state, permission } : i,
      )
    }
    // An engine may start its request ids again each session (Codex does), so an older card can have the same id: an answer
    // goes only to the one still waiting.
    case 'permission.resolved': {
      const resolve = <P extends Permission>(p: P): P => ({
        ...p,
        outcome: entry.allow ? 'allowed' : 'denied',
        ...(entry.auto && { auto: true }),
      })
      return items.map((i) =>
        i.kind === 'permission' && i.requestId === entry.requestId && i.outcome === 'pending'
          ? resolve(i)
          : i.kind === 'tool' && i.permission?.requestId === entry.requestId && i.permission.outcome === 'pending'
            ? { ...i, state: i.state === 'waiting' ? 'running' : i.state, permission: resolve(i.permission) }
            : i,
      )
    }
    case 'question.asked': {
      const { requestId, questions, toolId } = entry
      const asked: Item = { kind: 'question', requestId, questions, outcome: 'pending' }
      // Kothar's own ask_user names no tool: its card takes the place of the agent's running ask_user call.
      const own =
        toolId === undefined
          ? items.findLastIndex((i) => i.kind === 'tool' && i.state === 'running' && kotharToolName(i.name) === 'ask_user')
          : items.findIndex((i) => i.kind === 'tool' && i.toolId === toolId)
      return own < 0 ? [...items, asked] : items.with(own, asked)
    }
    case 'question.resolved': {
      const { requestId, answers } = entry
      const outcome = answers ? { outcome: 'answered' as const, answers } : { outcome: 'skipped' as const }
      return items.map((i) => (i.kind === 'question' && i.requestId === requestId && i.outcome === 'pending' ? { ...i, ...outcome } : i))
    }
    case 'turn.completed':
    case 'session.ended': {
      // Only what was still going changes: the rest keep their objects, so their rows don't redraw at every turn's end.
      // Thinking stays, folded as Thought for 12s: dropping it moved the whole reply up as the turn ended.
      const settled = items.map((i): Item =>
        i.kind === 'tool' && (i.state === 'running' || i.state === 'waiting' || i.permission?.outcome === 'pending')
          ? {
              ...i,
              ...((i.state === 'running' || i.state === 'waiting') && { state: 'stopped' }),
              ...(i.permission && { permission: cancel(i.permission) }),
            }
          : i.kind === 'permission' || i.kind === 'question'
            ? cancel(i)
            : i,
      )
      if (!entry.error) return settled
      return [...settled, { kind: 'error', text: entry.error, ...(entry.errorKind && { errorKind: entry.errorKind }), ...('byUser' in entry && { byUser: true as const }), ...at }]
    }
    case 'extension.note': {
      const { text, extension, panel, action, card, view, replacesError, reviewed } = entry
      // Kothar's note on a subagent's changes: its last report says what became of them too.
      const report = reviewed ? items.findLastIndex((i) => i.kind === 'report' && i.from === undefined && i.chatId === reviewed.worker) : -1
      const before = report < 0 || !reviewed ? items : items.with(report, { ...(items[report] as Report), reviewed: doneOf(reviewed) })
      // The error it replaces: the last one since the turn's message, if any.
      const since = before.findLastIndex((i) => i.kind === 'user' || i.kind === 'report')
      const error = replacesError ? before.findLastIndex((i, at) => at > since && i.kind === 'error') : -1
      return [
        ...(error < 0 ? before : before.toSpliced(error, 1)),
        {
          kind: 'note',
          text,
          ...(extension && panel && { extension, panel, ...(action && { action }) }),
          ...(card && { card }),
          ...(extension && view && { extension, view }),
          ...(replacesError && { replacesError }),
          ...at,
        },
      ]
    }
    case 'usage.report': {
      const { engine, engineName, accountName, report, error, noLimits, used } = entry
      const named = { ...(engineName && { engineName }), ...(accountName && { accountName }) }
      const none = { ...(noLimits && { noLimits }), ...(used && { used }) }
      return [
        ...items.filter((i) => !(i.kind === 'usage' && i.checking)),
        { kind: 'usage', engine, ...named, ...(report && { report }), ...(error && { error }), ...none, ...at },
      ]
    }
    // The turn's error or an extension's note says it.
    case 'limit.reached':
    case 'turn.started':
    // A deleted message leaves nothing to show.
    case 'entry.removed':
      return items
    case 'turn.changes':
      return [...items, { kind: 'changes', key: entry.key, items: entry.items, ...at }]
    // A type from a newer Kothar than this window. It keeps its place in the log, which counts every entry.
    default:
      entry satisfies never
      return items
  }
}

const logged = (entries: readonly Shown[]) => entries.filter((e) => e.type !== 'thinking.shown').length

// The items of the loaded entries, which start at `from` in the log; streamed thinking isn't in the log.
export function itemsOf(entries: readonly Shown[], from: number): Item[] {
  let at = from
  return entries.reduce<Item[]>((items, e) => (e.type === 'thinking.shown' ? applyEntry(items, e) : applyEntry(items, e, at++)), [])
}

const toView = ({ entries, from, ...chat }: ChatState): ChatView => ({
  ...chat,
  items: itemsOf(entries, from ?? 0),
  entries,
  from: from ?? 0,
  shift: 0,
})

// Streamed thinking joins the last thinking entry, as it joins the last thinking item.
const withThinking = (entries: Shown[], text: string): Shown[] => {
  const last = entries.at(-1)
  return last?.type === 'thinking.shown'
    ? [...entries.slice(0, -1), { type: 'thinking.shown', text: last.text + text }]
    : [...entries, { type: 'thinking.shown', text }]
}

/** Whether two plain values (items, built from log entries) hold the same. */
function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null || Array.isArray(a) !== Array.isArray(b)) return false
  const ka = Object.keys(a)
  const kb = Object.keys(b)
  return ka.length === kb.length && ka.every((k) => sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]))
}

/**
 * Items built again with the old ones kept where they hold the same, matched from the end (`end`, a part that changed
 * at its front) or the start. A page loaded or let go of then redraws only rows that really changed (a turn it joined
 * up again), not every loaded row (a row is the same while its items are, chat/transcript-items.tsx sameRow).
 */
function keepItems(next: Item[], before: readonly Item[], from: 'end' | 'start'): Item[] {
  const n = Math.min(next.length, before.length)
  let kept = 0
  const out = next.slice()
  for (let i = 0; i < n; i++) {
    const at = from === 'end' ? next.length - 1 - i : i
    const old = before[from === 'end' ? before.length - 1 - i : i]!
    if (sameValue(out[at], old)) {
      out[at] = old
      kept++
    }
  }
  return kept ? out : next
}

// An older page goes in front, and the items are built again from all the entries: a turn the page cut in two
// joins up again.
function withOlder(chat: ChatView, page: Extract<CoreMessage, { type: 'chat.history' }>): ChatView {
  if (page.before !== chat.from || page.from >= page.before) return chat
  const entries = [...page.entries, ...(chat.entries ?? [])]
  const items = keepItems(itemsOf(entries, page.from), chat.items, 'end')
  return { ...chat, entries, items, from: page.from, shift: (chat.shift ?? 0) + items.length - chat.items.length }
}

/**
 * A loaded part of a chat's log: its entries from `from`, their items, and how many items pages loaded in front have
 * added (or unloading has taken away) since, as for the latest part.
 */
export type Slice = { from: number; entries: Shown[]; items: Item[]; shift: number }
type Page = Extract<CoreMessage, { type: 'chat.history' }>

/** Where a loaded part ends in the log. */
export const endOf = (part: { from?: number; entries?: readonly Shown[] }) => (part.from ?? 0) + logged(part.entries ?? [])

/** Entries the latest part keeps once it's trimmed (a chat in the background, or one the view is far back in). */
export const TAIL_KEEP = 100

/** Whether an entry starts a turn, where a loaded part may start or end (as the core's pages do). */
const startsTurn = (e: Shown) => (e.type === 'user.message' || (e.type === 'worker.report' && e.quiet !== true)) && !e.again

/** Where log entry `at` is in a part's entries, which hold streamed thinking too (none for a log entry past its end). */
function indexOf(entries: readonly Shown[], from: number, at: number) {
  let n = from
  for (let i = 0; i < entries.length; i++) {
    if (n >= at && entries[i]!.type !== 'thinking.shown') return i
    if (entries[i]!.type !== 'thinking.shown') n++
  }
  return entries.length
}

/** The part with its entries before log entry `at` gone: its items built again, the items left keeping their place. */
function withoutFront<T extends { from?: number; entries?: Shown[]; items: Item[]; shift?: number }>(part: T, at: number): T {
  const entries = (part.entries ?? []).slice(indexOf(part.entries ?? [], part.from ?? 0, at))
  const items = keepItems(itemsOf(entries, at), part.items, 'end')
  return { ...part, entries, items, from: at, shift: (part.shift ?? 0) - (part.items.length - items.length) }
}

/** The part with its entries from log entry `at` on gone. */
function withoutBack(part: Slice, at: number): Slice {
  const entries = part.entries.slice(0, indexOf(part.entries, part.from, at))
  return { ...part, entries, items: keepItems(itemsOf(entries, part.from), part.items, 'start') }
}

/**
 * A page the view asked for while it holds a window: one before the window goes in front of it; one after it (asked
 * by `after`) goes behind it, and once it reaches the latest part the two join. A page asked by `after` that's
 * nowhere near what's loaded (a jump to a message far back) becomes the window in place of the one before. Without a
 * window, a page before the latest part goes in front of it, as before (withOlder).
 */
function withPage(chat: ChatView, page: Page): ChatView {
  const tailFrom = chat.from ?? 0
  const window = chat.window
  if (page.after === undefined) {
    if (!window) return withOlder(chat, page)
    if (page.before !== window.from || page.from >= page.before) return chat
    const entries = [...page.entries, ...window.entries]
    const items = keepItems(itemsOf(entries, page.from), window.items, 'end')
    return { ...chat, window: { from: page.from, entries, items, shift: window.shift + items.length - window.items.length } }
  }
  // Already in the latest part, or more than it needs.
  if (page.from >= tailFrom) return chat
  const behind = window && page.after === endOf(window)
  const kept = behind ? window.entries : []
  const from = behind ? window.from : page.from
  const start = behind ? endOf(window) : page.from
  const entries = [...kept, ...page.entries.slice(start - page.from, Math.max(0, tailFrom - page.from))]
  if (page.before >= tailFrom) {
    // It reaches the latest part: one part again.
    const all = [...entries, ...(chat.entries ?? [])]
    const items = keepItems(itemsOf(all, from), chat.items, 'end')
    return { ...chat, window: undefined, entries: all, items, from, shift: (chat.shift ?? 0) + items.length - chat.items.length }
  }
  const items = behind ? keepItems(itemsOf(entries, from), window.items, 'start') : itemsOf(entries, from)
  return { ...chat, window: { from, entries, items, shift: behind ? window.shift : 0 } }
}

/**
 * The chat without log entries `from` up to `to` loaded, as the view lets go of what's far from it. Only whole ends
 * of a part go: the front of the window or of the latest part, the back of the window, or, with no window, the middle
 * of the latest part, whose front then becomes the window. The latest part always keeps its end.
 */
export function unloaded(chat: ChatView, from: number, to: number): ChatView {
  const tailFrom = chat.from ?? 0
  const window = chat.window
  if (to <= from) return chat
  if (window && from <= window.from && to > window.from && to <= endOf(window)) {
    return to === endOf(window) ? { ...chat, window: undefined } : { ...chat, window: withoutFront(window, to) }
  }
  if (window && from > window.from && from < endOf(window) && to >= endOf(window)) return { ...chat, window: withoutBack(window, from) }
  const end = endOf(chat)
  if (to > end || to <= tailFrom) return chat
  if (from <= tailFrom) return withoutFront(chat, to)
  if (window) return chat
  const front = withoutBack({ from: tailFrom, entries: chat.entries ?? [], items: chat.items, shift: chat.shift ?? 0 }, from)
  return { ...withoutFront(chat, to), window: front }
}

/**
 * The page asked for by `after` isn't wanted any more: the user went elsewhere before it came in. It's let by when it
 * comes, and doesn't count as come in, so the page asked for after it is still seen to be on its way. In already but
 * not drawn (pages are drawn as a transition), the window it made or joined goes instead.
 */
function skipPage(chat: ChatView, after: number): ChatView {
  const paged = { before: 0, after: 0, ...chat.paged }
  const { window } = chat
  if (after >= (chat.from ?? 0)) return chat
  if (window && window.from <= after && after < endOf(window)) return { ...chat, window: undefined, paged: { ...paged, after: paged.after - 1 } }
  return { ...chat, paged: { ...paged, skip: [...(paged.skip ?? []), after] } }
}

/** Where the latest part may start, keeping at least `keep` entries and starting a turn, or undefined to keep it all. */
function tailStart(chat: ChatView, keep: number) {
  const entries = chat.entries ?? []
  if (logged(entries) <= keep * 2) return undefined
  let at = endOf(chat) - keep
  let i = indexOf(entries, chat.from ?? 0, at)
  while (i > 0 && !startsTurn(entries[i]!)) {
    i--
    if (entries[i]!.type !== 'thinking.shown') at--
  }
  return i > 0 && at > (chat.from ?? 0) ? at : undefined
}

/** The chat with only its latest part, trimmed to about a page: a chat in the background, or that a view let go of. */
export function trimmed(chat: ChatView, keep = TAIL_KEEP): ChatView {
  const at = tailStart(chat, keep)
  const kept = chat.window ? { ...chat, window: undefined } : chat
  return at === undefined ? kept : withoutFront(kept, at)
}

// step: one of several steps of a turn shown unfolded, drawn as a quiet one-line row.
type ShownItem = { at: number; item: Item; step?: true }
type TranscriptRow = ShownItem | { at: number; steps: Item[] }

const waiting = (item: Item) =>
  (item.kind === 'permission' && item.outcome === 'pending') ||
  (item.kind === 'tool' && (item.state === 'waiting' || item.permission?.outcome === 'pending'))

const asking = (item: Item) => item.kind === 'question' && item.outcome === 'pending'

// A question or permission request the user was shown, answered or not.
const askedUser = (item: Item) =>
  item.kind === 'question' ||
  (item.kind === 'permission' && !item.auto) ||
  (item.kind === 'tool' && !!item.permission && !item.permission.auto)

// A note in place of an error (a usage limit the chat switched around) stays in view, as the error would have.
const notice = (item: Item) => item.kind === 'note' && item.replacesError === true

// A card answering the user's own command (/usage) rather than a step the agent took: it can land mid-turn, between
// tool calls, when the user asks while the agent works, and stays in view in its place there, like a reply.
const answer = (item: Item) => item.kind === 'usage'

const carded = (item: Item) =>
  (item.kind === 'note' && (item.card !== undefined || item.view !== undefined)) ||
  (item.kind === 'tool' && item.frame !== undefined) ||
  item.kind === 'changes'

/** Whether a step failed: a tool call that ended in an error. */
/** A step refused by a permission answer (the user, a rule or the sandbox): it reads as Denied, not as a failure. */
export const deniedStep = (item: Item) =>
  (item.kind === 'tool' && item.permission?.outcome === 'denied') || (item.kind === 'permission' && item.outcome === 'denied')
/** A tool call that really failed; a denied one doesn't count. */
export const failedStep = (item: Item) => item.kind === 'tool' && item.state === 'error' && !deniedStep(item)

/** The key a live transcript card's view is kept under in state.detailViews (beside message details'). */
export const noteViewKey = (chatId: string, extension: string, view: string, key: string) => `${chatId}/note/${extension}/${view}/${key}`

/**
 * The tool calls a card later in the same turn stands for (CARD_OF_TOOL: submit_plan and the plan's card), by index:
 * the card says all the row would, so the row doesn't show too. Each card takes the earliest call of its kind before
 * it that finished; a call that failed, still runs, or has no card after it (yet) keeps its row.
 */
function carriedByCards(items: readonly Item[]): Set<number> {
  const hidden = new Set<number>()
  let calls: number[] = []
  items.forEach((item, at) => {
    if (item.kind === 'user' || item.kind === 'report') calls = []
    else if (item.kind === 'tool' && item.state === 'done' && CARD_OF_TOOL[kotharToolName(item.name) ?? '']) calls.push(at)
    else if (item.kind === 'note' && item.extension && item.view) {
      const { extension, view } = item
      const i = calls.findIndex((c) => {
        const card = CARD_OF_TOOL[kotharToolName((items[c] as Extract<Item, { kind: 'tool' }>).name) ?? '']
        return card?.extension === extension && card.view === view.id
      })
      if (i >= 0) hidden.add(calls.splice(i, 1)[0]!)
    }
  })
  return hidden
}

// Folds each run of steps in a turn into one row. A turn's text stays in view as a reply wherever it falls: only the
// tool calls, thinking and notes between two texts fold, and a run of one step shows as it is. A note in place of an
// error (notice) and a card answering the user's command (answer, such as /usage) stay in view too, between the steps
// before and after them. The last turn stays
// unfolded with `unfoldLast`, while a request in it waits, and while it's `live` once it has asked the user anything;
// waiting questions and extensions' cards stay in view.
export function foldSteps(items: Item[], unfoldLast: boolean, live = false): TranscriptRow[] {
  const rows: TranscriptRow[] = []
  let turn: ShownItem[] = []
  // What splits a turn's steps into runs, each folding on its own.
  const splits = (s: ShownItem) => s.item.kind === 'text' || notice(s.item) || answer(s.item)
  const isStep = (s: ShownItem) => !splits(s) && !asking(s.item) && !carded(s.item)
  const endTurn = (open: boolean) => {
    let end = turn.length
    while (turn[end - 1]?.item.kind === 'error' || turn[end - 1]?.item.kind === 'note') end--
    const body = turn.slice(0, end)
    // An unfolded turn draws all its steps as quiet step rows, as long as it has more than one.
    const many = body.filter(isStep).length > 1
    let run: ShownItem[] = []
    const endRun = () => {
      const steps = run.filter(isStep)
      if (open) rows.push(...run.map((s) => (many && isStep(s) ? { ...s, step: true as const } : s)))
      else if (steps.length < 2) rows.push(...run)
      else rows.push({ at: steps[0]!.at, steps: steps.map((s) => s.item) }, ...run.filter((s) => !isStep(s)))
      run = []
    }
    for (const s of body) {
      if (!splits(s)) run.push(s)
      else {
        endRun()
        rows.push(s)
      }
    }
    endRun()
    rows.push(...turn.slice(end))
    turn = []
  }
  const hidden = carriedByCards(items)
  items.forEach((item, at) => {
    if (hidden.has(at)) return
    if (item.kind !== 'user' && item.kind !== 'report') turn.push({ at, item })
    else {
      endTurn(false)
      rows.push({ at, item })
    }
  })
  endTurn(
    unfoldLast ||
      turn.some((s) => waiting(s.item) || asking(s.item)) ||
      (live && turn.some((s) => askedUser(s.item))),
  )
  return rows
}

function updateChat(state: State, id: string, update: (c: ChatView) => ChatView): State {
  return { ...state, chats: state.chats.map((c) => (c.id === id ? update(c) : c)) }
}

const keepSelection = (state: State): State =>
  state.chats.some((c) => c.id === state.selectedId)
    ? state
    : { ...state, selectedId: chatTree(state.chats).active[0]?.chat.id ?? '' }

const endsText = (entry: ChatEntry) =>
  entry.type === 'text.completed' || entry.type === 'turn.completed' || entry.type === 'session.ended'

export function reduce(state: State, action: Action): State {
  const next = follow(state, reduceAll(state, action))
  return action.type === 'snapshot' || action.type === 'chat.removed' ? forget(next) : next
}

/**
 * When the selected chat changes, by a click or because its chat went: the right panel, the dock, popups and launchers
 * draw the next chat's context, extension UI and panel views from the caches, so nothing blinks empty in between. A
 * chat not seen yet borrows the last chat's, marked stale (drawn inert), until its own arrive moments later, rather
 * than flashing an empty panel, a Loading line or a popup that closes and opens again. Borrowed views a chat never
 * replaced are dropped when it's left, so coming back to it can't show another chat's.
 */
function follow(before: State, state: State): State {
  const from = before.selectedId
  const to = state.selectedId
  if (to === from) return state
  const items = state.contexts[to]
  const borrowed = state.context && { chatId: to, items: state.context.items, stale: true as const }
  const context = items ? { chatId: to, items } : to ? borrowed : undefined
  const ui = state.extensionUi && { ...state.extensionUi, chatId: to, stale: true as const }
  const extensionUi = state.extensionUis[to] ?? (to ? ui : undefined)
  const panelViews: State['panelViews'] = {}
  for (const [key, entry] of Object.entries(state.panelViews)) {
    const left = key.startsWith(`${from}/`)
    if (!left || !entry.stale) panelViews[key] = entry
    const mine = left && to && `${to}/${key.slice(from.length + 1)}`
    if (mine && !state.panelViews[mine]) panelViews[mine] = { ...entry, stale: true }
  }
  return { ...state, context, extensionUi, panelViews }
}

// Drops what's cached for chats that are gone.
function forget(state: State): State {
  const ids = new Set(state.chats.map((c) => c.id))
  const kept = <T>(record: Record<string, T>) => Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)))
  const live = ([key]: [string, unknown]) => ids.has(key.slice(0, key.indexOf('/')))
  const views = Object.entries(state.panelViews).filter(live)
  const details = Object.entries(state.detailViews).filter(live)
  return {
    ...state,
    contexts: kept(state.contexts),
    extensionUis: kept(state.extensionUis),
    panelViews: Object.fromEntries(views),
    detailViews: Object.fromEntries(details),
  }
}

/** The global AGENTS.md as Settings → Agents → About you edits it: always on, counted as every count is. */
const aboutYouItem = (path: string, text: string): ContextItem => ({
  section: 'agents',
  path,
  from: GLOBAL_CONTEXT,
  text,
  tokens: estimateTokens(text.trim()),
})

function reduceAll(state: State, action: Action): State {
  // For an action about one chat: that chat, changed.
  const changeChat = (update: (c: ChatView) => ChatView) => updateChat(state, (action as { chatId: string }).chatId, update)
  switch (action.type) {
    case 'snapshot':
      return keepSelection({
        ...state,
        loaded: true,
        engines: action.engines,
        accounts: action.accounts,
        chats: action.chats.map(toView),
        extensions: action.extensions,
        modelLists: action.modelLists,
        memory: action.memory ?? {},
        groups: action.groups ?? [],
        workers: action.workers,
        ...(action.engineTools && { engineTools: action.engineTools }),
        corePrompts: action.corePrompts,
        workFolder: action.workFolder,
        themes: action.themes,
        installed: action.installed,
        communityExtensions: action.communityExtensions,
        marketplace: action.marketplace ?? true,
        restart: action.restart,
        connectivity: action.connectivity ?? { offline: false },
        ...(action.instructions && { aboutYou: aboutYouItem(action.instructions.path, action.instructions.text) }),
      })
    case 'engine.updated':
      return { ...state, engines: state.engines.map((e) => (e.id === action.engine.id ? action.engine : e)) }
    case 'engines.updated':
      return { ...state, engines: action.engines }
    case 'accounts.updated': {
      const { engine } = action.accounts
      const known = state.accounts.some((a) => a.engine === engine)
      const accounts = known
        ? state.accounts.map((a) => (a.engine === engine ? action.accounts : a))
        : [...state.accounts, action.accounts]
      return { ...state, accounts }
    }
    case 'chat.added':
      return {
        ...state,
        chats: state.chats.some((c) => c.id === action.chat.id) ? state.chats : [...state.chats, toView(action.chat)],
        // A worker appears under its space without taking the view from the chat the user is reading.
        selectedId: action.chat.parentId || ('behind' in action && action.behind) ? state.selectedId : action.chat.id,
      }
    case 'chat.updated':
      // The core sends the chat's whole info, and JSON drops a cleared field (pinned, model, thinking, run…), so the
      // update replaces the info outright; only what the UI keeps of its own carries over.
      return updateChat(state, action.chat.id, ({ status, steers, items, entries, from, shift, window, paged, draft, queue, queueEdited, waits, usage, workersUsage, cutOff }) => ({
        ...action.chat,
        status,
        ...(steers && { steers }),
        items,
        entries,
        from,
        shift,
        window,
        paged,
        draft,
        queue,
        ...(queueEdited && { queueEdited }),
        waits,
        usage,
        workersUsage,
        ...(cutOff !== undefined && { cutOff }),
      }))
    case 'chat.removed': {
      const chats = state.chats.filter((c) => c.id !== action.chatId)
      const removed = familyOf(state.chats, action.chatId)
      if (!removed.some((c) => c.id === state.selectedId)) return keepSelection({ ...state, chats })
      // A worker goes once it's done, with any below it; whoever was watching lands on the chat above them.
      const parentId = removed[0]?.parentId
      return keepSelection({ ...state, chats, selectedId: parentId ?? state.selectedId })
    }
    case 'chat.entry':
      return changeChat((c) => {
        const next: ChatView = {
          ...c,
          items: applyEntry(c.items, action.entry, c.entries && (c.from ?? 0) + logged(c.entries)),
          ...(c.entries && { entries: [...c.entries, action.entry] }),
          draft: endsText(action.entry) ? '' : c.draft,
        }
        // Nobody reads the latest part's front while the chat isn't shown, or while its view is far back (in the
        // window): it stays about a page long however much the chat runs.
        const away = c.id !== state.selectedId || !!c.window
        return away && endsText(action.entry) && tailStart(next, TAIL_KEEP) !== undefined ? { ...trimmed(next), window: c.window } : next
      })
    case 'chat.history':
      return changeChat((c) => {
        const skip = c.paged?.skip
        const at = skip?.indexOf(action.after!) ?? -1
        if (at >= 0) return { ...c, paged: { ...c.paged!, skip: skip!.toSpliced(at, 1) } }
        const way = action.after === undefined ? 'before' : 'after'
        return { ...withPage(c, action), paged: { before: 0, after: 0, ...c.paged, [way]: (c.paged?.[way] ?? 0) + 1 } }
      })
    case 'chat.unload':
      return changeChat((c) => unloaded(c, action.from, action.to))
    case 'chat.skip':
      return changeChat((c) => skipPage(c, action.after))
    // Messages were deleted: the latest page again, built anew, in place of every page loaded so far.
    case 'chat.log':
      return changeChat((c) => ({
        ...c,
        window: undefined,
        entries: action.entries,
        items: itemsOf(action.entries, action.from),
        from: action.from,
        shift: 0,
      }))
    // A message the core refused goes back to the composer (chat/come-back.ts), and a toast says why. Refused because the
    // system can't sandbox: the toast offers the shield's Allow all confirm for that chat (only opens it), and says why
    // below when the core knows (detail).
    case 'chat.refused': {
      const offer = refusedForSandbox(action.error) && state.chats.some((c) => c.id === action.chatId)
      return withToast(state, { message: action.error, detail: action.detail, kind: 'error', ...(offer && { action: allowAllAction(action.chatId) }) })
    }
    case 'chat.delta':
      return changeChat((c) => ({ ...c, draft: c.draft + action.text }))
    case 'chat.thinking':
      return changeChat((c) => ({
        ...c,
        items: applyEntry(c.items, { type: 'thinking.shown', text: action.text }),
        ...(c.entries && { entries: withThinking(c.entries, action.text) }),
      }))
    case 'chat.status':
      return changeChat(({ steers: _, ...c }) => ({
        ...c,
        status: action.status,
        ...(action.steers && { steers: true }),
        // Carried on, a subagent is no longer one a restart cut off.
        ...(c.cutOff && action.status !== 'idle' && { cutOff: false }),
      }))
    // A /usage being checked shows as a card that says so, until its report arrives.
    case 'chat.usageCheck':
      return changeChat((c) => {
        const items = c.items.filter((i) => !(i.kind === 'usage' && i.checking))
        const engine = c.run?.engine ?? c.engine
        return { ...c, items: action.checking ? [...items, { kind: 'usage', engine, checking: true }] : items }
      })
    case 'chat.queue':
      return changeChat((c) => ({ ...c, queue: action.queue }))
    case 'chat.queueEdited': {
      const { id, error } = action
      return changeChat((c) => ({ ...c, queueEdited: { id, ...(error && { error }), nonce: (c.queueEdited?.nonce ?? 0) + 1 } }))
    }
    case 'chat.usage': {
      const { usage, workers } = action
      return changeChat((c) => ({ ...c, usage, ...(workers && { workersUsage: workers }) }))
    }
    case 'chat.waits': {
      const { waits } = action
      return changeChat(({ waits: _, ...c }) => (waits.length ? { ...c, waits } : c))
    }
    case 'chat.context': {
      const { chatId, items } = action
      const contexts = { ...state.contexts, [chatId]: items }
      return { ...state, contexts, ...(chatId === state.selectedId && { context: { chatId, items } }) }
    }
    case 'chat.extensions': {
      const { chatId, panels, commands, statusLines, messageActions, messageDetails, toggles, noteViews, fileOpener } = action
      const extensionUi = {
        chatId,
        panels,
        commands,
        ...(statusLines && { statusLines }),
        ...(messageActions && { messageActions }),
        ...(messageDetails && { messageDetails }),
        // None, rather than not told yet (drafts.ts turnOnModes).
        toggles: toggles ?? [],
        ...(noteViews && { noteViews }),
        ...(fileOpener && { fileOpener }),
      }
      const extensionUis = { ...state.extensionUis, [chatId]: extensionUi }
      return { ...state, extensionUis, ...(chatId === state.selectedId && { extensionUi }) }
    }
    case 'extension.panel': {
      const { view, error } = action
      const key = panelKey(action.chatId, action.extension, action.panel)
      return { ...state, panelViews: { ...state.panelViews, [key]: { ...(view && { view }), ...(error && { error }) } } }
    }
    case 'extension.detail': {
      const { view, error } = action
      const key = `${action.chatId}/${action.extension}/${action.detail}/${action.entry}`
      return { ...state, detailViews: { ...state.detailViews, [key]: { ...(view && { view }), ...(error && { error }) } } }
    }
    case 'extension.noteView': {
      const { view, error } = action
      const key = noteViewKey(action.chatId, action.extension, action.noteView, action.key)
      return { ...state, detailViews: { ...state.detailViews, [key]: { ...(view && { view }), ...(error && { error }) } } }
    }
    case 'context.file': {
      const withText = (items: ContextItem[]) => items.map((i) => (i.path === action.path ? { ...i, text: action.text } : i))
      const contexts = Object.fromEntries(Object.entries(state.contexts).map(([id, items]) => [id, withText(items)]))
      const { context, aboutYou } = state
      return {
        ...state,
        contexts,
        ...(context && { context: { ...context, items: withText(context.items) } }),
        ...(aboutYou?.path === action.path && { aboutYou: aboutYouItem(action.path, action.text) }),
      }
    }
    case 'extension.updated': {
      const known = state.extensions.some((m) => m.id === action.extension.id)
      const extensions = known ? state.extensions.map((m) => (m.id === action.extension.id ? action.extension : m)) : [...state.extensions, action.extension]
      return { ...state, extensions }
    }
    case 'extension.removed':
      return { ...state, extensions: state.extensions.filter((m) => m.id !== action.extensionId) }
    case 'communityExtensions.updated':
      return { ...state, communityExtensions: action.enabled }
    case 'marketplace.updated':
      return { ...state, marketplace: action.enabled }
    case 'restart.updated':
      return { ...state, restart: action.restart }
    case 'connectivity':
      return { ...state, connectivity: action.connectivity }
    case 'models.updated':
      return { ...state, modelLists: action.lists }
    case 'groups.updated':
      return { ...state, groups: action.groups }
    case 'memory.updated':
      return { ...state, memory: action.memory }
    case 'workers.updated':
      return { ...state, workers: action.workers }
    case 'engineTools.updated':
      return { ...state, engineTools: action.engineTools }
    case 'corePrompts.updated':
      return { ...state, corePrompts: action.prompts }
    case 'workFolder.updated':
      return { ...state, workFolder: action.workFolder }
    case 'themes.updated':
      return { ...state, themes: action.themes }
    case 'market.installed': {
      // Only what was just written drops its failure: another item's update still failed.
      const before = new Map(state.installed?.map((item) => [marketKey(item.kind, item.id), item]))
      const written = new Map(action.items.map((item) => [marketKey(item.kind, item.id), item] as const).filter(([key, item]) => !sameInstall(before.get(key), item)))
      const marketFailures = Object.fromEntries(Object.entries(state.marketFailures).filter(([key]) => !written.has(key)))
      return { ...state, installed: action.items, marketFailures, catalog: withNewer(state.catalog, written) }
    }
    case 'extension.marketView': {
      const { extensionId, item, view, error } = action
      return { ...state, marketViews: { ...state.marketViews, [`${extensionId}:${item}`]: { view, error } } }
    }
    case 'marketplace.catalog': {
      const { type: _, ...catalog } = action
      // One read from disk only fills an empty list; it never replaces what was looked up since.
      if (catalog.saved && state.catalog) return state
      const last = state.catalog?.entries ? { entries: state.catalog.entries, checkedAt: state.catalog.checkedAt } : state.catalog?.last
      return { ...state, catalog: { ...catalog, ...(catalog.error && last && { last }) } }
    }
    case 'market.localInstalled':
    case 'market.localFailed': {
      const { type: _, ...answer } = action
      return { ...state, localInstall: { ...answer, count: (state.localInstall?.count ?? 0) + 1 } }
    }
    case 'market.installFailed': {
      const key = marketKey(action.kind, action.id)
      const count = (state.marketFailures[key]?.count ?? 0) + 1
      return { ...state, marketFailures: { ...state.marketFailures, [key]: { error: action.error, count } } }
    }
    case 'terminal.result': {
      const { [terminalKey(action.chatId, action.path)]: _, ...rest } = state.terminalErrors
      const terminalErrors = action.error ? { ...rest, [terminalKey(action.chatId, action.path)]: action.error } : rest
      return { ...state, terminalErrors }
    }
    // Shown by the notifier (notifications.ts), not kept in state.
    case 'notify':
    // A new mark's name field (chat/message-actions.tsx), not kept in state.
    case 'extension.message.naming':
    // Open or close a dock, a tab or a popup (main.tsx), not kept in state.
    case 'extension.panel.show':
    case 'extension.panel.close':
    // Open a chat for an extension, or for kothar space (main.tsx), which then selects it.
    case 'extension.chat.open':
    case 'chat.show':
    // Kept by the file link cache, so a check's answer re-renders only the messages that asked.
    case 'files.checked':
    case 'file.shown':
    // Kept by Copy changes back (folder-copies-store.ts), the only one that reads it.
    case 'context.copyChanges':
    // Kept by Import from your setup (import-projects.tsx).
    case 'projects.suggested':
    case 'setup.imported':
    case 'carryover.parsed':
    // Kept by Settings → Tools and context (tool-cost-store.ts), which asks for it.
    case 'toolCost':
    case 'context.reply':
    case 'toolFrame':
    case 'toolFrame.reply':
    // Routed to the find bar that asked (chat/find.tsx).
    case 'find.results':
    // Routed to the changes line that asked (chat/changes-line.tsx).
    case 'changes.diffed':
    // Routed to the message box it goes back to (chat/take-back.ts).
    case 'chat.takenBack':
    // Routed to Install from folder, which asks before installing (local-install.ts).
    case 'market.localChecked':
      return state
    case 'search.results':
      return { ...state, search: { id: action.id, query: action.query, hits: action.hits } }
    case 'error':
      // On screen until it's saved instead (unsaved-store.ts).
      if (action.unsaved) return state
      return withToast(state, { message: action.message, kind: 'error' })
    // Another window answered this card first: no toast, the card itself says so (answeredElsewhere).
    case 'request.answered':
      return changeChat((c) => ({ ...c, items: answeredElsewhere(c.items, action.requestId) }))
    case 'toast':
      return withToast(state, action.toast)
    case 'connection':
      return { ...state, connected: action.connected, rejected: action.rejected ?? false }
    case 'select':
      // The chat left goes back to its latest page: its view opens at the bottom again, and it holds little meanwhile.
      if (action.chatId === state.selectedId) return state
      return { ...updateChat(state, state.selectedId, (c) => trimmed(c)), selectedId: action.chatId }
    case 'toast.dismiss':
      return { ...state, toasts: state.toasts.filter((t) => t.id !== action.id) }
    // Kept apart, for the sidebar's "Couldn't open" rows (damaged-spaces-store.ts).
    case 'spaces.damaged':
    // Kept apart, for the notice over the chat (unsaved-store.ts).
    case 'unsaved':
    // Straight into its chat's message box (chat/come-back.ts).
    case 'chat.undone':
    // The outbox's (connection.ts).
    case 'chat.accepted':
      return state
    // A message from a newer Kothar than this window.
    default:
      action satisfies never
      return state
  }
}

// Marks the card with this request as answered in another window, wherever it sits: a permission or question of its
// own, or a tool call's permission. Other items keep their identity, so their rows don't re-render.
const answeredElsewhere = (items: Item[], requestId: string): Item[] =>
  items.map((item): Item => {
    if ((item.kind === 'permission' || item.kind === 'question') && item.requestId === requestId) return { ...item, elsewhere: true }
    if (item.kind === 'tool' && item.permission?.requestId === requestId) return { ...item, permission: { ...item.permission, elsewhere: true } }
    return item
  })

export const panelKey = (chatId: string, extension: string, panel: string) => `${chatId}/${extension}/${panel}`

const newestFirst = (a: ChatView, b: ChatView) => b.createdAt.localeCompare(a.createdAt)

export type TreeRow = { chat: ChatView; depth: number }

/** The sidebar group a space sits in: its own group if that still exists. Pinned spaces show in Pinned instead. */
export const groupOf = (chat: Pick<ChatView, 'group'>, groups: readonly SpaceGroup[]): SpaceGroup | undefined =>
  chat.group === undefined ? undefined : groups.find((g) => g.id === chat.group)

/**
 * How active spaces sort, top to bottom as the sidebar lists them: pinned first, then each group's spaces in the
 * groups' order, then the ungrouped ones; by their place within each.
 */
function bySidebarPlace(groups: readonly SpaceGroup[]) {
  const rank = (c: ChatView) => {
    if (c.pinned) return -1
    const group = groupOf(c, groups)
    return group ? groups.indexOf(group) : groups.length
  }
  return (a: ChatView, b: ChatView) => rank(a) - rank(b) || bySpaceOrder(a, b)
}

export function chatTree(chats: ChatView[], groups: readonly SpaceGroup[] = []) {
  const below = (chat: ChatView, archived: boolean) =>
    chats
      .filter((c) => c.parentId === chat.id && c.archived === archived)
      .sort((a, b) => Number(!!b.worker) - Number(!!a.worker) || newestFirst(a, b))
  const walk = (chat: ChatView, depth: number, archived: boolean): TreeRow[] => [
    { chat, depth },
    ...below(chat, archived).flatMap((c) => walk(c, depth + 1, archived)),
  ]
  const activeRoots = chats.filter((c) => !c.archived && !chats.some((p) => p.id === c.parentId))
  const archivedRoots = chats.filter((c) => c.archived && !chats.find((p) => p.id === c.parentId)?.archived)
  return {
    active: activeRoots
      .sort((a, b) => Number(!!b.extension) - Number(!!a.extension) || bySidebarPlace(groups)(a, b))
      .flatMap((c) => walk(c, 0, false)),
    archived: archivedRoots.sort(newestFirst).flatMap((c) => walk(c, 0, true)),
  }
}

export const familyOf = (chats: ChatView[], chatId: string): ChatView[] => [
  ...chats.filter((c) => c.id === chatId),
  ...chats.filter((c) => c.parentId === chatId).flatMap((c) => familyOf(chats, c.id)),
]

/** The chat and the chats above it, nearest first, ending at its space. */
export const terminalKey = (chatId: string, path: string) => `${chatId}\n${path}`

export function lineOf(chats: ChatView[], chat: ChatView): ChatView[] {
  const parent = chats.find((c) => c.id === chat.parentId)
  return parent ? [chat, ...lineOf(chats, parent)] : [chat]
}

export const pendingIn = (chat: ChatView): Permission[] =>
  chat.status !== 'waiting'
    ? []
    : chat.items.flatMap((i) =>
        i.kind === 'permission' && i.outcome === 'pending'
          ? [i]
          : i.kind === 'tool' && i.permission?.outcome === 'pending'
            ? [i.permission]
            : [],
      )

/** The questions a waiting chat asks that no one has answered yet. */
export const questionsIn = (chat: ChatView): Extract<Item, { kind: 'question' }>[] =>
  chat.status !== 'waiting'
    ? []
    : chat.items.filter((i): i is Extract<Item, { kind: 'question' }> => i.kind === 'question' && i.outcome === 'pending')

export type WorkerRequest =
  | { kind: 'permission'; chat: ChatView; permission: Permission }
  | { kind: 'question'; chat: ChatView; question: Extract<Item, { kind: 'question' }> }

/** Permission requests and questions waiting in the workers below a chat, which the user answers from that chat. */
export const workerRequests = (chats: ChatView[], chatId: string): WorkerRequest[] =>
  familyOf(chats, chatId)
    .slice(1)
    .filter((c) => c.worker && !c.archived)
    .flatMap((chat): WorkerRequest[] => [
      ...pendingIn(chat).map((permission) => ({ kind: 'permission' as const, chat, permission })),
      ...questionsIn(chat).map((question) => ({ kind: 'question' as const, chat, question })),
    ])

/**
 * Reconnect's wait: a turn cut off by a network error, held until the connection is back. The user needn't act on it
 * (it continues by itself), so it never badges the Inbox, and the box says it waits for the connection. Known by id
 * since an extension's wait can't yet say it needs no answer (a gap in the extension API, like the defaults in
 * docs/decisions.md); Reconnect is a built-in part of Kothar.
 */
const CONNECTION_WAIT = 'reconnect'
const waitsForConnection = (wait: { extension: string; goesOn?: boolean }) => wait.extension === CONNECTION_WAIT && !wait.goesOn

/**
 * A wait the chat gets past by itself (ExtensionWait.goesOn), such as Reconnect's pause until a usage limit resets:
 * nothing for the user to do, so it's one calm line, never an amber card, a badge in the Inbox or an amber dot.
 */
export const goesOnByItself = (wait: { extension: string; goesOn?: boolean }) => wait.goesOn === true || waitsForConnection(wait)

/**
 * What a waiting chat waits on when it isn't an approval or a question (composer.tsx WaitsOn), else undefined. Reconnect
 * waits for the connection or for the engine's service by why the turn ended, which the chat's last error says too.
 */
export function waitsOnOf(chat: Pick<ChatView, 'status' | 'items' | 'waits'>): 'connection' | 'service' | 'paused' | 'you' | undefined {
  if (chat.status !== 'waiting' || !chat.waits?.length) return undefined
  if (chat.items.some((i) => (i.kind === 'permission' || i.kind === 'question') && i.outcome === 'pending')) return undefined
  if (chat.waits.some((w) => !goesOnByItself(w))) return 'you'
  if (!chat.waits.some(waitsForConnection)) return 'paused'
  const error = chat.items.findLast((i) => i.kind === 'error')
  return error?.errorKind === 'overloaded' ? 'service' : 'connection'
}

/**
 * A chat's status as its sidebar dot says it: a chat paused only until it goes on by itself (a usage limit's reset)
 * reads as idle, since amber means waiting on you. Reconnect's wait for the connection keeps its amber, as before. An
 * idle chat whose queue waits on a message left open to edit (turn-queue.ts) waits on you too.
 */
export const dotStatus = (chat: Pick<ChatView, 'status' | 'items' | 'waits' | 'queue' | 'archived'>): ChatStatus =>
  waitsOnOf(chat) === 'paused' ? 'idle' : chat.status === 'idle' && !chat.archived && chat.queue.some((q) => q.editing) ? 'waiting' : chat.status

/** Whether a message is a command answered by a card instead of a reply (/usage on its own, as core usage-command.ts). */
export const answeredByCard = (text: string, attachments = 0) => attachments === 0 && text.trim() === '/usage'

/** What extensions wait on the user for in a chat and the workers below it, answered from that chat. */
export const waitsBelow = (chats: ChatView[], chatId: string) =>
  familyOf(chats, chatId)
    .filter((c, i) => i === 0 || (c.worker && !c.archived))
    .flatMap((chat) => (chat.waits ?? []).map((wait) => ({ chat, wait })))

export function folderOf(chats: ChatView[], chat: ChatView): string | undefined {
  const parent = chats.find((c) => c.id === chat.parentId)
  return chat.folders[0] ?? (parent && folderOf(chats, parent))
}

export const storedFlag = (value: string | null, fallback: boolean) =>
  value === 'true' || value === 'false' ? value === 'true' : fallback

export const folderName = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

export const engineName = (engine?: Pick<EngineInfo, 'id' | 'name'>) => engine?.name ?? engine?.id ?? ''

// A model on an engine as one Select value; model ids can hold '/', never a newline.
// A model list in Settings → Models: Kothar's own (Chat, Workers), then each role an extension that's on declares
// (the core sends an extension's modelRoles only while it runs), in extension order.
type ShownRole = { id: string; label: string; description?: string; extension?: string }
const CORE_ROLE_ABOUT: Record<(typeof CORE_MODEL_ROLES)[number], string> = {
  chat: 'Chats you start.',
  workers: 'Every subagent no other list is for.',
}
export function modelRolesOf(extensions: readonly ExtensionInfo[] = []): ShownRole[] {
  return [
    ...CORE_MODEL_ROLES.map((id) => ({ id, label: ROLE_NAMES[id], description: CORE_ROLE_ABOUT[id] })),
    ...extensions.flatMap((e) => (e.modelRoles ?? []).map((role) => ({ ...role, extension: e.name }))),
  ]
}

/** A role's name ("Planning"), or the Chat list's when it has no models of its own or no extension that's on declares it. */
export function listNameOf(role: string | undefined, lists: ModelLists | undefined, extensions?: readonly ExtensionInfo[]) {
  const shown = role === undefined ? undefined : modelRolesOf(extensions).find((r) => r.id === role)
  return shown && lists?.[shown.id]?.length ? shown.label : ROLE_NAMES.chat
}

/** The name of the model a chat runs (its Run), as its engine lists it, else its id; undefined while nothing runs. */
export const runName = (engines: readonly EngineInfo[], run?: Pick<Run, 'engine' | 'model'>) =>
  run && (engines.find((e) => e.id === run.engine)?.models?.find((m) => m.id === run.model)?.label ?? run.model)

export const modelKey = (choice: { engine: string; model: string }) => `${choice.engine}\n${choice.model}`
export const fromModelKey = (key: string) => {
  const [engine = '', model = ''] = key.split('\n')
  return { engine, model }
}

// name: the model's own label; label: with its engine added when more than one engine offers models; group: the engine.
type ModelChoice = { engine: string; model: string; name: string; label: string; group: string }

/** The model menus' search box (Select's `search`): the composer's chip and Settings' Add model. */
export const MODEL_SEARCH = { label: 'Search models', empty: 'No models match' }

/** Every model the engines that are on offer, labelled with its engine when more than one engine offers models. */
export function modelChoices(engines: EngineInfo[]): ModelChoice[] {
  const offering = engines.filter((e) => e.enabled && e.models?.length)
  const mixed = offering.length > 1
  return offering.flatMap((e) =>
    e.models!.map((m) => ({
      engine: e.id,
      model: m.id,
      name: m.label,
      label: mixed ? `${m.label} · ${engineName(e)}` : m.label,
      group: engineName(e),
    })),
  )
}

/**
 * What a chat's model and thinking pickers show: what it runs (the core's pick, sent with the chat), the models it can
 * pick and the levels the running model takes. `runnable` is false when sending would fail: nothing can run, unless
 * its engine lists no models (not detected yet), in which case the engine runs as is.
 */
export function modelMenu(chat: ChatView, engines: EngineInfo[]) {
  const { run } = chat
  const engine = engines.find((e) => e.id === (run?.engine ?? chat.engine))
  const choices = modelChoices(engines)
  // A pick of the chat's own that can't run stays on show, so the user sees why nothing runs.
  if (!run && chat.model && !choices.some((c) => c.engine === chat.engine && c.model === chat.model)) {
    const label = `${chat.model} (not available)`
    choices.push({ engine: chat.engine, model: chat.model, name: label, label, group: engineName(engine) || chat.engine })
  }
  const runnable = run !== undefined || (engine?.enabled === true && !engine.models?.length)
  const shown = run ?? (chat.model ? { engine: chat.engine, model: chat.model } : undefined)
  return {
    run,
    runnable,
    value: shown && modelKey(shown),
    choices,
    thinking: run?.thinking,
    levels: run ? levelsOf(engine, run.model) : [],
    /** The level the running model takes when none is picked; the composer names the level only when it differs. */
    defaultThinking: run ? defaultLevel(engine, run.model) : undefined,
  }
}

export const MAX_PREVIEW_BYTES = 1_000_000

export function pinState(chat: ChatView, items: ContextItem[] | undefined, path: string) {
  if (chat.extension || chat.archived || !items) return undefined
  const pinned = items.some((i) => i.section === 'files' && i.from === chat.id && i.path === path)
  return pinned ? 'pinned' : 'unpinned'
}

export const previewText = (bytes: Uint8Array) =>
  looksBinary(bytes) ? undefined : new TextDecoder().decode(bytes.subarray(0, MAX_PREVIEW_BYTES), { stream: true })

type Catalog = { entries?: MarketEntry[]; checkedAt?: number }

const sameInstall = (a: InstalledItem | undefined, b: InstalledItem) => a?.version === b.version && a.updatedAt === b.updatedAt

// The catalog once these were installed. One from a newer release than it lists was published since: it learns of that
// release, so it never offers the older one as an update. The same object when there's nothing to learn.
function withNewer(catalog: State['catalog'], written: ReadonlyMap<string, InstalledItem>): State['catalog'] {
  const newer = ({ kind, id, latest }: MarketEntry) => {
    const item = written.get(marketKey(kind, id))
    return item?.source === 'marketplace' && item.tag && latest && latest.tag !== item.tag ? { tag: item.tag, version: item.version } : undefined
  }
  const learn = <T extends Catalog>(list: T): T =>
    list.entries?.some(newer)
      ? { ...list, entries: list.entries.map((e) => (newer(e) ? { ...e, latest: { ...e.latest, ...newer(e)!, notes: undefined, main: undefined } } : e)) }
      : list
  if (!catalog) return catalog
  const { last } = catalog
  const learned = last && learn(last)
  return learned === last ? learn(catalog) : { ...learn(catalog), last: learned }
}

// One key per installable thing: a theme and an extension may share an id.
export const marketKey = (kind: CatalogKind, id: string) => `${kind}:${id}`
