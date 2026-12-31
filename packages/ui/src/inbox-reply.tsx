import { useCallback, useContext, useMemo, useState, type KeyboardEvent } from 'react'
import type { ClientMessage } from '@kothar/core/shared'
import { ChatImages } from './chat-image.tsx'
import { BOX, BOX_READY, BOX_TEXT, knownCommands, SEND_HINT, SendOrStop } from './chat/composer.tsx'
import { ASSISTANT } from './chat/parts.tsx'
import { replyMessage } from './chat/reply-actions.tsx'
import { Button } from './controls.tsx'
import { draftOf, saveDraft, saveDraftSoon, useDraftOffers } from './drafts.ts'
import type { Asking } from './inbox-asked.ts'
import { replyWords, rowAgo } from './inbox-cards.ts'
import { EngineBlockContext } from './engine-state.tsx'
import { InboxRowFrame, type Folded } from './inbox-row.tsx'
import { useCannotSend } from './inbox-send.ts'
import './inbox.css'
import { typesByTouch } from './layout.ts'
import { LiveTime } from './live-time.tsx'
import { Markdown } from './markdown.tsx'
import { useOnline } from './online.ts'
import { MUTED_WRAP } from './shared-classes.ts'
import type { ChatView } from './state.ts'

/** A space's reply among the Inbox's rows: its key, for opening it, and data-inbox-entry on its row. */
export const replyKey = (spaceId: string) => `reply\u0000${spaceId}`

/** The row's one line: what came back, or how the turn ended without it. */
function lineOfReply({ lastTurn = {} }: ChatView) {
  const said = replyWords(lastTurn.answer ?? '')
  if (lastTurn.error) return `Didn’t finish: ${lastTurn.error}`
  if (lastTurn.stopped) return said ? `Stopped: ${said}` : 'Stopped before it answered'
  return said || 'Finished without a message'
}

// What a row says while its answer isn't in.
const STATES: Record<Asking['state'], string> = { working: 'Working…', queued: 'Waiting its turn', unsent: 'Waiting to send', paused: 'Paused', sending: 'Sending…' }
// Queued behind nothing: the space is idle, and its AI is off, signed out or gone. It goes once that's back.
const FOR_AI = 'Waits for your AI'

/**
 * Whether the row has only the start of the answer: core cut it (last-turn.ts ANSWER_CHARS), so it ends with "…", and then
 * its fence if that was in a code block.
 */
export const wasCut = (answer: string) => answer.length > 600 && /…(?:\n[\x60~]{3,})?$/.test(answer)

type ReplyRowProps = {
  space: ChatView
  /** Asked from the Inbox's message box and not answered yet: the row says that, and then becomes the answer. */
  asking?: Asking
  /** It has a box of its own to answer in: not when the message box over the rows is on this space. */
  boxed: boolean
  open: boolean
  toggle: () => void
  still?: boolean
  folded?: Folded
  /** The user is typing here: the row stays theirs, whatever else comes in. */
  typing: () => void
  goTo: () => void
  done: () => void
  reply: (text: string) => void
  connected: boolean
  send: (m: ClientMessage) => void
}

/**
 * A space that finished something the user hasn't seen, as one Inbox row (PATTERNS.md → Inbox rows): its name, the first
 * words of its answer, and how long ago. It opens in place to what was asked, what came back and a box to answer in.
 * Opening it doesn't mark it read: sending, Open chat and Done do. What was asked from here has the same row from the
 * moment it's sent.
 */
