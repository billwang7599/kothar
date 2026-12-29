/// <reference types="node" />
import { DEFAULT_ACCENTS } from '../../desktop/src/appearance.ts'
import { introScript } from '../intro-page.ts'
import { readdirSync, readFileSync } from 'node:fs'
import { checkTheme } from '@kothar/core/catalog-check'
import type { ThemeFile } from '@kothar/core/shared'
import { renderToStaticMarkup } from 'react-dom/server'
import { Tooltip } from 'radix-ui'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  Appearance,
  chooseAppearance,
  ELEVATION,
  setInstalledThemes,
  startAppearance,
  THEMES,
  TOKENS,
  type Theme,
} from './themes.tsx'
import { Switch } from './controls.tsx'

// Vitest loads CSS imports as empty strings, so the stylesheet is read from disk.
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const SCHEMES = ['dark', 'light'] as const
// Marketplace themes (copies of all eight in billwang7599/kothar-themes, version 1.1.0), held to the same tests as the built-in ones.
const catalogDir = new URL('../../core/src/test-themes/', import.meta.url)
const CATALOG: Record<string, ThemeFile> = Object.fromEntries(
  readdirSync(catalogDir).map((name) => {
    const theme = checkTheme(JSON.parse(readFileSync(new URL(name, catalogDir), 'utf8')))
    return [theme.id, theme]
  }),
)
const EVERY: [string, Theme][] = [...Object.entries(THEMES), ...Object.entries(CATALOG)]
const nord = CATALOG.nord!
const catppuccin = CATALOG.catppuccin!
const gruvbox = CATALOG.gruvbox!

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!
}

function over(top: string, under: string) {
  const alpha = top.length === 9 ? parseInt(top.slice(7), 16) / 255 : 1
  const mix = [1, 3, 5].map((i) => {
    const value = parseInt(top.slice(i, i + 2), 16) * alpha + parseInt(under.slice(i, i + 2), 16) * (1 - alpha)
    return Math.round(value).toString(16).padStart(2, '0')
  })
  return `#${mix.join('')}`
}

const fade = (color: string, by: number) => {
  const alpha = color.length === 9 ? parseInt(color.slice(7), 16) / 255 : 1
  return color.slice(0, 7) + Math.round(alpha * by * 255).toString(16).padStart(2, '0')
}

const declarations = (selector: string) => css.split(`${selector} {`)[1]?.split('}')[0] ?? ''

// Where --raised and --hover are worked out from the lifted surface they sit on.
const LIFTED_DARK = `:root[data-scheme='dark']:not([data-glass]) :is(.bg-elevated, .material)`

// The app under an open dialog, unless that dialog is ⌘O or ⌘P (its own child is its listbox): those float over a sharp
// window (palette-glass.test.tsx).
const OPEN_DIALOG = `[role$='dialog'][data-state='open']`
const APP_UNDER_DIALOG = `:root[data-glass='vibrancy'] body:has(> ${OPEN_DIALOG}):not(:has(> ${OPEN_DIALOG} > [role='listbox'])) > #root`
const LONE_DIALOG = `:root[data-glass='vibrancy'] body > [role$='dialog']:not(${OPEN_DIALOG} ~ *):not(:has(> [role='listbox']))`

function appUnderDialog() {
  const app = declarations(APP_UNDER_DIALOG)
  const [, blurPx, opacity] = app.match(/filter: blur\((\d+)px\) opacity\(([\d.]+)\);/) ?? []
  return { blurPx: Number(blurPx), opacity: Number(opacity) }
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

function fakePage({ dark = true, desktop = false, vibrancy = false } = {}) {
  const props = new Map<string, string>()
  const attrs = new Map<string, string>()
  const store = new Map<string, string>()
  const mediaListeners: (() => void)[] = []
  const media = { matches: dark, addEventListener: (_: string, fn: () => void) => mediaListeners.push(fn) }
  const bridge = { vibrancy, setAppearance: vi.fn() }
  vi.stubGlobal('document', {
    querySelector: () => null,
    querySelectorAll: () => [],
    documentElement: {
      style: { setProperty: (k: string, v: string) => props.set(k, v), removeProperty: (k: string) => props.delete(k) },
      setAttribute: (name: string, value: string) => attrs.set(name, value),
      removeAttribute: (name: string) => attrs.delete(name),
    },
  })
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  })
  vi.stubGlobal('matchMedia', () => media)
  vi.stubGlobal('window', desktop ? { kothar: bridge } : {})
  return {
    props,
    attrs,
    store,
    bridge,
    setSystemDark(next: boolean) {
      media.matches = next
      for (const fn of mediaListeners) fn()
    },
  }
}

