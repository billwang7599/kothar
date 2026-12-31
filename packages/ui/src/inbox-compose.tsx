// The Inbox's message box: start something in any space without leaving. It only carries words to the space it names,
// whose chat takes them as if typed there; the Inbox itself is no agent and has no chat.
import { useCallback, useContext, useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import type { ClientMessage } from '@kothar/core/shared'
import { BOX, BOX_READY, BOX_ROW, BOX_TEXT, knownCommands, SEND_HINT, SendOrStop } from './chat/composer.tsx'
import { replyOutcome } from './chat/reply-actions.tsx'
import { takeComposerFocus } from './composer-focus.ts'
import { Button, Select } from './controls.tsx'
import { draftOf, saveDraft, saveDraftSoon, useDraftOffers } from './drafts.ts'
import { NeedsAiContext, SET_UP } from './engine-state.tsx'
import { useFilesOver } from './file-drop.ts'
import { goesNow, whileBusy } from './inbox-busy.ts'
import { answerTo, entersSend } from './inbox-reply.tsx'
import { useCannotSend } from './inbox-send.ts'
import { defaultSpace, inboxSendId, inboxTo, setInboxTo, useInboxTo } from './inbox-to.ts'
import { asked } from './inbox-asked.ts'
import { openReplyBox } from './inbox-place.ts'
import { INBOX_TARGET } from './inbox.ts'
import { typesByTouch } from './layout.ts'
import { spaceOrder } from './nav.ts'
import { useOnline } from './online.ts'
import { useSteady } from './quiet.ts'
import { folderName, type ChatView } from './state.ts'

export type InboxComposeProps = {
  chats: ChatView[]
  /** The core's first list of chats is in: until then a space that isn't there may only be on its way. */
  loaded: boolean
  connected: boolean
  send: (m: ClientMessage) => void
  select: (chatId: string) => void
  /** Opens New space; what it makes is what the box is set to next, with the user still here. */
  newSpace: () => void
}

/** What a space is called in the picker: two of one name are told apart by their folder, else by the day they were made. */
export function spaceLabel(space: ChatView, spaces: readonly ChatView[]) {
  if (!spaces.some((s) => s !== space && s.name === space.name)) return space.name
  const [folder] = space.folders
  return `${space.name} · ${folder ? folderName(folder) : new Date(space.createdAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`
}

// The picker's last row, which no space has for its id.
const NEW = ':new'
const SEARCH = { label: 'Search spaces', empty: 'No spaces match' }

const firstRow = () => document.querySelector<HTMLElement>('[data-inbox-row]')
const stop = () => {}
/** Focus on something in the box: its text, or its picker. */
export function focusIn(what: string) {
  const at = document.querySelector<HTMLElement>(`[data-inbox-compose] ${what}`)
  at?.focus()
  return !!at
}

/**
 * The box the cursor starts in, when that isn't this one: the open reply's own, or an answer typed to that space would go
 * to General. Not over words waiting here, or a space picked for it.
 */
export const startsInReply = () => (inboxTo() || draftOf(INBOX_TARGET).trim() ? null : openReplyBox())

/** The spaces the box can write to, in the sidebar's order, and the one it does. */
export function useWritesTo(chats: ChatView[]) {
  const spaces = spaceOrder(chats)
  const to = useInboxTo()
  return { spaces, to, space: to ? spaces.find((s) => s.id === to.id) : defaultSpace(spaces) }
}

type Props = InboxComposeProps & {
  /**
   * The space the box writes to has its answer open under it, which this box is then the one to reply to. typing: the
   * user is; sent: a message went, to this space.
   */
  answers?: { typing: () => void; sent: (space: ChatView) => void }
  /** The Inbox with the box in its place, and `ask` to send a text to a space as the box would. All of it takes a dropped file, to say where files go. */
  children: (box: ReactNode, ask: (space: ChatView, text: string) => void) => ReactNode
}

/**
 * The message box over the Inbox's rows (PATTERNS.md → The Inbox's message box). One line under it says what a send did,
 * why it can't, or that the space is busy. Its room is always there, so nothing moves.
 */
export function InboxCompose({ chats, loaded, connected, send, select, newSpace, answers, children }: Props) {
  const { spaces, to, space } = useWritesTo(chats)
  const name = space ? spaceLabel(space, spaces) : undefined
  const none = loaded && !spaces.length
  const gone = loaded && !none && to && !space ? to : undefined
  // A refused message coming back starts the box afresh, and ends what it said of sending it.
  const offers = useDraftOffers(INBOX_TARGET)
  const [note, setNote] = useState<{ words: string; chatId?: string; setUp?: boolean; heard?: boolean; offers: number }>()
  const say = (words: string, chatId?: string) => setNote({ words, chatId, offers })
  const quiet = () => note && setNote(undefined)
  const cannot = useCannotSend(connected)
  const ai = useContext(NeedsAiContext)
  const online = useOnline()

  /** Whether the text went. */
  const submit = (text: string) => {
    if (none) newSpace()
    else if (!space) focusIn('[role="combobox"]')
    if (!space || !deliver(space, text)) return false
    setInboxTo()
    return true
  }
  /** Sends the text to the space, or says why it can't go. */
  const deliver = (target: ChatView, text: string) => {
    const why = cannot(target, text)
    // With no AI the line under the box says so already, with the way to one.
    if (why && why === ai.words) return quiet(), false
    // Not for one only waiting for Kothar: its chat can't send either.
    if (why) return say(why, connected ? target.id : undefined), false
    const id = inboxSendId()
    const label = spaceLabel(target, spaces)
    const words = online ? `${replyOutcome(target) === 'Queued' && !goesNow(target) ? 'Queued in' : 'Sent to'} ${label}` : `Goes to ${label} when you’re back online`
    // Before it goes: an answer can't come first.
    const replies = answers && target.id === space?.id
    asked(target, id, text, replies ? 'there' : undefined)
    send({ ...answerTo(target, text), id })
    if (replies) answers.sent(target)
    // Its row under the box shows it from here on, so what's sent is only said aloud.
    setNote({ words, heard: online, offers })
    return true
  }
  const refuseFiles = () => say('Pictures and files go in the chat itself. Your text stays here.', space?.id)
  const { handlers } = useFilesOver(refuseFiles)
  const missing = gone && `${gone.name} is gone. Choose another space.`
  // What the last send did, only said aloud, gives way to why the next can't go.
  const now = note?.offers === offers ? note : undefined
  const why: Omit<NonNullable<typeof note>, 'offers'> | undefined = missing ? { words: missing } : ai.words && connected ? { words: ai.words, setUp: true } : undefined
  const said = now?.heard ? (why ?? now) : (now ?? why)
  const busy = (said && !said.heard) || !space || !name ? undefined : whileBusy(space, name, online)
  const line = useId()
  const box = (
    <div data-composer="inbox" className="mx-auto w-full max-w-column shrink-0" data-inbox-compose data-answers={answers && ''}>
      <Box
        key={offers}
        name={name}
        verb={answers ? 'Reply to' : 'Message'}
        ready={none || !!space}
        line={line}
        typed={(text) => {
          quiet()
          if (text) answers?.typing()
          // From the first letter on it's to this space, whatever happens to it or the others meanwhile.
          if (!to && space && name && text) setInboxTo({ id: space.id, name })
        }}
        submit={submit}
        refuseFiles={refuseFiles}
        picker={
          none ? (
            <Button size="small" variant="ghost" onClick={newSpace}>
              New space…
            </Button>
          ) : // One space, and it's the one: nothing to pick. New space is in the sidebar.
          spaces.length === 1 && !gone ? undefined : (
            <Picker
              value={space?.id ?? ''}
              options={[...spaces.map((s) => ({ value: s.id, label: spaceLabel(s, spaces) })), { value: NEW, label: 'New space…', disabled: !connected }]}
              placeholder={loaded ? 'Choose a space' : (to?.name ?? '…')}
              pick={(option) => {
                quiet()
                setInboxTo({ id: option.value, name: option.label })
              }}
              newSpace={newSpace}
            />
          )
        }
      />
      <div id={line} data-compose-note>
        <span role="status" className={said?.heard ? 'sr-only' : ''}>
          {said?.words}
        </span>
        {said?.chatId && (
          <Button size="small" variant="ghost" onClick={() => select(said.chatId!)}>
            Open chat
          </Button>
        )}
        {said?.setUp && (
          <Button size="small" variant="ghost" onClick={ai.setUp}>
            {SET_UP}
          </Button>
        )}
        {busy && <span>{busy}</span>}
      </div>
    </div>
  )
  return (
    <div className="flex min-h-0 flex-1 flex-col" {...handlers}>
      {children(box, (target, text) => {
        // What was pressed goes as it's sent, so the cursor goes in the box; by touch that would bring up the keyboard.
        if (deliver(target, text) && !typesByTouch()) focusIn('textarea')
      })}
    </div>
  )
}

type BoxProps = {
  /** The space it writes to, as the picker names it. */
  name?: string
  /** What sending does there: "Message", or "Reply to". */
  verb: string
  /** There's a space to send to, or none at all, when Send makes one. */
  ready: boolean
  /** The line under it, by id: read with the box. */
  line: string
  typed: (text: string) => void
  submit: (text: string) => boolean
  refuseFiles: () => void
  picker?: ReactNode
}

/** The box itself. It keeps what's typed in its own state, so a keystroke draws only this, and saves it as its own draft. */
function Box({ name, verb, ready, line, typed, submit, refuseFiles, picker }: BoxProps) {
  const [text, setText] = useState(() => draftOf(INBOX_TARGET))
  const touched = useRef(false)
  const box = useRef<HTMLTextAreaElement>(null)
  // A space just made for it, or picked: the cursor goes in here (composer-focus.ts).
  const attach = useCallback((node: HTMLTextAreaElement | null) => {
    box.current = node
    if (node) return takeComposerFocus(INBOX_TARGET, () => box.current, () => touched.current, startsInReply)
  }, [])
  knownCommands.use(text.startsWith('/'))
  const { go } = useSteady({
    go: () => {
      if (!text.trim() || !submit(text)) return
      saveDraft(INBOX_TARGET, '')
      setText('')
    },
  })
  /** ↓ goes on to the rows, once the cursor has no more words after it. */
  const downToRows = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    const { selectionStart, value } = e.currentTarget
    if (e.key !== 'ArrowDown' || selectionStart < value.length || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return
    const row = firstRow()
    if (!row) return
    e.preventDefault()
    row.focus()
  }
  const label = name ? `${verb} ${name}` : 'Message'
  return (
    <div className={`${BOX} ${BOX_READY}`} data-hairline="outline">
      <textarea
        ref={attach}
        aria-label={label}
        aria-describedby={line}
        placeholder={label}
        dir="auto"
        rows={1}
        className={BOX_TEXT}
        value={text}
        onFocus={() => {
          touched.current = true
        }}
        onChange={(e) => {
          setText(e.target.value)
          saveDraftSoon(INBOX_TARGET, e.target.value)
          typed(e.target.value)
        }}
        onPaste={(e) => {
          const { types, files } = e.clipboardData
          if (types.includes('text/plain') || !files.length) return
          e.preventDefault()
          refuseFiles()
        }}
        onKeyDown={(e) => {
          downToRows(e)
          if (!entersSend(e)) return
          e.preventDefault()
          go()
        }}
      />
      <div className={BOX_ROW} data-composer-toolbar>
        {picker}
        <span className="ml-auto flex shrink-0 items-center gap-4" data-composer-right>
          <SendOrStop stopping={false} keepStop={false} status="idle" hint={SEND_HINT} canSend={ready && !!text.trim()} canStop={false} send={go} stop={stop} />
        </span>
      </div>
    </div>
  )
}

type PickerProps = {
  value: string
  options: { value: string; label: string; disabled?: boolean }[]
  placeholder: string
  pick: (space: { value: string; label: string }) => void
  newSpace: () => void
}

/** Which space it goes to, always by name. After a pick the cursor is back in the box; by touch it stays, with no keyboard. */
function Picker({ value, options, placeholder, pick, newSpace }: PickerProps) {
  return (
    <span className="flex min-w-0 items-center gap-4">
      <span className="pl-6 text-sm text-faint" aria-hidden="true">
        To
      </span>
      <Select
        variant="chip"
        label="Space it goes to"
        value={value}
        options={options}
        placeholder={placeholder}
        search={SEARCH}
        onChange={(id) => id !== NEW && pick(options.find((o) => o.value === id)!)}
        // The dialog opens once the menu has closed, so the two never fight over focus.
        afterPick={(id) => {
          const moved = focusIn(typesByTouch() ? '[role="combobox"]' : 'textarea')
          if (id === NEW) newSpace()
          return moved
        }}
      />
    </span>
  )
}
