import { memo, useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { spanWords, type ClientMessage } from '@kothar/core/shared'
import { Button, Chevron, MOTION } from './controls.tsx'
import { askText, askWords } from './chat/waiting-card.ts'
import { ROW_HOVER } from './row-states.ts'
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
  type InboxEntry,
} from './inbox.ts'
import { openPopup, usePopup } from './panel-tab.ts'
import { LiveTime } from './live-time.tsx'
import type { ChatView } from './state.ts'
import { MUTED_WRAP } from './shared-classes.ts'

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

/**
 * A card as its one Inbox row says it: who or what (a subagent's name, else "Approval", "Question" or the wait's own
 * words) and one line of what it's about. The space is the group's heading, so the line never repeats it.
 */
function rowWords(entry: InboxEntry): { head: string; line?: string } {
  const who = fromInSpace(entry)
  if (entry.kind === 'permission') {
    const words = askWords(entry.permission, entry.chat)
    const where = words.where === `in ${entry.chat.name}` ? undefined : words.where
    return { head: who ?? 'Approval', line: askText({ ...words, where }) }
  }
  if (entry.kind === 'question') {
    const [first, ...more] = entry.question.questions
    const line = first?.question && (more.length ? `${first.question} (+${more.length} more)` : first.question)
    return { head: who ?? 'Question', ...(line && { line }) }
  }
  if (who) return { head: who, line: entry.wait.text }
  return { head: entry.wait.text, ...(entry.context && { line: entry.context }) }
}

