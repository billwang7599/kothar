import { useSyncExternalStore } from 'react'
import { type Side, sideOf } from './panel-sides.ts'
import { computerKey } from './computer-key.ts'

/**
 * Which tab each sidebar shows. The right: an extension's panel as `extension:<extension>/<panel>`, or none saved yet
 * (right-sidebar.tsx picks one with something in it); the left: spaces, or a panel the user moved there (panel-sides.ts). Kept in localStorage, and shared
 * so a note in the chat can open its extension's panel.
 *
 * Each space remembers its own tab per side (SPACE_KEY, by space id): a coding space comes back to Git, a research one
 * to Memory. A subagent's chat reads and writes its top-level space's. The plain keys hold the last tab chosen anywhere,
 * which a space with nothing saved (a new one, or any from before per-space tabs) opens on, so it never starts blank.
 * A saved tab whose panel is gone stays saved; the sidebars show their first tab meanwhile.
 */
const KEYS: Record<Side, string> = { right: 'kothar.panelTab', left: 'kothar.leftPanelTab' }
export const SPACE_KEY = computerKey('kothar.spaceTabs')
// Spaces remembered at most; the oldest chosen go first. Deleted spaces leave sooner (pruneSpaceTabs).
const MAX_SPACES = 200
type SpaceTabs = Record<string, Partial<Record<Side, string>>>
const listeners = new Set<() => void>()

export const extensionTabId = (extension: string, panel: string) => `extension:${extension}/${panel}`

/** The top-level space a chat sits in: itself, or a subagent's topmost parent. */
export function spaceOf(chats: { id: string; parentId?: string }[], chatId: string): string {
  let id = chatId
  for (let i = 0; i < 32; i++) {
    const parent = chats.find((c) => c.id === id)?.parentId
    if (parent === undefined) return id
    id = parent
  }
  return id
}

// Parsed once per stored string, so snapshots don't parse on every draw.
let cachedRaw: string | null = null
let cached: SpaceTabs = {}
function readSpaces(): SpaceTabs {
  const raw = localStorage.getItem(SPACE_KEY)
  if (raw === cachedRaw) return cached
  cachedRaw = raw
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    cached = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as SpaceTabs) : {}
  } catch {
    cached = {}
  }
  return cached
}

function writeSpaces(spaces: SpaceTabs) {
  const ids = Object.keys(spaces)
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_SPACES))) delete spaces[id]
  localStorage.setItem(SPACE_KEY, JSON.stringify(spaces))
}

// The space open in the window, for tabs chosen from outside a sidebar (a shortcut, a note in the chat,
// host.showPanel). Set while the app draws; only read when something is chosen.
let currentSpace: string | undefined

/** Which space a tab chosen without one belongs to: the open chat's (spaceOf). */
export const selectTabSpace = (space: string | undefined) => {
  currentSpace = space
}

/** Shows a tab in the sidebar it sits in, and returns which one that is (so the caller can open that sidebar). */
export function choosePanelTab(id: string, space = currentSpace): Side {
  const side = sideOf(id)
  chooseSideTab(side, id, space)
  return side
}

let openSide: (side: Side) => void = () => {}

/** Who opens a sidebar (or its sheet) for showPanelTab: the app registers its own at startup. */
export function setSideOpener(open: (side: Side) => void) {
  openSide = open
}

/** Shows a tab and opens the sidebar it sits in, wherever the user moved it: Change…, the header chips, host.showPanel. */
export function showPanelTab(id: string) {
  openSide(choosePanelTab(id))
}

/** Shows a tab on one side for a space (by default the open one), and makes it the last tab chosen anywhere. */
export function chooseSideTab(side: Side, id: string, space = currentSpace) {
  localStorage.setItem(KEYS[side], id)
  if (space !== undefined) {
    const spaces = { ...readSpaces() }
    // Chosen last, kept longest (writeSpaces drops from the front).
    const { [space]: was, ...rest } = spaces
    writeSpaces({ ...rest, [space]: { ...was, [side]: id } })
  }
  for (const listener of listeners) listener()
}

/** Forgets the tabs of spaces that are gone. Subagents never have their own, so only top-level ids need be given. away: as
 * pruneDrafts'. */
export function pruneSpaceTabs(spaceIds: Iterable<string>, away = (_id: string) => false) {
  const kept = new Set(spaceIds)
  const spaces = readSpaces()
  const stale = Object.keys(spaces).filter((id) => !kept.has(id) && !away(id))
  if (!stale.length) return
  const next = { ...spaces }
  for (const id of stale) delete next[id]
  writeSpaces(next)
}

/** Whether the user chose this tab in this space, rather than it being the last one chosen anywhere (sideTab). */
export const chosenIn = (space: string, side: Side, id: string) => readSpaces()[space]?.[side] === id

/** The tab a side shows in a space: the one saved there, or else the last chosen anywhere. */
export function sideTab(side: Side, space?: string): string {
  const saved = (space !== undefined ? readSpaces()[space]?.[side] : undefined) ?? localStorage.getItem(KEYS[side])
  if (side === 'left') return saved ?? 'spaces'
  // Permissions, General and Context were Kothar's own tabs, all gone: the sidebar shows its first tab instead.
  if (saved === 'permissions' || saved === 'general' || saved === 'context') return ''
  return saved ?? ''
}

