// When the user last wrote to a space, which is what the sidebar sorts by. Read from its log and queue, which hold it
// already: nothing is saved for it, so it's right for spaces from before it was shown, and after 0.6.3 has run again.
import type { Chat } from './chat.ts'
import type { ChatEntry } from './shared.ts'
import { typed } from './turn-inputs.ts'

// Not a copy Kothar made to run a turn again, nor a subagent's report from before those had an entry of their own.
const wroteIn = (e: ChatEntry) =>
  e.type === 'user.message' && typed(e) && !e.again && !e.text.startsWith('[subagent "') ? (e.typedAt ?? e.at) : undefined

// The log's answer, and how far it was read for it. Kept apart from the chat, as it's only a shortcut.
type Read = { entries: readonly ChatEntry[]; upTo: number; found?: ChatEntry; at: number }
const reads = new WeakMap<Chat, Read>()

// Read back from the end to the user's last message. After that only what was added since is read, unless that message
// went (deleted: its place holds another entry).
function lastIn(chat: Chat): ChatEntry | undefined {
  const { entries } = chat
  const read = reads.get(chat)
  const known = read?.entries === entries && entries.length >= read.upTo && (!read.found || entries[read.at] === read.found) ? read : undefined
  let at = entries.length - 1
  while (at >= (known?.upTo ?? 0) && wroteIn(entries[at]!) === undefined) at--
  const found = at >= (known?.upTo ?? 0) ? { found: entries[at]!, at } : { found: known?.found, at: known?.at ?? -1 }
  reads.set(chat, { entries, upTo: entries.length, ...found })
  return found.found
}

/** When the user last wrote to the chat, also a message still waiting to run; never written to, when it was made. */
export function wroteAtOf(chat: Chat): string {
  const last = lastIn(chat)
  const times = [last && wroteIn(last), ...chat.queue.map((q) => q.typedAt)].filter((at) => at !== undefined)
  return times.reduce((a, b) => (a > b ? a : b), times[0] ?? chat.info.createdAt)
}
