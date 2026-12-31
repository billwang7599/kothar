// Workers' own checkouts through the core: a worker started in a space with a git folder works in a worktree of its
// own, the space's setup script runs there first, and once it reports, its changes wait on the space for review.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { WORKER_CHECKOUT_RULES } from './instructions.ts'
import { CHANGES_WAITING } from './memory.ts'
import type { ClientMessage, CoreMessage, Machine, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-worker-trees-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
const gitRepo = () => {
  const dir = join(tempDir(), 'app')
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  writeFileSync(join(dir, 'README.md'), 'committed\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}
const branchesOf = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')

// A core on the fake engine. Each session's options are kept; a worker's session (its task as its first message)
// writes `edit` into its folder, as an agent's edit would. hold: a worker then waits on a question, so it's still running.
// reply: what a worker says, called as each of its turns starts. machine: where git and scripts run. garage: one a core
// closed before had, as after a restart.
function start(edit?: { file: string; text: string }, { hold = false, reply = (): string => 'Done', machine = sandboxingMachine, garage = tempDir() } = {}) {
  const sessions: SessionOptions[] = []
  const script = (options: SessionOptions): FakeStep[] => {
    sessions.push(options)
    const worker = options.cwd.includes(`${join('workers', '')}`)
    if (edit && worker) writeFileSync(join(options.cwd, edit.file), edit.text)
    if (hold && worker) return [{ type: 'question', questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: 'Go on' }], multiSelect: false }] }]
    return [{ type: 'text.completed', text: worker ? reply() : 'Done' }]
  }
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
  }
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine, extensions: [extension] })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = (folders: string[]) => {
    handle({ type: 'chat.create', name: 'App', folders })
    return core.chats().findLast((c) => c.name === 'App')!.id
  }
  // Starts a worker and waits for its report to reach the space and the space's own turn on it to end.
  const work = async (spaceId: string, spec: { checkout?: 'own' | 'shared' } = {}) => {
    const { id } = host!.createChat({ parentId: spaceId, task: 'Fix the bug', ...spec })
    await until(() => !chat(id))
    await until(() => chat(spaceId)!.status === 'idle' && chat(spaceId)!.entries.some((e) => e.type === 'worker.report' && e.chatId === id))
    const report = chat(spaceId)!.entries.find((e) => e.type === 'worker.report' && e.chatId === id)
    const session = sessions.find((s) => s.instructions?.includes('Fix the bug') || s.cwd.includes(id))
    return { id, report: report as Extract<typeof report, { type: 'worker.report' }>, session }
  }
  return { core, garage, messages, handle, chat, space, work, sessions, host: () => host! }
}

