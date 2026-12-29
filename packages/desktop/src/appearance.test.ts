import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { type Appearance, appearanceSaver, DEFAULT_ACCENTS, DEFAULT_BACKGROUND, openingAppearance } from './appearance.ts'
import { passOnRing, startPageUrl } from './start-page.ts'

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
  expect(openingAppearance(file, true)).toEqual({ scheme: 'system', vibrancy: false, background: DEFAULT_BACKGROUND.dark, accents: DEFAULT_ACCENTS })
  expect(openingAppearance(file, false).background).toBe(DEFAULT_BACKGROUND.light)
})

it('opens as it looked last', () => {
  const look: Appearance = { scheme: 'light', vibrancy: false, background: '#fdf6e3', accents: { light: '#026dad', dark: '#46a6ef' } }
  appearanceSaver(file)(look, true)
  expect(openingAppearance(file, true)).toEqual(look)
  const glass: Appearance = { scheme: 'system', vibrancy: true, background: '#00000000', accents: DEFAULT_ACCENTS }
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

it("opens in the accents saved, light and dark, and in Default's for a missing or odd one", () => {
  const look = { scheme: 'system', vibrancy: false, background: '#1a1b26', dark: true }
  const accents = (saved: unknown) => {
    writeFileSync(file, JSON.stringify({ ...look, accents: saved }))
    const opened = openingAppearance(file, true)
    // Never at the cost of the rest.
    expect(opened.background).toBe('#1a1b26')
    return opened.accents
  }
  expect(accents({ light: '#0059be', dark: '#7aa2f7' })).toEqual({ light: '#0059be', dark: '#7aa2f7' })
  // Saved by a Kothar from before there were any.
  expect(accents(undefined)).toEqual(DEFAULT_ACCENTS)
  for (const bad of [null, 'blue', [], { light: 1, dark: "#fff'});alert(1)//" }, { dark: '</script>' }]) expect(accents(bad)).toEqual(DEFAULT_ACCENTS)
  expect(accents({ light: '#0059be', dark: 'red' })).toEqual({ light: '#0059be', dark: DEFAULT_ACCENTS.dark })
  // The computer turned light meanwhile: the theme's light accent.
  writeFileSync(file, JSON.stringify({ ...look, accents: { light: '#0059be', dark: '#7aa2f7' } }))
  expect(openingAppearance(file, false).accents.light).toBe('#0059be')
})

it("the start page is the window's colour and the ring in the theme's accent, its words for screen readers only", () => {
  const page = decodeURIComponent(startPageUrl({ vibrancy: false, background: '#0e1016', accents: { light: '#0059be', dark: '#7aa2f7' } }, true))
  expect(page).toContain('background: #0e1016;')
  expect(page).toContain("colour: '#7aa2f7'")
  expect(page).not.toContain('#0059be')
  expect(page).toMatch(/p \{ position: absolute; width: 1px; height: 1px;/)
  expect(page).toContain('<p role="status">Opening Kothar…</p>')
  expect(decodeURIComponent(startPageUrl({ vibrancy: true, background: '#00000000', accents: DEFAULT_ACCENTS }, true))).toContain('background: transparent;')
})

it("tells the page after it when the ring began, once, and nothing that's no time", () => {
  const heard: Record<string, (event: { returnValue?: unknown }, at?: unknown) => void> = {}
  passOnRing({ on: (name: string, listener: never) => void (heard[name] = listener) } as never)
  const ask = () => {
    const event = { returnValue: 'unanswered' as unknown }
    heard['ring-start']!(event)
    return event.returnValue
  }
  expect(ask()).toBeUndefined()
  heard['ring-started']!({}, 1_800_000_000_000.5)
  heard['ring-started']!({}, 'soon')
  expect(ask()).toBe(1_800_000_000_000.5)
  // Another page opened later (another computer's) starts a ring of its own.
  expect(ask()).toBeUndefined()
})
