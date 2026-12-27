// The ids windows give the messages they send (chat.send's id). A window whose connection dropped before the core's answer
// sends the message again with the same id, and it must run once. The id is saved with the message (queue.json, log.jsonl),
// so it's known across a restart too; the ones since Kothar started are also kept in memory, for a message that has left
// both since (taken back, undone or edited from another window).
import type { Chat } from './chat.ts'

// How far back a repeat is looked for: a window sends again as soon as it's connected.
const LATEST = 100

/** A send's id as the window made it; undefined for none, or one that can't be. */
export const sendIdOf = (id: unknown) => (typeof id === 'string' && id.length > 0 && id.length <= 100 ? id : undefined)

/** Whether the chat already has the message a window sent with this id. */
export function hasSend(chat: Chat, id: string) {
  if (chat.sends?.has(id) || chat.queue.some((q) => q.sent === id)) return true
  for (let i = chat.entries.length - 1, seen = 0; i >= 0 && seen < LATEST; i--) {
    const entry = chat.entries[i]!
    if (entry.type !== 'user.message') continue
    if (entry.sent === id) return true
    seen++
  }
  return false
}

/** Remembers an id the chat took. */
export function tookSend(chat: Chat, id: string) {
  const sends = (chat.sends ??= new Set())
  sends.add(id)
  if (sends.size > LATEST) sends.delete(sends.values().next().value!)
}
