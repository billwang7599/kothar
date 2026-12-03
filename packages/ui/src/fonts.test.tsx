// @vitest-environment jsdom
import { domAnimation, LazyMotion } from 'motion/react'
import { Tooltip } from 'radix-ui'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test } from 'vitest'
import { DEFAULT_FONTS, FONT_CHOICES, setFonts, SIZE_CHOICES, startFonts, storedFonts } from './fonts.ts'
import { AppearancePage } from './settings/appearance.tsx'
import { searchSettings, settingsIndex } from './settings/search.ts'
import appearanceSource from './settings/appearance.tsx?raw'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
const styles = readFileSync(join(import.meta.dirname, 'styles.css'), 'utf8')

const html = document.documentElement
let root: Root
let host: HTMLElement

beforeEach(() => {
  localStorage.clear()
  startFonts()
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
const select = (label: string) => host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!

test('defaults leave existing windows exactly as before: no inline font or scale on <html>', () => {
  expect(DEFAULT_FONTS).toEqual({ font: 'default', size: 13 })
  expect(html.style.getPropertyValue('--sans')).toBe('')
  expect(html.style.getPropertyValue('--text-scale')).toBe('')
  // The stylesheet's own sizes at scale 1 are the old fixed ones.
  expect(styles).toContain('--text-scale: 1;')
  expect(styles).toContain('--text-ui: calc(13px * var(--text-scale));')
  expect(styles).toContain('--text-body: calc(14px * var(--text-scale));')
})

test('at most five fonts, all bundled, and four sizes around the 13 px default', () => {
  expect(FONT_CHOICES.length).toBeLessThanOrEqual(5)
  expect(FONT_CHOICES[0]).toMatchObject({ value: 'default', label: 'Default' })
  expect(SIZE_CHOICES.map((c) => c.label)).toEqual(['Small', 'Default', 'Large', 'Larger'])
  expect(styles).toContain("@import '@fontsource-variable/inter/wght.css'")
  expect(styles).toContain("@import '@fontsource-variable/atkinson-hyperlegible-next/wght.css'")
  expect(styles).not.toMatch(/@import url\(['"]?https?:/)
})

test('a choice applies at once to <html>: the font through --sans, the size through --text-scale', () => {
  act(() => setFonts({ font: 'inter', size: 15 }))
  expect(html.style.getPropertyValue('--sans')).toContain("'Inter Variable'")
  expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(15 / 13)
  expect(html.dataset.font).toBe('inter')
  // Code keeps its monospace font: --mono is never touched.
  expect(html.style.getPropertyValue('--mono')).toBe('')
  act(() => setFonts({ font: 'default', size: 13 }))
  expect(html.style.getPropertyValue('--sans')).toBe('')
  expect(html.style.getPropertyValue('--text-scale')).toBe('')
})

test('the choices persist and come back on reload', () => {
  setFonts({ font: 'atkinson', size: 12 })
  expect(localStorage.getItem('kothar.font')).toBe('atkinson')
  expect(localStorage.getItem('kothar.fontSize')).toBe('12')
  html.removeAttribute('style')
  startFonts()
  expect(html.style.getPropertyValue('--sans')).toContain('Atkinson Hyperlegible Next')
  expect(Number(html.style.getPropertyValue('--text-scale'))).toBeCloseTo(12 / 13)
})

test('an unknown saved font or size falls back to the default', () => {
  expect(storedFonts('comic', '99')).toEqual(DEFAULT_FONTS)
  expect(storedFonts(null, null)).toEqual(DEFAULT_FONTS)
  expect(storedFonts('system', '14')).toEqual({ font: 'system', size: 14 })
})

test('Settings → Appearance shows Font and Font size in Display, before Chat width, following the saved choice', () => {
  page()
  expect(select('Font').textContent).toContain('Default')
  expect(select('Font size').textContent).toContain('Default')
  act(() => setFonts({ font: 'system', size: 14 }))
  expect(select('Font').textContent).toContain('System')
  expect(select('Font size').textContent).toContain('Large')
  expect(appearanceSource.indexOf('<FontRows />')).toBeLessThan(appearanceSource.indexOf('<ChatWidthRow />'))
})

test('settings search finds them', () => {
  const index = settingsIndex({ engines: [], extensions: [] } as unknown as Parameters<typeof settingsIndex>[0])
  expect(searchSettings(index, 'font size').map((r) => r.label)).toContain('Font size')
  expect(searchSettings(index, 'typeface').map((r) => r.label)).toContain('Font')
})

test('dialog and page titles scale with the text: no fixed 16 or 18 px titles in Settings or the Marketplace', () => {
  const sources = import.meta.glob(['./settings.tsx', './marketplace.tsx', './settings/*.tsx', './folder-copies.tsx'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>
  for (const [file, source] of Object.entries(sources)) expect(source, file).not.toMatch(/text-\[1[68]px\]/)
})
