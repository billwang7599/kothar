// A chat's queue and steering, for openTurns (turn.ts): messages wait in the queue while a turn runs (kept on disk by
// queue-store.ts), a steered one waits there marked until the engine takes it in mid-turn, and the queue goes out as
// one turn once the chat is idle. Subagents over Settings → Agents › Subagents' limit wait here for a slot too.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import type { Chat } from './chat.ts'
import type { openChatSaves } from './chat-saves.ts'
import { withAttachments, type Report } from './memory.ts'
import { written } from './put-away.ts'
import { saveQueue } from './queue-store.ts'
import { plainFsError } from './fs-errors.ts'
import { IMAGE_TYPES, LARGE_ATTACHMENT_BYTES, type Adapter, type Attachment, type QueuedMessage } from './shared.ts'
import type { TurnDeps, Typed } from './turn.ts'
import { onlyAsked } from './turn-inputs.ts'
import { messageOf } from './util.ts'
import { runningChildren } from './workers.ts'

export type TurnQueueDeps = Pick<
  TurnDeps,
  'chats' | 'broadcast' | 'append' | 'updateChat' | 'adapterFor' | 'isQuitting' | 'now' | 'turnSent' | 'userWrote' | 'activity' | 'workerLimit' | 'delivers'
> & {
  // Whether Kothar is offline now (TurnDeps.offline): messages then wait in the queue.
  offline: () => boolean
  // A queue couldn't be saved, or now is: tried again soon, and windows say so meanwhile (chat-saves.ts).
  saves: Pick<ReturnType<typeof openChatSaves>, 'couldntSave' | 'saved'>
  // openTurns' own: starts a turn with what was sent, the message's text as the extensions transform it, a mode's
  // prefixes.
  send: (chat: Chat, text: string, attachments: Attachment[], reports: Report[], continuation: undefined, typed: Typed[]) => void
  transformed: (hook: 'transformMessage', chat: Chat, text: string) => string
  withModePrefixes: (chat: Chat, text: string) => string
  // Why the chat can't start a turn now (turn.ts whyCantStart), checked without changing anything; undefined if it can.
  whyCantStart: (chat: Chat) => string | undefined
}

/** Why a steered message can't be taken back or edited. */
export const WITH_ENGINE = 'That message is already with the agent, so it can’t be taken back'

// A queued message without its marks as a steered one.
const plain = ({ steering, takeBack, resteer, ...message }: QueuedMessage): QueuedMessage => message

// Another space's message, which starts work of its own; its reply to one of this chat's carries that on.
const isQuestion = ({ report }: Omit<QueuedMessage, 'id'>) => report?.space !== undefined && !report.space.reply

