// A chat's life: loaded from the garage at start, made (a space, or a worker below a chat), renamed, archived, moved in
// the sidebar, and deleted with every chat below it. The core holds the chats map and passes in what these need; the
// files themselves are read and written by chat-store.ts.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ChatDetail, Extension, ExtensionContext, SpaceDetail } from '@kothar/extension-api'
import type { Chat } from './chat.ts'
import type { LogsAhead } from './logs-ahead.ts'
import { quitMidTurn, readChat, readJson, storedChatIds } from './chat-store.ts'
import { takeStreamed } from './streamed-text.ts'
import { messageOf } from './util.ts'
import type { DeclaredChat } from './community-load.ts'
import { checkPath } from './context.ts'
import type { ExtensionHook } from './extensions.ts'
import { PARENT_VIEW_FILE } from './instruction-parts.ts'
import { messagesOf, viewText, type MemoryView } from './memory.ts'
import type { openModels } from './models.ts'
import type { Settings } from './settings-type.ts'
import { isUnread } from './damaged-file.ts'
import { carryRole, editedRole, FIRST_SPACE_NAME, homeAsSpace, isOldHome, noChatsYet, roleNotCarried, type OtherChat } from './home-to-space.ts'
import { HELD_FILE, readHeld, saveHeld } from './held-store.ts'
import { readQueue } from './queue-store.ts'
import { readHandedBack, type HandBacks } from './hand-backs.ts'
import {
  bySpaceOrder,
  FIRST_SPACE_ID,
  isLastSpace,
  LAST_SPACE,
  CUT_OFF_BY_RESTART_START,
  QUIT_MID_TURN,
  withoutBidiControls,
  UNPIN_NEIGHBOURS,
  type UnpinSpot,
  type ChatEntry,
  type ChatInfo,
  type ChatState,
  type CoreMessage,
  type DamagedSpace,
  type MemoryMessage,
  type ModelRole,
  type NewChat,
  type QueuedMessage,
  type WorkerCheckout,
} from './shared.ts'

// What createChat takes: a new space from the UI or an extension, or (parentId and worker) a worker below a chat.
export type ChatSpec = NewChat & {
  parentId?: string
  worker?: boolean
  role?: ModelRole
  quiet?: boolean
  showReport?: boolean
  // A worker without an engine of its own: runs on the first row of its list on another engine than this one, if any.
  avoidEngine?: string
  // A worker the agent picked a model for (spawn_subagent's model, with Settings → Subagents' Agents pick models on):
  // its own pick of that model on `engine`, as if picked in its composer. The caller checks the engine offers it.
  model?: string
  // A worker's checkouts: its own worktrees or the space's. Absent: Settings → Agents › Subagents for an agent's or a
  // shown worker, the space's for a quiet one (an extension's own work, such as research, rarely edits a repo).
  checkout?: WorkerCheckout
}

