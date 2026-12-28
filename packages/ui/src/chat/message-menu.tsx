// The ⋯ beside a message's Copy: what the user can do to the message itself, such as Delete. Shown on hover or keyboard
// focus like Copy, and kept in view while its menu is open.
import { useRef, useState, type ReactNode } from 'react'
import type { ClientMessage } from '@kothar/core/shared'
import { Button, confirm, COPY_REVEAL } from '../controls.tsx'
import { MoreMenu, type MenuItem } from '../menu.tsx'
import type { ChatView, Item } from '../state.ts'
import { askUndo } from './handed-back.ts'

// local: it works without the connection to Kothar (opening a chat); every other item asks the core for something.
export type MessageMenuItem = { label: string; run: () => void; danger?: boolean; disabledReason?: string; local?: boolean }

// Why an item that needs Kothar is greyed out while the window has lost it. The ⋯ itself stays as it is when
// connected (hidden until hover or focus): a disabled ⋯ showed half-faded under every message at once.
const OFFLINE_REASON = "Kothar isn't connected. This comes back once it reconnects."
type Kind = 'user' | 'work' | 'talk'

// Said wherever a message is taken back, not only on hover: these never undo what the agent did to files.
const FILES_STAY = 'Files the agent changed stay as they are.'

const WHAT: Record<Kind, { noun: string; body: string }> = {
  user: { noun: 'message', body: "The agent forgets this message, and it's removed from the chat." },
  work: { noun: 'report', body: "The agent forgets this report, and it's removed from the chat." },
  talk: { noun: 'reply', body: "The agent forgets this reply and its tool calls, and they're removed from the chat." },
}

/**
 * Where the running turn starts among the loaded items' log entries: the first of the messages and reports that
 * started it, side by side, as a queue sends them. A chat that isn't running has none (Infinity).
 */
export function runningFrom(chat: Pick<ChatView, 'status' | 'items'>): number {
  if (chat.status === 'idle') return Infinity
  const startEntry = (item?: Item) =>
    (item?.kind === 'user' && !item.midTurn) || item?.kind === 'report' ? item.entry : undefined
  let first = chat.items.findLastIndex((item) => startEntry(item) !== undefined)
  if (first < 0) return 0
  while (startEntry(chat.items[first - 1]) !== undefined) first--
  return startEntry(chat.items[first])!
}

/** The Delete item for the message at entry, greyed out while its turn runs. */
export function deleteItem(chat: ChatView, entry: number, kind: Kind, send: (m: ClientMessage) => void): MessageMenuItem {
  const { noun, body } = WHAT[kind]
  const running = entry >= runningFrom(chat)
  return {
    label: 'Delete',
    danger: true,
    ...(running && { disabledReason: `This ${noun}'s turn is still running. Stop it first, or wait for it to end.` }),
    run: async () => {
      const ok = await confirm({ text: `Delete this ${noun}?`, body: `${body} ${FILES_STAY}`, ok: 'Delete', danger: true })
      if (ok) send({ type: 'chat.deleteMessage', chatId: chat.id, entry })
    },
  }
}

const STOP_FIRST = 'Stop the chat first, or wait for its turn to end.'

/** Edit: the message turns into a box in place; saving sends it again from there (EditBox). */
export function editItem(chat: ChatView, start: () => void): MessageMenuItem {
  return { label: 'Edit', run: start, ...(chat.status !== 'idle' && { disabledReason: STOP_FIRST }) }
}

/** Undo, on the user's last message: it and everything after it go, and it comes back to the composer. */
export function undoItem(chat: ChatView, entry: number, send: (m: ClientMessage) => void): MessageMenuItem {
  return {
    label: 'Undo',
    ...(chat.status !== 'idle' && { disabledReason: STOP_FIRST }),
    run: async () => {
      const ok = await confirm({
        text: 'Undo this message?',
        body: `The agent forgets this message and its reply, they're removed from the chat, and your text goes back to the message box. ${FILES_STAY}`,
        ok: 'Undo',
      })
      if (ok) askUndo(chat.id, entry, send)
    },
  }
}

