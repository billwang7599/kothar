import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openCheckouts } from './checkouts.ts'
import { localMachine } from './machine.ts'
import { changesSummary, type ChatInfo, type Machine, type WorkerBranch } from './shared.ts'
import { totalsOf, type PullRequestOf } from './subagent-changes.ts'
import { changesText } from './subagent-review-text.ts'
import { openWorkerCheckouts, workerWorkDirOf } from './worker-checkouts.ts'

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
    expect(first.worktree.path).toBe(join(workDir, 'workers', 'w1', 'repo'))
    expect(first.worktree.branch).toBe('kothar-subagent/my-space/w1-fix-the-bug')
    expect(first.worktree.from).toBe(spaceTree.branch)
    // From the space checkout's commit, not the folder's.
    expect(existsSync(join(first.worktree.path, 'space.txt'))).toBe(true)
    const entry = space.info.workerBranches!.w1!
    expect(entry).toMatchObject({ name: 'Fix the bug', state: 'working', repos: [{ folder: repo, into: spaceTree.branch }] })
    expect(entry.repos[0]!.base).toBe(git(spaceTree.path, 'rev-parse', 'HEAD'))

    const again = await checkout('w1')
    expect(again).toEqual(first)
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

  describe('of a subagent that stopped in the middle of a conflict', () => {
    // Its worktree is left mid-merge or mid-rebase, with conflict markers in README.md and a file it hadn't committed.
    const stopped = async (how: 'merge' | 'rebase') => {
      const t = await setup()
      const { worktree } = await t.checkout('w1')
      commitFile(worktree.path, 'README.md', 'mine\n')
      git(worktree.path, 'branch', 'other', 'HEAD~1')
      git(worktree.path, 'switch', '-q', 'other')
      commitFile(worktree.path, 'README.md', 'theirs\n')
      git(worktree.path, 'switch', '-q', worktree.branch)
      expect(() => git(worktree.path, how, 'other')).toThrow()
      git(t.repo, 'branch', '-q', '-D', '--', 'other')
      writeFileSync(join(worktree.path, 'more.txt'), 'more\n')
      expect(readFileSync(join(worktree.path, 'README.md'), 'utf8')).toContain('<<<<<<<')
      return { ...t, worktree }
    }

    it.each(['merge', 'squash'] as const)('refuses to %s, naming the file, and changes nothing', async (how) => {
      const { space, spaceTree, workers, worktree } = await stopped('merge')
      await workers.settle(space, 'w1')
      const head = git(spaceTree.path, 'rev-parse', 'HEAD')
      const own = git(worktree.path, 'rev-parse', 'HEAD')
      await expect(workers.merge(space, 'w1', how)).rejects.toThrow('stopped in the middle of a conflict in repo (README.md), so nothing was merged')
      expect(git(spaceTree.path, 'rev-parse', 'HEAD')).toBe(head)
      expect(git(worktree.path, 'rev-parse', 'HEAD')).toBe(own)
      expect(space.info.workerBranches!.w1!.state).toBe('review')
      // Finished there, it merges.
      writeFileSync(join(worktree.path, 'README.md'), 'both\n')
      git(worktree.path, 'add', '-A')
      git(worktree.path, 'commit', '-q', '-m', 'both')
      expect((await workers.merge(space, 'w1', how)).conflicts).toEqual([])
      expect(readFileSync(join(spaceTree.path, 'README.md'), 'utf8')).toBe('both\n')
    })

    it.each(['merge', 'rebase'] as const)('mid-%s, is kept when it goes, and saved on a branch when the space is deleted', async (how) => {
      const { repo, space, workers, worktree } = await stopped(how)
      expect((await workers.settle(space, 'w1'))?.state).toBe('review')
      expect(existsSync(join(worktree.path, 'more.txt'))).toBe(true)
      expect(await workers.removeAll(space)).toEqual([])
      const saved = branchesOf(repo).filter((b) => b.startsWith(worktree.branch))
      const holds = saved.find((b) => git(repo, 'ls-tree', '--name-only', b).split('\n').includes('more.txt'))!
      expect(git(repo, 'show', `${holds}:README.md`)).toMatch(/mine[^]*theirs|theirs[^]*mine/)
    })
  })

  describe('of a subagent with a git repo of its own inside its worktree', () => {
    const inner = (path: string) => readFileSync(join(path, 'lib', 'inner', 'README.md'), 'utf8')

    it.each([
      ['merge', 'left uncommitted', () => {}],
      ['squash', 'left uncommitted', () => {}],
      ['merge', 'staged', (path: string) => git(path, 'add', '-A')],
      ['merge', 'committed as a link', (path: string) => (git(path, 'add', '-A'), git(path, 'commit', '-q', '-m', 'all'))],
      ['squash', 'committed as a link', (path: string) => (git(path, 'add', '-A'), git(path, 'commit', '-q', '-m', 'all'))],
    ] as const)('refuses to %s one %s, naming it, and leaves every repo as it was', async (how, _state, act) => {
      const { root, space, spaceTree, workers, workDir, checkout } = await setup()
      const { worktree } = await checkout('w1')
      // Another folder of the space's, checked first, whose own change would merge.
      const other = gitRepo(join(root, 'other'))
      const fine = await workers.checkoutOf(space, worker('w1'), other, { path: other, branch: 'main' }, workerWorkDirOf(workDir, 'w1'), true)
      space.info.workerBranches!.w1!.repos.reverse()
      writeFileSync(join(fine.worktree.path, 'fine.txt'), 'fine\n')
      gitRepo(join(worktree.path, 'lib', 'inner'))
      act(worktree.path)
      await workers.settle(space, 'w1')
      const trees = [other, spaceTree.path, fine.worktree.path, worktree.path]
      const states = () => trees.map((path) => [git(path, 'rev-parse', 'HEAD'), git(path, 'status', '--porcelain')])
      const before = states()

      await expect(workers.merge(space, 'w1', how)).rejects.toThrow('has a git repo of its own inside (lib/inner), so nothing was merged')
      expect(states()).toEqual(before)
      expect(inner(worktree.path)).toBe('one\ntwo\nthree\n')
      expect(space.info.workerBranches!.w1!.repos).toHaveLength(2)
    })

    it('still merges one with real submodules, unchanged or added by the subagent', async () => {
      const { root, repo, space, spaceTree, workers, checkout } = await setup()
      const lib = gitRepo(join(root, 'lib'))
      const add = (path: string, name: string) => {
        git(path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', lib, name)
        git(path, 'commit', '-q', '-m', `add ${name}`)
      }
      add(spaceTree.path, 'vendor')
      const { worktree } = await checkout('w1')
      git(worktree.path, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'update', '--init')
      add(worktree.path, 'vendor two')
      writeFileSync(join(worktree.path, 'more.txt'), 'more\n')
      await workers.settle(space, 'w1')

      // A change inside one, which a merge would lose, is refused.
      writeFileSync(join(worktree.path, 'vendor', 'README.md'), 'changed\n')
      await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow('(vendor)')
      git(join(worktree.path, 'vendor'), 'checkout', '-q', '.')

      expect((await workers.merge(space, 'w1', 'merge')).merged).toEqual([repo])
      expect(git(spaceTree.path, 'ls-tree', '--name-only', 'HEAD').split('\n')).toEqual(expect.arrayContaining(['more.txt', 'vendor', 'vendor two']))
    })
  })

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
    // The space is deleted right as the report's count starts in the worktree.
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
    let deleted: Promise<unknown> | undefined
    race = async () => void (deleted = workers.removeAll(space))

    // The delete waits for the settling that's under way, then takes the worktree it left waiting.
    expect(await workers.settle(space, 'w1')).toMatchObject({ state: 'review' })
    expect(race).toBeUndefined()
    await deleted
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
    const { repo, space, workers, checkout } = await setup()
    const { worktree } = await checkout('w1')
    expect(await workers.runSetup(space, 'w1', repo, 'echo hi > made.txt && echo done')).toEqual({ ok: true, code: 0, output: 'done' })
    expect(readFileSync(join(worktree.path, 'made.txt'), 'utf8')).toBe('hi\n')
    expect(await workers.runSetup(space, 'w1', repo, 'echo oops >&2; exit 3')).toEqual({ ok: false, code: 3, output: 'oops' })
  })

  it('needs the setup script until it has succeeded there, and again in a worktree made anew', async () => {
    const { repo, space, workers, checkout } = await setup()
    space.info.setupScript = 'npm ci'
    expect((await checkout('w1')).needsSetup).toBe(true)
    await workers.runSetup(space, 'w1', repo, 'exit 1')
    const { worktree, needsSetup } = await checkout('w1')
    expect(needsSetup).toBe(true)
    await workers.runSetup(space, 'w1', repo, 'true')
    expect((await checkout('w1')).needsSetup).toBe(false)
    expect(space.info.workerBranches!.w1!.repos[0]).not.toHaveProperty('needsSetup')

    rmSync(worktree.path, { recursive: true, force: true })
    expect((await checkout('w1')).needsSetup).toBe(true)
    // A script the user cleared is needed no more.
    delete space.info.setupScript
    expect((await checkout('w1')).needsSetup).toBe(false)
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

  describe('never removes the only copy of work nobody asked to discard', () => {
    const commitOf = (dir: string, ref = 'HEAD') => git(dir, 'rev-parse', ref)
    const holding = (repo: string, commit: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', '--contains', commit, 'refs/heads/').split('\n').filter(Boolean)
    // git as a repo with commit signing that fails would run it.
    const failSigning = (repo: string) => {
      git(repo, 'config', 'commit.gpgSign', 'true')
      git(repo, 'config', 'gpg.program', 'false')
    }
    // The real machine, except that git commands `breaks` picks fail.
    const failing = (breaks: (args: string[]) => boolean): Machine => ({
      ...localMachine,
      run: async (...args) => (breaks(args[1]) ? { code: 128, stdout: '', stderr: 'fatal: broken' } : localMachine.run(...args)),
    })

    for (const [where, go] of [
      ['a detached main', ['switch', '-q', '--detach', 'main']],
      ['a new branch with nothing on it', ['switch', '-q', '-c', 'ux/empty', 'main']],
    ] as const) {
      it(`a subagent that left commits on its own branch and moved to ${where} waits for review, and they're named there`, async () => {
        const { repo, space, workers, checkout } = await setup()
        const { worktree } = await checkout('w1')
        commitFile(worktree.path, 'mine.txt')
        const mine = commitOf(worktree.path)
        git(worktree.path, ...go)

        const settled = await workers.settle(space, 'w1')
        expect(holding(repo, mine)).toEqual([worktree.branch])
        expect(settled).toMatchObject({ state: 'review', changes: [{ leftOnBranch: 1 }] })
        expect(changesText(settled!)[0]).toContain(`1 commit on ${worktree.branch} is found nowhere else`)
        expect(changesSummary(settled!.changes)).toEqual(['1 commit is only on the branch it started on.'])
        await expect(workers.merge(space, 'w1', 'merge')).rejects.toThrow(/moved off .* which holds 1 commit found nowhere else.*Nothing was merged/)

        // Done takes the worktree only; Discard is what deletes them.
        expect(await workers.done(space, 'w1')).toEqual([worktree.branch])
        expect(existsSync(worktree.path)).toBe(false)
        expect(holding(repo, mine)).toEqual([worktree.branch])
      })
    }

    it('commits left on its own branch wait for review also when the work it moved to is pushed; Discard deletes them', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      commitFile(worktree.path, 'first-try.txt')
      git(worktree.path, 'switch', '-q', '-c', 'ux/mine', 'main')
      commitFile(worktree.path, 'mine.txt')
      git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
      expect(await workers.settle(space, 'w1')).toMatchObject({ state: 'review', changes: [{ head: 'ux/mine', commits: 1, unpushed: 0, leftOnBranch: 1 }] })
      await workers.discard(space, 'w1')
      expect(branchesOf(repo)).not.toContain(worktree.branch)
      expect(branchesOf(repo)).toContain('ux/mine')
    })

    describe('holds nothing of its own, so it goes without a review', () => {
      const goes = async (t: Awaited<ReturnType<typeof setup>>, path: string) => {
        expect(await t.workers.settle(t.space, 'w1')).toBeUndefined()
        expect(existsSync(path)).toBe(false)
        expect(branchesOf(t.repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
      }

      for (const pushed of [true, false]) {
        it(`a subagent that took its commits to a new branch, ${pushed ? 'pushed' : 'not pushed'}`, async () => {
          const t = await setup()
          const { worktree } = await t.checkout('w1')
          commitFile(worktree.path, 'mine.txt')
          const mine = commitOf(worktree.path)
          git(worktree.path, 'switch', '-q', '-c', 'ux/mine')
          if (pushed) git(worktree.path, 'push', '-q', 'origin', 'ux/mine')
          await goes(t, worktree.path)
          expect(holding(t.repo, mine)).toEqual(['ux/mine'])
        })
      }

      it('a subagent that reset its own branch onto a newer main, here or only on the remote', async () => {
        const t = await setup()
        git(t.repo, 'remote', 'set-head', 'origin', 'main')
        const { worktree } = await t.checkout('w1')
        commitFile(t.repo, 'newer.txt')
        git(worktree.path, 'reset', '-q', '--hard', 'main')
        await goes(t, worktree.path)

        const again = await t.checkout('w1')
        commitFile(t.repo, 'newest.txt')
        git(t.repo, 'push', '-q', 'origin', 'main')
        git(t.repo, 'reset', '-q', '--hard', 'HEAD~2')
        git(again.worktree.path, 'reset', '-q', '--hard', 'origin/main')
        await goes(t, again.worktree.path)
      })

      it("a subagent whose space's commit was since replaced, so only its branch holds where it started", async () => {
        const t = await setup()
        commitFile(t.spaceTree.path, 'space.txt')
        const { worktree } = await t.checkout('w1')
        git(t.spaceTree.path, 'commit', '-q', '--amend', '-m', 'said better')
        await goes(t, worktree.path)
      })
    })

    it('two subagents holding the same commits, settled at once, keep one branch with them', async () => {
      const { repo, space, workers, checkout } = await setup()
      const one = (await checkout('w1')).worktree
      const two = (await checkout('w2', 'Other')).worktree
      commitFile(one.path, 'mine.txt')
      const mine = commitOf(one.path)
      git(two.path, 'reset', '-q', '--hard', mine)
      for (const { path } of [one, two]) git(path, 'switch', '-q', '--detach', 'main')
      await Promise.all([workers.settle(space, 'w1'), workers.settle(space, 'w2')])
      expect(holding(repo, mine).length).toBeGreaterThan(0)
    })

    it('with the space deleted, saves leftovers though commit signing or a hook fails', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
      failSigning(repo)
      writeFileSync(join(repo, '.git', 'hooks', 'prepare-commit-msg'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
      expect(await workers.removeAll(space)).toEqual([])
      expect(existsSync(worktree.path)).toBe(false)
      expect(git(repo, 'show', `${worktree.branch}:wip.txt`)).toBe('wip')
    })

    it("new files are saved too in a repo whose git status leaves them out", async () => {
      const { repo, space, spaceTree, workers, checkout } = await setup()
      git(repo, 'config', 'status.showUntrackedFiles', 'no')
      const one = (await checkout('w1')).worktree
      const two = (await checkout('w2', 'Other')).worktree
      for (const { path } of [one, two]) writeFileSync(join(path, 'wip.txt'), 'wip\n')
      await workers.settle(space, 'w1')
      await workers.merge(space, 'w1', 'merge')
      expect(readFileSync(join(spaceTree.path, 'wip.txt'), 'utf8')).toBe('wip\n')
      await workers.removeAll(space)
      expect(git(repo, 'show', `${two.branch}:wip.txt`)).toBe('wip')
    })

    it("with the space deleted, a worktree whose leftovers can't be committed stays as it was, and the others go", async () => {
      const { repo, space, workers, checkout } = await setup()
      const stuck = (await checkout('w1')).worktree
      const fine = (await checkout('w2', 'Other')).worktree
      git(stuck.path, 'switch', '-q', '--detach')
      for (const { path } of [stuck, fine]) writeFileSync(join(path, 'wip.txt'), 'wip\n')
      writeFileSync(join(git(stuck.path, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '')
      const before = branchesOf(repo)

      expect(await workers.removeAll(space)).toEqual([{ path: stuck.path, why: expect.stringContaining('index.lock') as string }])
      expect(readFileSync(join(stuck.path, 'wip.txt'), 'utf8')).toBe('wip\n')
      expect(git(stuck.path, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('HEAD')
      expect(existsSync(fine.path)).toBe(false)
      expect(git(repo, 'show', `${fine.branch}:wip.txt`)).toBe('wip')
      expect(branchesOf(repo)).toEqual(before)
    })

    it("with the space deleted, a git repo the subagent made inside its worktree isn't lost with it", async () => {
      const { space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      gitRepo(join(worktree.path, 'nested'))
      expect(await workers.removeAll(space)).toEqual([{ path: worktree.path, why: expect.stringContaining('nested') as string }])
      expect(existsSync(join(worktree.path, 'nested', 'README.md'))).toBe(true)
    })

    it('with the space deleted, a folder that is no longer a worktree is left alone, never committed into a repo around it', async () => {
      const { root, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      git(root, 'init', '-q', '-b', 'main')
      rmSync(join(worktree.path, '.git'))
      writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
      expect((await workers.removeAll(space)).map((l) => l.path)).toEqual([worktree.path])
      expect(readFileSync(join(worktree.path, 'wip.txt'), 'utf8')).toBe('wip\n')
      expect(git(root, 'for-each-ref')).toBe('')
    })

    for (const loose of [true, false]) {
      it(`with the space deleted, ${loose ? 'commits and ' : ''}leftovers in a detached worktree are saved on a branch`, async () => {
        const { repo, space, workers, checkout } = await setup()
        const { worktree } = await checkout('w1')
        git(worktree.path, 'switch', '-q', '--detach')
        if (loose) commitFile(worktree.path, 'loose.txt')
        writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
        expect(await workers.removeAll(space)).toEqual([])
        const saved = `${worktree.branch}-leftovers`
        expect(existsSync(worktree.path)).toBe(false)
        expect(branchesOf(repo)).toContain(saved)
        expect(git(repo, 'show', `${saved}:wip.txt`)).toBe('wip')
        if (loose) expect(git(repo, 'show', `${saved}:loose.txt`)).toBe('loose.txt')
      })
    }

    it('with the space deleted, a detached worktree with commits and nothing uncommitted keeps them on a branch', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      git(worktree.path, 'switch', '-q', '--detach')
      commitFile(worktree.path, 'loose.txt')
      const loose = commitOf(worktree.path)
      await workers.removeAll(space)
      expect(holding(repo, loose)).toEqual([`${worktree.branch}-leftovers`])
    })

    it('with the space deleted, leftovers never go onto a branch the subagent sent for review', async () => {
      const { repo, space, workers, checkout } = await setup()
      const { worktree } = await checkout('w1')
      git(worktree.path, 'switch', '-q', '-c', 'ux/mine')
      commitFile(worktree.path, 'mine.txt')
      const sent = commitOf(worktree.path)
      writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
      expect(await workers.removeAll(space)).toEqual([])
      expect(commitOf(repo, 'ux/mine')).toBe(sent)
      expect(git(repo, 'show', `${worktree.branch}-leftovers:wip.txt`)).toBe('wip')
      expect(existsSync(worktree.path)).toBe(false)
    })

    it("a branch git can't count is kept, with the space deleted and when a subagent goes", async () => {
      let broken = false
      const { repo, space, workers, checkout } = await setup({ machine: failing((args) => broken && args.includes('rev-list')) })
      const one = (await checkout('w1')).worktree
      const two = (await checkout('w2', 'Other')).worktree
      for (const { path } of [one, two]) commitFile(path, 'mine.txt')
      broken = true
      rmSync(two.path, { recursive: true, force: true })
      expect(await workers.settle(space, 'w2')).toMatchObject({ state: 'review' })
      await workers.removeAll(space)
      expect(branchesOf(repo)).toEqual(expect.arrayContaining([one.branch, two.branch]))
    })

    it('two removals of the same subagent take turns, and its work is saved once', async () => {
      let running = 0
      let most = 0
      let path = ''
      const machine: Machine = {
        ...localMachine,
        run: async (...args) => {
          const inside = args[2].cwd === path
          if (inside) most = Math.max(most, ++running)
          return localMachine.run(...args).finally(() => inside && running--)
        },
      }
      const { repo, space, workers, checkout } = await setup({ machine })
      const { worktree } = await checkout('w1')
      writeFileSync(join(worktree.path, 'wip.txt'), 'wip\n')
      path = worktree.path
      await Promise.all([workers.removeAll(space), workers.removeAll(space)])
      expect(most).toBe(1)
      expect(git(repo, 'show', `${worktree.branch}:wip.txt`)).toBe('wip')
      expect(git(repo, 'rev-list', '--count', `main..${worktree.branch}`)).toBe('1')
      expect(existsSync(worktree.path)).toBe(false)
    })
  })
})
