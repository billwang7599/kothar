// The card under a reply that saved to Learned: its key, what it says, and Undo, as pure functions.
import { describe, expect, it } from 'vitest'
import type { ExtensionStorage } from '@kothar/extension-api'
import { lineOf, SAVED_FILE, savedCard, savesOf, savesText, stands, storeSaves, undo, type Save } from './saved-card.ts'

const line = (text: string) => ({ text, from: [3] })
const saves: Save[] = [
  { kind: 'add', line: line('Always lint') },
  { kind: 'replace', line: line('PRs may be merged'), old: line('Never merge PRs') },
  { kind: 'forget', old: line('Use tabs') },
]

describe('saved card', () => {
  it('keeps each card’s saves under a short key of its own, and reads nothing it doesn’t know', () => {
    const files = new Map<string, string>()
    const storage = {
      read: (name: string) => files.get(name),
      append: (name: string, text: string) => files.set(name, (files.get(name) ?? '') + text),
    } as unknown as ExtensionStorage
    const at = '2026-12-04T00:00:00.000Z'
    expect(storeSaves(storage, at, saves)).toBe(at)
    expect(storeSaves(storage, at, [saves[0]!])).toBe(`${at}-2`)
    expect(savesOf(storage, at)).toEqual(saves)
    expect(savesOf(storage, `${at}-2`)).toEqual([saves[0]])
    expect(savesOf(storage, 'nope')).toEqual([])
    files.set(SAVED_FILE, files.get(SAVED_FILE) + 'not json\n' + JSON.stringify({ key: 'odd', saves: [{ kind: 'add' }] }) + '\n')
    expect(savesOf(storage, 'odd')).toEqual([])
    expect(savesOf(storage, at)).toEqual(saves)
  })

  it('says each save in plain words, whole', () => {
    expect(savesText(saves)).toBe('Remembered: Always lint\nUpdated memory: PRs may be merged\nForgot: Use tabs')
    const long = 'A rule long enough to need two lines in a narrow chat, which must wrap between words and never be cut'
    const view = savedCard([{ kind: 'add', line: line(long) }], [line(long)])
    expect(view).toMatchObject({ type: 'list', items: [{ label: `Remembered: ${long}`, wrap: true }] })
  })

  it('undoes each kind while it stands, and not after', () => {
    const now = [line('Always lint'), line('PRs may be merged')]
    expect(saves.map((s) => stands(s, now))).toEqual([true, true, true])
    expect(undo(saves[0]!, now)).toEqual({ lines: [line('PRs may be merged')], undone: 'Always lint' })
    expect(undo(saves[1]!, now)).toEqual({ lines: [line('Always lint'), line('Never merge PRs')], undone: 'PRs may be merged' })
    expect(undo(saves[2]!, now)).toEqual({ lines: [...now, line('Use tabs')] })
    expect(undo(saves[0]!, [])).toBeUndefined()
    expect(lineOf(saves[1]!, now)).toBe(1)
    expect(lineOf(saves[2]!, now)).toBeUndefined()
  })
})
