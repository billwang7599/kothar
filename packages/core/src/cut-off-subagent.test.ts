// A subagent a restart cut off: it's kept so it can be carried on, and never left counted as working. Its changes wait
// for review as an ended one's do, and Stop and the review's buttons go by whether it really runs.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionChat, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { CUT_OFF_BY_RESTART } from './chat-lifecycle.ts'
import { CUT_OFF_BY_RESTART_START } from './shared.ts'
import { openCore } from './core.ts'
import type { Adapter, ChatEntry, ClientMessage, CoreMessage, SessionOptions, WorkerBranch } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const tempDir = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-cut-off-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim()
const gitRepo = () => {
  const dir = join(tempDir(), 'app')
  mkdirSync(dir)
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 'Test')
  git(dir, 'config', 'user.email', 'test@example.com')
  writeFileSync(join(dir, 'README.md'), 'committed\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}
const branchesOf = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')

const HOME: ExtensionChat = { id: 'main', name: 'Home', instructions: 'HOME ROLE' }
// A turn that waits on a question until the test answers it or the core closes, then replies.
const held = (text: string): FakeStep[] => [
  { type: 'question', questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: 'Go on' }], multiSelect: false }] },
  { type: 'text.completed', text },
]

// A core over garage (a new one, or one an earlier core left). Each session takes the next planned script; an unplanned
// one just replies.
async function start(garage = tempDir(), mode: 'worktree' | 'folder' = 'worktree') {
  const fresh = !existsSync(join(garage, 'chats'))
  const planned: FakeStep[][] = []
  const sessions: SessionOptions[] = []
  const cwds: string[] = []
  const fake = createFakeAdapter(() => planned.shift() ?? [{ type: 'text.completed', text: 'OK' }], 0)
  const adapter: Adapter = {
    ...fake,
    kotharMcp: true,
    start(machine, options, emit) {
      sessions.push(options)
      cwds.push(options.cwd)
      return fake.start(machine, options, emit)
    },
  }
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    chats: [HOME],
    onChatCreated: (_chat, context) => void (host = context.host),
    // An opened-again core makes no chat: its host comes with the first turn.
    onStatusChanged: (_chat, _status, context) => void (host = context.host),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
  let closed = false
  const quit = async () => {
    closed = true
    await core.close(true)
  }
  cleanups.push(() => (closed ? undefined : quit()))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const handler = core.serveMcp(url)
  http.on('request', (request, response) => void handler(request, response))

  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  if (fresh) {
    handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    handle({ type: 'gitMode.set', mode })
  }
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const newSpace = (folders: string[]) => {
    handle({ type: 'chat.create', name: 'App', folders })
    return core.chats().findLast((c) => c.name === 'App')!.id
  }
  const entry = (spaceId: string, id: string): WorkerBranch | undefined => chat(spaceId)?.workerBranches?.[id]
  const reports = (spaceId: string, id: string) =>
    chat(spaceId)!.entries.filter((e): e is Extract<ChatEntry, { type: 'worker.report' }> => e.type === 'worker.report' && e.chatId === id)
  const queued = (spaceId: string, id: string) => (chat(spaceId)!.queue ?? []).filter((q) => q.report?.chatId === id)
  const idle = (id: string) => until(() => chat(id)?.status === 'idle' && !chat(id)?.queue?.length)
  // A subagent in the middle of a turn, with its own worktree if it has one.
  const working = async (parentId: string, checkout: 'own' | 'shared' = 'own') => {
    planned.push(held('Never said'))
    const { id } = host!.createChat({ parentId, task: 'Fix the bug', checkout })
    await until(() => chat(id)?.status === 'waiting')
    return id
  }
  const answer = (id: string) => {
    const asked = chat(id)!.entries.findLast((e) => e.type === 'question.asked')!
    if (asked.type !== 'question.asked') throw new Error('no question')
    handle({ type: 'question.respond', chatId: id, requestId: asked.requestId, answers: { 'Go on?': ['Yes'] } })
  }
  // A Kothar tool called by the chat whose session started last.
  const tool = async (name: string, args: unknown) => {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${sessions.at(-1)!.kotharMcp!.token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
    const { result } = await response.json()
    return result.content.map((c: { text: string }) => c.text).join('\n') as string
  }
  return { garage, core, quit, handle, replies, chat, newSpace, entry, reports, queued, idle, working, answer, tool, planned, cwds, host: () => host! }
}

// A space with a repo and a subagent cut off mid-turn, after edit changed its worktree.
async function cutOff(edit: (tree: string) => void = () => {}, inPlace = false) {
  const t = await start(undefined, inPlace ? 'folder' : 'worktree')
  const repo = gitRepo()
  const spaceId = t.newSpace([repo])
  const id = await t.working(spaceId)
  const { path, branch } = t.entry(spaceId, id)!.repos[0]!
  edit(path)
  await t.quit()
  return { garage: t.garage, repo, spaceId, id, path, branch }
}
const uncommitted = (tree: string) => writeFileSync(join(tree, 'wip.txt'), 'wip\n')
const committed = (tree: string) => {
  writeFileSync(join(tree, 'done.txt'), 'done\n')
  git(tree, 'add', '-A')
  git(tree, 'commit', '-q', '-m', 'done')
}
// What chat.json says of a space's subagents, changed while Kothar is closed.
const editSaved = (garage: string, spaceId: string, change: (branches: Record<string, WorkerBranch>) => void) => {
  const file = join(garage, 'chats', spaceId, 'chat.json')
  const saved = JSON.parse(readFileSync(file, 'utf8'))
  change(saved.workerBranches)
  writeFileSync(file, JSON.stringify(saved))
}

describe('a subagent cut off by a restart', () => {
  it('that changed nothing: its worktree goes, and it stays to be carried on in a new one', async () => {
    const { garage, repo, spaceId, id, path } = await cutOff()
    const t = await start(garage)
    await until(() => !t.entry(spaceId, id))
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
    expect(t.chat(id)).toMatchObject({ status: 'idle' })

    t.planned.push(held('Carried on'))
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.chat(id)?.status === 'waiting')
    expect(t.entry(spaceId, id)).toMatchObject({ state: 'working' })
    expect(existsSync(t.entry(spaceId, id)!.repos[0]!.path)).toBe(true)
  })

  it('is told apart from a stopped one for windows, though its log says the same, until it runs again', async () => {
    const { garage, spaceId, id } = await cutOff()
    const t = await start(garage)
    expect(t.chat(id)!.entries.at(-1)).toMatchObject({ error: 'Interrupted', errorKind: 'interrupted' })
    expect(t.chat(id)).toMatchObject({ cutOff: true })
    expect(t.chat(spaceId)).not.toHaveProperty('cutOff')

    t.planned.push(held('Carried on'))
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.chat(id)?.status === 'waiting')
    expect(t.chat(id)).toMatchObject({ cutOff: false })
  })

  for (const [what, edit, counts] of [
    ['uncommitted changes', uncommitted, { files: 1, uncommitted: 1, commits: 0 }],
    ['commits', committed, { files: 1, uncommitted: 0, commits: 1 }],
  ] as const) {
    it(`with ${what}: they wait for review, untouched`, async () => {
      const { garage, repo, spaceId, id, path, branch } = await cutOff(edit)
      const t = await start(garage)
      await until(() => t.entry(spaceId, id)?.state === 'review')
      expect(t.entry(spaceId, id)!.changes).toMatchObject([counts])
      expect(existsSync(path)).toBe(true)
      expect(branchesOf(repo)).toContain(branch)
      expect(t.chat(id)).toMatchObject({ status: 'idle' })
    })
  }

  it('in a folder edited in place: its changes wait, and Squash brings them into the folder', async () => {
    const { garage, repo, spaceId, id } = await cutOff(uncommitted, true)
    const t = await start(garage)
    await until(() => t.entry(spaceId, id)?.state === 'review')
    expect(t.entry(spaceId, id)!.repos[0]).toMatchObject({ inPlace: true })
    t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'squash' })
    await until(() => !t.entry(spaceId, id))
    expect(readFileSync(join(repo, 'wip.txt'), 'utf8')).toBe('wip\n')
  })

  it('carried on, works in the same worktree, counts as working again, and is reviewed once it ends', async () => {
    const { garage, spaceId, id, path } = await cutOff(uncommitted)
    const t = await start(garage)
    await until(() => t.entry(spaceId, id)?.state === 'review')
    t.planned.push(held('Finished'))
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.chat(id)?.status === 'waiting')
    expect(t.entry(spaceId, id)).toMatchObject({ state: 'working', repos: [{ path }] })

    // It runs, so nothing is reviewed under it.
    for (const action of ['merge', 'squash', 'discard', 'keep', 'done'] as const) {
      expect(await t.host().reviewSubagent!(spaceId, id, action)).toMatchObject({ ok: false, reason: expect.stringContaining('still running') })
    }
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)

    t.answer(id)
    await until(() => !t.chat(id) && t.entry(spaceId, id)?.state === 'review')
    expect(t.reports(spaceId, id).at(-1)).toMatchObject({ text: 'Finished' })
  })

  it('carried on at once, while its worktree is still being settled, keeps a worktree to work in', async () => {
    const { garage, spaceId, id } = await cutOff()
    const t = await start(garage)
    t.planned.push(held('Finished'))
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.chat(id)?.status === 'waiting')
    expect(t.entry(spaceId, id)).toMatchObject({ state: 'working' })
    expect(existsSync(t.entry(spaceId, id)!.repos[0]!.path)).toBe(true)
  })

  it('reports to its lead once over two restarts, whether the lead has read it or not', async () => {
    const { garage, spaceId, id } = await cutOff(uncommitted)
    const first = await start(garage)
    expect(first.queued(spaceId, id)).toMatchObject([{ report: { error: CUT_OFF_BY_RESTART } }])
    // Its lead gets all of it; the window knows it by its start, and says it in the user's words (chat.test.tsx).
    expect(CUT_OFF_BY_RESTART).toMatch(/send_message .*stop_chat/)
    expect(CUT_OFF_BY_RESTART.startsWith(CUT_OFF_BY_RESTART_START)).toBe(true)
    await until(() => first.entry(spaceId, id)?.state === 'review')
    await first.quit()

    const second = await start(garage)
    expect(second.queued(spaceId, id)).toHaveLength(1)
    second.core.resume()
    await until(() => second.reports(spaceId, id).length === 1)
    await second.idle(spaceId)
    await second.quit()

    const third = await start(garage)
    expect(third.queued(spaceId, id)).toEqual([])
    expect(third.reports(spaceId, id)).toHaveLength(1)
    expect(third.entry(spaceId, id)?.state).toBe('review')
    // Still there to carry on, as its lead was told.
    expect(third.chat(id)).toMatchObject({ status: 'idle' })
  })

  // A subagent cut off two starts ago, whose lead has read that it was.
  const readLongAgo = async () => {
    const left = await cutOff(uncommitted)
    const t = await start(left.garage)
    t.core.resume()
    await until(() => t.reports(left.spaceId, left.id).length === 1)
    await t.idle(left.spaceId)
    await t.quit()
    return { ...left, t: await start(left.garage) }
  }

  it('carried on after a second restart, works where it stopped, reports, and is gone for good', async () => {
    const { t, garage, spaceId, id, path } = await readLongAgo()
    await until(() => t.entry(spaceId, id)?.state === 'review')
    t.planned.push([{ type: 'text.completed', text: 'Finished' }])
    t.handle({ type: 'chat.send', chatId: id, text: 'Go on' })
    await until(() => t.reports(spaceId, id).length === 2)
    expect(t.reports(spaceId, id)[1]).toMatchObject({ text: 'Finished' })
    expect(t.reports(spaceId, id)[1]).not.toHaveProperty('error')
    expect(t.cwds).toContain(path)
    await until(() => !t.chat(id))
    await t.idle(spaceId)
    await t.quit()
    expect((await start(garage)).chat(id)).toBeUndefined()
  })

  it('cleared after a second restart, is gone for good, its changes left for review', async () => {
    const { t, garage, spaceId, id, path } = await readLongAgo()
    t.handle({ type: 'chat.interrupt', chatId: id })
    expect(t.chat(id)).toBeUndefined()
    await until(() => t.entry(spaceId, id)?.state === 'review')
    await t.quit()
    expect((await start(garage)).chat(id)).toBeUndefined()
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)
  })

  it('left `working` in chat.json by an older version recovers on the next start, its chat still there or not', async () => {
    const { garage, spaceId, id, path } = await cutOff(uncommitted)
    const before = await start(garage)
    await until(() => before.entry(spaceId, id)?.state === 'review')
    await before.quit()
    const stuck = () => editSaved(garage, spaceId, (branches) => void (branches[id]!.state = 'working'))
    stuck()

    const kept = await start(garage)
    expect(kept.chat(id)).toBeDefined()
    await until(() => kept.entry(spaceId, id)?.state === 'review')
    kept.core.resume()
    await until(() => kept.reports(spaceId, id).length === 1)
    await kept.idle(spaceId)
    kept.handle({ type: 'chat.interrupt', chatId: id })
    await until(() => kept.entry(spaceId, id)?.state === 'review')
    await kept.quit()
    stuck()

    const gone = await start(garage)
    expect(gone.chat(id)).toBeUndefined()
    await until(() => gone.entry(spaceId, id)?.state === 'review')
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)
  })

  it('that has a message waiting is about to run, so its worktree is left for it', async () => {
    const { garage, spaceId, id, path } = await cutOff()
    writeFileSync(join(garage, 'chats', id, 'queue.json'), JSON.stringify([{ id: 'q1', text: 'Go on' }]))
    const t = await start(garage)
    t.core.resume()
    // The cut-off report, then the one it makes itself once it has run in the worktree it had.
    await until(() => t.reports(spaceId, id).length === 2)
    expect(t.reports(spaceId, id)[1]).toMatchObject({ text: 'OK' })
    expect(t.cwds).toContain(path)
  })

  it('one that can’t be settled (its repo is gone) stops neither the start nor the others, and loses nothing', async () => {
    const t = await start()
    const [lost, fine] = [gitRepo(), gitRepo()]
    const a = t.newSpace([lost])
    const one = await t.working(a)
    const { path } = t.entry(a, one)!.repos[0]!
    uncommitted(path)
    t.handle({ type: 'chat.create', name: 'Other', folders: [fine] })
    const other = t.core.chats().find((c) => c.name === 'Other')!.id
    const two = await t.working(other)
    uncommitted(t.entry(other, two)!.repos[0]!.path)
    await t.quit()
    const away = `${lost}-away`
    renameSync(lost, away)

    const again = await start(t.garage)
    await until(() => again.entry(other, two)?.state === 'review')
    await until(() => again.entry(a, one)?.state === 'review')
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)
    // The user can still clear it.
    again.handle({ type: 'worker.review', chatId: a, workerId: one, action: 'discard' })
    await until(() => !again.entry(a, one))
  })
})

