import { createContext, useContext, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { Hint } from './controls.tsx'
import { useDrag } from './panel-drag.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { PanelIcon } from './panel-icons.tsx'
import type { Side } from './panel-sides.ts'
import { PanelTabs, type TabEntry } from './panel-tabs.tsx'
import { ROW_ARIA_SELECTED, ROW_SELECTED } from './row-states.ts'
import { moveRowKeys as moveKeysFor, placeAmong, useReorderRows, type ReorderItem } from './reorder.ts'
import { Keys } from './shortcuts-page.tsx'
import { isMac } from './shortcuts.ts'

/**
 * How each sidebar shows its way around (Settings → Appearance → Sidebar navigation): "list", labelled rows with their
 * keys, or "icons", a compact row of icon buttons with names and keys in hints. The left sidebar's are its launchers
 * (Artifacts, Research, Notes, …) above Home; the right's are its panel tabs (Context, Git, Plan, …). Out of the box
 * each keeps the look it had: the left a list, the right icons. Kept in this window's localStorage, like the other
 * appearance choices.
 */
export type NavStyle = 'list' | 'icons'
const NAV_DEFAULTS: Record<Side, NavStyle> = { left: 'list', right: 'icons' }
export const NAV_STYLE_KEY = 'kothar.sidebarNav'

// The open tab row looks like every open row (row-states.ts): lifted, with the accent edge. It used to take only
// the fill the hover wash had too, so hovering Inbox looked the same as having it open. The Marketplace's open row is
// marked the same way, so it's the same classes (spelled out there, where Tailwind finds them whole).
export const OPEN_TAB = ROW_ARIA_SELECTED

const listeners = new Set<() => void>()

function read(): Record<Side, NavStyle> {
  const style = (v: unknown, side: Side): NavStyle => (v === 'list' || v === 'icons' ? v : NAV_DEFAULTS[side])
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(NAV_STYLE_KEY) ?? 'null')
    if (saved && typeof saved === 'object') {
      const { left, right } = saved as Record<string, unknown>
      return { left: style(left, 'left'), right: style(right, 'right') }
    }
  } catch {
    // Unreadable: as out of the box.
  }
  return { ...NAV_DEFAULTS }
}

let current = read()

export function setNavStyle(side: Side, style: NavStyle) {
  current = { ...current, [side]: style }
  localStorage.setItem(NAV_STYLE_KEY, JSON.stringify(current))
  for (const listener of listeners) listener()
}

/** Rereads the saved choice, for tests that clear storage. */
export function reloadNavStyle() {
  current = read()
  for (const listener of listeners) listener()
}

export function useNavStyle(side: Side): NavStyle {
  return useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    () => current[side],
  )
}

/**
 * The left sidebar's list as one Tab stop (UI-09, Apple and Raycast lists): its rows (launchers, Home, groups, spaces,
 * New space) each take tabIndex -1 but one, the stop, which Tab lands on; ↑/↓, Home and End move between them
 * (ChatNav's keys). `stop` is the row last focused, or the open chat's when none is; `focus` makes a row the stop, and
 * `lost` lets go of a row that left the list, so the stop never points at nothing.
 */
export type Roving = { stop: string; focus: (key: string) => void; lost: (key: string) => void }
export const RovingContext = createContext<Roving | null>(null)

/**
 * A row's part in the one-stop list: its tabIndex and focus handler for the row's button, and the ref that frees the stop
 * when the row goes. Put the ref on an element inside the button, never on a button wrapped in a hint: the hint's trigger
 * composes refs anew on each render, so their cleanup would run every time.
 */
export function useRoving(key: string | undefined) {
  const roving = useContext(RovingContext)
  const refs = useStopRefs()
  if (!roving || !key) return undefined
  return { props: stopProps(roving, key), ref: stopRef(refs, roving, key) }
}

/** A row's tabIndex and focus handler in the list's one Tab stop, and the key ChatNav's keys find it by. */
export const stopProps = (roving: Roving, key: string) => ({ tabIndex: roving.stop === key ? 0 : -1, onFocus: () => roving.focus(key), 'data-roving': key })

type StopRefs = Map<string, (el: HTMLElement | null) => () => void>
// One ref callback per key for the row's life, so React runs its cleanup (freeing the stop) only when the row leaves.
const useStopRefs = () => useState<StopRefs>(() => new Map())[0]
function stopRef(refs: StopRefs, { lost }: Roving, key: string) {
  let ref = refs.get(key)
  if (!ref) refs.set(key, (ref = () => () => lost(key)))
  return ref
}

