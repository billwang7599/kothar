// What started a chat's turns, read from its log. The window reads it too (notifications.ts), so it imports only shared.ts.
import type { ChatEntry } from './shared.ts'

// What started a turn: its message and the reports logged with it (one `at`), as retry reads them.
const isInput = (e: ChatEntry) => (e.type === 'user.message' && !e.midTurn) || (e.type === 'worker.report' && !e.quiet)

/** The user typed it: not a report, a message between spaces, or a message an extension sent (ExtensionHost.send). */
export const typed = (e: ChatEntry) => e.type === 'user.message' && e.from === undefined

/** The input entries of the latest turn that started before before, where they start and where they end in the log. */
export function latestInputs(entries: readonly ChatEntry[], before = entries.length): { inputs: ChatEntry[]; start: number; end: number } {
  const end = entries.findLastIndex((e, i) => i < before && isInput(e))
  if (end < 0) return { inputs: [], start: end, end }
  const at = entries[end]!.at
  let start = end
  while (start > 0 && isInput(entries[start - 1]!) && entries[start - 1]!.at === at) start--
  return { inputs: entries.slice(start, end + 1), start, end }
}

/** Whether the latest turn was started by other spaces' questions and nothing else. */
export function onlyAsked(entries: readonly ChatEntry[]): boolean {
  const { inputs } = latestInputs(entries)
  return inputs.length > 0 && inputs.every((e) => e.type === 'worker.report' && e.space !== undefined && !e.space.reply)
}

/**
 * Whether the latest turn is only other spaces' business: they alone asked, the user wrote nothing while it ran, and one
 * of them is there to hear (hears), so the user learns how it went from that one.
 */
export function answersElsewhere(entries: readonly ChatEntry[], hears: (chatId: string) => boolean): boolean {
  if (!onlyAsked(entries)) return false
  const { inputs, end } = latestInputs(entries)
  return inputs.some((e) => e.type === 'worker.report' && hears(e.chatId)) && !entries.slice(end + 1).some(typed)
}
