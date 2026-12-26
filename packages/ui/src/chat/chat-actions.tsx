// ⌘K in a chat (PATTERNS.md → Actions): the open chat's Actions, in the same searchable list a row's ⋯ opens
// (menu.tsx MoreList), hanging under the chat's name in its header. For a space it lists what its sidebar row's ⋯ lists
// (space-menu.ts), plus what any chat can do: find in it, show its folders, its extensions' commands, stop it. Rename
// turns the header's name into a field where it stands (useRenaming); Move to… swaps the list for the groups.
import { useRef, useState, useSyncExternalStore } from 'react'
import { Popover } from 'radix-ui'
import type { ClientMessage, CommandInfo, SpaceGroup } from '@kothar/core/shared'
import { wantComposerFocus } from '../composer-focus.ts'
import { useReturnFocus } from '../controls.tsx'
import { LIST_PANEL, MoreList, useKeptFocus, type MenuItem } from '../menu.tsx'
import { commandsHere } from '../paired-device.ts'
import { runShortcut, useBindings, useShortcuts } from '../shortcuts.ts'
import { moveTargets, spaceMenu } from '../space-menu.ts'
import type { ChatView } from '../state.ts'
import { openFoldersPanel } from './space-folders.tsx'

/** The action id ⌘K is under in Settings → Shortcuts, shared with popups' and docks' Actions (actions-list.tsx). */
const ACTIONS = 'actions'

// ─── Renaming in the header ─────────────────────────────────────────────────────────────────────────────────────

