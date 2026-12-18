import { useSyncExternalStore } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { INBOX_ID } from './inbox.ts'
import { extensionTabId } from './panel-tab.ts'

/**
 * Which sidebar each panel's icon sits in, and in what order. The left icon row starts with a fixed icon that never
 * moves, Spaces. The Inbox moves among the left sidebar's launchers but never leaves that side (it isn't a panel). The
 * right holds only movable extension tabs.
 * Every row holds its tabs, then its launchers. Everything else can be moved along its row, within its kind, or dragged
 * onto the other side's (panel-drag.ts).
 *
 * Out of the box a panel sits where it always has: tabs (extension tabs) on the right, launchers (panels
 * with `launcher: true`, such as Notes) on the left. What the user moved is kept in this window's localStorage, like
 * the other panel preferences, as each side's order of ids: one order for the whole app, the same in every space. Ids
 * of panels this chat doesn't have (another space's, or a turned-off extension's) are kept but ignored, so they come
 * back where they were if the panel does. A panel the saved order doesn't know (a new extension's) shows where it would
 * out of the box: after the panel it follows by default.
 */
export type Side = 'left' | 'right'

export const FIXED = { left: 'spaces' } as const
// Icons no saved order holds and no drag moves.
const UNMOVABLE = new Set<string>([FIXED.left])
// The side an icon never leaves, if any: the Inbox's, the left (it isn't a panel). Read when called, since inbox.ts and
// this module import each other.
const staysOn = (id: string): Side | undefined => (id === INBOX_ID ? 'left' : undefined)

/** The Inbox as the left sidebar's first launcher, out of the box. Only the left sidebar adds it to its items. */
export const inboxItem = (): SideItem => ({ id: INBOX_ID, label: 'Inbox', icon: 'inbox', kind: 'launcher', home: 'left' })
export const otherSide = (side: Side): Side => (side === 'left' ? 'right' : 'left')

/**
 * One movable icon. A `tab` shows its panel in the sidebar it sits in; a `launcher` opens its panel wherever it opens
 * (a popup over the chat), whichever sidebar it's in.
 */
export type Kind = 'tab' | 'launcher'
export type SideItem = { id: string; label: string; icon?: string; kind: Kind; home: Side }

/** Tabs first, then launchers, each in the order given. */
export const byKind = <T extends { kind: Kind }>(list: T[]): T[] => [
  ...list.filter((i) => i.kind === 'tab'),
  ...list.filter((i) => i.kind === 'launcher'),
]

type Saved = Record<Side, string[]>
const KEY = 'kothar.panelSides'
const listeners = new Set<() => void>()

function read(): Saved {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? 'null')
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((id): id is string => typeof id === 'string') : [])
    if (saved && typeof saved === 'object') {
      const { left, right } = saved as Record<string, unknown>
      const l = list(left).filter((id) => !UNMOVABLE.has(id) && (staysOn(id) ?? 'left') === 'left')
      // An id saved on both sides (a hand-edited store) counts on the left only.
      const r = list(right).filter((id) => !UNMOVABLE.has(id) && (staysOn(id) ?? 'right') === 'right' && !l.includes(id))
      return { left: l, right: r }
    }
  } catch {
    // Unreadable: as out of the box.
  }
  return { left: [], right: [] }
}

let current = read()

function write(next: Saved) {
  current = next
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const listener of listeners) listener()
}