/** Whether item is the user's last message in the chat, the one Undo is offered on. */
export const isLastMessage = (chat: Pick<ChatView, 'items'>, entry: number) =>
  chat.items.findLast((item): item is Extract<Item, { kind: 'user' }> => item.kind === 'user' && item.entry !== undefined)?.entry ===
  entry

type EditProps = {
  text: string
  save: (text: string) => void
  cancel: () => void
  canSave: (text: string) => boolean
  // A queued message's box (queued-messages.tsx) says its own line and Save, and hands focus back itself.
  // typing: hears each change, to keep it should the box go with its chat.
  note?: ReactNode
  saveLabel?: string
  backTo?: () => void
  typing?: (text: string) => void
}

/** The user's message, editable in place: Enter sends it again, Shift+Enter makes a new line, Esc cancels. */
export function EditBox({ text: initial, save, cancel: close, canSave, note, saveLabel = 'Send', backTo, typing }: EditProps) {
  const [text, setText] = useState(initial)
  const ok = canSave(text)
  const box = useRef<HTMLDivElement>(null)
  // Cancel (Esc or the button) hands focus back to the message's More, where Edit was picked, not to the page; only
  // while focus is still in the box or fell to the page.
  const cancel = () => {
    const node = box.current
    const message = node?.closest<HTMLElement>('article')
    close()
    if (backTo) queueMicrotask(backTo)
    else if (message) queueMicrotask(() => backToMore(message, node))
  }
  return (
    <div ref={box} className="flex w-full min-w-[min(28rem,100%)] flex-col gap-6" data-edit-box>
      <textarea
        className="block max-h-[calc(12lh+16px)] min-h-[calc(2lh+16px)] w-full resize-none rounded-[12px_12px_4px_12px] border border-accent bg-panel px-12 py-8 text-body leading-[1.5] shadow-floating field-sizing-content"
        aria-label="Edit message"
        // Right to left as the user types Arabic or Hebrew, as the message it edits reads.
        dir="auto"
        value={text}
        autoFocus
        onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
        onChange={(e) => {
          setText(e.target.value)
          typing?.(e.target.value)
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'Escape') {
            e.preventDefault()
            cancel()
          }
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            if (ok) save(text)
          }
        }}
      />
      <div className="flex items-center justify-end gap-8 max-[480px]:flex-wrap">
        <span className="mr-auto min-w-0 text-xs text-muted">{note ?? <>Sends again from here; later messages go. {FILES_STAY}</>}</span>
        <Button variant="ghost" size="small" onClick={cancel}>
          Cancel
        </Button>
        <Button variant="primary" size="small" disabled={!ok} onClick={() => save(text)}>
          {saveLabel}
        </Button>
      </div>
    </div>
  )
}

/** After an edit is cancelled: focus on the message's More (or the message, without one), unless the user moved it. */
function backToMore(message: HTMLElement, box: HTMLElement | null) {
  const active = document.activeElement
  if (active && active !== document.body && !box?.contains(active)) return
  ;(message.querySelector<HTMLElement>('[data-message-menu]') ?? message).focus({ preventScroll: true })
}

// items: what the menu offers, or a function giving it as the menu opens (so it's read from the chat as it is then).
type Props = { label: string; items: MessageMenuItem[] | (() => MessageMenuItem[]); connected: boolean; className?: string }

const asEntry =
  (connected: boolean) =>
  ({ label, run, danger, disabledReason, local }: MessageMenuItem): MenuItem => {
    const why = disabledReason ?? (connected || local ? undefined : OFFLINE_REASON)
    return { label, run, ...(danger && { danger }), ...(why && { disabled: why }) }
  }

/**
 * The message's ⋯: the shared searchable Actions list (MoreMenu), its items read from the chat as it opens. Offline it
 * still opens, on hover or focus as always; what needs Kothar is greyed out with why, and Open … still works.
 */
export function MessageMenu({ label, items, connected, className = '' }: Props) {
  if (Array.isArray(items) && !items.length) return null
  return (
    <MoreMenu
      label={label}
      align="start"
      className={`${COPY_REVEAL} ${className}`}
      data={{ 'data-message-menu': '' }}
      items={() => (typeof items === 'function' ? items() : items).map(asEntry(connected))}
    />
  )
}
