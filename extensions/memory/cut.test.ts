// Every place Memory cuts text, with an emoji (two units in a string) across the cut: no half of one is left.
import type { CompletionRequest, MemoryMessage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { openCompactor } from './compactor.ts'
import { cutAt, endOf, headOf } from './cut.ts'
import { extractPrompt } from './learned-queue.ts'
import { rollingView } from './rolling.ts'
import { snippetOf } from './search.ts'
import { clip, fullMessage, MESSAGE_MAX_CHARS, openSummaries, TOOL_ENTRY_MAX_CHARS, zoom, ZOOM_PAGE_CHARS } from './tree.ts'

const at = '2026-12-26T00:00:00.000Z'
const message = (id: number, kind: MemoryMessage['kind'], text: string): MemoryMessage => ({ id, kind, text, at })
// Emoji from the first unit and from the second, so wherever a cut falls, one of these has it mid-emoji.
const texts = (chars: number) => ['', 'a'].map((start) => start + '😀'.repeat(chars))
const storage = () => {
  let saved = ''
  return { read: () => saved, append: (text: string) => void (saved += text), write: (text: string) => void (saved = text) }
}

describe('cutting text', () => {
  it('cuts before a character it would split, and elsewhere where it was asked to', () => {
    expect(headOf('a😀b', 1)).toBe('a')
    expect(headOf('a😀b', 2)).toBe('a')
    expect(headOf('a😀b', 3)).toBe('a😀')
    expect(headOf('short', 10)).toBe('short')
    expect(endOf('a😀b', 1)).toBe('b')
    expect(endOf('a😀b', 2)).toBe('😀b')
    expect(endOf('short', 10)).toBe('short')
    expect(cutAt('日本語', 2)).toBe(2)
  })

  it.each(texts(20_000))('leaves no half character in what agents and the summary model get', (text) => {
    const messages = [message(0, 'user', text), message(1, 'tool', text), message(2, 'talk', text)]
    const summaries = openSummaries(storage())
    const cuts = [
      ...[9, 10, 300].map((max) => clip(text, max)),
      fullMessage(messages[0]!, true),
      extractPrompt([], [], messages),
      rollingView(messages, undefined, true),
      snippetOf(text, 5_000),
      snippetOf(text, 5_001),
      zoom(messages, summaries, 0, 1),
      zoom(messages, summaries, 2, 1, 0, ZOOM_PAGE_CHARS, true),
    ]
    expect(text.length).toBeGreaterThan(Math.max(MESSAGE_MAX_CHARS, TOOL_ENTRY_MAX_CHARS, ZOOM_PAGE_CHARS))
    for (const cut of cuts) expect(cut.isWellFormed()).toBe(true)
  })

  it.each(texts(8_000))('asks for summaries with none either', async (text) => {
    const messages = [message(0, 'user', text), message(1, 'talk', text)]
    const summaries = openSummaries(storage())
    const prompts: string[] = []
    const complete = async (request: CompletionRequest) => {
      prompts.push(request.prompt)
      return JSON.stringify({ summaries: [...request.prompt.matchAll(/<item key="([^"]+)"/g)].map(([, key]) => ({ key, text: 'done' })) })
    }
    const compactor = openCompactor({ chat: () => ({ messages, summaries }), complete, debounceMs: 0, minChars: 0 })
    compactor.touch('chat')
    await compactor.whenIdle()
    compactor.close()
    expect(prompts[0]).toContain('chars cut')
    for (const prompt of prompts) expect(prompt.isWellFormed()).toBe(true)
  })

  it.each([1, 2, 3, 7])('zooming on, %i characters at a time, gives the whole message once', (limit) => {
    const text = 'a😀😀b日本😀'
    const messages = [message(0, 'user', text)]
    let read = ''
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const page = zoom(messages, openSummaries(storage()), 0, 1, offset, limit)
      const [, body] = page.split('\n\n')
      expect(page.isWellFormed()).toBe(true)
      read += body
      const next = /offset=(\d+)/.exec(page)?.[1]
      offset = next === undefined ? undefined : Number(next)
    }
    expect(read).toBe(text)
  })
})