export type ChatLifecycleDeps = {
  /** A new space's permission switches: the default profile's, if Settings names one (profiles.ts). */
  newSpacePermissions?: () => Partial<ChatInfo>
  chats: Map<string, Chat>
  chatsDir: string
  /** For the Home chat's upgrade (home-to-space.ts): the work folder, and the user's edit of its role. */
  settings: Pick<Settings, 'workFolder' | 'prompts'>
  /** The logs read before the core opened (logs-ahead.ts). */
  logs?: LogsAhead
  home: string
  now: () => Date
  broadcast: (message: CoreMessage) => void
  // The chats extensions declare (Home), loaded first and named as declared.
  extensionChats: readonly DeclaredChat[]
  models: Pick<ReturnType<typeof openModels>, 'engineFor' | 'pinOn' | 'engineOtherThan'>
  // Whether a child can be started on this role: Kothar's own, or one an extension that's on declares.
  liveRole: (role: unknown) => boolean
  checkEngine: (engine: string) => void
  checkEnabled: (engine: string) => void
  chatFor: (chatId: string) => Chat
  parentOf: (chat: Chat) => Chat | undefined
  childrenOf: (chat: Chat) => Chat[]
  familyOf: (chat: Chat) => Chat[]
  checkActive: (chat: Chat) => void
  saveChat: (chat: Chat) => void
  handBacks: Pick<HandBacks, 'loaded'>
  updateChat: (chat: Chat, change: Partial<ChatInfo>) => void
  append: (chat: Chat, entry: ChatEntry) => void
  shownState: (chat: Chat) => ChatState
  detailOf: (chat: Chat) => ChatDetail
  spaceOf: (chat: Chat) => SpaceDetail
  // A parent's memory as a new worker's frozen view of it.
  viewOf: (chat: Chat, messages: MemoryMessage[], tools: boolean) => MemoryView
  takesMcp: (engine: string) => boolean
  callExtensions: (hook: ExtensionHook, run: (extension: Extension, context: ExtensionContext) => unknown) => void
  /** A new space: extensions' one-off upgrades from before it count as done there (extension-upgrades.ts). */
  spaceCreated?: (chat: Chat) => void
  // What ends with a removed chat: its session, its panels, its work folder.
  stopSession: (chat: Chat) => void
  forgetChat: (chatId: string) => void
  /** Before the chats' folders go: a removed worker's usage moves to the chat above (core.ts keepUsage). */
  keepUsage?: (family: Chat[]) => void
  removeWorkDir: (chat: Chat) => Promise<void>
  // Adds a message to a chat's queue without sending it (it runs once the core resumes, turn.ts resumeQueues).
  queueMessage: (chat: Chat, message: Omit<QueuedMessage, 'id'>) => void
  // A space is deleted or archived with messages from other spaces still in its queue: their senders hear that no
  // answer comes (space-messages.ts). One deleted before its last turn's reply went back hands that over first.
  spaceGoes?: (chat: Chat, why: 'deleted' | 'archived') => void
  // Whether a sidebar group with this id exists (groups.ts).
  hasGroup: (id: string | undefined) => boolean
  // Settings → Agents › Subagents: whether a new worker gets worktrees of its own by default.
  ownCheckouts: () => boolean
}

// Why a worker Kothar's quit or crash cut off reported early, in its report to its lead.
export const CUT_OFF_BY_RESTART =
  `${CUT_OFF_BY_RESTART_START} Its chat is kept: send it a message with send_message to carry on where it stopped, ` +
  'clear it with stop_chat, or start a new subagent. Any changes in a worktree of its own wait for review.'

const checkName = (name: unknown) => {
  const trimmed = typeof name === 'string' ? withoutBidiControls(name).trim().replace(/\s+/g, ' ') : ''
  if (!trimmed) throw new Error('A chat needs a name')
  return trimmed
}

// chat is one of target's family (target itself, or a subagent below it). A running subagent is named, since the
// chat the user is removing can look idle while it works.
const checkRemovable = (target: Chat) => (chat: Chat) => {
  if (chat.info.extension) throw new Error(`${chat.info.name} cannot be archived or deleted`)
  if (chat.status === 'idle') return
  if (chat === target) throw new Error('Stop the running chat first')
  throw new Error(`Stop the subagent "${chat.info.name}" first: it's still working`)
}

// Where an unpinned space goes back in its place (the spaces it lands among, in order): next to the nearest of its old
// neighbours still there, closest first and the one above winning a tie; else its old index; with no spot saved (pinned
// before spots were kept, or a hand-edited chat.json), at the top.
function unpinIndex(spot: UnpinSpot | undefined, place: Pick<ChatInfo, 'id'>[]): number {
  if (!spot || typeof spot !== 'object') return 0
  const ids = place.map((c) => c.id)
  const near = (list: unknown) => (Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [])
  const [above, below] = [near(spot.above), near(spot.below)]
  for (let i = 0; i < Math.max(above.length, below.length); i++) {
    const up = ids.indexOf(above[i] ?? '')
    if (up >= 0) return up + 1
    const down = ids.indexOf(below[i] ?? '')
    if (down >= 0) return down
  }
  return Number.isInteger(spot.index) ? spot.index : 0
}

