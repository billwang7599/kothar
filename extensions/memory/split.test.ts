import { describe, expect, it } from 'vitest'
import type { MemoryMessage, MessageKind } from '@kothar/extension-api'
import {
  FROZEN_FILE,
  INSTRUCTIONS_CHARS,
  memoryView,
  openSummaries,
  RECENT_MAX_CHARS,
  REBUILD_COST,
  splitView,
  STABLE_TAIL_CHARS,
  TAIL_MAX_CHARS,
  VIEW_MAX_CHARS,
  type SplitView,
} from './tree.ts'

// The split view (tree.ts splitView): a stable part that stays byte for byte the same from message to message, so
// engines re-read it from their cache, and the messages since, rebuilt only when that's cheaper than sending them.

const memoryStorage = () => {
  const files = new Map<string, string>()
  return { files, read: (name: string) => files.get(name), write: (name: string, text: string) => void files.set(name, text) }
}
const noSummaries = () => openSummaries({ read: () => '', append: () => {} })

function chatOf(turns: number, replyChars = 300): MemoryMessage[] {
  const messages: MemoryMessage[] = []
  const add = (kind: MessageKind, text: string) =>
    messages.push({ id: messages.length, kind, at: new Date(Date.UTC(2026, 11, 1, 9, 0, messages.length)).toISOString(), text })
  for (let t = 0; t < turns; t++) {
    add('user', `Step ${t}: check module ${t % 7}.`)
    add('tool', `Bash {"command":"npm test"}`)
    add('echo', `TOOL-OUTPUT ${t}`)
    add('talk', `Step ${t} done. `.padEnd(replyChars, '.'))
  }
  return messages
}

const split = (view: SplitView | string) => {
  if (typeof view === 'string') throw new Error('expected a split view')
  return view
}

describe('split view', () => {
  it('sends a short chat whole as its recent part, with nothing stable yet', () => {
    const messages = chatOf(3)
    const view = split(splitView(messages, noSummaries(), memoryStorage(), { zoom: true }))
    expect(view.stable).toBe('')
    expect(view.recent).toContain('<message id="0" kind="user">')
    expect(view.recent).toContain('<message id="11" kind="talk">')
    expect(view.recent).not.toContain('TOOL-OUTPUT')
  })

  it('keeps the stable part byte for byte while messages come in, and rebuilds it rarely', () => {
    const all = chatOf(200)
    const storage = memoryStorage()
    const summaries = noSummaries()
    let rebuilds = 0
    let previous: string | undefined
    for (let t = 1; t <= 200; t++) {
      const view = split(splitView(all.slice(0, t * 4), summaries, storage, { zoom: true }))
      if (previous !== undefined && view.stable !== previous) {
        rebuilds++
        // A rebuild starts the recent part over.
        expect(view.recent).toBe('')
      }
      previous = view.stable
      expect(view.recent.length).toBeLessThanOrEqual(RECENT_MAX_CHARS)
      // Both parts together are never longer than one whole view.
      expect(view.stable.length + view.recent.length).toBeLessThanOrEqual(TAIL_MAX_CHARS + VIEW_MAX_CHARS)
      expect(view.stable + view.recent).not.toContain('TOOL-OUTPUT')
    }
    // About 330 chars a message: a rebuild every few dozen messages, not every message.
    expect(rebuilds).toBeGreaterThan(0)
    expect(rebuilds).toBeLessThan(200 / 8)
  })

  it('rebuilds once what the recent parts cost passes what a rebuild costs', () => {
    const all = chatOf(400, 60)
    const storage = memoryStorage()
    const summaries = noSummaries()
    let t = 1
    let first: string | undefined
    for (; t <= 400; t++) {
      const view = split(splitView(all.slice(0, t * 4), summaries, storage, { zoom: true }))
      if (view.stable) {
        first = view.stable
        break
      }
    }
    // Each turn's recent part is the whole chat so far, so the first rebuild comes once their sum passes the cost of
    // sending the instructions (and an empty stable part) again.
    expect(first).toBeDefined()
    const sent = (turns: number) => {
      let sum = 0
      for (let u = 1; u <= turns; u++) sum += split(splitView(all.slice(0, u * 4), summaries, memoryStorage(), { zoom: true })).recent.length
      return sum
    }
    expect(sent(t - 1)).toBeLessThan(REBUILD_COST * INSTRUCTIONS_CHARS)
  })

  it('rebuilds the stable part the moment it no longer matches the chat, and saves it', () => {
    const all = chatOf(120)
    const storage = memoryStorage()
    const summaries = noSummaries()
    for (let t = 1; t <= 120; t++) splitView(all.slice(0, t * 4), summaries, storage, { zoom: true })
    const saved = JSON.parse(storage.files.get(FROZEN_FILE)!)
    expect(saved.zoom).toBe(true)
    expect(split(splitView(all, summaries, storage, { zoom: true })).stable).toBe(saved.text)
    // Messages were deleted: the ids after them moved, so the saved part names another message's time.
    const edited = all.filter((m) => m.id !== 2).map((m, id) => ({ ...m, id }))
    const after = split(splitView(edited, summaries, storage, { zoom: true }))
    expect(after.stable).not.toBe(saved.text)
    expect(after.recent).toBe('')
    // The other zoom setting makes its own.
    const noZoom = split(splitView(edited, summaries, storage, { zoom: false }))
    expect(noZoom.stable).not.toContain('zoom(')
  })

  it('makes the stable part from the same lines as the whole view, keeping room for the recent part', () => {
    const all = chatOf(150)
    const storage = memoryStorage()
    const summaries = noSummaries()
    storage.write(FROZEN_FILE, '{}')
    const view = split(splitView(all, summaries, storage, { zoom: true }))
    expect(view.stable).toBe(memoryView(all, summaries, { zoom: true, tailMaxChars: STABLE_TAIL_CHARS }))
  })
})
