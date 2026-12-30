// Extensions left Kothar for the Marketplace (moved-out.ts): Git and Notes, then eight more, then Bookmarks. A new install has none
// and is told nothing. An older install keeps everything they saved, is offered each one it had on, and gets it all
// back by installing it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { seedNewInstall } from './settings-file.ts'
import { openCore, type Core } from './core.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { MOVED_OUT, retireCommunityCopies } from './moved-out.ts'
import { savedOn, savedSwitch } from './main.ts'
import { SUGGESTED_EXTENSIONS, type CatalogEntry, type CoreMessage } from './shared.ts'
import { CATALOG_URL, fakeGitHub } from './test-github.ts'
import { until } from './test-wait.ts'

let dirs: string[] = []
let cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.map((core) => core.close(true)))
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
  dirs = []
  cores = []
  delete (globalThis as { kotharNotesSaw?: unknown }).kotharNotesSaw
})

function tempGarage() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-moved-out-')))
  dirs.push(dir)
  return dir
}

const write = (garage: string, path: string, text: string) => {
  mkdirSync(join(garage, path, '..'), { recursive: true })
  writeFileSync(join(garage, path), text)
}
const settingsOf = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))

// Notes as its repo would release it, cut down: it keeps notes in its own storage and has a setting. On start it says
// which notes it found and what its setting holds.
const NOTES_MANIFEST: ExtensionManifest = {
  id: 'notes',
  name: 'Notes',
  version: '1.0.0',
  author: 'Kothar',
  description: 'Markdown notes.',
  api: 1,
  uses: ['settings', 'events'],
}
// What the question before an install showed.
const ASKS = { uses: NOTES_MANIFEST.uses }
const NOTES_MAIN =
  "export default { id: 'notes', name: 'Notes', description: 'Markdown notes.', enabledByDefault: true,\n" +
  "  settings: [{ key: 'sort', label: 'Sort by', type: 'text', default: 'name' }],\n" +
  '  onStart({ values, host }) { globalThis.kotharNotesSaw = { notes: host.storage.list().map((f) => f.name), sort: values.sort } },\n' +
  '}\n'
const NOTES_ENTRY: CatalogEntry = { id: 'notes', kind: 'extension', name: 'Notes', author: 'Kothar', description: 'Markdown notes.', repo: 'billwang7599/kothar-notes' }

function start(garage: string, community?: Parameters<typeof openCore>[0]['community']) {
  const adapter = createFakeAdapter([], 0)
  const { fetch } = fakeGitHub([NOTES_ENTRY], {
    'billwang7599/kothar-notes': { tag: 'v1.0.0', files: { 'manifest.json': JSON.stringify(NOTES_MANIFEST), 'main.mjs': NOTES_MAIN } },
  })
  const core = openCore({
    garage,
    adapters: [adapter],
    defaultEngine: adapter.id,
    machine: sandboxingMachine,
    extensions: [],
    ...(community && { community }),
    marketplaceUrl: CATALOG_URL,
    fetch,
  })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, (r) => replies.push(r))
  return { core, messages, replies, handle }
}

it('gives a new install neither Git nor Notes, and no notice', () => {
  const garage = tempGarage()
  seedNewInstall(garage, 'standard')
  const { core } = start(garage)
  expect(core.extensions().some((e) => e.id === 'git' || e.id === 'notes')).toBe(false)
  expect(core.workFolder().movedOut).toBeUndefined()
  // An install with no settings.json at all is new too.
  expect(start(tempGarage()).core.workFolder().movedOut).toBeUndefined()
})

