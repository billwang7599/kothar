import { describe, expect, it } from 'vitest'
import type { CompletionRequest, MemoryMessage, MessageKind } from '@kothar/extension-api'
import { memoryView, openCompactor, openSummaries, splitView, viewItems, zoom } from './tree.ts'

// Memory's regression check: one fixed coding chat, a fake summarizer, no model. Per turn, what the memory view sends
// must stay under a budget, tool output must never be in it, and every early fact must still be in the view or one
// zoom away. The limits sit a little above today's numbers, so a change that makes memory clearly worse fails here.
// The full comparison with plain Claude Code (real summaries, recall, prompt caching) lives in the kothar-bench repo.

const TURNS = 400
// Today (Kothar 0.5.0): about 64,500 chars at most in one view, and 19.7M over the whole chat.
const MAX_VIEW_CHARS = 72_000
const TOTAL_VIEW_CHARS = 22_000_000
// The last view's size against the whole conversation (what a session carrying it all would send): today 0.43.
const LAST_VIEW_SHARE = 0.5
// The split view (what sessions get): its two parts together stay within the same limits, and its stable part, which
// engines re-read from their cache, changes rarely. Today: 22 rebuilds in 400 turns, at most 57,400 chars.
const MAX_REBUILDS = 30

const FACTS = ['codename BLUEHERON', 'staging host pg-staging-7.internal:6543', 'rate limit 240 per minute', 'reviewer Priya Raman', 'flag inv_bulk_import_v2', 'error code E4127', 'release 2027-03-03', 'retry helper withBackoff']

// A deterministic chat: each turn a user message, a tool call with sizeable output, and a reply. The first turns
// each plant a fact; the rest is ordinary work talk.
function chatOf(turns: number): MemoryMessage[] {
  const messages: MemoryMessage[] = []
  const add = (kind: MessageKind, text: string) =>
    messages.push({ id: messages.length, kind, at: new Date(Date.UTC(2026, 11, 1, 9, 0, messages.length)).toISOString(), text })
  for (let t = 0; t < turns; t++) {
    const fact = FACTS[t]
    add('user', fact ? `Keep this in mind for later: ${fact}. Also, step ${t}: look at module ${t % 7} please.` : `Step ${t}: please check module ${t % 7} and run its tests, then tell me what you find.`)
    add('tool', `Bash {"command":"node --test test/module-${t % 7}.test.js"}`)
    add('echo', `TOOL-OUTPUT ${t} ` + `ok ${t} module ${t % 7} passes\n`.repeat(40))
    add('talk', `Step ${t}: module ${t % 7} looks fine; its ${(t % 9) + 3} tests pass. ` + 'I read the file, checked the edge cases and left a note about naming. '.repeat(2 + (t % 4)))
  }
  return messages
}

// Writes each summary at 60% of its allowed length, as a real one about runs, naming nothing from the message.
async function summarizer(request: CompletionRequest) {
  const items = [...request.prompt.matchAll(/<item key="([^"]+)"[^>]*max_chars="(\d+)"/g)]
  return JSON.stringify({ summaries: items.map(([, key, max]) => ({ key, text: `summary of ${key} `.padEnd(Math.floor(Number(max) * 0.6), '.') })) })
}

describe('memory budget', () => {
  it('keeps the view bounded, leaves out tool output, and keeps every early fact in view or one zoom away', async () => {
    const all = chatOf(TURNS)
    let stored = ''
    const summaries = openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
    let messages: MemoryMessage[] = []
    const compactor = openCompactor({ chat: () => ({ messages, summaries }), complete: summarizer, debounceMs: 0 })
    let total = 0
    let largest = 0
    let view = ''
    for (let t = 0; t < TURNS; t++) {
      messages = all.slice(0, t * 4)
      view = memoryView(messages, summaries, { zoom: true })
      total += view.length
      largest = Math.max(largest, view.length)
      expect(view).not.toContain('TOOL-OUTPUT')
      // Summaries are written between turns, as Kothar writes them while the user reads the reply.
      compactor.touch('chat')
      await compactor.whenIdle()
    }
    compactor.close()
    // The summarizer ran: older messages are lines now, not the whole conversation.
    expect(stored).not.toBe('')

    expect(largest).toBeLessThanOrEqual(MAX_VIEW_CHARS)
    expect(total).toBeLessThanOrEqual(TOTAL_VIEW_CHARS)
    const conversation = messages.filter((m) => m.kind === 'user' || m.kind === 'talk').reduce((sum, m) => sum + m.text.length, 0)
    expect(view.length / conversation).toBeLessThanOrEqual(LAST_VIEW_SHARE)

    const items = viewItems(messages, summaries, { zoom: true })
    for (const fact of FACTS) {
      const id = messages.findIndex((m) => m.kind === 'user' && m.text.includes(fact))
      const inView = view.includes(fact)
      const covered = items.some((item) => item.id <= id && id < item.id + item.n)
      expect({ fact, reachable: inView || (covered && zoom(messages, summaries, id, 1).includes(fact)) }).toEqual({ fact, reachable: true })
    }
  }, 30_000)

  it('keeps the split view within the same budget, rebuilds its stable part rarely, and keeps every early fact', async () => {
    const all = chatOf(TURNS)
    let stored = ''
    const summaries = openSummaries({ read: () => stored, append: (text) => (stored += text), write: (text) => (stored = text) })
    const files = new Map<string, string>()
    const storage = { read: (name: string) => files.get(name), write: (name: string, text: string) => void files.set(name, text) }
    let messages: MemoryMessage[] = []
    const compactor = openCompactor({ chat: () => ({ messages, summaries }), complete: summarizer, debounceMs: 0 })
    let total = 0
    let largest = 0
    let rebuilds = 0
    let stable = ''
    let view = ''
    for (let t = 1; t < TURNS; t++) {
      messages = all.slice(0, t * 4)
      const split = splitView(messages, summaries, storage, { zoom: true })
      if (typeof split === 'string') throw new Error('expected a split view')
      if (split.stable !== stable) rebuilds++
      stable = split.stable
      view = `${split.stable}\n\n${split.recent}`
      total += view.length
      largest = Math.max(largest, view.length)
      expect(view).not.toContain('TOOL-OUTPUT')
      compactor.touch('chat')
      await compactor.whenIdle()
    }
    compactor.close()

    expect(largest).toBeLessThanOrEqual(MAX_VIEW_CHARS)
    expect(total).toBeLessThanOrEqual(TOTAL_VIEW_CHARS)
    expect(rebuilds).toBeLessThanOrEqual(MAX_REBUILDS)

    const items = viewItems(messages, summaries, { zoom: true })
    for (const fact of FACTS) {
      const id = messages.findIndex((m) => m.kind === 'user' && m.text.includes(fact))
      const covered = items.some((item) => item.id <= id && id < item.id + item.n)
      expect({ fact, reachable: view.includes(fact) || (covered && zoom(messages, summaries, id, 1).includes(fact)) }).toEqual({ fact, reachable: true })
    }
  }, 30_000)
})
