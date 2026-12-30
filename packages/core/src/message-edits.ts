// Deleting messages from a chat, and cutting it back to one of the user's messages to edit or undo it. The text really
// leaves the disk (users delete secrets they pasted by mistake): each removed entry becomes an entry.removed, keeping
// only when it was logged, and log.jsonl is written again whole. Indexes stay put, so an extension's marks (a pin) never
// move to another message, and the files only the removed messages used are deleted. Files the agent changed stay as
// they are.
import { randomBytes } from 'node:crypto'
import { rmSync } from 'node:fs'
import { basename, join, sep } from 'node:path'
import type { MessagesRemoved } from '@kothar/extension-api'
import type { Chat } from './chat.ts'
import { rewriteLogAtOnce, rewriteLogInPieces, writesInPieces } from './log-rewrite.ts'
import { plainFsError } from './fs-errors.ts'
import { messageEntries } from './memory.ts'
import type { Attachment, ChatEntry, CoreMessage, EngineEvent as CoreEvent, QueuedMessage } from './shared.ts'
import type { Reply } from './protocol.ts'
import type { HandBacks } from './hand-backs.ts'
import { namesKotharTool } from './tool-frames.ts'
import { TOOL_IMAGES_DIR } from './tool-image-files.ts'
import { attachmentsHere } from './attachment-paths.ts'

type Entry = ChatEntry
type Input = Extract<Entry, { type: 'user.message' | 'worker.report' }>

const isInput = (e: Entry | undefined): e is Input => e?.type === 'user.message' || e?.type === 'worker.report'
// A message (or report) the turn ran again with: it shows nothing, so it goes with the one it copies, and doesn't end a
// reply.
const isCopy = (e: Entry | undefined) => isInput(e) && e.again === true
const isShownInput = (e: Entry | undefined) => isInput(e) && !e.again
// The entries a turn's end leaves to say how it went. A deleted reply keeps them, so a chat whose last reply is deleted
// still reads as finished, not as quit mid-turn (quitMidTurn), and isn't run again at the next start.
const MARKERS = new Set<Entry['type']>(['turn.started', 'turn.completed', 'session.ended'])

/**
 * The entries one Delete takes: the user's message or a worker's report alone; or, for the agent's reply, everything
 * the agent did between the message before it and the one after (its thinking, tool calls, every reply text and
 * extensions' notes), except the turn's markers.
 */
export function entriesToDelete(entries: readonly Entry[], entry: number): number[] {
  const found = entries[entry]
  if (!found || found.type === 'entry.removed') throw new Error('That message is already gone')
  if (isInput(found)) return withCopies(entries, entry)
  if (found.type !== 'text.completed') throw new Error('Only messages and replies can be deleted')
  return turnAround(entries, entry)
}

// The message at entry with every copy of it the turn ran again with, up to where the same words were sent anew: deleting
// one the user sees must take the text off the disk, not leave it in a copy they can't see.
function withCopies(entries: readonly Entry[], entry: number): number[] {
  const found = entries[entry] as Input
  // What tells one from another: its words, and its files by name (their folder may have moved) or whose report it is.
  const mark = (e: Input) => [e.type, e.text, ...(e.type === 'worker.report' ? [e.chatId] : (e.attachments ?? []).map((a) => basename(a.path)))].join('\n')
  const own = mark(found)
  const same = (e: Entry): e is Input => isInput(e) && mark(e) === own
  let start = entry
  if (isCopy(found)) while (start > 0 && !(same(entries[start]!) && !isCopy(entries[start]))) start--
  // Its original is gone: the copies alone.
  const taken = same(entries[start]!) ? [start] : []
  for (let i = start + 1; i < entries.length; i++) {
    const e = entries[i]!
    if (!same(e)) continue
    if (!e.again) break
    taken.push(i)
  }
  return taken
}

