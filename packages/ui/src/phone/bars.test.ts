// @vitest-environment jsdom
// The device's own bars on a phone or tablet (DESIGN.md → Touch): the status bar at the top and the strip behind the home
// gesture take the colour Kothar shows, from the page's first paint, through every change of scheme or theme.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ThemeFile } from '@kothar/core/shared'
import { chooseAppearance, setInstalledThemes, startAppearance, THEMES } from '../themes.tsx'

const ui = join(import.meta.dirname, '../..')
const page = new DOMParser().parseFromString(readFileSync(join(ui, 'index.html'), 'utf8'), 'text/html')
const first = [...page.querySelectorAll('head script')].map((s) => s.textContent ?? '').find((s) => s.includes('theme-color'))!

let osDark = false
let osChanged = () => {}
beforeEach(() => {
  localStorage.clear()
  osDark = false
  vi.stubGlobal('matchMedia', () => ({ matches: osDark, addEventListener: (_: string, l: () => void) => void (osChanged = l) }))
  document.head.innerHTML = [...page.querySelectorAll('meta[name=theme-color], link[rel=manifest]')].map((e) => e.outerHTML).join('')
  document.documentElement.removeAttribute('style')
  document.documentElement.removeAttribute('data-scheme')
})
afterEach(() => vi.unstubAllGlobals())

const LIGHT = THEMES.default.light.bg
const DARK = THEMES.default.dark.bg
const bars = () => [...document.querySelectorAll<HTMLMetaElement>('meta[name=theme-color]')].map((m) => m.content)
const manifest = () => document.querySelector('link[rel=manifest]')!.getAttribute('href')
const open = (protocol = 'https:') => new Function('location', 'document', first)({ protocol }, document)
const painted = () => document.documentElement.style.background
const css = (hex: string) => Object.assign(document.createElement('i'), { style: `background:${hex}` }).style.background
const forest = { id: 'forest', name: 'Forest', dark: { ...THEMES.default.dark, bg: '#102010' }, light: { ...THEMES.default.light, bg: '#e0f0e0' } } as unknown as ThemeFile

test('the bars take the picked scheme over the device’s, and follow a new pick or the device at once', () => {
  localStorage.setItem('kothar.scheme', 'dark')
  startAppearance()
  expect(bars()).toEqual([DARK, DARK])
  chooseAppearance({ scheme: 'light' })
  expect(bars()).toEqual([LIGHT, LIGHT])
  chooseAppearance({ scheme: 'system' })
  osDark = true
  osChanged()
  expect(bars()).toEqual([DARK, DARK])
})

test('the bars follow the theme: a Marketplace one, and Glass by its solid backdrop colour', () => {
  startAppearance()
  setInstalledThemes([forest])
  chooseAppearance({ theme: 'forest' })
  expect(bars()).toEqual(['#e0f0e0', '#e0f0e0'])
  chooseAppearance({ theme: 'glass', scheme: 'dark' })
  expect(new Set(bars())).toEqual(new Set([THEMES.glass.backdrop.dark.at(-1)]))
})

test('the next load paints the page and the bars in the colour last shown, before the app’s code', () => {
  startAppearance()
  setInstalledThemes([forest])
  chooseAppearance({ theme: 'forest', scheme: 'dark' })
  document.documentElement.removeAttribute('style')
  open()
  expect(painted()).toBe(css('#102010'))
  expect(bars()).toEqual(['#102010', '#102010'])
  expect(document.documentElement.dataset.scheme).toBe('dark')
  // Then the app keeps it in step with the theme.
  chooseAppearance({ theme: 'default' })
  expect(painted()).toBe(css(DARK))
})

test('a first visit starts in the device’s light or dark; the desktop window is left alone', () => {
  open('http:')
  expect(painted()).toBe('')
  open()
  expect(painted()).toBe(css(LIGHT))
  osDark = true
  open()
  expect(painted()).toBe(css(DARK))
})

test('an installed app’s strip follows the device with System, and takes the pick’s colour with Light or Dark', () => {
  // Named here, one colour would show in the light and the dark alike.
  expect(JSON.parse(readFileSync(join(ui, 'public/manifest.webmanifest'), 'utf8'))).not.toHaveProperty('theme_color')
  startAppearance()
  expect(manifest()).toBe('/manifest.webmanifest')
  // Not mid-visit: the browser would offer to install again.
  chooseAppearance({ scheme: 'dark' })
  expect(manifest()).toBe('/manifest.webmanifest')
  startAppearance()
  expect(manifest()).toBe(`/manifest.webmanifest?color=${DARK.slice(1)}`)
})
