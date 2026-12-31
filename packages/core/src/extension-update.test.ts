// Updating a community extension while Kothar runs (extension-swap.ts): when the new version goes in, in what order,
// and how the old one comes back when it can't.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { approvalsFile, historyFile } from './approvals.ts'
import { startingFile } from './extension-starting.ts'
import { communityDir } from './installed-items.ts'
import { finishUpdates } from './kept-version.ts'
import { heard, type LiveVersion, liveExtensions, say, SAYS_BOTH } from './test-live-extensions.ts'
import { until } from './test-wait.ts'

const live = liveExtensions()
beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
afterEach(async () => {
  await live.cleanUp()
  vi.restoreAllMocks()
  delete (globalThis as { kothar?: unknown }).kothar
})

// What the extensions' code and the tests share.
const shared = () => ((globalThis as { kothar?: Record<string, any> }).kothar ??= {})
const inShared = (text: string) => `(globalThis.kothar ??= {}).${text}`

type App = Awaited<ReturnType<typeof live.open>>
const V1 = { version: '1.0.0', body: SAYS_BOTH('1.0.0') }
const V2 = { version: '1.1.0', body: SAYS_BOTH('1.1.0') }
const runs = (t: App, version: string) => until(() => t.info('one')?.community?.running === version && !t.info('one')!.community!.switching, { what: `${version} to run` })
const waitsFor = (t: App) => t.info('one')!.community!.switching?.waitsFor
const waits = (t: App) => until(() => waitsFor(t) !== undefined, { what: 'the update to wait' })
const installedVersion = (garage: string) => JSON.parse(readFileSync(join(communityDir(garage), 'one', 'manifest.json'), 'utf8')).version
const approval = (garage: string) => JSON.parse(readFileSync(approvalsFile(garage), 'utf8')).one
const leftovers = (garage: string) => readdirSync(communityDir(garage)).filter((name) => /\.(old|tmp)$/.test(name))
const space = (t: App, name = 'Blog') => {
  t.handle({ type: 'chat.create', name })
  const added = t.messages.findLast((m) => m.type === 'chat.added')
  if (added?.type !== 'chat.added') throw new Error('No space')
  return added.chat.id
}