it('keeps what an older install saved, and offers back each one it had on', () => {
  const garage = tempGarage()
  const notes = { 'extensions/notes/Groceries.md': '---\nspaces: all\n---\nEggs\n', 'extensions/notes/.sharing.json': '{"x":1}' }
  for (const [path, text] of Object.entries(notes)) write(garage, path, text)
  write(garage, 'chats/space-1/git/viewed.json', '{"a":true}')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, extensions: { git: { enabled: true, cleanup: false }, notes: { sort: 'changed' } } }))
  const { core } = start(garage)

  // Each one it had on: those on by default unless turned off; Podcast, Second opinion and Account switching weren't.
  expect(core.workFolder().movedOut).toEqual([
    { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git' },
    { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes' },
    { id: 'artifacts', name: 'Artifacts', repo: 'billwang7599/kothar-artifacts' },
    { id: 'deep-research', name: 'Research', repo: 'billwang7599/kothar-deep-research' },
    { id: 'inspector', name: 'Inspector', repo: 'billwang7599/kothar-inspector' },
    { id: 'bookmarks', name: 'Bookmarks', repo: 'billwang7599/kothar-bookmarks' },
  ])
  // Their settings stay; only the old switch goes, so each starts off until the user turns it on.
  expect(settingsOf(garage).extensions).toMatchObject({ git: { cleanup: false }, notes: { sort: 'changed' } })
  expect(settingsOf(garage).extensions.git).not.toHaveProperty('enabled')
  for (const [path, text] of Object.entries(notes)) expect(readFileSync(join(garage, path), 'utf8')).toBe(text)
  expect(readFileSync(join(garage, 'chats/space-1/git/viewed.json'), 'utf8')).toBe('{"a":true}')
  // Asked once: a later start doesn't ask again for one dismissed.
  expect(settingsOf(garage).movedOutVersion).toBe(4)
})

it("doesn't offer one the install had turned off, and Not now is for good", async () => {
  const garage = tempGarage()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 1, movedOut: ['notes'] }))
  const first = start(garage)
  // At round 1 it had already been offered Notes; round 2 adds what it had on (every one on by default).
  for (const id of ['artifacts', 'deep-research', 'inspector', 'bookmarks']) first.handle({ type: 'movedOut.dismiss', id })
  expect(first.core.workFolder().movedOut?.map((m) => m.id)).toEqual(['notes'])
  first.handle({ type: 'movedOut.dismiss', id: 'notes' })
  expect(first.core.workFolder().movedOut).toBeUndefined()
  expect(first.messages).toContainEqual({ type: 'workFolder.updated', workFolder: expect.not.objectContaining({ movedOut: expect.anything() }) })
  await first.core.close(true)
  expect(start(garage).core.workFolder().movedOut).toBeUndefined()
})

it('installs Notes from the Marketplace on Install, with every note and setting back at once, and at the next start', async () => {
  const garage = tempGarage()
  write(garage, 'extensions/notes/Groceries.md', 'Eggs\n')
  write(garage, 'extensions/notes/Ideas.md', 'More\n')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, workFolder: join(garage, 'work'), extensions: { notes: { enabled: true, sort: 'changed' } } }))
  mkdirSync(join(garage, 'work'))
  const first = start(garage)
  first.handle({ type: 'movedOut.install', id: 'notes', asks: ASKS })
  await until(() => first.core.extensions().find((e) => e.id === 'notes')?.enabled === true)
  const installed = first.core.extensions().find((e) => e.id === 'notes')!
  expect(installed.community).toMatchObject({ source: 'marketplace', repo: 'billwang7599/kothar-notes', version: '1.0.0' })
  // Still on the notice until it runs, beside the rest.
  expect(first.core.workFolder().movedOut?.map((m) => m.id)).toEqual(['git', 'notes', 'artifacts', 'deep-research', 'inspector', 'bookmarks'])
  await until(() => first.core.extensions().find((e) => e.id === 'notes')?.community?.running === '1.0.0')
  expect(first.core.restart().changes).toEqual([])
  await first.core.refreshEngines()
  const saw = globalThis as { kotharNotesSaw?: unknown }
  await until(() => saw.kotharNotesSaw !== undefined)
  expect(saw.kotharNotesSaw).toEqual({ notes: ['Groceries.md', 'Ideas.md'], sort: 'changed' })
  delete saw.kotharNotesSaw
  await first.core.close(true)

  // What the app does on restart (main.ts).
  const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
  const second = start(garage, community)
  // Extensions start once the engines are found, as the app's first refresh does.
  await second.core.refreshEngines()
  await until(() => (globalThis as { kotharNotesSaw?: unknown }).kotharNotesSaw !== undefined)
  expect((globalThis as { kotharNotesSaw?: unknown }).kotharNotesSaw).toEqual({ notes: ['Groceries.md', 'Ideas.md'], sort: 'changed' })
  expect(second.core.extensions().find((e) => e.id === 'notes')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
  // Running, Notes is done with the notice; the rest are still offered.
  const rest = ['git', 'artifacts', 'deep-research', 'inspector', 'bookmarks']
  expect(second.core.workFolder().movedOut?.map((m) => m.id)).toEqual(rest)
  expect(settingsOf(garage).movedOut).toEqual(rest)
})

