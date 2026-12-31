// A space's actions, one list wherever they're offered: its sidebar row's ⋯ and right-click (sidebar.tsx), and ⌘K in
// the open chat (chat/chat-actions.tsx). Each place says how it renames; what the entries are, their order and their
// words live here, so the two never drift apart.
import { createElement } from 'react'
import { isLastSpace, LAST_SPACE, type ClientMessage } from '@kothar/core/shared'
import { CHAT_NOUN, confirm } from './controls.tsx'
import { DeleteSpaceBody } from './delete-space-body.tsx'
import type { MenuItem } from './menu.tsx'
import { familyOf, type ChatView } from './state.ts'

const CHAT_BUSY = `Stop this ${CHAT_NOUN.one} and the ones below it first`

type SpaceMenuContext = {
  chats: ChatView[]
  send: (m: ClientMessage) => void
  /** Why nothing can change now (no connection), if so. */
  offline?: string
  /** Turns its name into a field where it stands. */
  rename: () => void
}

/**
 * A space's entries: Rename, Pin (at the end of the pinned ones) or Unpin, then Delete… (red, last). The pinned ones are
 * put in order by dragging or ⌥↑ / ⌥↓; the rest sort themselves. The last space can't be deleted.
 */
export function spaceMenu(chat: ChatView, { chats, send, offline, rename }: SpaceMenuContext): MenuItem[] {
  const family = familyOf(chats, chat.id)
  const busy = offline ?? (family.some((f) => f.status !== 'idle') ? CHAT_BUSY : undefined)
  const kept = busy ?? (isLastSpace(chat, chats) ? LAST_SPACE : undefined)
  const pin = (index?: number) => send({ type: 'chat.move', chatId: chat.id, pinned: index !== undefined, ...(index !== undefined && { index }) })
  const remove = async () => {
    const body = createElement(DeleteSpaceBody, { workers: family.length - 1, workDir: chat.workDir })
    const ok = await confirm({ text: `Delete “${chat.name}”?`, body, ok: 'Delete', danger: true })
    if (ok) send({ type: 'chat.delete', chatId: chat.id })
  }
  return [
    { label: 'Rename', disabled: offline, run: rename, focuses: true },
    chat.pinned
      ? { label: 'Unpin', disabled: offline, run: () => pin() }
      : { label: 'Pin', disabled: offline, run: () => pin(chats.filter((c) => c.pinned).length) },
    { label: 'Delete…', danger: true, disabled: kept, run: () => void remove() },
  ]
}

/**
 * A subagent's entries: Remove subagent, once a restart left it over (nothing in it runs or waits to run, and no
 * subagent of its own is there), else none. Stop on one of those lets it go; its changes stay for review. An older core
 * doesn't say which ones a restart cut off (cutOff), so there an idle one counts.
 */
export function subagentMenu(chat: ChatView, { chats, send, offline }: Pick<SpaceMenuContext, 'chats' | 'send' | 'offline'>): MenuItem[] {
  const leftOver = chat.worker && chat.cutOff !== false && chat.status === 'idle' && !chat.queue.length && !chats.some((c) => c.parentId === chat.id)
  return leftOver ? [{ label: 'Remove subagent', disabled: offline, run: () => send({ type: 'chat.interrupt', chatId: chat.id }) }] : []
}
