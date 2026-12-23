// A chat's queue and steering, for openTurns (turn.ts): messages wait in the queue while a turn runs (kept on disk by
// queue-store.ts), a steered one waits there marked until the engine takes it in mid-turn, and the queue goes out as
// one turn once the chat is idle. Subagents over Settings → Agents › Subagents' limit wait here for a slot too.
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import type { Chat } from './chat.ts'
import { withAttachments, type Report } from './memory.ts'
import { saveQueue } from './queue-store.ts'
import { plainFsError } from './fs-errors.ts'
import { IMAGE_TYPES, LARGE_ATTACHMENT_BYTES, type Adapter, type Attachment, type QueuedMessage } from './shared.ts'
import type { TurnDeps, Typed } from './turn.ts'
import { messageOf } from './util.ts'
import { runningChildren } from './workers.ts'

export type TurnQueueDeps = Pick<
  TurnDeps,
  'chats' | 'broadcast' | 'append' | 'adapterFor' | 'isQuitting' | 'checkActive' | 'turnSent' | 'activity' | 'workerLimit'
> & {
  // Whether Kothar is offline now (TurnDeps.offline): messages then wait in the queue.
  offline: () => boolean
  // openTurns' own: starts a turn with what was sent, the message's text as the extensions transform it, a mode's
  // prefixes, and a call whose error goes to the window.
  send: (chat: Chat, text: string, attachments: Attachment[], reports: Report[], continuation: undefined, typed: Typed[]) => void
  transformed: (hook: 'transformMessage', chat: Chat, text: string) => string
  withModePrefixes: (chat: Chat, text: string) => string
  reportErrors: (run: () => void) => void
}

