// × on the user's own waiting message puts it back in the message box: its text, quotes, files and mode. The box is never
// written over or added to: when it holds something, the message is set aside as a stashed draft instead (drafts.ts), and
// a toast says so. A message the core has comes back only once the core says it's out of the queue (chat.takenBack), so
// one the engine took in first is never both sent and in the box. Loaded late, with the queue (queued-messages.tsx).
import type { ChatEntry, ChatState, ClientMessage, CoreMessage, QueuedMessage, Upload } from '@kothar/core/shared'
import { AWAY_MS } from '../away-chats.ts'
import { wantComposerFocus } from '../composer-focus.ts'
import { computerKey } from '../computer-key.ts'
import { showToast } from '../controls.tsx'
import { draftOf, draftQuotesOf, draftsKept, offerDraft, saveDraftQuotes, stashDraft, takeBacks, turnOnModes } from '../drafts.ts'
import { pendingOf, setPendingOf } from '../pending-attachments.ts'
import { endOf, type ChatView } from '../state.ts'
import { asked, askedEarly, fillAgain, forgetAsked, keepAsked, leaveOthers, stored, wasPutBack, type Asked } from './handed-back.ts'
import { splitQuotes } from './quote.tsx'
import { pendingFrom } from './use-attachments.ts'

type Send = (m: ClientMessage) => void

/** Where what's typed in a waiting message's edit box is kept (queued-messages.tsx). */
export const typedKey = (id: string) => computerKey(`kothar.queueEdit.${id}`)

export const SET_ASIDE = { message: 'Your message is set aside', detail: 'The message box isn’t empty. Clear it, then Set aside brings it back.' } as const
/** Shown when this window has no room to save it: it's in the box or under Set aside, but only while the window is open. */
export const NOT_SAVED = { message: 'Your message is back, but couldn’t be saved', detail: 'This window has no room left to save it. Send it before you close or reload.' } as const
/** at: where they were kept, when the answer was lost on the way and nobody can tell whether they're still there. */
export const missingFiles = (names: readonly string[], at?: readonly string[]) => ({
  message: `Couldn’t bring back ${names.join(', ')}`,
  detail: `Attach ${names.length > 1 ? 'them' : 'it'} again.${at ? ` Kothar’s copy may still be at ${at.join(', ')}` : ''}`,
})
/** Files Kothar still had but couldn't hand over: where they were kept, since that may be the only copy. */
export const unreadFiles = (files: readonly { name: string; path: string }[]) => ({
  kind: 'error' as const,
  message: `Couldn’t bring back ${files.map((f) => f.name).join(', ')}`,
  detail: `Kothar couldn’t read or copy ${files.length > 1 ? 'them' : 'it'} just now. Attach again from ${files.map((f) => f.path).join(', ')}`,
})

type LeftBehind = { missing?: readonly string[]; at?: readonly string[]; unread?: readonly { name: string; path: string }[] }
/** Says which of a message's files didn't come back with it: one taken back, or undone. */
function sayLeftBehind({ missing = [], at, unread = [] }: LeftBehind) {
  if (missing.length) showToast(missingFiles(missing, at))
  if (unread.length) showToast(unreadFiles(unread))
}

type PutBack = LeftBehind & { text: string; attachments?: readonly Upload[]; modes?: string[] }

/** Puts a message back in its chat's box, or sets it aside with its modes when the box holds something. Whether it's in
 * the box; its modes are then the caller's to turn on. files: its files, where they wait. */
export function putBack(chatId: string, { text, attachments = [], modes, ...left }: PutBack) {
  const { quotes, rest } = splitQuotes(text)
  const cards = quotes.map((quote) => ({ text: quote }))
  const files = pendingFrom(attachments)
  const empty = !draftOf(chatId).trim() && !draftQuotesOf(chatId).length && !pendingOf(chatId).length
  if (empty) {
    saveDraftQuotes(chatId, cards)
    setPendingOf(chatId, () => files)
    offerDraft(chatId, rest)
  } else if (text || files.length) {
    stashDraft(chatId, { text: rest, quotes: cards, modes }, files)
    showToast(SET_ASIDE)
  }
  sayLeftBehind(left)
  if (!draftsKept()) showToast(NOT_SAVED)
  // Not on a touch screen, where it would open the keyboard (composer-focus.ts).
  wantComposerFocus(chatId)
  return { inBox: empty, files }
}

// One taken back with × that isn't back in this window yet.
type Taken = Asked & { message: QueuedMessage }
const isTaken = (ask: Asked): ask is Taken => ask.message !== undefined && !ask.files

/** Asks the core to take the message out of the queue; its words come back once it has. */
export function takeBack(chat: Pick<ChatView, 'id' | 'from' | 'entries'>, message: QueuedMessage, send: Send) {
  const chatId = chat.id
  const ask: Asked = { chatId, message, ...(chat.entries && { logEnd: endOf(chat) }), askedAt: Date.now() }
  keepAsked(message.id, ask)
  send({ type: 'chat.unqueue', chatId, id: message.id, confirms: true })
}

