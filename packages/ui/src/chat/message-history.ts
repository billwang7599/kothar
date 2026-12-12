// ↑ and ↓ in the message box step through the messages already sent in this chat, as a terminal steps through its
// history. Only from an empty box (or one already showing a past message) with the caret at its start (↑) or end (↓),
// so moving between the lines of a draft never changes what's typed.
import type { Item } from '../state.ts'

/** The messages the user sent in a chat, oldest first, without blank ones or a repeat of the one just before. */
export function sentMessages(items: readonly Item[]): string[] {
  const sent: string[] = []
  for (const item of items) {
    if (item.kind !== 'user' || !item.text.trim() || sent.at(-1) === item.text) continue
    sent.push(item.text)
  }
  return sent
}

/**
 * Where a step through the history lands: the index of a sent message, 'draft' for the box as it was before browsing,
 * or undefined when there's nothing to step to (the key does what it always does).
 */
export function historyStep(count: number, at: number | undefined, direction: -1 | 1): number | 'draft' | undefined {
  if (!count) return undefined
  if (at === undefined) return direction < 0 ? count - 1 : undefined
  const next = at + direction
  if (next < 0) return at
  return next >= count ? 'draft' : next
}
