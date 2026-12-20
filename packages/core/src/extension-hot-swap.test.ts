// Step 3 of docs/plans/out-of-process-extensions.md: with KOTHAR_EXTENSION_RPC=1, a community extension that only adds
// panels, commands, tools and settings starts, updates and stops without a restart; every other one, and every one with
// the protocol off, waits for a restart as before.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import { describeExtension } from '@kothar/extension-api/runner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { hooksOf, swapBlocker } from './extension-rpc.ts'
import { loadCommunityExtensions } from './extensions.ts'
import { savedOn } from './main.ts'
import type { CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
  vi.unstubAllEnvs()
})

const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-hot-swap-')))
  dirs.push(dir)
  return dir
}

const manifestOf = (id: string, change: Partial<ExtensionManifest> = {}): ExtensionManifest => ({
  id,
  name: `Extension ${id}`,
  version: '1.0.0',
  author: 'Someone',
  description: 'Does a thing.',
  api: 1,
  uses: ['panels', 'commands'],
  ...change,
})

// Counts its imports by id and version in globalThis.kotharHotLoaded, so a test sees what was imported and when.
const sourceOf = (id: string, version: string, body: string) =>
  `globalThis.kotharHotLoaded = [...(globalThis.kotharHotLoaded ?? []), '${id}@${version}']\n` +
  `export default { id: '${id}', name: 'Extension ${id}', description: 'Does a thing.', enabledByDefault: true, ${body} }\n`

// A panel that says its version, and a command that notes it in the chat.
const panelOnly = (id: string, version: string) =>
  sourceOf(
    id,
    version,
    `panels: [{ id: 'board', title: 'Board', render: () => ({ type: 'text', text: '${id} ${version}' }) }],
     commands: [{ id: 'go', label: 'Go', run(chat, { host }) { host.note(chat.id, '${id} ran ${version}') } }]`,
  )

const loaded = () => (globalThis as { kotharHotLoaded?: string[] }).kotharHotLoaded ?? []

// A folder to install from, as Settings → Install from a folder does.
function folderWith(id: string, version: string, main: string, change: Partial<ExtensionManifest> = {}) {
  const folder = join(tempDir(), id)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifestOf(id, { version, ...change })))
  writeFileSync(join(folder, 'main.mjs'), main)
  return folder
}

async function start(garage: string) {
  const adapter = createFakeAdapter([], 0)
  const stock: Extension = { id: 'home', name: 'Home', description: '', enabledByDefault: true }
  const core = openCore({
    garage,
    adapters: [adapter],
    defaultEngine: adapter.id,
    machine: sandboxingMachine,
    extensions: [stock],
    community: await loadCommunityExtensions(garage, (id) => savedOn(garage, id)),
  })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'communityExtensions.setEnabled', enabled: true })
  handle({ type: 'chat.create', name: 'A space' })
  const added = messages.findLast((m) => m.type === 'chat.added')
  const chatId = added?.type === 'chat.added' ? added.chat.id : ''
  const info = (id: string) => core.extensions().find((m) => m.id === id)!
  const notes = () => messages.flatMap((m) => (m.type === 'chat.entry' && m.chatId === chatId && 'text' in m.entry ? [String(m.entry.text)] : []))
  const panels = (id: string) => messages.flatMap((m) => (m.type === 'extension.panel' && m.extension === id && m.view?.type === 'text' ? [m.view.text] : []))
  // Every restart notice the window was sent: none should name an extension that swaps.
  const notices = () => messages.flatMap((m) => (m.type === 'restart.updated' ? m.restart.changes : []))
  return { core, messages, handle, chatId, info, notes, panels, notices }
}

describe('which extensions swap without a restart', () => {
  const blockerOf = (extension: Extension, manifest: { background?: boolean } = {}) => swapBlocker(describeExtension(extension), manifest)
  const base = { id: 'x', name: 'X', description: '', enabledByDefault: false }

  it('lets panels, commands, tools, settings, setup and the start and stop steps through', () => {
    const extension: Extension = {
      ...base,
      panels: [{ id: 'p', title: 'P', render: () => ({ type: 'text', text: '' }) }],
      commands: [{ id: 'c', label: 'C', run() {} }],
      tools: [{ name: 't', description: '', inputSchema: { type: 'object' }, offered: () => true, run: () => '' }],
      settingsView: { render: () => ({ type: 'text', text: '' }) },
      onStart() {},
      onStop() {},
    }
    expect(hooksOf(describeExtension(extension))).toEqual(
      expect.arrayContaining(['extension.panels.render', 'extension.commands.run', 'extension.tools.run', 'extension.settingsView.render', 'extension.onStart']),
    )
    expect(blockerOf(extension)).toBeUndefined()
  })

  it('keeps the restart for one that hears turns or events, shapes sessions, runs in the background or has chats', () => {
    expect(blockerOf({ ...base, onTurnCompleted() {} })).toBe('it has onTurnCompleted')
    expect(blockerOf({ ...base, onChatCreated() {} })).toBe('it has onChatCreated')
    expect(blockerOf({ ...base, instructions: () => '' })).toBe('it has instructions')
    expect(blockerOf({ ...base, transformMessage: (text) => text })).toBe('it has transformMessage')
    expect(blockerOf({ ...base, migrateSettings: (saved) => saved })).toBe('it has migrateSettings')
    expect(blockerOf({ ...base }, { background: true })).toBe('it runs in the background')
    expect(blockerOf({ ...base, chats: [{ id: 'mine', name: 'Mine' }] } as Extension)).toBe('it has chats of its own')
  })
})

