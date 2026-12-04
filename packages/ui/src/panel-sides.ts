import { useSyncExternalStore } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { INBOX_ID } from './inbox.ts'
import { extensionTabId } from './panel-tab.ts'

/**
 * Which sidebar each panel's icon sits in, and in what order. Each sidebar's icon row starts with a fixed icon that
 * never moves: Spaces on the left, General on the right; the left row's Inbox is fixed too, first among its launchers.
 * Every row holds its tabs, then its launchers. Everything else can be moved along its row, within its kind, or dragged
 * onto the other side's (panel-drag.ts).
 *
 * Out of the box a panel sits where it always has: tabs (Context and extension tabs) on the right, launchers (panels
 * with `launcher: true`, such as Notes) on the left. What the user moved is kept in this window's localStorage, like
 * the other panel preferences, as each side's order of ids. Ids of panels this chat doesn't have (another space's, or
 * a removed extension's) are kept but ignored, so they come back where they were if the panel does.
 */
export type Side = 'left' | 'right'

export const FIXED: Record<Side, string> = { left: 'spaces', right: 'context' }
// Icons no saved order holds and no drag moves.
// Context (FIXED.right) is the right's first tab and can't be hidden, but moves like any tab.
const UNMOVABLE = new Set([FIXED.left, INBOX_ID])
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
      const l = list(left).filter((id) => !UNMOVABLE.has(id))
      // An id saved on both sides (a hand-edited store) counts on the left only.
      const r = list(right).filter((id) => !UNMOVABLE.has(id) && !l.includes(id))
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

/**
 * The movable icons of the open chat: Context, its extension tabs (as the right sidebar has always shown them), and
 * its launchers.
 */
export function sideItems(panels: PanelTab[], hasChat: boolean): SideItem[] {
  const items: SideItem[] = [{ id: 'context', label: 'Context', icon: 'book', kind: 'tab', home: 'right' }]
  for (const p of panels) {
    const id = extensionTabId(p.extension, p.id)
    // A popup isn't a tab; it opens from its launcher (and its keys). A panel that asks for no tab has none. Tabs need
    // a chat to show in.
    // A Context section (placement 'context') draws inside the Context tab: no icon of its own.
    // Nor does a header button (placement 'header'): it's in the chat's header.
    if (p.placement === 'context' || p.placement === 'header') continue
    if (p.placement !== 'popup' && p.tab !== false) {
      if (hasChat) items.push({ id, label: p.title, icon: p.icon, kind: 'tab', home: 'right' })
    }
    else if (p.launcher) items.push({ id, label: p.title, icon: p.icon, kind: 'launcher', home: 'left' })
  }
  return items
}

/**
 * Each side's movable icons, in order: the ones the user placed there as they placed them, then the rest at home, with
 * its tabs before its launchers.
 */
export function arrange(items: SideItem[], saved: Saved = current): Record<Side, SideItem[]> {
  const byId = new Map(items.map((i) => [i.id, i]))
  const placed = (side: Side) => saved[side].map((id) => byId.get(id)).filter((i): i is SideItem => !!i)
  const unplaced = (side: Side) => items.filter((i) => i.home === side && sideOf(i.id, i.home, saved) === side && !saved[side].includes(i.id))
  return { left: byKind([...placed('left'), ...unplaced('left')]), right: byKind([...placed('right'), ...unplaced('right')]) }
}

/**
 * Moves a panel's icon to `side`, at `index` among that side's movable icons as shown (the end of its kind without
 * one), kept among icons of its own kind. Fixed icons and ids the chat doesn't have don't move. The whole shown order of both sides is saved, so nothing else
 * jumps; ids not shown in this chat keep their saved places after it.
 */
export function movePanel(items: SideItem[], id: string, side: Side, index?: number) {
  const item = items.find((i) => i.id === id)
  if (UNMOVABLE.has(id) || !item) return
  const shown = arrange(items)
  const shownIds = (s: Side) => shown[s].map((i) => i.id).filter((i) => i !== id)
  const target = shownIds(side)
  const tabs = shown[side].filter((i) => i.id !== id && i.kind === 'tab').length
  const [low, high] = item.kind === 'tab' ? [0, tabs] : [tabs, target.length]
  target.splice(Math.max(low, Math.min(index ?? high, high)), 0, id)
  const rest = (s: Side, list: string[]) => current[s].filter((i) => i !== id && !list.includes(i) && !items.some((it) => it.id === i))
  const other = otherSide(side)
  const otherList = shownIds(other)
  write({ [side]: [...target, ...rest(side, target)], [other]: [...otherList, ...rest(other, otherList)] } as Saved)
}
