// The end of a turn that changed a lot (turn-files.ts): it lets the rest of Kothar go on between files, spends only so
// long counting lines, and copes with the chat going away meanwhile. Nothing here is timed: the times it lets go are
// counted, and its clock is the test's.
import * as fs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Chat } from './chat.ts'
import { countLines, unifiedPatch } from './line-diff.ts'
import { openTurnChanges } from './turn-changes.ts'
import { openTurnFiles, type TurnFilesDeps } from './turn-files.ts'
import type { ChatEntry } from './shared.ts'

vi.mock('node:fs', { spy: true })

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const lines = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `${tag} ${i}`).join('\n') + '\n'

function setup(deps: Partial<TurnFilesDeps> = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-big-turn-')))
  dirs.push(root)
  const folder = join(root, 'project')
  const chat = { dir: join(root, 'chat') } as Chat
  mkdirSync(folder)
  mkdirSync(chat.dir)
  const breathe = vi.fn(async () => {})
  const files = openTurnFiles({ machine: { run: async () => ({ code: 1, stdout: '', stderr: '' }) }, breathe, ...deps })
  // A turn that rewrites count files, before → after.
  const rewrite = (count: number, before: (n: number) => string, after: (n: number) => string) => {
    files.opened(chat, folder, [{ path: folder, folder }])
    for (let n = 0; n < count; n++) {
      const path = join(folder, `f${n}.txt`)
      writeFileSync(path, before(n))
      files.edit(chat, path)
      writeFileSync(path, after(n))
    }
  }
  return { files, chat, folder, breathe, rewrite }
}

describe('the end of a turn', () => {
  it('that changed a few small files is done at once', () => {
    const t = setup()
    t.rewrite(3, () => 'a\nb\n', () => 'a\nc\n')
    const rows = t.files.collect(t.chat, 'k')
    expect(rows).toMatchObject([{ added: 1, removed: 1, diff: 0 }, { diff: 1 }, { diff: 2 }])
    expect(t.breathe).not.toHaveBeenCalled()
  })

  it('that changed many files lets the rest of Kothar go on between them', async () => {
    const t = setup()
    t.rewrite(50, (n) => lines(`old ${n}`, 20), (n) => lines(`new ${n}`, 30))
    const rows = t.files.collect(t.chat, 'k')
    expect(rows).toBeInstanceOf(Promise)
    // Changed after the turn ended: the rows and diffs still show how it was then.
    writeFileSync(join(t.folder, 'f49.txt'), 'later\n')
    const items = await rows
    expect(items).toHaveLength(50)
    expect(items.every((item) => item.added === 30 && item.removed === 20)).toBe(true)
    expect(t.breathe.mock.calls.length).toBeGreaterThanOrEqual(50)
    expect(t.files.patch(t.chat, 'k', 49, 'f49.txt')).toContain('+new 49 29')
  })

  it('stops counting once its time is spent: the rest are listed without counts, and their diffs open', async () => {
    // Each look at the clock is 200 ms after the last, so each file counted takes that long.
    let now = 0
    const t = setup({ clock: () => (now += 200) })
    t.rewrite(30, (n) => lines(`old ${n}`, 20), (n) => lines(`new ${n}`, 20))
    const items = await t.files.collect(t.chat, 'k')
    expect(items).toHaveLength(30)
    const uncounted = items.filter((item) => item.added === undefined)
    expect(uncounted).toHaveLength(25)
    for (const item of uncounted) {
      expect(item).not.toHaveProperty('removed')
      expect(item).not.toHaveProperty('binary')
      expect(item).not.toHaveProperty('big')
    }
    expect(t.files.patch(t.chat, 'k', items.at(-1)!.diff!, 'f29.txt')).toContain('-old 29 0')
  })

  it('writes nothing more once its chat is deleted, and logs no line', async () => {
    const t = setup({ breathe: vi.fn(async () => {
      if (existsSync(join(t.chat.dir, 'changes', 'k', '3.after'))) rmSync(t.chat.dir, { recursive: true, force: true })
    }) })
    t.rewrite(40, (n) => `old ${n}\n`, (n) => `new ${n}\n`)
    const logged: ChatEntry[] = []
    const changes = openTurnChanges({ now: () => new Date(0), append: (_, entry) => logged.push(entry), files: { collect: (chat) => t.files.collect(chat, 'k') } })
    await expect(changes.ended(t.chat)).resolves.toBeUndefined()
    expect(existsSync(t.chat.dir)).toBe(false)
    expect(logged).toEqual([])
  })

  it('keeps only as many copies as a chat may hold, both sides of a file or neither', async () => {
    const t = setup()
    const big = (tag: string) => `${tag}\n`.repeat(1_000_000 / (tag.length + 1))
    t.rewrite(30, () => big('old'), () => big('new'))
    const items = await t.files.collect(t.chat, 'k')
    const kept = readdirSync(join(t.chat.dir, 'changes', 'k'))
    expect(kept).toHaveLength(52)
    expect(items.map((item) => item.diff)).toEqual(Array.from({ length: 30 }, (_, i) => i))
    expect(t.files.patch(t.chat, 'k', 25, 'f')).toContain('-old')
    expect(t.files.patch(t.chat, 'k', 26, 'f')).toBeUndefined()
  })

  it("measures earlier turns' copies once, not at the end of every turn", () => {
    const t = setup()
    for (let i = 0; i < 100; i++) {
      const dir = join(t.chat.dir, 'changes', `2026-${i + 100}`)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, '0.after'), 'x\n')
    }
    // Something else in the folder doesn't lose the turn its line.
    writeFileSync(join(t.chat.dir, 'changes', '.DS_Store'), '')
    const end = (key: string, text: string) => {
      t.rewrite(1, () => 'a\n', () => text)
      vi.mocked(fs.statSync).mockClear()
      expect(t.files.collect(t.chat, key)).toHaveLength(1)
      return vi.mocked(fs.statSync).mock.calls.length
    }
    expect(end('2027-1', 'b\n')).toBeGreaterThan(100)
    expect(end('2027-2', 'c\n')).toBeLessThan(10)
  })
})

