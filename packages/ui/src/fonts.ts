import { useSyncExternalStore } from 'react'
import type { SystemFont } from '@kothar/core/shared'
import { late } from './late.ts'
import { TOUCH } from './layout.ts'
// The interface font, text size and weight, set in Settings → Appearance and kept in this window like the theme. All
// three apply to <html> (styles.css reads them): the font through --sans (code keeps --mono), the size through
// --text-scale, which every text size token multiplies, and the weight through --weight, which every bolder weight
// (medium, semibold, bold, headings) is shifted by, so bold text still stands out. main.tsx applies them before the
// first render, so nothing flashes.

/** The bundled fonts (nothing loads from the web). Default is the website's Archivo. All are variable fonts. */
export const FONT_CHOICES = [
  { value: 'default', label: 'Default', stack: "'Archivo Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  { value: 'system', label: 'System', stack: "-apple-system, BlinkMacSystemFont, 'Segoe UI', system-ui, sans-serif" },
  { value: 'inter', label: 'Inter', stack: "'Inter Variable', -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  { value: 'atkinson', label: 'Atkinson Hyperlegible', stack: "'Atkinson Hyperlegible Next Variable', -apple-system, BlinkMacSystemFont, sans-serif" },
] as const

/** A font that isn't bundled is saved as `family:<name>`: one installed on this machine, or one typed in. */
const FAMILY = 'family:'
export const familyValue = (family: string) => FAMILY + family
export const familyOf = (font: string) => (font.startsWith(FAMILY) ? font.slice(FAMILY.length) : undefined)

/** The text sizes the menu offers, in px: the interface's base size (Default is 13 px; chat text is a step larger). */
export const SIZE_CHOICES = [12, 13, 14, 15, 16, 18, 20] as const
/** What a typed size may be, in px. */
export const SIZE_RANGE = { min: 9, max: 32 } as const

/** The weights the menu offers by name; a font's own list narrows it (weightsFor). */
export const WEIGHT_CHOICES = [
  { value: 300, label: 'Light' },
  { value: 400, label: 'Regular' },
  { value: 500, label: 'Medium' },
  { value: 600, label: 'Semibold' },
  { value: 700, label: 'Bold' },
] as const

export type Fonts = { font: string; size: number; weight: number }

const FONT_KEY = 'kothar.font'
const SIZE_KEY = 'kothar.fontSize'
const WEIGHT_KEY = 'kothar.fontWeight'
export const DEFAULT_FONTS: Fonts = { font: 'default', size: 13, weight: 400 }
/**
 * The default text size on a touch screen (DESIGN.md → Touch): 16 px on a phone, a step under iOS's 17 pt Body; 15 on a
 * tablet, which keeps the desktop's layout and is read a little further off. Every token scales with it,
 * so the smallest label is 12 px on a phone and 11.5 on a tablet. Settings shows it as the default there.
 */
export const TOUCH_SIZE = { phone: 16, tablet: 15 } as const
let defaultSize: number = DEFAULT_FONTS.size
/** This device's default text size: the desktop's 13, or TOUCH_SIZE on a touch screen. */
export const defaultFontSize = () => defaultSize

const isBundled = (font: string) => FONT_CHOICES.some((c) => c.value === font)

/** A saved font, size and weight, or the default for any that isn't one. */
export function storedFonts(font: string | null, size: string | null, weight: string | null = null): Fonts {
  const family = font ? familyOf(font)?.trim() : undefined
  const px = Number(size)
  const w = Number(weight)
  return {
    font: font && (isBundled(font) || family) ? (family ? familyValue(family) : font) : DEFAULT_FONTS.font,
    size: Number.isInteger(px) && px >= SIZE_RANGE.min && px <= SIZE_RANGE.max ? px : defaultSize,
    weight: Number.isInteger(w) && w >= 100 && w <= 900 && w % 100 === 0 ? w : DEFAULT_FONTS.weight,
  }
}

/** The CSS font-family for a font: a bundled one's stack, or the family by name with the default stack behind it. */
export function fontStack(font: string) {
  const family = familyOf(font)
  if (family) return `${JSON.stringify(family)}, ${FONT_CHOICES[0].stack}`
  return (FONT_CHOICES.find((c) => c.value === font) ?? FONT_CHOICES[0]).stack
}

/**
 * The weights a font has, out of WEIGHT_CHOICES: all of them for a bundled font (each is variable), the installed
 * family's own when the core read them, and all of them (the browser picks the nearest) when they aren't known.
 */
export function weightsFor(font: string, installed: SystemFont[] | undefined): number[] {
  const all = WEIGHT_CHOICES.map((c) => c.value as number)
  const family = familyOf(font)
  const known = family ? installed?.find((f) => f.family.toLowerCase() === family.toLowerCase())?.weights : undefined
  const offered = known?.length ? all.filter((w) => known.includes(w)) : []
  return offered.length ? offered : all
}

/** The offered weight closest to the saved one (the lighter on a tie), so a font without it still looks right. */
export const nearestWeight = (weight: number, offered: number[]) =>
  offered.reduce((best, w) => (Math.abs(w - weight) < Math.abs(best - weight) ? w : best), offered[0] ?? weight)

/** The font rules launch does without (fonts-late.css): in once the window is idle, or at once for a font they hold. */
const lateRules = late(() => import('./fonts-late.css'), { idle: true })

const listeners = new Set<() => void>()
let now: Fonts = DEFAULT_FONTS

function apply() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  if (now.font === DEFAULT_FONTS.font) root.style.removeProperty('--sans')
  else root.style.setProperty('--sans', fontStack(now.font))
  if (now.size === DEFAULT_FONTS.size) root.style.removeProperty('--text-scale')
  else root.style.setProperty('--text-scale', String(now.size / DEFAULT_FONTS.size))
  if (now.weight === DEFAULT_FONTS.weight) root.style.removeProperty('--weight')
  else root.style.setProperty('--weight', String(now.weight))
  root.dataset.font = familyOf(now.font) ? 'family' : now.font
  if (now.font === 'inter' || now.font === 'atkinson') lateRules.start().catch(() => {})
}

/**
 * Reads the saved font, size and weight and applies them; called once before the first render, and by tests (which
 * pass the device). A size never saved is this device's default.
 */
export function startFonts(touch = TOUCH) {
  defaultSize = touch ? TOUCH_SIZE[touch] : DEFAULT_FONTS.size
  now =
    typeof localStorage === 'undefined'
      ? DEFAULT_FONTS
      : storedFonts(localStorage.getItem(FONT_KEY), localStorage.getItem(SIZE_KEY), localStorage.getItem(WEIGHT_KEY))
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
  const next = { ...now, ...change }
  now = storedFonts(next.font, String(next.size), String(next.weight))
  localStorage.setItem(FONT_KEY, now.font)
  // The device's default isn't saved, so Default follows it (a tablet's 15 isn't kept as a choice of 15).
  if (now.size === defaultSize) localStorage.removeItem(SIZE_KEY)
  else localStorage.setItem(SIZE_KEY, String(now.size))
  localStorage.setItem(WEIGHT_KEY, String(now.weight))
  apply()
  for (const listener of listeners) listener()
}

// The installed fonts, asked of the core once per window (GET /fonts) when the Font menu first shows.
let installed: SystemFont[] | undefined
let asked: Promise<void> | undefined
const installedListeners = new Set<() => void>()

/** Asks for the installed fonts with `load` (a test passes its own), once; the answer is kept. */
export function loadInstalledFonts(load: () => Promise<SystemFont[]>) {
  asked ??= Promise.resolve().then(load).then(
    (fonts) => {
      installed = Array.isArray(fonts) ? fonts : []
      for (const listener of installedListeners) listener()
    },
    () => {
      installed = []
      for (const listener of installedListeners) listener()
    },
  )
  return asked
}

/** For tests: forgets the installed fonts so the next load asks again. */
export function resetInstalledFonts() {
  installed = undefined
  asked = undefined
}

/** The installed fonts, or undefined while they're being listed. */
export function useInstalledFonts() {
  return useSyncExternalStore(
    (listener) => (installedListeners.add(listener), () => void installedListeners.delete(listener)),
    () => installed,
  )
}
