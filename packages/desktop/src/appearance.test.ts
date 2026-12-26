import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type Appearance, appearanceSaver, DEFAULT_BACKGROUND, openingAppearance } from './appearance.ts'
import { startPageUrl } from './start-page.ts'

let dir = ''
let file = ''
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'kothar-appearance-'))
  file = join(dir, 'appearance.json')
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

it("opens a first launch in the Default theme's own background, light or dark as the computer is", () => {
  // The same pair the page itself starts a first load in (packages/ui/index.html, checked against themes.tsx).
  expect(readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8')).toContain(`'${DEFAULT_BACKGROUND.light} ${DEFAULT_BACKGROUND.dark}'`)
  expect(openingAppearance(file, true)).toEqual({ scheme: 'system', vibrancy: false, background: DEFAULT_BACKGROUND.dark })
  expect(openingAppearance(file, false).background).toBe(DEFAULT_BACKGROUND.light)
})

it('opens as it looked last', () => {
  const look: Appearance = { scheme: 'light', vibrancy: false, background: '#fdf6e3' }
  appearanceSaver(file)(look, true)
  expect(openingAppearance(file, true)).toEqual(look)
  const glass: Appearance = { scheme: 'system', vibrancy: true, background: '#00000000' }
  appearanceSaver(file)(glass, true)
  expect(openingAppearance(file, false)).toEqual(glass)
})

it("doesn't open dark once the computer turned light", () => {
  appearanceSaver(file)({ scheme: 'system', vibrancy: false, background: '#1a1b26' }, true)
  expect(openingAppearance(file, true).background).toBe('#1a1b26')
  expect(openingAppearance(file, false).background).toBe(DEFAULT_BACKGROUND.light)
})

it('ignores a damaged file and anything that is no appearance', () => {
  for (const text of ['{"scheme":"li', 'null', '{"scheme":"system","vibrancy":false,"background":"red;}body{","dark":true}']) {
    writeFileSync(file, text)
    expect(openingAppearance(file, true).background).toBe(DEFAULT_BACKGROUND.dark)
  }
  rmSync(file)
  appearanceSaver(file)({ scheme: 'odd', vibrancy: 1, background: 2 } as unknown as Appearance, true)
  expect(readdirSync(dir)).toEqual([])
})

it('writes only what changed', () => {
  const save = appearanceSaver(file)
  save({ scheme: 'system', vibrancy: false, background: '#111111' }, true)
  writeFileSync(file, 'untouched')
  save({ scheme: 'system', vibrancy: false, background: '#111111' }, true)
  expect(readFileSync(file, 'utf8')).toBe('untouched')
})

it('the start page is the window colour alone, with a line for a long start', () => {
  const page = decodeURIComponent(startPageUrl({ vibrancy: false, background: '#0e1016' }, true))
  expect(page).toContain('background: #0e1016;')
  expect(page).toContain('Opening Kothar…')
  expect(decodeURIComponent(startPageUrl({ vibrancy: true, background: '#00000000' }, true))).toContain('background: transparent;')
})
