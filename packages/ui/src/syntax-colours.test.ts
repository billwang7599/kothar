/// <reference types="node" />
// Syntax highlighting has to read as colour, not as plain text (DESIGN.md → Syntax colours). In the dark, keywords in
// the accent sat close to the text and names and types were the text itself, so a code block looked plain while every
// span was there. This works out each --syntax-* colour from styles.css for every theme and checks it stands far enough
// from the code block's well (contrast) and from the body text (distance in OKLab).
import { readdirSync, readFileSync } from 'node:fs'
import { checkTheme } from '@kothar/core/catalog-check'
import type { ThemePalette } from '@kothar/core/shared'
import { describe, expect, it } from 'vitest'
import { THEMES, type Theme } from './themes.tsx'

const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8')
const tints = readFileSync(new URL('./diff-tints.css', import.meta.url), 'utf8')
const catalogDir = new URL('../../core/src/test-themes/', import.meta.url)
const CATALOG: [string, Theme][] = readdirSync(catalogDir).map((name) => {
  const theme = checkTheme(JSON.parse(readFileSync(new URL(name, catalogDir), 'utf8')))
  return [theme.id, theme]
})
const BUILT_IN: [string, Theme][] = Object.entries(THEMES)

const ROLES = ['keyword', 'definition', 'type', 'string', 'number', 'comment', 'punctuation'] as const
type Role = (typeof ROLES)[number]
// The roles told apart by hue; comments and punctuation step back from the text in lightness instead.
const HUED: readonly Role[] = ['keyword', 'definition', 'type', 'string', 'number']

// The thresholds. Code is text you read, so every colour keeps WCAG AA's 4.5:1 on the well. Apart from the text: an
// OKLab distance of 10 (×100) is about five just-noticeable steps; a hued role also needs 7 of it in hue and chroma
// alone, or it reads as a tinted grey (the dark accent was 5.6 from the text that way, the colour Bill saw as plain).
const MIN_CONTRAST = 4.5
const MIN_DISTANCE = 10
const MIN_HUE_DISTANCE = 7

// Marketplace themes' own colours that can't meet a check whatever the stylesheet does with them, and why. The
// built-in themes have none.
const KNOWN: Record<string, string> = {
  // Gruvbox's text is a warm cream (L 0.89, chroma 0.06), close to any calm gold.
  'gruvbox type distance': "Gruvbox's warm text",
  'gruvbox type hue': "Gruvbox's warm text",
  // Everforest's text is a warm sand (L 0.83, chroma 0.04, hue 86), as light as the type gold and close to its own gold
  // and sage.
  'everforest type distance': "Everforest's warm text",
  'everforest type hue': "Everforest's warm text",
  'everforest string distance': "Everforest's soft green on warm text",
  'everforest string hue': "Everforest's soft green on warm text",
  'everforest number distance': "Everforest's gold on warm text",
  'everforest number hue': "Everforest's gold on warm text",
  // Kanagawa's text is a warm cream (hue 99), close to any gold, its own too; its muted text is the same cream, 0.1 darker.
  'kanagawa type distance': "Kanagawa's warm text",
  'kanagawa type hue': "Kanagawa's warm text",
  'kanagawa number distance': "Kanagawa's gold on warm text",
  'kanagawa number hue': "Kanagawa's gold on warm text",
  'kanagawa punctuation distance': "Kanagawa's muted text",
  // Rosé Pine's strings are its pale foam (chroma 0.05) on lavender text (0.03): far apart in hue, both nearly grey.
  'rose-pine string hue': "Rosé Pine's pale foam",
  // Solarized's text is a grey as light as the type gold, so only hue tells them apart; its muted text sits 0.08 under it.
  'solarized type distance': "Solarized's text is as light as the gold",
  'solarized punctuation distance': "Solarized's muted text",
  // Nord's code well (--panel) is lighter than its canvas, L 0.37: a comment at 4.5:1 on it would be as bright as
  // its muted text. Lifting its --faint to 0.68 takes it from 1.96:1 to about 3.4.
  'nord comment contrast': "Nord's light panel",
  // Tokyo Night's text is itself a periwinkle (chroma 0.06, hue 275), between the keyword's violet and the
  // definition's sky; and its muted text sits 0.09 under its text, so punctuation can't drop further and stay apart.
  'tokyo-night keyword distance': "Tokyo Night's periwinkle text",
  'tokyo-night keyword hue': "Tokyo Night's periwinkle text",
  'tokyo-night definition distance': "Tokyo Night's periwinkle text",
  'tokyo-night definition hue': "Tokyo Night's periwinkle text",
  'tokyo-night punctuation distance': "Tokyo Night's muted text",
}

// --- Colour maths (CSS Color 4) ---

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055)
const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number]
const toHex = (rgb: number[]) =>
  `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, '0')).join('')}`

function oklab(hex: string): [number, number, number] {
  const [r, g, b] = channels(hex).map(toLinear) as [number, number, number]
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ]
}