it('never puts one installed already back in from a window that still offers it', async () => {
  const garage = tempGarage()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {} }))
  const t = start(garage)
  t.handle({ type: 'movedOut.install', id: 'notes', asks: ASKS })
  await until(() => t.core.extensions().find((e) => e.id === 'notes')?.enabled === true)
  t.handle({ type: 'extension.setEnabled', extensionId: 'notes', enabled: false })
  // Two more windows, one with the notice, one with setup's suggestions.
  t.handle({ type: 'movedOut.install', id: 'notes', asks: ASKS })
  t.handle({ type: 'market.installSuggested', id: 'notes', asks: ASKS })
  await until(() => t.replies.filter((r) => r.type === 'market.installFailed').length === 2)
  expect(t.replies.at(-1)).toMatchObject({ type: 'market.installFailed', id: 'notes', error: 'Notes is already installed.' })
  expect(t.core.extensions().find((e) => e.id === 'notes')?.enabled).toBe(false)
})

it('says why when it cannot install, and installs nothing else', async () => {
  const garage = tempGarage()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {} }))
  const t = start(garage)
  t.handle({ type: 'movedOut.install', id: 'git', asks: ASKS })
  await until(() => t.replies.some((r) => r.type === 'market.installFailed'))
  expect(t.replies).toContainEqual({ type: 'market.installFailed', kind: 'extension', id: 'git', error: expect.stringContaining('git') })
  t.handle({ type: 'movedOut.install', id: 'hello', asks: ASKS })
  expect(t.replies.at(-1)).toMatchObject({ type: 'market.installFailed', id: 'hello' })
  expect(t.core.extensions().some((e) => e.community)).toBe(false)
  expect(settingsOf(garage).communityExtensions).toBeUndefined()
})

it('offers an install that saw Git and Notes leave only what left since and it had on, keeping what each saved', () => {
  const garage = tempGarage()
  write(garage, 'chats/space-1/artifacts/index.json', '{"pages":1}')
  write(garage, 'extensions/inspector/keep.json', '{"turns":9}')
  const saved = {
    engines: {},
    movedOutVersion: 1,
    extensions: {
      // Off by default and turned on: offered. Switch automatically on: Account switching offered, with it kept.
      podcast: { enabled: true, naturalVoices: false },
      'account-rotation': { switch: true, nextModel: false },
      // Turned off, or never turned on: not offered, their settings kept. (Browser, back in Kothar, keeps its off.)
      browser: { enabled: false, approve: true },
      'second-opinion': { model: 'x' },
      'deep-research': { enabled: false, depth: 'standard' },
    },
  }
  writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const { core } = start(garage)
  expect(core.workFolder().movedOut?.map((m) => m.id)).toEqual(['account-rotation', 'artifacts', 'inspector', 'podcast', 'bookmarks'])
  expect(core.extensions().some((e) => ['home', 'artifacts', 'browser', 'podcast'].includes(e.id))).toBe(false)
  const now = settingsOf(garage)
  expect(now.movedOutVersion).toBe(4)
  expect(now.extensions).toEqual({
    podcast: { naturalVoices: false },
    'account-rotation': { switch: true, nextModel: false },
    browser: { enabled: false, approve: true },
    'second-opinion': { model: 'x' },
    'deep-research': { depth: 'standard' },
  })
  expect(readFileSync(join(garage, 'chats/space-1/artifacts/index.json'), 'utf8')).toBe('{"pages":1}')
  expect(readFileSync(join(garage, 'extensions/inspector/keep.json'), 'utf8')).toBe('{"turns":9}')
})

