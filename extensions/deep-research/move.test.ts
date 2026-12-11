import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { ExtensionStorage } from '@kothar/extension-api'
import { MOVED_BACKUP, moveToSpaceFolders, openStore, RUNS_DIR, type StorePlaces } from './store.ts'

const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))

// Plain files under dir, as the host's storage keeps them.
const storageAt = (dir: string): ExtensionStorage => ({
  dir,
  read: (name) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8') : undefined),
  write(name, text) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), text)
  },
  append() {},
  remove: (name) => rmSync(join(dir, name), { force: true }),
  list: (folder) => {
    const at = join(dir, folder ?? '')
    if (!existsSync(at)) return []
    return readdirSync(at)
      .filter((name) => lstatSync(join(at, name)).isFile())
      .sort()
      .map((name) => ({ name, size: lstatSync(join(at, name)).size }))
  },
})

function garage(spaces: string[]) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-research-move-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const own = join(dir, 'extensions', 'deep-research')
  const places: StorePlaces = {
    own: storageAt(own),
    space: (id) => (spaces.includes(id) ? storageAt(join(dir, 'chats', id)) : undefined),
    every: () => spaces.map((id) => ({ chatId: id, storage: storageAt(join(dir, 'chats', id)) })),
  }
  const seed = (spaceId: string, runId: string) => {
    mkdirSync(join(own, 'runs', spaceId), { recursive: true })
    const run = { id: runId, spaceId, chatId: spaceId, question: `Q ${runId}`, depth: 'quick', phase: 'done', startedAt: '2026-11-01T10:00:00.000Z' }
    writeFileSync(join(own, 'runs', spaceId, `${runId}.json`), JSON.stringify(run))
    writeFileSync(join(own, 'runs', spaceId, `${runId}.md`), `# Q ${runId}`)
  }
  return { dir, own, places, seed }
}

it('moves each space’s runs into its own folder once, keeping the old ones as a backup', () => {
  const g = garage(['s1'])
  g.seed('s1', 'r1')
  // A space Kothar no longer has is left where it was.
  g.seed('gone', 'r2')
  moveToSpaceFolders(g.places)
  const at = join(g.dir, 'chats', 's1', RUNS_DIR)
  expect(readdirSync(at).sort()).toEqual(['r1.json', 'r1.md'])
  expect(existsSync(join(g.own, 'runs', 's1'))).toBe(false)
  expect(readdirSync(join(g.own, MOVED_BACKUP, 's1')).sort()).toEqual(['r1.json', 'r1.md'])
  expect(existsSync(join(g.own, 'runs', 'gone', 'r2.json'))).toBe(true)
  const store = openStore(g.places)
  expect(store.list('s1').map((r) => r.id)).toEqual(['r1'])
  expect(store.readReport('s1', 'r1')).toBe('# Q r1')
  expect(store.all().map((r) => r.id)).toEqual(['r1'])
  // Again: nothing more moves, nothing is lost.
  moveToSpaceFolders(g.places)
  expect(readdirSync(at).sort()).toEqual(['r1.json', 'r1.md'])
})

it('doesn’t overwrite runs a space already keeps in its folder', () => {
  const g = garage(['s1'])
  g.seed('s1', 'old')
  mkdirSync(join(g.dir, 'chats', 's1', RUNS_DIR), { recursive: true })
  writeFileSync(join(g.dir, 'chats', 's1', RUNS_DIR, 'new.json'), '{}')
  moveToSpaceFolders(g.places)
  expect(readdirSync(join(g.dir, 'chats', 's1', RUNS_DIR))).toEqual(['new.json'])
  expect(existsSync(join(g.own, 'runs', 's1', 'old.json'))).toBe(true)
})
