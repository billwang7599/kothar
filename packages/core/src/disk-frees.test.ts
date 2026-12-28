// The disk fills up while Kothar runs, and is freed again: what was said and made meanwhile lands by itself, before a
// crash could lose it.
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClientMessage, CoreMessage } from './shared.ts'

const disk = vi.hoisted(() => ({ full: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const full = <A extends unknown[], R>(write: (...args: A) => R) => (...args: A) => {
    if (disk.full) throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    return write(...args)
  }
  const changed = { writeFileSync: full(fs.writeFileSync), writeSync: full(fs.writeSync as (...args: unknown[]) => number) }
  return { ...fs, default: { ...fs, ...changed }, ...changed }
})
const { createFakeAdapter } = await import('./adapters/fake.ts')
const { sandboxingMachine } = await import('./adapters/test-machine.ts')
const { RETRY_SAVES_MS } = await import('./chat-saves.ts')
const { openCore } = await import('./core.ts')
const { until } = await import('./test-wait.ts')

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  disk.full = false
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

it('saves a message, its reply and a space made while the disk was full, once it has room', async () => {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-disk-frees-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const adapter = createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)
  // One with an upgrade for each space (Memory has one): a new space's folder gets a note that it's done there.
  const upgrading: Extension = {
    id: 'upgrading',
    name: 'Upgrading',
    description: '',
    enabledByDefault: true,
    upgrades: [{ version: 1, title: 'Sort it', done: 'Sorted', per: 'space', run: () => {} }],
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [upgrading] })
  const messages: CoreMessage[] = []
  core.onMessage((message) => messages.push(message))
  cleanups.push(() => core.close(true))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Other' })
  const space = (name: string) => core.chats().find((c) => c.name === name)!
  const fileOf = (name: string, file: string) => join(garage, 'chats', space(name).id, file)

  // Timers move only when the test says, so the retry comes after the disk has room.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const replied = () => space('Other').status === 'idle' && space('Other').entries.some((e) => e.type === 'turn.completed')
  disk.full = true
  handle({ type: 'chat.send', chatId: space('Other').id, text: 'Remember this' })
  while (!replied()) {
    vi.advanceTimersByTime(1)
    await new Promise((resolve) => setImmediate(resolve))
  }
  handle({ type: 'chat.create', name: 'Made while full' })
  expect(messages.some((m) => m.type === 'chat.added' && m.chat.name === 'Made while full')).toBe(true)
  expect(existsSync(fileOf('Made while full', 'chat.json'))).toBe(false)

  disk.full = false
  vi.advanceTimersByTime(RETRY_SAVES_MS)
  vi.useRealTimers()
  await until(() => existsSync(fileOf('Made while full', 'chat.json')))
  // What a crash now would leave.
  const log = readFileSync(fileOf('Other', 'log.jsonl'), 'utf8')
  expect(log).toContain('Remember this')
  expect(log).toContain('Done')
})
