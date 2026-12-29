import { useSyncExternalStore, type CSSProperties } from 'react'
import { checkTheme } from '@kothar/core/catalog-check'
import { THEME_TOKENS, type ThemeFile, type ThemePalette } from '@kothar/core/shared'
import { Button, CARD_LIFT, GROUP, Select } from './controls.tsx'

export const TOKENS = THEME_TOKENS

type Palette = ThemePalette
export type Theme = {
  name: string
  variants?: { dark: string; light: string }
  dark: Palette
  light: Palette
  backdrop?: { dark: readonly string[]; light: readonly string[] }
  vibrancy?: { dark: Partial<Palette>; light: Partial<Palette> }
  dialog?: { dark: string; light: string }
  sheet?: { dark: string; light: string }
}

// One light from above for every theme. Each level is paper stacked on a desk: a hard 1 px contact line where the
// sheet meets what's under it, then one or two soft ambient layers that grow with the height, so a card sits, the
// composer and menus float, and a dialog hovers (DESIGN.md → Shape and depth). Dark surfaces swallow shadows, so dark
// ones are stronger and add a 1 px top highlight.
export const ELEVATION = {
  dark: {
    sunken: 'inset 0 1px 0 rgb(0 0 0 / 0.4)',
    raised: 'inset 0 1px 0 rgb(255 255 255 / 0.05), 0 1px 0 rgb(0 0 0 / 0.5), 0 2px 6px -2px rgb(0 0 0 / 0.45)',
    floating:
      'inset 0 1px 0 rgb(255 255 255 / 0.06), 0 0 0 1px rgb(0 0 0 / 0.4), 0 2px 4px -1px rgb(0 0 0 / 0.35), 0 12px 28px -8px rgb(0 0 0 / 0.6), 0 24px 48px -16px rgb(0 0 0 / 0.45)',
    overlay:
      'inset 0 1px 0 rgb(255 255 255 / 0.07), 0 0 0 1px rgb(0 0 0 / 0.45), 0 4px 8px -2px rgb(0 0 0 / 0.4), 0 24px 56px -12px rgb(0 0 0 / 0.7), 0 48px 96px -24px rgb(0 0 0 / 0.5)',
  },
  light: {
    sunken: 'inset 0 1px 1px rgb(14 16 22 / 0.06)',
    raised: '0 1px 0 rgb(14 16 22 / 0.06), 0 1px 2px rgb(14 16 22 / 0.06), 0 2px 6px -2px rgb(14 16 22 / 0.08)',
    floating:
      '0 0 0 1px rgb(14 16 22 / 0.03), 0 1px 2px rgb(14 16 22 / 0.06), 0 8px 20px -6px rgb(14 16 22 / 0.14), 0 20px 40px -16px rgb(14 16 22 / 0.18)',
    overlay:
      '0 0 0 1px rgb(14 16 22 / 0.04), 0 2px 4px rgb(14 16 22 / 0.06), 0 20px 44px -12px rgb(14 16 22 / 0.24), 0 44px 88px -24px rgb(14 16 22 / 0.26)',
  },
}

