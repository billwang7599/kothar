// Every icon Kothar draws, in one place: its own set (ICONS), which any extension may put on any icon field (a panel's
// tab, a composer mode, a message action, a row's button), and an extension's own SVGs, which the core sends as data
// URLs (IconRef). One renderer draws both, so an icon looks the same wherever it's used.
import { useSyncExternalStore } from 'react'
import type { BuiltinIcon, IconRef, PanelTab } from '@kothar/core/shared'
import { ICON_PATHS as PATHS } from './icon-paths.ts'

// Icons only the core's own entries use, which extensions can't ask for.
const CORE_PATHS: Record<string, string> = {
  close: 'M4 4l8 8M12 4l-8 8',
  // One chevron up or down: the previous and next match (Find in this chat).
  chevronUp: 'M4 10l4-4 4 4',
  chevronDown: 'M4 6l4 4 4-4',
  // Settings' nav: Permissions (a shield) and Shortcuts (a keyboard).
  shield: 'M8 2.5l4.5 1.6v3.6c0 2.7-1.9 4.8-4.5 5.8-2.6-1-4.5-3.1-4.5-5.8V4.1z',
  keyboard: 'M2 4.5h12v7H2zM4.5 7h0M6.8 7h0M9.2 7h0M11.5 7h0M5.5 9.5h5',
  // Home, the main chat: a house (the sidebar's Home row draws the same one).
  home: 'M2.5 7.5 8 3l5.5 4.5M4 6.5V13h3v-3.5h2V13h3V6.5',
  // The Marketplace's category glyphs, on a card whose entry has no icon of its own: an extension, a theme.
  puzzle: 'M3 5.5h2.5a1.5 1.5 0 1 1 3 0H11v2.5a1.5 1.5 0 1 1 0 3v3H3z',
  palette: 'M8 2.5a5.5 5.5 0 1 0 0 11c.9 0 1.2-.8.8-1.5-.5-.9.1-1.8 1.1-1.8h1.6a2 2 0 0 0 2-2A5.5 5.5 0 0 0 8 2.5zM5.5 7h0M8 5h0M10.5 6.5h0',
  // The sidebar's Settings row (a gear) and New space row (a plus), drawn like Inbox and Home beside them.
  gear: 'M12.39 6.64L13.88 6.81L13.88 9.19L12.39 9.36L12.07 10.15L13 11.32L11.32 13L10.15 12.07L9.36 12.39L9.19 13.88L6.81 13.88L6.64 12.39L5.85 12.07L4.68 13L3 11.32L3.93 10.15L3.61 9.36L2.12 9.19L2.12 6.81L3.61 6.64L3.93 5.85L3 4.68L4.68 3L5.85 3.93L6.64 3.61L6.81 2.12L9.19 2.12L9.36 3.61L10.15 3.93L11.32 3L13 4.68L12.07 5.85zM8 9.9a1.9 1.9 0 1 0 0-3.8 1.9 1.9 0 0 0 0 3.8z',
  plus: 'M8 3.5v9M3.5 8h9',
  // Settings' nav: Paired devices (a phone).
  phone: 'M5.5 2h5a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM7.25 12h1.5',
  inbox: 'M2.5 9.5l1.4-5.1a1 1 0 0 1 1-.9h6.2a1 1 0 0 1 1 .9l1.4 5.1v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 9.5h3l1 1.5h3l1-1.5h3',
}

const SVG_URL = 'data:image/svg+xml,'

/** Whether Kothar draws this icon: one of its own, or an extension's SVG. */
export const drawsIcon = (icon: string | undefined): icon is IconRef | string =>
  !!icon && (Object.hasOwn(PATHS, icon) || Object.hasOwn(CORE_PATHS, icon) || icon.startsWith(SVG_URL))

type IconProps = {
  icon: IconRef | string
  // 16 beside text and in tabs; 14 in the composer and on messages; 20 as an empty state's glyph.
  size?: 14 | 16 | 20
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