describe("subagents' own worktrees", () => {
  it('runs a subagent in a worktree of its own, with the setup script run there first, and its changes wait for review', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: 'echo ready > setup.txt' })
    expect(t.chat(spaceId)?.setupScript).toBe('echo ready > setup.txt')

    const { id, report } = await t.work(spaceId)
    const workDir = join(t.garage, 'work', spaceId)
    const tree = join(workDir, 'workers', id, basename(repo))
    const session = t.sessions.find((s) => s.cwd === tree)!
    expect(session).toBeDefined()
    expect(session.instructions).toContain(WORKER_CHECKOUT_RULES)
    expect(readFileSync(join(tree, 'setup.txt'), 'utf8')).toBe('ready\n')

    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const branch = t.chat(spaceId)!.workerBranches![id]!
    expect(branch).toMatchObject({ name: 'Fix the bug', state: 'review', repos: [{ folder: repo, path: tree }] })
    expect(branch.repos[0]!.into).toBe(t.chat(spaceId)!.worktrees![repo]!.branch)
    // setup.txt and fix.txt, both uncommitted.
    expect(branch.changes).toEqual([{ folder: repo, files: 2, added: 0, removed: 0, uncommitted: 2, commits: 0, from: branch.repos[0]!.base }])
    expect(report.changes).toEqual([expect.stringContaining(`- ${repo}: 2 files changed`)])
    expect(report.summary).toEqual(['Changed 2 files in its own worktree, 2 not committed yet.'])
    // The space's own checkout never saw the worker's edit.
    expect(existsSync(join(t.chat(spaceId)!.worktrees![repo]!.path, 'fix.txt'))).toBe(false)
  })

  it("tells the lead about its changes in the report it reads", async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const spaceId = t.space([gitRepo()])
    await t.work(spaceId)
    const leadTurn = t.sessions.findLast((s) => s.cwd === t.chat(spaceId)!.worktrees![Object.keys(t.chat(spaceId)!.worktrees!)[0]!]!.path)
    expect(leadTurn).toBeDefined()
    // The lead's prompt carries the report; its memory keeps the same text.
    const report = t.chat(spaceId)!.entries.find((e) => e.type === 'worker.report')!
    expect(report).toMatchObject({ changes: [expect.stringContaining('on branch kothar-subagent/app/')] })
    expect(CHANGES_WAITING).toMatch(/merge, squash, discard or keep/)
  })

  it('leaves nothing behind for a subagent that changed nothing', async () => {
    const t = start()
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id, report } = await t.work(spaceId)
    await until(() => !t.chat(spaceId)!.workerBranches)
    expect(report.changes).toBeUndefined()
    expect(existsSync(join(t.garage, 'work', spaceId, 'workers', id, basename(repo)))).toBe(false)
    expect(branchesOf(repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
  })

  it('stopped with a subagent of its own at work, leaves both sets of changes waiting for review', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' }, { hold: true })
    const spaceId = t.space([gitRepo()])
    const outer = t.host().createChat({ parentId: spaceId, task: 'Fix the bug' }).id
    await until(() => t.chat(outer)?.status === 'waiting')
    const inner = t.host().createChat({ parentId: outer, task: 'Find the bug' }).id
    await until(() => t.chat(inner)?.status === 'waiting')
    const stateOf = (id: string) => t.chat(spaceId)!.workerBranches?.[id]?.state
    expect([stateOf(outer), stateOf(inner)]).toEqual(['working', 'working'])

    t.handle({ type: 'chat.interrupt', chatId: outer, force: true })
    await until(() => !t.chat(outer) && !t.chat(inner))
    await until(() => stateOf(outer) === 'review' && stateOf(inner) === 'review')
    expect(t.chat(spaceId)!.workerBranches![inner]!.changes).toMatchObject([{ files: 1, uncommitted: 1 }])
  })

  it('reports its answer once, and then runs a message sent to it as it finished', async () => {
    // From its first turn on, git is slow, as in a big repo or while gh is asked for its pull request.
    let gate: Promise<void> | undefined
    let open = () => {}
    let held = false
    const machine: Machine = {
      ...sandboxingMachine,
      run: async (...args) => {
        if (gate) {
          held = true
          await gate
        }
        return sandboxingMachine.run(...args)
      },
    }
    const answers = ['THE ANSWER', 'The docs too']
    const reply = () => {
      if (answers.length === 2) gate = new Promise((resolve) => (open = resolve))
      return answers.shift()!
    }
    const t = start({ file: 'fix.txt', text: 'fixed\n' }, { reply, machine })
    const spaceId = t.space([gitRepo()])
    const { id } = t.host().createChat({ parentId: spaceId, task: 'Fix the bug', checkout: 'own' })
    await until(() => held && t.chat(id)?.status === 'idle')
    t.handle({ type: 'chat.send', chatId: id, text: 'Also fix the docs' })
    gate = undefined
    open()

    await until(() => !t.chat(id))
    const reports = t.chat(spaceId)!.entries.flatMap((e) => (e.type === 'worker.report' ? [e.text] : []))
    const waiting = t.chat(spaceId)!.queue.flatMap((q) => (q.report ? [q.text] : []))
    expect([...reports, ...waiting]).toEqual(['THE ANSWER', 'The docs too'])
  })

  it("shares the space's checkout when asked, or when Settings → Subagents says so", async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const spaceId = t.space([gitRepo()])
    await t.work(spaceId, { checkout: 'shared' })
    t.handle({ type: 'workers.set', ownCheckouts: false })
    expect(t.core.workers().ownCheckouts).toBe(false)
    await t.work(spaceId)
    expect(t.sessions.some((s) => s.cwd.includes(join('workers', '')))).toBe(false)
    expect(t.chat(spaceId)!.workerBranches).toBeUndefined()
  })

  it("stops a subagent whose setup script fails and tells its lead why", async () => {
    const t = start()
    const spaceId = t.space([gitRepo()])
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: 'echo broken >&2; exit 4' })
    const { report } = await t.work(spaceId)
    expect(report.error).toMatch(/setup script failed .*\(exit 4\): broken/)
  })

  it('runs a setup script that failed again before the subagent carries on', async () => {
    const t = start()
    const spaceId = t.space([gitRepo()])
    const out = tempDir()
    // As an npm install that fails once, with no network.
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: `echo run >> ${out}/runs; [ $(wc -l < ${out}/runs) -gt 1 ] || exit 1; echo done > installed.txt` })
    const { id } = t.host().createChat({ parentId: spaceId, task: 'Fix the bug', checkout: 'own' })
    // Waits in its queue, and runs once the failure is reported.
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => !t.chat(id))
    expect(readFileSync(join(out, 'runs'), 'utf8')).toBe('run\nrun\n')
    const [session, ...more] = t.sessions.filter((s) => s.cwd.includes(id))
    expect(more).toEqual([])
    expect(readFileSync(join(session!.cwd, 'installed.txt'), 'utf8')).toBe('done\n')
  })

  it('runs the setup script again when Kothar quit during it', async () => {
    const first = start()
    const spaceId = first.space([gitRepo()])
    const out = tempDir()
    first.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: `echo half > half.txt; echo run >> ${out}/runs; [ -e ${out}/go ] || sleep 30; echo done > installed.txt` })
    const { id } = first.host().createChat({ parentId: spaceId, task: 'Fix the bug', checkout: 'own' })
    await until(() => existsSync(join(out, 'runs')))
    await first.core.close(true)
    writeFileSync(join(out, 'go'), '')

    const t = start(undefined, { garage: first.garage })
    expect(t.chat(id)?.status).toBe('idle')
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.sessions.some((s) => s.cwd.includes(id)))
    expect(readFileSync(join(out, 'runs'), 'utf8')).toBe('run\nrun\n')
    expect(readFileSync(join(t.sessions.find((s) => s.cwd.includes(id))!.cwd, 'installed.txt'), 'utf8')).toBe('done\n')
  })

  it('Stop during the setup script ends it, with the processes it started', async () => {
    const t = start()
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const out = tempDir()
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: `sleep 60 & echo $! $$ > ${out}/pids.tmp; mv ${out}/pids.tmp ${out}/pids; wait` })
    const { id } = t.host().createChat({ parentId: spaceId, task: 'Fix the bug', checkout: 'own' })
    await until(() => existsSync(join(out, 'pids')))
    const pids = readFileSync(join(out, 'pids'), 'utf8').trim().split(' ').map(Number)
    expect(pids).toHaveLength(2)
    const runs = (pid: number) => {
      try {
        return process.kill(pid, 0)
      } catch {
        return false
      }
    }
    expect(pids.every(runs)).toBe(true)

    t.handle({ type: 'chat.interrupt', chatId: id })
    await until(() => !t.chat(id) && !pids.some(runs))
    // Its worktree and branch go once the script has, as for any subagent that changed nothing.
    await until(() => !branchesOf(repo).some((b) => b.startsWith('kothar-subagent/')))
    expect(existsSync(join(t.garage, 'work', spaceId, 'workers', id, basename(repo)))).toBe(false)
    expect(t.sessions.filter((s) => s.cwd.includes(id))).toEqual([])
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  it('clears the setup script when it is emptied', () => {
    const t = start()
    const spaceId = t.space([])
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: 'npm ci' })
    t.handle({ type: 'chat.setSetupScript', chatId: spaceId, script: '  ' })
    expect(t.chat(spaceId)).not.toHaveProperty('setupScript')
  })

  it("deleting the space removes its subagents' worktrees but keeps a branch that holds work", async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    // The report comes before its changes are counted and it waits for review; deleting in between is another case.
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const { branch, path } = t.chat(spaceId)!.workerBranches![id]!.repos[0]!
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: spaceId })
    await until(() => !existsSync(path))
    await until(() => git(repo, 'show', `${branch}:fix.txt`) === 'fixed')
  })
})

