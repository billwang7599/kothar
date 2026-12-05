import { useSyncExternalStore } from 'react'
import type { PanelTab } from '@kothar/core/shared'

export type PanelIconName = NonNullable<PanelTab['icon']>

/**
 * The right sidebar's tab icons (ExtensionPanel.icon, plus General and Context), drawn as 16px outlines in the same
 * hand as the composer's mode icons and the message actions.
 */
const PATHS: Record<PanelIconName, string> = {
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
  // A root over two children, for a tree.
  tree: 'M8 2a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM4 11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM12 11a1.5 1.5 0 1 1 0 3 1.5 1.5 0 0 1 0-3zM8 5v3M4 11V8h8v3',
  // A brain, two halves with a fold in each, for Memory (Memory Tree).
  brain:
    'M8 3.4C7.4 2.4 5.6 2.3 5 3.6 3.7 3.7 2.9 5 3.3 6.2 2.3 6.9 2.3 8.6 3.3 9.3 3 10.7 4 11.9 5.3 11.7 5.8 13 7.3 13.3 8 12.3M8 3.4C8.6 2.4 10.4 2.3 11 3.6 12.3 3.7 13.1 5 12.7 6.2 13.7 6.9 13.7 8.6 12.7 9.3 13 10.7 12 11.9 10.7 11.7 10.2 13 8.7 13.3 8 12.3M8 3.4v8.9M5.3 6.2c.9 0 1.5.6 1.5 1.4M10.7 6.2c-.9 0-1.5.6-1.5 1.4M5.3 11.7c0-.9.4-1.5 1.2-1.8M10.7 11.7c0-.9-.4-1.5-1.2-1.8',
  // A circular arrow, for Refresh (on an extension's button; ExtensionView button.icon).
  refresh: 'M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3',
  // A tick, for a toggle such as a file's Read mark (a button's pressed).
  check: 'M3.5 8.5l3 3 6-7',
  // Two chevrons meeting, and parting: Collapse all and Expand all.
  collapse: 'M5 3l3 3 3-3M5 13l3-3 3 3',
  expand: 'M5 6l3-3 3 3M5 10l3 3 3-3',
}

// Icons only the core's own entries use, which extensions can't ask for.
const CORE_PATHS: Record<string, string> = {
  close: 'M4 4l8 8M12 4l-8 8',
  inbox: 'M2.5 9.5l1.4-5.1a1 1 0 0 1 1-.9h6.2a1 1 0 0 1 1 .9l1.4 5.1v3a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 9.5h3l1 1.5h3l1-1.5h3',
}

/** A panel's icon, or the first letter of its title when it has none (or one this build doesn't draw). */
export function PanelIcon({ icon, title }: { icon?: string; title: string }) {
  const path = !icon ? undefined : Object.hasOwn(PATHS, icon) ? PATHS[icon as PanelIconName] : Object.hasOwn(CORE_PATHS, icon) ? CORE_PATHS[icon] : undefined
  if (!path) {
    return (
      <span aria-hidden="true" className="grid size-16 shrink-0 place-items-center font-mono text-[12px] leading-none font-semibold uppercase">
        {[...title.trim()][0] ?? '?'}
      </span>
    )
  }
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" aria-hidden="true" className="shrink-0">
      <path d={path} strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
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
