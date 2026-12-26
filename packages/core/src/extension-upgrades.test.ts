import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionContext, ExtensionUpgrade } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { joinTitles, openUpgrades, RUN_ATTEMPTS, UPGRADES_FILE, upgradesOf } from './extension-upgrades.ts'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

// A garage with two spaces, each with a list that the upgrade below "sorts" (a file per space), and a fake clock and
// timers the test runs by hand.
function setup(steps: ExtensionUpgrade[], options: { on?: boolean } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-upgrades-')))
  dirs.push(garage)
  const spaces = ['s1', 's2'].map((id) => ({ id, dir: join(garage, 'chats', id) }))
  for (const space of spaces) mkdirSync(space.dir, { recursive: true })
  const extension: Extension = { id: 'test', name: 'Test', description: '', enabledByDefault: true, upgrades: steps }
  const timers: { run: () => void; ms: number }[] = []
  const errors: string[] = []
  let changes = 0
  let on = options.on ?? true
  const deps = {
    garage,
    extensions: () => [extension],
    spaces: () => spaces,
    isOn: () => on,
    contextOf: () => ({ values: {}, host: {} }) as unknown as ExtensionContext,
    changed: () => void changes++,
    error: (_: Extension, error: unknown) => void errors.push(String(error)),
    now: () => new Date('2026-12-08T10:00:00Z'),
    later: (run: () => void, ms: number) => void timers.push({ run, ms }),
  }
  const upgrades = openUpgrades(deps)
  const file = () => JSON.parse(readFileSync(join(garage, 'extensions', 'test', UPGRADES_FILE), 'utf8'))
  const spaceFile = (id: string) => JSON.parse(readFileSync(join(garage, 'chats', id, 'test', UPGRADES_FILE), 'utf8'))
  return {
    garage,
    extension,
    upgrades,
    timers,
    errors,
    file,
    spaceFile,
    spaces,
    changes: () => changes,
    setOn: (value: boolean) => void (on = value),
    // A second Kothar on the same garage: what's on disk is all it knows.
    reopen: () => openUpgrades(deps),
  }
}

// An upgrade that records where it ran, and can be undone.
function step(log: string[], extra: Partial<ExtensionUpgrade> = {}): ExtensionUpgrade {
  return {
    version: 1,
    title: 'Sort the list into topics',
    done: 'List sorted into topics',
    per: 'space',
    run: ({ spaceId }) => void log.push(`run ${spaceId}`),
    undo: ({ spaceId }) => void log.push(`undo ${spaceId}`),
    ...extra,
  }
}

