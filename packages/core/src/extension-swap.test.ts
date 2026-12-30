// Turning community extensions on while Kothar runs, with no restart (extension-swap.ts).
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startingFile, stuckExtensions } from './extension-starting.ts'
import { communityDir } from './installed-items.ts'
import { heard, liveExtensions, say, SAYS_BOTH } from './test-live-extensions.ts'
import { until } from './test-wait.ts'

const live = liveExtensions()
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(async () => {
  await live.cleanUp()
  vi.restoreAllMocks()
  delete (globalThis as { kotharGoOn?: unknown }).kotharGoOn
})

// An import that ends only once the test says so.
const WAITS = 'await new Promise((resolve) => (globalThis.kotharGoOn = resolve))'
const go = globalThis as { kotharGoOn?: () => void }
const importing = () => until(() => go.kotharGoOn !== undefined, { what: 'the import' })

it('starts one that was just installed as soon as it is turned on, and says so on the way', async () => {
  const watched: string[] = []
  const t = await live.open(undefined, { watchExtension: ({ id }) => watched.push(id) })
  t.install('one', { before: WAITS, body: SAYS_BOTH('one') })
  // Installed only: none of its code runs.
  expect(t.info('one')).toMatchObject({ enabled: false })
  expect(watched).toEqual([])

  t.turn('one', true)
  expect(t.info('one')!.community).toMatchObject({ switching: {} })
  await importing()
  expect(watched).toEqual(['one'])
  expect(stuckExtensions(t.garage)).toEqual(['one'])
  expect(t.info('one')!.community).not.toHaveProperty('running')
  go.kotharGoOn!()
  await t.settled()

  expect(t.info('one')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
  expect(heard()).toEqual(['one starts'])
  expect(existsSync(startingFile(t.garage))).toBe(false)
  expect(t.core.restart().changes).toEqual([])
  // Every window hears it start, then run, and never of a restart.
  const told = t.messages.flatMap((m) => (m.type === 'extension.updated' && m.extension.id === 'one' && m.extension.enabled ? [m.extension.community!] : []))
  expect(told.some((community) => community.switching)).toBe(true)
  expect(told.at(-1)).toMatchObject({ running: '1.0.0' })
  expect(t.messages.some((m) => m.type === 'restart.updated')).toBe(false)
})

it('turns off with nothing left for a restart once it stopped, and starts again at once', async () => {
  const t = await live.open()
  await t.run('one', { body: SAYS_BOTH('one'), uses: ['network', 'events'] })
  t.turn('one', false)
  expect(heard()).toEqual(['one starts', 'one stops'])
  await until(() => t.core.restart().changes.length === 0)
  t.turn('one', true)
  expect(heard()).toEqual(['one starts', 'one stops', 'one starts'])
  t.handle({ type: 'market.uninstall', kind: 'extension', id: 'one' })
  expect(heard().at(-1)).toBe('one stops')
  await until(() => t.messages.some((m) => m.type === 'extension.removed'))
  expect(t.core.restart().changes).toEqual([])

  // Installed again in the same run, it's a new copy. Only one that can't have left anything outside Kothar, though, or
  // that says so (Extension.busy).
  t.install('one', { body: SAYS_BOTH('one again') })
  t.turn('one', true)
  expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'start' }])
  await t.run('two', { body: SAYS_BOTH('two') })
  t.handle({ type: 'market.uninstall', kind: 'extension', id: 'two' })
  await t.run('two', { body: SAYS_BOTH('two again') })
  expect(heard().at(-1)).toBe('two again starts')
})

it('turns off with nothing left for a restart one that reaches past Kothar, has no onStop and says with busy that it needs none', async () => {
  const t = await live.open()
  await t.run('one', { uses: ['network'], body: ', busy() {}' })
  t.turn('one', false)
  t.install('one', { version: '1.1.0', uses: ['network'] })
  t.turn('one', true)
  await until(() => t.info('one')!.community!.running === '1.1.0')
  expect(t.core.restart().changes).toEqual([])
})

it.each([
  ['throws in onStop', { body: `, onStop() { throw new Error('boom') }` }],
  ['reaches past Kothar and has no onStop', { uses: ['network', 'events'] as const }],
])('asks for a restart when one is turned off that %s, as it may have left something running', async (_name, version) => {
  const t = await live.open()
  await t.run('one', { ...version, uses: [...('uses' in version ? version.uses : ['events' as const])] })
  t.turn('one', false)
  await until(() => t.core.restart().changes.length > 0)
  expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'stop' }])
  t.handle({ type: 'market.uninstall', kind: 'extension', id: 'one' })
  expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'stop' }])
  // Nothing new is loaded beside what it left.
  t.install('one')
  t.turn('one', true)
  expect(t.info('one')!.community).not.toHaveProperty('switching')
  expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'start' }])
})

it('leaves one with a chat of its own to the next start, which loads its chat', async () => {
  const t = await live.open()
  t.install('one', { uses: ['chats'], body: `, chats: [{ id: 'one', name: 'One' }]` })
  t.turn('one', true)
  expect(t.info('one')!.community).not.toHaveProperty('switching')
  expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'start' }])
})

