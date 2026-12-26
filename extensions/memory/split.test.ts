import { describe, expect, it } from 'vitest'
import type { MemoryMessage, MessageKind } from '@kothar/extension-api'
import {
  FROZEN_FILE,
  FULL_MESSAGES,
  FULL_MESSAGES_MAX,
  fullCount,
  INSTRUCTIONS_CHARS,
  MESSAGE_MAX_CHARS,
  memoryView,
  nextFull,
  openSummaries,
  RECENT_MAX_CHARS,
  REBUILD_COST,
  splitView,
  STABLE_TAIL_CHARS,
  tailOf,
  TAIL_MAX_CHARS,
  VIEW_MAX_CHARS,
  type SplitView,
} from './tree.ts'
import { pendingOf } from './compactor.ts'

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
    const view = split(splitView(messages, noSummaries(), memoryStorage()))
    expect(view.stable).toBe('')
    expect(view.recent).toContain('<message id="0" kind="user">')
    expect(view.recent).toContain('<message id="11" kind="talk">')
    expect(view.recent).not.toContain('TOOL-OUTPUT')
  })

  it('saves the rebuilt part without waiting for the disk, and builds the same again if that save is lost', () => {
    const messages = chatOf(60)
    const writes: { name: string; options?: { later?: boolean } }[] = []
    // Every save lost, as in a crash before it's in place.
    const lost = { read: () => undefined, write: (name: string, _text: string, options?: { later?: boolean }) => void writes.push({ name, ...(options && { options }) }) }
    const view = split(splitView(messages, noSummaries(), lost))
    expect(view.stable).not.toBe('')
    expect(writes).toEqual([{ name: FROZEN_FILE, options: { later: true } }])
    expect(split(splitView(messages, noSummaries(), lost))).toEqual(view)
  })

  it('keeps the stable part byte for byte while messages come in, and rebuilds it rarely', () => {
    const all = chatOf(200)
    const storage = memoryStorage()
    const summaries = noSummaries()
    let rebuilds = 0
    let previous: string | undefined
    for (let t = 1; t <= 200; t++) {
      const view = split(splitView(all.slice(0, t * 4), summaries, storage))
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
      const view = split(splitView(all.slice(0, t * 4), summaries, storage))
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
      for (let u = 1; u <= turns; u++) sum += split(splitView(all.slice(0, u * 4), summaries, memoryStorage())).recent.length
      return sum
    }
    expect(sent(t - 1)).toBeLessThan(REBUILD_COST * INSTRUCTIONS_CHARS)
  })

  it('rebuilds the stable part the moment it no longer matches the chat, and saves it', () => {
    const all = chatOf(120)
    const storage = memoryStorage()
    const summaries = noSummaries()
    for (let t = 1; t <= 120; t++) splitView(all.slice(0, t * 4), summaries, storage)
    const saved = JSON.parse(storage.files.get(FROZEN_FILE)!)
    expect(saved.zoom).toBe(true)
    expect(split(splitView(all, summaries, storage)).stable).toBe(saved.text)
    // Messages were deleted: the ids after them moved, so the saved part names another message's time.
    const edited = all.filter((m) => m.id !== 2).map((m, id) => ({ ...m, id }))
    const after = split(splitView(edited, summaries, storage))
    expect(after.stable).not.toBe(saved.text)
    expect(after.recent).toBe('')
  })

  it('keeps reading stable parts saved by older Kothar, with or without zoom: one made without zoom is rebuilt', () => {
    const all = chatOf(120)
    const summaries = noSummaries()
    const made = memoryStorage()
    for (let t = 1; t <= 120; t++) splitView(all.slice(0, t * 4), summaries, made)
    const saved = JSON.parse(made.files.get(FROZEN_FILE)!)
    const old = (frozen: object) => {
      const storage = memoryStorage()
      storage.write(FROZEN_FILE, JSON.stringify(frozen) + '\n')
      return split(splitView(all, summaries, storage))
    }
    // zoom: true (every view in use) or no zoom at all: reused byte for byte, so the prompt cache holds.
    expect(old({ ...saved, zoom: true }).stable).toBe(saved.text)
    const noField = { ...saved }
    delete noField.zoom
    expect(old(noField).stable).toBe(saved.text)
    // zoom: false had no "zoom" notes, so it doesn't match what's sent now: rebuilt, as it always was.
    const stale = old({ ...saved, zoom: false, text: 'made without zoom' })
    expect(stale.recent).toBe('')
    expect(stale.stable).toBe(memoryView(all, summaries, { full: FULL_MESSAGES, tailMaxChars: STABLE_TAIL_CHARS }))
    // Damaged files load as nothing saved, never an error.
    for (const text of ['{}', 'not json', '{"upTo":"x","text":1}']) {
      const storage = memoryStorage()
      storage.write(FROZEN_FILE, text)
      expect(() => splitView(all, summaries, storage)).not.toThrow()
    }
  })

  it('makes the stable part from the same lines as the whole view, keeping room for the recent part', () => {
    const all = chatOf(150)
    const storage = memoryStorage()
    const summaries = noSummaries()
    storage.write(FROZEN_FILE, '{}')
    const view = split(splitView(all, summaries, storage))
    expect(view.stable).toBe(memoryView(all, summaries, { full: FULL_MESSAGES, tailMaxChars: STABLE_TAIL_CHARS }))
  })

})

