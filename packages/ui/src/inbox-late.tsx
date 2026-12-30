import { memo, useState, type ComponentProps } from 'react'
import { INBOX_ID, inboxAnnouncement, inboxEntries, inboxLabel, repliesAnnouncement, useWaiting } from './inbox.ts'
import { setupUnseen } from './setup-notice.tsx'
import type { InboxPopup as Popup } from './inbox-popup.tsx'
import { lateView } from './late.ts'
import { openPopup, usePopup } from './panel-tab.ts'

type InboxProps = ComponentProps<typeof Popup>

/**
 * The Inbox's popup (inbox-popup.tsx), loaded late (late.ts): it opens only on demand, so it's fetched once the window
 * is idle after launch (almost always in before the first press), or at once if opened sooner.
 */
const LatePopup = lateView<InboxProps & { open: boolean; close: () => void }>(() => import('./inbox-popup.tsx').then(({ InboxPopup }) => InboxPopup), {
  needed: ({ open }) => open,
  idle: true,
})

const close = () => openPopup(null)

/**
 * The Inbox in the window: what a screen reader hears when a card needs the user, there from the first draw, and the
 * popup. Memoized as the popup is: its chats stay the same while a reply streams.
 */
export const Inbox = memo(function Inbox(props: InboxProps) {
  const open = usePopup() === INBOX_ID
  const { replies } = useWaiting()
  return (
    <>
      <InboxAnnouncer count={inboxEntries(props.chats).length} mark={setupUnseen(props.extensions)} replies={replies} />
      <LatePopup {...props} open={open} close={close} />
    </>
  )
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
