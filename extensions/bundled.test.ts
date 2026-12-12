// The community extensions Kothar ships with (extensions/bundled.json): their pinned files are there and unchanged, a
// fresh install has them on, and an existing install keeps its switches and settings. The core loads them from a folder
// of the real files, the way the app does, so their host calls are held to their manifests.
import { execFileSync } from 'node:child_process'
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from '@kothar/core/fake'
import { startCore } from '@kothar/core/main'
import type { ClientMessage, CoreMessage } from '@kothar/core/shared'
import { sandboxingMachine } from '@kothar/core/test-machine'
import { until } from '@kothar/core/test-wait'

const here = import.meta.dirname
const pinned: Record<string, { repo: string; tag: string }> = JSON.parse(readFileSync(join(here, 'bundled.json'), 'utf8'))
const ids = Object.keys(pinned)

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean()
})

// A core on the fake engine whose built-in extensions are only the bundled ones, copied from extensions/, on a garage
// whose settings.json holds saved.
async function start(saved?: object) {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-bundled-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const extensionsDir = join(garage, 'shipped')
  for (const id of ids) cpSync(join(here, id), join(extensionsDir, id), { recursive: true })
  if (saved) writeFileSync(join(garage, 'settings.json'), JSON.stringify(saved))
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_WORK: join(garage, 'work'), KOTHAR_PORT: '0' }
  const kothar = await startCore({ env, adapters: [createFakeAdapter()], extensionsDir, machine: sandboxingMachine })
  cleanups.push(() => kothar.close(true))
  const { core } = kothar
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (message: ClientMessage) => core.handle(message, (m) => messages.push(m))
  const info = (id: string) => core.extensions().find((e) => e.id === id)
  const settings = () => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')) as { extensions?: Record<string, object> }
  return { garage, core, messages, handle, info, settings }
}

it('carries each pinned release unchanged', () => {
  expect(ids).toEqual(expect.arrayContaining(['git']))
  // Fails with what's wrong when a file is missing, edited by hand or from another release.
  execFileSync(process.execPath, [join(here, '..', 'scripts', 'bundled-extensions.mjs')], { stdio: 'pipe' })
})

it('turns every bundled extension on for a fresh install, loaded from its release with no error', async () => {
  const { info } = await start()
  for (const id of ids) {
    expect(info(id), id).toMatchObject({ enabled: true })
    expect(info(id)?.loadError, id).toBeUndefined()
  }
})

it('keeps the switches and settings an existing install saved', async () => {
  const saved = { extensions: { git: { enabled: false, cleanup: false } } }
  const { info, settings } = await start(saved)
  expect(info('git')).toMatchObject({ enabled: false })
  expect(settings().extensions?.git).toMatchObject({ enabled: false, cleanup: false })
})

it("draws Git's tab in a space through the host its manifest allows", async () => {
  const { core, messages, handle } = await start()
  handle({ type: 'chat.create', name: 'Project' })
  const chatId = core.chats().findLast((c) => c.name === 'Project')!.id
  handle({ type: 'extension.panel.get', chatId, extension: 'git', panel: 'changes' })
  await until(() => messages.some((m) => m.type === 'extension.panel' && m.chatId === chatId))
  const shown = messages.find((m) => m.type === 'extension.panel' && m.chatId === chatId)
  expect(shown).toMatchObject({ type: 'extension.panel', extension: 'git' })
  expect(shown?.type === 'extension.panel' && shown.error).toBeFalsy()
})