describe('the startup intro', () => {
  it("has the window's colour and the theme's accent, light and dark, to draw the ring in before the app's code runs", () => {
    const { light, dark } = THEMES.default
    const colours = `${light.bg} ${dark.bg} ${light.accent} ${dark.accent}`
    const { store } = fakePage()
    startAppearance()
    expect(store.get('kothar.ring')).toBe(colours)
    // Over a see-through window the page is see-through too; elsewhere Glass starts on its solid colour.
    chooseAppearance({ theme: 'glass' })
    expect(store.get('kothar.ring')).toMatch(`${THEMES.glass.backdrop.light.at(-1)} ${THEMES.glass.backdrop.dark.at(-1)} #`)
    const mac = fakePage({ desktop: true, vibrancy: true })
    chooseAppearance({ theme: 'glass' })
    expect(mac.store.get('kothar.ring')).toMatch('#0000 #0000 #')
    // The pages that start with none saved have Default's written in.
    expect(introScript()).toContain(`'${colours}'`)
    expect(DEFAULT_ACCENTS).toEqual({ light: THEMES.default.light.accent, dark: THEMES.default.dark.accent })
  })

  it('draws the K and its dots plainly on every built-in theme', () => {
    for (const [id, theme] of Object.entries(THEMES))
      for (const scheme of ['light', 'dark'] as const) {
        const under = 'backdrop' in theme ? theme.backdrop[scheme] : [theme[scheme].bg]
        for (const bg of under) expect(contrast(theme[scheme].accent, bg), `${id} ${scheme} on ${bg}`).toBeGreaterThanOrEqual(3)
      }
  })
})