describe('an update with nothing in the way', () => {
  it('stops the old version, then starts the new one, in the same place and with no restart', async () => {
    const t = await live.open()
    await t.get('one', V1)
    await t.get('two')
    t.messages.length = 0
    expect(t.info('one')!.community).toMatchObject({ updatesLive: true })
    await t.update('one', V2)
    await runs(t, '1.1.0')
    expect(heard()).toEqual(['1.0.0 starts', '1.0.0 stops', '1.1.0 starts'])
    expect(t.info('one')).toMatchObject({ enabled: true, description: '1.1.0', community: { version: '1.1.0', approved: { version: '1.1.0' } } })
    expect(t.core.extensions().map(({ id }) => id)).toEqual(['one', 'two'])
    // Every window, a paired device's too, hears the same, and nothing of a restart.
    expect(t.messages.some((m) => m.type === 'restart.updated')).toBe(false)
    expect(t.errors()).toEqual([])
    const last = t.messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === 'one')
    expect(last).toMatchObject({ extension: { community: { running: '1.1.0' } } })
    // The old version is gone from the disk.
    expect(leftovers(t.garage)).toEqual([])
    expect(approval(t.garage)).not.toHaveProperty('previous')
    expect(existsSync(startingFile(t.garage))).toBe(false)
  })

  it('waits for an async onStop, and refuses what the old copy still does once it has ended', async () => {
    const t = await live.open()
    await t.get('one', { version: '1.0.0', body: `, onStart({ host }) { ${inShared('old')} = host }, onStop: () => new Promise((resolve) => { ${inShared('end')} = resolve })` })
    await t.update('one', V2)
    await until(() => shared().end !== undefined)
    expect(heard()).toEqual([])
    // Between the two there's nothing to switch, and it takes a moment.
    expect(() => t.turn('one', false)).toThrow('Extension one is being updated. Try again in a moment.')
    expect(() => t.handle({ type: 'market.uninstall', kind: 'extension', id: 'one' })).toThrow('is being updated')
    expect(shared().old.now()).toBeInstanceOf(Date)
    shared().end()
    await runs(t, '1.1.0')
    expect(heard()).toEqual(['1.1.0 starts'])
    expect(() => shared().old.storage.write('late', 'x')).toThrow('was replaced')
    expect(existsSync(join(t.garage, 'extensions', 'one', 'late'))).toBe(false)
    expect(t.errors()).toEqual([])
  })

  it('moves the settings over, each space’s too, and keeps them', async () => {
    const t = await live.open()
    const setting = (key: string) => `[{ key: '${key}', label: 'A', type: 'text', default: '' }]`
    await t.get('one', { version: '1.0.0', uses: ['settings'], body: `, settings: ${setting('a')}, spaceSettings: ${setting('a')}` })
    const chat = space(t)
    t.handle({ type: 'extension.setValue', extensionId: 'one', key: 'a', value: 'mine' })
    t.handle({ type: 'extension.space.set', chatId: chat, extension: 'one', key: 'a', value: 'here' })
    await t.update('one', {
      version: '1.1.0',
      uses: ['settings'],
      body: `, settings: ${setting('b')}, spaceSettings: ${setting('b')}, settingsVersion: 1, migrateSettings: ({ a, ...rest }) => ({ ...rest, b: a })`,
    })
    await runs(t, '1.1.0')
    expect(t.info('one')).toMatchObject({ enabled: true, values: { b: 'mine' } })
    expect(JSON.parse(readFileSync(join(t.garage, 'chats', chat, 'chat.json'), 'utf8')).extensionValues.one).toEqual({ b: 'here' })
  })

  it('has an agent’s call that arrives between the two wait, and answers it with the new version’s tool', async () => {
    let caller!: ExtensionHost
    const calls: Extension = { id: 'caller', name: 'Caller', description: '', enabledByDefault: true, onStart: ({ host }) => void (caller = host) }
    const tool = (answer: string) => `, tools: [{ name: 'go', description: 'Goes', inputSchema: { type: 'object' }, offered: () => true, run: () => '${answer}' }]`
    const t = await live.open(live.tempDir(), { extensions: [calls] })
    await t.get('one', { version: '1.0.0', uses: ['tools', 'events'], body: `${tool('old')}, onStop: () => new Promise((resolve) => { ${inShared('end')} = resolve })` })
    const chatId = space(t)
    expect(await caller.callTool(chatId, 'go', {})).toBe('old')
    await t.update('one', { version: '1.1.0', uses: ['tools', 'events'], body: tool('new') })
    await until(() => shared().end !== undefined)
    const answer = caller.callTool(chatId, 'go', {})
    shared().end()
    expect(await answer).toBe('new')
    // One whose tool is gone says so.
    await t.update('one', { version: '1.2.0', uses: ['tools', 'events'], body: `, onStart: () => new Promise(() => {})` })
    await runs(t, '1.2.0')
    await expect(caller.callTool(chatId, 'go', {})).rejects.toThrow()
  })

  it('goes from one version to the next any number of times, without keeping work, files or errors of the last', async () => {
    const t = await live.open()
    await t.get('one', V1)
    for (let n = 1; n <= 12; n++) {
      await t.update('one', { version: `1.${n}.0`, body: SAYS_BOTH(`1.${n}.0`) })
      await runs(t, `1.${n}.0`)
    }
    expect(heard().slice(-3)).toEqual(['1.11.0 starts', '1.11.0 stops', '1.12.0 starts'])
    expect(heard()).toHaveLength(25)
    expect(leftovers(t.garage)).toEqual([])
    expect(t.errors()).toEqual([])
  })
})