export function openTurnQueue(deps: TurnQueueDeps) {
  const { chats, broadcast, append, adapterFor, isQuitting, checkActive, turnSent, activity, workerLimit } = deps
  const { offline, send, transformed, withModePrefixes, reportErrors } = deps

  // Pictures past LARGE_ATTACHMENT_BYTES aren't read in: no engine's API takes one that big, and the prompt names every
  // file by path anyway (memory.ts withAttachments), so the agent can still open it with its own tools.
  const imagesFor = (adapter: Adapter, attachments: Attachment[]) =>
    adapter.imageInput
      ? attachments
          .filter((a) => IMAGE_TYPES.includes(a.mimeType) && a.size <= LARGE_ATTACHMENT_BYTES)
          .map((a) => ({ mimeType: a.mimeType, base64: readFileSync(a.path).toString('base64') }))
      : []

  // Steering: the message waits in the queue, marked, until the turn takes it in at its next tool boundary.
  const canSteer = (chat: Chat) => chat.session?.steer !== undefined && ['running', 'waiting'].includes(chat.status)

  const steer = (chat: Chat, message: Omit<QueuedMessage, 'id'>) => {
    const session = chat.session!
    const adapter = adapterFor(chat.runEngine ?? chat.info.engine)!
    const { text, attachments = [] } = message
    const id = randomBytes(4).toString('hex')
    // A mode sent with it is on for the rest of the turn it joins.
    for (const mode of message.modes ?? []) (chat.modes ??= new Set()).add(mode)
    const sent = withAttachments(text ? transformed('transformMessage', chat, withModePrefixes(chat, text)) : text, attachments)
    const images = imagesFor(adapter, attachments)
    setQueue(chat, [...chat.queue, { id, ...message, steering: true, ...(session.unsteer && { takeBack: true as const }) }])
    session.steer!(id, sent, images)
    if (turnSent && chat.sentTurn) turnSent(chat, { kind: 'steer', turn: chat.sentTurn, text: sent, engine: adapter.id })
  }

  // Logged where the engine took it in, between a tool's result and the rest of the turn.
  const landSteer = (chat: Chat, id: string, at: string) => {
    const landed = chat.queue.find((q) => q.id === id && q.steering) ?? chat.takenBack?.get(id)
    if (!landed) return
    chat.takenBack?.delete(id)
    setQueue(chat, chat.queue.filter((q) => q !== landed))
    const { text, attachments } = landed
    append(chat, { at, type: 'user.message', text, ...(attachments && { attachments }), midTurn: true })
  }

  // A steered message the turn didn't take in goes back to the front of the queue, as typed, unless the user took it
  // back. Without an id, every one.
  const unsteer = (chat: Chat, id?: string) => {
    const returned = chat.queue.filter((q) => q.steering && (id === undefined || q.id === id))
    const dropped = returned.filter((q) => chat.takenBack?.has(q.id))
    if (id === undefined) {
      for (const { path } of [...(chat.takenBack?.values() ?? [])].flatMap((q) => q.attachments ?? [])) rmSync(path, { force: true })
      chat.takenBack = undefined
    }
    if (!returned.length) return
    const plain = returned.filter((q) => !dropped.includes(q)).map(({ steering, takeBack, ...q }) => q)
    setQueue(chat, [...plain, ...chat.queue.filter((q) => !returned.includes(q))])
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
    } catch (error) {
      chat.queueUnsaved = true
      // Told once, as a log that can't be written is (core.ts append): the queue still runs from memory.
      if (chat.saveTold) return
      chat.saveTold = true
      const why = plainFsError(error, chat.dir) ?? messageOf(error)
      broadcast({ type: 'error', message: `Couldn't save "${chat.info.name}": ${why} Its queued messages still run while Kothar is open.` })
    }
  }

  const sendQueue = (chat: Chat, message?: Omit<QueuedMessage, 'id'>) => {
    const queue = chat.queue
    if (queue.length) setQueue(chat, [])
    const parts = message ? [...queue, message] : queue
    const reports = parts.flatMap(({ text, report }) => (report ? [{ text, report }] : []))
    const typed = parts.filter((part) => !part.report)
    // The turn is on in each mode its messages were sent with (composer-toggles.ts).
    const modes = typed.flatMap((part) => part.modes ?? [])
    chat.modes = modes.length ? new Set(modes) : undefined
    try {
      const text = typed.flatMap((part) => (part.text ? [part.text] : [])).join('\n\n')
      const each = typed.map(({ text, attachments, from }) => ({ text, ...(attachments && { attachments }), ...(from !== undefined && { from }) }))
      send(chat, text, typed.flatMap((part) => part.attachments ?? []), reports, undefined, each)
    } catch (error) {
      chat.modes = undefined
      if (queue.length) setQueue(chat, queue)
      throw error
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
      reportErrors(() => sendQueue(chat))
    }
  }

  // Once the core has started (main.ts startCore, after its server): what was queued when Kothar last quit runs now, as
  // it would have once its turn ended, and workers waiting for a slot start as the limit allows. A lead woken by its
  // cut-off workers' reports (chat-lifecycle.ts restartedWorker) runs here too, through startWaitingWorkers when that
  // lead is a worker itself (its turns start at 0 after a restart). Archived chats keep theirs.
  // Also once Kothar is back online (connectivity.ts): what waited while offline sends now.
  const resumeQueues = () => {
    for (const chat of chats.values()) {
      if (isQuitting() || offline()) return
      // A worker that hasn't started yet goes by its slot (startWaitingWorkers); one that has, such as a finished one
      // its subagent's report waited for while offline, runs its queue as a space does.
      if ((chat.info.worker && chat.turns === 0) || chat.info.archived || chat.status !== 'idle' || chat.finishing || !chat.queue.length) continue
      reportErrors(() => sendQueue(chat))
    }
    if (!isQuitting()) startWaitingWorkers()
  }

  // before: messages that go ahead of message in the same turn, as when Edit sends a turn's group again.
  const enqueue = (chat: Chat, message: Omit<QueuedMessage, 'id'>, before: Omit<QueuedMessage, 'id'>[] = []) => {
    if (isQuitting()) throw new Error('Kothar is quitting')
    checkActive(chat)
    const ahead = before.map((m) => ({ id: randomBytes(4).toString('hex'), ...m }))
    // Offline, an idle chat's message waits in its queue, as one sent mid-turn does, and goes once it's back. So does
    // one sent while the last turn's changes line is made (Chat.finishing): it goes once the line is logged.
    if (chat.status === 'idle' && !chat.finishing && !waitsForSlot(chat) && !offline()) {
      if (ahead.length) chat.queue = [...chat.queue, ...ahead]
      return sendQueue(chat, message)
    }
    const waits = chat.status === 'idle' && waitsForSlot(chat)
    setQueue(chat, [...chat.queue, ...ahead, { id: randomBytes(4).toString('hex'), ...message }])
    if (waits && chat.info.parentId !== undefined) {
      const parentId = chat.info.parentId
      activity?.emit(parentId, () => ({
        kind: 'worker',
        title: `${chat.info.name} waits to start: this chat already runs as many subagents as Settings → Agents → Subagents allows`,
      }))
    }
  }

  return { imagesFor, canSteer, steer, landSteer, unsteer, setQueue, sendQueue, waitsForSlot, startWaitingWorkers, resumeQueues, enqueue }
}