/** How long a row's card has waited, short for its time column: "now", "5m", "1h 20m", "3h", "2d". */
export const waitedShort = (ms: number) => (ms < 60_000 ? 'now' : spanWords(ms))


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
 * Memoized: the window draws every frame while a reply streams, and its chats (main.tsx's, quiet.ts) stay the same then.
 */
export const InboxPopup = memo(function InboxPopup({ chats, selectedId, connected, send, select }: InboxProps) {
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
  // The row opened to its card: undefined until the user picks one (then a lone card shows open), null for none.
  const [opened, setOpened] = useState<string | null>()
  useEffect(() => {
    if (open) handedOff.current = false
    else {
      setFolded([])
      setOpened(undefined)
    }
  }, [open])
  const words = new Map(folded.map((f) => [f.entry.key, f.words]))
  // An answered card keeps its place as one line until it leaves.
  const shown = [...entries, ...folded.map((f) => f.entry).filter((e) => !entries.some((n) => n.key === e.key))].sort((a, b) => a.since - b.since)
  const groups = inboxGroups(shown)
  // A lone card shows open until the user closes it; otherwise rows start closed.
  const openKey = opened === undefined ? (entries.length === 1 ? entries[0]!.key : null) : opened
  const goTo = (entry: InboxEntry) => {
    handedOff.current = true
    openPopup(null)
    select(openTarget(entry).id)
    focusCard(entry)
  }
  return (
    <>
      <InboxAnnouncer count={entries.length} />
      {/* Empty, it's a small sheet sized to what it says; with a few rows, only as tall as they are. */}
      <PopupFrame id={open ? INBOX_ID : undefined} title="Inbox" chatId={selectedId} focusTaken={() => handedOff.current} firstFocus={firstRow} compact={groups.length === 0} fit>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-16" data-inbox>
          {groups.length === 0 ? (
            <EmptyState icon="inbox" title={NOTHING_WAITS} line={INBOX_FILLS} className="py-32">
              <EmptyKey id="inbox" does="opens it from anywhere" className="mt-12" />
            </EmptyState>
          ) : (
            <div className="mx-auto flex w-full max-w-column flex-col gap-20" onKeyDown={moveBetweenRows} data-inbox-rows>
              {groups.map((group) => (
                <section key={group.space.id} aria-label={group.space.name} className="flex min-w-0 flex-col gap-4">
                  {/* The user's own name for the space: content in their case, not a mono capital kicker. */}
                  <h3 className="wrap-break-word px-8 text-pretty text-sm font-semibold text-text" data-inbox-space>
                    {group.space.name}
                  </h3>
                  <ul className="flex flex-col gap-2">
                    {group.entries.map((entry) =>
                      words.has(entry.key) ? (
                        <m.li
                          key={entry.key}
                          initial={{ opacity: 0 }}
                          animate={{ opacity: 1 }}
                          className="flex min-h-32 min-w-0 items-center gap-8 px-8 py-6 text-sm text-muted"
                          role="status"
                          data-inbox-folded={entry.key}
                        >
                          <strong className="shrink-0 font-semibold text-text">{words.get(entry.key)}</strong>
                          {fromInSpace(entry) && <span className="min-w-0 truncate">{fromInSpace(entry)}</span>}
                        </m.li>
                      ) : (
                        <InboxRow
                          key={entry.key}
                          entry={entry}
                          open={openKey === entry.key}
                                          toggle={() => setOpened(openKey === entry.key ? null : entry.key)}
                          goTo={() => goTo(entry)}
                          connected={connected}
                          send={send}
                        />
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
})

type RowProps = {
  entry: InboxEntry
  open: boolean
  toggle: () => void
  goTo: () => void
  connected: boolean
  send: (m: ClientMessage) => void
}

/**
 * One card as one short row (PATTERNS.md → Inbox rows): who or what, one line cut at a word, and how long it has
 * waited. Enter or a click opens it to the card itself, with the agent's last words above it and Open chat under it;
 * ↑↓ move between the rows (moveBetweenRows). The first row takes focus as the popup opens (firstRow).
 */
function InboxRow({ entry, open, toggle, goTo, connected, send }: RowProps) {
  const panel = useId()
  const { head, line } = rowWords(entry)
  // The agent's last words above the card, unless the row's line already is them.
  const context = entry.context && entry.context !== line ? entry.context : undefined
  return (
    <li className="flex min-w-0 flex-col" data-inbox-entry={entry.key}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panel}
        onClick={toggle}
        className={`group flex min-h-32 w-full min-w-0 cursor-default items-center gap-8 rounded px-8 py-6 text-left text-sm transition-colors duration-(--fast) ${ROW_HOVER} ${open ? 'text-text' : ''}`}
        data-inbox-row
        data-open={open || undefined}
      >
        <Chevron />
        <span className="min-w-[min(12ch,40%)] shrink-0 font-semibold wrap-break-word" data-inbox-head>
          {head}
        </span>
        {line && <span className="sr-only">,</span>}
        {/* One line, cut between words: it wraps by words and only the first line shows, with its own ellipsis. */}
        <span className="line-clamp-1 min-w-0 flex-1 basis-0 text-muted" data-inbox-line>
          {line}
        </span>
        {/* Read aloud as "Plan ready, Plan handed in. Waiting now": one pause, never ". ," after a full stop. */}
        <span className="sr-only">{line && /[.!?…]$/.test(line) ? ' Waiting ' : ', waiting '}</span>
        <LiveTime className="shrink-0 text-xs text-faint" since={entry.since} words={waitedShort} data-waited />
      </button>
      <AnimatePresence initial={false}>
        {open && (
          <m.div id={panel} role="region" aria-label={`${head}: ${line ?? ''}`} {...MOTION.collapse} data-inbox-panel={entry.key}>
            <div className="flex flex-col gap-8 pt-4 pb-12 pl-26">
              {context && <p className={MUTED_WRAP}>{context}</p>}
              <InboxCard entry={entry} connected={connected} send={send} />
              <div>
                <Button size="small" variant="ghost" onClick={goTo}>
                  Open chat
                </Button>
              </div>
            </div>
          </m.div>
        )}
      </AnimatePresence>
    </li>
  )
}

// What takes focus as the Inbox opens: its first row, so ↓ and Enter work at once.
const firstRow = () => document.querySelector<HTMLElement>(`[data-popup="${INBOX_ID}"] [data-inbox-row]`)

/** ↑↓ (Home, End) move focus between the Inbox's rows, from a row; inside a card the keys stay the card's. */
function moveBetweenRows(e: KeyboardEvent<HTMLElement>) {
  const at = e.target as HTMLElement
  if (!at.hasAttribute('data-inbox-row') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-inbox-row]')]
  const i = rows.indexOf(at)
  const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : undefined
  if (to === undefined) return
  e.preventDefault()
  rows[Math.max(0, Math.min(rows.length - 1, to))]?.focus()
}

function InboxCard({ entry, connected, send }: { entry: InboxEntry; connected: boolean; send: (m: ClientMessage) => void }) {
  if (entry.kind === 'permission') return <PermissionPrompt permission={entry.permission} chat={entry.chat} connected={connected} send={send} apart />
  if (entry.kind === 'question') return <QuestionCard item={entry.question} chat={entry.chat} connected={connected} send={send} />
  return (
    // The bar's list keeps the chat column's width and margins; here it fills the card's width like the others.
    <div className="[&>ul]:mx-0 [&>ul]:mb-0 [&>ul]:max-w-none">
      <Waits chat={entry.chat} waits={[{ chat: entry.chat, wait: entry.wait }]} connected={connected} send={send} inbox />
    </div>
  )
}

/** A polite live region that says so when more cards need the user; it stays quiet when the count goes down. */
function InboxAnnouncer({ count }: { count: number }) {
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
