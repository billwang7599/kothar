import type { ChatDetail, ExtensionContext, ExtensionValues, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { createMemoryExtension } from './index.ts'
import { statusLineOf } from './summaries-service.ts'
import { ROLLING_FILE } from './rolling.ts'
import { SUMMARIES_FILE } from './tree.ts'

const at = (id: number) => `2026-11-29T00:00:${String(id).padStart(2, '0')}.000Z`
const messagesOf = (count: number): MemoryMessage[] =>
  Array.from({ length: count }, (_, id) => ({ id, at: at(id), kind: id % 2 ? 'talk' : 'user', text: `message ${id} `.padEnd(400, '.') }))
const chat = { id: 'c1', name: 'Space', engine: 'fake', status: 'idle' } as unknown as ChatDetail

// A host with one chat, files kept in memory, and every refresh recorded.
function hostWith(messages: MemoryMessage[], values: ExtensionValues = {}) {
  const files = new Map<string, string>()
  const refreshed: (string | undefined)[] = []
  const storage = {
    read: (name: string) => files.get(name),
    write: (name: string, text: string) => void files.set(name, text),
    append: (name: string, text: string) => void files.set(name, (files.get(name) ?? '') + text),
    remove: (name: string) => void files.delete(name),
  }
  const host = {
    messages: () => messages,
    chats: () => [chat],
    read: () => [{ at: at(messages.length - 1) }],
    chatStorage: () => storage,
    complete: async () => 'A summary',
    now: () => new Date(),
    error: () => {},
    refresh: (chatId?: string) => void refreshed.push(chatId),
  }
  const context = { host, values } as unknown as ExtensionContext
  return { files, refreshed, context }
}

describe('Memory’s line in the General tab', () => {
  it('names the mode and how many messages are summarized', () => {
    expect(statusLineOf('rolling', 32, 40).text).toBe('Rolling summary · 32 older messages summarized')
    expect(statusLineOf('rolling', 1, 40).text).toBe('Rolling summary · 1 older message summarized')
    expect(statusLineOf('rolling', 0, 3).text).toBe('Rolling summary · nothing summarized yet')
    expect(statusLineOf('tree', 12, 40).text).toBe('Summary tree · 12 of 40 messages summarized')
    expect(statusLineOf('tree', 0, 40).text).toBe('Summary tree · nothing summarized yet')
    expect(statusLineOf('tree', 3, 40).hint).toContain('zoom')
  })

  it('reads a rolling summary’s reach from the chat’s file', () => {
    const messages = messagesOf(40)
    const { files, context } = hostWith(messages, { mode: 'rolling' })
    files.set(ROLLING_FILE, JSON.stringify({ upTo: 32, at: at(31), text: 'Earlier' }))
    expect(createMemoryExtension().statusLine!(chat, context)?.text).toBe('Rolling summary · 32 older messages summarized')
  })

  it('counts a tree’s message summaries that still match their messages', () => {
    const messages = messagesOf(10)
    const { files, context } = hostWith(messages, { mode: 'tree' })
    const lines = [
      { id: 0, n: 1, text: 'first', at: at(0) },
      { id: 1, n: 1, text: 'second', at: at(1) },
      { id: 2, n: 1, text: 'stale', at: 'long ago' },
      { id: 0, n: 2, text: 'both', at: at(1) },
    ]
    files.set(SUMMARIES_FILE, lines.map((line) => JSON.stringify(line) + '\n').join(''))
    expect(createMemoryExtension().statusLine!(chat, context)?.text).toBe('Summary tree · 2 of 10 messages summarized')
  })

  it('keeps its count up to date as messages and summaries arrive, the same as counting the whole chat', async () => {
    const messages = messagesOf(6)
    const { files, context } = hostWith(messages, { mode: 'tree' })
    // The summaries model: a short summary for every item it's sent.
    const complete = async ({ prompt }: { prompt: string }) =>
      JSON.stringify({ summaries: [...prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => ({ key, text: `summary ${key}` })) })
    Object.assign(context.host, { complete })
    const memory = createMemoryExtension({ debounceMs: 0, minChars: 0 })
    const line = () => memory.statusLine!(chat, context)?.text
    // The whole walk, from the file: one-message summaries that match their message's time.
    const walk = () => {
      const lines = (files.get(SUMMARIES_FILE) ?? '').split('\n').filter(Boolean).map((l) => JSON.parse(l))
      const matched = new Set(lines.filter((l) => l.n === 1 && messages[l.id]?.at === l.at).map((l) => l.id))
      return statusLineOf('tree', matched.size, messages.length).text
    }
    files.set(SUMMARIES_FILE, JSON.stringify({ id: 0, n: 1, text: 's0', at: at(0) }) + '\n')
    expect(line()).toBe(walk())
    expect(line()).toBe('Summary tree · 1 of 6 messages summarized')
    // New messages: counted without the summaries changing.
    messages.push(...messagesOf(9).slice(6))
    expect(line()).toBe(walk())
    expect(line()).toBe('Summary tree · 1 of 9 messages summarized')
    // The compactor writes summaries: the count starts over and matches.
    await memory.onStart!(context)
    await memory.whenIdle()
    await memory.onStop!(context)
    expect(line()).toBe(walk())
    expect(line()).toBe('Summary tree · 9 of 9 messages summarized')
    // Messages removed: the summaries past them go, and the count follows.
    messages.splice(5)
    await memory.onMessagesRemoved!({ chat, firstMessage: 5 } as never, context)
    expect(line()).toBe(walk())
    expect(line()).toBe('Summary tree · 5 of 5 messages summarized')
  })

  it('draws the line again when a summary is written', async () => {
    const memory = createMemoryExtension({ debounceMs: 0, minChars: 0 })
    const { files, refreshed, context } = hostWith(messagesOf(300), { mode: 'rolling' })
    await memory.onStart!(context)
    await memory.whenIdle()
    expect(files.get(ROLLING_FILE)).toBeDefined()
    expect(refreshed).toContain('c1')
    await memory.onStop!(context)
  })

  it('draws every chat’s line again when the mode changes', async () => {
    const memory = createMemoryExtension()
    const { refreshed, context } = hostWith(messagesOf(4), { mode: 'tree' })
    await memory.onSettingsChanged!({ key: 'mode', value: 'tree', previous: 'rolling' }, context)
    expect(refreshed).toEqual([undefined])
  })
})
