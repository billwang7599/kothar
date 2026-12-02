import { useSyncExternalStore } from 'react'
import type { PanelTab } from '@kothar/core/shared'
import { INBOX_ID } from './inbox.ts'
import { extensionTabId, useSideTab } from './panel-tab.ts'
import { FIXED, type Kind, type Side } from './panel-sides.ts'

/**
 * Which icons the sidebars' icon rows show (Settings → Appearance → Icons). A hidden icon only leaves its row: its
 * panel still opens from ⌘P, links and its shortcut, and an open tab whose icon is hidden stays in the row until
 * another tab is chosen. Kept in this window's localStorage, like the other panel preferences, by the icon's stable id
 * (`context`, `inbox`, `extension:<extension>/<panel>`), never its label. Saved ids no icon has any more are ignored.
 */

/**
 * Each icon's default. Anything not listed here is shown, so a new extension's icon shows until it's hidden. To hide one
 * by default, set it to false here.
 */
export const ICON_DEFAULTS: Record<string, boolean> = {
  context: true,
  [INBOX_ID]: true,
  // The Inspector's Activity log: a debugging view most people never open, so it starts hidden. ⌘P still opens it.
  [extensionTabId('inspector', 'activity')]: false,
}

/** Icons that are the only way into their view, so they always show: Spaces (the chat list) and General. */
export const ALWAYS_SHOWN = new Set<string>([FIXED.left, FIXED.right])

type Choices = Record<string, boolean>
const KEY = 'kothar.iconsShown'
const listeners = new Set<() => void>()

function read(): Choices {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? '{}')
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return {}
    return Object.fromEntries(Object.entries(saved).filter((e): e is [string, boolean] => typeof e[1] === 'boolean'))
  } catch {
    return {}
  }
}

let current = read()

function write(next: Choices) {
  current = next
  localStorage.setItem(KEY, JSON.stringify(next))
  for (const listener of listeners) listener()
}

/** Rereads the saved choices, for tests that clear storage. */
export function reloadIconChoices() {
  current = read()
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => current

export function useIconChoices(): Choices {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Whether a row shows the icon: always for Spaces and General, else the user's choice, else its default. */
export function iconShown(id: string, choices: Choices = current): boolean {
  if (ALWAYS_SHOWN.has(id)) return true
  return choices[id] ?? ICON_DEFAULTS[id] ?? true
}

export function showIcon(id: string, shown: boolean) {
  if (ALWAYS_SHOWN.has(id)) return
  write({ ...current, [id]: shown })
}

/** Shows every icon, including those hidden by default. */
export function showAllIcons() {
  write(Object.fromEntries(Object.entries(ICON_DEFAULTS).filter(([, shown]) => !shown).map(([id]) => [id, true])))
}

/**
 * The entries a row draws: those shown, plus the open tab (hidden or not, so an open panel never loses its place until
 * it's closed) and the Inbox while cards wait in it (its badge is how they're noticed).
 */
export function rowEntries<T extends { id: string; badge?: number }>(entries: T[], active: string, choices: Choices = current): T[] {
  return entries.filter((e) => e.id === active || iconShown(e.id, choices) || (e.id === INBOX_ID && !!e.badge))
}

/**
 * The movable icons both rows draw (shown ones, and either sidebar's open tab), for moving: a drop's index counts only
 * the icons in the row.
 */
export function useRowItems<T extends { id: string }>(items: T[]): T[] {
  const choices = useIconChoices()
  const left = useSideTab('left')
  const right = useSideTab('right')
  return items.filter((i) => i.id === left || i.id === right || iconShown(i.id, choices))
}

/** One icon as Settings lists it. */
export type KnownIcon = { id: string; label: string; icon?: string; extension?: string; kind: Kind; home: Side }

const CORE_ICONS: KnownIcon[] = [
  { id: FIXED.left, label: 'Spaces', icon: 'chat', kind: 'tab', home: 'left' },
  { id: INBOX_ID, label: 'Inbox', icon: 'inbox', kind: 'launcher', home: 'left' },
  { id: FIXED.right, label: 'General', icon: 'sliders', kind: 'tab', home: 'right' },
  { id: 'context', label: 'Context', icon: 'book', kind: 'tab', home: 'right' },
]

/** The icon a panel puts in a row, if any: a tab (unless it asks for none) or a launcher. */
export function panelIcon(p: PanelTab): KnownIcon | undefined {
  const id = extensionTabId(p.extension, p.id)
  const base = { id, label: p.title, ...(p.icon && { icon: p.icon }), extension: p.extension }
  if (p.placement === 'context') return undefined
  if (p.placement !== 'popup' && p.tab !== false) return { ...base, kind: 'tab', home: 'right' }
  if (p.launcher) return { ...base, kind: 'launcher', home: 'left' }
  return undefined
}

// Extension icons seen in any chat, so Settings can list them with no chat open. Kept, like the choices, in this
// window's localStorage; Settings lists only those of extensions that are on.
const SEEN_KEY = 'kothar.iconsSeen'
let seen: KnownIcon[] = readSeen()
const seenListeners = new Set<() => void>()

function readSeen(): KnownIcon[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved.filter(
      (i): i is KnownIcon =>
        !!i && typeof i === 'object' && typeof i.id === 'string' && typeof i.label === 'string' && typeof i.extension === 'string',
    )
  } catch {
    return []
  }
}

/** Notes the open chat's panels' icons, so Settings lists them. */
export function rememberPanelIcons(panels: readonly PanelTab[]) {
  const next = [...seen]
  let changed = false
  for (const p of panels) {
    const icon = panelIcon(p)
    if (!icon) continue
    const at = next.findIndex((i) => i.id === icon.id)
    if (at >= 0 && JSON.stringify(next[at]) === JSON.stringify(icon)) continue
    if (at >= 0) next[at] = icon
    else next.push(icon)
    changed = true
  }
  if (!changed) return
  seen = next
  localStorage.setItem(SEEN_KEY, JSON.stringify(next))
  for (const listener of seenListeners) listener()
}

/** Forgets the extension icons seen, for tests. */
export function forgetPanelIcons() {
  seen = readSeen()
  for (const listener of seenListeners) listener()
}

const onSeen = (listener: () => void) => {
  seenListeners.add(listener)
  return () => seenListeners.delete(listener)
}

/**
 * Every icon Settings lists: the core's, then each extension's as seen, of extensions that are on (`enabled`: an
 * extension id's on/off; ids it doesn't know are dropped too), in extension order.
 */
export function useKnownIcons(enabled: (extension: string) => boolean): KnownIcon[] {
  const all = useSyncExternalStore(onSeen, () => seen, () => seen)
  return [...CORE_ICONS, ...all.filter((i) => i.extension && enabled(i.extension))]
}
