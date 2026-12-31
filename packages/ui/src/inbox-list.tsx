import { memo, useCallback, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from 'react'
import { flushSync } from 'react-dom'
import { AnimatePresence, m, useIsPresent } from 'motion/react'
import { type ClientMessage, type ExtensionInfo } from '@kothar/core/shared'
import { Button, Hint } from './controls.tsx'
import { askWords } from './chat/waiting-card.ts'
import { PermissionPrompt } from './chat/permission.tsx'
import { QuestionCard } from './chat/question.tsx'
import { Waits } from './chat/above-composer.tsx'
import { fresh, outbox } from './chat/outbox.ts'
import { coveredByDialog, wantComposerFocus } from './composer-focus.ts'
import { draftOf, useDraftOffers } from './drafts.ts'
import { clearReply, INBOX_TARGET, inboxEntries, useReplies, type InboxEntry } from './inbox.ts'
import { answeredWords, fromInSpace, inboxGroups, lastLine, openTarget, rowAgo, sphereLine, sphereSpaces, whereFrom } from './inbox-cards.ts'
import { InboxFace, LIGHTS_DOTS, light, useSphereOut } from './inbox-face.tsx'
import { focusIn, InboxCompose, startsInReply, useWritesTo, type InboxComposeProps } from './inbox-compose.tsx'
import { asked as noteAsked, askedTaken, forgetAsked, useAsked, type Asking } from './inbox-asked.ts'
import { answerTo, replyKey, ReplyRow } from './inbox-reply.tsx'
import { HeldPlace, holdPlace, inMessageBox, readsElsewhere } from './inbox-place.ts'
import { focusInbox, landedOnInbox } from './inbox-shown.ts'
import { LiveTime } from './live-time.tsx'
import type { ChatView } from './state.ts'
import { MUTED_WRAP } from './shared-classes.ts'
import { goneWords, SetupRow, setupKey } from './inbox-extensions.tsx'
import { InboxRowFrame, LEAVES, type Folded } from './inbox-row.tsx'
import { typesByTouch } from './layout.ts'
import { FIRST_LINE, InboxWelcome, unusedFirstSpace } from './inbox-welcome.tsx'
import { setupCards, type SetupCard } from './setup-notice.tsx'

// How long an answered card stays as one folded line before it leaves.
export const FOLDED_MS = 1_600
// How long Open keeps looking for the card while its chat draws.
const FIND_MS = 1_500
const FRAME_MS = 16

type InboxListProps = InboxComposeProps & {
  // Kothar's extensions, for those with something to download.
  extensions: ExtensionInfo[]
  /** Leaves the Inbox for this chat. */
  select: (chatId: string) => void
}

/** A space's row under Replies: what it was asked from here and works on, or its answer. at: its place, newest first. */
type Reply = { space: ChatView; asking?: Asking; at: string }
/** What the Inbox lists: a card an agent waits on, a space's reply, or an extension's card. */
type Listed = { key: string; entry?: InboxEntry; reply?: Reply; card?: SetupCard }
/** One that went while the Inbox showed, and what it says until it leaves. */
type Leaving = Listed & { words: string; n: number }

/**
 * What a card asks, as its Inbox row's one line after the space's name: "Approve: run npm run deploy", "Asks: Which
 * style?", "Plan ready: Tidy the shed". From a subagent, its name comes first. The line never repeats the space, nor,
 * open, what the card under it says in full; a wait's card is only its buttons.
 */
function rowLine(entry: InboxEntry, open: boolean): ReactNode {
  const who = fromInSpace(entry)
  if (open && entry.kind !== 'wait') return who
  const asks = asksFor(entry)
  if (!who) return asks
  return typeof asks === 'string' ? `${who} · ${asks}` : <>{who} · {asks}</>
}
function asksFor(entry: InboxEntry): ReactNode {
  if (entry.kind === 'permission') {
    const { what, code, where } = askWords(entry.permission, entry.chat)
    // Asked in Kothar's own words ("Make a space?"), it's the question itself.
    if (entry.permission.buttons) return what
    return (
      <>
        Approve: {what[0]!.toLowerCase() + what.slice(1)}
        {code && <> <code className="font-mono">{code}</code></>}
        {where && where !== `in ${entry.chat.name}` && ` ${where}`}
      </>
    )
  }
  if (entry.kind === 'question') {
    const [first, ...more] = entry.question.questions
    return first?.question ? `Asks: ${first.question}${more.length ? ` (+${more.length} more)` : ''}` : 'Asks a question'
  }
  const { extension, text } = entry.wait
  // What it waits on, as the extension's latest card in the chat names it ("Plan: Tidy the shed").
  const card = entry.chat.items.findLast((i) => i.kind === 'note' && !!i.view && i.extension === extension)
  const about = card?.kind === 'note' && card.text.replace(`${text.split(' ')[0]}: `, '')
  return about ? `${text}: ${about}` : text
}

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
 * What the Inbox lists: every card that blocks an agent, from every space, one row each, a space's together and the
 * longest waiting first; then each space that finished something the user hasn't seen, newest first, answered in place;
 * then extensions' downloads. Each card is the same one the chat shows, so an answer here or there sends one respond and
 * both go. Over them, the sphere: each space as a dot, from the same cards and replies as the rows. Between the two, the
 * box to start something new in any space (inbox-compose.tsx).
 * Memoized: the window draws every frame while a reply streams, and its chats (main.tsx's, quiet.ts) stay the same then.
 */
export const InboxList = memo(function InboxList({ extensions, ...compose }: InboxListProps) {
  const { chats, loaded, connected, send, select } = compose
  const entries = inboxEntries(chats)
  const cards = setupCards(extensions)
  const [folded, setFolded] = useState<Leaving[]>([])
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
  const listed: Listed[] = [
    ...entries.map((entry) => ({ key: entry.key, entry })),
    ...answers.map((reply) => ({ key: replyKey(reply.space.id), reply })),
    ...cards.map((card) => ({ key: setupKey(card), card })),
  ]
  // The waits the user pressed a button of here: nothing else tells how one ended.
  const [pressed] = useState(() => new Set<string>())
  const answer = (key: string) => (message: ClientMessage) => {
    if (message.type === 'extension.wait.answer') pressed.add(key)
    send(message)
  }
  // Folded in the same draw as it went, so its row never leaves the page between the two.
  const keys = listed.map((l) => l.key + (l.card?.setup.status ?? l.reply?.asking?.state ?? '')).join('\n')
  const [before, setBefore] = useState({ keys, listed, n: 0 })
  if (before.keys !== keys) {
    const n = before.n + 1
    setBefore({ keys, listed, n })
    const lines = before.listed.flatMap((g): Leaving[] => {
      if (listed.some((l) => l.key === g.key)) return []
      const words = g.card ? goneWords(g.card, extensions) : g.entry ? answeredWords(g.entry, chats, pressed.has(g.key)) : g.reply?.asking && askedWords(g.reply, chats)
      pressed.delete(g.key)
      return words ? [{ ...g, words, n }] : []
    })
    // One line for each: a card can come back and go again before its last line left.
    if (lines.length) setFolded((list) => [...list.filter((f) => !lines.some((l) => l.key === f.key)), ...lines])
  }
  // An answered card keeps its place as one line until it leaves.
  const foldOf = (key: string): Folded | undefined => {
    const f = folded.find((f) => f.key === key)
    return f && { words: f.words, n: f.n, linger: FOLDED_MS, gone: () => setFolded((list) => list.filter((l) => l !== f)) }
  }
  const left = folded.filter((f) => !listed.some((l) => l.key === f.key))
  // A space's cards stand together, the one waiting longest first.
  const waiting = inboxGroups([...entries, ...left.flatMap((f) => f.entry ?? [])].sort((a, b) => a.since - b.since)).flatMap((g) => g.entries)
  const setups = [...cards, ...left.flatMap((f) => f.card ?? [])]
  const replyRows = [...answers, ...left.flatMap((f) => f.reply ?? [])].sort((a, b) => b.at.localeCompare(a.at))
  const shownRows = [...waiting.map((e) => e.key), ...replyRows.map((r) => replyKey(r.space.id)), ...setups.map(setupKey)].join('\n')
  const spaces = sphereSpaces(chats, entries, replies)
  const sphere = useSphereOut()
  const empty = waiting.length + replyRows.length + setups.length === 0
  const unused = waiting.length + replyRows.length === 0 ? unusedFirstSpace(chats) : undefined
  // The box holds unsent words. Read as it is now: what comes in is what draws the list, never a keystroke.
  const writing = !!draftOf(INBOX_TARGET).trim()
  // A lone card shows open until the user closes it; otherwise rows start closed. A reply never takes that from the one
  // card an agent waits on, nor an extension's from either.
  const first = entries.length ? entries : replies.length ? replies.map((r) => ({ key: replyKey(r.id) })) : cards.map((c) => ({ key: setupKey(c) }))
  // Nor does an answer open by itself under the cursor in the message box while that writes to another space: what's typed
  // next, meant for the answer, would go there. One with the user's own words in it does: they came back to it, refused.
  const to = useWritesTo(chats).space?.id
  const misleads = (key: string) => inMessageBox() && replies.some((r) => r.id !== to && replyKey(r.id) === key && !draftOf(r.id).trim())
  const lone = useLone(first.length === 1 ? first[0]!.key : undefined, listed, (key) => !entries.length && (writing || readsElsewhere(key) || misleads(key)))
  const openKey = opened === undefined ? lone : listed.some((l) => l.key === opened) ? opened : null
  // The answer that's open, from the space the message box writes to, has no box of its own under it: that one is it. Its
  // own holds the chat's draft, so with one it stays, and once there it isn't taken away while the row is open, unless the
  // user turns the message box to that space, with nothing here and the cursor elsewhere.
  const openReply = replies.find((r) => replyKey(r.id) === openKey)
  const offers = useDraftOffers(openReply?.id ?? '')
  const [boxed, setBoxed] = useState<{ id?: string; to?: string; offers?: number; own: boolean }>({ own: false })
  if (boxed.id !== openReply?.id || boxed.to !== to || boxed.offers !== offers) {
    const holds = !!openReply && (!!draftOf(openReply.id).trim() || (boxed.id === openReply.id && boxed.own && !!document.activeElement?.closest('[data-reply-box]')))
    setBoxed({ id: openReply?.id, to, offers, own: openReply?.id !== to || holds })
  }
  const answered = openReply && !boxed.own ? openReply : undefined
  // What was asked from here is answered: it opens, if that takes nothing from the user.
  const [asked, setAsked] = useState(asking)
  // Opened by no press of theirs, so what they see stays where it is.
  const [itself, setItself] = useState<string>()
  if (asked !== asking) {
    setAsked(asking)
    const done = replies.find((r) => asked.has(r.id) && !asking.has(r.id))
    if (done && !openKey && !writing && !readsElsewhere(replyKey(done.id)) && !misleads(replyKey(done.id))) {
      setOpened(replyKey(done.id))
      setItself(replyKey(done.id))
    }
  }
  // The one card that comes to need them opens too, and an answer that opened by itself gives way to it. Not one they
  // opened, write to or are at; nor a card that was already there and is now the only one: they've seen it.
  const needing = entries.map((e) => e.key)
  const [needed, setNeeded] = useState(needing)
  if (needed.join('\n') !== needing.join('\n')) {
    setNeeded(needing)
    const [key] = needing
    const theirs = !!openKey && ((opened !== undefined && itself !== openKey) || (!!openReply && (!!draftOf(openReply.id).trim() || (!!answered && writing))))
    if (key && needing.length === 1 && !needed.includes(key) && key !== openKey && !theirs && !readsElsewhere(key)) {
      setOpened(key)
      setItself(key)
    }
  }
  // The sphere gives its room to the first row, and takes it back after the last, but not while the user writes under it.
  const [roomy, setRoomy] = useState(empty)
  if (roomy !== empty && !writing) setRoomy(empty)
  const rowAt = (key?: string) => [...(rows.current?.querySelectorAll<HTMLElement>('[data-inbox-entry]') ?? [])].find((r) => r.dataset.inboxEntry === key)
  const row = (key: string) => ({
    open: openKey === key,
    folded: listed.some((l) => l.key === key) ? undefined : foldOf(key),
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
    // Not before the spaces are in: which box the cursor starts in goes by their replies.
    if (el && loaded) takeFocus()
    return () => light()
  }, [loaded])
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
    // Its row stays until Kothar has the message: refused, it's a reply to answer again; offline, it says it waits.
    const id = fresh()
    flushSync(() => {
      if (text === undefined) clear(space)
      else {
        noteAsked(space, id, text, 'here')
        send({ ...answerTo(space, text), id })
      }
      setOpened(text !== undefined && nextKey ? nextKey : null)
    })
    // An older core never says it has it.
    if (text !== undefined && !outbox.all().some((h) => h.id === id)) flushSync(() => askedTaken(id, chats, send))
    const row = rowAt(nextKey) ?? [...(rows.current?.querySelectorAll<HTMLElement>('[data-inbox-entry]') ?? [])].find((r) => r.dataset.inboxEntry !== replyKey(space.id))
    if (!row) return void focusInbox(true)
    // One without a box of its own is answered in the message box.
    const box = text !== undefined && !!nextKey && (row.querySelector<HTMLElement>('[data-reply-box]') ?? document.querySelector<HTMLElement>('[data-answers] textarea'))
    ;(box || row.querySelector<HTMLElement>('[data-inbox-row]'))?.focus({ preventScroll: true })
    row.scrollIntoView?.({ block: 'nearest' })
    // It stays in view as the one that's done with folds away over it.
    holdPlace(row)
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
  const answersThere = answered && {
    typing: () => setOpened(replyKey(answered.id)),
    // Its row stays, and says what's happening to it.
    sent: ({ id }: ChatView) => {
      setOpened(null)
      if (id === answered.id) setItself(undefined)
    },
  }
  return (
    <InboxCompose {...compose} answers={answersThere}>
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
          <p className={`shrink-0 pb-16 text-center text-pretty ${unused ? 'text-body font-semibold' : 'text-sm text-muted'} ${sphere.out ? '' : 'pt-4'}`} data-inbox-line-of-spaces>
            {unused ? FIRST_LINE : sphereLine(spaces)}
          </p>
          {box}
          <HeldPlace rows={shownRows} opens={openKey && openKey === itself ? itself : undefined} />
          {unused && <InboxWelcome connected={connected} ask={(text) => ask(unused, text)} />}
          <div className="mx-auto w-full max-w-column" ref={rows} onKeyDown={moveBetweenRows} data-inbox-rows={empty ? undefined : ''}>
            {/* With only answered ones left, on their way out, nothing here needs the user. */}
            <Group name="Needs you" headed={entries.length > 0}>
              {waiting.map((entry) => (
                <InboxRow key={entry.key} entry={entry} goTo={() => goTo(entry)} {...row(entry.key)} send={answer(entry.key)} />
              ))}
            </Group>
            <Group name="Replies">
              {replyRows.map((reply) => {
                const { space } = reply
                const key = replyKey(space.id)
                return (
                  <ReplyRow
                    key={key}
                    space={space}
                    asking={reply.asking}
                    boxed={space !== answered}
                    {...row(key)}
                    typing={() => setOpened(key)}
                    goTo={() => (reply.asking ? select(space.id) : openChat(space))}
                    done={() => finish(space)}
                    reply={(text) => finish(space, text)}
                  />
                )
              })}
            </Group>
            <Group name="Extensions" ref={setups.length ? seen : undefined}>
              {setups.map((card) => (
                <SetupRow key={setupKey(card)} card={card} {...row(setupKey(card))} />
              ))}
            </Group>
          </div>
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

type GroupProps = { name: string; headed?: boolean; ref?: Ref<HTMLElement>; children: ReactNode[] }

/**
 * Rows of one sort under a quiet heading, always there with them: one that came and went would move what's under it. What
 * leaves folds shut, its room with it, and what's below follows.
 */
const Group = ({ name, headed = true, ref, children }: GroupProps) => {
  const some = children.length > 0
  return (
    <section ref={ref} aria-label={headed && some ? name : undefined} data-inbox-group={some ? name : undefined}>
      <AnimatePresence initial={false}>
        {headed && some && (
          <Leaves key="heading">
            <h3 className="px-8 pb-4 text-sm font-semibold text-muted">{name}</h3>
          </Leaves>
        )}
      </AnimatePresence>
      <ul>
        <AnimatePresence initial={false}>{children}</AnimatePresence>
      </ul>
      <AnimatePresence initial={false}>
        {some && (
          <Leaves key="room">
            <div className="h-20" />
          </Leaves>
        )}
      </AnimatePresence>
    </section>
  )
}
const Leaves = ({ children }: { children: ReactNode }) => (
  <m.div {...LEAVES} inert={!useIsPresent()}>
    {children}
  </m.div>
)

/** What was asked from here and went without an answer to read: a reply Kothar has now, or one the user stopped. */
const askedWords = ({ space, asking }: Reply, chats: ChatView[]) => {
  const now = chats.find((c) => c.id === space.id && !c.archived)
  if (now && asking?.state === 'sending') return 'Sent'
  return now?.status === 'idle' && now.lastTurn?.stopped ? 'Stopped' : undefined
}

type RowProps = {
  entry: InboxEntry
  open: boolean
  folded?: Folded
  toggle: () => void
  goTo: () => void
  connected: boolean
  send: (m: ClientMessage) => void
}

/**
 * One card as one short row (PATTERNS.md → Inbox rows): its space, one line of what it asks, and how long it has
 * waited. Enter or a click opens it to the card itself, with the agent's last words above it and Open chat under it;
 * ↑↓ move between the rows (moveBetweenRows). The first row takes focus as the Inbox shows (takeFocus).
 */
function InboxRow({ entry, open, folded, toggle, goTo, connected, send }: RowProps) {
  const line = rowLine(entry, open)
  // The agent's last words above the card.
  const context = lastLine(entry.chat)
  const only = onlyButton(entry)
  return (
    <InboxRowFrame
      id={entry.key}
      space={entry.space.id}
      head={folded ? whereFrom(entry) : entry.space.name}
      folded={folded}
      line={line}
      open={open}
      toggle={toggle}
      end={
        <>
          {/* Read aloud as "Plan ready, Plan handed in. Waiting, just now": one pause, never ". ," after a full stop. */}
          <span className="sr-only">{typeof line === 'string' && /[.!?…]$/.test(line) ? ' Waiting, ' : ', waiting, '}</span>
          <LiveTime className="shrink-0 text-xs text-faint" since={entry.since} words={rowAgo} data-waited />
        </>
      }
    >
      {context && <p className={MUTED_WRAP}>{context}</p>}
      {only ? (
        // As under a reply: Open chat, and what the user came to do at the end.
        <div className="flex flex-wrap items-center gap-8">
          <Button variant="ghost" className="mr-auto -ml-12" onClick={goTo}>
            Open chat
          </Button>
          <Hint text={only.button.hint}>
            <Button variant="primary" disabled={!connected} onClick={() => send({ type: 'extension.wait.answer', chatId: entry.chat.id, extension: only.extension, button: only.button.id })}>
              {only.button.label}
            </Button>
          </Hint>
        </div>
      ) : (
        <>
          <InboxCard entry={entry} connected={connected} send={send} />
          <div>
            {/* Its words, not its unseen edge, line up with the card's. */}
            <Button size="small" variant="ghost" className="-ml-8" onClick={goTo}>
              Open chat
            </Button>
          </div>
        </>
      )}
    </InboxRowFrame>
  )
}

/**
 * Focus as the Inbox shows, unless a dialog open over it has it. The user came to it: its first row, so ↓ and Enter work
 * at once. The window opened on it: its message box, so they can just type (never by touch: composer-focus.ts). Either way,
 * with another space's reply open, that reply's own box (startsInReply). Already in the message box, they stay there.
 */
const takeFocus = () => {
  if (inMessageBox()) return
  if (landedOnInbox() || (!typesByTouch() && startsInReply())) wantComposerFocus(INBOX_TARGET)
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

/**
 * A wait's one button, when it has just that (Plan's Show plan): the row says what waits, so a card would be an empty bar
 * around it. One that asks first or ends the wait on the click keeps its card, which does both.
 */
function onlyButton(entry: InboxEntry) {
  if (entry.kind !== 'wait') return
  const [button, ...more] = entry.wait.buttons
  if (button && !more.length && !button.confirm && !button.closes) return { extension: entry.wait.extension, button }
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
