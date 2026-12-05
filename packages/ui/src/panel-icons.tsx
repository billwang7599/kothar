// Every icon Kothar draws, in one place: its own set (ICONS), which any extension may put on any icon field (a panel's
// tab, a composer mode, a message action, a row's button), and an extension's own SVGs, which the core sends as data
// URLs (IconRef). One renderer draws both, so an icon looks the same wherever it's used.
import { useSyncExternalStore } from 'react'
import type { BuiltinIcon, IconRef, PanelTab } from '@kothar/core/shared'

export type PanelIconName = BuiltinIcon

/** Kothar's icons (ICONS), drawn as 16px outlines on a 16 × 16 grid, 1.4px lines with round ends. */
const PATHS: Record<BuiltinIcon, string> = {
  sliders: 'M3 4.5h10M3 8h10M3 11.5h10M6 3v3M10.5 6.5v3M5 10v3',
  book: 'M3 3.5h3.5A1.5 1.5 0 0 1 8 5v8a1.5 1.5 0 0 0-1.5-1.5H3zM13 3.5H9.5A1.5 1.5 0 0 0 8 5v8a1.5 1.5 0 0 1 1.5-1.5H13z',
  pulse: 'M1.5 8.5h3l1.5-4 3 7.5 1.5-3.5h4',
  checklist: 'M2.5 4.5l1.2 1.2 2-2.2M2.5 10l1.2 1.2 2-2.2M8 4.8h5.5M8 10.3h5.5',
  diff: 'M8 2.5v6M5 5.5h6M5 12.5h6',
  layers: 'M8 2.5l5.5 3-5.5 3-5.5-3zM2.5 8.5l5.5 3 5.5-3M2.5 11l5.5 3 5.5-3',
  search: 'M7 11.5a4.5 4.5 0 1 0 0-9 4.5 4.5 0 0 0 0 9zM10.3 10.3l3.2 3.2',
  terminal: 'M3.5 3h9a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1zM5 6.5l2 1.5-2 1.5M8.5 10.5h2.5',
  plug: 'M6 2.5v3M10 2.5v3M4.5 5.5h7v2a3.5 3.5 0 0 1-7 0zM8 11v2.5',
  pin: 'M6 2.5h4M6.5 2.5v4L4.5 9h7l-2-2.5v-4M8 9v4.5',
  // A ribbon with a notch, as on a message's Bookmark (message-actions.tsx).
  bookmark: 'M4.5 2.5h7v11L8 10.5l-3.5 3z',
  note: 'M3 3.5h6M3 6.5h6M3 9.5h3.5M11.5 4.5l2 2-5 5h-2v-2z',
  globe:
    'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM2.5 8h11M8 2.5c1.6 1.7 2.3 3.5 2.3 5.5S9.6 11.8 8 13.5M8 2.5C6.4 4.2 5.7 6 5.7 8s.7 3.8 2.3 5.5',
  sparkle: 'M8 2.5l1.3 3.7 3.7 1.3-3.7 1.3L8 12.5l-1.3-3.7L3 7.5l3.7-1.3z',
  bolt: 'M9 2.5L4 9h4l-1 4.5L12 7H8z',
  folder: 'M2.5 4.5a1 1 0 0 1 1-1h2.8l1.5 1.5h4.7a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1z',
  file: 'M4 2.5h5l3 3v8H4zM9 2.5v3h3M6 8.5h4M6 11h4',
  chat: 'M3.5 3h9a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1H7.5l-3 2.5V11h-1a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z',
  clock: 'M8 13.5a5.5 5.5 0 1 0 0-11 5.5 5.5 0 0 0 0 11zM8 5v3.2l2 1.3',
  star: 'M8 2.2l1.7 3.6 3.9.5-2.9 2.7.8 3.9L8 11l-3.5 1.9.8-3.9-2.9-2.7 3.9-.5z',
  gauge: 'M2.5 11.5a5.5 5.5 0 1 1 11 0M8 11.5l2.5-3.5',
  eye: 'M1.8 8S4 3.8 8 3.8 14.2 8 14.2 8 12 12.2 8 12.2 1.8 8 1.8 8zM8 6.2a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6z',
}