it('says why one could not load, and tries a new copy when it is turned on again', async () => {
  const t = await live.open()
  t.install('one', { before: `throw new Error('boom')` })
  t.turn('one', true)
  await t.settled()
  expect(t.info('one')).toMatchObject({ enabled: true, loadError: expect.stringContaining('boom') })
  expect(t.core.restart().changes).toEqual([])
  t.install('one', { version: '1.0.1', body: SAYS_BOTH('one') })
  t.turn('one', true)
  await t.settled()
  expect(t.info('one')).toMatchObject({ enabled: true, community: { running: '1.0.1' } })
  expect(t.info('one')).not.toHaveProperty('loadError')
  expect(heard()).toEqual(['one starts'])
})

it("doesn't load one whose tool another already has, or whose files changed since it was turned on", async () => {
  const tool = `, tools: [{ name: 'shared_name', description: 'Does it.', inputSchema: {}, run: () => 'ok' }]`
  const t = await live.open()
  await t.run('one', { uses: ['tools'], body: tool })
  t.install('two', { uses: ['tools'], body: tool })
  t.turn('two', true)
  await t.settled()
  expect(t.info('two')).toMatchObject({ loadError: 'its tool or chat "shared_name" is already taken' })

  t.install('three', { body: SAYS_BOTH('three') })
  t.turn('three', true)
  // Before its turn in the queue comes.
  writeFileSync(join(communityDir(t.garage), 'three', 'main.mjs'), say('not what was turned on'))
  await t.settled()
  expect(heard()).toEqual([])
  expect(t.info('three')!.community).not.toHaveProperty('running')
})

it('runs one turned off while it loaded only once it is on again', async () => {
  const t = await live.open()
  t.install('one', { before: WAITS, body: SAYS_BOTH('one') })
  t.turn('one', true)
  await importing()
  t.turn('one', false)
  go.kotharGoOn!()
  await t.settled()
  expect(heard()).toEqual([])
  expect(t.core.restart().changes).toEqual([])
  delete go.kotharGoOn
  t.turn('one', true)
  await importing()
  go.kotharGoOn!()
  await t.settled()
  expect(heard()).toEqual(['one starts'])
})

it('starts several one after another, each with what it requires, and stops and starts them with the master switch', async () => {
  const t = await live.open()
  t.install('base', { body: SAYS_BOTH('base') })
  t.install('user', { body: `, requires: ['base']${SAYS_BOTH('user')}` })
  t.turn('base', true)
  t.turn('user', true)
  await until(() => heard().includes('user starts'))
  expect(heard()).toEqual(['base starts', 'user starts'])
  t.handle({ type: 'communityExtensions.setEnabled', enabled: false })
  t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
  expect(heard().filter((line) => line === 'user starts')).toHaveLength(2)
  expect(t.core.restart().changes).toEqual([])
})

it('moves its saved settings over and offers its model roles, as at a start', async () => {
  const garage = live.tempDir()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, extensions: { one: { old: 'kept' } } }))
  const t = await live.open(garage)
  await t.run('one', {
    uses: ['settings', 'models', 'events'],
    body:
      `, settings: [{ key: 'now', label: 'Now', type: 'text', default: '' }], settingsVersion: 1` +
      `, migrateSettings: ({ old, ...saved }) => ({ ...saved, now: old })` +
      `, modelRoles: [{ id: 'one-writer', label: 'Writer' }]`,
  })
  expect(t.info('one')).toMatchObject({ values: { now: 'kept' }, modelRoles: [expect.objectContaining({ id: 'one-writer' })] })
  expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).extensions.one).toMatchObject({ now: 'kept' })
})

it('is not blamed for a quit that came as it had only just begun to load', async () => {
  const t = await live.open()
  t.install('one', { before: WAITS, body: SAYS_BOTH('one') })
  t.turn('one', true)
  await importing()
  const closed = t.core.close(true)
  expect(stuckExtensions(t.garage)).toEqual([])
  go.kotharGoOn!()
  await closed
  expect(heard()).toEqual([])
})

it('refuses what an uninstalled one still does, and the same extension installed again has a host of its own', async () => {
  const hosts = globalThis as { kotharHosts?: { note(chatId: string, text: string): void; now(): Date }[] }
  hosts.kotharHosts = []
  const t = await live.open()
  const keeps = { body: ', onStart({ host }) { globalThis.kotharHosts.push(host) }' }
  await t.run('one', keeps)
  hosts.kotharHosts[0]!.now()
  t.handle({ type: 'market.uninstall', kind: 'extension', id: 'one' })
  await until(() => {
    try {
      return !hosts.kotharHosts![0]!.now()
    } catch {
      return true
    }
  })
  await t.run('one', keeps)
  expect(hosts.kotharHosts[1]!.now()).toBeInstanceOf(Date)
  expect(() => hosts.kotharHosts![0]!.now()).toThrow('was replaced')
  // Nobody is told: there's nothing the user could do about it.
  expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  delete hosts.kotharHosts
})