// The agent's turn around entry: everything between the message before it and the one after, except the markers.
function turnAround(entries: readonly Entry[], entry: number): number[] {
  let start = entry
  while (start > 0 && !isShownInput(entries[start - 1])) start--
  let end = entry + 1
  while (end < entries.length && !isShownInput(entries[end])) end++
  const taken: number[] = []
  for (let i = start; i < end; i++) if (entries[i]!.type !== 'entry.removed' && !isInput(entries[i]) && !MARKERS.has(entries[i]!.type)) taken.push(i)
  return taken
}

/**
 * Where the turn that entry's message started begins: the first of the messages and reports logged with it at its
 * turn's start, as a queue sends them. A message steered into a turn starts none.
 */
export function groupStart(entries: readonly Entry[], entry: number): number {
  const found = entries[entry]
  if (!found || !startsTurn(found)) return entry
  let start = entry
  for (let i = entry - 1; i >= 0 && entries[i]!.at === found.at; i--) {
    if (startsTurn(entries[i]!)) start = i
    else if (entries[i]!.type !== 'entry.removed') break
  }
  return start
}

const startsTurn = (e: Entry) => (e.type === 'user.message' && !e.midTurn) || (e.type === 'worker.report' && e.quiet !== true)
const endsTurn = (e: Entry) => e.type === 'turn.completed' || e.type === 'session.ended'

/**
 * What Edit and Undo take: every entry from `entry` on that isn't gone already. A message steered into a turn leaves that
 * turn's end: the turn stays, up to the message, and without its end it would read as cut off by a quit (quitMidTurn).
 */
export function entriesFrom(entries: readonly Entry[], entry: number): number[] {
  const found = entries[entry]
  const steered = found?.type === 'user.message' && found.midTurn === true
  const end = steered ? entries.findIndex((e, i) => i > entry && endsTurn(e)) : -1
  const taken: number[] = []
  for (let i = entry; i < entries.length; i++) if (i !== end && entries[i]!.type !== 'entry.removed') taken.push(i)
  return taken
}

// Where the running turn starts in the log: its message, or the report that woke it. A chat that isn't running has none.
export function runningFrom(chat: Pick<Chat, 'entries' | 'status' | 'held'>): number {
  if (chat.status === 'idle' && !chat.held) return chat.entries.length
  const start = chat.entries.findLastIndex(startsTurn)
  return start < 0 ? 0 : groupStart(chat.entries, start)
}

// forget: an agent removing messages from its own chat, with the user's leave each time (see docs/decisions.md).
// It takes what Delete takes per message, through the same removal.

// The most ids one call may name, ranges counted out, and the most lines its card lists.
const FORGET_MAX_IDS = 5000
const FORGET_CARD_LINES = 20
const PREVIEW_CHARS = 90

/**
 * A forget call as the log keeps it: the ids only. Its reason, which may say what was forgotten, never reaches the
 * log, the UI or the engine's next view.
 */
export function scrubForgetCall<E extends Extract<Entry, { type: 'tool.started' }> | Extract<CoreEvent, { type: 'tool.started' }>>(event: E): E {
  // Only a name that says it's Kothar's: another server's forget keeps its input.
  if (!namesKotharTool(event.name, 'forget')) return event
  const raw = (event.input as { ids?: unknown } | null)?.ids
  const ids = Array.isArray(raw) ? raw.filter((id) => typeof id === 'number' || typeof id === 'string').map((id) => (typeof id === 'string' ? id.slice(0, 24) : id)) : []
  return { ...event, input: { ids }, summary: `forget ${ids.join(', ')}` }
}