// Light grays under 4.5:1 are darkened toward the theme's dark bg: text to 6:1, muted 5, faint 4.5.
export const THEMES = {
  // The website's specimen palette (website/DESIGN.md): ink and paper, with the field blue as the accent in the dark.
  default: {
    name: 'Default',
    dark: {
      bg: '#0e1016',
      panel: '#13161d',
      raised: '#1b1e26',
      hover: '#232731',
      border: '#2c2f38',
      text: '#edece6',
      muted: '#a9a8a2',
      // 4.5:1 on raised rows too (a picked Notes row), not only on bg.
      faint: '#878680',
      accent: '#8a9dc4',
      'on-accent': '#0e1016',
      green: '#73b07f',
      amber: '#d9a24a',
      red: '#e2685f',
    },
    light: {
      bg: '#f4f3ee',
      panel: '#ebeae3',
      raised: '#e2e0d8',
      hover: '#d9d7ce',
      border: '#cfcdc4',
      text: '#0e1016',
      muted: '#4a4f5c',
      faint: '#5e626c',
      accent: '#2563d9',
      'on-accent': '#ffffff',
      // 4.5:1 on the panel and on raised rows too (the Allowed pill on a tool step, a picked Marketplace row's
      // "Installed"), two shades under the site's #3f7a4a.
      green: '#386d42',
      amber: '#8f5d00',
      red: '#b3362f',
    },
  },
  glass: {
    name: 'Glass',
    dark: {
      bg: '#15171db8',
      panel: '#1b1d24a6',
      raised: '#ffffff14',
      hover: '#ffffff1f',
      border: '#ffffff1f',
      text: '#eef0f4',
      muted: '#a9adb8',
      faint: '#9196a1',
      accent: '#8a9dc4',
      'on-accent': '#0e1016',
      green: '#3fb67c',
      amber: '#e3a33b',
      red: '#e5534b',
    },
    light: {
      bg: '#ffffffb8',
      panel: '#ffffff8c',
      raised: '#0000000d',
      hover: '#00000014',
      border: '#0000001a',
      text: '#1b1c20',
      muted: '#54575f',
      faint: '#5b5e65',
      accent: '#2563d9',
      'on-accent': '#ffffff',
      green: '#166c42',
      amber: '#825406',
      red: '#c9302c',
    },
    backdrop: {
      dark: ['#2b1f4a', '#4a1f33', '#123a47', '#0c0d12'],
      light: ['#cddcf8', '#dcd6fb', '#c9e9ef', '#f1f2f6'],
    },
    // Over the OS blur, which already tints: a light tint for the window, and panels only shade it.
    vibrancy: {
      dark: { bg: '#0c0d1266', panel: '#ffffff0a', faint: '#7b808c' },
      light: { bg: '#ffffff66', panel: '#0000000a', green: '#1f8a55' },
    },
    // A lone dialog over the blurred app; light text has the thinner contrast margin, so its tint is thicker.
    dialog: { dark: '#0c0d1266', light: '#ffffffcc' },
    // Popups and menus over the gradient, where the app behind them is dimmed: nearly solid, or it greys their text.
    sheet: { dark: '#171920eb', light: '#fbfcfeeb' },
  },
} as const satisfies Record<string, Theme>

type BuiltIn = keyof typeof THEMES
const SCHEMES = { system: 'System', light: 'Light', dark: 'Dark' } as const
type Scheme = keyof typeof SCHEMES
// theme: the theme showing. wanted: the one picked, which is a marketplace theme that isn't installed (or isn't known
// yet, before the core says what is) while Default shows in its place.
type Appearance = { theme: string; wanted: string; scheme: Scheme; dark: boolean }

const THEME_KEY = 'kothar.theme'
const SCHEME_KEY = 'kothar.scheme'
// The picked marketplace theme's file, so it shows at once on the next start, before the core connects.
const THEME_FILE_KEY = 'kothar.themeFile'
// The colour at the window's edge in light and in dark, for index.html to start the next load in.
const BARS_KEY = 'kothar.bars'
// The window's colour in light and in dark, then the accent in each, for index.html to draw the startup ring in before
// the app's code runs (intro-page.ts).
const RING_KEY = 'kothar.ring'
const DARK_QUERY = '(prefers-color-scheme: dark)'
// Themes that were built in before they moved to the marketplace, under the ids they had then.
const MOVED: Record<string, string> = { tokyoNight: 'tokyo-night', rosePine: 'rose-pine' }

let current: Appearance = { theme: 'default', wanted: 'default', scheme: 'system', dark: true }
// Installed marketplace themes, by id; undefined until the core sends them.
let installed: Map<string, ThemeFile> | undefined
const listeners = new Set<() => void>()

const isBuiltIn = (id: string): id is BuiltIn => Object.hasOwn(THEMES, id)

function themeOf(id: string): Theme | undefined {
  if (isBuiltIn(id)) return THEMES[id]
  const file = installed?.get(id)
  return file && { name: file.name, variants: file.variants, dark: file.dark, light: file.light }
}

const backdropOf = (stops: readonly string[]) =>
  `radial-gradient(at 12% 8%, ${stops[0]}, transparent 50%), radial-gradient(at 88% 18%, ${stops[1]}, transparent 45%), ` +
  `radial-gradient(at 60% 100%, ${stops[2]}, transparent 55%) ${stops[3]}`

/** The colour a theme shows at the window's edge, solid: the phone's own bars are painted with it. */
const edgeOf = (theme: Theme, scheme: 'dark' | 'light') => (theme.backdrop?.[scheme].at(-1) ?? theme[scheme].bg).slice(0, 7)