describe('who can be updated without a restart', () => {
  it.each<[string, LiveVersion, LiveVersion, boolean]>([
    ['one that reaches past Kothar and has no busy', { uses: ['network'] }, { uses: ['network'] }, false],
    ['one that reaches past Kothar and has busy', { uses: ['network'], body: ', busy() {}' }, { uses: ['network'] }, true],
    ['one that starts reaching past Kothar with the update', {}, { uses: ['network'] }, true],
    ['one with a chat of its own', { uses: ['chats'], body: `, chats: [{ id: 'one', name: 'One' }]` }, {}, false],
    ['one that gets a chat of its own with the update', {}, { uses: ['chats'], body: `, chats: [{ id: 'one', name: 'One' }]` }, false],
  ])('%s', async (_name, first, second, live_) => {
    const garage = live.tempDir()
    let t = await live.open(garage)
    if (first.uses?.includes('chats')) {
      t.install('one', first)
      t.turn('one', true)
      await t.core.close(true)
      t = await live.open(garage)
      t.install('one', { ...second, version: '1.1.0' })
      t.turn('one', true)
    } else {
      await t.get('one', first)
      await t.update('one', { ...second, version: '1.1.0' })
    }
    if (live_) {
      await runs(t, '1.1.0')
      expect(t.core.restart().changes).toEqual([])
    } else {
      expect(t.info('one')!.community).toMatchObject({ running: '1.0.0', version: '1.1.0' })
      expect(t.info('one')!.community).not.toHaveProperty('switching')
      await until(() => t.core.restart().changes.length > 0)
      expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'update' }])
      await t.core.close(true)
      expect((await live.open(garage)).info('one')!.community).toMatchObject({ running: '1.1.0' })
      expect(leftovers(garage)).toEqual([])
    }
  })

  it('starts as the new version when it is turned on again after an update it was off for', async () => {
    const t = await live.open()
    await t.get('one', V1)
    t.turn('one', false)
    await t.update('one', V2)
    expect(t.info('one')!.community).not.toHaveProperty('running')
    t.turn('one', true)
    await runs(t, '1.1.0')
    expect(heard()).toEqual(['1.0.0 starts', '1.0.0 stops', '1.1.0 starts'])
  })

  it('leaves the old version running on its old access while an update that asks for more is not confirmed, then off', async () => {
    const t = await live.open()
    await t.run('one', { ...V1, body: `, onStart({ host }) { ${inShared('host')} = host }` })
    const host = shared().host
    // Installed from its folder, which confirms nothing.
    t.install('one', { ...V2, uses: ['events', 'readChats'] })
    expect(t.info('one')).toMatchObject({ enabled: false })
    expect(t.errors().at(-1)).toContain('was turned off: its update also')
    expect(() => host.chats()).toThrow()
    expect(heard()).toEqual([])
    t.turn('one', true)
    await runs(t, '1.1.0')
  })
})

