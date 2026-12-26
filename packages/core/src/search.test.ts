import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import { findInChat, searchChats, type Searchable } from './search.ts'
import type { ChatEntry, CoreMessage } from './shared.ts'

const user = (at: string, text: string): ChatEntry => ({ at, type: 'user.message', text })
const reply = (at: string, text: string): ChatEntry => ({ at, type: 'text.completed', text })

describe('searchChats', () => {
  const chats: Searchable[] = [
    {
      id: 'a',
      name: 'Alpha',
      entries: [
        user('2026-01-01T00:00:01Z', 'Fix the LOGIN page'),
        { at: '2026-01-01T00:00:02Z', type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', input: 'login' } as ChatEntry,
        reply('2026-01-01T00:00:03Z', 'The login form\n\nnow   validates'),
      ],
    },
    { id: 'b', name: 'Beta', entries: [user('2026-01-02T00:00:00Z', 'Nothing to see; log in later')] },
  ]

  it('finds message text case-insensitively, newest first, one hit per message, skipping tool calls', () => {
    const hits = searchChats(chats, 'Login')
    expect(hits.map((h) => [h.chatId, h.kind, h.nth])).toEqual([
      ['a', 'text', 1],
      ['a', 'user', 0],
    ])
    const [first] = hits
    expect(first!.snippet).toBe('The login form · now validates')
    expect(first!.snippet.slice(first!.match.start, first!.match.start + first!.match.length)).toBe('login')
  })

  it('trims the snippet around a match deep in a long message, marking the cuts', () => {
    const long = `${'x'.repeat(100)} needle ${'y'.repeat(300)}`
    const [hit] = searchChats([{ id: 'c', name: 'C', entries: [user('2026-01-03T00:00:00Z', long)] }], 'needle')
    expect(hit!.snippet.startsWith('…')).toBe(true)
    expect(hit!.snippet.endsWith('…')).toBe(true)
    expect(hit!.snippet.slice(hit!.match.start, hit!.match.start + 6)).toBe('needle')
  })

  it('previews Markdown as plain text, keeping the match highlighted in place', () => {
    const one = (text: string, query: string) => {
      const [hit] = searchChats([{ id: 'm', name: 'M', entries: [reply('2026-01-04T00:00:00Z', text)] }], query)
      return { snippet: hit!.snippet, match: hit!.snippet.slice(hit!.match.start, hit!.match.start + hit!.match.length) }
    }
    expect(one('**Changed:** the `login` form, see [the docs](https://x.dev/a "Docs")', 'login')).toEqual({
      snippet: 'Changed: the login form, see the docs',
      match: 'login',
    })
    expect(one('## Summary\n\n- [x] fixed *the* bug\n> quoted ~~old~~ note\n1. step one', 'bug')).toEqual({
      snippet: 'Summary · fixed the bug · quoted old note · step one',
      match: 'bug',
    })
    expect(one('| File | Change |\n|---|:---:|\n| a.ts | adds **login** |\n\n```ts\nconst x = 1\n```\n---\nend', 'login')).toEqual({
      snippet: 'File Change · a.ts adds login · const x = 1 · end',
      match: 'login',
    })
    // A match across marks keeps only its words; snake_case, 2 * 3 and a query of marks alone stay as they are.
    expect(one('**Changed:** it', 'Changed:**')).toEqual({ snippet: 'Changed: it', match: 'Changed:' })
    expect(one('run read_file_now with 2 * 3', 'file')).toEqual({ snippet: 'run read_file_now with 2 * 3', match: 'file' })
    expect(one('**bold** text', '**')).toEqual({ snippet: '**bold** text', match: '**' })
  })

  it('starts a preview at a word, never mid-word, joins blocks with " · " and marks cuts with one "…"', () => {
    const text = '## What changed\n\nI read the config loader and the route table. The slow part is in the router.'
    const [hit] = searchChats([{ id: 'w', name: 'W', entries: [reply('2026-01-06T00:00:00Z', text)] }], 'route')
    const words = text.replace(/^## /, '').replace('\n\n', ' · ')
    // The preview is a run of whole words from the message, after the cut mark.
    expect(hit!.snippet.startsWith('…')).toBe(true)
    expect(hit!.snippet).not.toContain('...')
    const shown = hit!.snippet.slice(1)
    expect(words.includes(shown)).toBe(true)
    expect(words[words.indexOf(shown) - 1]).toMatch(/\s/)
    expect(hit!.snippet.slice(hit!.match.start, hit!.match.start + hit!.match.length)).toBe('route')
    expect(hit!.match.start).toBeLessThanOrEqual(41)
    // Near the top, the heading reads as its own block, not glued to the paragraph.
    const [top] = searchChats([{ id: 'w', name: 'W', entries: [reply('2026-01-06T00:00:00Z', text)] }], 'config')
    expect(top!.snippet.startsWith('What changed · I read the config')).toBe(true)
    // A line break inside a paragraph is still just a space.
    const [soft] = searchChats([{ id: 's', name: 'S', entries: [reply('2026-01-06T00:00:00Z', 'one line\nnext line')] }], 'next')
    expect(soft!.snippet).toBe('one line next line')
    // A word longer than the room before the match is left out rather than cut, so the match stays in view.
    const [path] = searchChats([{ id: 'p', name: 'P', entries: [user('2026-01-06T00:00:00Z', `see ${'a/'.repeat(40)}needle.ts now`)] }], 'needle')
    expect(path!.snippet.slice(path!.match.start, path!.match.start + 6)).toBe('needle')
    expect(path!.match.start).toBeLessThanOrEqual(41)
  })

  it('reads only the lines around a match in a very long message, marking the cuts', () => {
    const long = `${'# head\n'.repeat(200)}**needle** here\n${'tail line\n'.repeat(200)}`
    const [hit] = searchChats([{ id: 'l', name: 'L', entries: [user('2026-01-05T00:00:00Z', long)] }], 'needle')
    expect(hit!.snippet.startsWith('…')).toBe(true)
    expect(hit!.snippet.endsWith('…')).toBe(true)
    expect(hit!.snippet).not.toContain('*')
    expect(hit!.snippet).not.toContain('#')
    expect(hit!.snippet.slice(hit!.match.start, hit!.match.start + hit!.match.length)).toBe('needle')
  })

  it('takes the query literally, ignores a blank one and caps the results', () => {
    expect(searchChats(chats, 'log.in')).toEqual([])
    expect(searchChats(chats, '   ')).toEqual([])
    const many = Array.from({ length: 80 }, (_, i) => user(`2026-02-01T00:00:${String(i % 60).padStart(2, '0')}Z`, `hit ${i}`))
    expect(searchChats([{ id: 'd', name: 'D', entries: many }], 'hit')).toHaveLength(50)
    expect(searchChats([{ id: 'd', name: 'D', entries: many }], 'hit', 5)).toHaveLength(5)
  })

  it('builds previews only for the hits it returns, however many messages match', () => {
    // A preview strips Markdown with String#matchAll; matching itself doesn't use it, so its calls count the previews.
    const work = vi.spyOn(String.prototype, 'matchAll')
    try {
      searchChats([{ id: 'o', name: 'O', entries: [reply('2026-03-01T00:00:00Z', 'one **hit**')] }], 'hit')
      const perPreview = work.mock.calls.length
      expect(perPreview).toBeGreaterThan(0)
      work.mockClear()
      const many = Array.from({ length: 5000 }, (_, i) => reply(new Date(Date.UTC(2026, 2, 1) + i * 1000).toISOString(), `**hit** ${i}`))
      const hits = searchChats([{ id: 'm', name: 'M', entries: many }], 'hit', 20)
      expect(hits.map((h) => h.nth)).toEqual(Array.from({ length: 20 }, (_, i) => 4999 - i))
      expect(work.mock.calls.length).toBeLessThanOrEqual(20 * perPreview)
    } finally {
      work.mockRestore()
    }
  })

  it('finds an extension’s live card by its words as they are now, without counting it among the messages', () => {
    const note = (at: string, key: string): ChatEntry => ({ at, type: 'extension.note', text: 'Plan: Dark mode', extension: 'plan', view: { id: 'card', key } })
    const entries = [reply('2026-03-01T00:00:00Z', 'the toggle'), note('2026-03-01T00:00:01Z', 'gone'), note('2026-03-01T00:00:02Z', 'now'), reply('2026-03-01T00:00:03Z', 'a toggle')]
    const chat: Searchable = { id: 'c', name: 'C', entries, cardText: (e) => (e.type === 'extension.note' && e.view?.key === 'now' ? 'Dark mode\n1. Draw the toggle\n2. Save it' : undefined) }
    const hits = searchChats([chat], 'toggle')
    expect(hits.map((h) => [h.kind, h.entry])).toEqual([['text', 3], ['card', 2], ['text', 0]])
    expect(hits.filter((h) => h.kind !== 'card').map((h) => h.nth)).toEqual([1, 0])
    expect(hits[1]!.snippet).toBe('Dark mode · Draw the toggle · Save it')
    // An agent's search passes no cardText, so it finds messages alone, as before.
    expect(searchChats([{ id: 'c', name: 'C', entries }], 'Dark mode')).toEqual([])
  })

  it('returns the same hits, in the same order, as previewing every match before cutting', () => {
    // Mixed chats: tool calls between messages, messages that don't match, and many ties in `at`, across chats too.
    const at = (i: number) => `2026-04-01T00:00:${String(i % 7).padStart(2, '0')}Z`
    const tool = (i: number) => ({ at: at(i), type: 'tool.started', toolId: `t${i}`, name: 'Bash', kind: 'shell', input: 'fix' }) as ChatEntry
    const mixed: Searchable[] = ['x', 'y', 'z'].map((id, c) => ({
      id,
      name: id,
      entries: Array.from({ length: 60 }, (_, i) => {
        const n = i + c * 60
        if (n % 5 === 0) return tool(n)
        if (n % 3 === 0) return user(at(n), `nothing here ${n}`)
        return n % 2 ? user(at(n), `please FIX item ${n}`) : reply(at(n), `## Done\n\n- fixed **${n}** with \`fix()\``)
      }),
    }))
    // The old way: a hit with its preview for every matching message, a stable sort by time, then the cut.
    const old = (limit: number) => {
      const all = mixed.flatMap((chat) => {
        let nth = 0
        return chat.entries.flatMap((entry, index) => {
          const [alone] = searchChats([{ id: chat.id, name: chat.name, entries: [entry] }], 'fix')
          return alone ? [{ ...alone, nth: nth++, entry: index }] : []
        })
      })
      return all.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit)
    }
    for (const limit of [1, 7, 50, 1000]) expect(searchChats(mixed, 'fix', limit)).toEqual(old(limit))
  })
})

describe('the core', () => {
  const dirs: string[] = []
  const cores: Core[] = []
  afterEach(async () => {
    await Promise.all(cores.splice(0).map((core) => core.close(true)))
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function chatOnDisk(garage: string, id: string, info: object, entries: ChatEntry[]) {
    const dir = join(garage, 'chats', id)
    mkdirSync(dir, { recursive: true })
    const base = { name: id, folders: [], files: [], engine: 'fake', archived: false, createdAt: '2026-01-01T00:00:00Z' }
    writeFileSync(join(dir, 'chat.json'), JSON.stringify({ ...base, ...info }))
    writeFileSync(join(dir, 'log.jsonl'), entries.map((e) => JSON.stringify(e) + '\n').join(''))
  }

  it('answers search with hits from spaces, not workers, under the request id', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-search-')))
    dirs.push(garage)
    chatOnDisk(garage, 'space', { name: 'Space' }, [user('2026-01-01T00:00:01Z', 'deploy the widget')])
    chatOnDisk(garage, 'sub', { name: 'Sub', worker: true, parentId: 'space' }, [
      user('2026-01-01T00:00:02Z', 'widget task'),
    ])
    const adapter = createFakeAdapter([], 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [] })
    cores.push(core)
    const replies: CoreMessage[] = []
    core.handle({ type: 'search', id: 7, query: 'WIDGET' }, (r) => replies.push(r))
    expect(replies).toEqual([
      {
        type: 'search.results',
        id: 7,
        query: 'WIDGET',
        hits: [
          {
            chatId: 'space',
            at: '2026-01-01T00:00:01Z',
            kind: 'user',
            snippet: 'deploy the widget',
            match: { start: 11, length: 6 },
            nth: 0,
            entry: 0,
          },
        ],
      },
    ])
  })

  it('answers find with every matching message of one chat, a subagent too, oldest first', () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-find-')))
    dirs.push(garage)
    chatOnDisk(garage, 'space', { name: 'Space' }, [user('2026-01-01T00:00:01Z', 'widget one')])
    chatOnDisk(garage, 'sub', { name: 'Sub', worker: true, parentId: 'space' }, [
      user('2026-01-01T00:00:02Z', 'widget task'),
      reply('2026-01-01T00:00:03Z', 'No match here'),
      reply('2026-01-01T00:00:04Z', 'A **widget** and a widget'),
    ])
    const adapter = createFakeAdapter([], 0)
    const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine, extensions: [] })
    cores.push(core)
    const replies: CoreMessage[] = []
    core.handle({ type: 'find', id: 3, chatId: 'sub', query: 'Widget' }, (r) => replies.push(r))
    expect(replies).toEqual([
      { type: 'find.results', id: 3, chatId: 'sub', query: 'Widget', hits: [{ entry: 0, count: 1 }, { entry: 2, count: 2 }] },
    ])
  })
})

