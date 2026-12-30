import { useMemo, useState, type KeyboardEvent } from 'react'
import { agoSentence, type ClientMessage } from '@kothar/core/shared'
import { ChatImages } from './chat-image.tsx'
import { ASSISTANT } from './chat/parts.tsx'
import { replyMessage } from './chat/reply-actions.tsx'
import { Button } from './controls.tsx'
import { draftOf, saveDraft, saveDraftSoon } from './drafts.ts'
import { replyWords } from './inbox-cards.ts'
import { InboxRowFrame } from './inbox-row.tsx'
import './inbox.css'
import { typesByTouch } from './layout.ts'
import { LiveTime } from './live-time.tsx'
import { Markdown } from './markdown.tsx'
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

// "just now", "5m ago", then the day ("Dec 3").
const ago = (ms: number) => agoSentence(new Date(Date.now() - ms)).replace(/^on /, '')

type ReplyRowProps = {
  space: ChatView
  open: boolean
  toggle: () => void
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
 * Opening it doesn't mark it read: sending, Open chat and Done do.
 */
export function ReplyRow({ space, open, toggle, typing, goTo, done, reply, connected, send }: ReplyRowProps) {
  const { asked, askedBy, answer, stopped, error } = space.lastTurn ?? {}
  const images = useMemo(() => ({ chatId: space.id, connected, send }), [space.id, connected, send])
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
      end={
        // Started again while it's open, by a subagent or another space: said where the time was, so nothing moves.
        space.status === 'idle' ? (
          <>
            <span className="sr-only">, finished </span>
            <LiveTime className="shrink-0 text-xs text-faint" since={Date.parse(space.doneAt ?? '')} words={ago} />
          </>
        ) : (
          <span className="shrink-0 text-xs text-faint">Working again</span>
        )
      }
    >
      {asked && (
        <div className="flex min-w-0 flex-col gap-2" data-reply-asked>
          <span className="text-xs text-faint wrap-break-word">{askedBy ? `${askedBy} asked` : 'You asked'}</span>
          <p dir="auto" className={`${MUTED_WRAP} whitespace-pre-line`}>
            {asked}
          </p>
        </div>
      )}
      {answer && (
        <div dir="auto" data-reply-answer>
          <ChatImages.Provider value={images}>
            <Markdown className={ASSISTANT} text={answer} />
          </ChatImages.Provider>
        </div>
      )}
      {over && <p className={MUTED_WRAP}>{over}</p>}
      <ReplyBox space={space} typing={typing} goTo={goTo} done={done} reply={reply} />
    </InboxRowFrame>
  )
}

/**
 * Where the user answers the space. What's typed is that chat's own draft (drafts.ts): it's there when the Inbox opens
 * again, in the chat's message box after Open chat, and again if Kothar can't take the message (chat/come-back.ts).
 * Under a long answer the box and its buttons stay pinned to the Inbox's bottom (inbox.css).
 */
function ReplyBox({ space, typing, goTo, done, reply }: Pick<ReplyRowProps, 'space' | 'typing' | 'goTo' | 'done' | 'reply'>) {
  const [text, setText] = useState(() => draftOf(space.id))
  const words = `Reply to ${space.name}`
  const submit = () => {
    if (!text.trim()) return
    saveDraft(space.id, '')
    setText('')
    reply(text)
  }
  return (
    <div className="reply-bar" data-reply-bar>
      <div className="reply-bar-face relative flex min-w-0 flex-col gap-8 pt-4 pb-12">
        <textarea
          aria-label={words}
          placeholder={words}
          dir="auto"
          rows={1}
          className="block min-h-[calc(1lh+16px)] w-full resize-none px-12 py-8 text-body leading-[1.5] field-sizing-content focus:border-accent"
          value={text}
          onFocus={(e) => {
            typing()
            if (typesByTouch()) overKeyboard(e.currentTarget)
          }}
          onChange={(e) => {
            setText(e.target.value)
            saveDraftSoon(space.id, e.target.value)
          }}
          onKeyDown={(e) => {
            if (!entersSend(e)) return
            e.preventDefault()
            submit()
          }}
          data-reply-box
        />
        <div className="flex flex-wrap items-center gap-8">
          {/* Its words, not its unseen edge, line up with the answer's. */}
          <Button variant="ghost" className="mr-auto -ml-12" onClick={goTo}>
            Open chat
          </Button>
          <Button variant="ghost" onClick={done}>
            Done
          </Button>
          <Button variant="primary" disabled={!text.trim()} onClick={submit}>
            Send
          </Button>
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

/** The message a reply sends: into a turn that's running, as the chat's own Enter does. A refused one comes back. */
export const answerTo = (space: ChatView, text: string) => ({ ...replyMessage(space, text), draft: true as const })
