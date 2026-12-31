import { memo, useCallback, useEffect, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { m } from 'motion/react'
import { spanWords, type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { Button } from './controls.tsx'
import { askText, askWords } from './chat/waiting-card.ts'
import { PermissionPrompt } from './chat/permission.tsx'
import { QuestionCard } from './chat/question.tsx'
import { Waits } from './chat/above-composer.tsx'
import { coveredByDialog, wantComposerFocus } from './composer-focus.ts'
import { draftOf } from './drafts.ts'
import { clearReply, INBOX_TARGET, inboxEntries, useReplies, type InboxEntry } from './inbox.ts'
import { answeredWords, fromInSpace, INBOX_FILLS, inboxGroups, lastLine, NOTHING_WAITS, openTarget, sphereLine, sphereSpaces } from './inbox-cards.ts'
import { InboxFace, LIGHTS_DOTS, light, useSphereOut } from './inbox-face.tsx'
import { focusIn, InboxCompose, type InboxComposeProps } from './inbox-compose.tsx'
import { forgetAsked, useAsked, type Asking } from './inbox-asked.ts'
import { answerTo, replyKey, ReplyRow } from './inbox-reply.tsx'
import { isOnline } from './online.ts'
import { HeldPlace, readsElsewhere } from './inbox-place.ts'
import { focusInbox, landedOnInbox } from './inbox-shown.ts'
import { LiveTime } from './live-time.tsx'
import type { ChatView } from './state.ts'
import { MUTED_WRAP } from './shared-classes.ts'
import { goneWords, SetupRow, setupKey } from './inbox-extensions.tsx'
import { InboxRowFrame } from './inbox-row.tsx'
import { InboxWelcome, unusedFirstSpace } from './inbox-welcome.tsx'
import { setupCards, type SetupCard } from './setup-notice.tsx'

// How long an answered card stays as one folded line before it leaves.
export const FOLDED_MS = 1_600
// How long Open keeps looking for the card while its chat draws.
const FIND_MS = 1_500
const FRAME_MS = 16

type InboxListProps = InboxComposeProps & {
  // Kothar's extensions, for those with something to download.
  extensions: ExtensionInfo[]
  /** Say which community extensions there are, while General is unused (inbox-welcome.tsx). */
  suggest?: boolean
  /** Leaves the Inbox for this chat. */
  select: (chatId: string) => void
}

/** A space's row under Replies: what it was asked from here and works on, or its answer. at: its place, newest first. */
type Reply = { space: ChatView; asking?: Asking; at: string }
/** What the Inbox lists: a card an agent waits on, a space's reply, or an extension's card. */
type Listed = { key: string; entry?: InboxEntry; reply?: Reply; card?: SetupCard }
/** One that went while the Inbox showed, and what it says until it leaves. */
type Folded = Listed & { words: string }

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
  const line = lastLine(entry.chat)
  return { head: entry.wait.text, ...(line && { line }) }
}

/** How long a row's card has waited, short for its time column: "now", "5m", "1h 20m", "3h", "2d". */
export const waitedShort = (ms: number) => (ms < 60_000 ? 'now' : spanWords(ms))

const cardSelector = (entry: InboxEntry) =>
  entry.kind === 'wait'
    ? '[aria-label="Waiting for you"] li'
    : `[data-chat="${CSS.escape(entry.chat.id)}"][data-request="${CSS.escape(entry.kind === 'permission' ? entry.permission.requestId : entry.question.requestId)}"]`

/** Puts focus on the card in its chat, on its first button that can be pressed, once the chat shows and has drawn it. */
export function focusCard(entry: InboxEntry, wait = FIND_MS) {
  const started = performance.now()
  const look = () => {
    const cards = [...document.querySelectorAll<HTMLElement>(cardSelector(entry))].filter(
      (card) => !card.closest('[data-inbox]') && (entry.kind !== 'wait' || card.textContent?.includes(entry.wait.text)),
    )
    const card = cards[0]
    const target = card?.querySelector<HTMLElement>('button:not([disabled])') ?? card
    target?.focus()
    // Not until its chat is back in view: nothing hidden takes focus.
    if (target && document.activeElement === target) target.scrollIntoView?.({ block: 'nearest' })
    else if (performance.now() - started < wait) setTimeout(look, FRAME_MS)
  }
  setTimeout(look, FRAME_MS)
}

/**
 * What the Inbox lists: every card that blocks an agent, from every space and Home, grouped by space and oldest first; then each space that finished something the user hasn't seen, newest first, answered in place; then
 * extensions' downloads. Each card is the same one the chat shows, so an answer here or there sends one respond and
 * both go. Over them, the sphere: each space as a dot, from the same cards and replies as the rows. Between the two, the
 * box to start something new in any space (inbox-compose.tsx).
 * Memoized: the window draws every frame while a reply streams, and its chats (main.tsx's, quiet.ts) stay the same then.
 */
export const InboxList = memo(function InboxList({ extensions, suggest = false, ...compose }: InboxListProps) {
  const { chats, connected, send, select } = compose
  const entries = inboxEntries(chats)
  const cards = setupCards(extensions)
  const [folded, setFolded] = useState<Folded[]>([])
  // The row opened to its card: undefined until the user picks one (then a lone card shows open), null for none.
  const [opened, setOpened] = useState<string | null>()
  const keptSpace = opened ? chats.find((c) => replyKey(c.id) === opened)?.id : undefined
  const unread = useReplies(chats, undefined, keptSpace)
  const { asking, askedAt } = useAsked(chats)
  // A space asked from here is one row until its answer is in, unless the user has an earlier answer's open. One that
  // needs them has its card instead.
  const works = (space: ChatView) => asking.has(space.id) && !(space.id === keptSpace && unread.includes(space))
  const replies = unread.filter((r) => !works(r))
  const answers: Reply[] = [
    ...replies.map((space) => ({ space, at: askedAt(space.id) ?? space.doneAt! })),
    ...chats.filter((c) => works(c) && !entries.some((e) => e.space.id === c.id)).map((space) => ({ space, asking: asking.get(space.id)!, at: asking.get(space.id)!.at })),
  ]
  // What a reply sent from here says as its row goes, by its key; one cleared any other way just goes.
  const sentWords = useRef(new Map<string, string>())
  const listed: Listed[] = [
    ...entries.map((entry) => ({ key: entry.key, entry })),
    ...answers.map((reply) => ({ key: replyKey(reply.space.id), reply })),
    ...cards.map((card) => ({ key: setupKey(card), card })),
  ]
  const before = useRef(listed)
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>())
  const keys = listed.map((l) => l.key + (l.card?.setup.status ?? '')).join('\n')
  useEffect(() => {
    const gone = before.current.filter((b) => !listed.some((l) => l.key === b.key))
    before.current = listed
    if (!gone.length) return
    const lines = gone.flatMap((g): Folded[] => {
      const words = g.card ? goneWords(g.card, extensions) : g.entry ? answeredWords(g.entry, chats) : g.reply?.asking ? stoppedWords(g.reply, chats) : sentWords.current.get(g.key)
      sentWords.current.delete(g.key)
      return words ? [{ ...g, words }] : []
    })
    // One line for each: a card can come back and go again before its last line left.
    setFolded((list) => [...list.filter((f) => !lines.some((l) => l.key === f.key)), ...lines])
    const timer = setTimeout(() => {
      timers.current.delete(timer)
      setFolded((list) => list.filter((f) => !lines.includes(f)))
    }, FOLDED_MS)
    timers.current.add(timer)
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- by what's listed: the arrays are new on every message
  }, [keys])
  useEffect(() => {
    const pending = timers.current
    return () => pending.forEach(clearTimeout)
  }, [])
  // An answered card keeps its place as one line until it leaves.
  const words = new Map(folded.map((f) => [f.key, f.words]))
  const left = folded.filter((f) => !listed.some((l) => l.key === f.key))
  const waiting = [...entries, ...left.flatMap((f) => f.entry ?? [])].sort((a, b) => a.since - b.since)
  const groups = inboxGroups(waiting)
  const setups = [...cards, ...left.flatMap((f) => f.card ?? [])]
  const replyRows = [...answers, ...left.flatMap((f) => f.reply ?? [])].sort((a, b) => b.at.localeCompare(a.at))
  const shownRows = [...groups.flatMap((g) => g.entries.map((e) => e.key)), ...replyRows.map((r) => replyKey(r.space.id)), ...setups.map(setupKey)].join('\n')
  const spaces = sphereSpaces(chats, entries, replies)
  const sphere = useSphereOut()
  const empty = groups.length + replyRows.length + setups.length === 0
  const unused = groups.length + replyRows.length === 0 ? unusedFirstSpace(chats) : undefined
  // The box holds unsent words. Read as it is now: what comes in is what draws the list, never a keystroke.
  const writing = !!draftOf(INBOX_TARGET).trim()
  // A lone card shows open until the user closes it; otherwise rows start closed. A reply never takes that from the one
  // card an agent waits on, nor an extension's from either.
  const first = entries.length ? entries : replies.length ? replies.map((r) => ({ key: replyKey(r.id) })) : cards.map((c) => ({ key: setupKey(c) }))
  const lone = useLone(first.length === 1 ? first[0]!.key : undefined, listed, (key) => !entries.length && (writing || readsElsewhere(key)))
  const openKey = opened === undefined ? lone : opened
  // What was asked from here is answered: it opens, if that takes nothing from the user.
  const [asked, setAsked] = useState(asking)
  // Opened by no press of theirs, so what they see stays where it is.
  const [itself, setItself] = useState<string>()
  if (asked !== asking) {
    setAsked(asking)
    const answered = replies.find((r) => asked.has(r.id) && !asking.has(r.id))
    if (answered && !openKey && !writing && !readsElsewhere(replyKey(answered.id))) {
      setOpened(replyKey(answered.id))
      setItself(replyKey(answered.id))
    }
  }
  // The sphere gives its room to the first row, and takes it back after the last, but not while the user writes under it.
  const [roomy, setRoomy] = useState(empty)
  if (roomy !== empty && !writing) setRoomy(empty)
  const rowAt = (key?: string) => [...(rows.current?.querySelectorAll<HTMLElement>('[data-inbox-entry]') ?? [])].find((r) => r.dataset.inboxEntry === key)
  const row = (key: string) => ({
    open: openKey === key,
    still: opened === undefined || itself === key,
    toggle: () => {
      setOpened(openKey === key ? null : key)
      setItself(undefined)
    },
    connected,
    send,
  })
  // Drawn in the Inbox, an extension's card has been seen: its mark on the Inbox's row goes. By which ones are unseen, so
  // it's said once, not on each draw until the core has answered, and again after a lost connection.
  const unseen = connected ? cards.filter((c) => c.setupNotice.unseen || c.setupNotice.ask).map((c) => c.id).join('\n') : ''
  const seen = useCallback(
    (group: HTMLElement | null) => {
      if (group && unseen) for (const extensionId of unseen.split('\n')) send({ type: 'extension.setup.seen', extensionId })
    },
    [unseen, send],
  )
  const goTo = (entry: InboxEntry) => {
    select(openTarget(entry).id)
    focusCard(entry)
  }
  // Leaving, nothing stays pointed at.
  const shown = useCallback((el: HTMLElement | null) => {
    if (el) takeFocus()
    return () => light()
  }, [])
  const rows = useRef<HTMLDivElement>(null)
  // The user is done with a reply: its row goes. Sent, the next one down opens with its box ready (from the last, the
  // first); otherwise focus goes to that row, so ↑↓ and Enter go on from there.
  const clear = (space: ChatView) => {
    clearReply(space, send)
    // Asked again since, it still works on that.
    if (!asking.has(space.id)) forgetAsked(space.id)
  }
  const finish = (space: ChatView, text?: string) => {
    const at = replies.findIndex((r) => r.id === space.id)
    const others = replies.filter((r) => r.id !== space.id)
    const next = others[at] ?? others[0]
    const nextKey = next && replyKey(next.id)
    if (text !== undefined) sentWords.current.set(replyKey(space.id), connected && isOnline() ? 'Sent' : 'Sends when you’re back online')
    flushSync(() => {
      clear(space)
      if (text !== undefined) send(answerTo(space, text))
      setOpened(text !== undefined && nextKey ? nextKey : null)
    })
    const row = rowAt(nextKey) ?? rows.current?.querySelector<HTMLElement>('[data-inbox-entry]')
    if (!row) return void focusInbox()
    row.querySelector<HTMLElement>(text !== undefined && nextKey ? '[data-reply-box]' : '[data-inbox-row]')?.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
  }
  const openChat = (space: ChatView) => {
    clear(space)
    select(space.id)
  }
  // A dot opens its space's row (the card waiting longest, else its reply) and goes to it; with none, its chat.
  const pick = (id: string) => {
    const key = entries.find((e) => e.space.id === id)?.key ?? (answers.some((a) => a.space.id === id) ? replyKey(id) : undefined)
    if (!key) return select(id)
    flushSync(() => setOpened(key))
    const row = rowAt(key)
    row?.querySelector<HTMLElement>('[data-inbox-row]')?.focus({ preventScroll: true })
    row?.scrollIntoView?.({ block: 'nearest' })
  }
  // Said only while there's something it sets apart from: cards that wait on the user above, replies that don't below.
  const both = groups.length > 0 && replyRows.length > 0
  return (
    <InboxCompose {...compose}>
      {(box, ask) => (
        <div
          ref={shown}
          tabIndex={-1}
          // Its bottom padding is the rows' own: a reply's box pinned there would leave the answer showing under it. relative
          // holds in the rows' sr-only words: outside it they'd make the whole view scroll, its header out of sight.
          className="relative flex min-h-0 flex-1 flex-col overflow-y-auto px-24 pt-16 outline-none [scrollbar-gutter:stable_both-edges]"
          data-inbox
          data-pane-x=""
          {...LIGHTS_DOTS}
        >
          {!sphere.out && <InboxFace spaces={spaces} size={roomy ? 'large' : 'small'} onPick={pick} giveUp={sphere.giveUp} />}
          {/* The sphere in words, there with or without it. Not a live region: InboxAnnouncer says what's new. */}
          <p className={`shrink-0 pb-16 text-center text-sm text-pretty text-muted ${sphere.out ? '' : 'pt-4'}`} data-inbox-line-of-spaces>
            {sphereLine(spaces)}
          </p>
          {box}
          <HeldPlace rows={shownRows} />
          {unused && <InboxWelcome space={unused} connected={connected} ask={(text) => ask(unused, text)} extensions={extensions} suggest={suggest} />}
          {empty ? !unused && (
            <p className="pb-16 text-center text-sm text-pretty text-muted" data-inbox-empty>
              {NOTHING_WAITS} {INBOX_FILLS}
            </p>
          ) : (
            <div className="mx-auto flex w-full max-w-column flex-col gap-20 pb-16" ref={rows} onKeyDown={moveBetweenRows} data-inbox-rows>
              {both && <Kicker>Needs you</Kicker>}
              {groups.map((group) => (
                <Group key={group.space.id} name={group.space.name}>
                  {group.entries.map((entry) =>
                    words.has(entry.key) ? (
                      <FoldedRow key={entry.key} id={entry.key} words={words.get(entry.key)!} from={fromInSpace(entry)} />
                    ) : (
                      <InboxRow key={entry.key} entry={entry} goTo={() => goTo(entry)} {...row(entry.key)} />
                    ),
                  )}
                </Group>
              ))}
              {replyRows.length > 0 && (
                <Group name="Replies" quiet>
                  {replyRows.map((reply) => {
                    const { space } = reply
                    const key = replyKey(space.id)
                    return answers.includes(reply) ? (
                      <ReplyRow
                        key={key}
                        space={space}
                        asking={reply.asking}
                        {...row(key)}
                        typing={() => setOpened(key)}
                        goTo={() => (reply.asking ? select(space.id) : openChat(space))}
                        done={() => finish(space)}
                        reply={(text) => finish(space, text)}
                      />
                    ) : (
                      <FoldedRow key={key} id={key} words={words.get(key)!} from={space.name} />
                    )
                  })}
                </Group>
              )}
              {setups.length > 0 && (
                <Group name="Extensions" quiet ref={seen}>
                  {setups.map((card) => {
                    const key = setupKey(card)
                    return cards.includes(card) ? (
                      <SetupRow key={key} card={card} {...row(key)} />
                    ) : (
                      <FoldedRow key={key} id={key} words={words.get(key)!} from={card.name} />
                    )
                  })}
                </Group>
              )}
            </div>
          )}
        </div>
      )}
    </InboxCompose>
  )
})

