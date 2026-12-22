import type { MemoryMessage, MessageKind } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { parseQuery, search, searchMemory, SEARCH_MAX_LIMIT, SNIPPET_CHARS, snippetOf } from './search.ts'
import { openSummaries, type Summary } from './tree.ts'

const at = (id: number) => new Date(Date.UTC(2026, 11, 1) + id * 60_000).toISOString()
const chat = (texts: string[], kind: MessageKind = 'talk'): MemoryMessage[] =>
  texts.map((text, id) => ({ id, kind: id === 0 ? 'user' : kind, at: at(id), text }))
const tree = (summaries: Summary[]) => {
  const tree = openSummaries({ read: () => undefined, append() {} })
  tree.add(summaries)
  return tree
}

describe('parseQuery', () => {
  it('lowercases words, keeps a quoted phrase whole, and drops the punctuation at word ends', () => {
    expect(parseQuery('Why does the DMG fail? "Operation  not\npermitted"')).toEqual([
      'why',
      'does',
      'the',
      'dmg',
      'fail',
      'operation not permitted',
    ])
    expect(parseQuery('#  ... dmg dmg "unclosed phrase')).toEqual(['#', '...', 'dmg', 'unclosed phrase'])
    expect(parseQuery('  ""  ')).toEqual([])
  })
})

describe('searchMemory: matching', () => {
  const messages = chat([
    'Ship the DMG on Friday',
    'The dmg build fails: Operation not permitted',
    'operation was not permitted, the build said',
    'Nothing to see here',
  ])

  it('is case-insensitive and needs every word', () => {
    expect(searchMemory(messages, undefined, 'DMG').hits.map((h) => h.id).sort()).toEqual([0, 1])
    expect(searchMemory(messages, undefined, 'dmg friday').hits.map((h) => h.id)).toEqual([0])
    expect(searchMemory(messages, undefined, 'dmg tuesday').hits).toEqual([])
  })

  it('matches a quoted phrase only as written, across line breaks', () => {
    expect(searchMemory(messages, undefined, '"operation not permitted"').hits.map((h) => h.id)).toEqual([1])
    expect(searchMemory(chat(['operation not\n  permitted']), undefined, '"Operation not permitted"').total).toBe(1)
    // Unquoted, the same words match message 2 too, in any order.
    expect(searchMemory(messages, undefined, 'operation not permitted').hits.map((h) => h.id).sort()).toEqual([1, 2])
  })

  it('finds words inside large tool output, with a snippet capped around the match', () => {
    const output = `${'x'.repeat(500_000)} the needle ${'y'.repeat(500_000)}`
    const [hit] = searchMemory([...messages, { id: 4, kind: 'echo', at: at(4), text: output }], undefined, 'needle').hits
    // No reply after it: it belongs to the message before (3), named as the tool's own id.
    expect(hit).toMatchObject({ id: 3, kind: 'echo', tool: 4 })
    expect(hit!.snippet).toContain('the needle')
    expect(hit!.snippet.length).toBeLessThanOrEqual(SNIPPET_CHARS + 2)
  })

  it('looks only in from–to, and in the summaries that overlap it', () => {
    const summaries = tree([
      { id: 0, n: 2, text: 'The DMG ships Friday', at: at(1) },
      { id: 2, n: 2, text: 'The DMG build broke', at: at(3) },
    ])
    const hits = searchMemory(messages, summaries, 'dmg', { from: 1, to: 1 }).hits
    expect(hits.map((h) => `${h.id}+${h.n}|${h.kind}`)).toEqual(['1+1|talk', '0+2|summary'])
  })

  it('skips stale summaries and a one-message summary whose message matched', () => {
    const summaries = tree([
      { id: 1, n: 1, text: 'dmg fails', at: at(1) },
      { id: 3, n: 1, text: 'about the dmg', at: at(3) },
      { id: 2, n: 2, text: 'dmg from other numbering', at: 'long ago' },
      { id: 4, n: 4, text: 'dmg past the end', at: at(7) },
    ])
    const hits = searchMemory(messages, summaries, 'dmg').hits
    expect(hits.map((h) => `${h.id}+${h.n}|${h.kind}`).sort()).toEqual(['0+1|user', '1+1|talk', '3+1|summary'])
  })
})