// A sent message is logged on its own, word for word, with its files where they were (turn.ts logTurn, turn-queue.ts
// landSteer). An older one can say the same ("yes"), so it doesn't count; one the loaded entries can't show is given back.
const filesOf = (message: { attachments?: { path: string }[] }) => (message.attachments ?? []).map((a) => a.path).join('\n')
const wasSent = ({ message, logEnd }: Taken, chat: { from?: number; entries: readonly ChatEntry[] }) =>
  logEnd !== undefined && chat.entries.some((e, i) => (chat.from ?? 0) + i >= logEnd && e.type === 'user.message' && e.text === message.text && filesOf(e) === filesOf(message))

/** Puts it back, and only then lets go of it: if that fails, the next word on its chat tries again. */
function returned(ask: Taken, back: NonNullable<Asked['back']>, send: Send) {
  const { chatId, message } = ask
  ask.back = back
  // Left open to edit before a restart: what was typed there is the user's latest.
  const typed = message.editing && stored(() => localStorage.getItem(typedKey(message.id)))
  // Sending it used up its mode (Plan first): it's sent in it again, from the box now or from Set aside later.
  const { modes } = message
  const { inBox, files } = putBack(chatId, { ...back, text: typed || back.text, ...(modes && { modes }) })
  if (back.kept === undefined) forgetAsked(message.id)
  else wasPutBack(message.id, files, send)
  stored(() => localStorage.removeItem(typedKey(message.id)))
  if (inBox) turnOnModes(chatId, modes, send)
}

/** What became of one that went unanswered. Kept by the core, or still queued: asked for again. Gone, and not sent since:
 * it was taken back, and its words are still here, though not its files. */
function settle(id: string, ask: Asked, chat: ChatState, send: Send) {
  const { chatId, message } = ask
  const kept = chat.handedBack?.includes(id)
  if (ask.done) {
    // The connection may have dropped before the core heard.
    if (kept) send({ type: 'chat.handedBack', chatId, id, saved: true })
    return forgetAsked(id)
  }
  if (isTaken(ask) && ask.back) return returned(ask, ask.back, send)
  if (kept) {
    ask.again = true
    return send({ type: 'chat.handedBack', chatId, id, saved: false })
  }
  // An undo that never happened, or one the core has nothing left of.
  if (!isTaken(ask)) return forgetAsked(id)
  const { text, attachments } = message!
  if (chat.queue.some((q) => q.id === id)) send({ type: 'chat.unqueue', chatId, id, confirms: true })
  else if (wasSent(ask, chat)) forgetAsked(id)
  else returned(ask, { text, attachments: [], missing: attachments?.map((a) => a.name), at: attachments?.map((a) => a.path) }, send)
}

const hear = (message: CoreMessage, send: Send, among?: ReadonlySet<string>) => {
  // An undone message goes back in the box in come-back.ts; only what didn't come with it is said here, as this loads late.
  if (message.type === 'chat.undone') return sayLeftBehind(message)
  if (!asked.size) return
  if (message.type === 'chat.takenBack') {
    const ask = asked.get(message.id)
    if (!ask || ask.done) return
    if (isTaken(ask)) return returned(ask, message, send)
    // Put back already, before a reload cut off saving its files.
    fillAgain(ask, message.attachments)
    wasPutBack(message.id, undefined, send)
  } else if (message.type === 'chat.queue') {
    // The answer comes before the queue without it: gone unanswered, it was sent.
    for (const [id, ask] of asked) {
      if (ask.chatId !== message.chatId || !isTaken(ask) || ask.again || message.queue.some((q) => q.id === id)) continue
      if (ask.back) returned(ask, ask.back, send)
      else forgetAsked(id)
    }
  } else if (message.type === 'snapshot') {
    // The connection dropped before the answer, or Kothar quit.
    for (const [id, ask] of asked) {
      if (among && !among.has(id)) continue
      const chat = message.chats.find((c) => c.id === ask.chatId)
      // One an older Kothar saved without its time counts from now.
      if (!ask.askedAt) keepAsked(id, { ...ask, askedAt: Date.now() })
      if (chat) settle(id, ask, chat, send)
      // Not there now (a space that couldn't be opened): kept for when it's back.
      else if (Date.now() - ask.askedAt > AWAY_MS) forgetAsked(id)
    }
  } else if (message.type === 'chat.added') {
    // Back without a snapshot: a damaged space opened again, or its extension is on again.
    for (const [id, ask] of asked) if (ask.chatId === message.chat.id) settle(id, ask, message.chat, send)
  } else if (message.type === 'chat.removed' && !message.away) {
    // Deleted. One that only went away (its extension was turned off) keeps its message for when it's back.
    for (const [id, ask] of asked) if (ask.chatId === message.chatId) forgetAsked(id)
  }
}
// What was asked before a restart goes by the first snapshot, which came before this loaded; what was asked since, on the
// same connection, is still to be answered.
const start = () => {
  takeBacks.on = (message, send) => hear(message, send, askedEarly())
  takeBacks.missed?.()
  takeBacks.missed = undefined
  takeBacks.on = hear
}
if (leaveOthers) void leaveOthers.then(start)
else start()