describe('counting lines', () => {
  // How much a patch adds and removes, read off the patch itself.
  const inPatch = (before: string, after: string) => {
    const rows = unifiedPatch('f', before, after).split('\n').slice(4)
    return { added: rows.filter((row) => row.startsWith('+')).length, removed: rows.filter((row) => row.startsWith('-')).length }
  }

  it('gives what the patch shows, for any two texts', () => {
    let seed = 7
    const upTo = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n
    for (let i = 0; i < 2000; i++) {
      const words = 1 + upTo(12)
      const text = () => Array.from({ length: upTo(25) }, () => `line ${upTo(words)}\n`).join('')
      const [before, after] = [text(), text()]
      expect(countLines(before, after)).toEqual(inPatch(before, after))
    }
  })

  it('counts two texts more than 4,000 edits apart as all lines removed and added, and one edit fewer as they are', () => {
    // Two lines both sides share, too far apart to line up with everything else.
    const pair = (n: number) => ['a', 'b'].map((side) => lines(side, n / 2) + 'shared\n' + lines(`${side}2`, 1)) as [string, string]
    expect(countLines(...pair(3998))).toEqual({ added: 2000, removed: 2000 })
    expect(countLines(...pair(4000))).toEqual({ added: 2002, removed: 2002 })
    for (const n of [3998, 4000]) expect(countLines(...pair(n))).toEqual(inPatch(...pair(n)))
  })

  it('keeps no saved steps, which took 100 MB for one rewritten file', () => {
    const slice = vi.spyOn(Int32Array.prototype, 'slice')
    const shuffled = (step: number) => Array.from({ length: 997 }, (_, i) => `line ${(i * step) % 997}`).join('\n')
    expect(countLines(shuffled(1), shuffled(331)).added).toBeGreaterThan(500)
    expect(slice).not.toHaveBeenCalled()
    slice.mockRestore()
  })
})