/** The message ids a forget names: whole numbers, memory lines as "id+n" (n messages from id), or "a-b" (inclusive). */
export function forgetIds(raw: unknown): number[] {
  if (!Array.isArray(raw) || !raw.length) throw new Error('Name at least one message id to forget')
  const ids = new Set<number>()
  const add = (from: number, count: number, said: unknown) => {
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(count) || from < 0 || count < 1) {
      throw new Error(`"${String(said)}" isn't a message id: use a number, a memory line such as 120+8, or a range such as 120-127`)
    }
    if (ids.size + count > FORGET_MAX_IDS) throw new Error(`One forget can name at most ${FORGET_MAX_IDS} messages`)
    for (let id = from; id < from + count; id++) ids.add(id)
  }
  for (const item of raw) {
    if (typeof item === 'number') add(item, 1, item)
    else if (typeof item === 'string' && /^\s*\d+\s*$/.test(item)) add(Number(item), 1, item)
    else if (typeof item === 'string' && /^\s*\d+\s*\+\s*\d+\s*$/.test(item)) {
      const [from, count] = item.split('+').map(Number)
      add(from!, count!, item)
    } else if (typeof item === 'string' && /^\s*\d+\s*-\s*\d+\s*$/.test(item)) {
      const [from, to] = item.split('-').map(Number)
      add(from!, to! - from! + 1, item)
    } else add(Number.NaN, 1, typeof item === 'string' ? item : JSON.stringify(item))
  }
  return [...ids].sort((a, b) => a - b)
}

const oneLine = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > PREVIEW_CHARS ? `${line.slice(0, PREVIEW_CHARS - 1).trimEnd()}…` : line
}

// What the card shows for one message Delete would take: who it's from and how it starts.
function previewOf(entries: readonly Entry[], taken: number[]): string {
  const found = taken.map((i) => entries[i]!)
  const input = found.find(isInput)
  if (input?.type === 'user.message') return `${input.text.startsWith('[subagent "') ? 'Message' : 'You'}: ${oneLine(input.text) || '(attachments)'}`
  if (input?.type === 'worker.report') {
    const from = input.space ? (input.space.reply ? 'Reply from' : 'From') : 'Report from'
    return `${from} ${input.name}: ${oneLine(input.text) || '(no reply)'}`
  }
  const said = found.find((e) => e.type === 'text.completed')
  if (said?.type === 'text.completed') return `Reply: ${oneLine(said.text)}`
  const tool = found.find((e) => e.type === 'tool.started')
  if (tool?.type === 'tool.started') return `Reply: ${oneLine(`${tool.name} ${tool.summary}`)}`
  return 'Reply'
}

export type ForgetPlan = {
  // One per message the card lists: a user's message or report alone, or the agent's whole reply.
  groups: { entries: number[]; preview: string }[]
  // Every entry the forget removes, in order.
  taken: number[]
}

/**
 * What forgetting ids takes, or why it can't: ids are the agent's (read through seen, message id → entry index), and
 * only finished turns (before runningAt) can go.
 */
export function planForget(entries: readonly Entry[], seen: readonly number[], ids: readonly number[], runningAt: number): ForgetPlan {
  const groups = new Map<number, number[]>()
  for (const id of ids) {
    const entry = seen[id]
    if (entry === undefined) {
      throw new Error(`There's no message ${id} in your memory from before this turn. The turn that's running can't be forgotten while it runs`)
    }
    const found = entries[entry]
    if (!found || found.type === 'entry.removed') throw new Error(`Message ${id} is already gone: it was forgotten or deleted`)
    if (entry >= runningAt) throw new Error(`Message ${id} is in the turn that's running, which can't be forgotten while it runs`)
    const taken = isInput(found) ? withCopies(entries, entry) : turnAround(entries, entry)
    if (taken.some((i) => i >= runningAt)) throw new Error(`Message ${id} is in the turn that's running, which can't be forgotten while it runs`)
    if (!taken.length) throw new Error(`Message ${id} only says a turn ended early; there's nothing to forget there`)
    groups.set(taken[0]!, taken)
  }
  const ordered = [...groups.entries()].sort(([a], [b]) => a - b).map(([, taken]) => taken)
  return {
    groups: ordered.map((taken) => ({ entries: taken, preview: previewOf(entries, taken) })),
    taken: [...new Set(ordered.flat())].sort((a, b) => a - b),
  }
}

const forgottenText = (count: number) => `${count} message${count === 1 ? '' : 's'} forgotten`