describe('findInChat', () => {
  const at = '2026-01-01T00:00:00Z'
  const entries: ChatEntry[] = [
    user(at, 'Fix the login page, then the LOGIN form'),
    { at, type: 'tool.started', toolId: 't', name: 'Bash', kind: 'shell', input: 'login' } as ChatEntry,
    reply(at, 'Nothing'),
    reply(at, 'The `login` form, see [login docs](https://example.com/login)'),
    { at, type: 'worker.report', chatId: 'w', name: 'Helper', text: 'login fixed' } as ChatEntry,
  ]

  it('lists each matching message oldest first with how often it matches as drawn, skipping tool calls', () => {
    // The reply's link address isn't drawn, so its login there doesn't count.
    expect(findInChat(entries, ' Login ')).toEqual({ hits: [{ entry: 0, count: 2 }, { entry: 3, count: 2 }, { entry: 4, count: 1 }] })
  })

  it('finds nothing for an empty query, and takes the query literally', () => {
    expect(findInChat(entries, '   ')).toEqual({ hits: [] })
    expect(findInChat([user(at, 'a.b and axb')], 'a.b')).toEqual({ hits: [{ entry: 0, count: 1 }] })
  })

  it('stops at the limit and says so', () => {
    const many = Array.from({ length: 5 }, () => user(at, 'same'))
    expect(findInChat(many, 'same', 3)).toEqual({ hits: [{ entry: 0, count: 1 }, { entry: 1, count: 1 }, { entry: 2, count: 1 }], capped: true })
  })
})
