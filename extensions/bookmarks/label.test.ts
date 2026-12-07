// A bookmark's own name: kept in bookmarks.json only when the user gave one, and shown before any words of its own.
import { describe, expect, it } from 'vitest'
import { autoLabelsOf, labelsOf } from './excerpt.ts'
import type { ExtensionStorage } from '@kothar/extension-api'
import { BOOKMARKS_FILE, cleanLabel, LABEL_MAX, labelBookmark, readBookmarks, writeBookmarks, type Bookmark } from './store.ts'

const storage = (text?: string) => {
  const files = new Map<string, string>(text === undefined ? [] : [[BOOKMARKS_FILE, text]])
  const read = (name: string) => files.get(name)
  const write = (name: string, value: string) => void files.set(name, value)
  return { read, write, files } as unknown as ExtensionStorage & { files: Map<string, string> }
}

const asked = { entry: 0, kind: 'user' as const, text: 'How do I deploy?' }
const reply = { entry: 1, kind: 'talk' as const, text: 'Run the deploy script.' }
const second = { entry: 2, kind: 'talk' as const, text: 'Or push a tag.' }

describe('a name the user gives', () => {
  it('wins over what was asked and over the repeated-question rule', () => {
    expect(labelsOf([{ message: reply, asked, label: 'Deploy steps' }])).toEqual(['Deploy steps'])
    // Unnamed, the second reply to one question says its own words; named, it says its name.
    expect(labelsOf([{ message: reply, asked }, { message: second, asked }])).toEqual(['How do I deploy?', 'Or push a tag.'])
    expect(labelsOf([{ message: reply, asked }, { message: second, asked, label: 'Tag route' }])).toEqual(['How do I deploy?', 'Tag route'])
  })

  it('leaves the question for the rows below once a row above is named', () => {
    expect(labelsOf([{ message: reply, asked, label: 'Script' }, { message: second, asked }])).toEqual(['Script', 'How do I deploy?'])
  })

  it('counts whitespace as no name', () => {
    expect(labelsOf([{ message: reply, asked, label: '   ' }])).toEqual(['How do I deploy?'])
    expect(cleanLabel('  \n\t ')).toBeUndefined()
    expect(cleanLabel(42)).toBeUndefined()
    expect(cleanLabel('  Deploy \n  steps ')).toBe('Deploy steps')
    expect(cleanLabel('x'.repeat(LABEL_MAX + 50))).toHaveLength(LABEL_MAX)
  })

  it('says, for each row, what clearing its name brings back', () => {
    const rows = [
      { message: reply, asked, label: 'Script' },
      { message: second, asked },
    ]
    // The named row would say the question; the row below says it now, since the named row above doesn't.
    expect(autoLabelsOf(rows)).toEqual(['How do I deploy?', 'How do I deploy?'])
    expect(autoLabelsOf([{ message: reply, asked }, { message: second, asked, label: 'Tag' }])).toEqual(['How do I deploy?', 'Or push a tag.'])
  })
})

describe('the name in bookmarks.json', () => {
  const list: Bookmark[] = [
    { entry: 1, at: 'a' },
    { entry: 4, at: 'b' },
  ]

  it('names one bookmark, and clearing it goes back to its own words', () => {
    const named = labelBookmark(list, 4, '  Release plan ')
    expect(named).toEqual([{ entry: 1, at: 'a' }, { entry: 4, at: 'b', label: 'Release plan' }])
    expect(labelBookmark(named, 4, '')).toEqual(list)
    expect(labelBookmark(named, 4, '   ')).toEqual(list)
    // One that isn't bookmarked changes nothing.
    expect(labelBookmark(list, 9, 'x')).toEqual(list)
  })

  it('reads files from before names as they were, and keeps the order and names it writes', () => {
    expect(readBookmarks(storage('[{"entry":4,"at":"b"},{"entry":1,"at":"a"}]'))).toEqual([
      { entry: 4, at: 'b' },
      { entry: 1, at: 'a' },
    ])
    const s = storage()
    writeBookmarks(s, labelBookmark([{ entry: 4, at: 'b' }, { entry: 1, at: 'a' }], 1, 'Mine'))
    expect(readBookmarks(s)).toEqual([{ entry: 4, at: 'b' }, { entry: 1, at: 'a', label: 'Mine' }])
    // A bookmark without a name has no label key at all, so the file stays as older Kothars wrote it.
    expect(JSON.parse(s.files.get(BOOKMARKS_FILE)!)[0]).toEqual({ entry: 4, at: 'b' })
  })

  it('drops a broken name and keeps the bookmark', () => {
    expect(readBookmarks(storage('[{"entry":2,"at":"x","label":7},{"entry":3,"at":"y","label":"  "}]'))).toEqual([
      { entry: 2, at: 'x' },
      { entry: 3, at: 'y' },
    ])
  })

  it('reads in a Kothar from before names: entry and at are all it looks at', () => {
    // How the reader before names took each item: entry and at, nothing else.
    const old = (text: string) => (JSON.parse(text) as { entry: number; at: string }[]).map(({ entry, at }) => ({ entry, at }))
    const s = storage()
    writeBookmarks(s, [{ entry: 2, at: 'x', label: 'Named' }])
    expect(old(s.files.get(BOOKMARKS_FILE)!)).toEqual([{ entry: 2, at: 'x' }])
  })
})
