// @vitest-environment jsdom
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import type { SystemFont } from '@kothar/core/shared'
import {
  DEFAULT_FONTS,
  familyValue,
  FONT_CHOICES,
  loadInstalledFonts,
  nearestWeight,
  resetInstalledFonts,
  setFonts,
  SIZE_CHOICES,
  startFonts,
  storedFonts,
  weightsFor,
} from './fonts.ts'
import { AppearancePage } from './settings/appearance.tsx'
import { searchSettings, settingsIndex } from './settings/search-index.ts'
import appearanceSource from './settings/appearance.tsx?raw'

// The machine's fonts are never read: the core's list is this one.
const INSTALLED: SystemFont[] = [
  { family: 'Avenir Next', weights: [400, 500, 600, 700] },
  { family: 'Helvetica Neue', weights: [300, 400, 700] },
  { family: 'Osaka', weights: [] },
]
const fetchInstalledFonts = vi.hoisted(() => vi.fn())
vi.mock('./connection.ts', async (original) => ({ ...(await original<typeof import('./connection.ts')>()), fetchInstalledFonts }))

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
// jsdom lacks it; Radix's menu scrolls the checked row into view as it opens.
Element.prototype.scrollIntoView = vi.fn()
const source = (file: string) => readFileSync(join(import.meta.dirname, file), 'utf8')
const styles = source('styles.css')

const html = document.documentElement
let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  startFonts()
  resetInstalledFonts()
  fetchInstalledFonts.mockReset().mockResolvedValue(INSTALLED)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  localStorage.clear()
  startFonts()
})

const page = () =>
  act(() =>
    root.render(
      <LazyMotion features={domAnimation}>
        <Tooltip.Provider>
          <AppearancePage />
        </Tooltip.Provider>
      </LazyMotion>,
    ),
  )
