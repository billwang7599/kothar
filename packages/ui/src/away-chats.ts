import type { CoreMessage } from '@kothar/core/shared'
import { letGo } from './chat/use-attachments.ts'
import { computerKey } from './computer-key.ts'
import { pruneDrafts } from './drafts.ts'
import { INBOX_TARGET } from './inbox.ts'
import { pruneSpaceTabs } from './panel-tab.ts'
import { prunePending } from './pending-attachments.ts'

/**
 * Chats this window has something unsent for that aren't in the core's list just now: a space whose files couldn't be
 * read, one whose extension is off. Only a delete the core tells of (chat.removed without `away`) lets go of what's
 * unsent at once. Any other missing chat may come back, so its things wait, up to AWAY_MS from when it was first missed.
 * Loaded late (main.tsx): a clean-up that comes a moment later, or never, loses nothing.
 */
const KEY = computerKey('kothar.awaySince')
/** How long unsent things wait for a chat that isn't there; then they're let go of. */
export const AWAY_MS = 30 * 24 * 60 * 60 * 1000

const deleted = new Set<string>()
/** Follows the core's word on which chats were deleted, and which only went away. */
export function heard({ chatId, away }: Extract<CoreMessage, { type: 'chat.removed' }>) {
  if (away) deleted.delete(chatId)
  else deleted.add(chatId)
}

function readSince(): Record<string, unknown> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    return saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

/**
 * Lets go of what's unsent for chats deleted or away too long, given the chats there are now. A chat that's back, or has
 * nothing left, isn't asked about, so its time is forgotten.
 */
export function pruneUnsent(chats: readonly { id: string; parentId?: string }[]) {
  const since = readSince()
  const next: Record<string, number> = {}
  const now = Date.now()
  const away = (chatId: string) => {
    const saved = since[chatId]
    const at = typeof saved === 'number' ? saved : now
    if (deleted.has(chatId) || now - at > AWAY_MS) return false
    next[chatId] = at
    return true
  }
  const ids = chats.map((c) => c.id)
  // The Inbox's message box is no chat, but its draft stays (inbox-compose.tsx).
  pruneDrafts([...ids, INBOX_TARGET], away)
  pruneSpaceTabs(chats.filter((c) => c.parentId === undefined).map((c) => c.id), away)
  letGo(prunePending(ids, away), true)
  try {
    if (Object.keys(next).length) localStorage.setItem(KEY, JSON.stringify(next))
    else localStorage.removeItem(KEY)
  } catch {
    // No room to save when it went: the wait counts from a later start instead.
  }
}