/** The right sidebar's tab in a space. */
export const usePanelTab = (space?: string) => useSideTab('right', space)

export function useSideTab(side: Side, space?: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => sideTab(side, space),
  )
}

/**
 * Asks the message box's permission chip to open its menu: the one place a chat's profile is picked. Set by a header
 * chip; each call bumps the count, and the chip opens when it changes.
 */
let permissionMenuAsks = 0
const permissionMenuListeners = new Set<() => void>()

export function openPermissionMenu() {
  permissionMenuAsks++
  for (const listener of permissionMenuListeners) listener()
}

export function usePermissionMenuAsks() {
  return useSyncExternalStore(
    (listener) => {
      permissionMenuListeners.add(listener)
      return () => permissionMenuListeners.delete(listener)
    },
    () => permissionMenuAsks,
  )
}

/**
 * The extension popup that's open (ExtensionPanel.placement 'popup'), by extensionTabId, or null. Shared so a shortcut,
 * a sidebar launcher or a note in the chat can open one. Not kept across reloads.
 */
let popup: string | null = null
const popupListeners = new Set<() => void>()

export const currentPopup = () => popup

export function openPopup(id: string | null) {
  popup = id
  for (const listener of popupListeners) listener()
}

export function usePopup() {
  return useSyncExternalStore(
    (listener) => {
      popupListeners.add(listener)
      return () => popupListeners.delete(listener)
    },
    () => popup,
  )
}

/**
 * The extension dock panel open beside each chat (ExtensionPanel.placement 'dock'), by extensionTabId, or null; whether
 * it's widened to fill the chat pane; and whether the right sidebar is in front of it. Only one right-hand column
 * shows at a time: while a dock is open, the right sidebar hides, and toggling the sidebar swaps the two (the dock stays
 * mounted, hidden, so its scroll and drafts survive). Kept per chat, so each chat shows what was left open in it. Shared
 * so a shortcut, a sidebar launcher, a note in the chat or the extension itself (host.showPanel) can open one. Not kept
 * across reloads.
 */
type DockState = { open: string | null; wide: boolean; panel: boolean }
const CLOSED: DockState = { open: null, wide: false, panel: false }
let docks: Record<string, DockState> = {}
// The chat the user is looking at, for a dock opened without one (a shortcut, a launcher, host.showPanel).
let dockChat = ''
const dockListeners = new Set<() => void>()

/** Which chat a dock opened without a chat id belongs to: the selected one. */
export const selectDockChat = (chatId: string) => {
  dockChat = chatId
}

export const currentDock = (chatId = dockChat) => docks[chatId] ?? CLOSED

function setDock(chatId: string, next: DockState) {
  const now = currentDock(chatId)
  if (next.open === now.open && next.wide === now.wide && next.panel === now.panel) return
  docks = { ...docks, [chatId]: next }
  if (next.open === null) delete docks[chatId]
  for (const listener of dockListeners) listener()
}

/**
 * Opens a dock panel beside the chat (null closes it), in front of the right sidebar. Closing, or opening another,
 * narrows it back beside the chat.
 */
export const openDock = (id: string | null, chatId = dockChat) => {
  const dock = currentDock(chatId)
  setDock(chatId, { open: id, wide: id !== null && id === dock.open && dock.wide, panel: false })
}

export const widenDock = (wide: boolean, chatId = dockChat) => {
  const dock = currentDock(chatId)
  setDock(chatId, { ...dock, wide: dock.open !== null && wide })
}

/** With a dock open, puts the right sidebar in front of it (true) or the dock back (false). Without one, nothing. */
export const panelOverDock = (panel: boolean, chatId = dockChat) => {
  const dock = currentDock(chatId)
  if (dock.open !== null) setDock(chatId, { ...dock, panel })
}

/** Forgets every chat's dock, for tests. */
export const resetDocks = () => {
  docks = {}
  for (const listener of dockListeners) listener()
}

export function useDock(chatId = dockChat) {
  return useSyncExternalStore(
    (listener) => {
      dockListeners.add(listener)
      return () => dockListeners.delete(listener)
    },
    () => currentDock(chatId),
  )
}

/**
 * Which right-hand column shows, when the right sidebar docks beside the chat (not over it): only one at a time. With
 * no dock open, the sidebar shows as the user left it (sidebarOpen). With one open, the dock shows, unless the user
 * swapped the sidebar in front of it. sidebarOpen itself is never changed by a dock, so closing the dock brings the
 * sidebar back as it was.
 */
export function rightColumn(sidebarOpen: boolean, dock: { open: boolean; panel: boolean }) {
  if (!dock.open) return { sidebar: sidebarOpen, dock: false }
  return { sidebar: dock.panel, dock: !dock.panel }
}

/** Whether an extension's panel shown for chatId opens: the user is looking at that chat, or at one below it. */
export function showsFor(chats: { id: string; parentId?: string }[], selectedId: string, chatId: string) {
  for (let id: string | undefined = selectedId, i = 0; id !== undefined && i < 32; i++) {
    if (id === chatId) return true
    id = chats.find((c) => c.id === id)?.parentId
  }
  return false
}