const select = (label: string) => host.querySelector<HTMLElement>(`button[aria-label="${label}"]`)!
const open = async (label: string) => {
  await act(async () => void select(label).dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
}
const close = () => act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
const rows = () => [...document.querySelectorAll<HTMLElement>('[role="option"]')]
const options = () => rows().map((o) => o.textContent?.replace('✓', ''))
const pick = (text: string) =>
  act(() => void rows().find((o) => o.textContent?.endsWith(text))!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
const listed = () => act(() => loadInstalledFonts(fetchInstalledFonts))

test('defaults leave existing windows exactly as before: no inline font, scale or weight on <html>', () => {
  expect(DEFAULT_FONTS).toEqual({ font: 'default', size: 13, weight: 400 })
  expect(html.style.getPropertyValue('--sans')).toBe('')
  expect(html.style.getPropertyValue('--text-scale')).toBe('')
  expect(html.style.getPropertyValue('--weight')).toBe('')
  // The stylesheet's own sizes at scale 1: 13 for UI and reading text alike, as macOS's Body.
  expect(styles).toContain('--text-scale: 1;')
  expect(styles).toContain('--text-ui: calc(13px * var(--text-scale));')
  expect(styles).toContain('--text-body: calc(13px * var(--text-scale));')
  expect(styles).toContain('--text-lead: calc(14px * var(--text-scale));')
  // With no --weight, the heavier weights are the old 500, 600, 700 and 800.
  expect(styles).toContain('--weight-medium: min(900, calc(var(--weight, 400) + 100));')
  expect(styles).toContain('--weight-bold: min(900, calc(var(--weight, 400) + 300));')
  expect(styles).toContain('--font-weight-semibold: var(--weight-semibold);')
  // No fixed weight is left to stay put while the rest moves.
  expect(styles).not.toMatch(/font-weight: [1-9]00;|font: [1-9]00 /)
})

test('bundled fonts only, nothing from the web; px sizes around the 13 px default; named weights', () => {
  expect(FONT_CHOICES[0]).toMatchObject({ value: 'default', label: 'Default' })
  expect(SIZE_CHOICES).toContain(13)
  expect(source('fonts-late.css')).toContain("@import '@fontsource-variable/inter/wght.css'")
  for (const css of [styles, source('fonts-mono.css'), source('fonts-late.css')]) expect(css).not.toMatch(/https?:/)
})

test("IBM Plex Mono's rules are the package's own: Latin at launch, every other range once idle", () => {
  const require = createRequire(import.meta.url)
  // What a rule covers and the file it takes: 'ibm-plex-mono-latin-400-normal 400 U+0000-00FF,…'.
  const rules = (css: string) =>
    css.split('@font-face').slice(1).map((rule) => {
      const [, file] = /\/([\w-]+)\.woff2/.exec(rule)!
      return [file, /font-weight: (\d+)/.exec(rule)![1], /unicode-range: ([^;]+)/.exec(rule)![1]].join(' ')
    })
  const wanted = [400, 500, 600].flatMap((weight) => rules(readFileSync(require.resolve(`@fontsource/ibm-plex-mono/${weight}.css`), 'utf8')))
  const latin = (rule: string) => /-latin-\d/.test(rule)
  expect(wanted.filter(latin)).toHaveLength(3)
  expect(rules(source('fonts-mono.css'))).toEqual(wanted.filter(latin))
  expect(rules(source('fonts-late.css'))).toEqual(wanted.filter((rule) => !latin(rule)))
})

test('a choice applies at once to <html>: font through --sans, size through --text-scale, weight through --weight', () => {
  act(() => setFonts({ font: 'inter', size: 15, weight: 500 }))
  expect(html.style.getPropertyValue('--sans')).toContain("'Inter Variable'")
  expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(15 / 13)
  expect(html.style.getPropertyValue('--weight')).toBe('500')
  expect(html.style.getPropertyValue('--mono')).toBe('')
  act(() => setFonts({ font: familyValue('Helvetica Neue') }))
  expect(html.style.getPropertyValue('--sans')).toMatch(/^"Helvetica Neue", 'Archivo Variable'/)
  expect(html.dataset.font).toBe('family')
  act(() => setFonts(DEFAULT_FONTS))
  expect(html.getAttribute('style') ?? '').toBe('')
})

test('the choices persist and come back on reload; old saved sizes still read', () => {
  setFonts({ font: familyValue('Avenir Next'), size: 17, weight: 300 })
  expect(localStorage.getItem('kothar.font')).toBe('family:Avenir Next')
  expect(localStorage.getItem('kothar.fontWeight')).toBe('300')
  html.removeAttribute('style')
  startFonts()
  expect(html.style.getPropertyValue('--sans')).toContain('"Avenir Next"')
  expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(17 / 13)
  expect(html.style.getPropertyValue('--weight')).toBe('300')
  // What the old menu saved (12, 13, 14, 15 with no weight) reads the same.
  expect(storedFonts('atkinson', '12', null)).toEqual({ font: 'atkinson', size: 12, weight: 400 })
})

test('anything unreadable falls back to the default', () => {
  expect(storedFonts('comic', '99', '450')).toEqual(DEFAULT_FONTS)
  expect(storedFonts('family:  ', 'x', '1000')).toEqual(DEFAULT_FONTS)
  expect(storedFonts(null, null, null)).toEqual(DEFAULT_FONTS)
})

test("weights: a bundled font has them all, an installed one only its own, an unknown one all (the browser picks)", () => {
  expect(weightsFor('inter', INSTALLED)).toEqual([300, 400, 500, 600, 700])
  expect(weightsFor(familyValue('helvetica neue'), INSTALLED)).toEqual([300, 400, 700])
  expect(weightsFor(familyValue('Osaka'), INSTALLED)).toEqual([300, 400, 500, 600, 700])
  expect(weightsFor(familyValue('Avenir Next'), undefined)).toEqual([300, 400, 500, 600, 700])
  expect(nearestWeight(300, [400, 500, 600, 700])).toBe(400)
  expect(nearestWeight(600, [300, 400, 700])).toBe(700)
  expect(nearestWeight(500, [300, 400, 700])).toBe(400)
})

test('Font and Text size sit in Display before Chat width, Font weight under More, and follow the saved choice', () => {
  page()
  expect(select('Font').textContent).toContain('Default')
  expect(select('Text size').textContent).toBe('13 px (default)')
  expect(select('Font weight').textContent).toBe('Regular 400')
  act(() => setFonts({ font: 'system', size: 14, weight: 600 }))
  expect(select('Font').textContent).toContain('System')
  expect(select('Text size').textContent).toBe('14 px')
  expect(select('Font weight').textContent).toBe('Semibold 600')
  expect(appearanceSource.indexOf('<FontRow />')).toBeLessThan(appearanceSource.indexOf('<ChatWidthRow />'))
})

test('the installed fonts are asked for only when a menu opens, once, and listed after the bundled ones', async () => {
  page()
  expect(fetchInstalledFonts).not.toHaveBeenCalled()
  await open('Font')
  expect(fetchInstalledFonts).toHaveBeenCalledTimes(1)
  expect(options()).toEqual(['Default', 'System', 'Inter', 'Atkinson Hyperlegible', 'Custom…', 'Avenir Next', 'Helvetica Neue', 'Osaka'])
  expect(document.body.textContent).toContain('Installed fonts')
  // Each row shows in its own font.
  expect(rows().find((r) => r.textContent?.endsWith('Avenir Next'))!.querySelector('span[style]')!.getAttribute('style')).toContain('Avenir Next')
  pick('Helvetica Neue')
  expect(localStorage.getItem('kothar.font')).toBe('family:Helvetica Neue')
  await open('Font weight')
  expect(fetchInstalledFonts).toHaveBeenCalledTimes(1)
})

test('the weight menu lists only the weights the font has, each in its weight; a missing one falls to the nearest', async () => {
  await listed()
  act(() => setFonts({ weight: 600 }))
  page()
  await open('Font weight')
  expect(options()).toEqual(['Light 300', 'Regular 400', 'Medium 500', 'Semibold 600', 'Bold 700'])
  expect(rows().map((r) => r.querySelector('span[style]')?.getAttribute('style'))).toEqual(
    [300, 400, 500, 600, 700].map((w) => `font-weight: ${w};`),
  )
  close()
  await open('Font')
  pick('Helvetica Neue')
  // Helvetica Neue has 300, 400 and 700: 600 becomes 700, quietly.
  expect(localStorage.getItem('kothar.fontWeight')).toBe('700')
  expect(select('Font weight').textContent).toBe('Bold 700')
  await open('Font weight')
  expect(options()).toEqual(['Light 300', 'Regular 400', 'Bold 700'])
  expect(document.body.textContent).not.toMatch(/not available|error/i)
})

test('a saved font that is no longer installed says so, and still applies with the default font behind it', async () => {
  act(() => setFonts({ font: familyValue('Gone Sans') }))
  page()
  expect(select('Font').textContent).toBe('Gone Sans')
  await open('Font')
  expect(select('Font').textContent).toBe('Gone Sans (not installed)')
  expect(html.style.getPropertyValue('--sans')).toContain("'Archivo Variable'")
})

test('Custom… takes a typed font name or px size; a bad size says why and saves nothing', async () => {
  page()
  await open('Text size')
  pick('Custom…')
  const box = host.querySelector<HTMLInputElement>('input[aria-label="Text size in px"]')!
  const type = (input: HTMLInputElement, text: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  type(box, '50')
  expect(host.textContent).toContain('9 to 32 px')
  type(box, '17')
  act(() => void box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(localStorage.getItem('kothar.fontSize')).toBe('17')
  expect(select('Text size').textContent).toBe('17 px')
  await open('Font')
  pick('Custom…')
  const name = host.querySelector<HTMLInputElement>('input[aria-label="Font name"]')!
  type(name, 'Comic Neue')
  act(() => void name.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
  expect(localStorage.getItem('kothar.font')).toBe('family:Comic Neue')
})

test('settings search finds them', () => {
  const index = settingsIndex({ engines: [], extensions: [] } as unknown as Parameters<typeof settingsIndex>[0])
  expect(searchSettings(index, 'font size').map((r) => r.label)).toContain('Text size')
  expect(searchSettings(index, 'typeface').map((r) => r.label)).toContain('Font')
  expect(searchSettings(index, 'font weight').map((r) => r.label)).toContain('Font weight')
})

test('dialog and page titles scale with the text: no fixed 16 or 18 px titles in Settings or the Marketplace', () => {
  const sources = import.meta.glob(['./settings.tsx', './marketplace.tsx', './settings/*.tsx', './folder-copies.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  for (const [file, source] of Object.entries(sources)) expect(source, file).not.toMatch(/text-\[1[68]px\]/)
})

describe('a touch screen starts with larger text (DESIGN.md → Touch)', () => {
  test('a phone defaults to 16 px and a tablet to 15, before the first render; a mouse keeps 13', () => {
    startFonts('phone')
    expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(16 / 13)
    // The smallest token, 10 px on a desktop, is 12 px or more on a phone.
    expect(10 * Number(html.style.getPropertyValue('--text-scale'))).toBeGreaterThanOrEqual(12)
    startFonts('tablet')
    expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(15 / 13)
    // jsdom has no touch screen: the desktop's 13, with nothing inline.
    startFonts()
    expect(html.style.getPropertyValue('--text-scale')).toBe('')
  })

  test('Text size shows the device’s real default, a saved size still wins, and Default goes back to the touch default', async () => {
    startFonts('phone')
    page()
    expect(select('Text size').textContent).toBe('16 px (default)')
    await open('Text size')
    expect(options()).toContain('16 px (default)')
    expect(options()).toContain('13 px')
    pick('14 px')
    expect(localStorage.getItem('kothar.fontSize')).toBe('14')
    expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(14 / 13)
    // A size the user saved wins over the touch default on the next load.
    act(() => startFonts('phone'))
    expect(select('Text size').textContent).toBe('14 px')
    await open('Text size')
    pick('16 px (default)')
    // Default isn't saved as a number, so it follows the device's default.
    expect(localStorage.getItem('kothar.fontSize')).toBeNull()
    expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(16 / 13)
    // Changing only the weight on a phone doesn't pin the size either.
    act(() => setFonts({ weight: 500 }))
    expect(localStorage.getItem('kothar.fontSize')).toBeNull()
  })
})