it("keeps a chat whose extension isn't here, and its subagents, in the garage and out of sight until it's back", async () => {
  const garage = tempGarage()
  const at = '2026-12-01T10:00:00.000Z'
  const chatJson = (info: object) => JSON.stringify({ folders: [], files: [], engine: 'fake', archived: false, createdAt: at, ...info })
  const log = (text: string) => JSON.stringify({ at, type: 'user.message', text }) + '\n'
  write(garage, 'chats/main/chat.json', chatJson({ id: 'main', name: 'Home', extension: 'home' }))
  write(garage, 'chats/main/log.jsonl', log('Remember the milk'))
  // A subagent Home started, cut off mid-task: with its lead here it would get a report; with its lead away it waits.
  write(garage, 'chats/helper/chat.json', chatJson({ id: 'helper', name: 'Helper', worker: true, parentId: 'main' }))
  write(garage, 'chats/helper/log.jsonl', log('Find the receipt'))
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 3 }))
  const files = () => ['chats/main/chat.json', 'chats/main/log.jsonl', 'chats/helper/chat.json', 'chats/helper/log.jsonl'].map((f) => readFileSync(join(garage, f), 'utf8'))
  const before = files()

  const away = start(garage)
  expect(away.core.chats().map((c) => c.id)).toEqual([])
  expect(files()).toEqual(before)
  await away.core.close(true)
  expect(files()).toEqual(before)

  // Back (Home installed again): its chat and the subagent below it, as they were.
  const home: Extension = { id: 'home', name: 'Home', description: 'Home.', enabledByDefault: true, chats: [{ id: 'main', name: 'Home', instructions: 'You are Home.' }] }
  const adapter = createFakeAdapter([], 0)
  const back = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [home] })
  cores.push(back)
  expect(back.chats().map((c) => c.id).sort()).toEqual(['helper', 'main'])
  expect(back.chats().find((c) => c.id === 'main')).toMatchObject({ name: 'Home', extension: 'home' })
  expect(readFileSync(join(garage, 'chats/main/log.jsonl'), 'utf8')).toContain('Remember the milk')
  expect(existsSync(join(garage, 'chats/helper/log.jsonl'))).toBe(true)
})

it('offers Bookmarks alone to an install that saw the second round, with its bookmarks kept', () => {
  const garage = tempGarage()
  write(garage, 'chats/space-1/bookmarks.json', '{"marks":[3]}')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 2 }))
  const { core } = start(garage)
  expect(core.workFolder().movedOut).toEqual([{ id: 'bookmarks', name: 'Bookmarks', repo: 'billwang7599/kothar-bookmarks' }])
  expect(readFileSync(join(garage, 'chats/space-1/bookmarks.json'), 'utf8')).toBe('{"marks":[3]}')
  expect(settingsOf(garage).movedOutVersion).toBe(4)
})

// Home left in round 2 and came back into Kothar: never offered again, and a Marketplace copy gives way to the built-in one.
it('never offers Home, and drops it from a notice that already offered it', () => {
  const fresh = tempGarage()
  writeFileSync(join(fresh, 'settings.json'), JSON.stringify({ engines: {}, extensions: { home: { enabled: true } } }))
  expect(start(fresh).core.workFolder().movedOut?.map((m) => m.id)).not.toContain('home')
  const offered = tempGarage()
  writeFileSync(join(offered, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 3, movedOut: ['git', 'home'] }))
  const { core, handle } = start(offered)
  expect(core.workFolder().movedOut?.map((m) => m.id)).toEqual(['git'])
  // Written with the next save.
  handle({ type: 'movedOut.dismiss', id: 'git' })
  expect(settingsOf(offered).movedOut).toBeUndefined()
})