describe('with the extension protocol on', () => {
  it('turns on, updates and turns off a panel extension live: its views update, nothing else restarts', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '1')
    const garage = tempDir()
    // Another community extension, loaded at startup: it must keep running untouched throughout.
    const other = folderWith('steady', '1.0.0', panelOnly('steady', '1.0.0'))
    const first = await start(garage)
    first.handle({ type: 'market.installLocal', path: other })
    first.handle({ type: 'extension.setEnabled', extensionId: 'steady', enabled: true })
    await first.core.extensionSwapsDone()
    await first.core.close(true)

    const t = await start(garage)
    expect(t.info('steady').community?.running).toBe('1.0.0')
    const steadyImports = loaded().filter((one) => one === 'steady@1.0.0').length

    // Installed: off, nothing imported.
    const folder = folderWith('board', '1.0.0', panelOnly('board', '1.0.0'))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(loaded()).not.toContain('board@1.0.0')

    // Turned on: it runs now, with no restart notice at any point.
    t.handle({ type: 'extension.setEnabled', extensionId: 'board', enabled: true })
    expect(t.info('board').community).toMatchObject({ starting: true })
    await t.core.extensionSwapsDone()
    expect(t.info('board').community).toMatchObject({ version: '1.0.0', running: '1.0.0' })
    expect(t.info('board').community?.starting).toBeUndefined()
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'board', command: 'go' })
    await until(() => t.notes().includes('board ran 1.0.0'))
    t.handle({ type: 'extension.panel.get', chatId: t.chatId, extension: 'board', panel: 'board', opened: true })
    await until(() => t.panels('board').includes('board 1.0.0'))

    // Updated: the changed files turn it off until the user turns them on, as always; then the new code replaces the
    // old in place, and the open panel draws again from it.
    writeFileSync(join(folder, 'manifest.json'), JSON.stringify(manifestOf('board', { version: '1.1.0' })))
    writeFileSync(join(folder, 'main.mjs'), panelOnly('board', '1.1.0'))
    t.handle({ type: 'market.installLocal', path: folder })
    expect(t.info('board')).toMatchObject({ enabled: false, community: { version: '1.1.0' } })
    expect(t.info('board').community?.running).toBeUndefined()
    t.handle({ type: 'extension.setEnabled', extensionId: 'board', enabled: true })
    await t.core.extensionSwapsDone()
    expect(t.info('board').community).toMatchObject({ version: '1.1.0', running: '1.1.0' })
    await until(() => t.panels('board').includes('board 1.1.0'))
    const before = t.notes().length
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'board', command: 'go' })
    await until(() => t.notes().includes('board ran 1.1.0'))
    expect(t.notes().slice(before)).toEqual(['board ran 1.1.0'])

    // Turned off: stopped at once, and nothing waits for a restart to stop it.
    t.handle({ type: 'extension.setEnabled', extensionId: 'board', enabled: false })
    expect(() => t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'board', command: 'go' })).toThrow('Extension board is off')
    expect(t.info('board').community?.running).toBeUndefined()
    expect(t.core.restart().changes).toEqual([])

    // On again: the code already loaded runs; nothing is imported again.
    const imports = loaded().length
    t.handle({ type: 'extension.setEnabled', extensionId: 'board', enabled: true })
    await t.core.extensionSwapsDone()
    expect(loaded()).toHaveLength(imports)
    expect(t.info('board').community?.running).toBe('1.1.0')

    // Nothing else restarted: no restart notice ever named anything, and the other extension wasn't imported again.
    expect(t.notices()).toEqual([])
    expect(t.core.restart().changes).toEqual([])
    expect(loaded().filter((one) => one === 'steady@1.0.0')).toHaveLength(steadyImports)
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'steady', command: 'go' })
    await until(() => t.notes().includes('steady ran 1.0.0'))

    // Uninstalled: gone, and nothing waits for a restart either.
    t.handle({ type: 'market.uninstall', kind: 'extension', id: 'board' })
    expect(t.core.restart().changes).toEqual([])
  })

  it('starts and stops swappable extensions with the Community extensions switch, without a restart', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '1')
    const t = await start(tempDir())
    t.handle({ type: 'market.installLocal', path: folderWith('board', '1.0.0', panelOnly('board', '1.0.0')) })
    t.handle({ type: 'extension.setEnabled', extensionId: 'board', enabled: true })
    await t.core.extensionSwapsDone()
    t.handle({ type: 'communityExtensions.setEnabled', enabled: false })
    expect(t.core.restart().changes).toEqual([])
    expect(t.info('board').community?.running).toBeUndefined()
    t.handle({ type: 'communityExtensions.setEnabled', enabled: true })
    await t.core.extensionSwapsDone()
    expect(t.info('board').community?.running).toBe('1.0.0')
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'board', command: 'go' })
    await until(() => t.notes().includes('board ran 1.0.0'))
    expect(t.notices()).toEqual([])
  })

  it('replaces the running code at once when the same approved files are installed again', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '1')
    const t = await start(tempDir())
    // Each load of its code notes a mark of its own, so the test sees which load answers.
    const main = sourceOf(
      'again',
      '1.0.0',
      `commands: [{ id: 'go', label: 'Go', run(chat, { host }) { host.note(chat.id, 'again ran ' + mark) } }]`,
    ).replace('export default', `const mark = Math.random().toString(36).slice(2)\nexport default`)
    const folder = folderWith('again', '1.0.0', main)
    t.handle({ type: 'market.installLocal', path: folder })
    t.handle({ type: 'extension.setEnabled', extensionId: 'again', enabled: true })
    await t.core.extensionSwapsDone()
    const ran = () => t.notes().filter((note) => note.startsWith('again ran '))
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'again', command: 'go' })
    await until(() => ran().length === 1)
    t.handle({ type: 'market.installLocal', path: folder })
    await t.core.extensionSwapsDone()
    expect(t.info('again')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
    expect(t.core.restart().changes).toEqual([])
    // Copied in again, they're loaded again (the old instance stopped), and the new one answers.
    t.handle({ type: 'extension.command', chatId: t.chatId, extension: 'again', command: 'go' })
    await until(() => ran().length === 2)
    expect(ran()[1]).not.toBe(ran()[0])
    expect(t.notices()).toEqual([])
  })

  it('keeps the restart for an extension that hears events', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '1')
    const t = await start(tempDir())
    const main = sourceOf('listener', '1.0.0', `onChatCreated() {}, commands: [{ id: 'go', label: 'Go', run() {} }]`)
    t.handle({ type: 'market.installLocal', path: folderWith('listener', '1.0.0', main, { uses: ['events', 'commands'] }) })
    t.handle({ type: 'extension.setEnabled', extensionId: 'listener', enabled: true })
    await t.core.extensionSwapsDone()
    expect(t.info('listener')).toMatchObject({ enabled: true })
    expect(t.info('listener').community?.running).toBeUndefined()
    expect(t.core.restart().changes).toEqual([{ id: 'listener', name: 'Extension listener', change: 'start' }])
  })

  it('keeps the restart for one that loaded at startup and hears events, when it is turned off', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '1')
    const garage = tempDir()
    const main = sourceOf('heard', '1.0.0', `onChatCreated() {}`)
    const first = await start(garage)
    first.handle({ type: 'market.installLocal', path: folderWith('heard', '1.0.0', main, { uses: ['events'] }) })
    first.handle({ type: 'extension.setEnabled', extensionId: 'heard', enabled: true })
    await first.core.extensionSwapsDone()
    await first.core.close(true)
    const t = await start(garage)
    expect(t.info('heard').community?.running).toBe('1.0.0')
    t.handle({ type: 'extension.setEnabled', extensionId: 'heard', enabled: false })
    expect(t.core.restart().changes).toEqual([{ id: 'heard', name: 'Extension heard', change: 'stop' }])
  })
})

describe('with the extension protocol off (the default)', () => {
  it('runs a panel extension from the next start, as before', async () => {
    vi.stubEnv('KOTHAR_EXTENSION_RPC', '')
    const t = await start(tempDir())
    t.handle({ type: 'market.installLocal', path: folderWith('later', '1.0.0', panelOnly('later', '1.0.0')) })
    t.handle({ type: 'extension.setEnabled', extensionId: 'later', enabled: true })
    await t.core.extensionSwapsDone()
    expect(loaded()).not.toContain('later@1.0.0')
    expect(t.info('later').community?.running).toBeUndefined()
    expect(t.core.restart().changes).toEqual([{ id: 'later', name: 'Extension later', change: 'start' }])
  })
})