export function openTurnQueue(deps: TurnQueueDeps) {
  const { chats, broadcast, append, updateChat, adapterFor, isQuitting, now, turnSent, activity, workerLimit, saves } = deps
  const { offline, send, transformed, withModePrefixes, whyCantStart } = deps
  // Chats whose queue waits because a turn couldn't start (engine off, signed out, no model that runs, the sandbox):
  // they're tried again when something that could unblock them changes (resumeBlocked), never in a loop.
  const blocked = new Set<string>()
  // The last reason each blocked chat was told, so trying again doesn't repeat the same error.
  const told = new Map<string, string>()

  // Pictures past LARGE_ATTACHMENT_BYTES aren't read in: no engine's API takes one that big, and the prompt names every
  // file by path anyway (memory.ts withAttachments), so the agent can still open it with its own tools.
  const imagesFor = (adapter: Adapter, attachments: Attachment[]) =>
    adapter.imageInput
      ? attachments
          .filter((a) => IMAGE_TYPES.includes(a.mimeType) && a.size <= LARGE_ATTACHMENT_BYTES)
          .map((a) => ({ mimeType: a.mimeType, base64: readFileSync(a.path).toString('base64') }))
      : []

  // The modes the chat's latest message runs in, saved for whatever carries it on. Nearly always none, before and after:
  // nothing is written then.
  const saveModes = (chat: Chat, modes: readonly string[] | undefined) => {
    const next = modes?.length ? [...new Set(modes)] : undefined
    if (next?.join() !== chat.info.turnModes?.join()) updateChat(chat, { turnModes: next })
  }

  // The modes a turn of these parts is on in (composer-toggles.ts). A new message brings its own, whatever comes with
  // it. A turn of only reports (or an extension's messages) carries on the chat's latest message, so it's in that one's.
  // Another space's question has none, unless it's asked again after the user wrote into its turn (turn.ts retry): it
  // brings those, whatever comes with it, less any an extension has turned off while it waited.
  const modesFor = (chat: Chat, parts: readonly Omit<QueuedMessage, 'id'>[]): string[] => {
    const sent = parts.filter((part) => !part.report && part.from === undefined)
    const saved = chat.info.turnModes ?? []
    const again = parts.filter(isQuestion).flatMap((part) => part.modes ?? []).filter((mode) => saved.includes(mode))
    if (sent.length) return [...sent.flatMap((part) => part.modes ?? []), ...again]
    return parts.every(isQuestion) ? again : saved
  }

  // Marks a turn of only other spaces' questions, which leaves the user's message its modes. Written only when there are
  // any to keep apart.
  const markAside = (chat: Chat, aside: boolean) => {
    const next = aside && chat.info.turnModes ? true : undefined
    if (next !== chat.info.asideTurn) updateChat(chat, { asideTurn: next })
  }

  // The modes a turn that carries the last one on runs in. A cut-off question from another space had none. Whenever that
  // isn't certain (the user wrote into its turn, it ended well, the log was edited since), the saved ones: read only
  // rather than not.
  const carriedModes = (chat: Chat): string[] => (chat.info.asideTurn && onlyAsked(chat.entries) ? [] : (chat.info.turnModes ?? []))

  // Steering: the message waits in the queue, marked, until the turn takes it in at its next tool boundary.
  const canSteer = (chat: Chat) => chat.session?.steer !== undefined && ['running', 'waiting'].includes(chat.status)

  // Whether the running turn takes this message in. What a mode changes (read only, say) is settled as the turn's session
  // starts, so one in a mode the turn didn't start in, or that was turned off since, waits for a turn of its own.
  const takesIn = (chat: Chat, { modes = [] }: Pick<QueuedMessage, 'modes'>) => canSteer(chat) && modes.every((mode) => chat.modes?.has(mode))

  // A message as it waits in the queue: the user's own keeps when it was typed, since it may run much later.
  const queued = (message: Omit<QueuedMessage, 'id'>): QueuedMessage => ({
    id: randomBytes(4).toString('hex'),
    ...message,
    ...(message.byUser && { typedAt: now().toISOString() }),
  })

  // What a new message waits behind. The user's own lets go of what waited for them to write (put-away.ts).
  const behind = (chat: Chat, message: Omit<QueuedMessage, 'id'>) => (message.byUser ? written(chat.queue) : chat.queue)

  // Said once their message is in: one that couldn't be sent is given back, and changes nothing.
  const wrote = (chat: Chat, message?: Omit<QueuedMessage, 'id'>) => {
    if (message?.byUser) deps.userWrote?.(chat)
  }

  // Steered ones stand together at the front, in the order they were sent: that's where they go if the turn ends first.
  const steer = (chat: Chat, message: Omit<QueuedMessage, 'id'>) => {
    const steered = queued(message)
    const at = chat.queue.findLastIndex((q) => q.steering || q.resteer) + 1
    handOver(chat, steered, behind(chat, message).toSpliced(at, 0, steered))
    wrote(chat, message)
  }

  // Hands the engine a message in its place in queue. It throws (a picture gone from the disk) before anything changes.
  const handOver = (chat: Chat, steered: QueuedMessage, queue: QueuedMessage[]) => {
    const session = chat.session!
    const adapter = adapterFor(chat.runEngine ?? chat.info.engine)!
    const message = plain(steered)
    const { id, text, attachments = [] } = message
    const sent = withAttachments(text ? transformed('transformMessage', chat, withModePrefixes(chat, text)) : text, attachments)
    const images = imagesFor(adapter, attachments)
    setQueue(chat, queue.map((q) => (q === steered ? { ...message, steering: true, ...(session.unsteer && { takeBack: true as const }) } : q)))
    session.steer!(id, sent, images)
    if (turnSent && chat.sentTurn) turnSent(chat, { kind: 'steer', turn: chat.sentTurn, text: sent, engine: adapter.id })
  }

  // One taken back to edit goes into the turn again, or waits in the queue if the turn doesn't take it in any more. The
  // steers after it are taken back too and follow it in, so they reach the agent in the order they stand.
  const steerAgain = (chat: Chat, message: QueuedMessage, queue: QueuedMessage[]) => {
    try {
      if (!takesIn(chat, message)) throw new Error('The turn takes no more messages')
      handOver(chat, message, queue)
    } catch {
      setQueue(chat, queue.map((q) => (q === message ? plain(q) : q)))
      return letGo(chat)
    }
    const after = chat.queue.slice(chat.queue.findIndex((q) => q.id === message.id) + 1).filter((q) => q.steering && q.takeBack && !q.resteer)
    if (!after.length) return
    setQueue(chat, chat.queue.map((q) => (after.includes(q) ? { ...q, resteer: true as const } : q)))
    for (const { id } of after) chat.session?.unsteer?.(id)
  }

  // Logged where the engine took it in, between a tool's result and the rest of the turn.
  const landSteer = (chat: Chat, id: string, at: string) => {
    const waiting = chat.queue.find((q) => q.id === id && (q.steering || q.resteer))
    const landed = waiting ?? chat.takenBack?.get(id)
    if (!landed) return
    chat.takenBack?.get(id)?.over(true)
    chat.takenBack?.delete(id)
    markAside(chat, false)
    setQueue(chat, chat.queue.filter((q) => q !== landed))
    const { text, attachments, sent, typedAt } = landed
    // It ran in every mode the turn is in, its own among them, so edited it runs in them again.
    const modes = chat.modes?.size ? [...chat.modes] : undefined
    append(chat, { at, type: 'user.message', text, ...(attachments && { attachments }), ...(modes && { modes }), midTurn: true, ...(sent !== undefined && { sent }), ...(typedAt !== undefined && { typedAt }) })
  }

  // A steered message the turn didn't take in waits in its place in the queue, as typed, unless the user took it back.
  // One taken back to edit stays held, or goes in again if its edit is already closed. Without an id, every one: the
  // turn is over.
  const unsteer = (chat: Chat, id?: string) => {
    const returned = chat.queue.filter((q) => (id === undefined ? q.steering || q.resteer : q.steering && q.id === id))
    const dropped = returned.filter((q) => chat.takenBack?.has(q.id))
    for (const { id } of dropped) chat.takenBack?.get(id)?.returned()
    if (id === undefined) {
      const taken = [...(chat.takenBack?.values() ?? [])]
      chat.takenBack = undefined
      for (const steer of taken) steer.over(false)
    }
    if (!returned.length) return
    const [one] = returned
    if (id !== undefined && one?.resteer && !dropped.length) {
      if (!one.editing) return steerAgain(chat, one, chat.queue)
      return setQueue(chat, chat.queue.map((q) => (q === one ? { ...plain(q), resteer: true as const } : q)))
    }
    setQueue(chat, chat.queue.flatMap((q) => (dropped.includes(q) ? [] : returned.includes(q) ? [plain(q)] : [q])))
  }

  // Kept on disk too (queue-store.ts), so a quit or a crash doesn't lose it. A chat whose folder is gone keeps it in
  // memory only, and the user hears why.
  const setQueue = (chat: Chat, queue: QueuedMessage[]) => {
    chat.queue = queue
    broadcast({ type: 'chat.queue', chatId: chat.info.id, queue })
    if (!queue.length && !existsSync(chat.dir)) return
    try {
      saveQueue(chat.dir, queue)
      chat.queueUnsaved = undefined
      saves.saved(chat)
    } catch (error) {
      chat.queueUnsaved = true
      if (existsSync(chat.dir)) return saves.couldntSave(chat, error)
      // Its folder is gone: said once, as it can't be saved again.
      if (chat.saveTold !== undefined) return
      const why = plainFsError(error, chat.dir) ?? messageOf(error)
      chat.saveTold = why
      broadcast({ type: 'error', message: `Couldn't save "${chat.info.name}": ${why} Its queued messages still run while Kothar is open.` })
    }
  }

  // keep: message stays in the queue if the turn can't start, for a caller with nowhere else to put it (a subagent's
  // report, a reply from another space, an accepted Edit); then the reason is returned rather than thrown. Without it,
  // the caller hears the error and keeps message itself (the user's own send gives it back as chat.refused).
  const sendQueue = (chat: Chat, message?: Omit<QueuedMessage, 'id'>, keep = false): string | undefined => {
    // A message open to edit holds the queue, which goes as one turn: what comes now waits behind it (editQueued).
    if (chat.queue.some((q) => q.editing)) {
      setQueue(chat, message ? [...behind(chat, message), queued(message)] : chat.queue)
      wrote(chat, message)
      return undefined
    }
    const queue = chat.queue
    // What waits for the user to write (put-away.ts) goes with their own message, and stays through any other turn.
    const stays = message?.byUser ? [] : queue.filter((q) => q.untilWritten)
    const goes = stays.length ? queue.filter((q) => !q.untilWritten) : queue
    if (goes.length) setQueue(chat, stays)
    const waiting: Omit<QueuedMessage, 'id'>[] = message ? [...goes, message] : goes
    const parts = deps.delivers?.(chat, waiting) ?? waiting
    if (!parts.length) return undefined
    const reports = parts.flatMap(({ text, report, again }) => (report ? [{ text, report, ...(again && { again }) }] : []))
    const typed = parts.filter((part) => !part.report)
    const before = chat.info.turnModes
    const wasAside = chat.info.asideTurn === true
    const modes = modesFor(chat, parts)
    // Saved before the turn starts, so one Kothar quits in can still be tried again in them. Another space's question
    // leaves the saved ones to the message they're for.
    const aside = parts.every(isQuestion)
    if (!aside) saveModes(chat, modes)
    // Run again (retry), a question the user wrote into isn't apart from their message any more: it brings its modes.
    markAside(chat, aside && !modes.length)
    chat.modes = modes.length ? new Set(modes) : undefined
    chat.startingOwn = parts.some((part) => !part.report && part.from === undefined)
    try {
      const text = typed.flatMap((part) => (part.text ? [part.text] : [])).join('\n\n')
      const each = typed.map(({ text, attachments, from, modes, sent, typedAt, again }) => ({ text, ...(attachments && { attachments }), ...(from !== undefined && { from }), ...(modes?.length && { modes }), ...(sent !== undefined && { sent }), ...(typedAt !== undefined && { typedAt }), ...(again && { again }) }))
      send(chat, text, typed.flatMap((part) => part.attachments ?? []), reports, undefined, each)
      told.delete(chat.info.id)
      wrote(chat, message)
      return undefined
    } catch (error) {
      chat.modes = undefined
      if (chat.status === 'idle') {
        saveModes(chat, before)
        markAside(chat, wasAside)
      }
      // Kept only if the turn never logged it: a chat that's running took it in already.
      const left = queue.filter((q) => stays.includes(q) || parts.includes(q))
      const kept = keep && message !== undefined && chat.status === 'idle'
      if (kept) setQueue(chat, [...(message.byUser ? written(left) : left), queued(message)])
      else if (left.length > stays.length) setQueue(chat, left)
      if (chat.queue.length) blocked.add(chat.info.id)
      if (!kept) throw error
      wrote(chat, message)
      const why = messageOf(error)
      told.set(chat.info.id, why)
      return why
    } finally {
      chat.startingOwn = false
    }
  }

  // Sends a queue that may not start: one that can't stays where it is, quietly, and is tried again by resumeBlocked.
  // One that fails for another reason says so, once per reason.
  const tryQueue = (chat: Chat) => {
    const id = chat.info.id
    if (whyCantStart(chat) !== undefined) return void blocked.add(id)
    try {
      sendQueue(chat)
    } catch (error) {
      const why = messageOf(error)
      if (told.get(id) === why) return
      told.set(id, why)
      broadcast({ type: 'error', message: why })
    }
  }

  // A worker that hasn't started while its parent already runs as many children as Settings → Agents › Subagents
  // allows: its first message waits in its queue, and it starts as soon as one of them is done (startWaitingWorkers).
  const waitsForSlot = (chat: Chat) => {
    if (!chat.info.worker || chat.turns > 0 || chat.info.parentId === undefined) return false
    const limit = workerLimit?.() ?? -1
    return limit !== -1 && runningChildren(chat.info.parentId, chats.values()) >= limit
  }

  // Starts the workers waiting for a slot, oldest first, while the limit allows: below parentId, or below every chat.
  const startWaitingWorkers = (parentId?: string) => {
    const waiting = [...chats.values()].filter(
      (c) => c.info.worker && c.status === 'idle' && !c.finishing && c.turns === 0 && c.queue.length > 0 && (parentId === undefined || c.info.parentId === parentId),
    )
    for (const chat of waiting) {
      if (isQuitting() || offline() || waitsForSlot(chat) || !chats.has(chat.info.id)) continue
      tryQueue(chat)
    }
  }

  // Once the core has started (main.ts startCore, after its server): what was queued when Kothar last quit runs now, as
  // it would have once its turn ended, and workers waiting for a slot start as the limit allows. A lead woken by its
  // cut-off workers' reports (chat-lifecycle.ts restartedWorker) runs here too, through startWaitingWorkers when that
  // lead is a worker itself (its turns start at 0 after a restart). What waits for the user to write (put-away.ts) stays.
  // Also once Kothar is back online (connectivity.ts): what waited while offline sends now.
  const resumeQueues = () => {
    for (const chat of chats.values()) {
      if (isQuitting() || offline()) return
      // A worker that hasn't started yet goes by its slot (startWaitingWorkers); one that has, such as a finished one
      // its subagent's report waited for while offline, runs its queue as a space does.
      if ((chat.info.worker && chat.turns === 0) || chat.status !== 'idle' || chat.finishing || chat.queue.every((q) => q.untilWritten)) continue
      tryQueue(chat)
    }
    if (!isQuitting()) startWaitingWorkers()
  }

  // Something that may let a blocked chat start changed (core.ts calls it after an engine, account, model list, chat or
  // permission change): each blocked chat whose turn can start now sends its queue, once. Chats that are busy,
  // finishing or offline are left to the paths that already run their queue (finishWith, online).
  const resumeBlocked = () => {
    if (!blocked.size || isQuitting()) return
    const ids = [...blocked]
    blocked.clear()
    for (const id of ids) {
      const chat = chats.get(id)
      if (!chat?.queue.length) {
        told.delete(id)
        continue
      }
      if (chat.status !== 'idle' || chat.finishing || offline()) continue
      if (waitsForSlot(chat)) continue
      tryQueue(chat)
    }
  }

  // before: messages that go ahead of message in the same turn, as when Edit sends a turn's group again. keep: see
  // sendQueue. Returns why a kept message waits, if it does.
  const enqueue = (chat: Chat, message: Omit<QueuedMessage, 'id'>, before: Omit<QueuedMessage, 'id'>[] = [], keep = false): string | undefined => {
    if (isQuitting()) throw new Error('Kothar is quitting')
    const ahead = before.map((m) => ({ id: randomBytes(4).toString('hex'), ...m }))
    // Offline, an idle chat's message waits in its queue, as one sent mid-turn does, and goes once it's back. So does
    // one sent while the last turn's changes line is made (Chat.finishing): it goes once the line is logged.
    if (chat.status === 'idle' && !chat.finishing && !waitsForSlot(chat) && !offline()) {
      if (ahead.length) chat.queue = [...chat.queue, ...ahead]
      return sendQueue(chat, message, keep)
    }
    const waits = chat.status === 'idle' && waitsForSlot(chat)
    setQueue(chat, [...behind(chat, message), ...ahead, queued(message)])
    wrote(chat, message)
    if (waits && chat.info.parentId !== undefined) {
      const parentId = chat.info.parentId
      activity?.emit(parentId, () => ({
        kind: 'worker',
        title: `${chat.info.name} waits to start: this chat already runs as many subagents as Settings → Agents → Subagents allows`,
      }))
    }
    return undefined
  }

  // The user editing a message they queued (protocol.ts chat.editQueued). While a window has it open the whole queue
  // waits, even once the turn ends, so neither its old wording nor the rest without it go under the user; Save or
  // Cancel lets go, and an idle chat sends it then. Gone already: the window keeps what was typed and says so.
  const editQueued = (chat: Chat, id: string, text?: string, hold = false) => {
    const found = chat.queue.find((q) => q.id === id)
    if (!found) throw new Error('That message was already sent or removed')
    if (!found.byUser) throw new Error('Only messages you queued can be edited')
    if (found.steering) {
      // With the engine: opening it asks for it back, and it's held only once the engine says so (steer.returned). Taken
      // in first, it leaves the queue (landSteer) and the window says it was sent. Cancelled before the engine answers,
      // it goes in again when it does.
      if (text !== undefined || !found.takeBack || !chat.session?.unsteer) throw new Error(WITH_ENGINE)
      const { editing: _, ...rest } = found
      setQueue(chat, chat.queue.map((q) => (q === found ? (hold ? { ...rest, editing: true, resteer: true } : rest) : q)))
      if (hold) chat.session.unsteer(id)
      return
    }
    const words = text?.trim() ? text : ''
    if (text !== undefined && !words && !found.attachments?.length) throw new Error('A message needs words or a file. To drop it, use ×')
    const { editing: _, ...rest } = found
    const edited: QueuedMessage = text !== undefined ? { ...rest, text: words } : hold ? { ...rest, editing: true } : rest
    const queue = chat.queue.map((q) => (q === found ? edited : q))
    if (edited.resteer && !edited.editing) return steerAgain(chat, edited, queue)
    setQueue(chat, queue)
    letGo(chat)
  }

  // An idle chat whose queue nothing holds any more (a saved or cancelled edit, or the held message removed) sends it.
  const letGo = (chat: Chat) => {
    if (!chat.queue.length || chat.queue.some((q) => q.editing)) return
    if (chat.status === 'idle' && !chat.finishing && !chat.held && !offline() && !waitsForSlot(chat)) tryQueue(chat)
  }

  return { carriedModes, markAside, editQueued, letGo, imagesFor, canSteer, takesIn, steer, landSteer, unsteer, setQueue, sendQueue, waitsForSlot, startWaitingWorkers, resumeQueues, resumeBlocked, enqueue }
}
