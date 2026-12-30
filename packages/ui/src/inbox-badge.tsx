import { INBOX_ID, inboxLabel, useWaiting } from './inbox.ts'
import { openInbox, useInboxShown } from './inbox-shown.ts'
import type { TabEntry } from './panel-tabs.tsx'
import { useBindings } from './shortcuts.ts'

/**
 * The Inbox's launcher, the first row at the top of the left sidebar, above Artifacts, Research and Notes and drawn like
 * them (sidebar-nav.tsx): its icon, its name, the count of cards waiting (always in view, never only on hover) and its
 * keys. It shows the Inbox in the main area, and is marked as the open one while it's there, as a space's row is. Finished replies and an extension's download only put a quiet mark there. Its accessible name says all of it. It can't be hidden (it can be moved among the launchers): the
 * Inbox is where every chat that needs you shows, so it's always in reach.
 */
export function useInboxEntry(): TabEntry {
  const { count, download, replies } = useWaiting()
  const keys = useBindings().inbox ?? null
  const current = useInboxShown()
  return { id: INBOX_ID, label: 'Inbox', name: inboxLabel(count, download, replies), icon: 'inbox', open: openInbox, current, keys, badge: count, mark: download || replies > 0 }
}
