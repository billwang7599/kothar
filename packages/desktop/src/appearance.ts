// How the window looked last, kept in Electron's own folder (appearance.json): the UI's theme lives in the page, and the
// window opens before there is one, so without this it would open in the wrong colour and change under the user's eyes.
import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '@kothar/core/safe-save'

/** What the UI says each time its theme changes (packages/ui/src/themes.tsx): vibrancy, its background is see-through. */
export type Appearance = { scheme: 'system' | 'light' | 'dark'; vibrancy: boolean; background: string; accents?: Accents }
/** The theme's accent, light and dark: the startup ring's colour (start-page.ts). None saved before Kothar 0.6.3. */
export type Accents = { light: string; dark: string }

// The Default theme's own background (packages/ui/src/themes.tsx), for a first launch.
export const DEFAULT_BACKGROUND = { light: '#f4f3ee', dark: '#0e1016' }
export const DEFAULT_ACCENTS: Accents = { light: '#2563d9', dark: '#8a9dc4' }

const SCHEMES = ['system', 'light', 'dark']
// Written into the start page's own HTML, so nothing but a hex colour gets through.
const isColour = (value: unknown): value is string => typeof value === 'string' && /^#[\da-f]{3,8}$/i.test(value)
/** The accents to use: a missing or odd one never costs the rest of the appearance, only its own colour. */
const accentsOf = (value: unknown): Accents => {
  const { light, dark } = (value ?? {}) as Partial<Accents>
  return { light: isColour(light) ? light : DEFAULT_ACCENTS.light, dark: isColour(dark) ? dark : DEFAULT_ACCENTS.dark }
}
const isAppearance = (value: unknown): value is Appearance => {
  const { scheme, vibrancy, background } = (value ?? {}) as Partial<Appearance>
  return SCHEMES.includes(scheme as string) && typeof vibrancy === 'boolean' && isColour(background)
}

/** Whether the window is dark, given the computer's own setting. */
export const isDark = ({ scheme }: Appearance, systemDark: boolean) => (scheme === 'system' ? systemDark : scheme === 'dark')

/** The appearance to open with. One saved while the computer was light is no use once it's dark, unless the user picked. */
export function openingAppearance(file: string, systemDark: boolean): Appearance & { accents: Accents } {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { dark?: unknown }
    if (isAppearance(saved)) {
      const { scheme, vibrancy, background } = saved
      const accents = accentsOf(saved.accents)
      if (isDark(saved, systemDark) === saved.dark) return { scheme, vibrancy, background, accents }
      return { scheme, vibrancy, background: vibrancy ? background : DEFAULT_BACKGROUND[isDark(saved, systemDark) ? 'dark' : 'light'], accents }
    }
  } catch {}
  return { scheme: 'system', vibrancy: false, background: DEFAULT_BACKGROUND[systemDark ? 'dark' : 'light'], accents: DEFAULT_ACCENTS }
}

/** Saves each appearance that differs from the last. Best effort: at worst the next start opens in another colour. */
export function appearanceSaver(file: string) {
  let last: string | undefined
  return (appearance: Appearance, systemDark: boolean) => {
    if (!isAppearance(appearance)) return
    const { scheme, vibrancy, background } = appearance
    const text = `${JSON.stringify({ scheme, vibrancy, background, accents: accentsOf(appearance.accents), dark: isDark(appearance, systemDark) }, null, 2)}\n`
    if (text === last) return
    last = text
    try {
      writeFileAtomic(file, text)
    } catch (error) {
      console.warn('[appearance]', error)
    }
  }
}
