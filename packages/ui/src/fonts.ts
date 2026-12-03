import { useSyncExternalStore } from 'react'
// The interface font and text size, set in Settings → Appearance and kept in this window like the theme. Both apply to
// <html> (styles.css reads them): the font through --sans (code keeps --mono), the size through --text-scale, which
// every text size token multiplies. main.tsx applies them before the first render, so nothing flashes.

/** The fonts on offer, all bundled (nothing loads from the web). Default is the website's Archivo. */
export const FONT_CHOICES = [
  { value: 'default', label: 'Default', stack: "'Archivo Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  { value: 'system', label: 'System', stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
  { value: 'inter', label: 'Inter', stack: "'Inter Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  { value: 'atkinson', label: 'Atkinson Hyperlegible', stack: "'Atkinson Hyperlegible Next Variable', -apple-system, BlinkMacSystemFont, sans-serif" },
] as const

/** Text sizes, by the interface's base size in px (Default is 13 px; chat text is a step larger). */
export const SIZE_CHOICES = [
  { value: 12, label: 'Small' },
  { value: 13, label: 'Default' },
  { value: 14, label: 'Large' },
  { value: 15, label: 'Larger' },
] as const

export type FontChoice = (typeof FONT_CHOICES)[number]['value']
export type Fonts = { font: FontChoice; size: number }

const FONT_KEY = 'kothar.font'
const SIZE_KEY = 'kothar.fontSize'
export const DEFAULT_FONTS: Fonts = { font: 'default', size: 13 }

export function storedFonts(font: string | null, size: string | null): Fonts {
  const known = FONT_CHOICES.find((c) => c.value === font)
  const px = SIZE_CHOICES.find((c) => String(c.value) === size)
  return { font: known?.value ?? DEFAULT_FONTS.font, size: px?.value ?? DEFAULT_FONTS.size }
}

const listeners = new Set<() => void>()
let now: Fonts = DEFAULT_FONTS

function apply() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (now.font === DEFAULT_FONTS.font) root.style.removeProperty('--sans')
  else root.style.setProperty('--sans', FONT_CHOICES.find((c) => c.value === now.font)!.stack)
  if (now.size === DEFAULT_FONTS.size) root.style.removeProperty('--text-scale')
  else root.style.setProperty('--text-scale', String(now.size / DEFAULT_FONTS.size))
  root.dataset.font = now.font
}

/** Reads the saved font and size and applies them; called once before the first render, and by tests. */
export function startFonts() {
  now = typeof localStorage === 'undefined' ? DEFAULT_FONTS : storedFonts(localStorage.getItem(FONT_KEY), localStorage.getItem(SIZE_KEY))
  apply()
  for (const listener of listeners) listener()
}

export function useFonts() {
  return useSyncExternalStore(
    (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    () => now,
  )
}

export function setFonts(change: Partial<Fonts>) {
  now = storedFonts(change.font ?? now.font, String(change.size ?? now.size))
  localStorage.setItem(FONT_KEY, now.font)
  localStorage.setItem(SIZE_KEY, String(now.size))
  apply()
  for (const listener of listeners) listener()
}