export function ReplyRow({ space: now, asking, boxed, open, toggle, still, folded, typing, goTo, done, reply, connected, send }: ReplyRowProps) {
  // Read in another window, it comes without its last turn; the user still answers that one here.
  const [lastTurn, setLastTurn] = useState(now.lastTurn)
  if (now.lastTurn && now.lastTurn !== lastTurn) setLastTurn(now.lastTurn)
  const space = now.lastTurn ? now : { ...now, lastTurn }
  const { asked, askedBy, answer, stopped, error } = lastTurn ?? {}
  // Refused, its words are back in the draft: the box starts afresh with them.
  const offers = useDraftOffers(space.id)
  const images = useMemo(() => ({ chatId: space.id, connected, send }), [space.id, connected, send])
  const online = useOnline()
  const blockOf = useContext(EngineBlockContext)
  if (asking) {
    const { text, state } = asking
    const forAi = state === 'queued' && online && space.status === 'idle' && !!blockOf(space.run?.engine ?? space.engine)
    return (
      <InboxRowFrame
        id={replyKey(space.id)}
        space={space.id}
        head={space.name}
        line={open ? undefined : text}
        open={open}
        toggle={toggle}
        still={still}
        folded={folded}
        end={
          <>
            <span className="sr-only">, </span>
            <span className={`shrink-0 text-xs text-faint ${state === 'working' ? 'shimmer' : ''}`} data-asking={state}>
              {forAi ? FOR_AI : STATES[state]}
            </span>
          </>
        }
      >
        <AskedWords who="You" text={text} />
        <OpenChat goTo={goTo} />
      </InboxRowFrame>
    )
  }
  const over = error ? `Didn’t finish: ${error}` : stopped ? 'Stopped before it finished.' : answer ? undefined : 'Finished without a message.'
  return (
    <InboxRowFrame
      id={replyKey(space.id)}
      space={space.id}
      head={space.name}
      // Open, the answer itself is right under it.
      line={open ? undefined : lineOfReply(space)}
      open={open}
      toggle={toggle}
      still={still}
      folded={folded}
      end={
        // Started again while it's open, by a subagent or another space: said where the time was, so nothing moves.
        space.status === 'idle' ? (
          <>
            <span className="sr-only">, finished, </span>
            <LiveTime className="shrink-0 text-xs text-faint" since={Date.parse(space.doneAt ?? '')} words={rowAgo} />
          </>
        ) : (
          <span className="shrink-0 text-xs text-faint">Working again</span>
        )
      }
    >
      {asked && <AskedWords who={askedBy ?? 'You'} text={asked} />}
      {answer && (
        <div dir="auto" data-reply-answer>
          <ChatImages.Provider value={images}>
            <Markdown className={ASSISTANT} text={answer} />
          </ChatImages.Provider>
        </div>
      )}
      {over && <p className={MUTED_WRAP}>{over}</p>}
      {boxed ? (
        <ReplyBox key={offers} space={space} connected={connected} typing={typing} goTo={goTo} done={done} reply={reply} />
      ) : (
        <div className="flex flex-wrap items-center gap-8">
          <LeaveButtons space={space} goTo={goTo} done={done} />
        </div>
      )}
    </InboxRowFrame>
  )
}

const AskedWords = ({ who, text }: { who: string; text: string }) => (
  <div className="flex min-w-0 flex-col gap-2" data-reply-asked>
    <span className="text-xs text-faint wrap-break-word">{who} asked</span>
    <p dir="auto" className={`${MUTED_WRAP} whitespace-pre-line`}>
      {text}
    </p>
  </div>
)