// Icons only the core's own entries use, which extensions can't ask for.
const CORE_PATHS: Record<string, string> = {
  inbox: 'M2.5 9.5l1.4-5.1a1 1 0 0 1 1-.9h6.2a1 1 0 0 1 1 .9l1.4 5.1v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 9.5h3l1 1.5h3l1-1.5h3',
}

const SVG_URL = 'data:image/svg+xml,'

/** Whether Kothar draws this icon: one of its own, or an extension's SVG. */
export const drawsIcon = (icon: string | undefined): icon is IconRef | string =>
  !!icon && (Object.hasOwn(PATHS, icon) || Object.hasOwn(CORE_PATHS, icon) || icon.startsWith(SVG_URL))

type IconProps = {
  icon: IconRef | string
  // 16 beside text and in tabs; 14 in the composer and on messages.
  size?: 14 | 16
  // Kothar's own icons filled in, as a message action's mark. An extension's own SVG draws as it is.
  filled?: boolean
}

/**
 * Any icon, in the text's colour: one of Kothar's as an outline, or an extension's own SVG as a mask filled with the
 * text's colour (whatever colours it has), so it follows light, dark and Glass, hover and accent like Kothar's own, and
 * nothing in it runs. Nothing for an icon Kothar doesn't draw.
 */
export function Icon({ icon, size = 16, filled }: IconProps) {
  if (icon.startsWith(SVG_URL)) {
    const mask = `url("${icon.replaceAll('"', '%22')}") center / contain no-repeat`
    return (
      <span
        aria-hidden="true"
        data-icon="own"
        className="inline-block shrink-0 bg-current"
        style={{ width: size, height: size, mask, WebkitMask: mask }}
      />
    )
  }
  const path = Object.hasOwn(PATHS, icon) ? PATHS[icon as BuiltinIcon] : Object.hasOwn(CORE_PATHS, icon) ? CORE_PATHS[icon] : undefined
  if (!path) return null
  return (
    <svg width={size} height={size} viewBox="0 0 16 16" fill={filled ? 'currentColor' : 'none'} stroke="currentColor" aria-hidden="true" className="shrink-0">
      <path d={path} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** A panel's icon, or the first letter of its title when it has none (or one this build doesn't draw). */
export function PanelIcon({ icon, title }: { icon?: string; title: string }) {
  if (!drawsIcon(icon)) {
    return (
      <span aria-hidden="true" className="grid size-16 shrink-0 place-items-center font-mono text-[12px] leading-none font-semibold uppercase">
        {[...title.trim()][0] ?? '?'}
      </span>
    )
  }
  return <Icon icon={icon} />
}

const extensionIcons = new Map<string, string>()
const iconListeners = new Set<() => void>()
const onIcons = (listener: () => void) => {
  iconListeners.add(listener)
  return () => void iconListeners.delete(listener)
}

/** Keeps each extension's icon, its first panel's that has one, for what it draws outside its panels. */
export function rememberExtensionIcons(panels: readonly Pick<PanelTab, 'extension' | 'icon'>[]) {
  let changed = false
  for (const { extension, icon } of panels) {
    if (!icon || extensionIcons.has(extension)) continue
    extensionIcons.set(extension, icon)
    changed = true
  }
  if (changed) iconListeners.forEach((listener) => listener())
}

/** Forgets the extensions' icons (tests). */
export function forgetExtensionIcons() {
  extensionIcons.clear()
  iconListeners.forEach((listener) => listener())
}

/** An extension's icon, once one of its panels has been seen. */
export const useExtensionIcon = (extension: string | undefined) =>
  useSyncExternalStore(onIcons, () => (extension ? extensionIcons.get(extension) : undefined))
