// Learned's background pass and Debug mode (debug-notice.ts): a failed check that will be tried again, and giving up on
// a batch (the pass goes on with new messages by itself), are both reported as retrying, so they show only in Debug
// mode and never as a red toast otherwise. A scripted model only; no real model is called.
import type { ExtensionStorage, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { extractInstructions } from './learned-prompts.ts'
import { GAVE_UP, openLearnedQueue } from './learned-queue.ts'

const at = '2026-12-16T00:00:00.000Z'

const memoryStorage = (): ExtensionStorage => {
  const files = new Map<string, string>()
  return {
    dir: '/nowhere',
    read: (name) => files.get(name),
    write: (name, text) => void files.set(name, text),
    append: (name, text) => void files.set(name, (files.get(name) ?? '') + text),
    remove: (name) => void files.delete(name),
    list: () => [],
  }
}

describe('Learned background pass failures', () => {
  it('reports retries and the give-up as retrying: Debug mode only', async () => {
    const messages: MemoryMessage[] = [
      { id: 0, at, kind: 'user', text: 'Always use tabs' },
      { id: 1, at, kind: 'talk', text: 'Noted' },
    ]
    const storage = memoryStorage()
    const reports: [string, boolean][] = []
    const queue = openLearnedQueue({
      chat: () => ({ messages, storage, notices: true }),
      complete: async () => 'not json',
      changed() {},
      noticeInstructions: () => extractInstructions(),
      onFailure: (message, retrying) => void reports.push([message, retrying]),
      debounceMs: 0,
      retryBaseMs: 0,
    })
    queue.touch('c1')
    await queue.whenIdle()
    // The queue reports the first failure once, as retrying; the last try's give-up is reported on its own, also retrying.
    expect(reports.length).toBeGreaterThanOrEqual(2)
    expect(reports[0]).toEqual([expect.stringContaining("the reply wasn't JSON"), true])
    expect(reports.at(-1)).toEqual([GAVE_UP, true])
    expect(reports.every(([, retrying]) => retrying)).toBe(true)
  })

  it('words the give-up for the user: no try count, no model reply', async () => {
    const messages: MemoryMessage[] = [{ id: 0, at, kind: 'user', text: 'Always use tabs' }]
    const storage = memoryStorage()
    const reports: string[] = []
    const queue = openLearnedQueue({
      chat: () => ({ messages, storage, notices: true }),
      complete: async () => '{"rules": "not a list"}',
      changed() {},
      noticeInstructions: () => extractInstructions(),
      onFailure: (message) => void (message === GAVE_UP && reports.push(message)),
      debounceMs: 0,
      retryBaseMs: 0,
    })
    queue.touch('c1')
    await queue.whenIdle()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatch(/skipped/)
    expect(reports[0]).not.toMatch(/tries|reply|JSON|list/i)
  })
})