describe('searchMemory: ranking', () => {
  it('puts whole words, more hits and words side by side first', () => {
    const messages = chat([
      'release notes', // 0: both words, side by side
      'notes about the release', // 1: both words, apart
      'released notes', // 2: release only inside a longer word
      'release release release notes', // 3: more hits, side by side
    ])
    expect(searchMemory(messages, undefined, 'release notes').hits.map((h) => h.id)).toEqual([3, 0, 1, 2])
  })

  it('puts newer first among equal scores, a message before the summary that ends on it', () => {
    const messages = chat(['the plan', 'the plan', 'the plan', 'the plan'])
    const summaries = tree([{ id: 2, n: 2, text: 'the plan', at: at(3) }])
    expect(searchMemory(messages, summaries, 'plan').hits.map((h) => `${h.id}+${h.n}`)).toEqual(['3+1', '2+2', '2+1', '1+1', '0+1'])
  })

  it('gives at most limit hits, capped at SEARCH_MAX_LIMIT, and counts them all', () => {
    const messages = chat(Array.from({ length: 100 }, () => 'same words'))
    expect(searchMemory(messages, undefined, 'same', { limit: 3 })).toMatchObject({ total: 100, hits: [{ id: 99 }, { id: 98 }, { id: 97 }] })
    expect(searchMemory(messages, undefined, 'same', { limit: 1000 }).hits).toHaveLength(SEARCH_MAX_LIMIT)
  })
})

describe('search: the reply', () => {
  const messages = chat(['Plan the release', 'Release notes drafted'])

  it('lists each hit with its id, kind, date and snippet, ready to zoom', () => {
    const summaries = tree([{ id: 0, n: 2, text: 'Planned and drafted the release', at: at(1) }])
    expect(search(messages, summaries, 'release')).toBe(
      [
        '3 matches for "release" in messages 0–1, best first. zoom(id, 1) reads a message; zoom(id, n) opens a summary line.',
        `1|talk, ${at(1)}: Release notes drafted`,
        `0+2|summary, ${at(1)}: Planned and drafted the release`,
        `0|user, ${at(0)}: Plan the release`,
      ].join('\n'),
    )
    expect(search(messages, undefined, 'release', { limit: 1 })).toMatch(/^1 of 2 matches/)
  })

  it('says what to try when nothing matches, and rejects bad input', () => {
    expect(search(messages, undefined, 'tuesday')).toBe(
      'No matches for "tuesday" in messages 0–1. Try a synonym or fewer words, or walk down the summary tree with zoom.',
    )
    expect(search([], undefined, 'x')).toBe('This chat has no messages to search yet.')
    expect(() => search(messages, undefined, '  ')).toThrow('search needs words to look for')
    expect(() => search(messages, undefined, 'x', { limit: 1.5 })).toThrow('limit must be a whole number from 0')
    expect(() => search(messages, undefined, 'x', { from: 2, to: 1 })).toThrow('from must not be past to')
  })

  it('cuts a snippet at both ends with …', () => {
    const text = `${'a '.repeat(200)}needle${' b'.repeat(200)}`
    const snippet = snippetOf(text, text.indexOf('needle'))
    expect(snippet.startsWith('…') && snippet.endsWith('…') && snippet.includes('needle')).toBe(true)
  })
})

