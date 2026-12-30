import { useSyncExternalStore } from 'react'
// How wide the window, side panels and chat column may be, and which panels dock beside the chat at a given width.

/**
 * A touch screen: the main pointer is a finger (a phone or tablet). Read once at load, as a device doesn't swap its main
 * pointer; for what a class can't say in touch.css (loaded only on a touch screen: touch.ts).
 */
export const BY_FINGER = typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches

export const MIN_WINDOW_PX = { width: 375, height: 600 }
/** A touch screen's sidebar is 280 px: its text is larger (fonts.ts), and a finger can't drag it wider. */
export const PANEL_PX = { sidebar: BY_FINGER ? 280 : 232, context: 320 }
/**
 * The chat column's width, picked on Settings → Appearance → Chat width's slider: 480–960 px in steps of 20. It's a
 * most, never a fixed width (CSS caps it at the pane), so a narrow window still fills what it has. The default is 80ch
 * of the reply's text (Archivo at 13 px, 7 px a ch), the design system's measure for reading text (DESIGN.md →
 * Measure): at 760 a line of prose ran to about 130 characters.
 */
export const COLUMN_PX = { min: 480, max: 960, step: 20, default: 560 }
/** Shift+←/→ on the slider moves this many steps (80 px). */
export const COLUMN_SHIFT_STEPS = 4

/**
 * The least room the chat keeps beside docked panels. Narrower than this, a panel folds away and opens over the chat
 * instead (at 640 px a docked sidebar left the chat 408 px). Its button and shortcut still
 * open it, and it docks again as it was once the window is wide enough. A touch screen's larger text keeps 560, so a
 * tablet docks the sidebar on its side and opens it over the chat upright, as iPad apps do (DESIGN.md → Touch).
 */
export const CHAT_BESIDE_PANELS_PX = BY_FINGER ? 560 : 440

export function dockedPanels(windowPx: number, widths: typeof PANEL_PX = PANEL_PX) {
  const sidebar = widths.sidebar + CHAT_BESIDE_PANELS_PX
  if (windowPx >= sidebar + widths.context) return 'both'
  return windowPx >= sidebar ? 'sidebar' : 'none'
}

/** The old Narrow, Default and Wide choices (and the even older Full width), saved by name before the slider. */
const OLD_COLUMN_NAMES: Record<string, number> = { narrow: 480, default: COLUMN_PX.default, wide: 760, full: COLUMN_PX.max }

/** A width snapped to the slider's steps and clamped into its range. */
function clampColumn(px: number) {
  const stepped = COLUMN_PX.min + Math.round((px - COLUMN_PX.min) / COLUMN_PX.step) * COLUMN_PX.step
  return Math.min(Math.max(stepped, COLUMN_PX.min), COLUMN_PX.max)
}

/** The saved width: an old choice's name becomes its width, any number is clamped into range, and anything else is the default. */
export function storedColumn(value: string | null) {
  if (value === null) return COLUMN_PX.default
  const named = OLD_COLUMN_NAMES[value.trim().toLowerCase()]
  if (named !== undefined) return named
  const px = value.trim() === '' ? NaN : Number(value)
  return Number.isFinite(px) ? clampColumn(px) : COLUMN_PX.default
}

/** Every stop on the slider, 480 to 960. */
export const COLUMN_STOPS: readonly number[] = Array.from(
  { length: (COLUMN_PX.max - COLUMN_PX.min) / COLUMN_PX.step + 1 },
  (_, i) => COLUMN_PX.min + i * COLUMN_PX.step,
)

const COLUMN_KEY = 'kothar.columnWidth'
const columnListeners = new Set<() => void>()
type Column = { px: number; live: boolean }
const savedColumn = (): Column => ({
  px: typeof localStorage === 'undefined' ? COLUMN_PX.default : storedColumn(localStorage.getItem(COLUMN_KEY)),
  live: false,
})
let columnNow = savedColumn()
const changeColumn = (next: Column) => {
  if (next.px === columnNow.px && next.live === columnNow.live) return
  columnNow = next
  for (const listener of columnListeners) listener()
}
const subscribeColumn = (listener: () => void) => (columnListeners.add(listener), () => void columnListeners.delete(listener))