describe('deleting a space whose work can’t all be saved', () => {
  // A space whose subagent left work in its worktree, and an edit of the space's own in its checkout.
  async function edited() {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const own = t.chat(spaceId)!.workerBranches![id]!.repos[0]!
    const space = t.chat(spaceId)!.worktrees![repo]!
    writeFileSync(join(space.path, 'lead.txt'), 'lead\n')
    const lock = (path: string) => writeFileSync(join(git(path, 'rev-parse', '--absolute-git-dir'), 'index.lock'), '')
    const errors = () => t.messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))
    return { ...t, repo, spaceId, own, space, lock, errors, workDir: join(t.garage, 'work', spaceId) }
  }

  it('leaves the subagent’s worktree where it is, says where, and saves the rest', async () => {
    const t = await edited()
    t.lock(t.own.path)
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: t.spaceId })
    await until(() => !existsSync(t.space.path))
    await until(() => t.errors().some((m) => m.includes(t.own.path)))
    expect(readFileSync(join(t.own.path, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(git(t.repo, 'show', `${t.space.branch}:lead.txt`)).toBe('lead')
  })

  it('leaves the space’s own worktree where it is, says where, and saves the rest', async () => {
    const t = await edited()
    t.lock(t.space.path)
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: t.spaceId })
    await until(() => t.errors().some((m) => m.includes(t.space.path)))
    expect(readFileSync(join(t.space.path, 'lead.txt'), 'utf8')).toBe('lead\n')
    expect(existsSync(t.own.path)).toBe(false)
    expect(git(t.repo, 'show', `${t.own.branch}:fix.txt`)).toBe('fixed')
  })

  it('commits the space’s own edits to its branch, then the work folder goes', async () => {
    const t = await edited()
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: t.spaceId })
    await until(() => !existsSync(t.workDir))
    expect(git(t.repo, 'show', `${t.space.branch}:lead.txt`)).toBe('lead')
    expect(t.errors()).toEqual([])
  })
})