/**
 * The key of the lone card that shows open by itself, among all that's listed. Decided as it becomes the only one: it
 * stays closed if the user was busy with something else then, and one that opened isn't closed by another joining it.
 */
function useLone(lone: string | undefined, listed: Listed[], busy: (lone: string) => boolean) {
  const [auto, setAuto] = useState({ key: lone, open: true })
  const open = auto.open && listed.some((l) => l.key === auto.key)
  if (lone && lone !== auto.key && !open) setAuto({ key: lone, open: !busy(lone) })
  return open ? auto.key : null
}

/** The heading over the spaces' own, only for the cards that wait on the user. */
const Kicker = ({ children }: { children: ReactNode }) => <p className="-mb-12 px-8 text-sm font-semibold text-muted">{children}</p>

type GroupProps = { name: string; quiet?: boolean; ref?: Ref<HTMLElement>; children: ReactNode }

/** Rows under their space's name, in the user's own case and not a mono capital kicker. quiet: replies and extensions', which nobody waits on. */
const Group = ({ name, quiet, ref, children }: GroupProps) => (
  <section ref={ref} aria-label={name} className="flex min-w-0 flex-col gap-4" data-inbox-group={quiet && name}>
    <h3 className={`wrap-break-word px-8 text-pretty text-sm font-semibold ${quiet ? 'text-muted' : 'text-text'}`} data-inbox-space={quiet ? undefined : ''}>
      {name}
    </h3>
    <ul className="flex flex-col gap-2">{children}</ul>
  </section>
)