describe('an update waits', () => {
  const heldUp = `new Promise((resolve) => { ${inShared('end')} = resolve })`

  it.each<[string, LiveVersion, (t: App, chat: string) => void, string]>([
    ['a hook of its own that still runs', { body: `, onChatArchived: () => ${heldUp}` }, (t, chatId) => (space(t), t.handle({ type: 'chat.archive', chatId, archived: true })), 'it finishes what it’s doing'],
    [
      'the command the user just ran',
      { uses: ['commands'], body: `, commands: [{ id: 'go', label: 'Go', run: () => ${heldUp} }]` },
      (t, chatId) => t.handle({ type: 'extension.command', chatId, extension: 'one', command: 'go' }),
      'it finishes what it’s doing',
    ],
    ['its own word', { body: `, busy: () => ${inShared('done')} ? undefined : 'the episode is ready.'` }, () => (shared().end = () => (shared().done = true)), 'the episode is ready'],
    ['a busy that throws', { body: `, busy() { if (!${inShared('done')}) throw new Error('boom') }` }, () => (shared().end = () => (shared().done = true)), 'it finishes what it’s doing'],
  ])('for %s, and says so', async (_name, version, begin, words) => {
    const t = await live.open()
    await t.get('one', { version: '1.0.0', ...version })
    begin(t, space(t))
    await t.update('one', V2)
    await waits(t)
    expect(waitsFor(t)).toBe(words)
    // The old version still runs, no restart is asked for, and the new one hasn't started.
    expect(t.info('one')!.community).toMatchObject({ running: '1.0.0', version: '1.1.0' })
    expect(t.core.restart().changes).toEqual([])
    expect(heard()).toEqual([])
    await until(() => shared().end !== undefined)
    shared().end()
    await runs(t, '1.1.0')
    expect(heard()).toEqual(['1.1.0 starts'])
  })

  it('for its popup, by any window that has it open', async () => {
    const t = await live.open()
    const panel = `, panels: [{ id: 'p', title: 'P', placement: 'popup', render: () => ({ type: 'divider' }) }]`
    await t.get('one', { version: '1.0.0', uses: ['panels'], body: panel })
    const chatId = space(t)
    const ask = { chatId, extension: 'one', panel: 'p', place: 'popup' as const }
    // Another window, as a paired device's.
    const phone = () => {}
    t.handle({ type: 'extension.panel.get', ...ask })
    t.core.handle({ type: 'extension.panel.get', ...ask }, phone)
    await t.update('one', { ...V2, uses: ['panels', 'events'], body: panel })
    await waits(t)
    expect(waitsFor(t)).toBe('you close it')
    t.handle({ type: 'extension.panel.close', ...ask })
    // Every window hears what it waits for, and asks it again only a moment later: the phone still has it open.
    expect(t.messages.findLast((m) => m.type === 'extension.updated' && m.extension.id === 'one')).toMatchObject({ extension: { community: { switching: { waitsFor: 'you close it' } } } })
    expect(t.info('one')!.community).toMatchObject({ running: '1.0.0' })
    t.core.handle({ type: 'extension.panel.close', ...ask }, phone)
    await runs(t, '1.1.0')
  })

  it('for text typed into it and not sent, in any window, until that is sent or its window is gone', async () => {
    const t = await live.open()
    await t.get('one', V1)
    const phone = () => {}
    const unsent = (on: boolean) => ({ type: 'extension.unsent', extensionId: 'one', unsent: on }) as const
    t.handle(unsent(true))
    t.core.handle(unsent(true), phone)
    await t.update('one', V2)
    await waits(t)
    expect(waitsFor(t)).toBe('you finish typing in it')
    t.handle(unsent(false))
    // The phone's is still there.
    expect(t.info('one')!.community).toMatchObject({ running: '1.0.0' })
    t.core.windowClosed(phone)
    await runs(t, '1.1.0')
  })

  it('for its setup’s download, which is let finish', async () => {
    const t = await live.open()
    const setup = `, setup: { description: 'A file', check: async () => ({ ready: false }), install: () => ${heldUp} }`
    await t.get('one', { version: '1.0.0', uses: ['setup'], body: setup })
    t.handle({ type: 'extension.install', extensionId: 'one' })
    await until(() => shared().end !== undefined)
    await t.update('one', V2)
    await waits(t)
    expect(waitsFor(t)).toBe('its download finishes')
    shared().end()
    await runs(t, '1.1.0')
  })

  it('for an agent that is using it, while new calls keep going to the old version', async () => {
    let caller!: ExtensionHost
    const calls: Extension = { id: 'caller', name: 'Caller', description: '', enabledByDefault: true, onStart: ({ host }) => void (caller = host) }
    const quick = (answer: string) => `{ name: 'quick', description: 'Q', inputSchema: { type: 'object' }, offered: () => true, run: () => '${answer}' }`
    const t = await live.open(live.tempDir(), { extensions: [calls] })
    await t.get('one', { version: '1.0.0', uses: ['tools'], body: `, tools: [${quick('old')}, { name: 'slow', description: 'S', inputSchema: { type: 'object' }, offered: () => true, run: () => ${heldUp} }]` })
    const chatId = space(t)
    const slow = caller.callTool(chatId, 'slow', {})
    await until(() => shared().end !== undefined)
    await t.update('one', { version: '1.1.0', uses: ['tools'], body: `, tools: [${quick('new')}]` })
    await waits(t)
    expect(waitsFor(t)).toBe('an agent finishes using it')
    expect(await caller.callTool(chatId, 'quick', {})).toBe('old')
    shared().end('done')
    expect(await slow).toBe('done')
    await runs(t, '1.1.0')
    expect(await caller.callTool(chatId, 'quick', {})).toBe('new')
  })

  it('and goes to the newest version when another arrives meanwhile, or nowhere once it is turned off', async () => {
    const busy = `, busy: () => ${inShared('free')} ? undefined : 'you finish'`
    const t = await live.open()
    await t.get('one', { version: '1.0.0', body: `${SAYS_BOTH('1.0.0')}${busy}` })
    await t.update('one', V2)
    await waits(t)
    await t.update('one', { version: '1.2.0', body: SAYS_BOTH('1.2.0') })
    await waits(t)
    expect(approval(t.garage)).toMatchObject({ version: '1.2.0', previous: { version: '1.0.0' } })
    t.turn('one', false)
    expect(t.info('one')!.community).not.toHaveProperty('switching')
    expect(heard()).toEqual(['1.0.0 starts', '1.0.0 stops'])
    await until(() => t.info('one')!.community!.running === undefined)
    shared().free = true
    t.turn('one', true)
    await runs(t, '1.2.0')
    expect(heard()).toEqual(['1.0.0 starts', '1.0.0 stops', '1.2.0 starts'])
  })
})