describe('theme table', () => {
  it('has a token for every color the stylesheet maps', () => {
    const theme = css.slice(css.indexOf('@theme'))
    // Colours styles.css works out itself from the palette, light and dark (--warning-bg), aren't theme tokens.
    const own = new Set([...css.matchAll(/^:root(?:\[data-scheme='dark'\])? \{([^}]*)\}/gm)].flatMap((m) => [...m[1]!.matchAll(/(--[\w-]+):/g)].map((n) => n[1]!.slice(2))))
    const mapped = [...theme.matchAll(/--color-[\w-]+: var\(--([\w-]+)\)/g)].map((m) => m[1]!).filter((token) => !own.has(token))
    expect(own).toContain('warning-bg')
    expect(new Set(mapped)).toEqual(new Set(TOKENS))
  })

  it('maps every elevation level, and each scheme defines them all', () => {
    const theme = css.slice(css.indexOf('@theme'))
    const mapped = [...theme.matchAll(/--shadow-([\w-]+): var\(--shadow-\1\)/g)].map((m) => m[1])
    expect(mapped.length).toBeGreaterThan(0)
    for (const scheme of SCHEMES) expect(Object.keys(ELEVATION[scheme]).sort(), scheme).toEqual(mapped.sort())
  })

  it('lights dark surfaces from above with a top highlight, since dark shadows barely show', () => {
    const { sunken, ...lifted } = ELEVATION.dark
    expect(sunken).toMatch(/^inset /)
    for (const shadow of Object.values(lifted)) expect(shadow).toMatch(/^inset 0 1px 0 rgb\(255 255 255 \//)
  })

  it('leaves the palette out of the stylesheet, so the table is its only source', () => {
    // But for a lifted surface in the dark, whose raised fills are worked out from it, not set to a colour of their own.
    const root = css.slice(0, css.indexOf('@theme')).replace(declarations(LIFTED_DARK), '')
    for (const token of TOKENS) expect(root).not.toMatch(new RegExp(`--${token}:`))
  })

  it('defines every token in both schemes of every theme', () => {
    for (const [id, theme] of EVERY)
      for (const scheme of SCHEMES) {
        expect(Object.keys(theme[scheme]).sort(), `${id} ${scheme}`).toEqual([...TOKENS].sort())
        for (const token of TOKENS) expect(theme[scheme][token], `${id} ${scheme} ${token}`).toMatch(/\S/)
      }
  })

  it('blurs only in the gradient fallback and the floating material, never on a see-through window the OS blurs', () => {
    const blurred = [...css.matchAll(/([^{}]+)\{[^}]*backdrop-filter/g)].map((m) => m[1]!.replace(/\/\*[\s\S]*?\*\//g, '').trim())
    expect(blurred.length).toBeGreaterThan(0)
    for (const selector of blurred)
      expect(selector.includes(`[data-glass='blur']`) || selector === `:root:not([data-glass='vibrancy']) .material`, selector).toBe(true)
  })

  it('tints every surface of the see-through window, and paints floating layers solid', () => {
    expect(css).toMatch(/:root \{[^}]*\bbackground: var\(--bg\)/)
    expect(css).toMatch(
      /:root\[data-glass='vibrancy'\] :is\(\.shadow-floating, \.shadow-overlay, \.surface-over, \.material\) \{[^}]*background-color: var\(--glass-base\)/,
    )
    for (const scheme of SCHEMES) {
      const alpha = parseInt(THEMES.glass.vibrancy[scheme].bg.slice(7), 16)
      expect(alpha, scheme).toBeGreaterThan(0)
      expect(alpha, scheme).toBeLessThan(255)
      expect(THEMES.glass.backdrop[scheme].at(-1), scheme).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('paints every layer over other content solid on the see-through window', () => {
    // A positioned bg-panel or bg-bg (both see-through in Glass) needs a class the solid rule above covers, or the
    // content under it shows through (an artifact dock over the transcript did). Invisible layers and see-through
    // tints on purpose (bg-bg/85) and bg-panel-solid (solid in every theme) are fine.
    const src = new URL('./', import.meta.url)
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx') && !f.includes('.test.'))
    const bare: string[] = []
    for (const file of files) {
      for (const [cls] of readFileSync(new URL(file, src), 'utf8').matchAll(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g)) {
        if (!/\b(absolute|fixed)\b/.test(cls) || !/\bbg-(panel|bg)\b(?![/-])/.test(cls) || /\binvisible\b/.test(cls)) continue
        if (!/\b(shadow-floating|shadow-overlay|surface-over)\b/.test(cls)) bare.push(`${file}: ${cls}`)
      }
    }
    expect(bare).toEqual([])
  })

  it('keeps the × on a waiting picture readable over any picture: solid in every theme', () => {
    const composer = readFileSync(new URL('./chat/composer.tsx', import.meta.url), 'utf8')
    expect(composer.match(/className="([^"]*)"\s+aria-label=\{`Remove \$\{p\.name\}`\}/)?.[1]).toMatch(/\bbg-panel-solid\b/)
  })

  it('blurs and dims the app under a lone dialog on the see-through window, and tints the dialog', () => {
    const vibrancy = `:root[data-glass='vibrancy']`
    const open = `[role$='dialog'][data-state='open']`
    const alone = `:not(${open} ~ *)`
    expect(declarations(APP_UNDER_DIALOG)).not.toMatch(/\bopacity:/)
    const { blurPx, opacity } = appUnderDialog()
    expect(blurPx).toBeGreaterThan(0)
    expect(opacity).toBeGreaterThan(0)
    expect(opacity).toBeLessThan(1)
    const dialog = declarations(LONE_DIALOG)
    expect(dialog).toMatch(/background-color: var\(--glass-dialog\);/)
    expect(declarations(`${vibrancy} body > .bg-backdrop${alone}`)).toMatch(/background-color: transparent;/)
    const motion = css.split('@media (prefers-reduced-motion: no-preference) {')[1]?.split('}')[0] ?? ''
    expect(motion).toMatch(/#root \{[^]*transition: filter /)
    expect(css.replace(motion, '')).not.toMatch(/#root \{[^}]*transition/)
  })

  it('keeps text readable on the see-through window and on a dialog over the blurred app', () => {
    const { blurPx, opacity } = appUnderDialog()
    const controlPx = Number(css.match(/--control: (\d+)px;/)?.[1])
    // A blur of σ px leaves a bar w px across at most w / (σ√2π) of its color; nothing solid outsizes a control.
    const coverage = Math.min(1, controlPx / (blurPx * Math.sqrt(2 * Math.PI))) * opacity
    for (const scheme of SCHEMES) {
      const { text, muted, faint, amber } = THEMES.glass[scheme]
      const palette = { ...THEMES.glass[scheme], ...THEMES.glass.vibrancy[scheme] }
      const { bg, panel } = palette
      const read = scheme === 'light' ? { text, muted, faint, amber } : { text }
      for (const material of THEMES.glass.backdrop[scheme]) {
        const window = over(bg, material)
        const behind = [window, ...Object.values(palette).map((color) => over(fade(color, coverage), window))]
        const dialogs = behind.map((under) => over(THEMES.glass.dialog[scheme], under))
        for (const surface of [window, over(panel, window), ...dialogs, ...dialogs.map((d) => over(panel, d))])
          for (const [name, color] of Object.entries(read))
            expect(contrast(color, surface), `${scheme} ${name} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('keeps text readable on a Glass popup in the browser, over the dimmed page, on its panes and lit rows', () => {
    expect(declarations(`:root[data-glass='blur'] :is(.material, :is(.bg-bg, .bg-panel, .bg-elevated):is(.shadow-floating, .shadow-overlay, .surface-over))`)).toMatch(
      /background-color: var\(--glass-sheet\);/,
    )
    const backdrop = Number(css.match(/--color-backdrop: rgb\(0 0 0 \/ ([\d.]+)\);/)![1])
    for (const scheme of SCHEMES) {
      const { bg, panel, raised, text, muted, faint, green, amber } = THEMES.glass[scheme]
      for (const material of THEMES.glass.backdrop[scheme]) {
        const page = over(bg, material)
        for (const under of [page, over(fade('#000000', backdrop), page)]) {
          const sheet = over(THEMES.glass.sheet[scheme], under)
          for (const pane of [sheet, over(panel, sheet), over(bg, sheet)])
            for (const surface of [pane, over(raised, pane)])
              for (const [name, color] of Object.entries({ text, muted, faint, green, amber }))
                expect(contrast(color, surface), `${scheme} ${name} on ${surface}`).toBeGreaterThanOrEqual(name === 'faint' && surface !== pane ? 4 : 4.5)
        }
      }
    }
  })

  it('keeps secondary text readable on light pages and panels', () => {
    for (const [id, theme] of EVERY) {
      const { bg, panel, muted, faint } = theme.light
      const backdrop: readonly string[] = theme.backdrop?.light ?? [bg]
      for (const under of backdrop)
        for (const surface of [under, over(bg, under), over(panel, under)])
          for (const [name, color] of [['muted', muted], ['faint', faint]])
            expect(contrast(color!, surface), `${id} ${name} on ${surface}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("keeps the default theme's faint text and green labels readable on raised rows and panels", () => {
    // The sweep's two faint labels: a picked Notes row's "All spaces · 14m" (faint on raised, dark) and a tool step's
    // "Allowed automatically" (green on the panel, light).
    const { dark, light } = THEMES.default
    for (const surface of [dark.bg, dark.panel, dark.raised])
      expect(contrast(dark.faint, surface), `dark faint on ${surface}`).toBeGreaterThanOrEqual(4.5)
    for (const surface of [light.bg, light.panel]) expect(contrast(light.green, surface), `light green on ${surface}`).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps green "Installed" readable on a picked Marketplace row (raised) in light', () => {
    const { light } = THEMES.default
    expect(contrast(light.green, light.raised), `light green on ${light.raised}`).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps text readable on the lifted surface and on a row lit by the wash, in every opaque theme', () => {
    // --elevated and --color-wash in styles.css: worked out from each theme's own tokens, so every Marketplace theme
    // gets them too. Read from the stylesheet, so the numbers here can't drift from it.
    const lightWhite = Number(css.match(/--elevated: color-mix\(in srgb, var\(--bg\) (\d+)%, white\);/)![1])
    const darkPanel = Number(css.match(/--elevated: color-mix\(in srgb, var\(--panel\) (\d+)%, var\(--text\)\);/)![1])
    const wash = Number(css.match(/--color-wash: color-mix\(in srgb, var\(--text\) (\d+)%, transparent\);/)![1]) / 100
    expect(css).toMatch(/:root\[data-glass\] \{\s*--elevated: var\(--panel\);/)
    for (const [id, theme] of EVERY.filter(([, t]) => !t.backdrop))
      for (const scheme of SCHEMES) {
        const { bg, panel, text, muted, faint } = theme[scheme]
        const elevated =
          scheme === 'light' ? over(fade('#ffffff', 1 - lightWhite! / 100), bg) : over(fade(text, 1 - darkPanel! / 100), panel)
        const lit = over(fade(text, wash), elevated)
        for (const [name, color] of [['text', text], ['muted', muted]] as const) {
          expect(contrast(color, elevated), `${id} ${scheme} ${name} on ${elevated}`).toBeGreaterThanOrEqual(4.5)
          expect(contrast(color, lit), `${id} ${scheme} ${name} on lit ${lit}`).toBeGreaterThanOrEqual(4.5)
        }
        if (id === 'default') expect(contrast(faint, elevated), `${scheme} faint on ${elevated}`).toBeGreaterThanOrEqual(4.5)
      }
  })

  it('shows a raised fill on a lifted surface in the dark, and an empty radio or checkbox on any, in every opaque theme', () => {
    const lightWhite = Number(css.match(/--elevated: color-mix\(in srgb, var\(--bg\) (\d+)%, white\);/)![1])
    const darkPanel = Number(css.match(/--elevated: color-mix\(in srgb, var\(--panel\) (\d+)%, var\(--text\)\);/)![1])
    const lifted = declarations(LIFTED_DARK)
    const step = (name: string) => Number(lifted.match(new RegExp(`--${name}: rgb\\(from var\\(--elevated\\) calc\\(r \\+ (\\d+)\\) calc\\(g \\+ \\1\\) calc\\(b \\+ \\1\\)\\);`))?.[1])
    const up = (color: string, by: number) =>
      `#${[1, 3, 5].map((i) => Math.min(255, parseInt(color.slice(i, i + 2), 16) + by).toString(16).padStart(2, '0')).join('')}`
    for (const [id, theme] of EVERY.filter(([, t]) => !t.backdrop))
      for (const scheme of SCHEMES) {
        const { bg, panel, text, muted } = theme[scheme]
        const elevated =
          scheme === 'light' ? over(fade('#ffffff', 1 - lightWhite / 100), bg) : over(fade(text, 1 - darkPanel / 100), panel)
        for (const surface of [bg, panel, elevated])
          expect(contrast(muted, surface), `${id} ${scheme} empty mark on ${surface}`).toBeGreaterThanOrEqual(3)
        if (scheme === 'light') continue
        const raised = up(elevated, step('raised'))
        const hover = up(elevated, step('hover'))
        expect(contrast(raised, elevated), `${id} raised ${raised} on ${elevated}`).toBeGreaterThanOrEqual(1.12)
        expect(contrast(hover, raised), `${id} hover ${hover} on ${raised}`).toBeGreaterThanOrEqual(1.08)
        for (const color of [text, muted]) expect(contrast(color, raised), `${id} ${color} on ${raised}`).toBeGreaterThanOrEqual(4.5)
      }
    expect(declarations('.markdown .task-check')).toContain('border: 1px solid var(--muted);')
  })

  it("shows inline code's chip on the page, a user message and a lifted card, in every theme and scheme", () => {
    // `.markdown code` in styles.css. Its chip was --raised, the very tone of a lifted card in the dark (a subagent's
    // report) and of a user message, so `README.md` there read as plain mono words. The chip is now the ink wash, which
    // stands off whatever it sits on by the same step. Read from the stylesheet, so the numbers can't drift from it.
    const chip = css.split('.markdown code {')[1]!.split('}')[0]!.match(/background: (.+);/)![1]!
    const by = Number(chip.match(/^rgb\(from var\(--text\) r g b \/ calc\(alpha \* (0\.\d+)\)\)$/)?.[1])
    expect(by, `chip is ${chip}`).toBeGreaterThan(0)
    // The light value sits on :root and the dark one on :root[data-scheme='dark'] (no light-dark(), see styles.css).
    const lightWhite = Number(css.match(/--elevated: color-mix\(in srgb, var\(--bg\) (\d+)%, white\);/)![1])
    const darkPanel = Number(css.match(/--elevated: color-mix\(in srgb, var\(--panel\) (\d+)%, var\(--text\)\);/)![1])
    for (const [id, theme] of EVERY)
      for (const scheme of SCHEMES) {
        const { bg: page, panel, raised, text } = theme[scheme]
        // Glass is see-through: its surfaces over the backdrop's base colour, and a lifted one is its panel.
        const bg = theme.backdrop ? over(page, theme.backdrop[scheme].at(-1)!) : page
        const elevated = theme.backdrop
          ? over(panel, bg)
          : scheme === 'light'
            ? over(fade('#ffffff', 1 - lightWhite / 100), bg)
            : over(fade(text, 1 - darkPanel / 100), panel)
        const surfaces = { bg, raised: over(raised, bg), elevated }
        for (const [name, surface] of Object.entries(surfaces)) {
          const on = over(fade(text, by), surface)
          expect(contrast(on, surface), `${id} ${scheme} chip on ${name} ${surface}`).toBeGreaterThanOrEqual(1.12)
        }
        // In the transcript (on --bg) the built-in themes' chip is at least as clear as the --raised one it replaced.
        if (id in THEMES)
          expect(contrast(over(fade(text, by), bg), bg), `${id} ${scheme} chip on the page`).toBeGreaterThanOrEqual(
            contrast(over(raised, bg), bg),
          )
      }
  })

  it('keeps amber warnings readable as text on light pages and panels', () => {
    // The Marketplace's "A community extension runs code…" warning is amber text on the light dialog's panel.
    const { light } = THEMES.default
    for (const surface of [light.bg, light.panel]) expect(contrast(light.amber, surface), `light amber on ${surface}`).toBeGreaterThanOrEqual(4.5)
  })

  it('lights a switch that is on: the knob takes the colour text has on the accent, which reads in every theme', () => {
    // In the dark the field blue with a white knob read close to disabled; --on-accent on the accent is the main
    // button's own pair, so On reads lit wherever a button does.
    const on = renderToStaticMarkup(<Switch label="On" checked onChange={() => {}} />)
    expect(on).toContain('data-[state=checked]:bg-on-accent')
    expect(on).toContain('data-[state=checked]:bg-accent')
    expect(on).toContain('group-disabled:shadow-none')
    for (const token of ['--switch-off', '--switch-well', '--switch-knob', '--switch-knob-shade', '--switch-knob-edge'])
      expect(css, token).toMatch(new RegExp(`${token}: `))
    for (const id of ['default', 'glass'] as const)
      for (const scheme of SCHEMES) {
        const { accent, 'on-accent': knob } = THEMES[id][scheme]
        expect(contrast(knob, accent), `${id} ${scheme} knob on the accent`).toBeGreaterThanOrEqual(3)
      }
  })

  it('keeps the amber Not sandboxed pill readable on its own tint', () => {
    // --warning-bg in styles.css (light in :root, then dark), read from the stylesheet: the amber mixed into the page, lighter in the light.
    expect(css).toContain('--color-warning-bg: var(--warning-bg);')
    const [lightBy, darkBy] = [...css.matchAll(/--warning-bg: color-mix\(in srgb, var\(--amber\) (\d+)%, var\(--bg\)\);/g)].map((m) => Number(m[1]))
    for (const scheme of SCHEMES) {
      const { amber, bg } = THEMES.default[scheme]
      const tint = over(fade(amber, (scheme === 'light' ? lightBy! : darkBy!) / 100), bg)
      expect(contrast(amber, tint), `${scheme} amber on ${tint}`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it("keeps button labels readable on every theme's accent", () => {
    for (const [id, theme] of EVERY)
      for (const scheme of SCHEMES) {
        const { accent, 'on-accent': onAccent } = theme[scheme]
        expect(contrast(onAccent, accent), `${id} ${scheme}`).toBeGreaterThanOrEqual(3)
      }
  })

  it('keeps the accent apart from amber, which only means Kothar needs you', () => {
    for (const id of ['default', 'glass'] as const)
      for (const scheme of SCHEMES) {
        const { accent, amber } = THEMES[id][scheme]
        const hue = (hex: string) => {
          const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
          const max = Math.max(r, g, b)
          const d = max - Math.min(r, g, b)
          const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4
          return (h * 60 + 360) % 360
        }
        const apart = Math.abs(hue(accent) - hue(amber))
        expect(Math.min(apart, 360 - apart), `${id} ${scheme}`).toBeGreaterThan(90)
      }
  })

  it('keeps body text readable on every background', () => {
    for (const [id, theme] of EVERY)
      for (const scheme of SCHEMES) {
        const { bg, panel, text } = theme[scheme]
        const backdrop: readonly string[] = theme.backdrop?.[scheme] ?? [bg]
        for (const under of backdrop)
          for (const surface of [under, over(bg, under), over(panel, under)])
            expect(contrast(text, surface), `${id} ${scheme} on ${surface}`).toBeGreaterThanOrEqual(4.5)
      }
  })
})

describe('appearance', () => {
  beforeEach(() => vi.unstubAllGlobals())

  it('starts with the default theme following the system', () => {
    const page = fakePage({ dark: true })
    startAppearance()
    expect(page.props.get('--bg')).toBe(THEMES.default.dark.bg)
    expect(page.props.get('color-scheme')).toBe('dark')
  })

  it("sets the scheme's elevation shadows with its palette", () => {
    const page = fakePage({ dark: true })
    startAppearance()
    for (const [level, shadow] of Object.entries(ELEVATION.dark)) expect(page.props.get(`--shadow-${level}`)).toBe(shadow)
    chooseAppearance({ theme: 'glass', scheme: 'light' })
    for (const [level, shadow] of Object.entries(ELEVATION.light)) expect(page.props.get(`--shadow-${level}`)).toBe(shadow)
  })

  it('applies a picked theme at once and keeps it for the next start, before the core connects', () => {
    const page = fakePage({ dark: false })
    startAppearance()
    setInstalledThemes([nord])
    chooseAppearance({ theme: 'nord' })
    for (const token of TOKENS) expect(page.props.get(`--${token}`)).toBe(nord.light[token])

    const store = new Map(page.store)
    const next = fakePage({ dark: false })
    for (const [k, v] of store) next.store.set(k, v)
    startAppearance()
    expect(next.props.get('--bg')).toBe(nord.light.bg)
  })

  it('shows Default in place of a picked theme that is no longer installed, and the theme again once it is', () => {
    const page = fakePage({ dark: true })
    startAppearance()
    setInstalledThemes([nord])
    chooseAppearance({ theme: 'nord' })
    setInstalledThemes([])
    expect(page.props.get('--bg')).toBe(THEMES.default.dark.bg)
    expect(page.store.has('kothar.themeFile')).toBe(false)
    setInstalledThemes([nord])
    expect(page.props.get('--bg')).toBe(nord.dark.bg)
  })

  it('starts on Default when the saved theme was a built-in that moved to the marketplace, without downloading it', () => {
    for (const saved of ['tokyoNight', 'gruvbox']) {
      const page = fakePage({ dark: true })
      page.store.set('kothar.theme', saved)
      startAppearance()
      expect(page.props.get('--bg'), saved).toBe(THEMES.default.dark.bg)
      setInstalledThemes([])
      expect(page.props.get('--bg'), saved).toBe(THEMES.default.dark.bg)
    }
    const page = fakePage({ dark: true })
    page.store.set('kothar.theme', 'tokyoNight')
    startAppearance()
    setInstalledThemes([CATALOG['tokyo-night']!])
    expect(page.props.get('--bg')).toBe(CATALOG['tokyo-night']!.dark.bg)
  })

  it('ignores a cached theme file that fails the check', () => {
    const page = fakePage({ dark: true })
    page.store.set('kothar.theme', 'nord')
    page.store.set('kothar.themeFile', JSON.stringify({ ...nord, dark: { ...nord.dark, bg: 'red;}body{x:y' } }))
    startAppearance()
    expect(page.props.get('--bg')).toBe(THEMES.default.dark.bg)
  })

  it('follows prefers-color-scheme under System, and ignores it once a scheme is picked', () => {
    const page = fakePage({ dark: true })
    startAppearance()
    setInstalledThemes([catppuccin])
    chooseAppearance({ theme: 'catppuccin' })
    page.setSystemDark(false)
    expect(page.props.get('--bg')).toBe(catppuccin.light.bg)
    expect(page.props.get('color-scheme')).toBe('light')

    chooseAppearance({ scheme: 'dark' })
    page.setSystemDark(false)
    expect(page.props.get('--bg')).toBe(catppuccin.dark.bg)
  })

  it('blurs Glass panels over a gradient where the window cannot see through: the browser, Windows and Linux', () => {
    const browser = fakePage()
    startAppearance()
    chooseAppearance({ theme: 'glass' })
    expect(browser.attrs.get('data-glass')).toBe('blur')
    expect(browser.props.get('background')).toContain('gradient')
    // The solid base is there for headings over scrolling rows (bg-panel-solid); the dialog tint is the window's only.
    expect(browser.props.get('--glass-base')).toBe(THEMES.glass.backdrop.dark.at(-1))
    expect(browser.props.has('--glass-dialog')).toBe(false)
    expect(browser.props.get('--glass-sheet')).toBe(THEMES.glass.sheet.dark)
    chooseAppearance({ theme: 'default' })
    expect(browser.attrs.has('data-glass')).toBe(false)
    expect(browser.props.get('background')).toBe(THEMES.default.dark.bg)
    expect(browser.props.has('--glass-base')).toBe(false)
    expect(browser.props.has('--glass-sheet')).toBe(false)

    const desktop = fakePage({ desktop: true })
    startAppearance()
    chooseAppearance({ theme: 'glass', scheme: 'light' })
    expect(desktop.attrs.get('data-glass')).toBe('blur')
    expect(desktop.props.get('background')).toContain('gradient')
    expect(desktop.bridge.setAppearance).toHaveBeenLastCalledWith({
      scheme: 'light',
      vibrancy: false,
      background: THEMES.glass.backdrop.light.at(-1),
      accents: { light: THEMES.glass.light.accent, dark: THEMES.glass.dark.accent },
    })
  })

  it('makes the macOS window see-through for Glass, tinting the page instead of blurring it', () => {
    const mac = fakePage({ desktop: true, vibrancy: true })
    startAppearance()
    chooseAppearance({ theme: 'glass', scheme: 'dark' })
    expect(mac.attrs.get('data-glass')).toBe('vibrancy')
    expect(mac.bridge.setAppearance).toHaveBeenLastCalledWith({
      scheme: 'dark',
      vibrancy: true,
      background: '#00000000',
      accents: { light: THEMES.glass.light.accent, dark: THEMES.glass.dark.accent },
    })
    expect(mac.props.has('background')).toBe(false)
    const tinted = { ...THEMES.glass.dark, ...THEMES.glass.vibrancy.dark }
    for (const token of TOKENS) expect(mac.props.get(`--${token}`)).toBe(tinted[token])
    expect(mac.props.get('--glass-base')).toBe(THEMES.glass.backdrop.dark.at(-1))
    expect(mac.props.get('--glass-dialog')).toBe(THEMES.glass.dialog.dark)
    // The gradient's popup sheet and its text colours aren't the window's.
    expect(mac.props.has('--glass-sheet')).toBe(false)
    expect(mac.props.get('--faint')).toBe('#7b808c')

    setInstalledThemes([gruvbox])
    chooseAppearance({ theme: 'gruvbox' })
    expect(mac.attrs.has('data-glass')).toBe(false)
    expect(mac.props.has('--glass-base')).toBe(false)
    expect(mac.props.has('--glass-dialog')).toBe(false)
    expect(mac.bridge.setAppearance).toHaveBeenLastCalledWith({
      scheme: 'dark',
      vibrancy: false,
      background: gruvbox.dark.bg,
      accents: { light: gruvbox.light.accent, dark: gruvbox.dark.accent },
    })
  })

  it('keeps every other theme in an opaque window, so nothing shows through stale frames', () => {
    const mac = fakePage({ desktop: true, vibrancy: true })
    startAppearance()
    setInstalledThemes(Object.values(CATALOG))
    for (const [theme] of EVERY)
      for (const scheme of SCHEMES) {
        chooseAppearance({ theme, scheme })
        const { vibrancy, background } = mac.bridge.setAppearance.mock.lastCall![0]
        expect(vibrancy, `${theme} ${scheme}`).toBe(theme === 'glass')
        if (theme !== 'glass') expect(background, `${theme} ${scheme}`).toMatch(/^#[0-9a-f]{6}$/i)
      }
  })

  it('shows a card for Default, Glass and each installed theme, and marks the current one', () => {
    fakePage({ dark: true })
    startAppearance()
    setInstalledThemes([CATALOG['tokyo-night']!, nord])
    chooseAppearance({ theme: 'tokyo-night' })
    const html = renderToStaticMarkup(
      <Tooltip.Provider>
        <Appearance />
      </Tooltip.Provider>,
    )
    for (const name of ['Default', 'Glass', 'Nord', 'Tokyo Night']) expect(html).toContain(`>${name}<`)
    expect(html).not.toContain('>Gruvbox<')
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
    expect(html).toMatch(/aria-pressed="true"[^>]*>(?:(?!<button).)*Tokyo Night/)
  })

  it('builds in only Default and Glass', () => {
    expect(Object.keys(THEMES)).toEqual(['default', 'glass'])
  })

  it('leaves the color scheme to speak for itself, with no explanation', () => {
    fakePage({ dark: true })
    startAppearance()
    const html = renderToStaticMarkup(
      <Tooltip.Provider>
        <Appearance />
      </Tooltip.Provider>,
    )
    expect(html).toContain('Base color scheme')
    expect(html).not.toContain('System follows your OS')
  })
})
