// What the chat's live region says when a turn ends, for screen readers: the streamed text itself is never spoken as it
// arrives (a reply would be read a few words at a time, over everything else), so the end is said once, in a few words.
import type { ChatView } from '../state.ts'
import { errorReason } from './error-words.ts'

// Chats this window has drawn mid-turn. Only a turn seen running is said to have ended: a chat that finished before it
// was opened, or before this window loaded, says nothing.
const seenRunning = new Set<string>()

const ERROR_WORDS = 140

/**
 * The open chat's ended turn as one announcement, keyed so the live region says it once (chat.tsx
 * useAskAnnouncement), or none while it runs, waits on the user, or wasn't seen running.
 */
export function turnEnded(chat: Pick<ChatView, 'id' | 'status' | 'items' | 'waits'>): { key: string; text: string }[] {
  if (chat.status === 'running' || chat.status === 'stopping') {
    seenRunning.add(chat.id)
    return []
  }
  if (chat.status !== 'idle' || !seenRunning.has(chat.id)) return []
  const last = chat.items.at(-1)
  // An extension holding the chat says why in its own words, such as "Paused for usage limit · resumes at 7:31 AM" or
  // "Plan ready": that's what happens next, more than how the turn ended.
  const waits = (chat.waits ?? []).map((w) => w.text).filter(Boolean)
  const text = waits.length
    ? waits.join('. ')
    : last?.kind === 'error' && errorReason(last.text, last.errorKind) === 'interrupted'
      ? // The user's own Stop or Esc (errorKind 'interrupted', or the bare "Interrupted" of logs from before it) isn't an error.
        'Reply stopped'
      : last?.kind === 'error'
      ? `Stopped with an error: ${last.text.length > ERROR_WORDS ? `${last.text.slice(0, ERROR_WORDS)}…` : last.text}`
      : 'Reply finished'
  // The items' count marks the turn: the next one adds at least the message that starts it.
  return [{ key: `${chat.id}\u0000ended\u0000${chat.items.length}`, text }]
}
