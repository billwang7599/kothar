// How the window looked last, kept in Electron's own folder (appearance.json): the UI's theme lives in the page, and the
// window opens before there is one, so without this it would open in the wrong colour and change under the user's eyes.
import { readFileSync } from 'node:fs'
import { writeFileAtomic } from '@kothar/core/safe-save'

/** What the UI says each time its theme changes (packages/ui/src/themes.tsx): vibrancy, its background is see-through. */
export type Appearance = { scheme: 'system' | 'light' | 'dark'; vibrancy: boolean; background: string }

// The Default theme's own background (packages/ui/src/themes.tsx), for a first launch.
export const DEFAULT_BACKGROUND = { light: '#f4f3ee', dark: '#0e1016' }

const SCHEMES = ['system', 'light', 'dark']
const isAppearance = (value: unknown): value is Appearance => {
  const { scheme, vibrancy, background } = (value ?? {}) as Partial<Appearance>
  return SCHEMES.includes(scheme as string) && typeof vibrancy === 'boolean' && typeof background === 'string' && /^#[\da-f]{3,8}$/i.test(background)
}

/** Whether the window is dark, given the computer's own setting. */
export const isDark = ({ scheme }: Appearance, systemDark: boolean) => (scheme === 'system' ? systemDark : scheme === 'dark')

/** The appearance to open with. One saved while the computer was light is no use once it's dark, unless the user picked. */
export function openingAppearance(file: string, systemDark: boolean): Appearance {
  try {
    const saved = JSON.parse(readFileSync(file, 'utf8')) as { dark?: unknown }
    if (isAppearance(saved)) {
      const { scheme, vibrancy, background } = saved
      if (isDark(saved, systemDark) === saved.dark) return { scheme, vibrancy, background }
      return { scheme, vibrancy, background: vibrancy ? background : DEFAULT_BACKGROUND[isDark(saved, systemDark) ? 'dark' : 'light'] }
    }
  } catch {}
  return { scheme: 'system', vibrancy: false, background: DEFAULT_BACKGROUND[systemDark ? 'dark' : 'light'] }
}

/** Saves each appearance that differs from the last. Best effort: at worst the next start opens in another colour. */
export function appearanceSaver(file: string) {
  let last: string | undefined
  return (appearance: Appearance, systemDark: boolean) => {
    if (!isAppearance(appearance)) return
    const { scheme, vibrancy, background } = appearance
    const text = `${JSON.stringify({ scheme, vibrancy, background, dark: isDark(appearance, systemDark) }, null, 2)}\n`
    if (text === last) return
    last = text
    try {
      writeFileAtomic(file, text)
    } catch (error) {
      console.warn('[appearance]', error)
    }
  }
}
