import { FIRST_SPACE_ID } from '@kothar/core/shared'
import { listedAt, olderOpen, sectionOf } from './space-order.ts'
import { chatTree, type ChatView } from './state.ts'

/** The spaces (and extensions' own chats), top to bottom as the sidebar lists them; no subagents. */
export const spaceOrder = (chats: ChatView[]): ChatView[] =>
  chatTree(chats, listedAt)
    .filter((r) => r.depth === 0)
    .map((r) => r.chat)

/** Those the sidebar shows now: none folded away in Older except `keep` (the open one, which it still shows). */
function shownSpaces(chats: ChatView[], keep?: string): ChatView[] {
  const order = spaceOrder(chats)
  if (olderOpen(order.filter((c) => !c.extension))) return order
  return order.filter((c) => c.id === keep || c.extension || sectionOf(c) !== 'older')
}

function rootOf(chats: ChatView[], chat: ChatView): ChatView {
  const parent = chats.find((c) => c.id === chat.parentId)
  return parent ? rootOf(chats, parent) : chat
}

/**
 * The entry one step up or down from the open chat, or undefined at either end. From a subagent, up goes to its own
 * space and down to the space after it. From nothing, down starts at the top and up at the bottom.
 */
export function stepSpace(chats: ChatView[], selectedId: string, by: -1 | 1): string | undefined {
  const selected = chats.find((c) => c.id === selectedId)
  const root = selected && rootOf(chats, selected)
  const order = shownSpaces(chats, root?.id)
  const at = root ? order.findIndex((c) => c.id === root.id) : -1
  if (at < 0) return (by > 0 ? order[0] : order.at(-1))?.id
  if (by < 0 && root!.id !== selectedId) return root!.id
  return order[at + by]?.id
}

/** The nth space (from 1) with General left out, as ⌘2…9 jump to them. General has no number: Home (⌘1) writes to it. */
export const nthSpace = (chats: ChatView[], n: number): string | undefined =>
  shownSpaces(chats).filter((c) => c.id !== FIRST_SPACE_ID)[n - 1]?.id
