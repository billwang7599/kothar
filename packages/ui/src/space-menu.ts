// A space's actions, one list wherever they're offered: its sidebar row's ⋯ and right-click (sidebar.tsx), and ⌘K in
// the open chat (chat/chat-actions.tsx). Each place says how it renames and where Move to…'s list opens; what the
// entries are, their order and their words live here, so the two never drift apart.
import { createElement } from 'react'
import { isLastSpace, LAST_SPACE, type ClientMessage, type SpaceGroup } from '@kothar/core/shared'
import { CHAT_NOUN, confirm, showToast } from './controls.tsx'
import { DeleteSpaceBody } from './delete-space-body.tsx'
import type { MenuItem } from './menu.tsx'
import { familyOf, groupOf, type ChatView } from './state.ts'

const CHAT_BUSY = `Stop this ${CHAT_NOUN.one} and the ones below it first`

type Send = (m: ClientMessage) => void

type SpaceMenuContext = {
  chats: ChatView[]
  send: Send
  /** Why nothing can change now (no connection), if so. */
  offline?: string
  /** Where Pin puts it: the end of Pinned. */
  pinAt: number
  /** Turns its name into a field where it stands. */
  rename: () => void
  /** Opens Move to…'s list (moveTargets) under where the menu was. */
  moveTo: () => void
}

/** Moves a space: pinned or not, to an index in its place, and into a group (or none, null). */
export const moveSpace = (send: Send, chat: ChatView, pinned: boolean, index?: number, group?: string | null) =>
  send({
    type: 'chat.move',
    chatId: chat.id,
    pinned,
    ...(index !== undefined && { index }),
    ...(group !== undefined && { group }),
  })

/**
 * A space's entries: Rename, Pin or Unpin, Move to…, Archive or Unarchive, then Delete… (red, last). Pinned spaces sit
 * in Pinned whatever their group, so they're grouped once unpinned. Where a space can go is one entry, Move to…, which
 * opens its own list; the order within a place is dragged or ⌥↑ / ⌥↓. The last active space can't be archived or deleted.
 */
export function spaceMenu(chat: ChatView, c: SpaceMenuContext): MenuItem[] {
  const { chats, send, offline } = c
  const family = familyOf(chats, chat.id)
  const busy = offline ?? (family.some((f) => f.status !== 'idle') ? CHAT_BUSY : undefined)
  const kept = busy ?? (isLastSpace(chat, chats) ? LAST_SPACE : undefined)
  const remove = async () => {
    const body = createElement(DeleteSpaceBody, { workers: family.length - 1, workDir: chat.workDir })
    const ok = await confirm({ text: `Delete “${chat.name}”?`, body, ok: 'Delete', danger: true })
    if (ok) send({ type: 'chat.delete', chatId: chat.id })
  }
  const archive = () => {
    send({ type: 'chat.archive', chatId: chat.id, archived: !chat.archived })
    if (chat.archived) return
    showToast({
      message: `Archived “${chat.name}”`,
      action: { label: 'Undo', run: () => send({ type: 'chat.archive', chatId: chat.id, archived: false }) },
    })
  }
  const placing: MenuItem[] = chat.archived
    ? []
    : [
        chat.pinned
          ? { label: 'Unpin', disabled: offline, run: () => moveSpace(send, chat, false) }
          : { label: 'Pin', disabled: offline, run: () => moveSpace(send, chat, true, c.pinAt) },
        ...(chat.pinned ? [] : [{ label: 'Move to…', disabled: offline, run: c.moveTo, focuses: true }]),
      ]
  return [
    { label: 'Rename', disabled: offline, run: c.rename, focuses: true },
    ...placing,
    { label: chat.archived ? 'Unarchive' : 'Archive', disabled: chat.archived ? busy : kept, run: archive },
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

/**
 * Move to…'s list: the other groups in their order, No group while it's in one, then New group… when the place it
 * opens can name one in place (newGroup).
 */
export function moveTargets(chat: ChatView, c: { groups: SpaceGroup[]; send: Send; offline?: string; newGroup?: () => void }): MenuItem[] {
  const group = groupOf(chat, c.groups)
  return [
    ...c.groups
      .filter((g) => g.id !== group?.id)
      .map((g) => ({
        label: g.name,
        disabled: c.offline,
        run: () => moveSpace(c.send, chat, false, Number.MAX_SAFE_INTEGER, g.id),
        data: { 'data-group-target': g.id },
      })),
    ...(group ? [{ label: 'No group', disabled: c.offline, run: () => moveSpace(c.send, chat, false, 0, null) }] : []),
    ...(c.newGroup ? [{ label: 'New group…', disabled: c.offline, run: c.newGroup, focuses: true }] : []),
  ]
}
