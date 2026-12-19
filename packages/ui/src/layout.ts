import { useSyncExternalStore } from 'react'
// How wide the window, side panels and chat column may be, and which panels dock beside the chat at a given width.

export const MIN_WINDOW_PX = { width: 375, height: 600 }
export const PANEL_PX = { sidebar: 232, context: 320 }
const PANE_PADDING_PX = 24
/**
 * The chat column's width. It never exceeds the pane (CSS caps it at 100%); `max` only bounds a saved value. The
 * default is 80ch of the reply's text (Archivo at 13 px, 7 px a ch), the design system's measure for reading text
 * (DESIGN.md → Measure): at 760 a line of prose ran to about 130 characters.
 */
export const COLUMN_PX = { min: MIN_WINDOW_PX.width - 2 * PANE_PADDING_PX, max: 2400, default: 560 }

/**
 * The least room the chat keeps beside docked panels. Narrower than this, a panel folds away and opens over the chat
 * instead (at 640 px a docked sidebar left the chat 408 px). Its button and shortcut still
 * open it, and it docks again as it was once the window is wide enough.
 */
export const CHAT_BESIDE_PANELS_PX = 440

export function dockedPanels(windowPx: number, widths: typeof PANEL_PX = PANEL_PX) {
  const sidebar = widths.sidebar + CHAT_BESIDE_PANELS_PX
  if (windowPx >= sidebar + widths.context) return 'both'
  return windowPx >= sidebar ? 'sidebar' : 'none'
}

export function storedColumn(value: string | null) {
  const px = Number(value ?? NaN)
  return Number.isFinite(px) ? Math.min(Math.max(Math.round(px), COLUMN_PX.min), COLUMN_PX.max) : COLUMN_PX.default
}

const COLUMN_KEY = 'kothar.columnWidth'
const columnListeners = new Set<() => void>()
let columnNow = typeof localStorage === 'undefined' ? COLUMN_PX.default : storedColumn(localStorage.getItem(COLUMN_KEY))

/** The chat column's width, set in Settings → Appearance and kept in this window, for every chat. */
export function useColumnPx() {
  return useSyncExternalStore(
    (listener) => (columnListeners.add(listener), () => void columnListeners.delete(listener)),
    () => columnNow,
  )
}
export function setColumnPx(px: number) {
  columnNow = storedColumn(String(px))
  localStorage.setItem(COLUMN_KEY, String(columnNow))
  for (const listener of columnListeners) listener()
}
/** Rereads the saved width, for tests that clear storage. */
export function reloadColumnPx() {
  columnNow = storedColumn(localStorage.getItem(COLUMN_KEY))
  for (const listener of columnListeners) listener()
}
/** Appearance's choices; a width saved by the old slider shows as its own. */
export const COLUMN_CHOICES = [
  { px: 480, label: 'Narrow' },
  { px: COLUMN_PX.default, label: 'Default' },
  { px: 760, label: 'Wide' },
  { px: COLUMN_PX.max, label: 'Full width' },
]

export function columnSlider(savedPx: number, paneColumnPx: number) {
  const max = Math.max(Math.floor(paneColumnPx), COLUMN_PX.min)
  return { min: COLUMN_PX.min, max, value: Math.min(Math.max(savedPx, COLUMN_PX.min), max) }
}
