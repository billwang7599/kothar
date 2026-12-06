// Extensions' buttons on a message in the transcript (ExtensionMessageAction), beside Copy: shown on hover or keyboard
// focus, and kept in view, filled, on a message the extension marks (such as a bookmarked one).
import type { ClientMessage, MessageActionInfo } from '@kothar/core/shared'
import { COPY_REVEAL, Hint } from '../controls.tsx'
import { Icon } from '../panel-icons.tsx'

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
  if (entry === undefined) return null
  return actions
    .filter((a) => a.kinds.includes(kind) && a.marked.includes(entry) === (only === 'marked'))
    .map((a) => {
      const active = a.marked.includes(entry)
      const label = active ? (a.activeLabel ?? a.label) : a.label
      const hint = (active ? a.activeHint : a.hint) ?? label
      const id = `${chatId}\n${entry}\n${a.extension}\n${a.id}`
      return (
        <Hint key={`${a.extension}\n${a.id}`} text={hint}>
          <button
            type="button"
            className={`grid size-24 shrink-0 place-items-center rounded transition-[opacity,background-color,color] duration-150 hover:bg-raised disabled:cursor-default ${className} ${
              active ? 'text-accent' : `text-muted hover:text-text ${COPY_REVEAL}`
            }`}
            aria-label={label}
            data-message-action={a.id}
            data-marked={active || undefined}
            disabled={!connected}
            ref={(node) => {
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
      )
    })
}