it("uninstalls a Marketplace copy of Home before it can run, keeping Home's chat and settings, so the built-in Home takes over", async () => {
  const garage = tempGarage()
  const at = '2026-12-01T10:00:00.000Z'
  write(garage, 'chats/main/chat.json', JSON.stringify({ id: 'main', name: 'Home', extension: 'home', folders: [], files: [], engine: 'fake', archived: false, createdAt: at }))
  write(garage, 'chats/main/log.jsonl', JSON.stringify({ at, type: 'user.message', text: 'Remember the milk' }) + '\n')
  const manifest: ExtensionManifest = { id: 'home', name: 'Home', version: '1.0.0', author: 'Kothar', description: 'Home.', api: 1, uses: ['tools'] }
  write(garage, 'community/home/manifest.json', JSON.stringify(manifest))
  write(garage, 'community/home/main.mjs', "globalThis.kotharCommunityHomeRan = true\nexport default { id: 'home', name: 'Home', description: 'Home.', enabledByDefault: true }\n")
  write(garage, 'community/home/installed.json', JSON.stringify({ source: 'marketplace', repo: 'billwang7599/kothar-home', tag: 'v1.0.0', version: '1.0.0', installedAt: at, sha256: {} }))
  write(garage, 'extensions/home/kept.json', '{"x":1}')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 3, communityExtensions: true, extensions: { home: { enabled: true } } }))

  // Nothing to do while Home isn't built in.
  expect(retireCommunityCopies(garage, ['plan'])).toEqual([])
  expect(existsSync(join(garage, 'community/home/main.mjs'))).toBe(true)
  expect(retireCommunityCopies(garage, ['plan', 'home'])).toEqual(['home'])
  expect(existsSync(join(garage, 'community/home'))).toBe(false)
  const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
  expect(community.map((c) => c.manifest.id)).toEqual([])
  expect((globalThis as { kotharCommunityHomeRan?: boolean }).kotharCommunityHomeRan).toBeUndefined()

  const adapter = createFakeAdapter([], 0)
  const home: Extension = { id: 'home', name: 'Home', description: 'Home.', enabledByDefault: true, alwaysOn: true, chats: [{ id: 'main', name: 'Home', instructions: 'You are Home.' }] }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [home], community })
  cores.push(core)
  // One Home, the built-in one, with its history; its old community switch is dropped; its files stay.
  expect(core.chats().filter((c) => c.extension === 'home').map((c) => c.id)).toEqual(['main'])
  expect(core.extensions().filter((e) => e.id === 'home')).toEqual([expect.objectContaining({ alwaysOn: true, enabled: true })])
  expect(core.extensions().find((e) => e.id === 'home')?.community).toBeUndefined()
  expect(readFileSync(join(garage, 'chats/main/log.jsonl'), 'utf8')).toContain('Remember the milk')
  expect(settingsOf(garage).extensions.home?.enabled).toBeUndefined()
  expect(readFileSync(join(garage, 'extensions/home/kept.json'), 'utf8')).toBe('{"x":1}')
  expect(core.workFolder().movedOut).toBeUndefined()
})

it('startCore uninstalls the Marketplace copy of a built-in Home itself', () => {
  const mainSource = readFileSync(new URL('./main.ts', import.meta.url), 'utf8')
  expect(mainSource).toContain('if (!options.extensions) retireCommunityCopies(garage, extensions.map((extension) => extension.id))')
  expect(mainSource.indexOf('retireCommunityCopies(garage')).toBeLessThan(mainSource.indexOf('await loadCommunityExtensions('))
})

