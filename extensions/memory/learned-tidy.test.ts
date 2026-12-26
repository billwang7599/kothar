// Keeping Tidy's preview after the list changed under it: no rule the user still has is lost, and none they removed
// comes back, whatever sources the lines name.
import type { ExtensionStorage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { readLines, writeLines, type LearnedLine } from './learned.ts'
import { keepTidy, writeTidy, type CoveredLine } from './learned-tidy.ts'

const AT = '2026-12-26T04:00:00.000Z'
const line = (text: string, from: number[] = [], topic?: string): LearnedLine => ({ text, from, ...(topic && { topic }) })

/** Keeps a preview of before → after while the list is what now says, and gives the list it leaves. */
function kept({ before, after, now, removed = [] }: { before: LearnedLine[]; after: LearnedLine[]; now: LearnedLine[]; removed?: CoveredLine[] }) {
  const files = new Map<string, string>()
  const storage = {
    read: (name: string) => files.get(name),
    write: (name: string, text: string) => void files.set(name, text),
    remove: (name: string) => void files.delete(name),
  } as unknown as ExtensionStorage
  writeTidy(storage, before, after, 0, AT, removed)
  writeLines(storage, now)
  keepTidy(storage)
  return readLines(storage)
}
const texts = (lines: LearnedLine[]) => lines.map((l) => l.text)

describe('keeping a Tidy preview after a rule was removed', () => {
  it('keeps merged rules that have no source', () => {
    const [a, b, c] = [line('Stack PRs'), line('Use tabs'), line('Be brief')]
    expect(texts(kept({ before: [a, b, c], after: [line('Stack PRs and use tabs'), c], now: [a, b] }))).toEqual(['Stack PRs', 'Use tabs'])
  })

  it('keeps a rule with no source that was merged into a line with one', () => {
    const [a, b, c] = [line('Stack PRs', [3]), line('Use tabs'), line('Be brief')]
    expect(texts(kept({ before: [a, b, c], after: [line('Stack PRs and use tabs', [3]), c], now: [a, b] }))).toEqual(['Stack PRs', 'Use tabs'])
  })

  it('keeps a removed rule out of a merged line that names only the other rule’s source', () => {
    const [a, b, c] = [line('Stack PRs', [3]), line('Use tabs', [5]), line('Be brief', [5])]
    expect(texts(kept({ before: [a, b, c], after: [line('Stack PRs and use tabs', [3]), c], now: [a, c] }))).toEqual(['Stack PRs', 'Be brief'])
  })

  it('keeps a rule merged into another one’s own words when that one is removed', () => {
    const [a, b] = [line('Stack PRs', [1]), line('Always stack PRs', [2])]
    expect(texts(kept({ before: [a, b], after: [line('Stack PRs', [1, 2])], now: [b] }))).toEqual(['Always stack PRs'])
  })

  it('leaves the merged lines of other topics, and what the user’s instructions cover, as Tidy had them', () => {
    const [a, b, c, d, e] = [line('Use tabs', [], 'Style'), line('Indent with tabs', [], 'Style'), line('Stack PRs', [], 'PRs'), line('Never merge', [], 'PRs'), line('Small PRs', [], 'PRs')]
    const after = [line('Always use tabs', [], 'Style'), line('Stack small PRs', [], 'PRs')]
    expect(texts(kept({ before: [a, b, c, d, e], after, now: [a, b, c, d], removed: [{ text: 'Never merge' }] }))).toEqual(['Always use tabs', 'Stack PRs'])
  })

  it('holds for any list: every rule left is there, itself or in a line kept, and none removed is', () => {
    let seed = 20261226
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    const pick = <T,>(items: T[]) => items[Math.floor(random() * items.length)]!
    const sources = () => pick([[], [1], [2], [1, 2]])
    for (let round = 0; round < 500; round++) {
      const before = Array.from({ length: 1 + Math.floor(random() * 7) }, (_, i) => line(`rule${i}`, sources(), pick([undefined, 'PRs', 'Style'])))
      // As Tidy may: rules with no topic go to any, and the rules of a topic are merged, in new words or one's own.
      const removed: CoveredLine[] = []
      const groups = new Map<string, LearnedLine[]>()
      for (const rule of before) {
        if (random() < 0.1) removed.push({ text: rule.text })
        else {
          const topic = rule.topic ?? pick([undefined, 'PRs', 'Style'])
          const key = `${topic ?? ''}/${pick([1, 2])}`
          groups.set(key, [...(groups.get(key) ?? []), { ...rule, topic }])
        }
      }
      const says = new Map<string, string[]>()
      const after = [...groups.values()].map((group) => {
        const own = group.length === 1 || random() < 0.3
        const text = own ? group[0]!.text : `merged ${texts(group).join(' ')}`
        says.set(text, texts(group))
        return line(text, sources(), group[0]!.topic)
      })
      const left = before.filter(() => random() < 0.7)
      const added = random() < 0.3 ? [line('added since', sources(), 'PRs')] : []
      const result = texts(kept({ before, after, now: [...left, ...added], removed }))

      const context = JSON.stringify({ before, after, left, removed, result })
      const said = new Set(result.flatMap((text) => [text, ...(says.get(text) ?? [])]))
      const covered = new Set(removed.map((r) => r.text))
      for (const rule of [...left, ...added]) expect(said.has(rule.text) || covered.has(rule.text), `lost ${rule.text}: ${context}`).toBe(true)
      // A line in one rule's own words says only that rule to the user.
      const shown = new Set(result.flatMap((text) => text.split(' ')))
      for (const rule of before) if (!left.includes(rule)) expect(shown.has(rule.text), `back ${rule.text}: ${context}`).toBe(false)
    }
  })
})
