import { useEffect, useRef, useState } from 'react'
import { m } from 'motion/react'
import type { ClientMessage } from '@kothar/core/shared'
import { Button, Hint } from './controls.tsx'
import { PermissionPrompt } from './chat/permission.tsx'
import { QuestionCard } from './chat/question.tsx'
import { Waits } from './chat/above-composer.tsx'
import { PopupFrame } from './extension-popups.tsx'
import { EmptyKey, EmptyState } from './empty-state.tsx'
import {
  answeredWords,
  fromInSpace,
  INBOX_ID,
  inboxAnnouncement,
  inboxEntries,
  inboxGroups,
  INBOX_FILLS,
  NOTHING_WAITS,
  openTarget,
  waitedFor,
  type InboxEntry,
} from './inbox.ts'
import { openPopup, usePopup } from './panel-tab.ts'
import { LiveTime } from './live-time.tsx'
import type { ChatView } from './state.ts'

// How long an answered card stays as one folded line before it leaves.
export const FOLDED_MS = 1_600
// How long Open keeps looking for the card while its chat draws.
const FIND_MS = 1_500
const FRAME_MS = 16

type InboxProps = {
  chats: ChatView[]
  selectedId: string
  connected: boolean
  send: (m: ClientMessage) => void
  select: (chatId: string) => void
}

type Folded = { entry: InboxEntry; words: string }

const sentenceCase = (words: string) => words.charAt(0).toUpperCase() + words.slice(1)
// "waiting 4m", ticking in place (LiveTime): the popup and its cards don't redraw as it ages.
const waitingWords = (ms: number) => waitedFor(0, ms)
const waitingSentence = (ms: number) => sentenceCase(waitedFor(0, ms))

const cardSelector = (entry: InboxEntry) =>
  entry.kind === 'wait'
    ? '[aria-label="Waiting for you"] li'
    : `[data-chat="${CSS.escape(entry.chat.id)}"][data-request="${CSS.escape(entry.kind === 'permission' ? entry.permission.requestId : entry.question.requestId)}"]`

/**
 * Puts focus on the card in its chat once the popup has gone (it keeps focus while it's there) and the card has drawn:
 * its first button that can be pressed.
 */
export function focusCard(entry: InboxEntry, wait = FIND_MS) {
  const started = performance.now()
  const look = () => {
    if (document.querySelector('[role="dialog"][data-popup]')) {
      if (performance.now() - started < wait) setTimeout(look, FRAME_MS)
      return
    }
    const cards = [...document.querySelectorAll<HTMLElement>(cardSelector(entry))].filter(
      (card) => !card.closest('[data-popup]') && (entry.kind !== 'wait' || card.textContent?.includes(entry.wait.text)),
    )
    const card = cards[0]
    const target = card?.querySelector<HTMLElement>('button:not([disabled])') ?? card
    if (target) {
      target.focus()
      target.scrollIntoView?.({ block: 'nearest' })
    } else if (performance.now() - started < wait) setTimeout(look, FRAME_MS)
  }
  setTimeout(look, FRAME_MS)
}

/**
 * The Inbox: every card that blocks an agent, from every space and Home, in the popup frame, grouped by space and
 * oldest first. Each card is the same one the chat shows, so an answer here or there sends one respond and both go.
 */
