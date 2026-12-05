// Extensions' icons: Kothar's own set (ICONS), usable on any icon field, and an extension's own SVGs (Extension.icons),
// checked once at load. What the UI gets for an icon field is an IconRef: a built-in name, or the extension's own icon
// as an SVG data URL, which the UI draws as a mask in the text's colour, so it matches every theme and nothing in it runs.
// An extension's own names belong to it alone, and win over a built-in of the same name in that extension.
import type { Extension } from '@kothar/extension-api'
import { ICONS, type BuiltinIcon, type IconRef } from './shared.ts'

// The most an own icon's SVG may weigh, in bytes.
export const MAX_ICON_BYTES = 16 * 1024
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

export const isBuiltinIcon = (icon: unknown): icon is BuiltinIcon => typeof icon === 'string' && (ICONS as readonly string[]).includes(icon)

/** An SVG as the data URL the UI draws. */
export const svgDataUrl = (svg: string): IconRef => `data:image/svg+xml,${encodeURIComponent(svg.trim())}`

/** Checks an extension's own icons at load, throwing with what's wrong, so a bad one stops it loading. */
export function checkIcons(extension: Pick<Extension, 'icons'>): void {
  const { icons } = extension
  if (icons === undefined) return
  if (!icons || typeof icons !== 'object' || Array.isArray(icons)) throw new Error('its icons are an object of name: SVG markup')
  for (const [name, svg] of Object.entries(icons)) {
    if (!NAME.test(name)) throw new Error(`its icon "${name}" needs a name of lowercase letters, digits and dashes`)
    const markup = typeof svg === 'string' ? svg.trim() : ''
    if (!/^<svg[\s>]/i.test(markup) || !/<\/svg>$/i.test(markup)) {
      throw new Error(`its icon "${name}" isn't SVG markup: it starts with <svg and ends with </svg>`)
    }
    if (!/<svg[^>]*\sviewBox\s*=/i.test(markup)) throw new Error(`its icon "${name}" needs a viewBox on its <svg>, so Kothar can size it`)
    const bytes = new TextEncoder().encode(markup).length
    if (bytes > MAX_ICON_BYTES) throw new Error(`its icon "${name}" is ${Math.ceil(bytes / 1024)} KB; an icon is at most ${MAX_ICON_BYTES / 1024} KB`)
  }
}

const owned = new WeakMap<object, ReadonlyMap<string, IconRef>>()

/** The extension's own icons as the UI draws them, by name: checked at load, so here a bad one is just left out. */
function ownIcons(extension: Pick<Extension, 'icons'>): ReadonlyMap<string, IconRef> {
  const known = owned.get(extension)
  if (known) return known
  const icons = new Map<string, IconRef>()
  for (const [name, svg] of Object.entries(extension.icons ?? {})) {
    try {
      checkIcons({ icons: { [name]: svg } })
      icons.set(name, svgDataUrl(svg))
    } catch {
      // Left out: the field falls back as for a name Kothar doesn't know.
    }
  }
  owned.set(extension, icons)
  return icons
}

/** What the UI draws for an icon field: the extension's own icon, a built-in one, or nothing for a name that's neither. */
export function iconRef(extension: Pick<Extension, 'icons'> | undefined, icon: unknown): IconRef | undefined {
  if (typeof icon !== 'string') return undefined
  return (extension && ownIcons(extension).get(icon)) ?? (isBuiltinIcon(icon) ? icon : undefined)
}

/**
 * A view an extension drew, with every `icon` that names one of its own swapped for what the UI draws, wherever it is
 * (a list row's button, a header action), so every icon field takes its own icons. Built-in names pass as they are.
 */
export function withOwnIcons<T>(extension: Pick<Extension, 'icons'>, view: T): T {
  const icons = ownIcons(extension)
  if (!icons.size) return view
  const walk = (value: unknown, key?: string): unknown => {
    if (key === 'icon' && typeof value === 'string') return icons.get(value) ?? value
    if (Array.isArray(value)) return value.map((item) => walk(item))
    if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
      return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, walk(v, k)]))
    }
    return value
  }
  return walk(view) as T
}