type SidebarNavProps = {
  side: Side
  entries: TabEntry[]
  // The open tab, for tabs (entries without `open`). A launcher says itself when it's what shows (`current`).
  active?: string
  choose?: (id: string) => void
  // Moves an entry to a place among the side's movable entries shown here (less itself): dragged, or ⌥ and the arrows.
  move?: (id: string, side: Side, index: number) => void
}

/**
 * A sidebar's navigation in the style chosen for that side: the same entries, as labelled rows (NavRows) or as the
 * icon row (PanelTabs). Both sidebars use this, so they look and behave alike.
 */
export function SidebarNav({ side, entries, active = '', choose = () => {}, move }: SidebarNavProps) {
  const style = useNavStyle(side)
  if (!entries.length) return null
  if (style === 'icons') return <PanelTabs tabs={entries} active={active} choose={choose} side={side} move={move} />
  return <NavRows side={side} entries={entries} active={active} choose={choose} move={move} />
}

/** The words that say how to move a row from the keyboard, as this platform spells the keys. */
export const moveRowKeys = (mac = isMac()) => moveKeysFor(mac)

/**
 * Entries as rows: icon, name and a count, with the keys in the row's hint (on hover or keyboard focus), never as text
 * on the row. A tab's row is lit while it's open, as the Inbox's is while the main area shows it; any other launcher's
 * opens its popup. ↑/↓ move focus between rows. With `move`, a movable row can be put elsewhere among the rows of its
 * kind: dragged (it lifts and the rows it passes slide aside, reorder.ts, as every list does) or ⌥↑ / ⌥↓. Settings →
 * Appearance → Icons puts the order back and hides icons; there's no right-click. A row's keys go with it.
 */
export function NavRows({ side, entries, active, choose, move }: Required<Pick<SidebarNavProps, 'side' | 'entries' | 'active' | 'choose'>> & {
  move?: (id: string, side: Side, index: number) => void
}) {
  const tabs = entries.some((e) => !e.open)
  // In the left sidebar's list the rows are part of its one Tab stop, and its keys move between them (ChatNav).
  const roving = useContext(RovingContext)
  // Each launcher's ref frees the list's Tab stop if that launcher is hidden or goes.
  const refs = useStopRefs()
  const rows: ReorderItem[] = move ? entries.filter((e) => e.movable).map((e) => ({ id: e.id, label: e.label, group: e.open ? 'launcher' : 'tab' })) : []
  const mover = useReorderRows(rows, (id, to) => {
    const index = placeAmong(rows, id, to.index)
    if (index !== null) move?.(id, side, index)
  })
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    if (roving || e.altKey || e.metaKey || e.ctrlKey) return
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const els = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-nav-row]')]
    const at = els.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    els[(at + step + els.length) % els.length]?.focus()
  }
  return (
    <div
      role={tabs ? 'tablist' : 'group'}
      aria-orientation={tabs ? 'vertical' : undefined}
      aria-label={side === 'left' ? 'Open' : 'Panel'}
      className="relative isolate flex shrink-0 flex-col gap-1"
      data-nav-rows={side}
      data-reorder
      onKeyDown={onKeyDown}
    >
      {/* Half the open row's fill, as every list's hover (row-states.ts): a full --raised wash made a hovered tab look open. */}
      <HoverGlide />
      {entries.map((entry) => {
        const launcher = !!entry.open
        const selected = !launcher && entry.id === active
        const movable = rows.some((r) => r.id === entry.id)
        const key = `launch:${entry.id}`
        const row = (
          // Under the row's end, inside the sidebar: to its right, the top rows' keys covered the chat's title.
          <Hint key={entry.id} text={entry.keys && <Keys binding={entry.keys} />} side="bottom" align="end">
            <button
              type="button"
              role={launcher ? undefined : 'tab'}
              aria-selected={launcher ? undefined : selected}
              aria-haspopup={launcher && entry.current === undefined ? 'dialog' : undefined}
              aria-current={entry.current ? 'page' : undefined}
              aria-label={entry.name ?? entry.label}
              aria-keyshortcuts={movable ? 'Alt+ArrowUp Alt+ArrowDown' : undefined}
              aria-description={movable ? moveRowKeys() : undefined}
              data-nav-row={entry.id}
              data-launcher={launcher ? entry.id : undefined}
              data-movable={movable ? '' : undefined}
              data-reorder-row={movable ? entry.id : undefined}
              {...(movable && mover.row(entry.id))}
              {...GLIDE_ROW}
              className={`flex h-28 min-w-0 shrink-0 items-center gap-8 rounded px-8 text-left ${entry.current ? ROW_SELECTED : 'text-muted'} transition-[background-color,color,box-shadow] select-none hover:text-text ${OPEN_TAB} data-dragging:cursor-grabbing data-dragging:text-text`}
              onClick={() => (entry.open ? entry.open() : choose(entry.id))}
              {...(movable && { ...mover.handlers(entry.id), onKeyDown: mover.onKeyDown(entry.id) })}
              {...(roving && stopProps(roving, key))}
            >
              <PanelIcon icon={entry.icon} title={entry.label} />
              {/* The stop's ref sits on the name, not the button: the hint's trigger composes the button's ref anew on
                  each render, which would run its cleanup (and free the stop) every time. */}
              <span ref={roving ? stopRef(refs, roving, key) : undefined} className="min-w-0 flex-1 truncate" data-launcher-name>
                {entry.label}
              </span>
              {!!entry.badge && (
                <span aria-hidden="true" className="shrink-0 rounded-full bg-amber/15 px-6 text-xs text-amber tabular-nums" data-badge>
                  {entry.badge > 99 ? '99+' : entry.badge}
                </span>
              )}
              {entry.mark && !entry.badge && <span aria-hidden="true" className="mr-6 size-6 shrink-0 rounded-full bg-accent" data-mark />}
            </button>
          </Hint>
        )
        return row
      })}
      <span role="status" aria-live="polite" className="sr-only">
        {mover.said}
      </span>
    </div>
  )
}