/** Rereads the saved sides, for tests that clear storage. */
export function reloadSides() {
  current = read()
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => current

export function useSides(): Saved {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** The side a panel's id sits on: where the user put it, else its home. */
export const sideOf = (id: string, home: Side = 'right', saved: Saved = current): Side =>
  saved.left.includes(id) ? 'left' : saved.right.includes(id) ? 'right' : home

/** The movable icons of the open chat: its extension tabs (on the right out of the box) and its launchers. */
export function sideItems(panels: PanelTab[], hasChat: boolean): SideItem[] {
  const items: SideItem[] = []
  for (const p of panels) {
    const id = extensionTabId(p.extension, p.id)
    // A popup isn't a tab; it opens from its launcher (and its keys). A panel that asks for no tab has none. Tabs need
    // a chat to show in.
    // A header button (placement 'header') has no icon here: it's in the chat's header.
    if (p.placement === 'header') continue
    if (p.placement !== 'popup' && p.tab !== false) {
      if (hasChat) items.push({ id, label: p.title, icon: p.icon, kind: 'tab', home: 'right' })
    }
    else if (p.launcher) items.push({ id, label: p.title, icon: p.icon, kind: 'launcher', home: 'left' })
  }
  return items
}

/**
 * Each side's movable icons, in order: the ones the user placed there as they placed them, with the rest at home slotted
 * in where they'd sit out of the box (after the nearest icon before them in `items` that's already there, else first),
 * then grouped with tabs before launchers.
 */
export function arrange(items: SideItem[], saved: Saved = current): Record<Side, SideItem[]> {
  const byId = new Map(items.map((i) => [i.id, i]))
  const one = (side: Side) => {
    const list = saved[side].map((id) => byId.get(id)).filter((i): i is SideItem => !!i)
    items.forEach((item, at) => {
      if (item.home !== side || sideOf(item.id, item.home, saved) !== side || saved[side].includes(item.id)) return
      const before = items.slice(0, at).findLast((i) => list.includes(i))
      list.splice(before ? list.indexOf(before) + 1 : 0, 0, item)
    })
    return byKind(list)
  }
  return { left: one('left'), right: one('right') }
}

/**
 * What the store holds once a side's order is reset: icons moved over from the other side stay on it (after its own),
 * everything else goes back to its place out of the box.
 */
function resetSaved(items: SideItem[], side: Side, saved: Saved): Saved {
  const kept = saved[side].filter((id) => {
    const item = items.find((i) => i.id === id)
    return !!item && item.home !== side
  })
  return { ...saved, [side]: kept }
}

/** Whether a side's icons sit in another order than they would out of the box (Reset order shows only then). */
export function sideReordered(items: SideItem[], side: Side, saved: Saved = current): boolean {
  const ids = (s: Saved) => arrange(items, s)[side].map((i) => i.id).join('\n')
  return ids(saved) !== ids(resetSaved(items, side, saved))
}

/** Whether either sidebar keeps an order of its own: Settings → Appearance → Icons offers Reset order only then. */
export const sidesMoved = (saved: Saved = current) => saved.left.length > 0 || saved.right.length > 0

/** Puts every icon back on its own side, in its order out of the box (Settings → Appearance → Icons, Reset order). */
export function resetAllSides() {
  if (sidesMoved()) write({ left: [], right: [] })
}

/** Puts a side's icons back in their order out of the box; icons moved over from the other side stay. */
export function resetSide(items: SideItem[], side: Side) {
  if (sideReordered(items, side)) write(resetSaved(items, side, current))
}

/**
 * Moves a panel's icon to `side`, at `index` among that side's movable icons as shown (the end of its kind without
 * one), kept among icons of its own kind. Fixed icons and ids the chat doesn't have don't move. The whole shown order of
 * both sides is saved, so nothing else jumps; ids not shown in this chat (a hidden icon, a turned-off extension's, the
 * Inbox from the right sidebar) keep their saved slots among them.
 */
export function movePanel(items: SideItem[], id: string, side: Side, index?: number) {
  const item = items.find((i) => i.id === id)
  if (UNMOVABLE.has(id) || !item || (staysOn(id) ?? side) !== side) return
  const shown = arrange(items)
  const shownIds = (s: Side) => shown[s].map((i) => i.id).filter((i) => i !== id)
  const target = shownIds(side)
  const tabs = shown[side].filter((i) => i.id !== id && i.kind === 'tab').length
  const [low, high] = item.kind === 'tab' ? [0, tabs] : [tabs, target.length]
  target.splice(Math.max(low, Math.min(index ?? high, high)), 0, id)
  const other = otherSide(side)
  write({ [side]: keepSlots(current[side], target, items), [other]: keepSlots(current[other], shownIds(other), items) } as Saved)
}

/**
 * A side's saved ids with the shown ones (those in `items`) in their new order, each in a slot a shown id held, and the
 * others (not in this chat, or hidden) where they were. Shown ids not saved before go at the end.
 */
export function keepSlots(saved: readonly string[], shown: readonly string[], items: SideItem[]): string[] {
  const known = new Set(items.map((i) => i.id))
  const queue = [...shown]
  const out: string[] = []
  for (const id of saved) {
    if (!known.has(id)) out.push(id)
    else if (queue.length) out.push(queue.shift()!)
  }
  return [...out, ...queue]
}
