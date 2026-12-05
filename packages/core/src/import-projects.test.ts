// Import projects: which folders the engines' history suggests, and which it leaves out.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { localMachine } from './machine.ts'
import { MAX_SUGGESTIONS, openImportProjects, promptedFolders } from './import-projects.ts'
import type { Adapter, RecentFolder } from './shared.ts'

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

const newHome = () => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-import-')))
  roots.push(home)
  return home
}
const folder = (path: string, git = false) => {
  mkdirSync(git ? join(path, '.git') : path, { recursive: true })
  return path
}
const at = (n: number) => new Date(n * 1000).toISOString()
const fakeAdapter = createFakeAdapter()
const engine = (id: string, folders: RecentFolder[] | (() => Promise<RecentFolder[]>)): Adapter => ({
  ...fakeAdapter,
  id,
  userSetup: async () => ({ recentFolders: typeof folders === 'function' ? await folders() : folders }),
})

function suggester(home: string, adapters: Adapter[], extra: { spaces?: string[]; kothar?: string[]; temporary?: string[]; platform?: NodeJS.Platform } = {}) {
  return openImportProjects({
    adapters: () => adapters,
    machine: localMachine,
    home,
    platform: extra.platform ?? 'linux',
    kothar: () => extra.kothar ?? [],
    spaceFolders: () => extra.spaces ?? [],
    temporary: extra.temporary ?? [],
  }).suggest
}

describe('Import projects suggestions', () => {
  it('joins the engines’ folders newest first, with their engines and whether each is a git repo', async () => {
    const home = newHome()
    const app = folder(join(home, 'code', 'app'), true)
    const notes = folder(join(home, 'notes'))
    const suggest = suggester(home, [
      engine('claude-code', [{ path: app, at: at(10) }, { path: notes, at: at(30) }]),
      engine('codex', [{ path: app, at: at(20) }]),
      { ...fakeAdapter, id: 'none' },
    ])
    expect(await suggest()).toEqual([
      { path: notes, name: 'notes', engines: ['claude-code'], at: at(30), git: false },
      { path: app, name: 'app', engines: ['claude-code', 'codex'], at: at(20), git: true },
    ])
  })

  it('leaves out home, /, gone folders, spaces and what’s inside them, Kothar’s folders and temp folders', async () => {
    const home = newHome()
    const space = folder(join(home, 'space'), true)
    const work = folder(join(home, 'kothar-work'))
    const kept = folder(join(home, 'kept'), true)
    const suggest = suggester(
      home,
      [
        engine('claude-code', [
          { path: home, at: at(9) },
          { path: '/', at: at(9) },
          { path: join(home, 'gone'), at: at(9) },
          { path: space, at: at(9) },
          { path: folder(join(space, 'pkg')), at: at(9) },
          { path: folder(join(work, 'abc', 'checkout')), at: at(9) },
          { path: folder(join(home, 'scratch', 'x')), at: at(9) },
          { path: kept, at: at(1) },
        ]),
      ],
      { spaces: [space], kothar: [work], temporary: [join(home, 'scratch')] },
    )
    expect((await suggest()).map((s) => s.path)).toEqual([kept])
  })

  it('folds a folder inside another suggestion into it', async () => {
    const home = newHome()
    const repo = folder(join(home, 'repo'), true)
    const pkg = folder(join(repo, 'packages', 'ui'))
    const suggest = suggester(home, [engine('claude-code', [{ path: repo, at: at(1) }]), engine('pi', [{ path: pkg, at: at(5) }])])
    expect(await suggest()).toEqual([{ path: repo, name: 'repo', engines: ['claude-code', 'pi'], at: at(5), git: true }])
  })

  it('on macOS, doesn’t look inside Documents, Desktop or Downloads, so no permission prompt shows', async () => {
    const home = newHome()
    const guarded = join(home, 'Documents', 'projects', 'site')
    const suggest = suggester(
      home,
      [engine('claude-code', [{ path: guarded, at: at(2) }, { path: join(home, 'Desktop'), at: at(1) }])],
      { platform: 'darwin' },
    )
    // The folder doesn't exist, but it isn't looked at: suggested with git unknown. Desktop itself isn't a project.
    expect(await suggest()).toEqual([{ path: guarded, name: 'site', engines: ['claude-code'], at: at(2) }])
    expect(promptedFolders(home, 'linux')).toEqual([])
  })

  it('keeps going when an engine’s history fails, and caps the list', async () => {
    const home = newHome()
    const many = Array.from({ length: MAX_SUGGESTIONS + 5 }, (_, i) => ({ path: folder(join(home, `p${i}`)), at: at(i + 1) }))
    const suggest = suggester(home, [engine('broken', () => Promise.reject(new Error('boom'))), engine('codex', many)])
    const folders = await suggest()
    expect(folders).toHaveLength(MAX_SUGGESTIONS)
    expect(folders[0]!.name).toBe(`p${MAX_SUGGESTIONS + 4}`)
  })
})