function oklch(hex: string): [number, number, number] {
  const [l, a, b] = oklab(hex)
  return [l, Math.hypot(a, b), ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360]
}

function linearFromOklch(l: number, c: number, h: number) {
  const a = c * Math.cos((h * Math.PI) / 180)
  const b = c * Math.sin((h * Math.PI) / 180)
  const L = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3
  const M = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3
  const S = (l - 0.0894841775 * a - 1.291485548 * b) ** 3
  return [
    4.0767416621 * L - 3.3077115913 * M + 0.2309699292 * S,
    -1.2684380046 * L + 2.6097574011 * M - 0.3413193965 * S,
    -0.0041960863 * L - 0.7034186147 * M + 1.707614701 * S,
  ]
}

const inGamut = (l: number, c: number, h: number) => linearFromOklch(l, c, h).every((v) => v >= -1e-4 && v <= 1 + 1e-4)

// A colour outside sRGB loses chroma until it fits, as CSS Color 4 maps it.
function fromOklch(l: number, c: number, h: number) {
  let chroma = c
  while (chroma > 0 && !inGamut(l, chroma, h)) chroma -= 0.001
  return toHex(linearFromOklch(l, Math.max(0, chroma), h).map((v) => toGamma(Math.max(0, v))))
}

function luminance(hex: string) {
  const [r, g, b] = channels(hex).map(toLinear) as [number, number, number]
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}

const distance = (a: string, b: string) => {
  const [p, q] = [oklab(a), oklab(b)]
  return Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]) * 100
}

const hueDistance = (a: string, b: string) => {
  const [p, q] = [oklab(a), oklab(b)]
  return Math.hypot(p[1] - q[1], p[2] - q[2]) * 100
}

function over(top: string, under: string) {
  const alpha = top.length === 9 ? parseInt(top.slice(7), 16) / 255 : 1
  return toHex([0, 1, 2].map((i) => channels(top)[i]! * alpha + channels(under)[i]! * (1 - alpha)))
}

// --- The stylesheet's forms ---

// The light value in :root, the dark one in :root[data-scheme='dark'] (or the light one, when the dark doesn't change it).
const block = (selector: string) => css.match(new RegExp(`^${selector.replace(/[[\]]/g, '\\$&')} \\{([^}]*)\\}`, 'm'))?.[1] ?? ''
const LIGHT = block(':root')
const DARK = block(":root[data-scheme='dark']")

function declared(role: Role) {
  const light = LIGHT.match(new RegExp(`--syntax-${role}: ([^;]+);`))?.[1]
  if (!light) throw new Error(`styles.css's :root has no --syntax-${role}`)
  return { light, dark: DARK.match(new RegExp(`--syntax-${role}: ([^;]+);`))?.[1] ?? light }
}

// The three forms a --syntax-* colour takes: a theme token, a fixed OKLCh colour, or a token with its lightness
// floored (max) or capped (min). That last one is OKLab, not OKLCh: Chromium drops a near-grey's hue in
// `oklch(from …)` and paints it at hue 0, so a grey comment came out faintly pink.
function resolve(form: string, palette: ThemePalette) {
  const token = form.match(/^var\(--([\w-]+)\)$/)
  if (token) return palette[token[1] as keyof ThemePalette]
  const fixed = form.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)
  if (fixed) return fromOklch(Number(fixed[1]), Number(fixed[2]), Number(fixed[3]))
  const relative = form.match(/^oklab\(from var\(--([\w-]+)\) (max|min)\(l, ([\d.]+)\) a b\)$/)
  if (relative) {
    const [l, c, h] = oklch(palette[relative[1] as keyof ThemePalette])
    const bound = Number(relative[3])
    return fromOklch(relative[2] === 'max' ? Math.max(l, bound) : Math.min(l, bound), c, h)
  }
  throw new Error(`themes can't check the form ${form}`)
}

// The code block's well is --panel over the canvas (DESIGN.md → Code block); a code view or diff sits on the canvas.
// Glass draws both over its backdrop, or over the OS blur on the see-through window (its vibrancy tints).
function wells(theme: Theme, scheme: 'dark' | 'light') {
  const palettes = [theme[scheme], ...(theme.vibrancy ? [{ ...theme[scheme], ...theme.vibrancy[scheme] }] : [])]
  const under: readonly string[] = theme.backdrop?.[scheme] ?? [theme[scheme].bg]
  return palettes.flatMap(({ bg, panel }) => under.flatMap((u) => [over(bg, u), over(panel, over(bg, u))]))
}

type Row = { theme: string; role: Role; colour: string; contrast: number; distance: number; hue: number }