describe('search: the turn running it', () => {
  // A space with an earlier learn, then a turn whose agent searches for it: the call is saved before it runs.
  const kinds: [MessageKind, string][] = [
    ['user', 'Always use tabs, please'],
    ['tool', 'mcp__kothar__learn {"text":"Always use tabs"}'],
    ['echo', 'Learned: Always use tabs.'],
    ['talk', 'Noted.'],
    ['user', 'What did I say about tabs?'],
    ['talk', 'Let me look up tabs.'],
    ['tool', 'mcp__kothar__search {"query":"tabs"}'],
  ]
  const messages: MemoryMessage[] = kinds.map(([kind, text], id) => ({ id, kind, at: at(id), text }))

  it("leaves out its own call and the message that started the turn, so the earlier hits come first", () => {
    const reply = search(messages, undefined, 'tabs')
    expect(reply).toMatch(/^3 matches for "tabs" in messages 0–3, best first/)
    expect(reply).not.toContain('search {')
    expect(reply).not.toContain('What did I say')
    expect(reply).not.toContain('Let me look up')
    expect(searchMemory(messages, undefined, 'tabs').hits.map((hit) => hit.tool ?? hit.id)).toEqual([2, 1, 0])
  })

  it('leaves it out beside another call running at the same time, under any tool prefix', () => {
    const parallel = [...messages.slice(0, 6), { id: 6, kind: 'tool' as const, at: at(6), text: 'search {"query":"tabs"}' }, { id: 7, kind: 'tool' as const, at: at(7), text: 'Read {"path":"tabs.md"}' }]
    expect(searchMemory(parallel, undefined, 'tabs').to).toBe(3)
  })

  it('keeps the turn when to asks for it, or when the chat ends on anything but this search', () => {
    expect(searchMemory(messages, undefined, 'tabs', { to: 6 }).hits[0]).toMatchObject({ tool: 6 })
    expect(searchMemory(messages, undefined, 'tabs', { from: 4, to: 6 }).total).toBe(3)
    // Another query's call, or a parent's memory at a subagent's launch, ending on its spawn call.
    expect(searchMemory(messages, undefined, 'use').to).toBe(6)
    const parent = [...messages.slice(0, 6), { id: 6, kind: 'tool' as const, at: at(6), text: 'spawn_subagent {"task":"tabs"}' }]
    expect(searchMemory(parent, undefined, 'tabs').to).toBe(6)
  })

  it('says so when from starts inside the turn', () => {
    expect(search(messages, undefined, 'tabs', { from: 5 })).toBe("Messages 5–6 are this turn's own, which search leaves out. Give to to search them.")
  })
})

describe('search on a big chat', () => {
  // About the size of a long-lived space: 14,700 messages (some long tool output) and 18,500 summary rows.
  const kinds: MessageKind[] = ['user', 'talk', 'tool', 'echo']
  const words = ['memory', 'release', 'sidebar', 'bookmark', 'scroll', 'usage', 'account', 'stack', 'build', 'tests']
  const messages: MemoryMessage[] = Array.from({ length: 14_700 }, (_, id) => {
    const kind = kinds[id % 4]!
    const body = Array.from({ length: kind === 'echo' ? 400 : 60 }, (_, w) => words[(id * 7 + w * 3) % words.length]).join(' ')
    return { id, kind, at: at(id), text: id === 9_001 ? `${body} the DMG says Operation not permitted` : body }
  })
  const rows: Summary[] = []
  for (let n = 1; rows.length < 18_500; n *= 2) {
    for (let id = 0; id + n <= messages.length && rows.length < 18_500; id += n) {
      rows.push({ id, n, text: `summary of ${words[id % words.length]} and ${words[(id + n) % words.length]}`, at: at(id + n - 1) })
    }
  }
  const summaries = tree(rows)

  it('answers a rare word, a phrase and a common word quickly', () => {
    const timed = (query: string) => {
      const start = performance.now()
      const result = searchMemory(messages, summaries, query)
      return { ms: performance.now() - start, result }
    }
    timed('warm up')
    const rare = timed('dmg')
    const phrase = timed('"operation not permitted"')
    const common = timed('memory release')
    console.log(`search on ${messages.length} messages and ${rows.length} summaries: rare ${rare.ms.toFixed(1)} ms, phrase ${phrase.ms.toFixed(1)} ms, common ${common.ms.toFixed(1)} ms`)
    expect(rare.result.hits.map((h) => h.id)).toEqual([9_001])
    expect(phrase.result.hits.map((h) => h.id)).toEqual([9_001])
    expect(common.result.total).toBeGreaterThan(10_000)
    // Generous for a loaded test box; on a Mac each is tens of milliseconds.
    expect(Math.max(rare.ms, phrase.ms, common.ms)).toBeLessThan(1_500)
  })
})
