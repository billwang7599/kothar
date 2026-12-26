// An undone message, or one the core refused, goes back in its chat's message box the moment the window hears of it, and
// is saved there like anything typed. So nothing that happens to the chat afterwards (a change to it, a reconnect, a
// switch to another chat, the chat not being there just now) can lose it or bring it back twice.
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { draftOf, draftQuotesOf, offerDraft, saveDraftQuotes } from '../drafts.ts'
import { setPendingOf } from '../pending-attachments.ts'
import { quoted, splitQuotes } from './quote.tsx'
import { pendingFrom } from './use-attachments.ts'

type CameBack = Extract<CoreMessage, { type: 'chat.undone' | 'chat.refused' }>

// The words that came back to each chat's box, while they still stand first in it.
const cameBack = new Map<string, string>()
const joined = (...texts: string[]) => texts.filter((text) => text.trim()).join('\n\n')

/** Turns on the modes a message was sent in (Plan first) for the chat's next one. */
function turnOnModes(chatId: string, modes: readonly string[] = [], send: (m: ClientMessage) => void) {
  let also = false
  for (const mode of modes) {
    const [extension, toggle] = mode.split('\n')
    if (!extension || !toggle) continue
    // One that ran in several gets them all back: leaving any out might let it edit.
    send({ type: 'extension.toggle', chatId, extension, toggle, on: true, ...(also && { also }) })
    also = true
  }
}

/**
 * Puts the message in the box before what was typed since, its files with the others. With others that came back still
 * there, they stay in the order they were sent: an undone one is older than those, a refused one newer.
 */
export function comeBack(message: CameBack, send: (m: ClientMessage) => void) {
  const { chatId, text, attachments } = message
  const undone = message.type === 'chat.undone'
  const { quotes, rest } = splitQuotes(text)
  const cards = draftQuotesOf(chatId)
  const added = quotes.filter((quote) => !quoted(cards, quote)).map((quote) => ({ text: quote }))
  saveDraftQuotes(chatId, undone ? [...added, ...cards] : [...cards, ...added])
  const box = draftOf(chatId)
  const before = cameBack.get(chatId)
  const still = before && `${box}\n\n`.startsWith(`${before}\n\n`) ? before : ''
  const back = undone ? joined(rest, still) : joined(still, rest)
  cameBack.set(chatId, back)
  offerDraft(chatId, joined(back, still ? box.slice(still.length).replace(/^\n+/, '') : box))
  if (attachments.length) setPendingOf(chatId, (list) => [...list, ...pendingFrom(attachments)])
  // Its mode is on again, for what was typed meanwhile too, as they go as one message.
  turnOnModes(chatId, message.modes, send)
}
