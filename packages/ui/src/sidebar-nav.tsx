import { useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react'
import { ContextMenu } from 'radix-ui'
import { ALWAYS_SHOWN } from './icon-visibility.ts'
import { useDrag } from './panel-drag.ts'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { PanelIcon } from './panel-icons.tsx'
import type { Side } from './panel-sides.ts'
import { HideMenu, PanelTabs, type TabEntry } from './panel-tabs.tsx'
import { formatBinding } from './shortcuts.ts'

/**
 * How each sidebar shows its way around (Settings → Appearance → Sidebar navigation): "list", labelled rows with their
 * keys, or "icons", a compact row of icon buttons with names and keys in hints. The left sidebar's are its launchers
 * (Artifacts, Research, Notes, …) under Home; the right's are its panel tabs (Context, Git, Plan, …). Out of the box
 * each keeps the look it had: the left a list, the right icons. Kept in this window's localStorage, like the other
 * appearance choices.
 */
export type NavStyle = 'list' | 'icons'
export const NAV_DEFAULTS: Record<Side, NavStyle> = { left: 'list', right: 'icons' }
export const NAV_STYLE_KEY = 'kothar.sidebarNav'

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

type SidebarNavProps = {
  side: Side
  entries: TabEntry[]
  // The open tab, for tabs (entries without `open`); launchers are never open.
  active?: string
  choose?: (id: string) => void
  // Moves an icon along the row (icons only; a list doesn't drag).
  move?: (id: string, side: Side, index: number) => void
  // Hides an entry (right-click → Hide icon), which Settings → Appearance → Icons undoes.
  hide?: (id: string) => void
}

/**
 * A sidebar's navigation in the style chosen for that side: the same entries, as labelled rows (NavRows) or as the
 * icon row (PanelTabs). Both sidebars use this, so they look and behave alike.
 */
export function SidebarNav({ side, entries, active = '', choose = () => {}, move, hide }: SidebarNavProps) {
  const style = useNavStyle(side)
  if (!entries.length) return null
  if (style === 'icons') return <PanelTabs tabs={entries} active={active} choose={choose} side={side} move={move} hide={hide} />
  return <NavRows side={side} entries={entries} active={active} choose={choose} hide={hide} />
}

/**
 * Entries as rows: icon, name, a count, and the keys, right-aligned. A tab's row is lit while it's open; a launcher's
 * opens its popup. ↑/↓ move focus between rows.
 */
export function NavRows({ side, entries, active, choose, hide }: Required<Pick<SidebarNavProps, 'side' | 'entries' | 'active' | 'choose'>> & {
  hide?: (id: string) => void
}) {
  const tabs = entries.some((e) => !e.open)
  const onKeyDown = (e: KeyboardEvent<HTMLElement>) => {
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0
    if (!step) return
    const rows = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-nav-row]')]
    const at = rows.indexOf(document.activeElement as HTMLElement)
    if (at < 0) return
    e.preventDefault()
    rows[(at + step + rows.length) % rows.length]?.focus()
  }
  return (
    <div
      role={tabs ? 'tablist' : 'group'}
      aria-orientation={tabs ? 'vertical' : undefined}
      aria-label={side === 'left' ? 'Open' : 'Panel'}
      className="relative isolate flex shrink-0 flex-col gap-1"
      data-nav-rows={side}
      onKeyDown={onKeyDown}
    >
      <HoverGlide className="bg-raised" />
      {entries.map((entry) => {
        const launcher = !!entry.open
        const selected = !launcher && entry.id === active
        const row = (
          <button
            key={entry.id}
            type="button"
            role={launcher ? undefined : 'tab'}
            aria-selected={launcher ? undefined : selected}
            aria-haspopup={launcher ? 'dialog' : undefined}
            aria-label={entry.name ?? entry.label}
            data-nav-row={entry.id}
            data-launcher={launcher ? entry.id : undefined}
            {...GLIDE_ROW}
            className="flex h-28 min-w-0 shrink-0 items-center gap-8 rounded px-8 text-left text-muted transition-colors hover:text-text aria-selected:bg-raised aria-selected:text-text"
            onClick={() => (entry.open ? entry.open() : choose(entry.id))}
          >
            <PanelIcon icon={entry.icon} title={entry.label} />
            <span className="min-w-0 flex-1 truncate" data-launcher-name>
              {entry.label}
            </span>
            {!!entry.badge && (
              <span aria-hidden="true" className="shrink-0 rounded-full bg-amber/15 px-6 text-xs text-amber tabular-nums" data-badge>
                {entry.badge > 99 ? '99+' : entry.badge}
              </span>
            )}
            {entry.keys && <kbd className="shrink-0 font-mono text-xs text-faint">{formatBinding(entry.keys)}</kbd>}
          </button>
        )
        if (!hide || ALWAYS_SHOWN.has(entry.id)) return row
        return (
          <HideMenu key={entry.id} label={entry.label} hide={() => hide(entry.id)}>
            <ContextMenu.Trigger asChild>{row}</ContextMenu.Trigger>
          </HideMenu>
        )
      })}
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
  hide?: (id: string) => void
  // The sidebar's close button, while it's shown over the chat.
  toggle?: ReactNode
  // How the tabs show; the left sidebar's tab bar is always icons (its List/Icons choice is for its launchers).
  style?: NavStyle
}

/**
 * The top of a sidebar: its tabs, as the icon row in a 44px bar (with the close button at its end), or as labelled rows
 * under it. Both sidebars use it, so the one-tab rule and the two styles behave the same on each side.
 */
export function SidebarTabBar({ side, bar, tabs, active, choose, move, hide, toggle, style = 'icons' }: SidebarTabBarProps) {
  const pad = side === 'left' ? 'px-12' : 'pr-12 pl-20'
  if (!bar && !toggle) return null
  if (style === 'list') {
    return (
      <>
        {toggle && <header className={`flex h-44 shrink-0 items-center justify-end border-b ${pad}`}>{toggle}</header>}
        {bar && (
          <nav aria-label={side === 'left' ? 'Left sidebar tabs' : 'Right sidebar tabs'} className={`shrink-0 border-b py-6 ${side === 'left' ? 'px-8' : 'px-12'}`} data-tab-rows={side}>
            <NavRows side={side} entries={tabs} active={active} choose={choose} hide={hide} />
          </nav>
        )}
      </>
    )
  }
  return (
    <header className={`flex h-44 shrink-0 items-center ${bar ? 'justify-between' : 'justify-end'} gap-8 border-b ${pad}`} data-tab-bar={side}>
      {bar && <PanelTabs tabs={tabs} active={active} choose={choose} side={side} move={move} hide={hide} />}
      {toggle}
    </header>
  )
}

/** The choices as Settings → Appearance lists them. */
export const NAV_STYLE_CHOICES: { value: NavStyle; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'icons', label: 'Icons' },
]