/** The way to a chat that's still at work. If the answer takes its place while it has focus, its row has it next. */
function OpenChat({ goTo }: { goTo: () => void }) {
  const handOver = useCallback((button: HTMLElement | null) => {
    const row = button?.closest('[data-inbox-entry]')?.querySelector<HTMLElement>('[data-inbox-row]')
    return () => {
      if (button && button === document.activeElement) row?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <div>
      <Button ref={handOver} size="small" variant="ghost" className="-ml-8" onClick={goTo}>
        Open chat
      </Button>
    </div>
  )
}

const stop = () => {}

/** The two ways to be done with an answer without a word. */
const LeaveButtons = ({ space, goTo, done }: Pick<ReplyRowProps, 'space' | 'goTo' | 'done'>) => (
  <>
    {/* Its words, not its unseen edge, line up with the answer's. */}
    <Button variant="ghost" className="mr-auto -ml-12" onClick={goTo}>
      {wasCut(space.lastTurn?.answer ?? '') ? 'Read the rest in chat' : 'Open chat'}
    </Button>
    <Button variant="ghost" onClick={done}>
      Done
    </Button>
  </>
)

/**
 * Where the user answers the space. What's typed is that chat's own draft (drafts.ts): it's there when the Inbox opens
 * again, in the chat's message box after Open chat, and again if Kothar can't take the message (chat/come-back.ts).
 * Under a long answer the box and its buttons stay pinned to the Inbox's bottom (inbox.css).
 */
function ReplyBox({ space, connected, typing, goTo, done, reply }: Pick<ReplyRowProps, 'space' | 'connected' | 'typing' | 'goTo' | 'done' | 'reply'>) {
  const [text, setText] = useState(() => draftOf(space.id))
  const [note, setNote] = useState<string>()
  const cannot = useCannotSend(connected)
  knownCommands.use(text.startsWith('/'))
  const words = `Reply to ${space.name}`
  const submit = () => {
    if (!text.trim()) return
    // The row and its words stay as they are. Open chat, right under it, takes them to the chat's own box.
    const why = cannot(space, text)
    if (why) return setNote(why)
    saveDraft(space.id, '')
    setText('')
    reply(text)
  }
  return (
    <div className="inbox-reply-bar">
      <div className="inbox-reply-bar-face relative flex min-w-0 flex-col gap-8 pt-4 pb-12">
        {/* The message box over the rows, on one line: this one has nothing to pick. */}
        <div className={`${BOX} ${BOX_READY} flex items-end`} data-reply-frame>
          <textarea
            aria-label={words}
            placeholder={words}
            dir="auto"
            rows={1}
            className={BOX_TEXT}
            value={text}
            onFocus={(e) => {
              typing()
              if (typesByTouch()) overKeyboard(e.currentTarget)
            }}
            onChange={(e) => {
              setText(e.target.value)
              setNote(undefined)
              saveDraftSoon(space.id, e.target.value)
            }}
            onKeyDown={(e) => {
              if (!entersSend(e)) return
              e.preventDefault()
              submit()
            }}
            data-reply-box
          />
          <span className="flex shrink-0 p-6">
            <SendOrStop stopping={false} keepStop={false} status="idle" hint={SEND_HINT} canSend={!!text.trim()} canStop={false} send={submit} stop={stop} />
          </span>
        </div>
        <p role="status" className={note ? `px-12 ${MUTED_WRAP}` : 'sr-only'} data-reply-note>
          {note}
        </p>
        <div className="flex flex-wrap items-center gap-8">
          <LeaveButtons space={space} goTo={goTo} done={done} />
        </div>
      </div>
    </div>
  )
}

/**
 * A touch keyboard takes half the screen, and with the Inbox's own box over the rows, what's left could be all boxes and
 * none of the answer. So the row goes to the top once the keyboard is up. One already scrolled past its name stays put:
 * that's the part they're answering.
 */
function overKeyboard(box: HTMLElement) {
  const raise = () => {
    const row = box.closest('[data-inbox-entry]')
    const list = box.closest('[data-inbox]')
    if (row && list && box === document.activeElement && row.getBoundingClientRect().top > list.getBoundingClientRect().top) row.scrollIntoView({ block: 'start' })
  }
  if (document.documentElement.hasAttribute('data-keyboard')) raise()
  else window.visualViewport?.addEventListener('resize', raise, { once: true })
}

/** As in a chat's message box: Enter sends, Shift+Enter is a new line, and a touch keyboard's Return only adds a line. */
export const entersSend = (e: KeyboardEvent) =>
  e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && (!typesByTouch() || e.metaKey || e.ctrlKey)

/** The message a reply sends: into a turn that's running, as the chat's own Enter does. A refused one's words come back. */
export const answerTo = (space: ChatView, text: string) => ({ ...replyMessage(space, text), draft: true as const })