describe('Stop and review on a subagent that is idle but saved as working', () => {
  // A message queued for it keeps it as it is at start; taken back, nothing will run it.
  const stale = async (edit?: (tree: string) => void) => {
    const left = await cutOff(edit)
    writeFileSync(join(left.garage, 'chats', left.id, 'queue.json'), JSON.stringify([{ id: 'q1', text: 'Go on' }]))
    const t = await start(left.garage)
    t.handle({ type: 'chat.unqueue', chatId: left.id, id: 'q1' })
    expect(t.chat(left.id)).toMatchObject({ status: 'idle' })
    expect(t.entry(left.spaceId, left.id)).toMatchObject({ state: 'working' })
    return { ...left, t }
  }

  it('Stop clears it, its changes left for review', async () => {
    const { t, spaceId, id, path } = await stale(uncommitted)
    t.handle({ type: 'chat.interrupt', chatId: id })
    expect(t.chat(id)).toBeUndefined()
    await until(() => t.entry(spaceId, id)?.state === 'review')
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)
    // Its lead heard it was cut off already.
    expect(t.queued(spaceId, id)).toHaveLength(1)
  })

  it('Stop clears one that changed nothing altogether', async () => {
    const { t, repo, spaceId, id, path } = await stale()
    t.handle({ type: 'chat.interrupt', chatId: id })
    await until(() => !t.entry(spaceId, id))
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(repo).some((b) => b.startsWith('kothar-subagent/'))).toBe(false)
  })

  it('Discard removes what it left', async () => {
    const { t, repo, spaceId, id, path, branch } = await stale(uncommitted)
    t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action: 'discard' })
    await until(() => !t.entry(spaceId, id))
    expect(existsSync(path)).toBe(false)
    expect(branchesOf(repo)).not.toContain(branch)
  })

  it('Keep and Merge act on what it left, and Squash on nothing left says so', async () => {
    const one = await stale(committed)
    const review = (t: typeof one.t, spaceId: string, id: string, action: 'merge' | 'squash' | 'keep') =>
      t.handle({ type: 'worker.review', chatId: spaceId, workerId: id, action })
    review(one.t, one.spaceId, one.id, 'keep')
    await until(() => one.t.entry(one.spaceId, one.id)?.state === 'kept')
    review(one.t, one.spaceId, one.id, 'merge')
    await until(() => !one.t.entry(one.spaceId, one.id))
    const tree = one.t.chat(one.spaceId)!.worktrees![one.repo]!.path
    expect(readFileSync(join(tree, 'done.txt'), 'utf8')).toBe('done\n')

    const none = await stale()
    review(none.t, none.spaceId, none.id, 'squash')
    await until(() => !none.t.entry(none.spaceId, none.id))
    const note = () => none.t.chat(none.spaceId)!.entries.at(-1)
    await until(() => note()?.type === 'extension.note')
    expect(note()).toMatchObject({ text: expect.stringContaining('nothing to review') })
    expect(none.t.replies).toEqual([])
  })

  it('the lead can keep it with review_subagent and clear it with stop_chat, but not one that runs', async () => {
    const { t, spaceId, id } = await stale(uncommitted)
    t.planned.push(held('Read'))
    t.core.resume()
    await until(() => t.chat(spaceId)?.status === 'waiting')
    expect(await t.tool('review_subagent', { workerId: id, action: 'keep' })).toMatch(/^Kept subagent/)
    expect(await t.tool('stop_chat', { chatId: id })).toMatch(/^Cleared /)
    expect(t.chat(id)).toBeUndefined()
    expect(t.entry(spaceId, id)).toMatchObject({ state: 'kept' })
  })

  it('one really running is refused a review, and Stop ends it with a report as before', async () => {
    const t = await start()
    const spaceId = t.newSpace([gitRepo()])
    const id = await t.working(spaceId)
    const { path } = t.entry(spaceId, id)!.repos[0]!
    uncommitted(path)
    expect(await t.host().reviewSubagent!(spaceId, id, 'discard')).toMatchObject({ ok: false, reason: expect.stringContaining('still running') })
    expect(existsSync(join(path, 'wip.txt'))).toBe(true)
    t.handle({ type: 'chat.interrupt', chatId: id })
    await until(() => !t.chat(id) && t.entry(spaceId, id)?.state === 'review' && t.reports(spaceId, id).length === 1)
    expect(t.reports(spaceId, id)[0]).toMatchObject({ error: 'Interrupted' })
  })
})

