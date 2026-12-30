// An undone message, or one the core refused, goes back in its chat's message box the moment the window hears of it, and
// is saved there like anything typed. So nothing that happens to the chat afterwards (a change to it, a reconnect, a
// switch to another chat, the chat not being there just now) can lose it or bring it back twice. One refused that was
// written in the Inbox's message box goes back in that one, never in the chat's own draft (inbox-to.ts).
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { showToast } from '../controls.tsx'
import { wantComposerFocus } from '../composer-focus.ts'
import { draftOf, draftQuotesOf, draftsKept, offerDraft, saveDraftQuotes, turnOnModes } from '../drafts.ts'
import { refusedBox } from '../inbox-to.ts'
import { setPendingOf } from '../pending-attachments.ts'
import { asked, fillAgain, wasPutBack } from './handed-back.ts'
import { quoted, splitQuotes } from './quote.tsx'
import { pendingFrom } from './use-attachments.ts'

type CameBack = Extract<CoreMessage, { type: 'chat.undone' | 'chat.refused' }>

// The words that came back to each chat's box, while they still stand first in it.
const cameBack = new Map<string, string>()
const joined = (...texts: string[]) => texts.filter((text) => text.trim()).join('\n\n')

/**
 * Puts the message in the box before what was typed since, its files with the others. With others that came back still
 * there, they stay in the order they were sent: an undone one is older than those, a refused one newer.
 */
export function comeBack(message: CameBack, send: (m: ClientMessage) => void) {
  const { chatId, text, attachments } = message
  const undone = message.type === 'chat.undone'
  const kept = undone ? message.kept : undefined
  if (kept !== undefined) {
    const ask = asked.get(kept)
    if (!ask || ask.done) return
    if (ask.files) {
      fillAgain(ask, attachments)
      return wasPutBack(kept, undefined, send)
    }
  }
  const into = undone ? chatId : refusedBox(message)
  // The Inbox's box has no quote cards: words that look like one stay words.
  const { quotes, rest } = into === chatId ? splitQuotes(text) : { quotes: [], rest: text }
  const cards = draftQuotesOf(into)
  const added = quotes.filter((quote) => !quoted(cards, quote)).map((quote) => ({ text: quote }))
  saveDraftQuotes(into, undone ? [...added, ...cards] : [...cards, ...added])
  const box = draftOf(into)
  const before = cameBack.get(into)
  const still = before && `${box}\n\n`.startsWith(`${before}\n\n`) ? before : ''
  const back = undone ? joined(rest, still) : joined(still, rest)
  cameBack.set(into, back)
  offerDraft(into, joined(back, still ? box.slice(still.length).replace(/^\n+/, '') : box))
  // The words are back to be changed, and the ⋯ Undo was picked from is gone. Not for one answered only after a reconnect.
  if (undone && !asked.get(kept ?? '')?.again) wantComposerFocus(chatId)
  const files = pendingFrom(attachments)
  if (files.length) setPendingOf(chatId, (list) => [...list, ...files])
  if (kept !== undefined) wasPutBack(kept, files, send)
  // Its mode (Plan first) is on again, for what was typed meanwhile too, as they go as one message.
  turnOnModes(chatId, message.modes, send)
  if (!draftsKept()) void import('./take-back.ts').then(({ NOT_SAVED }) => showToast(NOT_SAVED))
}