function update(change: Partial<Pick<Appearance, 'wanted' | 'scheme'>>) {
  const next = { ...current, ...change }
  const showing = themeOf(next.wanted) ? next.wanted : 'default'
  current = {
    ...next,
    theme: showing,
    dark: next.scheme === 'system' ? matchMedia(DARK_QUERY).matches : next.scheme === 'dark',
  }
  const theme = themeOf(showing)!
  const scheme = current.dark ? 'dark' : 'light'
  const stops = theme.backdrop?.[scheme]
  const base = stops?.at(-1)
  const vibrancy = !!base && !!window.kothar?.vibrancy
  const palette = { ...theme[scheme], ...(vibrancy && theme.vibrancy?.[scheme]) }
  const root = document.documentElement
  /** Sets a style of the page's root, or takes it away. */
  const style = (name: string, value: string | false | undefined) => (value ? root.style.setProperty(name, value) : root.style.removeProperty(name))
  for (const token of TOKENS) root.style.setProperty(`--${token}`, palette[token])
  for (const [level, shadow] of Object.entries(ELEVATION[scheme])) root.style.setProperty(`--shadow-${level}`, shadow)
  root.style.setProperty('color-scheme', scheme)
  // styles.css keys every light-or-dark colour off this, not off prefers-color-scheme, so the scheme picked here wins
  // over the computer's (DESIGN.md → Light and dark).
  root.setAttribute('data-scheme', scheme)
  if (stops) root.setAttribute('data-glass', vibrancy ? 'vibrancy' : 'blur')
  else root.removeAttribute('data-glass')
  // Behind the app from its first frame: a page with none shows the browser's own grey until the app has drawn.
  style('background', !vibrancy && (stops ? backdropOf(stops) : theme[scheme].bg))
  // --glass-base is the theme's solid backdrop colour: floating layers fill with it over a see-through window, and a
  // heading that stays put over scrolling rows (bg-panel-solid) sits on it in either glass mode.
  style('--glass-base', base)
  style('--glass-dialog', vibrancy && theme.dialog?.[scheme])
  style('--glass-sheet', !vibrancy && theme.sheet?.[scheme])
  // The status bar, and wherever a browser colours it by the page, the strip behind the home gesture.
  for (const meta of document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]')) meta.content = edgeOf(theme, scheme)
  localStorage.setItem(BARS_KEY, `${edgeOf(theme, 'light')} ${edgeOf(theme, 'dark')}`)
  const accents = { light: theme.light.accent, dark: theme.dark.accent }
  const opens = (scheme: 'dark' | 'light') => (theme.backdrop && window.kothar?.vibrancy ? '#0000' : edgeOf(theme, scheme))
  localStorage.setItem(RING_KEY, `${opens('light')} ${opens('dark')} ${accents.light} ${accents.dark}`)
  window.kothar?.setAppearance({
    scheme: current.scheme,
    vibrancy,
    background: vibrancy ? '#00000000' : (base ?? theme[scheme].bg),
    accents,
  })
  for (const listener of listeners) listener()
}

/** Keeps a picked theme's file for the next load to open in, or none for one that's part of Kothar. */
function keepFile(file: ThemeFile | undefined) {
  if (file) localStorage.setItem(THEME_FILE_KEY, JSON.stringify(file))
  else localStorage.removeItem(THEME_FILE_KEY)
}

function cachedFile(id: string) {
  try {
    const file = checkTheme(JSON.parse(localStorage.getItem(THEME_FILE_KEY) ?? ''))
    return file.id === id ? file : undefined
  } catch {
    return undefined
  }
}

export function startAppearance() {
  const saved = localStorage.getItem(THEME_KEY) || 'default'
  const scheme = localStorage.getItem(SCHEME_KEY) ?? ''
  const wanted = MOVED[saved] ?? saved
  const cached = isBuiltIn(wanted) ? undefined : cachedFile(wanted)
  installed = cached && new Map([[cached.id, cached]])
  // Until the core says what's installed, the cached file stands in for it.
  update({ wanted, scheme: Object.hasOwn(SCHEMES, scheme) ? (scheme as Scheme) : 'system' })
  // An app installed on Android has its bottom strip painted by the browser in one colour, the manifest's. With System
  // the manifest names none, so the strip follows the device as Kothar does; a picked Light or Dark asks for its own
  // (static-files.ts). Only here: a new manifest mid-visit would have the browser offer to install again.
  if (current.scheme !== 'system') {
    const color = edgeOf(themeOf(current.theme)!, current.scheme).slice(1)
    document.querySelector('link[rel=manifest]')?.setAttribute('href', `/manifest.webmanifest?color=${color}`)
  }
  matchMedia(DARK_QUERY).addEventListener('change', () => current.scheme === 'system' && update({}))
}