describe('when the new version is no good', () => {
  const setting = `, settings: [{ key: 'a', label: 'A', type: 'text', default: '' }]`
  const first = { version: '1.0.0', uses: ['settings' as const, 'events' as const], body: `${SAYS_BOTH('1.0.0')}${setting}` }

  it.each<[string, Omit<LiveVersion, 'version'>, string]>([
    ['cannot be read', { before: 'const (' }, `couldn't load`],
    ['throws as it loads', { before: `throw new Error('boom')` }, `couldn't load`],
    ['uses what it does not list', { body: `, tools: []; commands: [` }, `couldn't load`],
    ['throws as it starts', { body: `, onStart() { throw new Error('boom') }, onStop() { ${say('1.1.0 stops')} }` }, `couldn't start`],
    ['fails soon after it starts', { body: `, async onStart() { await null; throw new Error('boom') }` }, `couldn't start`],
    ['cannot take the settings over', { body: `, settingsVersion: 2, migrateSettings() { throw new Error('boom') }` }, `couldn't start`],
    ['fails to start once it moved the settings', { body: `, settingsVersion: 2, migrateSettings: () => ({ enabled: true, b: 1 }), onStart() { throw new Error('boom') }` }, `couldn't start`],
  ])('because it %s, the old one is back with its files, settings and approval', async (_name, version, what) => {
    const t = await live.open()
    await t.get('one', first)
    t.handle({ type: 'extension.setValue', extensionId: 'one', key: 'a', value: 'mine' })
    const settings = () => JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8'))
    const before = { approval: approval(t.garage), saved: settings().extensions.one, versions: settings().extensionVersions?.one }
    await t.update('one', { version: '1.1.0', uses: first.uses, ...version })
    await until(() => t.errors().length > 0)
    await runs(t, '1.0.0')
    expect(t.errors()).toEqual([expect.stringMatching(new RegExp(`^Extension one 1\\.1\\.0 ${what}, so Kothar went back to 1\\.0\\.0: `))])
    expect(installedVersion(t.garage)).toBe('1.0.0')
    expect(approval(t.garage)).toEqual(before.approval)
    expect(settings().extensions.one).toEqual(before.saved)
    expect(settings().extensionVersions?.one).toEqual(before.versions)
    expect(leftovers(t.garage)).toEqual([])
    // It works, or works again, with nothing left to do.
    expect(heard().at(-1)).toBe('1.0.0 starts')
    expect(t.info('one')).toMatchObject({ enabled: true, values: { a: 'mine' }, community: { version: '1.0.0', running: '1.0.0' } })
    expect(t.info('one')).not.toHaveProperty('loadError')
    expect(t.core.restart().changes).toEqual([])
    expect(readFileSync(historyFile(t.garage), 'utf8')).toContain('"event":"undone"')
    // And a better one still goes in.
    await t.update('one', { ...V2, version: '1.2.0', uses: first.uses })
    await runs(t, '1.2.0')
  })

  it('leaves an extension that would not stop off, and asks for a restart, which starts the new version', async () => {
    const garage = live.tempDir()
    const t = await live.open(garage, { extensionStopMs: 20 })
    await t.get('one', { version: '1.0.0', body: ', onStop: () => new Promise(() => {})' })
    await t.update('one', V2)
    await until(() => t.errors().length > 0)
    expect(t.errors()).toEqual(["Extension one didn't stop when asked to, so it's off until Kothar restarts. 1.1.0 starts then."])
    expect(t.info('one')!.community).not.toHaveProperty('running')
    expect(t.core.restart().changes).toEqual([{ id: 'one', name: 'Extension one', change: 'start' }])
    expect(heard()).toEqual([])
    await t.core.close(true)
    const next = await live.open(garage)
    expect(next.info('one')!.community).toMatchObject({ running: '1.1.0' })
    expect(leftovers(garage)).toEqual([])
  })
})