function rows([id, theme]: [string, Theme], scheme: 'dark' | 'light'): Row[] {
  const palette = theme[scheme]
  return ROLES.map((role) => {
    const colour = resolve(declared(role)[scheme], palette)
    return {
      theme: id,
      role,
      colour,
      contrast: Math.min(...wells(theme, scheme).map((well) => contrast(colour, well))),
      distance: distance(colour, palette.text.slice(0, 7)),
      hue: hueDistance(colour, palette.text.slice(0, 7)),
    }
  })
}

function failures(row: Row, { apart }: { apart: boolean }) {
  const found: string[] = []
  if (row.contrast < MIN_CONTRAST) found.push('contrast')
  if (apart && row.distance < MIN_DISTANCE) found.push('distance')
  if (apart && HUED.includes(row.role) && row.hue < MIN_HUE_DISTANCE) found.push('hue')
  return found.map((check) => `${row.theme} ${row.role} ${check}`)
}

const describeRow = (r: Row) =>
  `${r.theme} ${r.role} ${r.colour}: ${r.contrast.toFixed(2)}:1, ${r.distance.toFixed(1)} from the text (${r.hue.toFixed(1)} in hue)`

describe('syntax colours', () => {
  it('declares every role once per scheme, and the tok-* rules and diff tints use them', () => {
    // Once for the light in :root, and at most once more for the dark (DESIGN.md → Light and dark).
    for (const role of ROLES) expect(LIGHT.match(new RegExp(`--syntax-${role}:`, 'g')), role).toHaveLength(1)
    for (const role of ROLES) expect(css.match(new RegExp(`--syntax-${role}:`, 'g'))!.length, role).toBe(DARK.includes(`--syntax-${role}:`) ? 2 : 1)
    for (const role of ROLES) expect(css, role).toContain(`color: var(--dt-${role}, var(--syntax-${role}));`)
    for (const role of ROLES) expect(tints, role).toContain(`--dt-${role}: color-mix(in srgb,var(--syntax-${role}) 70%,var(--text));`)
  })

  it('sets no custom property on a word, only on the line', () => {
    // A code block has thousands of spans: an earlier --tok on each made every code row about 50% slower to style as
    // it scrolled in (DESIGN.md → Syntax colours). A diff line sets its tints once instead.
    const tokRules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]*\.tok-[^{}]*)\{([^}]*)\}/g)]
    expect(tokRules.length).toBeGreaterThan(5)
    for (const [, selector, body] of tokRules) expect(body, selector!.trim()).not.toMatch(/(^|;)\s*--/)
    expect(tints).toMatch(/^\.diff-tinted \{$/m)
    expect(tints.replace(/\/\*[\s\S]*?\*\//g, '')).not.toContain('.tok-')
  })

  it('keeps fixed dark hues inside sRGB, so no browser has to map them', () => {
    for (const role of ROLES) {
      const fixed = declared(role).dark.match(/^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/)
      if (fixed) expect(inGamut(Number(fixed[1]), Number(fixed[2]), Number(fixed[3])), role).toBe(true)
    }
  })

  it('stands every dark colour apart from the well and the text in the built-in themes', () => {
    for (const theme of BUILT_IN)
      for (const row of rows(theme, 'dark')) expect(failures(row, { apart: true }), describeRow(row)).toEqual([])
  })

  it('stands every dark colour apart in the Marketplace themes too, but for their known limits', () => {
    const found = CATALOG.flatMap((theme) => rows(theme, 'dark').flatMap((row) => failures(row, { apart: true })))
    expect(found.filter((failure) => !KNOWN[failure])).toEqual([])
    // A limit that no longer holds comes off the list.
    expect(Object.keys(KNOWN).filter((known) => !found.includes(known))).toEqual([])
  })

  it('keeps every light colour readable on the well in every theme', () => {
    // In the light the theme's own tokens already read as colour (the accent is a strong blue); names and types stay
    // the text, set apart by weight, so only contrast is checked there.
    for (const theme of [...BUILT_IN, ...CATALOG])
      for (const row of rows(theme, 'light')) expect(failures(row, { apart: false }), describeRow(row)).toEqual([])
  })

  it('leaves the light colours as the themes made them, but for two too faint on Glass', () => {
    // Glass's see-through window let the accent (4.10:1) and its green (3.93:1) fall under 4.5; capping their
    // lightness lifts both, and moves Default's by under two just-noticeable steps (its accent 4.50:1 on the panel to 5.17).
    const capped = { keyword: 'oklab(from var(--accent) min(l, 0.5) a b)', string: 'oklab(from var(--green) min(l, 0.48) a b)' }
    for (const role of ROLES) {
      const { light } = declared(role)
      if (role in capped) expect(light, role).toBe(capped[role as keyof typeof capped])
      else expect(light, role).toMatch(/^var\(--[\w-]+\)$/)
    }
    for (const token of ['accent', 'green'] as const) {
      const form = capped[token === 'accent' ? 'keyword' : 'string']
      expect(distance(resolve(form, THEMES.default.light), THEMES.default.light[token]), token).toBeLessThan(4)
    }
  })
})