describe("reviewing a subagent's changes", () => {
  it('merges them into the space’s branch from the report’s Merge, with a note saying so', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const { branch, path } = t.chat(spaceId)!.workerBranches![id]!.repos[0]!
    const space = t.chat(spaceId)!.worktrees![repo]!

    t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'squash' })
    await until(() => !t.chat(spaceId)!.workerBranches)
    expect(readFileSync(join(space.path, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(git(space.path, 'log', '-1', '--format=%s')).toBe('Fix the bug')
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(repo)).not.toContain(branch)
    expect(t.chat(spaceId)!.entries.at(-1)).toMatchObject({
      type: 'extension.note',
      text: `Squashed subagent "Fix the bug"'s changes into ${space.branch} (${basename(repo)}).`,
    })
  })

  it('keeps them, then discards them on the user’s word, and refuses a subagent with nothing waiting', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const { branch } = t.chat(spaceId)!.workerBranches![id]!.repos[0]!

    t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'keep' })
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'kept')
    t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'discard' })
    await until(() => !t.chat(spaceId)!.workerBranches)
    expect(branchesOf(repo)).not.toContain(branch)

    const errors: CoreMessage[] = []
    t.core.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'merge' }, (m) => errors.push(m))
    await until(() => errors.length > 0)
    expect(errors).toEqual([{ type: 'error', message: 'That subagent has no changes waiting for review' }])
    expect(() => t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'rebase' as 'merge' })).toThrow(
      'Merge, squash, discard, keep or done',
    )
  })
})

