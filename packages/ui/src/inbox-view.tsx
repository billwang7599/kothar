import { memo, useState, type ComponentProps, type CSSProperties, type KeyboardEvent } from 'react'
import type { ExtensionInfo } from '@kothar/core/shared'
import { LostConnection } from './banners.tsx'
import { Contained } from './contained.tsx'
import { PanelToggle } from './controls.tsx'
import { inboxAnnouncement, inboxEntries, inboxLabel, repliesAnnouncement, useWaiting } from './inbox.ts'
import type { InboxList } from './inbox-list.tsx'
import { inboxTop } from './inbox-shown.ts'
import { lateView } from './late.ts'
import { usePhone } from './layout.ts'
import { setupUnseen } from './setup-notice.tsx'
import type { ChatView } from './state.ts'

type ListProps = ComponentProps<typeof InboxList>

/**
 * What the Inbox lists (inbox-list.tsx), loaded late (late.ts): fetched once the window is idle after launch (almost
 * always in before the first press), or at once if opened sooner. Until then its room is empty under the header.
 */
const LateList = lateView<ListProps>(() => import('./inbox-list.tsx').then(({ InboxList }) => InboxList), {
  fallback: () => null,
  idle: true,
})

type InboxViewProps = ListProps & {
  lost: boolean
  sidebarOpen: boolean
  toggleSidebar: () => void
  columnPx: number
  /** Back to the chat it was opened from. */
  leave: () => void
}

/**
 * Esc goes back to the chat, as it closes whatever else was opened over one. From a field it only steps out to its row,
 * and from the message box to the list, so what's being typed is never taken away by one press; an empty message box has
 * nothing to take. A menu or tooltip open over the Inbox takes the key first.
 */
function onEscape(e: KeyboardEvent<HTMLElement>, leave: () => void) {
  const at = e.target as HTMLElement
  if (e.key !== 'Escape' || e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(at)) return
  e.preventDefault()
  const row = at.matches('[data-inbox-compose] textarea')
    ? (at as HTMLTextAreaElement).value && inboxTop()
    : at.matches('input, textarea') && at.closest('[data-inbox-entry]')?.querySelector<HTMLElement>('[data-inbox-row]')
  if (row) row.focus()
  else leave()
}

/**
 * The Inbox in the main area, where the open chat shows otherwise (inbox-shown.ts), under the same kind of header. If
 * its list can't be drawn, only that says so. Memoized as the list is: its chats stay the same while a reply streams.
 */
export const InboxView = memo(function InboxView({ lost, sidebarOpen, toggleSidebar, columnPx, leave, ...list }: InboxViewProps) {
  const phone = usePhone()
  return (
    <main
      className="relative flex min-h-0 min-w-0 flex-1 flex-col pane-edge"
      style={{ '--column': `${columnPx}px` } as CSSProperties}
      aria-label="Inbox"
      data-inbox-view
      onKeyDown={(e) => onEscape(e, leave)}
    >
      <LostConnection show={lost} />
      <header className="flex h-44 shrink-0 items-center gap-6 border-b px-12" data-inbox-header data-hairline="bottom">
        <PanelToggle side="left" label="Left sidebar" noun="left sidebar" open={sidebarOpen} toggle={toggleSidebar} action="toggleSidebar" back={phone ? 'Spaces' : undefined} />
        <h2 className="pl-2 font-semibold">Inbox</h2>
      </header>
      <Contained text="The Inbox couldn't be shown.">
        <LateList {...list} />
      </Contained>
    </main>
  )
})

/** What a screen reader hears when something new lands in the Inbox, whatever the window shows. */
export const InboxNews = memo(function InboxNews({ chats, extensions }: { chats: ChatView[]; extensions: ExtensionInfo[] }) {
  const { replies } = useWaiting()
  return <InboxAnnouncer count={inboxEntries(chats).length} mark={setupUnseen(extensions)} replies={replies} />
})

/**
 * A polite live region that says so when more cards need the user; it stays quiet when the count goes down. mark: there's
 * an extension's card they haven't seen. replies: how many spaces finished something they haven't seen.
 */
export function InboxAnnouncer({ count, mark = false, replies = 0 }: { count: number; mark?: boolean; replies?: number }) {
  const [{ last, had, before, said }, setSaid] = useState({ last: count, had: mark, before: replies, said: '' })
  if (count !== last || mark !== had || replies !== before) {
    const news = inboxAnnouncement(last, count) ?? repliesAnnouncement(before, replies) ?? (mark && !had ? inboxLabel(0, mark) : said)
    setSaid({ last: count, had: mark, before: replies, said: news })
  }
  return (
    <div className="sr-only" role="status" aria-live="polite" data-inbox-announcer>
      {said}
    </div>
  )
}