// The files an entry keeps in the chat's folder: a message's attachments and a tool result's pictures.
// dir: the chat's attachments folder now, where a message's files are even if the main folder moved since.
const filesOf = (entry: Entry, dir: string): string[] => {
  if (entry.type === 'user.message') return (attachmentsHere(dir, entry.attachments) ?? []).map((a) => a.path)
  if (entry.type === 'tool.completed') return (entry.images ?? []).flatMap((image) => (image.path ? [image.path] : []))
  return []
}

/** Which of these files, of messages that are gone, nothing left in the chat uses. */
export function unusedFiles(chat: Chat, files: readonly string[], keep: readonly string[] = []) {
  const here = join(chat.dir, 'attachments')
  const used = new Set([
    ...keep,
    ...chat.entries.flatMap((e) => filesOf(e, here)),
    ...[...chat.queue, ...(chat.takenBack?.values() ?? [])].flatMap((q) => (q.attachments ?? []).map((a) => a.path)),
    ...(chat.handedBack ?? []).flatMap((b) => b.files.map((f) => f.path)),
  ])
  // Only files Kothar saved in the chat's own folders, never a path a log names elsewhere.
  const ours = [here, join(chat.dir, TOOL_IMAGES_DIR)].map((dir) => dir + sep)
  return [...new Set(files)].filter((path) => !used.has(path) && ours.some((dir) => path.startsWith(dir)))
}

// The ids windows make up for an undo.
const UNDO_ID = /^[\w-]{8,64}$/

export type MessageEditsDeps = {
  broadcast: (message: CoreMessage) => void
  // The latest page of the chat's log, as the UI shows a chat (shownState).
  shownLog: (chat: Chat) => { from: number; entries: Entry[] }
  attachmentsDirOf: (chat: Chat) => string
  /** Keeps an undone message until the window has it (hand-backs.ts). */
  handBacks: Pick<HandBacks, 'keep' | 'give' | 'drop'>
  // Tells the extensions that are on (onMessagesRemoved).
  removed: (chat: Chat, removed: Omit<MessagesRemoved, 'chat'>) => void
  // Queues a message as if the user had sent it (turn.ts enqueue): it runs at once on an idle chat, in one turn with
  // the messages before it.
  // keep: if the turn can't start after all, the message stays queued and goes once it can (turn-queue.ts sendQueue).
  enqueue: (chat: Chat, message: Omit<QueuedMessage, 'id'>, before: Omit<QueuedMessage, 'id'>[], keep: true) => string | undefined
  checkActive: (chat: Chat) => void
  isQuitting: () => boolean
  // The chat was deleted, as may happen while its log is written again.
  isGone: (chat: Chat) => boolean
  // Why the chat can't start a turn now (turn.ts whyCantSend), or undefined: Edit asks before it removes anything.
  whyCantStart: (chat: Chat) => string | undefined
  // Asks the user alone, on a card in the chat's running turn (turn-asks.ts, userOnly): no rule or extension answers it, and
  // of the switches only Allow all does.
  askUser: (chat: Chat, request: ForgetRequest, requestId: string) => Promise<{ allow: boolean }>
  // Logs a line in the chat (an extension.note with no extension).
  note: (chat: Chat, text: string) => void
}

type ForgetRequest = {
  name: string
  summary: string
  kind: 'other'
  input: { ids: number[] }
  buttons: { allow: string; deny: string; danger?: boolean }
}

export const QUEUED_BEFORE_EDIT = 'Messages are waiting to send. Edit once they have gone, or remove them from the queue first.'