// Messages in full: the latest `full` messages go word for word in every session, older ones as lines.
const fullIdsOf = (text: string) => [...text.matchAll(/<message id="(\d+)"/g)].map((match) => Number(match[1]))
const conversationIds = (messages: MemoryMessage[]) => messages.filter((m) => m.kind !== 'tool' && m.kind !== 'echo').map((m) => m.id)

describe('messages in full', () => {
  it('keeps the latest `full` conversation messages, never tool calls, with the asked message and its reply', () => {
    const messages = chatOf(40)
    const { full, capped } = tailOf(messages, { full: 5 })
    expect([...full.keys()].sort((a, b) => a - b)).toEqual(conversationIds(messages).slice(-5))
    expect(capped).toBe(false)
    // Fewer than the asked message and its reply: both still go.
    expect(tailOf(messages, { full: 1 }).full.size).toBe(2)
  })

  it('stops at the chars cap, and says it cut the number', () => {
    const messages = chatOf(60, 10_000)
    const { full, capped } = tailOf(messages, { full: FULL_MESSAGES_MAX, tailMaxChars: STABLE_TAIL_CHARS })
    expect(capped).toBe(true)
    expect(full.size).toBeLessThan(FULL_MESSAGES_MAX)
    expect([...full.values()].reduce((sum, text) => sum + text.length, 0)).toBeLessThanOrEqual(STABLE_TAIL_CHARS)
    // A chat with fewer messages than the number isn't capped: they all fit.
    expect(tailOf(chatOf(3), { full: FULL_MESSAGES_MAX }).capped).toBe(false)
  })

  it('takes a whole number in range, else nothing', () => {
    expect(fullCount(12.4)).toBe(12)
    expect(fullCount(0)).toBe(2)
    expect(fullCount(1e9)).toBe(FULL_MESSAGES_MAX)
    expect(fullCount('8')).toBeUndefined()
    expect(fullCount(Number.NaN)).toBeUndefined()
  })

  it('rebuilds the stable part with the latest `full` in full, and every session gets at least that many', () => {
    const all = chatOf(150)
    const summaries = noSummaries()
    for (const full of [3, 12]) {
      const storage = memoryStorage()
      for (let t = 40; t <= 150; t++) {
        const messages = all.slice(0, t * 4)
        const view = split(splitView(messages, summaries, storage, { full }))
        const ids = fullIdsOf(view.stable + view.recent)
        expect(ids.slice(-full)).toEqual(conversationIds(messages).slice(-full))
        if (!view.recent) expect(ids).toHaveLength(full)
      }
    }
  })

  it('a new number rebuilds at the next message; one saved before the setting is kept', () => {
    const all = chatOf(150)
    const summaries = noSummaries()
    const storage = memoryStorage()
    for (let t = 100; t <= 140; t++) splitView(all.slice(0, t * 4), summaries, storage, { full: 4 })
    const messages = all.slice(0, 141 * 4)
    const same = split(splitView(messages, summaries, storage, { full: 4 }))
    expect(same.recent).not.toBe('')
    const more = split(splitView(messages, summaries, storage, { full: 10 }))
    expect(more.recent).toBe('')
    expect(fullIdsOf(more.stable)).toHaveLength(10)
    // From before Messages in full: no number saved with it, so it stays until it would be rebuilt anyway.
    const saved = JSON.parse(storage.files.get(FROZEN_FILE)!)
    delete saved.full
    storage.write(FROZEN_FILE, JSON.stringify(saved))
    expect(split(splitView(all.slice(0, 142 * 4), summaries, storage, { full: 4 })).stable).toBe(more.stable)
  })

  it('tells the Memory tab which messages the next session gets in full, without writing anything', () => {
    const all = chatOf(150)
    const summaries = noSummaries()
    const storage = memoryStorage()
    for (let t = 1; t <= 150; t++) {
      const messages = all.slice(0, t * 4)
      const before = storage.files.get(FROZEN_FILE)
      const next = nextFull(messages, storage, { full: 6 })
      expect(storage.files.get(FROZEN_FILE)).toBe(before)
      const view = splitView(messages, summaries, storage, { full: 6 })
      const sent = typeof view === 'string' ? fullIdsOf(view) : fullIdsOf(view.stable + view.recent)
      expect([...next.ids].sort((a, b) => a - b)).toEqual(sent)
      expect(next.capped).toBeUndefined()
    }
    const long = chatOf(60, 10_000)
    expect(nextFull(long, memoryStorage(), { full: 50 }).capped).toBeLessThan(50)
  })

  it('never changes what gets summarized: the summaries are by message, whatever the number', () => {
    const messages = chatOf(80, MESSAGE_MAX_CHARS)
    const summaries = noSummaries()
    const before = pendingOf(messages, summaries)
    for (const full of [2, 6, 100]) splitView(messages, summaries, memoryStorage(), { full })
    expect(pendingOf(messages, summaries)).toEqual(before)
  })
})
