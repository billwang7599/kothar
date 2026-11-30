import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Extension, ExtensionFileSpot } from '@kothar/extension-api'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { CoreMessage, Machine } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-file-opener-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function start(options: { takes?: (file: ExtensionFileSpot) => boolean | Promise<boolean>; shown?: boolean; placement?: 'popup' | 'tab' } = {}) {
  const garage = tempDir()
  const folder = tempDir()
  mkdirSync(join(folder, 'src'))
  writeFileSync(join(folder, 'src', 'a.ts'), 'one\ntwo\n')
  const ran: string[][] = []
  const machine: Machine = { ...sandboxingMachine, run: async (command, args) => (ran.push([command, ...args]), { code: 0, stdout: '', stderr: '' }) }
  const asked: ExtensionFileSpot[] = []
  let renders = 0
  const viewer: Extension = {
    id: 'viewer',
    name: 'Viewer',
    description: '',
    enabledByDefault: true,
    panels: [{ id: 'big', title: 'Big', placement: options.placement ?? 'popup', render: () => (renders++, { type: 'text', text: 'hi' }) }],
    fileOpener: {
      label: 'Open in Viewer',
      panel: 'big',
      shown: () => options.shown ?? true,
      open: (file) => (asked.push(file), options.takes ? options.takes(file) : true),
    },
  }
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine, extensions: [viewer] })
  cleanups.push(() => core.close(true))
  const replies: CoreMessage[] = []
  const handle = (m: Parameters<typeof core.handle>[0]) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space', folders: [folder] })
  const chatId = core.chats().find((c) => c.name === 'Space')!.id
  const listed = () => {
    handle({ type: 'context.get', chatId })
    const found = replies.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return found?.type === 'chat.extensions' ? found.fileOpener : undefined
  }
  const settle = () => new Promise((r) => setTimeout(r, 20))
  return { folder, ran, asked, replies, handle, chatId, listed, settle, renders: () => renders }
}

describe('file openers', () => {
  it('tells the UI which extension opens the chat’s links, only for a popup it offers there', () => {
    expect(start().listed()).toEqual({ extension: 'viewer', panel: 'big', label: 'Open in Viewer' })
    expect(start({ shown: false }).listed()).toBeUndefined()
    expect(start({ placement: 'tab' }).listed()).toBeUndefined()
  })

  it('a viewer click asks the opener with the file and line, and replies file.shown', async () => {
    const t = start()
    const path = join(t.folder, 'src', 'a.ts')
    t.handle({ type: 'file.open', chatId: t.chatId, path, line: 2, col: 0, in: 'viewer' })
    await t.settle()
    expect(t.asked).toEqual([{ path, line: 2 }])
    expect(t.replies.filter((r) => r.type === 'file.shown')).toEqual([{ type: 'file.shown', chatId: t.chatId, extension: 'viewer', panel: 'big' }])
    expect(t.ran).toEqual([])
  })

  it('redraws the popup when it’s already open', async () => {
    const t = start()
    t.handle({ type: 'extension.panel.get', chatId: t.chatId, extension: 'viewer', panel: 'big' })
    await t.settle()
    const before = t.renders()
    t.handle({ type: 'file.open', chatId: t.chatId, path: join(t.folder, 'src', 'a.ts'), in: 'viewer' })
    await t.settle()
    expect(t.renders()).toBe(before + 1)
  })

  it('falls back to the editor when the opener declines or throws, and the opener never sees a path outside the chat', async () => {
    for (const takes of [() => false, () => Promise.reject(new Error('boom'))]) {
      const t = start({ takes })
      t.handle({ type: 'file.open', chatId: t.chatId, path: join(t.folder, 'src', 'a.ts'), in: 'viewer' })
      await t.settle()
      expect(t.replies.some((r) => r.type === 'file.shown')).toBe(false)
      expect(t.ran).toHaveLength(1)
    }
    const t = start()
    t.handle({ type: 'file.open', chatId: t.chatId, path: '/etc/hosts', in: 'viewer' })
    await t.settle()
    expect(t.asked).toEqual([])
    expect(t.replies.filter((r) => r.type === 'error')).toEqual([{ type: 'error', message: "/etc/hosts isn't in this chat's folders, checkouts or work folder" }])
  })
})
