import type { CompletionRequest, ExtensionContext, ExtensionStorage } from '@kothar/extension-api'
import { describe, expect, it } from 'vitest'
import { LEARNED_FILE, readLines } from './learned.ts'
import { SORT_INSTRUCTIONS } from './learned-prompts.ts'
import { learnedUpgrade, UPGRADE_BACKUP_FILE } from './upgrade.ts'

const OLD = ['- Always stack PRs (from 1)', '- Stack every PR on the open stack (from 2)', '- Keep every screen calm (from 3)', '- Never merge PRs (from 4)'].join('\n') + '\n'

// Sorts each line by its words, then merges the two stacking rules into one; the cheap model as a script.
const model = (request: CompletionRequest) => {
  const lines = [...request.prompt.matchAll(/^- (.*?) \(from ([\d, ]+)\)$/gm)].map(([, text, from]) => ({ text: text!, from: from!.split(', ').map(Number) }))
  if (request.system.startsWith(SORT_INSTRUCTIONS)) return JSON.stringify({ lines: lines.map((l) => ({ ...l, topic: /PR/.test(l.text) ? 'PRs & git' : 'Design' })) })
  const covered = request.prompt.includes('<instructions>') ? lines.filter((l) => /merge/i.test(l.text)).map((l) => ({ text: l.text })) : []
  if (request.prompt.includes('<topic>PRs & git</topic>')) {
    const stacking = lines.filter((l) => /stack/i.test(l.text))
    const rest = lines.filter((l) => !/stack/i.test(l.text) && !covered.some((c) => c.text === l.text))
    return JSON.stringify({ lines: [{ text: 'Every new PR goes on top of the open stack', from: stacking.flatMap((l) => l.from) }, ...rest], covered })
  }
  return JSON.stringify({ lines })
}

function setup(files: Record<string, string>, options: { global?: string; fail?: boolean } = {}) {
  const storage: ExtensionStorage = {
    dir: '/tmp/none',
    read: (name: string) => files[name],
    write: (name: string, text: string) => void (files[name] = text),
    append: (name: string, text: string) => void (files[name] = (files[name] ?? '') + text),
    remove: (name: string) => void delete files[name],
    list: () => Object.keys(files),
  } as unknown as ExtensionStorage
  const calls: string[] = []
  const changed: string[] = []
  const context = { values: {}, host: { now: () => new Date('2026-12-08T10:00:00Z') } } as unknown as ExtensionContext
  const upgrade = learnedUpgrade({
    storage: () => storage,
    complete: async (_context, request) => {
      calls.push(request.system.split('\n')[0]!)
      if (options.fail) throw new Error('Rate limited')
      return model(request)
    },
    global: () => options.global ?? '',
    changed: (_context, spaceId) => void changed.push(spaceId),
  })
  return { files, storage, upgrade, context, calls, changed }
}

describe('Memory’s first upgrade: Learned sorted into topics', () => {
  it('is waiting only where rules have no topic yet, and makes no model call to tell', () => {
    const t = setup({ [LEARNED_FILE]: OLD })
    expect(t.upgrade.pending!({ spaceId: 's1' }, t.context)).toBe(true)
    expect(t.calls).toEqual([])
    const sorted = setup({ [LEARNED_FILE]: '## PRs & git\n- Always stack PRs (from 1)\n' })
    expect(sorted.upgrade.pending!({ spaceId: 's1' }, sorted.context)).toBe(false)
    expect(setup({}).upgrade.pending!({ spaceId: 's1' }, setup({}).context)).toBe(false)
  })

  it('sorts, merges and drops what the user’s instructions say, at once, with a backup that Undo puts back', async () => {
    const t = setup({ [LEARNED_FILE]: OLD }, { global: 'Never merge pull requests.' })
    expect(await t.upgrade.run({ spaceId: 's1' }, t.context, () => undefined)).toEqual({ changed: true })
    expect(t.files[UPGRADE_BACKUP_FILE]).toBe(OLD)
    const lines = readLines(t.storage)
    expect(lines.every((l) => l.topic)).toBe(true)
    expect(lines.map((l) => l.text)).toEqual(expect.arrayContaining(['Every new PR goes on top of the open stack', 'Keep every screen calm']))
    expect(lines.some((l) => /merge/i.test(l.text))).toBe(false)
    // No preview left waiting for Keep.
    expect(Object.keys(t.files).some((name) => name.includes('tidy.json'))).toBe(false)
    expect(t.calls).toHaveLength(3)
    expect(t.changed).toEqual(['s1'])

    await t.upgrade.undo!({ spaceId: 's1' }, t.context)
    expect(t.files[LEARNED_FILE]).toBe(OLD)
  })

  it('keeps the rules merged with one that is forgotten while it runs, and not that one', async () => {
    const t = setup({ [LEARNED_FILE]: OLD })
    const run = t.upgrade.run({ spaceId: 's1' }, t.context, () => undefined)
    t.files[LEARNED_FILE] = OLD.replace('- Stack every PR on the open stack (from 2)\n', '')
    await run
    const left = ['Always stack PRs', 'Keep every screen calm', 'Never merge PRs']
    expect(readLines(t.storage).map((l) => l.text).sort()).toEqual(left)
    // Nor does Undo bring it back.
    await t.upgrade.undo!({ spaceId: 's1' }, t.context)
    expect(readLines(t.storage).map((l) => l.text).sort()).toEqual(left)
  })

  it('writes nothing when a model call fails, so the update is tried again whole', async () => {
    const t = setup({ [LEARNED_FILE]: OLD }, { fail: true })
    await expect(t.upgrade.run({ spaceId: 's1' }, t.context, () => undefined)).rejects.toThrow('model call failed')
    expect(t.files[LEARNED_FILE]).toBe(OLD)
    expect(t.files[UPGRADE_BACKUP_FILE]).toBeUndefined()
  })

  it('says nothing changed for a list already sorted', async () => {
    const t = setup({ [LEARNED_FILE]: '## PRs & git\n- Always stack PRs (from 1)\n' })
    expect(await t.upgrade.run({ spaceId: 's1' }, t.context, () => undefined)).toEqual({ changed: false })
    expect(t.calls).toEqual([])
  })
})
