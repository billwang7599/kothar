// One icon list for every icon field, and extensions' own SVGs (Extension.icons): any built-in name works on a panel, a
// composer mode and a message action; an own icon reaches the UI as a data URL, there and inside drawn views; a bad
// one stops the extension loading.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtensionComposerToggle, ExtensionMessageAction, ExtensionPanel } from '@kothar/extension-api'
import { toggleInfo } from './composer-toggles.ts'
import { loadExtensions } from './extensions.ts'
import { panelTabOf } from './panel-tab.ts'
import { checkIcons, iconRef, MAX_ICON_BYTES, svgDataUrl, withOwnIcons } from './icons.ts'
import { messageActionInfo } from './message-actions.ts'
import { ICONS } from './shared.ts'

const ROCKET = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor"><path d="M8 2.5l3 6h-6z"/></svg>'
const render = () => ({ type: 'empty' as const, text: '' })
const panel = (icon: string): ExtensionPanel => ({ id: 'p', title: 'P', icon, render })
const toggle = (icon: string): ExtensionComposerToggle => ({ id: 't', label: 'T', icon })
const action = (icon: string): ExtensionMessageAction => ({ id: 'a', label: 'A', icon, run: () => {} })

describe('one icon list', () => {
  it.each(ICONS)('takes %s on a panel, a composer mode and a message action', (icon) => {
    expect(panelTabOf('x', panel(icon), 'X').icon).toBe(icon)
    expect(toggleInfo('x', toggle(icon), false).icon).toBe(icon)
    expect(messageActionInfo('x', action(icon), []).icon).toBe(icon)
  })

  it("names an icon that's neither Kothar's nor the extension's", () => {
    expect(() => toggleInfo('x', toggle('rocket'), false)).toThrow(`A composer toggle's icon "rocket" is neither Kothar's nor one of the extension's own`)
    expect(() => messageActionInfo('x', action('rocket'), [])).toThrow(`A message action's icon "rocket" is neither`)
    expect(panelTabOf('x', panel('rocket'), 'X').icon).toBeUndefined()
  })
})

describe("an extension's own icons", () => {
  const rockets = { id: 'rockets', icons: { rocket: ROCKET, star: ROCKET } }

  it('reach the UI as an SVG data URL on every field', () => {
    const url = svgDataUrl(ROCKET)
    expect(url.startsWith('data:image/svg+xml,%3Csvg')).toBe(true)
    expect(decodeURIComponent(url.slice('data:image/svg+xml,'.length))).toBe(ROCKET)
    expect(panelTabOf(rockets, panel('rocket'), 'Rockets')).toEqual({ extension: 'rockets', id: 'p', title: 'Rockets', icon: url })
    expect(toggleInfo(rockets, toggle('rocket'), true)).toMatchObject({ extension: 'rockets', icon: url })
    expect(messageActionInfo(rockets, action('rocket'), [])).toMatchObject({ extension: 'rockets', icon: url })
  })

  it("win over Kothar's of the same name, in their own extension only", () => {
    expect(iconRef(rockets, 'star')).toBe(svgDataUrl(ROCKET))
    expect(iconRef({}, 'star')).toBe('star')
    expect(iconRef(undefined, 'rocket')).toBeUndefined()
  })

  it('reach the UI inside a drawn view, wherever an icon is', () => {
    const view = {
      type: 'stack',
      children: [
        { type: 'list', items: [{ id: 'i', label: 'Go', button: { label: 'Go', icon: 'rocket', action: { id: 'go' } } }] },
        { type: 'button', label: 'Refresh', icon: 'sliders', action: { id: 'r' } },
      ],
      header: [{ type: 'button', label: 'Launch', icon: 'rocket', action: { id: 'l' } }],
    }
    const drawn = withOwnIcons(rockets, view) as typeof view
    expect(drawn.children[0]).toMatchObject({ items: [{ button: { icon: svgDataUrl(ROCKET) } }] })
    expect(drawn.children[1]).toMatchObject({ icon: 'sliders' })
    expect(drawn.header[0]!.icon).toBe(svgDataUrl(ROCKET))
    expect(withOwnIcons({}, view)).toBe(view)
  })

  it.each([
    [{ Rocket: ROCKET }, 'its icon "Rocket" needs a name of lowercase letters, digits and dashes'],
    [{ rocket: '<img src=x>' }, `its icon "rocket" isn't SVG markup`],
    [{ rocket: 42 }, `its icon "rocket" isn't SVG markup`],
    [{ rocket: '<svg><path d="M0 0h1"/></svg>' }, 'its icon "rocket" needs a viewBox'],
    [{ rocket: `<svg viewBox="0 0 16 16">${' '.repeat(MAX_ICON_BYTES)}</svg>` }, 'an icon is at most 16 KB'],
    [['<svg/>'], 'its icons are an object of name: SVG markup'],
  ])('throws on a bad one: %j', (icons, message) => {
    expect(() => checkIcons({ icons } as never)).toThrow(message)
  })

  it('takes a good one, and none', () => {
    expect(() => checkIcons({ icons: { rocket: `  ${ROCKET}\n`, 'rocket-2': ROCKET } })).not.toThrow()
    expect(() => checkIcons({})).not.toThrow()
  })
})

describe('loading', () => {
  let dir = ''
  afterEach(() => rmSync(dir, { recursive: true, force: true }))

  it('stops an extension with a bad icon, naming it, and loads one with good ones', async () => {
    dir = mkdtempSync(join(tmpdir(), 'kothar-icons-'))
    const write = (id: string, icons: string) => {
      mkdirSync(join(dir, id))
      writeFileSync(join(dir, id, 'index.ts'), `export default { id: '${id}', name: '${id}', description: '', enabledByDefault: false, icons: ${icons} }\n`)
    }
    write('good', JSON.stringify({ rocket: ROCKET }))
    write('bad', JSON.stringify({ rocket: '<script>alert(1)</script>' }))
    const { extensions, brokenExtensions } = await loadExtensions(dir)
    expect(extensions.map((e) => e.id)).toEqual(['good'])
    expect(brokenExtensions).toEqual([{ id: 'bad', loadError: `its icon "rocket" isn't SVG markup: it starts with <svg and ends with </svg>` }])
  })
})

it('a composer toggle names its / command in lowercase letters, digits and dashes, or fails to load', () => {
  const toggle = (command?: string) => ({ id: 't', label: 'T', ...(command !== undefined && { command }) })
  expect(toggleInfo('x', toggle('plan'), false).command).toBe('plan')
  expect(toggleInfo('x', toggle(), false)).not.toHaveProperty('command')
  expect(() => toggleInfo('x', toggle('Plan it'), false)).toThrow('command "Plan it" must be lowercase')
})
