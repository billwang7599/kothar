import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ChatInfo, WorkerBranch } from './shared.ts'
import { spaceDetailOf } from './space-detail.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const spaceWith = (change: Partial<ChatInfo> = {}): ChatInfo => ({ id: 's1', name: 'Trip', engine: 'fake', folders: [], files: [], archived: false, createdAt: '2026-01-01T00:00:00.000Z', ...change })

describe("a space's detail", () => {
  it('says which of its folders are git repos, and leaves out what it does not have', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-space-')))
    dirs.push(root)
    mkdirSync(join(root, 'repo', '.git'), { recursive: true })
    expect(spaceDetailOf(spaceWith({ folders: [join(root, 'repo'), root] }), 'worktree')).toEqual({
      id: 's1',
      name: 'Trip',
      folders: [
        { path: join(root, 'repo'), git: true },
        { path: root, git: false },
      ],
      checkouts: [],
    })
  })

  it('lists a worktree only while the folder is worked on in one, by its own pick or the setting', () => {
    const space = spaceWith({
      worktrees: { '/a': { path: '/work/a', branch: 'kothar/a', from: 'main' }, '/b': { path: '/work/b', branch: 'kothar/b' } },
      gitModes: { '/b': 'folder' },
    })
    expect(spaceDetailOf(space, 'worktree').checkouts).toEqual([{ folder: '/a', path: '/work/a', branch: 'kothar/a', from: 'main' }])
    expect(spaceDetailOf(space, 'folder').checkouts).toEqual([])
  })

  it("lists each subagent's worktrees, with where each one lands from its own folder's count", () => {
    const repo = (folder: string) => ({ folder, path: `/work/w1${folder}`, branch: 'kothar/fix', into: 'main' })
    const branch = {
      name: 'Fix the login',
      createdAt: '2026-01-01T00:00:00.000Z',
      state: 'review',
      repos: [repo('/a'), repo('/b')],
      changes: [{ folder: '/b', from: 'abc', head: 'feature/login', pr: 12 }],
    } as unknown as WorkerBranch
    const [a, b] = spaceDetailOf(spaceWith({ workerBranches: { w1: branch } }), 'folder').workerCheckouts!
    expect(a).toEqual({ folder: '/a', path: '/work/w1/a', branch: 'kothar/fix', from: 'main', worker: 'w1', name: 'Fix the login', state: 'review' })
    expect(b).toMatchObject({ folder: '/b', countFrom: 'abc', head: 'feature/login', pr: 12 })
  })

  it('shortens a name saved long, keeping the whole of it in about', () => {
    const long = 'Go through every page of the settings and check that each one still opens and saves what it should'
    const branch = { name: long, createdAt: '', state: 'working', repos: [{ folder: '/a', path: '/w', branch: 'b', into: 'main' }] } as WorkerBranch
    const [only] = spaceDetailOf(spaceWith({ workerBranches: { w1: branch } }), 'folder').workerCheckouts!
    expect(only!.about).toBe(long)
    expect(long.startsWith(only!.name.replace('…', ''))).toBe(true)
  })
})