describe('Kothar quits in the middle', () => {
  const BUSY = { version: '1.0.0', body: `${SAYS_BOTH('1.0.0')}, busy: () => 'you finish'` }

  it('while an update waits: the next start runs the new version', async () => {
    const garage = live.tempDir()
    const t = await live.open(garage)
    await t.get('one', BUSY)
    await t.update('one', V2)
    await waits(t)
    await t.core.close(true)
    finishUpdates(garage)
    const next = await live.open(garage)
    expect(next.info('one')).toMatchObject({ enabled: true, community: { running: '1.1.0' } })
    expect(leftovers(garage)).toEqual([])
    expect(approval(garage)).not.toHaveProperty('previous')
  })

  it('and the new version turns out not to load: the old one runs, and the user is told once', async () => {
    const garage = live.tempDir()
    const t = await live.open(garage)
    await t.get('one', BUSY)
    // It loads now, and no longer does at the next start.
    await t.update('one', { version: '1.1.0', before: `if (${inShared('broken')}) throw new Error('boom')` })
    await waits(t)
    await t.core.close(true)
    shared().broken = true
    finishUpdates(garage)
    const next = await live.open(garage)
    expect(next.info('one')).toMatchObject({ enabled: true, community: { running: '1.0.0', version: '1.0.0' } })
    expect(next.core.startupNotices()).toEqual(["Extension one 1.1.0 couldn't load, so Kothar went back to 1.0.0: boom"])
    expect(next.core.startupNotices()).toEqual([])
    expect(leftovers(garage)).toEqual([])
    expect(approval(garage)).toMatchObject({ version: '1.0.0' })
  })

  it('before it could keep that the user confirmed the update: the old version runs', async () => {
    const garage = live.tempDir()
    const t = await live.open(garage)
    await t.get('one', BUSY)
    const before = approval(garage)
    await t.update('one', V2)
    await waits(t)
    await t.core.close(true)
    // As the disk was between the files and the approval.
    const list = JSON.parse(readFileSync(approvalsFile(garage), 'utf8'))
    writeFileSync(approvalsFile(garage), JSON.stringify({ ...list, one: before }))
    finishUpdates(garage)
    const next = await live.open(garage)
    expect(next.info('one')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    expect(leftovers(garage)).toEqual([])
  })

  it('and it is off by the next start: only the new version is kept', async () => {
    const garage = live.tempDir()
    const t = await live.open(garage)
    await t.get('one', BUSY)
    await t.update('one', V2)
    await waits(t)
    await t.core.close(true)
    const file = join(garage, 'settings.json')
    const saved = JSON.parse(readFileSync(file, 'utf8'))
    writeFileSync(file, JSON.stringify({ ...saved, extensions: { one: { enabled: false } } }))
    finishUpdates(garage)
    const next = await live.open(garage)
    expect(next.info('one')).toMatchObject({ enabled: false, community: { version: '1.1.0' } })
    expect(leftovers(garage)).toEqual([])
  })
})
