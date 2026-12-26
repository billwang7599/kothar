import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClientMessage } from './shared.ts'

// The disk fills up once a subagent's folder is made, as its copy of its lead's memory is written.
const disk = vi.hoisted(() => ({ full: false }))
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>()
  const writeFileSync = ((file, ...rest) => {
    if (disk.full && String(file).endsWith('parent-view.md')) {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' })
    }
    return fs.writeFileSync(file, ...rest)
  }) as typeof fs.writeFileSync
  return { ...fs, default: { ...fs, writeFileSync }, writeFileSync }
})
const { createFakeAdapter } = await import('./adapters/fake.ts')
const { sandboxingMachine } = await import('./adapters/test-machine.ts')
const { openCore } = await import('./core.ts')
const { PARENT_VIEW_FILE } = await import('./instruction-parts.ts')
const { until } = await import('./test-wait.ts')

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  disk.full = false
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

it('leaves no empty subagent when the disk fills up as it is made', async () => {
  expect(PARENT_VIEW_FILE).toBe('parent-view.md')
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-full-disk-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
  }
  const adapter = createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
  cleanups.push(() => core.close(true))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'App' })
  const space = () => core.chats().find((c) => c.name === 'App')!
  handle({ type: 'chat.send', chatId: space().id, text: 'Hi' })
  await until(() => space().status === 'idle' && space().entries.length > 1)
  const before = readdirSync(join(garage, 'chats'))

  disk.full = true
  expect(() => host!.createChat({ parentId: space().id, task: 'Count the files' })).toThrow('ENOSPC')
  expect(core.chats().filter((c) => c.parentId === space().id)).toEqual([])
  expect(readdirSync(join(garage, 'chats'))).toEqual(before)
})