describe('extension upgrades', () => {
  it('waits for Update: nothing runs on its own, in each space, at load or start', () => {
    const log: string[] = []
    const t = setup([step(log)])
    t.upgrades.started(t.extension)
    expect(t.upgrades.infoOf(t.extension)).toEqual({ status: 'available', version: 1, title: 'Sort the list into topics' })
    expect(log).toEqual([])
    expect(t.timers).toEqual([])
  })

  it('runs once in each place when the user clicks Update, and never again, even after a restart', async () => {
    const log: string[] = []
    const t = setup([step(log)])
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual(['run s1', 'run s2'])
    expect(t.spaceFile('s1')).toEqual({ done: 1 })
    expect(t.upgrades.infoOf(t.extension)).toEqual({ status: 'done', title: 'List sorted into topics', undo: true })
    await t.upgrades.act(t.extension, 'run')
    const again = t.reopen()
    again.started(t.extension)
    await again.act(t.extension, 'run')
    expect(log).toEqual(['run s1', 'run s2'])
  })

  it('runs each waiting version in order, and once-for-Kothar ones once, recorded in the extension’s folder', async () => {
    const log: string[] = []
    const t = setup([
      step(log, { version: 2, title: 'Merge repeats', done: 'Repeats merged', per: undefined, run: () => void log.push('two') }),
      step(log),
    ])
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'available', version: 2, title: 'Sort the list into topics and merge repeats' })
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual(['run s1', 'run s2', 'two'])
    expect(t.file()).toMatchObject({ kothar: 2 })
  })

  it('offers nothing where pending says there is nothing to do, and marks those places done when it runs', async () => {
    const log: string[] = []
    const t = setup([step(log, { pending: ({ spaceId }) => spaceId === 's2' })])
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'available' })
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual(['run s2'])
    expect(t.spaceFile('s1')).toEqual({ done: 1 })
    const none = setup([step(log, { pending: () => false })])
    expect(none.upgrades.infoOf(none.extension)).toEqual({ status: 'current' })
  })

  it('a new space starts with every version done', () => {
    const log: string[] = []
    const t = setup([step(log, { pending: ({ spaceId }) => spaceId === 's3' })])
    const dir = join(t.garage, 'chats', 's3')
    t.spaces.push({ id: 's3', dir })
    t.upgrades.spaceCreated(dir)
    expect(t.spaceFile('s3')).toEqual({ done: 1 })
    expect(t.upgrades.infoOf(t.extension)).toEqual({ status: 'current' })
  })

  it('Not now hides the tab’s notice for that version only; Settings still offers it', async () => {
    const log: string[] = []
    const t = setup([step(log)])
    t.upgrades.act(t.extension, 'decline')
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'available', version: 1, muted: true })
    // A later version waits: offered again.
    t.extension.upgrades = [step(log), step(log, { version: 2, title: 'Merge repeats', done: 'Merged' })]
    const later = t.reopen()
    expect(later.infoOf(t.extension)).toMatchObject({ status: 'available', version: 2 })
    expect(later.infoOf(t.extension)).not.toHaveProperty('muted')
  })

  it('a run that throws keeps the places it finished, tries again later, then shows the error with Try again', async () => {
    const log: string[] = []
    let failures = RUN_ATTEMPTS
    const t = setup([
      step(log, {
        run: ({ spaceId }) => {
          if (spaceId === 's2' && failures-- > 0) throw new Error('The model is busy')
          log.push(`run ${spaceId}`)
        },
      }),
    ])
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual(['run s1'])
    expect(t.spaceFile('s1')).toEqual({ done: 1 })
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'running', progress: 'Trying again shortly' })
    // Tried again after a wait, longer each time.
    expect(t.timers.map((timer) => timer.ms)).toEqual([30_000])
    t.timers.shift()!.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.timers.map((timer) => timer.ms)).toEqual([120_000])
    t.timers.shift()!.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(t.timers).toEqual([])
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'failed', error: 'The model is busy' })
    // Try again: s1 isn't run twice.
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual(['run s1', 'run s2'])
    expect(t.upgrades.infoOf(t.extension)).toMatchObject({ status: 'done', undo: true })
    expect(t.file()).not.toHaveProperty('failed')
  })

  it('carries on a failed run the user started at the next start, after its wait', async () => {
    const log: string[] = []
    let fail = true
    const t = setup([
      step(log, {
        run: ({ spaceId }) => {
          if (fail) throw new Error('Offline')
          log.push(`run ${spaceId}`)
        },
      }),
    ])
    await t.upgrades.act(t.extension, 'run')
    fail = false
    t.timers.splice(0)
    const again = t.reopen()
    again.started(t.extension)
    expect(t.timers).toHaveLength(1)
    t.timers[0]!.run()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(log).toEqual(['run s1', 'run s2'])
  })

  it('Undo puts back what changed, only where it changed; places with nothing to change get no Undo', async () => {
    const log: string[] = []
    const t = setup([step(log, { run: ({ spaceId }) => (log.push(`run ${spaceId}`), { changed: spaceId === 's1' }) })])
    await t.upgrades.act(t.extension, 'run')
    await t.upgrades.act(t.extension, 'undo')
    expect(log).toEqual(['run s1', 'run s2', 'undo s1'])
    expect(t.upgrades.infoOf(t.extension)).toEqual({ status: 'current' })
    // Undone, it's still done: not offered again.
    expect(t.spaceFile('s2')).toEqual({ done: 1 })
    const quiet = setup([step(log, { run: () => ({ changed: false }) })])
    await quiet.upgrades.act(quiet.extension, 'run')
    expect(quiet.upgrades.infoOf(quiet.extension)).toEqual({ status: 'current' })
  })

  it('"Updated" shows until OK, or until the next start once a window showed it', async () => {
    const log: string[] = []
    const t = setup([step(log)])
    await t.upgrades.act(t.extension, 'run')
    // Not seen: still there after a restart.
    const second = t.reopen()
    second.started(t.extension)
    expect(second.infoOf(t.extension)).toMatchObject({ status: 'done' })
    second.act(t.extension, 'seen')
    expect(second.infoOf(t.extension)).toMatchObject({ status: 'done' })
    const third = t.reopen()
    third.started(t.extension)
    expect(third.infoOf(t.extension)).toEqual({ status: 'current' })

    const u = setup([step(log)])
    await u.upgrades.act(u.extension, 'run')
    u.upgrades.act(u.extension, 'dismiss')
    expect(u.upgrades.infoOf(u.extension)).toEqual({ status: 'current' })
  })

  it('offers nothing while the extension is off, and runs nothing', async () => {
    const log: string[] = []
    const t = setup([step(log)], { on: false })
    expect(t.upgrades.infoOf(t.extension)).toBeUndefined()
    await t.upgrades.act(t.extension, 'run')
    expect(log).toEqual([])
    expect(existsSync(join(t.garage, 'chats', 's1', 'test'))).toBe(false)
  })

  describe('with a damaged file', () => {
    const folderOf = (t: ReturnType<typeof setup>, space?: string) => (space ? join(t.garage, 'chats', space, 'test') : join(t.garage, 'extensions', 'test'))
    const damage = (t: ReturnType<typeof setup>, text: string, space?: string) => writeFileSync(join(folderOf(t, space), UPGRADES_FILE), text)
    const asides = (t: ReturnType<typeof setup>, space?: string) =>
      readdirSync(folderOf(t, space)).filter((name) => name.startsWith(`${UPGRADES_FILE}.damaged-`)).map((name) => readFileSync(join(folderOf(t, space), name), 'utf8'))
    const once = (log: string[], extra: Partial<ExtensionUpgrade> = {}) => step(log, { per: undefined, run: () => void log.push('once'), ...extra })

    it.each(['{"done":', '[1]', '{"done":"1"}'])('a space’s (%s) is moved aside, and an upgrade that can’t tell whether it ran isn’t run again', async (text) => {
      const log: string[] = []
      const t = setup([step(log)])
      await t.upgrades.act(t.extension, 'run')
      t.upgrades.act(t.extension, 'dismiss')
      damage(t, text, 's1')
      for (const start of [1, 2]) expect([start, t.reopen().infoOf(t.extension)]).toEqual([start, { status: 'current' }])
      expect(asides(t, 's1')).toEqual([text])
      await t.reopen().act(t.extension, 'run')
      expect(log).toEqual(['run s1', 'run s2'])
      // A later version is offered as ever, there too.
      t.extension.upgrades = [step(log), step(log, { version: 2 })]
      log.length = 0
      await t.reopen().act(t.extension, 'run')
      expect(log).toEqual(['run s1', 'run s2'])
      expect(t.spaceFile('s1')).toMatchObject({ done: 2 })
    })

    it('goes by pending where the upgrade has one', async () => {
      const log: string[] = []
      let left = true
      const t = setup([step(log, { pending: ({ spaceId }) => left && spaceId === 's1' })])
      await t.upgrades.act(t.extension, 'run')
      t.upgrades.act(t.extension, 'dismiss')
      damage(t, '', 's1')
      expect(t.reopen().infoOf(t.extension)).toMatchObject({ status: 'available', version: 1 })
      left = false
      expect(t.reopen().infoOf(t.extension)).toEqual({ status: 'current' })
    })

    it.each(['{"kothar":1,"la', '{"last":{"versions":3}}'])('the extension’s own (%s) is moved aside; what ran once isn’t run again', async (text) => {
      const log: string[] = []
      const t = setup([once(log)])
      await t.upgrades.act(t.extension, 'run')
      damage(t, text)
      const again = t.reopen()
      again.started(t.extension)
      expect(again.infoOf(t.extension)).toEqual({ status: 'current' })
      await again.act(t.extension, 'run')
      expect(log).toEqual(['once'])
      expect(asides(t)).toEqual([text])
    })

    it.skipIf(process.getuid?.() === 0)('one that can’t be read just now is left alone, and nothing runs where it couldn’t be recorded', async () => {
      const log: string[] = []
      const t = setup([step(log), once(log, { version: 2 })])
      await t.upgrades.act(t.extension, 'run')
      const [own, space] = [join(folderOf(t), UPGRADES_FILE), join(folderOf(t, 's1'), UPGRADES_FILE)]
      const was = [readFileSync(own, 'utf8'), readFileSync(space, 'utf8')]
      log.length = 0
      chmodSync(own, 0)
      await t.reopen().act(t.extension, 'run')
      expect(t.errors).toEqual([expect.stringContaining(`can't read ${own}`)])
      chmodSync(own, 0o600)
      chmodSync(space, 0)
      const again = t.reopen()
      await again.act(t.extension, 'run')
      expect(again.infoOf(t.extension)).toMatchObject({ status: 'running' })
      chmodSync(space, 0o600)
      expect(log).toEqual([])
      expect(readFileSync(space, 'utf8')).toBe(was[1])
      expect(JSON.parse(readFileSync(own, 'utf8'))).toMatchObject({ kothar: 2, failed: { error: expect.stringContaining(`can't read ${space}`) } })
      expect(t.reopen().infoOf(t.extension)).toMatchObject({ status: 'done' })
      expect(was[0]).toContain('"kothar": 2')
    })
  })

  it('checks the list: whole rising versions, titles and a run', () => {
    const base = { title: 'A', done: 'B', run: () => undefined }
    const of = (upgrades: unknown) => () => upgradesOf({ id: 'x', name: 'X', description: '', enabledByDefault: true, upgrades } as Extension)
    expect(of([{ ...base, version: 0 }])).toThrow('whole number')
    expect(of([{ ...base, version: 1 }, { ...base, version: 1 }])).toThrow('Two upgrades')
    expect(of([{ version: 1, done: 'B', run: base.run }])).toThrow('title')
    expect(of([{ ...base, version: 2 }, { ...base, version: 1 }])().map((s) => s.version)).toEqual([1, 2])
    expect(joinTitles(['Sort rules', 'Merge repeats', 'Drop old ones'])).toBe('Sort rules, merge repeats and drop old ones')
  })
})