export function openChatLifecycle(deps: ChatLifecycleDeps) {
  const { chats, chatsDir, now, broadcast, models } = deps

  // The chats left as they are for an extension that isn't here (loadChat), and their subagents with them.
  const awayIds = new Set<string>()
  // The chats whose files couldn't be read (a damaged chat.json or log), and their subagents with them: left out and
  // left as they are, never written or removed, so the user can still recover them. startupProblems says which.
  const damagedIds = new Set<string>()
  const problems: string[] = []
  // The spaces among them (not subagents), by id: listed in the sidebar as "Couldn't open" until they open, so a space
  // with a damaged file never just vanishes. A subagent's damage is a problem, as its space still shows.
  const damaged = new Map<string, DamagedSpace>()
  const damagedChanged = () => broadcast({ type: 'spaces.damaged', spaces: damagedSpaces() })
  // What a stored chat.json says ties it to something: the extension that owns it, the lead of a subagent. A chat.json
  // that can't be read ties it to nothing; loading it says what's wrong.
  const savedLinks = (id: string): { extension?: string; parentId?: string } => {
    try {
      const raw = readJson(join(chatsDir, id, 'chat.json')) as { extension?: unknown; parentId?: unknown; worker?: unknown }
      return {
        // The Home chat is a space now, whatever its chat.json still says (home-to-space.ts).
        ...(!isOldHome(join(chatsDir, id), id, raw) && typeof raw.extension === 'string' && raw.extension ? { extension: raw.extension } : {}),
        ...(raw.worker && typeof raw.parentId === 'string' ? { parentId: raw.parentId } : {}),
      }
    } catch {
      return {}
    }
  }
  // The other chats as their files have them, for the Home chat's upgrade: they may not be loaded yet.
  const othersThan = (id: string): OtherChat[] =>
    storedChatIds(chatsDir).filter((other) => other !== id).flatMap((other) => {
      try {
        const { name, title, extension, parentId, archived } = readJson(join(chatsDir, other, 'chat.json')) as OtherChat & { title?: string }
        return [{ name: String(name ?? title ?? ''), extension, parentId, archived }]
      } catch {
        return []
      }
    })
  // What a chat.json that won't parse still shows: its name, and whether it's a subagent's. Read leniently from the
  // text, since a cut-off file is the usual damage and its first fields are whole. A damaged log leaves chat.json whole.
  const leftOf = (dir: string, id: string): { name?: string; subagent: boolean } => {
    let text = ''
    try {
      text = readFileSync(join(dir, 'chat.json'), 'utf8')
    } catch {
      return { subagent: false }
    }
    const field = (key: string) => {
      const found = new RegExp(`"${key}"\\s*:\\s*("(?:[^"\\\\\\n]|\\\\.)*")`).exec(text)
      try {
        return found ? (JSON.parse(found[1]!) as string) : undefined
      } catch {
        return undefined
      }
    }
    const oldHome = id === FIRST_SPACE_ID && field('extension') === 'home'
    const name = oldHome ? FIRST_SPACE_NAME : withoutBidiControls(field('name') ?? field('title') ?? '').trim()
    return { ...(name && { name }), subagent: /"worker"\s*:\s*true/.test(text) || field('parentId') !== undefined }
  }
  const loadChat = (dir: string, fallback: ChatInfo) => {
    const declared = deps.extensionChats.find((chat) => chat.id === fallback.id)
    const { info, entries, resave, away } = readChat(
      dir,
      fallback,
      declared && { name: declared.name, extension: declared.extension.id },
      deps.logs,
      (raw) => homeAsSpace(raw, { others: othersThan(fallback.id), workFolder: deps.settings.workFolder, roleEdited: !!editedRole(deps.settings) }),
    )
    // An extension's own chat whose extension isn't here (Home, uninstalled): left in the garage as it is, unshown and
    // unwritten, until the extension is back and declares it again.
    if (away) {
      awayIds.add(info.id)
      return undefined
    }
    // What couldn't be read of the chat's smaller files and the user would miss, said in the chat once it's loaded.
    const lost: string[] = []
    const chat: Chat = {
      info,
      dir,
      entries,
      status: 'idle',
      unsavedText: '',
      pendingRequests: new Map(),
      waits: new Map(),
      queue: readQueue(dir, (text) => lost.push(text)),
      handedBack: readHandedBack(dir),
      turns: 0,
    }
    // Before chat.json says it's a space, so a quit between the two does this again and finds it done.
    const role = info.upgrade?.role ? (finishRole(chat) ? 'done' : 'failed') : undefined
    if (role ? role === 'done' : resave) deps.saveChat(chat)
    chats.set(info.id, chat)
    deps.handBacks.loaded(chat)
    // What the cut-off reply had streamed is kept as its partial reply, before the note (streamed-text.ts). A file left
    // by a turn that did end (Kothar stopped between logging the end and removing it) is only removed.
    const cutOff = quitMidTurn(entries)
    const streamed = takeStreamed(dir, cutOff, (text) => lost.push(text))
    if (cutOff) {
      const at = now().toISOString()
      if (streamed.trim()) deps.append(chat, { at, type: 'text.completed', text: streamed })
      deps.append(chat, { at, type: 'turn.completed', error: QUIT_MID_TURN })
    }
    // A hold an extension asked to keep (ExtensionWait.keep, held-store.ts) comes back as it was: waiting, its bar
    // shown, a subagent not reporting, until the extension ends it (or isn't on, and core.ts lets go).
    const held = entries.length && !quitMidTurn(entries) ? readHeld(dir, (text) => lost.push(text)) : undefined
    if (held) {
      chat.held = { ...(held.error !== undefined && { error: held.error }) }
      for (const [extension, wait] of Object.entries(held.waits)) chat.waits.set(extension, wait)
      chat.status = 'waiting'
    } else if (existsSync(join(dir, HELD_FILE)) && !isUnread(join(dir, HELD_FILE))) {
      // Left by a turn that was cut off, or that no longer reads as a hold: it mustn't hold a later turn.
      try {
        saveHeld(dir, undefined)
      } catch (error) {
        console.error(`Kothar couldn't remove ${join(dir, HELD_FILE)}:`, error)
      }
    }
    for (const text of lost) {
      // Said once, however many starts a file stays unreadable.
      if (!entries.some((e) => e.type === 'extension.note' && e.text === text)) deps.append(chat, { at: now().toISOString(), type: 'extension.note', text })
    }
    // A new worker has no entries yet, so one with a log was here before this start (or its space's reopening).
    if (info.worker && entries.length && !held) chat.cutOff = true
    return chat
  }

  const upgraded = (chat: Chat, done: keyof NonNullable<ChatInfo['upgrade']>) => {
    const { upgrade, ...info } = chat.info
    const { [done]: _, ...left } = upgrade ?? {}
    chat.info = { ...info, ...(Object.keys(left).length > 0 && { upgrade: left }) }
  }
  // False: chat.json stays as it was for now, and the next start tries again.
  const finishRole = (chat: Chat) => {
    try {
      const role = editedRole(deps.settings)
      if (role) carryRole(chat.dir, role)
      upgraded(chat, 'role')
      return true
    } catch (error) {
      problems.push(roleNotCarried(chat.info.name, error))
      return false
    }
  }

  const freshInfo = (id: string, name: string): ChatInfo => ({
    id,
    name,
    folders: [],
    files: [],
    engine: models.engineFor(),
    archived: false,
    createdAt: now().toISOString(),
  })

  // Once, as the core opens: extensions' chats first, then every chat in the garage, then the workers left over from
  // before (restartedWorker). Nothing runs yet: what this queues runs once the core resumes.
  // Each chat loads on its own: one whose files are damaged is left out, with a problem naming the file, and the rest
  // load as usual. A damaged chat fails in readChat, before anything of it is written.
  const loadOne = (dir: string, fallback: ChatInfo) => {
    try {
      loadChat(dir, fallback)
    } catch (error) {
      chats.delete(fallback.id)
      damagedIds.add(fallback.id)
      const problem = `Kothar couldn't open a chat: ${messageOf(error)}. Its folder was left as it is, so it can still be recovered.`
      console.error(problem)
      const left = leftOf(dir, fallback.id)
      if (left.subagent) return void problems.push(problem)
      const declared = deps.extensionChats.find((chat) => chat.id === fallback.id)
      damaged.set(fallback.id, { id: fallback.id, name: declared?.name ?? left.name ?? 'Unnamed space', dir, reason: messageOf(error) })
    }
  }

  // A damaged space opens again once its files read (the user put back a copy or fixed it by hand), with the subagents
  // left out with it. Throws, changing nothing, while they still don't.
  const reopenSpace = (id: string) => {
    const space = damaged.get(id)
    if (!space) throw new Error('That space is already open')
    const declared = deps.extensionChats.find((chat) => chat.id === id)
    try {
      loadChat(space.dir, freshInfo(id, declared?.name ?? id))
    } catch (error) {
      chats.delete(id)
      throw new Error(`${space.name} still can’t be opened: ${messageOf(error)}`)
    }
    damaged.delete(id)
    damagedIds.delete(id)
    const opened = [id]
    for (let more = true; more; ) {
      more = false
      for (const childId of storedChatIds(chatsDir)) {
        const parentId = savedLinks(childId).parentId
        if (!damagedIds.has(childId) || parentId === undefined || !chats.has(parentId)) continue
        try {
          loadChat(join(chatsDir, childId), freshInfo(childId, childId))
          damagedIds.delete(childId)
          opened.push(childId)
          more = true
        } catch {
          chats.delete(childId)
        }
      }
    }
    for (const chatId of opened) {
      const chat = chats.get(chatId)
      if (chat) broadcast({ type: 'chat.added', chat: deps.shownState(chat) })
    }
    damagedChanged()
  }

  const loadAll = () => {
    for (const { id, name } of deps.extensionChats) loadOne(join(chatsDir, id), freshInfo(id, name))
    const stored = storedChatIds(chatsDir).filter((id) => !chats.has(id))
    const first = join(chatsDir, FIRST_SPACE_ID)
    // Its log without its chat.json: still the user's history.
    if (!chats.has(FIRST_SPACE_ID) && !stored.includes(FIRST_SPACE_ID) && isOldHome(first, FIRST_SPACE_ID, {})) stored.push(FIRST_SPACE_ID)
    // Which are away before any loads, so none is touched (a cut-off turn isn't marked): an extension's own chat whose
    // extension isn't here, then every subagent below one, all the way down.
    const saved = new Map(stored.map((id) => [id, savedLinks(id)]))
    for (const [id, { extension }] of saved) if (extension) awayIds.add(id)
    for (let more = true; more; ) {
      more = false
      for (const [id, { parentId }] of saved) {
        if (awayIds.has(id) || parentId === undefined || !awayIds.has(parentId)) continue
        awayIds.add(id)
        more = true
      }
    }
    for (const id of stored) if (!awayIds.has(id)) loadOne(join(chatsDir, id), freshInfo(id, id))
    // A damaged chat's subagents stay as they are with it: without their lead, restartedWorker would remove them.
    for (let more = true; more; ) {
      more = false
      for (const chat of chats.values()) {
        const parentId = chat.info.worker ? chat.info.parentId : undefined
        if (parentId === undefined || !damagedIds.has(parentId)) continue
        chats.delete(chat.info.id)
        damagedIds.add(chat.info.id)
        more = true
      }
    }
    // Deepest first, so a subagent's own subagents have reported to it, or gone, before it's looked at.
    const depthOf = (chat: Chat): number => {
      const parent = deps.parentOf(chat)
      return parent ? depthOf(parent) + 1 : 0
    }
    for (const chat of [...chats.values()].sort((a, b) => depthOf(b) - depthOf(a))) restartedWorker(chat)
  }

  // A worker is there for one task and goes once its lead has its report, so one still here at start was stopped by
  // Kothar quitting or crashing, or quit between reporting and going. Which, by its log and its lead's:
  // - its lead has read its report (in its log, after the worker's last entry): it's done, and goes. A report still
  //   queued for the lead keeps the worker as it is.
  // - its last turn ended well and wasn't reported (Kothar quit as it finished): it reports, as it would have, and goes.
  // - it was cut off mid-task: it stays, idle, with its log, and its lead gets a report saying so, which wakes it to
  //   carry the worker on with send_message or start another. It then stays through every later start, unreported, as
  //   the report promised: it goes once it's carried on and reports, or is cleared (stop_chat, Remove subagent, or its
  //   space deleted).
  // A quiet worker (an extension's) goes as before: its extension, which hasn't started yet, owns its work. One that
  // never started (no log, as when it waited for a slot) stays, with its first message in its queue.
  // A worker with subagents of its own still here, or their reports queued for it, stays rather than going: they
  // report to it as they would have, and it goes once they all have (turn.ts finishWith, Chat.awaitingChildren).
  const restartedWorker = (chat: Chat) => {
    if (!chat.info.worker || !chat.entries.length) return
    const parent = deps.parentOf(chat)
    const waitedOn = () => chat.queue.length > 0 || deps.childrenOf(chat).length > 0
    const gone = () => {
      if (parent && !chat.info.quiet && waitedOn()) {
        chat.awaitingChildren = true
        return
      }
      chats.delete(chat.info.id)
      rmSync(chat.dir, { recursive: true, force: true })
    }
    if (!parent || chat.info.quiet) return gone()
    // Held by an extension through the restart (a pause until a usage limit resets): it isn't cut off, and reports once
    // its extension lets go, as it would have without the restart.
    if (chat.held) return
    const id = chat.info.id
    const lastAt = chat.entries.at(-1)!.at
    const length = chat.entries.length
    // Still queued for its lead, which hasn't read it yet: kept as it is, so the lead can carry it on.
    if (parent.queue.some((q) => q.report?.chatId === id)) return
    // Its lead has read a report made once its log was as it is now: nothing since. By the log's length, not by time,
    // so a clock set back between the two can't report it twice. A report from before upTo existed falls back to time.
    const covers = (e: ChatEntry): e is Extract<ChatEntry, { type: 'worker.report' }> =>
      e.type === 'worker.report' && e.chatId === id && (e.upTo === undefined ? e.at >= lastAt : e.upTo >= length)
    const read = parent.entries.findLast(covers)
    if (read) return read.error?.startsWith(CUT_OFF_BY_RESTART_START) ? undefined : gone()
    const asked = chat.entries.findLastIndex((e) => e.type === 'user.message')
    const reply = chat.entries.slice(asked + 1).findLast((e) => e.type === 'text.completed')
    const text = reply?.type === 'text.completed' ? reply.text : ''
    const ended = chat.entries.findLast((e) => e.type === 'turn.completed' || e.type === 'session.ended')
    const finished = !quitMidTurn(chat.entries) && ended?.type === 'turn.completed' && !ended.error
    const report = { chatId: id, name: chat.info.name, ...(!finished && { error: CUT_OFF_BY_RESTART }), upTo: length }
    deps.queueMessage(parent, { text, report })
    if (finished) gone()
  }

  /**
   * Once everything is open: a garage with no chats gets its first space, General (`start`), and one that was the Home
   * chat goes to the top of the spaces, where Home was. A first space the user deleted never comes back.
   */
  const settleFirstSpace = (start: boolean) => {
    const first = chats.get(FIRST_SPACE_ID)
    if (first?.info.upgrade?.top) {
      if (!first.info.archived && !first.info.pinned) moveChat(first, false, 0)
      upgraded(first, 'top')
      deps.saveChat(first)
      return
    }
    if (start && !deps.extensionChats.some((chat) => chat.id === FIRST_SPACE_ID) && noChatsYet(chatsDir)) createChat({ name: FIRST_SPACE_NAME }, FIRST_SPACE_ID)
  }

  const createChat = (spec: ChatSpec, fixedId?: string) => {
    const name = checkName(spec.name)
    const parent = spec.worker ? deps.chatFor(spec.parentId ?? '') : undefined
    if (spec.engine !== undefined) {
      deps.checkEngine(spec.engine)
      deps.checkEnabled(spec.engine)
    }
    const role = parent ? (spec.role ?? 'workers') : undefined
    // Named engine: the chat's own pick of that engine's first model in its list, else the engine's default model.
    // Otherwise it follows its list (a worker: its role's, else Workers', else Chat's).
    // avoidEngine (a worker with no engine named): its list's first row on another engine, else its list as usual.
    const other = parent && spec.engine === undefined && spec.avoidEngine !== undefined ? models.engineOtherThan(spec.avoidEngine, role) : undefined
    const named = spec.engine ?? other
    if (spec.model !== undefined && spec.engine === undefined) throw new Error('A model is picked on an engine')
    const pin = named === undefined ? undefined : spec.model !== undefined ? { model: spec.model } : models.pinOn(named, role)
    const engine = named ?? models.engineFor(role)
    if (parent) deps.checkActive(parent)
    // An agent's worker can't start workers itself (spawn_subagent isn't offered to it), but an extension it uses can,
    // one level down, so research it runs doesn't wait for the slot its own worker holds. No deeper.
    if (parent?.info.worker && deps.parentOf(parent)?.info.worker) throw new Error("A subagent's subagent cannot start chats")
    const folders = [...new Set((spec.folders ?? []).map((path) => checkPath(path, 'folders', deps.home)))]
    const files = [...new Set((spec.files ?? []).map((path) => checkPath(path, 'files', deps.home)))]
    let id = fixedId ?? randomBytes(4).toString('hex')
    // Never the id of a chat left as it is on disk (away or damaged), whose folder would be written over.
    while (chats.has(id) || awayIds.has(id) || damagedIds.has(id)) id = randomBytes(4).toString('hex')
    const parentMessages = parent && messagesOf(parent.entries)
    const info: ChatInfo = {
      id,
      name,
      ...(parent && parentMessages && {
        parentId: parent.info.id,
        worker: true,
        role,
        parentMessages: parentMessages.length,
        ...(spec.quiet === true && { quiet: true as const }),
        ...(spec.quiet === true && spec.showReport === true && { showReport: true as const }),
        checkout: spec.checkout ?? (spec.quiet !== true && deps.ownCheckouts() ? 'own' : 'shared'),
      }),
      folders,
      files,
      engine,
      archived: false,
      createdAt: now().toISOString(),
      ...pin,
      ...(!parent && deps.newSpacePermissions?.()),
    }
    // A new chat's chat.json names no extension, so it always loads.
    const chat = loadChat(join(chatsDir, id), info)!
    if (parent && parentMessages?.length) {
      try {
        writeFileSync(join(chat.dir, PARENT_VIEW_FILE), viewText(deps.viewOf(parent, parentMessages, deps.takesMcp(engine))))
      } catch (error) {
        // A full disk, say: nobody has heard of the chat yet, so it goes as if never made.
        chats.delete(id)
        try {
          rmSync(chat.dir, { recursive: true, force: true })
        } catch (left) {
          console.error(`Kothar couldn't remove ${chat.dir}, a subagent it couldn't make:`, left)
        }
        throw error
      }
    }
    if (!parent) deps.spaceCreated?.(chat)
    broadcast({ type: 'chat.added', chat: deps.shownState(chat) })
    deps.callExtensions('onChatCreated', (extension, context) => extension.onChatCreated!(deps.detailOf(chat), context))
    return chat.info
  }

  // A chat below another, for one task: what spawn_subagent and an extension's host.createChat with a parentId both make.
  const createChild = (
    parentId: string,
    spec: NewChat & { role?: ModelRole; model?: string; quiet?: boolean; showReport?: boolean; checkout?: WorkerCheckout; avoidEngine?: string },
  ) => {
    if (spec.folders?.length || spec.files?.length) throw new Error('A child chat takes its folders from its space')
    if (spec.role !== undefined && !deps.liveRole(spec.role)) throw new Error(`Unknown role "${spec.role}"`)
    if (spec.checkout !== undefined && spec.checkout !== 'own' && spec.checkout !== 'shared') throw new Error('A checkout is "own" or "shared"')
    const quiet = spec.quiet === true
    return createChat({
      name: spec.name,
      engine: spec.engine,
      parentId,
      worker: true,
      role: spec.role,
      quiet,
      showReport: quiet && spec.showReport === true,
      ...(spec.checkout && { checkout: spec.checkout }),
      ...(spec.avoidEngine !== undefined && { avoidEngine: spec.avoidEngine }),
      ...(spec.model !== undefined && { model: spec.model }),
    })
  }

  const renameChat = (chat: Chat, name: unknown) => {
    if (chat.info.extension) throw new Error(`${chat.info.name} cannot be renamed`)
    deps.updateChat(chat, { name: checkName(name) })
  }

  const checkNotLast = (chat: Chat) => {
    if (isLastSpace(chat.info, [...chats.values()].map((c) => c.info))) throw new Error(LAST_SPACE)
  }

  const archiveChat = (chat: Chat, archived: boolean) => {
    const parent = deps.parentOf(chat)
    if (!archived && parent?.info.archived) throw new Error(`Unarchive "${parent.info.name}" first`)
    const family = deps.familyOf(chat)
    family.forEach(checkRemovable(chat))
    if (archived) checkNotLast(chat)
    if (archived && !chat.info.parentId) deps.spaceGoes?.(chat, 'archived')
    family.forEach((c) => deps.updateChat(c, { archived }))
    for (const c of family) {
      deps.callExtensions('onChatArchived', (extension, context) => extension.onChatArchived!(deps.detailOf(c), archived, context))
    }
  }

  // Moves a space to index among the pinned spaces or the others, renumbering that place's order. Unpinned spaces are
  // placed among the spaces in their own group (or the ungrouped ones); `group` moves the space into a group first
  // (null: out of any group). A pinned space keeps its group for when it's unpinned, and remembers its spot
  // (ChatInfo.unpinTo): unpinning with no index puts it back there.
  const moveChat = (chat: Chat, pinned: boolean, index: unknown, group?: unknown) => {
    if (chat.info.extension || chat.info.parentId) throw new Error('Only spaces can be moved or pinned')
    if (chat.info.archived) throw new Error('This chat is archived. Unarchive it first.')
    const restore = index === undefined && !pinned && !!chat.info.pinned
    if (!restore && (typeof index !== 'number' || !Number.isInteger(index))) {
      throw new Error('The place to move to must be a number')
    }
    if (group !== undefined && group !== null && (typeof group !== 'string' || !deps.hasGroup(group))) {
      throw new Error('No such group')
    }
    const groupOf = (info: ChatInfo) => (deps.hasGroup(info.group) ? info.group : undefined)
    const own = group === undefined ? groupOf(chat.info) : (group ?? undefined)
    // The active spaces in a place (Pinned, or a group's unpinned ones), in sidebar order.
    const spacesIn = (inPinned: boolean, inGroup: string | undefined) =>
      [...chats.values()]
        .map((c) => c.info)
        .filter(
          (c) =>
            !c.extension &&
            !c.parentId &&
            !c.archived &&
            !!c.pinned === inPinned &&
            (inPinned || groupOf(c) === inGroup),
        )
        .sort(bySpaceOrder)
    // Pinning: where it sits now, for Unpin.
    let spot: UnpinSpot | undefined
    if (pinned && !chat.info.pinned) {
      const before = spacesIn(false, groupOf(chat.info)).map((c) => c.id)
      const at = before.indexOf(chat.info.id)
      spot = {
        above: before.slice(Math.max(0, at - UNPIN_NEIGHBOURS), at).reverse(),
        below: before.slice(at + 1, at + 1 + UNPIN_NEIGHBOURS),
        index: at,
      }
    }
    const place = spacesIn(pinned, own).filter((c) => c.id !== chat.info.id)
    const at = restore ? unpinIndex(chat.info.unpinTo, place) : (index as number)
    place.splice(Math.max(0, Math.min(at, place.length)), 0, chat.info)
    place.forEach((info, order) => {
      const c = chats.get(info.id)!
      const change: Partial<ChatInfo> = {}
      if (c.info.order !== order) change.order = order
      if (!!c.info.pinned !== pinned) change.pinned = pinned || undefined
      if (c === chat && group !== undefined && c.info.group !== own) change.group = own
      if (c === chat && spot) change.unpinTo = spot
      // Unpinned, by Unpin or a drop at a place of the user's, the old spot is spent.
      if (c === chat && !pinned && c.info.unpinTo) change.unpinTo = undefined
      if (Object.keys(change).length) deps.updateChat(c, change)
    })
  }

  // Removes each chat with its folder, without checks: deleteChat, and a finished worker (turn.ts). The lowest go first:
  // a subagent's worktree is found through the chats above it, so its parent must still be here when it goes.
  const removeChats = (family: Chat[]) => {
    const spaces: SpaceDetail[] = []
    deps.keepUsage?.(family)
    for (const c of family.toReversed()) {
      deps.stopSession(c)
      const detail = deps.detailOf(c)
      if (!c.info.parentId && !c.info.extension) {
        spaces.push(deps.spaceOf(c))
        deps.spaceGoes?.(c, 'deleted')
      }
      chats.delete(c.info.id)
      deps.forgetChat(c.info.id)
      rmSync(c.dir, { recursive: true, force: true })
      broadcast({ type: 'chat.removed', chatId: c.info.id })
      deps.removeWorkDir(c).catch((error) => broadcast({ type: 'error', message: String(error) }))
      deps.callExtensions('onChatRemoved', (extension, context) => extension.onChatRemoved!(detail, context))
    }
    for (const space of spaces) {
      deps.callExtensions('onSpaceRemoved', (extension, context) => extension.onSpaceRemoved!(space, context))
    }
  }

  const deleteChat = (chat: Chat) => {
    const family = deps.familyOf(chat)
    family.forEach(checkRemovable(chat))
    checkNotLast(chat)
    removeChats(family)
  }

  // The chats left as they are for an extension that isn't here: their ids and folders, for counting what's stored.
  const awayChats = () => [...awayIds].map((id) => ({ info: { id }, dir: join(chatsDir, id) }))

  // What couldn't be loaded at start (damaged subagents), for each window that connects. Damaged spaces are listed
  // apart (damagedSpaces), as sidebar rows.
  const startupProblems = () => [...problems]
  function damagedSpaces(): DamagedSpace[] {
    return [...damaged.values()].map((space) => ({ ...space }))
  }

  /** A chat that's still on disk but not open here: damaged, or left for an extension that isn't here. */
  const leftOut = (id: string) => (damagedIds.has(id) || awayIds.has(id) ? { name: damaged.get(id)?.name } : undefined)

  return { loadAll, awayChats, leftOut, startupProblems, damagedSpaces, reopenSpace, settleFirstSpace, createChat, createChild, renameChat, archiveChat, moveChat, removeChats, deleteChat }
}
