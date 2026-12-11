import { describe, expect, it } from 'vitest'
import { bandsOf, groupsOf, kindOf, listsMessages, MAX_CHILDREN, MESSAGES_AT, parseRange, rangeKey, spanOf } from './explore.ts'
import type { MapPart } from './map.ts'

const part = (kind: MapPart['kind'], from: number, to: number): MapPart => ({ kind, from, to, count: to - from, chars: 0, sent: 0 })
// A long chat's parts, as the tree sends them: summaries with a short message's own line here and there, then lines,
// then the latest in full.
const parts = [part('summary', 0, 900), part('lines', 900, 901), part('summary', 901, 14_600), part('lines', 14_600, 14_644), part('full', 14_644, 14_703)]

describe('the estimate', () => {
  it('is one band per kind, oldest first, from the totals alone', () => {
    expect(bandsOf({ parts })).toEqual([
      { kind: 'summary', count: 14_599 },
      { kind: 'lines', count: 45 },
      { kind: 'full', count: 59 },
    ])
  })
  it('opens a kind on the stretch it covers', () => {
    expect(spanOf(parts, 'full')).toEqual({ from: 14_644, to: 14_703 })
    expect(spanOf(parts, 'lines')).toEqual({ from: 900, to: 14_644 })
    expect(spanOf(parts, 'pending')).toBeUndefined()
  })
})

describe('zooming', () => {
  it('splits the whole of a 14,703-message chat into 15 groups of 1,024 along the tree’s blocks', () => {
    const groups = groupsOf({ from: 0, to: 14_703 }, 14_703)
    expect(groups).toHaveLength(15)
    expect(groups[0]).toEqual({ from: 0, to: 1024, block: { id: 0, n: 1024 } })
    // The newest group runs to the chat's end, so it isn't a whole block yet.
    expect(groups.at(-1)).toEqual({ from: 14_336, to: 14_703 })
  })
  it('splits any stretch into at most MAX_CHILDREN groups, one more when it starts off a block’s edge', () => {
    for (const [from, to] of [[0, 17], [5, 1000], [384, 1152], [8192, 12_288], [1, 14_703], [100, 165]] as const) {
      const groups = groupsOf({ from, to }, 14_703)
      expect(groups.length, `${from}-${to}`).toBeLessThanOrEqual(MAX_CHILDREN + 1)
      expect(groups[0]!.from).toBe(from)
      expect(groups.at(-1)!.to).toBe(to)
      for (let i = 1; i < groups.length; i++) expect(groups[i]!.from).toBe(groups[i - 1]!.to)
      for (const group of groups) if (group.block) expect(group.block.id % group.block.n).toBe(0)
    }
  })
  it('lists messages once a stretch is short', () => {
    expect(listsMessages({ from: 0, to: MESSAGES_AT })).toBe(true)
    expect(listsMessages({ from: 0, to: MESSAGES_AT + 1 })).toBe(false)
  })
  it('colours a group by how most of it is sent, the sharper kind on a tie', () => {
    expect(kindOf(parts, { from: 0, to: 1024 })).toBe('summary')
    expect(kindOf(parts, { from: 14_336, to: 14_703 })).toBe('summary')
    expect(kindOf(parts, { from: 14_600, to: 14_703 })).toBe('full')
    expect(kindOf(parts, { from: 14_642, to: 14_646 })).toBe('full')
    expect(kindOf([], { from: 0, to: 4 })).toBeUndefined()
  })
  it('reads a stretch back only when it lies inside the chat', () => {
    expect(parseRange(rangeKey({ from: 3, to: 9 }), 10)).toEqual({ from: 3, to: 9 })
    for (const bad of ['9-3', '3-11', '3', 'a-b', 7, undefined]) expect(parseRange(bad, 10)).toBeUndefined()
  })
})
