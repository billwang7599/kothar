import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost, ExtensionStatusLine } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { usesOf } from './extension-uses.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-status-line-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function start(statusLine: Extension['statusLine']) {
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test extension',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
    statusLine,
  }
  const garage = tempDir()
  const core = openCore({
    garage,
    adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
    extensions: [extension],
  })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().findLast((c) => c.name === 'Space')!.id
  const lines = () => {
    handle({ type: 'context.get', chatId })
    const found = replies.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return found?.type === 'chat.extensions' ? found.statusLines : undefined
  }
  const broadcastLines = () => {
    const found = messages.findLast((m) => m.type === 'chat.extensions' && m.chatId === chatId)
    return found?.type === 'chat.extensions' ? found.statusLines : undefined
  }
  const errors = () => messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
  return { core, handle, chatId, lines, broadcastLines, errors, host: () => host! }
}

describe('extension status lines', () => {
  it('are sent with the chat’s extensions, under the extension’s id', () => {
    const { lines } = start(() => ({ text: 'Rolling summary · 3 older messages summarized', tone: 'muted', hint: 'How it works' }))
    expect(lines()).toEqual([{ extension: 'test', text: 'Rolling summary · 3 older messages summarized', tone: 'muted', hint: 'How it works' }])
  })

  it('leave nothing for an empty or missing line', () => {
    expect(start(() => undefined).lines()).toBeUndefined()
    expect(start(() => ({ text: '  ' })).lines()).toBeUndefined()
  })

  it('leave nothing and report the error when statusLine throws', () => {
    const { lines, errors } = start(() => {
      throw new Error('broken')
    })
    expect(lines()).toBeUndefined()
    expect(errors()).toContain('Test extension: broken')
  })

  it('are asked again on host.refresh', () => {
    let line: ExtensionStatusLine = { text: 'First' }
    const { lines, host, chatId, broadcastLines } = start(() => line)
    expect(lines()?.[0]?.text).toBe('First')
    line = { text: 'Second' }
    host().refresh(chatId)
    expect(broadcastLines()?.[0]?.text).toBe('Second')
  })

  it('reach the windows only when the chat’s extensions changed', () => {
    let line: ExtensionStatusLine = { text: 'First' }
    const { core, host, chatId } = start(() => line)
    const sent: CoreMessage[] = []
    core.onMessage((m) => m.type === 'chat.extensions' && m.chatId === chatId && sent.push(m))
    host().refresh(chatId)
    const first = sent.length
    host().refresh(chatId)
    host().refresh(chatId)
    expect(sent).toHaveLength(first)
    line = { text: 'Second' }
    host().refresh(chatId)
    expect(sent).toHaveLength(first + 1)
    host().refresh(chatId)
    expect(sent).toHaveLength(first + 1)
  })

  it('go when the extension is turned off', () => {
    const { lines, handle, broadcastLines } = start(() => ({ text: 'On' }))
    expect(lines()).toHaveLength(1)
    handle({ type: 'extension.setEnabled', extensionId: 'test', enabled: false })
    expect(broadcastLines()).toBeUndefined()
  })

  it('count as the commands use in a manifest', () => {
    expect(usesOf({ id: 'x', name: 'X', description: '', enabledByDefault: false, statusLine: () => undefined })).toEqual(['commands'])
  })
})
