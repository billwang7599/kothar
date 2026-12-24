import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openCheckouts } from './checkouts.ts'
import { localMachine } from './machine.ts'
import type { ChatInfo, Machine, WorkerBranch } from './shared.ts'
import { changesText, openWorkerCheckouts, type PullRequestOf, totalsOf, workerWorkDirOf } from './worker-checkouts.ts'

const temps: string[] = []
afterEach(() => temps.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))
const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-worker-checkouts-')))
  temps.push(dir)
  return dir
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], {
    encoding: 'utf8',
  }).trim()
const gitRepo = (dir: string) => {
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  writeFileSync(join(dir, 'README.md'), 'one\ntwo\nthree\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}
const commitFile = (dir: string, file: string, text = `${file}\n`) => {
  writeFileSync(join(dir, file), text)
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', `add ${file}`)
}
// Two branches waiting for review, one on the other, pushed: ux/one adds one.txt and two.txt, ux/two then three.txt.
const stackIn = (dir: string, from = 'HEAD') => {
  git(dir, 'switch', '-q', '-c', 'ux/one', from)
  commitFile(dir, 'one.txt')
  commitFile(dir, 'two.txt')
  git(dir, 'switch', '-q', '-c', 'ux/two')
  commitFile(dir, 'three.txt')
  git(dir, 'push', '-q', 'origin', 'ux/one', 'ux/two')
}
const branchesOf = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')

type Space = { info: ChatInfo }
const worker = (id: string, name = 'Fix the bug') => ({ info: { id, name } })

// A space with one git folder checked out in its work folder, and the worker checkouts over it, in plain test state.
async function setup({ machine = localMachine, ...options }: { pullRequestOf?: PullRequestOf; machine?: Machine } = {}) {
  const root = tempDir()
  const repo = gitRepo(join(root, 'repo'))
  // Its remote, as GitHub would be: where branches sent for review are pushed.
  git(root, 'init', '-q', '--bare', 'origin.git')
  git(repo, 'remote', 'add', 'origin', join(root, 'origin.git'))
  git(repo, 'push', '-q', 'origin', 'main')
  const workDir = join(root, 'work', 'abc123')
  mkdirSync(workDir, { recursive: true })
  const space: Space = { info: { id: 'abc123', name: 'My Space', folders: [repo], files: [], workDir } as unknown as ChatInfo }
  const spaceCheckouts = openCheckouts<Space>({
    machine: localMachine,
    saveWorktrees: (s, worktrees) => {
      s.info.worktrees = worktrees
    },
  })
  const { worktree: spaceTree } = await spaceCheckouts.checkoutOf(space, repo, workDir, false)
  const workers = openWorkerCheckouts<Space>({
    machine,
    now: () => new Date('2026-11-26T12:00:00Z'),
    saveBranches: (s, branches) => {
      if (branches) s.info.workerBranches = branches
      else delete s.info.workerBranches
    },
    ...options,
  })
  const checkout = (id: string, name?: string) => workers.checkoutOf(space, worker(id, name), repo, spaceTree, workerWorkDirOf(workDir, id))
  return { root, repo, workDir, space, spaceTree, workers, checkout }
}

describe('subagent checkouts', () => {
  it("makes a subagent's own worktree on a branch of its own from the space checkout's commit, once", async () => {
    const { repo, workDir, space, spaceTree, checkout } = await setup()
    writeFileSync(join(spaceTree.path, 'space.txt'), 'space\n')
    git(spaceTree.path, 'add', '-A')
    git(spaceTree.path, 'commit', '-q', '-m', 'space work')

    const first = await checkout('w1')
    expect(first.made).toBe(true)
    expect(first.worktree.path).toBe(join(workDir, 'workers', 'w1', 'repo'))
    expect(first.worktree.branch).toBe('kothar-subagent/my-space/w1-fix-the-bug')
    expect(first.worktree.from).toBe(spaceTree.branch)
    // From the space checkout's commit, not the folder's.
    expect(existsSync(join(first.worktree.path, 'space.txt'))).toBe(true)
    const entry = space.info.workerBranches!.w1!
    expect(entry).toMatchObject({ name: 'Fix the bug', state: 'working', repos: [{ folder: repo, into: spaceTree.branch }] })
    expect(entry.repos[0]!.base).toBe(git(spaceTree.path, 'rev-parse', 'HEAD'))

    const again = await checkout('w1')
    expect(again).toEqual({ worktree: first.worktree, made: false })
  })

  it('gives two subagents separate worktrees and branches', async () => {
    const { repo, checkout } = await setup()
    const a = await checkout('w1', 'Same task')
    const b = await checkout('w2', 'Same task')
    expect(a.worktree.path).not.toBe(b.worktree.path)
    expect(a.worktree.branch).not.toBe(b.worktree.branch)
    expect(branchesOf(repo)).toEqual(expect.arrayContaining([a.worktree.branch, b.worktree.branch]))
  })

  it('a subagent that changed nothing leaves no worktree, branch or entry once it goes', async () => {
    const { repo, space, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    expect(await workers.settle(space, 'w1')).toBeUndefined()
    expect(existsSync(worktree.path)).toBe(false)
    expect(branchesOf(repo)).not.toContain(worktree.branch)
    expect(space.info.workerBranches).toBeUndefined()
  })

  it("a subagent's changes, committed and not, wait for review once it goes", async () => {
    const { repo, space, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    writeFileSync(join(worktree.path, 'README.md'), 'one\nTWO\nthree\nfour\n')
    git(worktree.path, 'commit', '-q', '-am', 'edit')
    writeFileSync(join(worktree.path, 'new.txt'), 'new\n')

    const summed = await workers.summarize(space, 'w1')
    const from = summed!.repos[0]!.base
    expect(summed!.changes).toEqual([{ folder: repo, files: 2, added: 2, removed: 1, uncommitted: 1, commits: 1, from }])
    expect(changesText(summed!)).toEqual([
      `- ${repo}: 2 files changed (+2 −1), 1 commit, 1 uncommitted, on branch ${worktree.branch} (into ${summed!.repos[0]!.into})`,
    ])

    const settled = await workers.settle(space, 'w1')
    expect(settled!.state).toBe('review')
    expect(totalsOf(settled!.changes)).toMatchObject({ files: 2, commits: 1 })
    expect(existsSync(worktree.path)).toBe(true)
  })

  it("merges a subagent's branch into the space's, committing what it left first, and cleans up", async () => {
    const { repo, space, spaceTree, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    writeFileSync(join(worktree.path, 'a.txt'), 'a\n')
    git(worktree.path, 'add', '-A')
    git(worktree.path, 'commit', '-q', '-m', 'a')
    writeFileSync(join(worktree.path, 'b.txt'), 'b\n')
    await workers.settle(space, 'w1')

    const result = await workers.merge(space, 'w1', 'merge')
    expect(result).toEqual({ merged: [repo], conflicts: [], unchanged: [], into: [spaceTree.branch] })
    expect(readFileSync(join(spaceTree.path, 'a.txt'), 'utf8')).toBe('a\n')
    expect(readFileSync(join(spaceTree.path, 'b.txt'), 'utf8')).toBe('b\n')
    expect(git(spaceTree.path, 'log', '-1', '--format=%s')).toBe('Merge subagent "Fix the bug"')
    expect(git(spaceTree.path, 'status', '--porcelain')).toBe('')
    expect(existsSync(worktree.path)).toBe(false)
    expect(branchesOf(repo)).not.toContain(worktree.branch)
    expect(space.info.workerBranches).toBeUndefined()
  })

  it('squashes a subagent’s commits into one on the space’s branch', async () => {
    const { space, spaceTree, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    for (const name of ['a', 'b']) {
      writeFileSync(join(worktree.path, `${name}.txt`), `${name}\n`)
      git(worktree.path, 'add', '-A')
      git(worktree.path, 'commit', '-q', '-m', name)
    }
    const before = Number(git(spaceTree.path, 'rev-list', '--count', 'HEAD'))
    await workers.settle(space, 'w1')
    await workers.merge(space, 'w1', 'squash')
    expect(Number(git(spaceTree.path, 'rev-list', '--count', 'HEAD'))).toBe(before + 1)
    expect(git(spaceTree.path, 'log', '-1', '--format=%s')).toBe('Fix the bug')
    expect(existsSync(join(spaceTree.path, 'b.txt'))).toBe(true)
  })

  for (const how of ['merge', 'squash'] as const) {
    it(`leaves a conflicting ${how} undone and reports the files`, async () => {
      const { repo, space, spaceTree, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      writeFileSync(join(worktree.path, 'README.md'), 'worker\n')
      git(worktree.path, 'commit', '-q', '-am', 'subagent edit')
      writeFileSync(join(spaceTree.path, 'README.md'), 'space\n')
      git(spaceTree.path, 'commit', '-q', '-am', 'space edit')
      await workers.settle(space, 'w1')

      const result = await workers.merge(space, 'w1', how)
      expect(result.merged).toEqual([])
      expect(result.conflicts).toEqual([{ folder: repo, files: ['README.md'] }])
      // The space's checkout is as it was, and the worker's branch waits.
      expect(git(spaceTree.path, 'status', '--porcelain')).toBe('')
      expect(readFileSync(join(spaceTree.path, 'README.md'), 'utf8')).toBe('space\n')
      expect(space.info.workerBranches!.w1!.state).toBe('review')
      expect(existsSync(worktree.path)).toBe(true)
    })
  }

  it('refuses to merge while the subagent runs, or into a space checkout with uncommitted changes', async () => {
    const { space, spaceTree, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    writeFileSync(join(worktree.path, 'a.txt'), 'a\n')
    await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/still running/)
    await workers.settle(space, 'w1')
    writeFileSync(join(spaceTree.path, 'README.md'), 'dirty\n')
    await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/uncommitted changes/)
    expect(space.info.workerBranches!.w1).toBeDefined()
  })

  it('discards a subagent’s worktree and branch, and keep leaves them', async () => {
    const { repo, space, workers, checkout } = await setup()
    const one = await checkout('w1')
    const two = await checkout('w2', 'Other')
    for (const { worktree } of [one, two]) writeFileSync(join(worktree.path, 'x.txt'), 'x\n')
    await workers.settle(space, 'w1')
    await workers.settle(space, 'w2')

    await workers.discard(space, 'w1')
    expect(existsSync(one.worktree.path)).toBe(false)
    expect(branchesOf(repo)).not.toContain(one.worktree.branch)

    workers.keep(space, 'w2')
    expect(space.info.workerBranches).toEqual({ w2: expect.objectContaining({ state: 'kept' }) as WorkerBranch })
    expect(existsSync(two.worktree.path)).toBe(true)
  })

  it('with the space deleted, commits leftovers and keeps branches that hold work', async () => {
    const { repo, space, workers, checkout } = await setup()
    const busy = await checkout('w1')
    const idle = await checkout('w2', 'Idle')
    writeFileSync(join(busy.worktree.path, 'wip.txt'), 'wip\n')

    await workers.removeAll(space)
    expect(existsSync(busy.worktree.path)).toBe(false)
    expect(existsSync(idle.worktree.path)).toBe(false)
    expect(branchesOf(repo)).toContain(busy.worktree.branch)
    expect(branchesOf(repo)).not.toContain(idle.worktree.branch)
    expect(git(repo, 'show', `${busy.worktree.branch}:wip.txt`)).toBe('wip')
  })

  it('a subagent settling while its space is deleted keeps the branch that holds its work', async () => {
    // The space is deleted right as the report's count starts in the worktree: the worktree goes under it, so the
    // count fails. That must not read as "changed nothing" and delete the branch.
    let race: (() => Promise<void>) | undefined
    const machine = {
      ...localMachine,
      run: async (...args: Parameters<typeof localMachine.run>) => {
        const go = race
        if (go && args[2]?.cwd === worktreePath) {
          race = undefined
          await go()
        }
        return localMachine.run(...args)
      },
    }
    let worktreePath = ''
    const { repo, space, workers, checkout } = await setup({ machine })
    const { worktree } = await checkout('w1')
    worktreePath = worktree.path
    commitFile(worktree.path, 'done.txt')
    writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
    race = () => workers.removeAll(space)

    expect(await workers.settle(space, 'w1')).toBeUndefined()
    expect(race).toBeUndefined()
    expect(existsSync(worktree.path)).toBe(false)
    expect(branchesOf(repo)).toContain(worktree.branch)
    expect(git(repo, 'show', `${worktree.branch}:done.txt`)).toBe('done.txt')
    expect(git(repo, 'show', `${worktree.branch}:wip.txt`)).toBe('wip')
  })

  it('makes the worktree again from its branch when it was deleted by hand', async () => {
    const { repo, checkout } = await setup()
    const { worktree } = await checkout('w1')
    writeFileSync(join(worktree.path, 'a.txt'), 'a\n')
    git(worktree.path, 'add', '-A')
    git(worktree.path, 'commit', '-q', '-m', 'a')
    rmSync(worktree.path, { recursive: true, force: true })
    git(repo, 'worktree', 'prune')

    const again = await checkout('w1')
    expect(again.worktree).toEqual(worktree)
    expect(readFileSync(join(worktree.path, 'a.txt'), 'utf8')).toBe('a\n')
  })

  it("runs a setup script in a worktree and keeps the end of its output", async () => {
    const { workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    expect(await workers.runSetup('echo hi > made.txt && echo done', worktree.path)).toEqual({ ok: true, code: 0, output: 'done' })
    expect(readFileSync(join(worktree.path, 'made.txt'), 'utf8')).toBe('hi\n')
    expect(await workers.runSetup('echo oops >&2; exit 3', worktree.path)).toEqual({ ok: false, code: 3, output: 'oops' })
  })

  describe('counts only its own work', () => {
    it('a subagent that moved its worktree onto a branch of its own above others waiting for review', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      stackIn(worktree.path)
      git(worktree.path, 'switch', '-q', '-c', 'ux/mine')
      writeFileSync(join(worktree.path, 'README.md'), 'one\nTWO\nthree\n')
      git(worktree.path, 'commit', '-q', '-am', 'Readme: a louder two')

      const summed = await workers.summarize(space, 'w1')
      const [changes] = summed!.changes!
      // Not ux/one's or ux/two's three files: its own one.
      expect(changes).toMatchObject({ folder: repo, files: 1, added: 1, removed: 1, uncommitted: 0, commits: 1, head: 'ux/mine', under: 2 })
      expect(changes).toMatchObject({ title: 'Readme: a louder two', unpushed: 1, from: git(repo, 'rev-parse', 'ux/two') })
      expect(changesText(summed!)[0]).toMatch(/1 file changed \(\+1 −1\), 1 commit of its own, 1 commit not pushed, on ux\/mine, above 2 other branches/)

      // Another subagent starting from its branch takes nothing from it.
      git(repo, 'branch', 'ux/next', 'ux/mine')
      expect((await workers.summarize(space, 'w1'))!.changes![0]).toMatchObject({ files: 1, commits: 1 })

      git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
      writeFileSync(join(worktree.path, 'loose.txt'), 'loose\n')
      const after = (await workers.summarize(space, 'w1'))!.changes![0]!
      expect(after).toMatchObject({ files: 2, commits: 1, uncommitted: 1, unpushed: 0 })
    })

    it("a moved subagent whose branch has a pull request is counted from where it leaves the pull request's base", async () => {
      const asked: string[] = []
      const { space, workers, checkout } = await setup({
        pullRequestOf: async (_path, branch) => {
          asked.push(branch)
          return { base: 'ux/one', title: 'Three and four', number: 42 }
        },
      })
      const { worktree } = await checkout('w1')
      stackIn(worktree.path)
      commitFile(worktree.path, 'four.txt')
      // Its pull request is ux/two's, from ux/one: three.txt and four.txt.
      const [changes] = (await workers.summarize(space, 'w1'))!.changes!
      expect(asked).toEqual(['ux/two'])
      expect(changes).toMatchObject({ files: 2, commits: 2, head: 'ux/two', title: 'Three and four', pr: 42, under: 1 })
    })

    it("a subagent that moved and committed nothing counts what it left uncommitted, and nothing that isn't its own", async () => {
      const { space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      stackIn(worktree.path)
      git(worktree.path, 'switch', '-q', '-c', 'ux/mine')
      const [clean] = (await workers.summarize(space, 'w1'))!.changes!
      expect(clean).toMatchObject({ files: 0, commits: 0, uncommitted: 0, head: 'ux/mine', unpushed: 0, under: 2 })
      writeFileSync(join(worktree.path, 'one.txt'), 'changed\n')
      const [dirty] = (await workers.summarize(space, 'w1'))!.changes!
      expect(dirty).toMatchObject({ files: 1, commits: 0, uncommitted: 1 })
    })

    it('a subagent that reset its own branch onto others\' work counts its own commits, and the others as under it', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      stackIn(repo, 'main')
      git(repo, 'switch', '-q', 'main')
      git(worktree.path, 'reset', '-q', '--hard', 'ux/two')
      commitFile(worktree.path, 'mine.txt')
      const summed = await workers.summarize(space, 'w1')
      const [changes] = summed!.changes!
      expect(changes).toMatchObject({ files: 1, commits: 1, under: 2 })
      expect(changes!.head).toBeUndefined()
      expect(changesText(summed!)[0]).toMatch(/also holds 2 other branches' work/)
    })

    it("other subagents' branches aren't counted under it, whether named before the rename (kothar-worker/) or after", async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      // Local branches only (none pushed), so the local ones are what's counted.
      git(repo, 'switch', '-q', '-c', 'ux/local', 'main')
      commitFile(repo, 'one.txt')
      git(repo, 'switch', '-q', 'main')
      git(repo, 'branch', 'kothar-worker/my-space/old-fix', 'ux/local')
      git(repo, 'branch', 'kothar-subagent/my-space/w2-fix', 'ux/local')
      git(worktree.path, 'reset', '-q', '--hard', 'ux/local')
      commitFile(worktree.path, 'mine.txt')
      expect((await workers.summarize(space, 'w1'))!.changes![0]).toMatchObject({ files: 1, commits: 1, under: 1 })
    })

    it('a detached worktree is counted where it is', async () => {
      const { space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      commitFile(worktree.path, 'mine.txt')
      git(worktree.path, 'switch', '-q', '--detach')
      commitFile(worktree.path, 'loose.txt')
      const [changes] = (await workers.summarize(space, 'w1'))!.changes!
      // Both commits are its own: nothing else holds them.
      expect(changes).toMatchObject({ files: 2, commits: 2, head: git(worktree.path, 'rev-parse', '--short', 'HEAD'), unpushed: 2 })
    })
  })

  describe('review that never merges what isn\'t its own', () => {
    // A subagent that made ux/mine on top of the stack in its worktree and committed one file there.
    async function moved() {
      const t = await setup()
      const { worktree } = await t.checkout('w1')
      stackIn(worktree.path)
      git(worktree.path, 'switch', '-q', '-c', 'ux/mine')
      commitFile(worktree.path, 'mine.txt')
      return { ...t, worktree }
    }

    it('a subagent that sent its work for review: Merge refuses, Done refuses until pushed and clean, then removes only its copy', async () => {
      const { repo, space, spaceTree, workers, worktree } = await moved()
      // Still unpushed, so it waits for review when it goes.
      expect((await workers.settle(space, 'w1'))!.state).toBe('review')
      const before = git(spaceTree.path, 'rev-parse', 'HEAD')
      await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/sent its work in repo for review on a branch of its own.*Nothing was merged/)
      await expect(workers.merge(space, 'w1', 'squash')).rejects.toThrow(/Nothing was merged/)
      expect(git(spaceTree.path, 'rev-parse', 'HEAD')).toBe(before)

      await expect(workers.done(space, 'w1')).rejects.toThrow(/1 commit in repo not pushed/)
      await expect(workers.discard(space, 'w1')).rejects.toThrow(/not pushed.*Nothing was discarded/)
      git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
      writeFileSync(join(worktree.path, 'loose.txt'), 'loose\n')
      await expect(workers.done(space, 'w1')).rejects.toThrow(/1 change not committed/)
      expect(existsSync(worktree.path)).toBe(true)
      rmSync(join(worktree.path, 'loose.txt'))

      await workers.done(space, 'w1')
      expect(existsSync(worktree.path)).toBe(false)
      // Its empty own branch goes; the branch it sent stays.
      expect(branchesOf(repo)).toContain('ux/mine')
      expect(branchesOf(repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
      expect(space.info.workerBranches).toBeUndefined()
      expect(git(spaceTree.path, 'rev-parse', 'HEAD')).toBe(before)
    })

    it('a subagent that sent its work, pushed and left nothing behind lets its copy go when it goes', async () => {
      const { repo, space, workers, worktree } = await moved()
      git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
      expect(await workers.settle(space, 'w1')).toBeUndefined()
      expect(existsSync(worktree.path)).toBe(false)
      expect(branchesOf(repo)).toContain('ux/mine')
      expect(space.info.workerBranches).toBeUndefined()
    })

    it('discarding a subagent that sent its work keeps the branch it sent', async () => {
      const { repo, space, workers, worktree } = await moved()
      git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
      writeFileSync(join(worktree.path, 'loose.txt'), 'loose\n')
      await workers.settle(space, 'w1')
      await workers.discard(space, 'w1')
      expect(existsSync(worktree.path)).toBe(false)
      expect(branchesOf(repo)).toContain('ux/mine')
      expect(branchesOf(repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
    })

    it("a subagent that reset its own branch onto others' work: Merge refuses, and brings nothing in", async () => {
      const { repo, space, spaceTree, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      stackIn(repo, 'main')
      git(repo, 'switch', '-q', 'main')
      git(worktree.path, 'reset', '-q', '--hard', 'ux/two')
      commitFile(worktree.path, 'mine.txt')
      await workers.settle(space, 'w1')
      const before = git(spaceTree.path, 'rev-parse', 'HEAD')
      await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/also holds 3 commits that aren't its own.*Nothing was merged/)
      expect(git(spaceTree.path, 'rev-parse', 'HEAD')).toBe(before)
      expect(existsSync(join(spaceTree.path, 'one.txt'))).toBe(false)
      expect(space.info.workerBranches!.w1!.state).toBe('review')
      await expect(workers.done(space, 'w1')).rejects.toThrow(/on its own branch, not sent for review/)
    })

    it("refuses to merge into a space checkout that isn't on its branch", async () => {
      const { space, spaceTree, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      commitFile(worktree.path, 'a.txt')
      await workers.settle(space, 'w1')
      git(spaceTree.path, 'switch', '-q', '--detach')
      await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/isn't on its branch .* \(it's on no branch\), so nothing was merged/)
      expect(existsSync(join(spaceTree.path, 'a.txt'))).toBe(false)
      expect(existsSync(worktree.path)).toBe(true)
    })
  })
})