let renaming: string | null = null
const listeners = new Set<() => void>()
const setRenaming = (chatId: string | null) => {
  renaming = chatId
  listeners.forEach((listener) => listener())
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

/** Whether this chat's name in the header is a field being renamed (from ⌘K's Rename). */
export const useRenaming = (chatId: string) => useSyncExternalStore(subscribe, () => renaming === chatId)

/** What the header's name field does when it closes: saves a new name, or leaves it; focus goes back to the box. */
export function finishRename(chatId: string, send: (m: ClientMessage) => void, name?: string) {
  setRenaming(null)
  if (name !== undefined) send({ type: 'chat.rename', chatId, name })
  wantComposerFocus(chatId)
}

// ─── The list ───────────────────────────────────────────────────────────────────────────────────────────────────

type Props = {
  chat: ChatView
  chats: ChatView[]
  groups: SpaceGroup[]
  connected: boolean
  send: (m: ClientMessage) => void
  /** The open chat's extensions' commands (Bookmarks' "Bookmark this", say), as the palette lists them. */
  commands: CommandInfo[]
}

/**
 * The open chat's entries, in the order the list shows them: Rename first for a space, then Find and the folders, its
 * place (Pin, Move to…, Archive), its extensions' commands, Stop while it works, and Delete… last in red.
 */
export function chatActions(chat: ChatView, p: Props & { rename: () => void; moveTo: () => void }): MenuItem[] {
  const offline = p.connected ? undefined : 'Lost connection to Kothar'
  const space = !chat.extension && !chat.worker
  const own = space
    ? spaceMenu(chat, {
        chats: p.chats,
        send: p.send,
        offline,
        pinAt: p.chats.filter((c) => c.pinned && !c.parentId && !c.extension && !c.archived).length,
        rename: p.rename,
        moveTo: p.moveTo,
      })
    : []
  // Move to… only when there's somewhere to go (from here a new group isn't named: that's the sidebar's).
  const placing = own.slice(1).filter((item) => item.label !== 'Move to…' || moveTargets(chat, { groups: p.groups, send: p.send }).length > 0)
  const working = chat.status === 'running' || chat.status === 'waiting'
  // A subagent still here though nothing runs or waits to: a restart cut it off. Stop on it lets it go; its changes stay.
  const leftOver = chat.worker && chat.status === 'idle' && !chat.queue.length && !p.chats.some((c) => c.parentId === chat.id)
  return [
    ...own.slice(0, 1),
    { label: 'Find in this chat', run: () => runShortcut('findInChat'), focuses: true },
    ...(chat.extension ? [] : [{ label: 'Show folders and files', run: openFoldersPanel }]),
    ...placing.filter((item) => !item.danger),
    ...commandsHere(p.commands).map((command) => ({
      label: command.label,
      ...(command.hint && { hint: command.hint }),
      disabled: offline,
      run: () => p.send({ type: 'extension.command', chatId: chat.id, extension: command.extension, command: command.id }),
    })),
    ...(working ? [{ label: 'Stop', disabled: offline, run: () => p.send({ type: 'chat.interrupt', chatId: chat.id }) }] : []),
    ...(leftOver ? [{ label: 'Remove subagent', disabled: offline, run: () => p.send({ type: 'chat.interrupt', chatId: chat.id }) }] : []),
    ...placing.filter((item) => item.danger),
  ]
}

/**
 * ⌘K in the open chat: its Actions, under its name in the header. It opens from anywhere in the chat column or the
 * sidebar, but never over a popup, dock, dialog or menu: those have their own ⌘K (ActionsScope) or none. Pressed again,
 * it closes. Opens and closes at once, as every menu does; only the highlight glides.
 */
export function ChatActions(props: Props) {
  const { chat } = props
  const [open, setOpen] = useState(false)
  const [moving, setMoving] = useState(false)
  const keys = useBindings()
  const focus = useKeptFocus()
  // Where focus was as it opened (the message box, a sidebar row), so closing with nothing picked puts it back.
  const back = useReturnFocus()
  const anchor = useRef({ getBoundingClientRect: () => nameBox() })
  const close = () => {
    setOpen(false)
    setMoving(false)
  }
  useShortcuts({
    [ACTIONS]: () => {
      if (open) return close()
      if (coveredFocus()) return
      back.remember()
      setOpen(true)
    },
  })
  const items = open
    ? moving
      ? moveTargets(chat, { groups: props.groups, send: props.send, offline: props.connected ? undefined : 'Lost connection to Kothar' })
      : chatActions(chat, {
          ...props,
          rename: () => setRenaming(chat.id),
          // The list closes as an entry runs; Move to… opens it again at once with the groups in it, its search focused.
          moveTo: () => {
            setOpen(true)
            setMoving(true)
            requestAnimationFrame(() => focusIn(chat.id))
          },
        })
    : []
  return (
    <Popover.Root open={open} onOpenChange={(next) => !next && close()}>
      <Popover.Anchor virtualRef={anchor} />
      <Popover.Portal>
        <Popover.Content
          align="start"
          side="bottom"
          sideOffset={8}
          collisionPadding={8}
          // No animation: it's there at once, and gone at once (DESIGN.md, Motion).
          className={LIST_PANEL}
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            ;(e.currentTarget as HTMLElement | null)?.querySelector<HTMLElement>('[data-actions-search], [data-actions-keys]')?.focus()
          }}
          onCloseAutoFocus={(e) => {
            focus.onCloseAutoFocus(e)
            if (!e.defaultPrevented) back.restore(e)
          }}
          // A popover is a dialog to screen readers, so it says what it's for, as its list does.
          aria-label={moving ? `Move ${chat.name} to` : `Actions for ${chat.name}`}
          data-menu
          data-chat-actions={chat.id}
        >
          <MoreList
            // A new key when Move to… swaps the list in, so its search starts empty and takes focus.
            key={moving ? 'move' : 'actions'}
            label={moving ? `Move ${chat.name} to` : `Actions for ${chat.name}`}
            items={items}
            keys={keys}
            placeholder={moving ? 'Search groups' : undefined}
            close={close}
            pick={focus.pick}
          />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  )
}

// The open chat's name in its header, which the list hangs under; the window's top left before it's drawn.
function nameBox(): DOMRect {
  return document.querySelector('[data-chat-header] [data-chat-name], [data-chat-header] [data-name-field]')?.getBoundingClientRect() ?? new DOMRect(16, 36, 0, 0)
}

// Focus is in something with its own keys and its own ⌘K, or that covers the chat: a popup, dock, dialog or menu.
function coveredFocus(): boolean {
  const at = document.activeElement
  return !!at?.closest('[role="dialog"], [data-menu], [data-dock], [data-popup]')
}

// Puts focus in the list's search field (or the short list itself) once Move to…'s list has replaced the actions.
function focusIn(chatId: string) {
  document
    .querySelector<HTMLElement>(`[data-chat-actions="${CSS.escape(chatId)}"]`)
    ?.querySelector<HTMLElement>('[data-actions-search], [data-actions-keys]')
    ?.focus()
}