describe('other subagents a restart cuts off', () => {
  it('one sharing the space’s checkout has nothing to settle, and Stop clears it', async () => {
    const first = await start()
    const spaceId = first.newSpace([gitRepo()])
    const id = await first.working(spaceId, 'shared')
    await first.quit()
    const t = await start(first.garage)
    expect(t.queued(spaceId, id)).toHaveLength(1)
    expect(t.chat(spaceId)!.workerBranches).toBeUndefined()
    t.handle({ type: 'chat.interrupt', chatId: id })
    expect(t.chat(id)).toBeUndefined()
  })

  it('a subagent and the one it started: both wait for review, and the finished one isn’t held at working by the other', async () => {
    const first = await start()
    const spaceId = first.newSpace([gitRepo()])
    const a = await first.working(spaceId)
    const b = await first.working(a)
    for (const id of [a, b]) uncommitted(first.entry(spaceId, id)!.repos[0]!.path)
    first.answer(a)
    await until(() => first.reports(spaceId, a).length === 1)
    await first.idle(spaceId)
    // A finished, but B still runs and will wake it: neither is up for review.
    expect(first.entry(spaceId, a)).toMatchObject({ state: 'working' })
    expect(await first.host().reviewSubagent!(spaceId, a, 'discard')).toMatchObject({ ok: false })
    await first.quit()

    const t = await start(first.garage)
    await until(() => t.entry(spaceId, b)?.state === 'review')
    // B's report wakes A, which then waits on B, though nothing will run B by itself.
    expect(t.entry(spaceId, a)).toMatchObject({ state: 'working' })
    t.core.resume()
    await until(() => t.reports(spaceId, a).length === 2)
    await until(() => t.entry(spaceId, a)?.state === 'review')
    expect(t.chat(a)).toMatchObject({ status: 'idle' })

    // B cleared: A has nothing left to wait for, and goes too. Their work stays.
    t.handle({ type: 'chat.interrupt', chatId: b })
    expect(t.chat(b)).toBeUndefined()
    expect(t.chat(a)).toBeUndefined()
    for (const id of [a, b]) expect(existsSync(join(t.entry(spaceId, id)!.repos[0]!.path, 'wip.txt'))).toBe(true)
  })
})
