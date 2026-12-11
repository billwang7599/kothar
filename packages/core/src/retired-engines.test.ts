import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { retiredNote, retireSettings } from './retired-engines.ts'
import type { Adapter } from './shared.ts'
import { until } from './test-wait.ts'

// Fake engines standing in for pi and Claude Code: never the real ones.
const fakeAs = (id: string): Adapter => ({ ...createFakeAdapter([{ type: 'text', text: 'ok' }] as never, 1), id })

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function open(garage: string, adapters: Adapter[]) {
  const core = openCore({ garage, adapters, defaultEngine: adapters[0]!.id, machine: sandboxingMachine })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  return { core, handle }
}

const NOTE = 'pi is no longer available; this chat now uses Claude Code.'

it('names the move in one plain sentence', () => {
  expect(retiredNote('pi')).toBe(NOTE)
  expect(retiredNote('claude-code')).toBeUndefined()
})

it('moves a pi chat and its settings to Claude Code once, keeping its old log', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-retired-')))
  dirs.push(garage)

  // Before: pi is offered, and a space picked a model on it; Settings list it and write memory with it.
  const before = open(garage, [fakeAs('claude-code'), fakeAs('pi')])
  for (const engine of ['claude-code', 'pi']) before.handle({ type: 'engine.setEnabled', engine, enabled: true })
  before.handle({ type: 'workFolder.set', path: join(garage, 'work') })
  await before.core.refreshEngines()
  before.handle({ type: 'chat.create', name: 'Space' })
  const chatId = before.core.chats().at(-1)!.id
  before.handle({ type: 'chat.setModel', chatId, engine: 'pi', model: 'fake-large', thinking: 'low' })
  before.handle({
    type: 'models.setList',
    role: 'chat',
    models: [
      { engine: 'pi', model: 'fake-large' },
      { engine: 'claude-code', model: 'fake-small' },
    ],
  })
  before.handle({ type: 'memory.set', engine: 'pi', model: 'fake-small' })
  const chatBefore = before.core.chats().find((c) => c.id === chatId)!
  expect(chatBefore).toMatchObject({ engine: 'pi', model: 'fake-large' })
  const oldEntries = chatBefore.entries.length
  await before.core.close(true)
  cores.splice(cores.indexOf(before.core), 1)

  // After: pi is hidden. The chat sits on Claude Code with its own picks dropped, and says so once.
  const after = open(garage, [fakeAs('claude-code')])
  const chat = () => after.core.chats().find((c) => c.id === chatId)!
  expect(chat().engine).toBe('claude-code')
  expect(chat().model).toBeUndefined()
  expect(chat().thinking).toBeUndefined()
  expect(chat().entries.slice(oldEntries)).toEqual([expect.objectContaining({ type: 'extension.note', text: NOTE })])
  const saved = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  expect(saved.models.chat).toEqual([expect.objectContaining({ engine: 'claude-code', model: 'fake-small' })])
  expect(saved.memory).toBeUndefined()

  // The next message runs on Claude Code.
  after.handle({ type: 'engine.setEnabled', engine: 'claude-code', enabled: true })
  await after.core.refreshEngines()
  after.handle({ type: 'chat.send', chatId, text: 'hello' })
  await until(() => chat().entries.some((e) => e.type === 'turn.completed'))
  expect(chat().entries.find((e) => e.type === 'turn.completed')).not.toHaveProperty('error')
  await after.core.close(true)
  cores.splice(cores.indexOf(after.core), 1)

  // Opening again adds no second note.
  const again = open(garage, [fakeAs('claude-code')])
  const notes = again.core.chats().find((c) => c.id === chatId)!.entries.filter((e) => e.type === 'extension.note' && e.text === NOTE)
  expect(notes).toHaveLength(1)
})

it('leaves pi alone while it is registered, and when Claude Code is not', () => {
  const settings = { models: { chat: [{ engine: 'pi', model: 'm' }], workers: [] }, memory: { engine: 'pi' } }
  expect(retireSettings(settings, new Set(['pi', 'claude-code']))).toBe(false)
  expect(retireSettings(settings, new Set(['codex']))).toBe(false)
  expect(settings.models.chat).toHaveLength(1)
  expect(retireSettings(settings, new Set(['claude-code']))).toBe(true)
  expect(settings).toEqual({ models: { chat: [], workers: [] } })
})