export function openMessageEdits(deps: MessageEditsDeps) {
  // A short chat's edit is done when its function returns. A long one's (log-rewrite.ts) takes a moment, and gives a
  // promise instead: undefined if the chat was deleted meanwhile. These are still on their way, oldest first.
  const underway = new Map<Chat, { asked: string; done: Promise<unknown> }[]>()

  // Runs an edit once the chat's earlier ones are over, so each sees what the last one left. asked says what it does: the
  // same again while it's on its way (Enter pressed twice) is one edit.
  const inOrder = <T>(chat: Chat, asked: string, run: () => T | Promise<T | undefined>): T | Promise<T | undefined> => {
    const before = underway.get(chat) ?? []
    const same = before.find((edit) => edit.asked === asked)
    if (same) return same.done as Promise<T | undefined>
    const next = () => (deps.isGone(chat) ? undefined : run())
    const last = before.at(-1)
    const result = last ? last.done.then(next, next) : run()
    if (!(result instanceof Promise)) return result
    const edit = { asked, done: result }
    underway.set(chat, [...before, edit])
    const over = () => {
      const left = underway.get(chat)!.filter((e) => e !== edit)
      if (left.length) underway.set(chat, left)
      else underway.delete(chat)
    }
    result.then(over, over)
    return result
  }

  // Puts changes (entry index → what stands there now) in the chat's log, on disk first: a write that fails leaves the
  // chat as it was, in memory too, so the message is still there to delete again. The whole log written again holds
  // every entry, so none waits to be written any more (chat-saves.ts append). still: asked again before a long log
  // lands, as the chat went on meanwhile; it throws if the edit can't be made any more. done runs once it's in place.
  const rewrite = <T>(chat: Chat, changes: ReadonlyMap<number, Entry>, still: () => void, done: () => T): T | Promise<T | undefined> => {
    const landed = () => {
      for (const [i, entry] of changes) chat.entries[i] = entry
      chat.unwritten = undefined
      return done()
    }
    if (writesInPieces(chat.dir)) return rewriteLogInPieces(chat.dir, chat.entries, changes, { gone: () => deps.isGone(chat), landing: still, landed })
    rewriteLogAtOnce(chat.dir, chat.entries, changes)
    return landed()
  }

  type Removal<T> = {
    // Files the caller still needs.
    keep?: readonly string[]
    // Other entries to change in the same write.
    also?: ReadonlyMap<number, Entry>
    still?: () => void
    then: () => T
  }

  // Replaces the entries at `taken` with entry.removed, writes the log again, deletes the files nothing else uses, and
  // tells the UI and extensions; then what the caller does next.
  const remove = <T>(chat: Chat, taken: number[], { keep = [], also = new Map(), still = () => {}, then }: Removal<T>): T | Promise<T | undefined> => {
    if (!taken.length) return then()
    const first = taken[0]!
    const since = chat.entries[first]!.at
    // The memory id of the first message that goes: how many messages stand before it.
    const messagesAt = messageEntries(chat.entries)
    const after = messagesAt.findIndex((i) => i >= first)
    const firstMessage = after < 0 ? messagesAt.length : after
    const here = deps.attachmentsDirOf(chat)
    const files = taken.flatMap((i) => filesOf(chat.entries[i]!, here))
    const changes = new Map([...also, ...taken.map((i): [number, Entry] => [i, { at: chat.entries[i]!.at, type: 'entry.removed' }])])
    return rewrite(chat, changes, still, () => {
      const { from, entries } = deps.shownLog(chat)
      deps.broadcast({ type: 'chat.log', chatId: chat.info.id, from, entries })
      deps.removed(chat, { entries: taken, firstMessage, since })
      const result = then()
      // Last: one that can't be deleted says so, but never keeps an undone or edited message from going on.
      if (files.length) for (const path of unusedFiles(chat, files, keep)) rmSync(path, { force: true })
      return result
    })
  }

  const entryOf = (chat: Chat, raw: unknown) => {
    const entry = Number(raw)
    if (!Number.isInteger(entry) || entry < 0 || entry >= chat.entries.length) throw new Error('No message there')
    return entry
  }

  // The user's own message at entry, for Edit and Undo, on a chat that has stopped.
  const ownMessage = (chat: Chat, raw: unknown) => {
    const entry = entryOf(chat, raw)
    const found = chat.entries[entry]!
    if (found.type !== 'user.message' || found.text.startsWith('[subagent "')) throw new Error('Only your own messages can be edited')
    if (chat.status !== 'idle' || chat.held) throw new Error('Stop the chat first')
    deps.checkActive(chat)
    // Its text would go with the closing window, and an edit's turn couldn't start.
    if (deps.isQuitting()) throw new Error('Kothar is quitting')
    return { entry, message: found }
  }

  // For Edit and Undo of a long chat, right before the messages go: it's still stopped, and no turn ran meanwhile, which
  // would be left standing after messages it was sent with.
  const stillOwn = (chat: Chat, raw: unknown) => {
    const from = chat.entries.length
    return () => {
      ownMessage(chat, raw)
      if (chat.entries.slice(from).some(startsTurn)) throw new Error('Nothing was changed: the chat got a new message meanwhile. Try again.')
    }
  }

  const edit = (chat: Chat, raw: unknown, rawText: unknown) => {
    const { entry, message } = ownMessage(chat, raw)
    const text = typeof rawText === 'string' && rawText.trim() ? rawText : ''
    const here = deps.attachmentsDirOf(chat)
    const attachments: Attachment[] = attachmentsHere(here, message.attachments) ?? []
    if (!text && !attachments.length) throw new Error('Message is empty')
    const checkFree = () => {
      if (chat.queue.length) throw new Error(QUEUED_BEFORE_EDIT)
      const why = deps.whyCantStart(chat)
      if (why) throw new Error(why)
    }
    checkFree()
    const own = stillOwn(chat, raw)
    const still = () => {
      own()
      checkFree()
    }
    const start = groupStart(chat.entries, entry)
    const before = chat.entries.slice(start, entry).flatMap((e): Omit<QueuedMessage, 'id'>[] => {
      if (e.type === 'worker.report' && e.quiet !== true) {
        const { chatId, name, error, from, space, again } = e
        return [{ text: e.text, ...(again && { again }), report: { chatId, name, ...(error !== undefined && { error }), ...(from !== undefined && { from }), ...(space && { space }) } }]
      }
      if (e.type !== 'user.message') return []
      const files = attachmentsHere(here, e.attachments)
      // In a space, what no extension sent is the user's. A subagent's may be its lead's: it isn't theirs to take back.
      const byUser = e.from === undefined && !e.again && !chat.info.worker
      return [{ text: e.text, ...(byUser && { byUser }), ...(files && { attachments: files }), ...(e.from !== undefined && { from: e.from }), ...(e.modes && { modes: e.modes }), ...(e.sent !== undefined && { sent: e.sent }), ...(e.again && { again: e.again }) }]
    })
    const kept = [...attachments, ...before.flatMap((m) => m.attachments ?? [])].map((a) => a.path)
    const then = () => {
      const waits = deps.enqueue(chat, { text, byUser: true, ...(attachments.length && { attachments }), ...(message.modes && { modes: message.modes }), ...(message.sent !== undefined && { sent: message.sent }) }, before, true)
      if (waits) deps.broadcast({ type: 'error', message: `Your edit waits in the queue and goes once the chat can run. ${waits}` })
    }
    return remove(chat, entriesFrom(chat.entries, start), { keep: kept, still, then })
  }

  const undo = (chat: Chat, raw: unknown, reply: Reply, undoId: unknown) => {
    const { entry, message } = ownMessage(chat, raw)
    const files = attachmentsHere(deps.attachmentsDirOf(chat), message.attachments) ?? []
    // Kept first, words and files, until the window has them: it may be gone by the time a long chat's undo lands.
    const confirms = typeof undoId === 'string' && UNDO_ID.test(undoId)
    const id = confirms ? undoId : randomBytes(8).toString('hex')
    const { text, modes } = message
    const failed = (error: unknown) => {
      deps.handBacks.drop(chat, id)
      throw error
    }
    try {
      deps.handBacks.keep(chat, { id, entry, text, ...(modes && { modes }), files, confirms }, reply)
    } catch (error) {
      const why = plainFsError(error, chat.dir)
      failed(why ? new Error(`Nothing was changed. ${why}`) : error)
    }
    try {
      const done = remove(chat, entriesFrom(chat.entries, entry), { still: stillOwn(chat, raw), then: () => deps.handBacks.give(chat, id) })
      return done instanceof Promise ? done.catch(failed) : done
    } catch (error) {
      return failed(error)
    }
  }

  return {
    /**
     * The forget tool: removes the messages the agent names by id (forgetIds) from its own chat, once the user says so
     * on a card nothing but Allow all can answer. Resolves with what the agent is told.
     */
    async forget(chat: Chat, rawIds: unknown): Promise<string> {
      const ids = forgetIds(rawIds)
      const seen = () => chat.seen ?? messageEntries(chat.entries)
      const plan = planForget(chat.entries, seen(), ids, runningFrom(chat))
      const count = plan.groups.length
      const title = `Forget ${count} message${count === 1 ? '' : 's'}`
      const lines = plan.groups.slice(0, FORGET_CARD_LINES).map((group) => group.preview)
      if (count > FORGET_CARD_LINES) lines.push(`…and ${count - FORGET_CARD_LINES} more`)
      const requestId = `forget-${randomBytes(6).toString('hex')}`
      const request: ForgetRequest = {
        name: title,
        summary: lines.join('\n'),
        kind: 'other',
        input: { ids },
        buttons: { allow: 'Forget', deny: 'Cancel', danger: true },
      }
      const { allow } = await deps.askUser(chat, request, requestId)
      if (!allow) return 'The user kept these messages.'
      // The user may have deleted some while the card waited: what's left of them goes.
      await inOrder(chat, requestId, () => {
        const runningAt = runningFrom(chat)
        const taken = plan.taken.filter((i) => chat.entries[i] && chat.entries[i]!.type !== 'entry.removed' && i < runningAt)
        // The card listed how each began; once they're gone it keeps only the count.
        const card = new Map(
          chat.entries.flatMap((entry, i): [number, Entry][] =>
            entry.type === 'permission.requested' && entry.requestId === requestId ? [[i, { ...entry, summary: title }]] : [],
          ),
        )
        const then = () => deps.note(chat, forgottenText(count))
        return taken.length ? remove(chat, taken, { also: card, then }) : rewrite(chat, card, () => {}, then)
      })
      return (
        `Forgot ${count} message${count === 1 ? '' : 's'}. Don't repeat what they said. Your memory's ids still name ` +
        'the same messages for the rest of this turn.'
      )
    },

    /** Deletes the message at entry: the user's, a report, or the agent's reply with its tool calls and thinking. */
    deleteMessage(chat: Chat, raw: unknown) {
      return inOrder(chat, `delete ${String(raw)}`, () => {
        const entry = entryOf(chat, raw)
        const taken = entriesToDelete(chat.entries, entry)
        if (taken.some((i) => i >= runningFrom(chat))) throw new Error("That turn is still running. Stop it first, or wait for it to end")
        return remove(chat, taken, { then: () => {} })
      })
    },

    /**
     * Replaces the user's message at entry with text and runs it again, after removing it and everything after it. A
     * message sent in one turn with others before it (a queue) runs again with them, as that turn did, and each in the
     * modes it was sent with. Refused, with
     * nothing changed, while messages wait in the queue (they'd go ahead of it) or while the chat can't start a turn.
     */
    editMessage(chat: Chat, raw: unknown, rawText: unknown) {
      return inOrder(chat, `edit ${String(raw)} ${String(rawText)}`, () => edit(chat, raw, rawText))
    },

    /**
     * Removes the user's message at entry and everything after it, and gives back what it said and carried, for the
     * composer (chat.undone), which sends its files again as new uploads. A file is deleted only once the window has it
     * (hand-backs.ts). Asked twice while it's on its way, it answers once.
     */
    undoMessage(chat: Chat, raw: unknown, reply: Reply, undoId?: unknown) {
      return inOrder(chat, `undo ${String(raw)}`, () => undo(chat, raw, reply, undoId))
    },

    /** Waits for the edits of long chats still on their way, as Kothar quits. */
    async settled() {
      while (underway.size) await Promise.allSettled([...underway.values()].flatMap((edits) => edits.map((e) => e.done)))
    },
  }
}