/** The chat column's width, set in Settings → Appearance and kept in this window, for every chat. */
export function useColumnPx() {
  return useSyncExternalStore(subscribeColumn, () => columnNow.px)
}
/** True while the slider is dragged: the column follows it at once, with no easing behind the pointer. */
export function useColumnLive() {
  return useSyncExternalStore(subscribeColumn, () => columnNow.live)
}
/** Shows a width while the slider moves, without saving it: the open chat resizes at once. */
export function previewColumnPx(px: number) {
  changeColumn({ px: clampColumn(px), live: true })
}
/** Saves a width (a stop let go on, a key, Reset); a change that isn't a drag eases there. */
export function setColumnPx(px: number) {
  const next = clampColumn(px)
  localStorage.setItem(COLUMN_KEY, String(next))
  changeColumn({ px: next, live: false })
}
/** Rereads the saved width, for tests that clear storage. */
export function reloadColumnPx() {
  changeColumn(savedColumn())
}

/** Calls listener whenever the window's size changes, until the function it returns is called. */
export const subscribeResize = (listener: () => void) => {
  addEventListener('resize', listener)
  return () => removeEventListener('resize', listener)
}

/**
 * A phone: the main pointer is a finger and the window is narrower or shorter than this (a phone on its side is wider,
 * but no taller). There the list and the chat take the window one at a time (DESIGN.md → Touch): a sidebar over the
 * chat fills it, and the chat header's left button reads as back. A narrow desktop window with a mouse is never a
 * phone, so the desktop never changes.
 */
export const PHONE_PX = 600
export const PHONE_QUERY = `(pointer: coarse) and ((max-width: ${PHONE_PX - 1}px) or (max-height: ${PHONE_PX - 1}px))`
const phoneQuery = () => (typeof matchMedia === 'function' ? matchMedia(PHONE_QUERY) : undefined)
const subscribePhone = (listener: () => void) => {
  const query = phoneQuery()
  query?.addEventListener?.('change', listener)
  return () => query?.removeEventListener?.('change', listener)
}
/** Whether this window is a phone (PHONE_QUERY), following rotation and resizes. */
export function usePhone() {
  return useSyncExternalStore(subscribePhone, () => phoneQuery()?.matches ?? false, () => false)
}


/**
 * Which touch screen this is, read once at load: a phone when the screen's short side is under PHONE_PX (upright or on
 * its side), else a tablet; undefined with a mouse. The screen, not the window, so an iPad in Split View keeps a
 * tablet's text size, and nothing changes as the window resizes or a keyboard comes up.
 */
export const TOUCH: 'phone' | 'tablet' | undefined = !BY_FINGER
  ? undefined
  : Math.min(screen.width, screen.height) < PHONE_PX
    ? 'phone'
    : 'tablet'

/** No hover at all (a touch screen): what a mouse reveals on hover shows at rest. Read once at load, as BY_FINGER is. */
export const NO_HOVER = typeof matchMedia === 'function' && matchMedia('(hover: none)').matches

/**
 * Typing on a touch screen's keyboard: the device has no hover and a finger for a pointer (a phone or tablet). Read at
 * the key press, so it follows a tablet that gains a trackpad.
 */
export function typesByTouch() {
  return typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches
}

/**
 * A phone's popup padding: #root's inset (the safe area and the keyboard: viewport.ts rootInset, which sets
 * --root-inset), or the safe area alone before that's known. Here, not in viewport.ts, which loads only on a touch screen.
 */
export const POPUP_INSET =
  'var(--root-inset, calc(env(safe-area-inset-top) + 0px) env(safe-area-inset-right) max(env(safe-area-inset-bottom), 0px) env(safe-area-inset-left))'