// The core's installed themes. A picked theme that isn't among them shows as Default until it's installed again.
export function setInstalledThemes(themes: ThemeFile[]) {
  installed = new Map(themes.map((theme) => [theme.id, theme]))
  const file = installed.get(current.wanted)
  if (file || !isBuiltIn(current.wanted)) keepFile(file)
  update({})
}

export function chooseAppearance(change: { theme?: string; scheme?: Scheme }) {
  if (change.theme) {
    localStorage.setItem(THEME_KEY, change.theme)
    keepFile(installed?.get(change.theme))
  }
  if (change.scheme) localStorage.setItem(SCHEME_KEY, change.scheme)
  update({ ...(change.theme && { wanted: change.theme }), ...(change.scheme && { scheme: change.scheme }) })
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
const snapshot = () => current

export const useAppearance = () => useSyncExternalStore(subscribe, snapshot, snapshot)

// Default and Glass, then the installed marketplace themes.
function shownThemes(): [string, Theme][] {
  const files = [...(installed?.values() ?? [])].sort((a, b) => a.name.localeCompare(b.name))
  return [...Object.entries(THEMES), ...files.map((file): [string, Theme] => [file.id, themeOf(file.id)!])]
}

const Bar = ({ className }: { className: string }) => <span className={`h-4 rounded-full ${className}`} />
const PreviewDot = ({ className }: { className: string }) => <span className={`size-8 rounded-full ${className}`} />

function Preview({ theme, scheme }: { theme: Theme; scheme: 'dark' | 'light' }) {
  const vars = Object.fromEntries(TOKENS.map((token) => [`--${token}`, theme[scheme][token]]))
  const style = { ...vars, background: theme.backdrop ? backdropOf(theme.backdrop[scheme]) : undefined }
  return (
    <div className="flex h-80 overflow-hidden rounded border bg-bg" style={style as CSSProperties} aria-hidden="true">
      <div className="flex w-36 flex-col gap-5 border-r bg-panel px-6 py-8">
        <Bar className="bg-accent" />
        <Bar className="bg-faint" />
        <Bar className="bg-faint" />
      </div>
      <div className="flex flex-1 flex-col gap-5 p-8">
        <span className="ml-auto h-12 w-3/5 rounded bg-raised" />
        <Bar className="w-4/5 bg-text" />
        <Bar className="w-3/5 bg-muted" />
        <span className="mt-auto flex gap-4">
          <PreviewDot className="bg-green" />
          <PreviewDot className="bg-amber" />
          <PreviewDot className="bg-red" />
        </span>
      </div>
    </div>
  )
}

// browse: opens the Marketplace.
export function Appearance({ browse }: { browse?: () => void } = {}) {
  const { theme: picked, scheme, dark } = useAppearance()
  const shown = dark ? 'dark' : 'light'
  return (
    <>
      <div className={GROUP}>
        <div className="flex flex-wrap items-center gap-x-16 gap-y-8 py-12">
          <span className="min-w-200 flex-1">Base color scheme</span>
          <Select
            label="Base color scheme"
            value={scheme}
            options={Object.entries(SCHEMES).map(([value, label]) => ({ value, label }))}
            onChange={(value) => chooseAppearance({ scheme: value as Scheme })}
          />
        </div>
      </div>
      <div className="pt-24 pb-8 label-k text-muted">Themes</div>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-12">
        {shownThemes().map(([id, theme]) => (
          <button
            key={id}
            type="button"
            aria-pressed={id === picked}
            className={`flex flex-col gap-6 p-6 text-left aria-pressed:border-accent aria-pressed:ring-1 aria-pressed:ring-accent ${CARD_LIFT}`}
            onClick={() => chooseAppearance({ theme: id })}
          >
            <Preview theme={theme} scheme={shown} />
            <span className="flex items-baseline justify-between gap-6 px-2">
              <span>{theme.name}</span>
              {theme.variants && <span className="text-xs text-muted">{theme.variants[shown]}</span>}
            </span>
          </button>
        ))}
      </div>
      <p className="flex items-center gap-12 pt-12 text-sm text-muted">
        More themes are in the Marketplace.
        {browse && (
          <Button size="small" onClick={() => browse()}>
            Browse…
          </Button>
        )}
      </p>
    </>
  )
}
