// Git and Notes left Kothar for the Marketplace (moved-out.ts). A new install has neither and is told nothing. An older
// install keeps everything they saved, is offered each one it had on, and gets it all back by installing it.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { seedNewInstall } from './chat-store.ts'
import { openCore, type Core } from './core.ts'
import { loadCommunityExtensions } from './extensions.ts'
import { savedOn, savedSwitch } from './main.ts'
import type { CatalogEntry, CoreMessage } from './shared.ts'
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

  expect(core.workFolder().movedOut).toEqual([
    { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git' },
    { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes' },
  ])
  // Their settings stay; only the old switch goes, so each starts off until the user turns it on.
  expect(settingsOf(garage).extensions).toMatchObject({ git: { cleanup: false }, notes: { sort: 'changed' } })
  expect(settingsOf(garage).extensions.git).not.toHaveProperty('enabled')
  for (const [path, text] of Object.entries(notes)) expect(readFileSync(join(garage, path), 'utf8')).toBe(text)
  expect(readFileSync(join(garage, 'chats/space-1/git/viewed.json'), 'utf8')).toBe('{"a":true}')
  // Asked once: a later start doesn't ask again for one dismissed.
  expect(settingsOf(garage).movedOutVersion).toBe(1)
})

it("doesn't offer one the install had turned off, and Not now is for good", async () => {
  const garage = tempGarage()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, extensions: { git: { enabled: false } } }))
  const first = start(garage)
  expect(first.core.workFolder().movedOut?.map((m) => m.id)).toEqual(['notes'])
  first.handle({ type: 'movedOut.dismiss', id: 'notes' })
  expect(first.core.workFolder().movedOut).toBeUndefined()
  expect(first.messages).toContainEqual({ type: 'workFolder.updated', workFolder: expect.not.objectContaining({ movedOut: expect.anything() }) })
  await first.core.close(true)
  expect(start(garage).core.workFolder().movedOut).toBeUndefined()
})

it('installs Notes from the Marketplace on Install, and from the next start it has every note and setting back', async () => {
  const garage = tempGarage()
  write(garage, 'extensions/notes/Groceries.md', 'Eggs\n')
  write(garage, 'extensions/notes/Ideas.md', 'More\n')
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, workFolder: join(garage, 'work'), extensions: { notes: { enabled: true, sort: 'changed' } } }))
  mkdirSync(join(garage, 'work'))
  const first = start(garage)
  first.handle({ type: 'movedOut.install', id: 'notes' })
  await until(() => first.core.extensions().find((e) => e.id === 'notes')?.enabled === true)
  const installed = first.core.extensions().find((e) => e.id === 'notes')!
  expect(installed.community).toMatchObject({ source: 'marketplace', repo: 'billwang7599/kothar-notes', version: '1.0.0' })
  expect(first.core.restart().changes).toEqual([{ id: 'notes', name: 'Notes', change: 'start' }])
  // Installed and waiting for a restart, it's still on the notice (which says to restart, in Settings), beside Git.
  expect(first.core.workFolder().movedOut?.map((m) => m.id)).toEqual(['git', 'notes'])
  await first.core.close(true)

  // What the app does on restart (main.ts).
  const community = await loadCommunityExtensions(garage, (id) => savedOn(garage, id), (id) => savedSwitch(garage, id))
  const second = start(garage, community)
  // Extensions start once the engines are found, as the app's first refresh does.
  await second.core.refreshEngines()
  await until(() => (globalThis as { kotharNotesSaw?: unknown }).kotharNotesSaw !== undefined)
  expect((globalThis as { kotharNotesSaw?: unknown }).kotharNotesSaw).toEqual({ notes: ['Groceries.md', 'Ideas.md'], sort: 'changed' })
  expect(second.core.extensions().find((e) => e.id === 'notes')).toMatchObject({ enabled: true, community: { running: '1.0.0' } })
  // Running, Notes is done with the notice; Git is still offered.
  expect(second.core.workFolder().movedOut?.map((m) => m.id)).toEqual(['git'])
  expect(settingsOf(garage).movedOut).toEqual(['git'])
})

it('says why when it cannot install, and installs nothing else', async () => {
  const garage = tempGarage()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {} }))
  const t = start(garage)
  t.handle({ type: 'movedOut.install', id: 'git' })
  await until(() => t.replies.some((r) => r.type === 'market.installFailed'))
  expect(t.replies).toContainEqual({ type: 'market.installFailed', kind: 'extension', id: 'git', error: expect.stringContaining('git') })
  t.handle({ type: 'movedOut.install', id: 'browser' })
  expect(t.replies.at(-1)).toMatchObject({ type: 'market.installFailed', id: 'browser' })
  expect(t.core.extensions().some((e) => e.community)).toBe(false)
  expect(settingsOf(garage).communityExtensions).toBeUndefined()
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
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, movedOutVersion: 1 }))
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