/** What was asked from here and went without an answer to read: the user stopped it. */
const stoppedWords = ({ space }: Reply, chats: ChatView[]) => {
  const now = chats.find((c) => c.id === space.id)
  return now?.status === 'idle' && now.lastTurn?.stopped ? 'Stopped' : undefined
}

/** A card once it's answered: one line, until it leaves. */
const FoldedRow = ({ id, words, from }: { id: string; words: string; from?: string }) => (
  <m.li
    initial={{ opacity: 0 }}
    animate={{ opacity: 1 }}
    className="flex min-h-32 min-w-0 items-center gap-8 px-8 py-6 text-sm text-muted"
    role="status"
    data-inbox-folded={id}
  >
    <strong className="shrink-0 font-semibold text-text">{words}</strong>
    {from && <span className="min-w-0 truncate">{from}</span>}
  </m.li>
)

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
 * ↑↓ move between the rows (moveBetweenRows). The first row takes focus as the Inbox shows (takeFocus).
 */
function InboxRow({ entry, open, toggle, goTo, connected, send }: RowProps) {
  const { head, line } = rowWords(entry)
  // The agent's last words above the card, unless the row's line already is them.
  const last = lastLine(entry.chat)
  const context = last !== line ? last : undefined
  return (
    <InboxRowFrame
      id={entry.key}
      space={entry.space.id}
      head={head}
      line={line}
      open={open}
      toggle={toggle}
      end={
        <>
          {/* Read aloud as "Plan ready, Plan handed in. Waiting now": one pause, never ". ," after a full stop. */}
          <span className="sr-only">{line && /[.!?…]$/.test(line) ? ' Waiting ' : ', waiting '}</span>
          <LiveTime className="shrink-0 text-xs text-faint" since={entry.since} words={waitedShort} data-waited />
        </>
      }
    >
      {context && <p className={MUTED_WRAP}>{context}</p>}
      <InboxCard entry={entry} connected={connected} send={send} />
      <div>
        {/* Its words, not its unseen edge, line up with the card's. */}
        <Button size="small" variant="ghost" className="-ml-8" onClick={goTo}>
          Open chat
        </Button>
      </div>
    </InboxRowFrame>
  )
}

/**
 * Focus as the Inbox shows, unless a dialog open over it has it. The user came to it: its first row, so ↓ and Enter work
 * at once. The window opened on it: its message box, so they can just type (never by touch: composer-focus.ts).
 */
const takeFocus = () => {
  if (landedOnInbox()) wantComposerFocus(INBOX_TARGET)
  else if (!coveredByDialog()) focusInbox()
}

/** ↑↓ (Home, End) move focus between the Inbox's rows, from a row, and ↑ from the first to the message box over them; inside a card the keys stay the card's. */
function moveBetweenRows(e: KeyboardEvent<HTMLElement>) {
  const at = e.target as HTMLElement
  if (!at.hasAttribute('data-inbox-row') || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
  const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-inbox-row]')]
  const i = rows.indexOf(at)
  const to = e.key === 'ArrowDown' ? i + 1 : e.key === 'ArrowUp' ? i - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1 : undefined
  if (to === undefined) return
  e.preventDefault()
  if (to < 0) return void focusIn('textarea')
  rows[Math.min(rows.length - 1, to)]?.focus()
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