export function InboxPopup({ chats, selectedId, connected, send, select }: InboxProps) {
  const open = usePopup() === INBOX_ID
  const entries = inboxEntries(chats)
  const handedOff = useRef(false)
  const [folded, setFolded] = useState<Folded[]>([])
  const before = useRef<InboxEntry[]>(entries)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const keys = entries.map((e) => e.key).join('\n')
  useEffect(() => {
    const gone = before.current.filter((e) => !entries.some((n) => n.key === e.key))
    before.current = entries
    if (!open || !gone.length) return
    setFolded((list) => [...list, ...gone.map((e) => ({ entry: e, words: answeredWords(e, chats) }))])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setFolded((list) => list.filter((f) => !gone.some((e) => e.key === f.entry.key)))
    }, FOLDED_MS)
    timers.current.add(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- by the entries' keys: the arrays are new on every message
  }, [keys])
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])
  useEffect(() => {
    if (open) handedOff.current = false
    else setFolded([])
  }, [open])
  const words = new Map(folded.map((f) => [f.entry.key, f.words]))
  // An answered card keeps its place as one line until it leaves.
  const shown = [...entries, ...folded.map((f) => f.entry).filter((e) => !entries.some((n) => n.key === e.key))].sort((a, b) => a.since - b.since)
  const groups = inboxGroups(shown)
  const goTo = (entry: InboxEntry) => {
    handedOff.current = true
    openPopup(null)
    select(openTarget(entry).id)
    focusCard(entry)
  }
  return (
    <>
      <InboxAnnouncer count={entries.length} />
      {/* Empty, it's a small sheet sized to what it says, not a window-sized popup holding one line. */}
      <PopupFrame id={open ? INBOX_ID : undefined} title="Inbox" chatId={selectedId} focusTaken={() => handedOff.current} compact={groups.length === 0}>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-16" data-inbox>
          {groups.length === 0 ? (
            <EmptyState icon="inbox" title={NOTHING_WAITS} line={INBOX_FILLS} className="py-32">
              <EmptyKey id="inbox" does="opens it from anywhere" className="mt-12" />
            </EmptyState>
          ) : (
            <div className="mx-auto flex w-full max-w-column flex-col gap-20">
              {groups.map((group) => (
                <section key={group.space.id} aria-label={group.space.name} className="flex min-w-0 flex-col gap-10">
                  {/* The user's own name for the space: content in their case, not a mono capital kicker. */}
                  <h3 className="wrap-break-word text-pretty text-sm font-semibold text-text" data-inbox-space>
                    {group.space.name}
                  </h3>
                  <ul className="flex flex-col gap-16">
                    {group.entries.map((entry) =>
                      words.has(entry.key) ? (
                        <m.li
                          key={entry.key}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          className="flex min-w-0 items-center gap-8 rounded-lg border px-14 py-8 text-sm text-muted"
                          role="status"
                          data-inbox-folded={entry.key}
                        >
                          <strong className="shrink-0 font-semibold text-text">{words.get(entry.key)}</strong>
                          {fromInSpace(entry) && <span className="min-w-0 truncate">{fromInSpace(entry)}</span>}
                        </m.li>
                      ) : (
                      <li key={entry.key} className="flex min-w-0 flex-col gap-6" data-inbox-entry={entry.key}>
                        {/* Open follows the line's words, next to the name it opens, not across the popup. */}
                        <div className="flex min-w-0 items-center gap-8 text-sm">
                          <span className="min-w-0 truncate">
                            {fromInSpace(entry) ? (
                              <>
                                <strong className="font-semibold">{fromInSpace(entry)}</strong>
                                <span className="text-muted">
                                  {' · '}
                                  <LiveTime since={entry.since} words={waitingWords} data-waited />
                                </span>
                              </>
                            ) : (
                              <LiveTime className="text-muted" since={entry.since} words={waitingSentence} data-waited />
                            )}
                          </span>
                          <Button size="small" variant="ghost" className="shrink-0" onClick={() => goTo(entry)}>
                            Open
                          </Button>
                        </div>
                        {entry.context && (
                          <Hint text={entry.context} whenCut>
                            <p className="truncate text-sm text-muted">
                              {entry.context}
                            </p>
                          </Hint>
                        )}
                        <InboxCard entry={entry} connected={connected} send={send} />
                      </li>
                      ),
                    )}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </div>
      </PopupFrame>
    </>
  )
}

function InboxCard({ entry, connected, send }: { entry: InboxEntry; connected: boolean; send: (m: ClientMessage) => void }) {
  if (entry.kind === 'permission') return <PermissionPrompt permission={entry.permission} chat={entry.chat} connected={connected} send={send} />
  if (entry.kind === 'question') return <QuestionCard item={entry.question} chat={entry.chat} connected={connected} send={send} />
  return (
    // The bar's list keeps the chat column's width and margins; here it fills the card's width like the others.
    <div className="[&>ul]:mx-0 [&>ul]:mb-0 [&>ul]:max-w-none">
      <Waits chat={entry.chat} waits={[{ chat: entry.chat, wait: entry.wait }]} connected={connected} send={send} inbox />
    </div>
  )
}

/** A polite live region that says so when more cards need the user; it stays quiet when the count goes down. */
export function InboxAnnouncer({ count }: { count: number }) {
  const [said, setSaid] = useState('')
  const last = useRef(count)
  useEffect(() => {
    const words = inboxAnnouncement(last.current, count)
    last.current = count
    if (words) setSaid(words)
  }, [count])
  return (
    <div className="sr-only" role="status" aria-live="polite" data-inbox-announcer>
      {said}
    </div>
  )
}
