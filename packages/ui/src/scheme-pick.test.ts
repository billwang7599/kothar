// @vitest-environment jsdom
// The scheme picked in Settings → Appearance wins over the computer's (DESIGN.md → Light and dark). The window's CSS
// once wrote its light-or-dark colours with light-dark(), which the build rewrites into variables switched by
// @media (prefers-color-scheme): in a browser tab, Kothar set to Light on a dark Mac painted dark syntax highlighting,
// and Kothar set to Dark on a light Mac painted light-grey cards and message box. Each colour now has its light value
// in :root and its dark one under :root[data-scheme='dark'], which themes.tsx sets from the pick. bench/a11y/scheme.ts
// checks the computed colours in headless Chromium against the real build.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { chooseAppearance, startAppearance } from './themes.tsx'

const src = import.meta.dirname
const stylesheets = (readdirSync(src, { recursive: true }) as string[]).filter((file) => file.endsWith('.css'))
const css = readFileSync(join(src, 'styles.css'), 'utf8')
// Comments say light-dark() and prefers-color-scheme while explaining why neither is used.
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '')
const names = (block: string) => [...block.matchAll(/(--[\w-]+):/g)].map((m) => m[1])

let osDark = false
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('matchMedia', () => ({ matches: osDark, addEventListener() {}, removeEventListener() {} }))
})
afterEach(() => vi.unstubAllGlobals())

const scheme = () => document.documentElement.getAttribute('data-scheme')

test("the window's CSS never switches on the computer's scheme", () => {
  expect(stylesheets).toContain('styles.css')
  for (const file of stylesheets) {
    const text = code(readFileSync(join(src, file), 'utf8'))
    expect(text, `${file} uses light-dark(), which the build turns into the computer's scheme`).not.toMatch(/light-dark\(/)
    expect(text, `${file} switches on prefers-color-scheme`).not.toMatch(/prefers-color-scheme/)
  }
})

test("every colour the dark scheme changes has a light value, and the dark block comes before Glass's", () => {
  const light = code(css.match(/^:root \{([^}]*)\}/m)![1]!)
  const darkAt = css.indexOf(":root[data-scheme='dark'] {")
  expect(darkAt).toBeGreaterThan(0)
  const dark = names(code(css.slice(darkAt).match(/\{([^}]*)\}/)![1]!))
  expect(dark).toEqual(expect.arrayContaining(['--elevated', '--warning-bg', '--syntax-keyword', '--syntax-comment', '--pane-shade']))
  for (const name of dark) expect(names(light), `${name} has no light value in :root`).toContain(name)
  // Same specificity: Glass's see-through --elevated has to come later to win in the dark too.
  expect(css.indexOf(':root[data-glass] {')).toBeGreaterThan(darkAt)
})

test.each([
  { pick: 'light', os: 'dark' },
  { pick: 'dark', os: 'light' },
  { pick: 'light', os: 'light' },
  { pick: 'dark', os: 'dark' },
] as const)('Kothar set to $pick on a $os computer shows $pick', ({ pick, os }) => {
  osDark = os === 'dark'
  localStorage.setItem('kothar.scheme', pick)
  startAppearance()
  expect(scheme()).toBe(pick)
  expect(document.documentElement.style.colorScheme).toBe(pick)
})

test('System follows the computer, and a new pick takes over at once', () => {
  osDark = true
  startAppearance()
  expect(scheme()).toBe('dark')
  chooseAppearance({ scheme: 'light' })
  expect(scheme()).toBe('light')
  chooseAppearance({ scheme: 'system' })
  expect(scheme()).toBe('dark')
})