it("installs and turns on one Home's first welcome suggests, from a new install, and nothing it doesn't suggest", async () => {
  const garage = tempGarage()
  seedNewInstall(garage, 'standard')
  const t = start(garage)
  // A new install: community extensions start off; the suggestion turns them on with it.
  expect(t.core.extensions().some((e) => e.id === 'notes')).toBe(false)
  t.handle({ type: 'market.installSuggested', id: 'notes', asks: ASKS })
  await until(() => t.core.extensions().find((e) => e.id === 'notes')?.enabled === true)
  expect(t.core.extensions().find((e) => e.id === 'notes')?.community).toMatchObject({ source: 'marketplace', repo: 'billwang7599/kothar-notes' })
  expect(settingsOf(garage).communityExtensions).toBe(true)
  await until(() => t.core.extensions().find((e) => e.id === 'notes')?.community?.running === '1.0.0')
  expect(t.core.restart().changes).toEqual([])
  // Not a suggestion: refused before anything is fetched or installed.
  t.handle({ type: 'market.installSuggested', id: 'hello', asks: ASKS })
  expect(t.replies.at(-1)).toMatchObject({ type: 'market.installFailed', kind: 'extension', id: 'hello' })
  expect(t.core.extensions().some((e) => e.id === 'hello')).toBe(false)
  // Every suggestion is one that left Kothar for the Marketplace, so its repo is the one Kothar knows.
  for (const s of SUGGESTED_EXTENSIONS) expect(MOVED_OUT.find((m) => m.id === s.id)).toMatchObject({ name: s.name, repo: s.repo })
})

// Browser left in round 2 and came back into Kothar, off until the user connects Chrome: an install that had it on
// keeps it on, everything it saved stays, and a Marketplace copy gives way to the built-in one.
it('keeps Browser on for an install that had it on, and off for a new one or one that turned it off or said Not now', () => {
  const browserOf = (saved: object | undefined) => {
    const garage = tempGarage()
    if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, ...saved }))
    else seedNewInstall(garage, 'always-ask')
    const { core } = start(garage)
    expect(core.workFolder().movedOut?.map((m) => m.id) ?? []).not.toContain('browser')
    return settingsOf(garage).extensions?.browser
  }
  // From before it left: on by default, so on unless turned off; its settings stay.
  expect(browserOf({ extensions: { browser: { askEachAction: true } } })).toEqual({ askEachAction: true, enabled: true })
  expect(browserOf({ movedOutVersion: 1 })).toEqual({ enabled: true })
  expect(browserOf({ movedOutVersion: 1, extensions: { browser: { enabled: false } } })).toEqual({ enabled: false })
  // Offered from the Marketplace (it had it on) and not yet installed: on, and no longer offered.
  expect(browserOf({ movedOutVersion: 3, movedOut: ['browser', 'git'] })).toEqual({ enabled: true })
  // Installed from the Marketplace: on already.
  expect(browserOf({ movedOutVersion: 3, extensions: { browser: { enabled: true, askEachAction: true } } })).toEqual({ enabled: true, askEachAction: true })
  // Said Not now, or a new install: off, until the user turns it on.
  expect(browserOf({ movedOutVersion: 3 })).toBeUndefined()
  expect(browserOf(undefined)).toBeUndefined()
})

it("uninstalls a Marketplace copy of Browser, keeping its folder (and the Chrome extension Chrome loads from it) and settings", () => {
  const garage = tempGarage()
  write(garage, 'community/browser/manifest.json', JSON.stringify({ id: 'browser', name: 'Browser', version: '1.0.0', author: 'Kothar', description: 'Browser.', api: 1, uses: ['tools'] }))
  write(garage, 'community/browser/main.mjs', "export default { id: 'browser', name: 'Browser', description: 'Browser.', enabledByDefault: true }\n")
  write(garage, 'extensions/browser/chrome-extension.json', '{"port":41751,"token":"kept"}')
  write(garage, 'extensions/browser/chrome-extension/manifest.json', '{}')
  expect(retireCommunityCopies(garage, ['browser'])).toEqual(['browser'])
  expect(existsSync(join(garage, 'community/browser'))).toBe(false)
  expect(readFileSync(join(garage, 'extensions/browser/chrome-extension.json'), 'utf8')).toBe('{"port":41751,"token":"kept"}')
  expect(existsSync(join(garage, 'extensions/browser/chrome-extension/manifest.json'))).toBe(true)
})
