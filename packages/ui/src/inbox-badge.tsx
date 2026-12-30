import { INBOX_ID, inboxLabel, toggleInbox, useWaiting } from './inbox.ts'
import type { TabEntry } from './panel-tabs.tsx'
import { useBindings } from './shortcuts.ts'

/**
 * The Inbox's launcher, the first row at the top of the left sidebar, above Artifacts, Research and Notes and drawn like
 * them (sidebar-nav.tsx): its icon, its name, the count of cards waiting (always in view, never only on hover) and its
 * keys. It opens and closes the Inbox popup. Its accessible name says the count too. It can't be hidden (it can be moved among the launchers): the
 * Inbox is where every chat that needs you shows, so it's always in reach.
 */
export function useInboxEntry(): TabEntry {
  const { count, mark } = useWaiting()
  const keys = useBindings().inbox ?? null
  return { id: INBOX_ID, label: 'Inbox', name: inboxLabel(count, mark), icon: 'inbox', open: toggleInbox, keys, badge: count, mark }
}