// host.reviewSubagent: an extension's review view (the Git extension's) decides as the buttons under the report do.
describe("an extension deciding on a subagent's changes", () => {
  it('squashes them from the host, with the same note, after host.space shows where they land', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const space = t.chat(spaceId)!.worktrees![repo]!
    const [detail] = t.host().space(spaceId)!.workerCheckouts!
    expect(detail).toMatchObject({ worker: id, name: 'Fix the bug', state: 'review', folder: repo, from: space.branch })
    expect(detail).not.toHaveProperty('head')
    expect(detail).not.toHaveProperty('under')

    const result = await t.host().reviewSubagent!(spaceId, id, 'squash')
    const text = `Squashed subagent "Fix the bug"'s changes into ${space.branch} (${basename(repo)}).`
    expect(result).toEqual({ ok: true, text })
    expect(readFileSync(join(space.path, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(t.chat(spaceId)!.workerBranches).toBeUndefined()
    expect(t.chat(spaceId)!.entries.at(-1)).toMatchObject({ type: 'extension.note', text })
  })

  it('keeps, then discards; refusals come back in plain words and change nothing', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    const { branch } = t.chat(spaceId)!.workerBranches![id]!.repos[0]!
    const space = t.chat(spaceId)!.worktrees![repo]!

    // The same guard as the Merge button: the space's checkout has uncommitted changes, so nothing is merged.
    writeFileSync(join(space.path, 'README.md'), 'edited\n')
    const refused = await t.host().reviewSubagent!(spaceId, id, 'merge')
    expect(refused).toEqual({ ok: false, reason: expect.stringContaining('has uncommitted changes. Commit or stash them first') })
    expect(t.chat(spaceId)!.workerBranches?.[id]?.state).toBe('review')
    git(space.path, 'checkout', '--', 'README.md')

    expect(await t.host().reviewSubagent!(spaceId, id, 'keep')).toMatchObject({ ok: true })
    expect(t.chat(spaceId)!.workerBranches?.[id]?.state).toBe('kept')
    expect(await t.host().reviewSubagent!(spaceId, id, 'discard')).toMatchObject({ ok: true })
    expect(t.chat(spaceId)!.workerBranches).toBeUndefined()
    expect(branchesOf(repo)).not.toContain(branch)

    expect(await t.host().reviewSubagent!(spaceId, id, 'merge')).toEqual({ ok: false, reason: 'That subagent has no changes waiting for review' })
    expect(await t.host().reviewSubagent!(spaceId, id, 'rebase' as 'merge')).toEqual({ ok: false, reason: 'Merge, squash, keep, discard or done' })
    expect(await t.host().reviewSubagent!('nope', id, 'keep')).toEqual({ ok: false, reason: 'There\'s no chat "nope"' })
  })

  it('refuses while the space is archived, as the buttons do', async () => {
    const t = start({ file: 'fix.txt', text: 'fixed\n' })
    const spaceId = t.space([gitRepo()])
    const { id } = await t.work(spaceId)
    await until(() => t.chat(spaceId)!.workerBranches?.[id]?.state === 'review')
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.archive', chatId: spaceId, archived: true })
    await until(() => t.chat(spaceId)?.archived === true)
    expect(await t.host().reviewSubagent!(spaceId, id, 'keep')).toEqual({ ok: false, reason: 'This chat is archived. Unarchive it first.' })
  })
})