/**
 * Whether a sidebar's tab bar shows: with two tabs or more to pick from (or a launcher in it), and while a tab is
 * dragged from the other sidebar, so it has somewhere to land. With one tab there's nothing to pick, so the bar is
 * hidden and that tab's view fills the sidebar.
 */
export function useTabBarShown(side: Side, entries: TabEntry[]): boolean {
  const drag = useDrag()
  return tabBarShown(entries) || (!!drag && drag.kind === 'tab' && drag.from !== side)
}

export const tabBarShown = (entries: TabEntry[]) => entries.filter((e) => !e.open).length >= 2 || entries.some((e) => e.open)

type SidebarTabBarProps = {
  side: Side
  // Whether the tabs show (useTabBarShown); without them the bar holds only `toggle`.
  bar: boolean
  tabs: TabEntry[]
  active: string
  choose: (id: string) => void
  move?: (id: string, side: Side, index: number) => void
  // The sidebar's close button, while it's shown over the chat.
  toggle?: ReactNode
  // How the tabs show; the left sidebar's tab bar is always icons (its List/Icons choice is for its launchers).
  style?: NavStyle
}

/**
 * The top of a sidebar: its tabs, as the icon row in a 44px bar (with the close button at its end), or as labelled rows
 * under it. Both sidebars use it, so the one-tab rule and the two styles behave the same on each side.
 */
export function SidebarTabBar({ side, bar, tabs, active, choose, move, toggle, style = 'icons' }: SidebarTabBarProps) {
  const pad = side === 'left' ? 'px-12' : 'pr-12 pl-20'
  if (!bar && !toggle) return null
  if (style === 'list') {
    return (
      <>
        {toggle && <header className={`flex h-44 shrink-0 items-center justify-end border-b ${pad}`}>{toggle}</header>}
        {bar && (
          <nav aria-label={side === 'left' ? 'Left sidebar tabs' : 'Right sidebar tabs'} className={`shrink-0 border-b py-6 ${side === 'left' ? 'px-8' : 'px-12'}`} data-tab-rows={side}>
            <NavRows side={side} entries={tabs} active={active} choose={choose} move={move} />
          </nav>
        )}
      </>
    )
  }
  return (
    <header className={`flex h-44 shrink-0 items-center ${bar ? 'justify-between' : 'justify-end'} gap-8 border-b ${pad}`} data-tab-bar={side}>
      {bar && <PanelTabs tabs={tabs} active={active} choose={choose} side={side} move={move} />}
      {toggle}
    </header>
  )
}

/** The choices as Settings → Appearance lists them. */
export const NAV_STYLE_CHOICES: { value: NavStyle; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'icons', label: 'Icons' },
]
