// Extensions' buttons on a message in the transcript (ExtensionMessageAction), beside Copy: shown on hover or keyboard
// focus, and kept in view, filled, on a message the extension marks (such as a bookmarked one).
import { useRef, useSyncExternalStore, type KeyboardEvent, type RefObject } from 'react'
import { Popover } from 'radix-ui'
import type { ClientMessage, CoreMessage, MessageActionInfo } from '@kothar/core/shared'
import { COPY_REVEAL, Hint } from '../controls.tsx'
import { Icon } from '../panel-icons.tsx'

// The name field a message action offers after marking a message (ExtensionMessageAction.naming), such as a new
// bookmark's label: one at a time, in the window that pressed the button.
// seq: each offer's own number, so a new offer for the same message opens a fresh field.
type Naming = Extract<CoreMessage, { type: 'extension.message.naming' }> & { seq?: number }
let naming: Naming | undefined
let seq = 0
const listeners = new Set<() => void>()
const setNaming = (next: Naming | undefined) => {
  naming = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
/** The core offers to name what an action just marked: the field opens by its button. */
export const receiveNaming = (message: Naming) => setNaming({ ...message, seq: ++seq })
const useNaming = () => useSyncExternalStore(subscribe, () => naming)
const namingFor = (n: Naming | undefined, chatId: string, entry: number, a: MessageActionInfo) =>
  n && n.chatId === chatId && n.entry === entry && n.extension === a.extension && n.action === a.id ? n : undefined

/**
 * The name field: focused as it opens, the placeholder showing what the mark says without a name. Enter with words
 * saves them; Enter with none, Esc or clicking away closes it and leaves the mark as it is. It floats by the mark, off the
 * message being named, so nothing in the transcript moves or gives up width for it; a row clips what hangs outside it
 * (row-heights.ts), so it's drawn over the window, not in the row.
 */
function NameField({ naming: n, anchor, side, send }: { naming: Naming; anchor: RefObject<HTMLButtonElement | null>; side: 'top' | 'bottom'; send: (m: ClientMessage) => void }) {
  // Closed once: Enter or Esc unmounts the field, and the blur that follows mustn't act again.
  const done = useRef(false)
  const close = (text?: string) => {
    if (done.current) return
    done.current = true
    const words = text?.trim()
    if (words) send({ type: 'extension.message.name', chatId: n.chatId, extension: n.extension, action: n.action, entry: n.entry, text: words })
    if (naming?.seq === n.seq) setNaming(undefined)
  }
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    // The transcript's own keys never see what's typed here.
    e.stopPropagation()
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      close(e.currentTarget.value)
    } else if (e.key === 'Escape') {
      e.preventDefault()
      close()
    }
  }
  return (
    <Popover.Root open onOpenChange={(open) => !open && close()}>
      <Popover.Anchor virtualRef={anchor as RefObject<HTMLButtonElement>} />
      <Popover.Portal>
        <Popover.Content
          side={side}
          align="start"
          sideOffset={4}
          collisionPadding={8}
          hideWhenDetached
          aria-label={n.label}
          className="z-50 rounded-lg border material p-4 shadow-floating outline-none"
          // Back to the mark, unless a click elsewhere took focus.
          onCloseAutoFocus={(e) => {
            e.preventDefault()
            if (document.activeElement === document.body) anchor.current?.focus({ preventScroll: true })
          }}
        >
          <input
            type="text"
            aria-label={n.label}
            placeholder={n.placeholder}
            spellCheck={false}
            autoComplete="off"
            maxLength={200}
            className="field-in h-24 w-[min(220px,50vw)] rounded px-6 text-sm focus:border-accent"
            data-message-naming
            ref={(node) => node?.focus({ preventScroll: true })}
            onKeyDown={onKeyDown}
            onBlur={() => close()}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

type Kind = MessageActionInfo['kinds'][number]

// A message action's icon, filled in on a marked message.
export function ActionIcon({ icon, filled }: { icon: MessageActionInfo['icon']; filled?: boolean }) {
  return <Icon icon={icon} size={14} filled={filled} />
}

type Props = {
  actions: readonly MessageActionInfo[]
  chatId: string
  // Where the message is in the chat's log; without it the message can't be acted on.
  entry?: number
  kind: Kind
  connected: boolean
  send: (m: ClientMessage) => void
  className?: string
  // Marked actions draw where the message's mark belongs, beside the message; the rest wait in its hover toolbar.
  only: 'marked' | 'unmarked'
}

// The action just pressed: its button moves between the mark and the toolbar, and focus follows it there.
let pressed: string | undefined

/** The buttons, as siblings of the message's Copy, so they show while the same parent is hovered. */
export function MessageActions({ actions, chatId, entry, kind, connected, send, className = '', only }: Props) {
  const open = useNaming()
  if (entry === undefined) return null
  return actions
    .filter((a) => a.kinds.includes(kind) && a.marked.includes(entry) === (only === 'marked'))
    .map((a) => (
      <ActionButton
        key={`${a.extension}\n${a.id}`}
        action={a}
        chatId={chatId}
        entry={entry}
        kind={kind}
        connected={connected}
        send={send}
        className={className}
        naming={only === 'marked' ? namingFor(open, chatId, entry, a) : undefined}
      />
    ))
}

type ActionButtonProps = Omit<Props, 'actions' | 'entry' | 'only' | 'className'> & { action: MessageActionInfo; entry: number; className: string; naming?: Naming }

function ActionButton({ action: a, chatId, entry, kind, connected, send, className, naming: named }: ActionButtonProps) {
  const button = useRef<HTMLButtonElement>(null)
  const active = a.marked.includes(entry)
  const label = active ? (a.activeLabel ?? a.label) : a.label
  const hint = (active ? a.activeHint : a.hint) ?? label
  const id = `${chatId}\n${entry}\n${a.extension}\n${a.id}`
  return (
    <>
      <Hint text={hint}>
        <button
          type="button"
          className={`grid size-24 shrink-0 place-items-center rounded transition-[opacity,background-color,color] duration-150 hover:bg-raised disabled:cursor-default touch-hit ${className} ${
            active ? 'text-accent' : `text-muted hover:text-text ${COPY_REVEAL}`
          }`}
          aria-label={label}
          data-message-action={a.id}
          data-marked={active || undefined}
          disabled={!connected}
          ref={(node) => {
            button.current = node
            if (!node || pressed !== id || node === document.activeElement) return
            pressed = undefined
            if (document.activeElement === document.body || !document.activeElement) node.focus()
          }}
          onClick={(e) => {
            if (e.currentTarget === document.activeElement) pressed = id
            send({ type: 'extension.message.action', chatId, extension: a.extension, action: a.id, entry })
          }}
        >
          <ActionIcon icon={a.icon} filled={active} />
        </button>
      </Hint>
      {/* Under a reply's mark, which is at the reply's foot; over the others', which are at the message's top. */}
      {named && <NameField key={named.seq} naming={named} anchor={button} side={kind === 'talk' ? 'bottom' : 'top'} send={send} />}
    </>
  )
}
