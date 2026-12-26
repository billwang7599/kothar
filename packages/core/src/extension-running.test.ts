import type { Extension } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { type ExtensionRunningDeps, openExtensionRunning } from './extension-running.ts'

const extension = (id: string, parts: Partial<Extension> = {}): Extension => ({ id, name: id.toUpperCase(), description: '', enabledByDefault: true, ...parts })

function start(extensions: Extension[], options: { community?: string[]; broken?: ExtensionRunningDeps['brokenExtensions']; settings?: ExtensionRunningDeps['settings'] } = {}) {
  const settings = options.settings ?? {}
  const running = openExtensionRunning({ extensions, community: new Set(options.community), brokenExtensions: options.broken ?? [], settings })
  return { ...running, settings, on: () => extensions.filter(running.isOn).map((e) => e.id) }
}

describe('a built-in extension', () => {
  it('follows its default until the user switches it', () => {
    const t = start([extension('a'), extension('b', { enabledByDefault: false }), extension('c'), extension('d', { enabledByDefault: false })], {
      settings: { extensions: { c: { enabled: false }, d: { enabled: true } } },
    })
    expect(t.on()).toEqual(['a', 'd'])
  })

  it('runs whatever was saved when it is always on', () => {
    expect(start([extension('home', { alwaysOn: true })], { settings: { extensions: { home: { enabled: false } } } }).on()).toEqual(['home'])
  })

  it('reads the settings and the list as they are now', () => {
    const extensions = [extension('a')]
    const t = start(extensions)
    t.settings.extensions = { a: { enabled: false } }
    expect(t.on()).toEqual([])
    extensions.push(extension('later'))
    expect(t.isOnById('later')).toBe(true)
  })
})

describe('a community extension', () => {
  it('stays off until the user turns it on, whatever it says of itself', () => {
    const t = start([extension('x', { alwaysOn: true })], { community: ['x'], settings: { communityExtensions: true } })
    expect(t.on()).toEqual([])
    t.settings.extensions = { x: { enabled: true } }
    expect(t.on()).toEqual(['x'])
  })

  it('is off while community extensions are, though its own switch stays on', () => {
    const x = extension('x')
    const t = start([x, extension('built-in')], { community: ['x'], settings: { communityExtensions: false, extensions: { x: { enabled: true } } } })
    expect(t.communityOn()).toBe(false)
    expect(t.ownSwitch(x)).toBe(true)
    expect(t.on()).toEqual(['built-in'])
  })
})

describe('requires', () => {
  it('runs an extension only while everything it requires runs, all the way down', () => {
    const t = start([extension('top', { requires: ['middle'] }), extension('middle', { requires: ['bottom'] }), extension('bottom')])
    expect(t.on()).toEqual(['top', 'middle', 'bottom'])
    t.settings.extensions = { bottom: { enabled: false } }
    expect(t.on()).toEqual([])
    expect(t.switchedOn(t.extensionFor('top'))).toBe(true)
  })

  it('runs none of a loop, nor what requires one of them', () => {
    const t = start([extension('a', { requires: ['b'] }), extension('b', { requires: ['a'] }), extension('own', { requires: ['own'] }), extension('c', { requires: ['a'] }), extension('free')])
    expect(t.on()).toEqual(['free'])
  })

  it('lets two of its requirements share one', () => {
    const t = start([extension('top', { requires: ['l', 'r'] }), extension('l', { requires: ['base'] }), extension('r', { requires: ['base'] }), extension('base')])
    expect(t.on()).toContain('top')
  })

  it("is off when what it requires isn't there", () => {
    expect(start([extension('a', { requires: ['missing'] })]).on()).toEqual([])
  })
})

describe('finding one by id', () => {
  const t = start([extension('a', { enabledByDefault: false }), extension('b')], { broken: [{ id: 'bad', loadError: 'no default export' }] })

  it('finds it, or says why it is not there', () => {
    expect(t.extensionById('a')?.name).toBe('A')
    expect(t.extensionById('nope')).toBeUndefined()
    expect(() => t.extensionFor('bad')).toThrow("The extension bad couldn't load: no default export")
    expect(() => t.extensionFor('nope')).toThrow('Unknown extension "nope"')
  })

  it('names what something off needs, and nothing for what runs', () => {
    expect(t.neededBy('b')).toBeUndefined()
    expect(t.neededBy('a')).toBe('Needs the A extension')
    expect(t.neededBy('bad')).toBe('Needs the bad extension')
    expect(t.neededBy('nope')).toBe('Needs the nope extension')
  })
})
