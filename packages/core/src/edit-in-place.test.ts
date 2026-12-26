// Where agents edit (Settings → General): a git folder edited in place, as a new install does, against one checked
// out on a branch of its own in the work folder, as an existing install keeps. Fake engine only.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openSettings, seedNewInstall } from './settings-file.ts'
import { openCore } from './core.ts'
import { CHECKOUT_RULES, IN_PLACE_RULES, WORKER_CHECKOUT_RULES, WORKER_END_RULES } from './instructions.ts'
import { localMachine } from './machine.ts'
import type { ClientMessage, CoreMessage, SessionOptions } from './shared.ts'
import { cantSandbox, cantWriteTmp, needs } from './test-env.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir(base = tmpdir()) {
  const dir = realpathSync(mkdtempSync(join(base, 'kothar-in-place-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
const gitRepo = (base?: string) => {
  const dir = join(tempDir(base), 'app')
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), 'committed\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}
const branchesOf = (repo: string) => git(repo, 'for-each-ref', '--format=%(refname:short)', 'refs/heads/').split('\n')

// A core on the fake engine, its garage seeded as a new install (gitMode) or left from before the setting (settings).
// A worker's session writes `edit` where it starts, as an agent's edit would.
// garage: one already there (a restart), whose settings.json is left as it is.
type GarageSettings = { gitMode?: 'folder' | 'worktree'; gitModeVersion?: number }
function start(garageSettings: GarageSettings = { gitMode: 'folder' }, edit?: { file: string; text: string }, existing?: string) {
  const garage = existing ?? tempDir()
  if (!existing) writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, ...garageSettings }))
  const sessions: SessionOptions[] = []
  const script = (options: SessionOptions): FakeStep[] => {
    sessions.push(options)
    if (edit && options.instructions?.includes(WORKER_END_RULES)) writeFileSync(join(options.cwd, edit.file), edit.text)
    return [{ type: 'text.completed', text: 'Done' }]
  }
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
  }
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = (folders: string[]) => {
    handle({ type: 'chat.create', name: 'App', folders })
    return core.chats().findLast((c) => c.name === 'App')!.id
  }
  const send = async (chatId: string) => {
    const before = sessions.length
    handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => chat(chatId)!.status === 'idle' && sessions.length > before)
    return sessions.at(-1)!
  }
  const work = async (spaceId: string, checkout: 'own' | 'shared' = 'own') => {
    const before = sessions.length
    const { id } = host!.createChat({ parentId: spaceId, task: WORKER_TASK, checkout })
    await until(() => !chat(id))
    await until(() => chat(spaceId)!.status === 'idle' && chat(spaceId)!.entries.some((e) => e.type === 'worker.report' && e.chatId === id))
    // Its branches settle once it's gone: waiting for review, or removed when it changed nothing.
    await until(() => chat(spaceId)!.workerBranches?.[id]?.state !== 'working')
    return { id, session: sessions[before]! }
  }
  const itemOf = (chatId: string, path: string) => {
    handle({ type: 'context.get', chatId })
    const reply = replies.findLast((m) => m.type === 'chat.context')
    return reply?.type === 'chat.context' ? reply.items.find((i) => i.path === path) : undefined
  }
  // Review of a worker's changes: the note it leaves in the space, or the error it replies with.
  const review = async (spaceId: string, workerId: string, action: 'merge' | 'squash' | 'discard') => {
    const notes = chat(spaceId)!.entries.length
    const errors = replies.length
    handle({ type: 'worker.review', chatId: spaceId, workerId, action })
    await until(() => chat(spaceId)!.entries.length > notes || replies.slice(errors).some((r) => r.type === 'error'))
    const error = replies.slice(errors).find((r) => r.type === 'error')
    if (error?.type === 'error') return { error: error.message }
    const note = chat(spaceId)!.entries.at(-1)
    return { note: note?.type === 'extension.note' ? note.text : undefined }
  }
  return { core, garage, messages, handle, chat, space, send, work, review, itemOf, sessions, host: () => host! }
}
const WORKER_TASK = 'Fix the bug'

describe('Where agents edit: the setting', () => {
  it('starts a new install in the folder and keeps worktrees for a garage from before the setting', () => {
    const fresh = tempDir()
    seedNewInstall(fresh, 'always-ask')
    expect(JSON.parse(readFileSync(join(fresh, 'settings.json'), 'utf8')).gitMode).toBe('folder')
    expect(openSettings(fresh).settings.gitMode).toBe('folder')

    const earlier = tempDir()
    writeFileSync(join(earlier, 'settings.json'), JSON.stringify({ engines: { fake: true }, workFolder: '/work' }))
    const { settings, save } = openSettings(earlier)
    expect(settings.gitMode).toBe('worktree')
    save()
    expect(JSON.parse(readFileSync(join(earlier, 'settings.json'), 'utf8'))).toEqual({ engines: { fake: true }, workFolder: '/work', gitMode: 'worktree', movedOutVersion: 4, movedOut: ['git', 'notes', 'artifacts', 'deep-research', 'inspector', 'bookmarks'], extensions: { browser: { enabled: true } } })
    // seedNewInstall leaves an existing garage alone.
    seedNewInstall(earlier, 'always-ask')
    expect(openSettings(earlier).settings.gitMode).toBe('worktree')
  })

  it('shows in the work folder settings, and saving it tells every window', () => {
    const t = start({ gitMode: 'worktree', gitModeVersion: 1 })
    expect(t.core.workFolder().gitMode).toBe('worktree')
    t.handle({ type: 'gitMode.set', mode: 'folder' })
    expect(t.core.workFolder().gitMode).toBe('folder')
    expect(t.messages.at(-1)).toMatchObject({ type: 'workFolder.updated', workFolder: { gitMode: 'folder' } })
    expect(JSON.parse(readFileSync(join(t.garage, 'settings.json'), 'utf8')).gitMode).toBe('folder')
    expect(() => t.handle({ type: 'gitMode.set', mode: 'nope' } as never)).toThrow(/Unknown place/)
  })
})

describe('Where agents edit: In the folder', () => {
  it("runs the session in the folder itself, with no branch or checkout, and says so in its instructions", async () => {
    const t = start()
    const repo = gitRepo()
    writeFileSync(join(repo, 'README.md'), 'not committed\n')
    const spaceId = t.space([repo])
    expect(t.itemOf(spaceId, repo)).toMatchObject({ gitMode: 'folder', mode: 'edit' })
    expect(t.itemOf(spaceId, repo)).not.toHaveProperty('git')

    const session = await t.send(spaceId)
    const workDir = join(t.garage, 'work', spaceId)
    expect(session.cwd).toBe(repo)
    expect(session.extraDirs).toEqual([workDir])
    expect(session.instructions).toContain(`${IN_PLACE_RULES}\n- ${repo}`)
    expect(session.instructions).not.toContain(CHECKOUT_RULES)
    expect(t.chat(spaceId)?.worktrees).toBeUndefined()
    expect(branchesOf(repo)).toEqual(['main'])
    // The user's uncommitted work is where the agent works.
    expect(readFileSync(join(session.cwd, 'README.md'), 'utf8')).toBe('not committed\n')
  })

  it("lets the sandbox write the folder and commit, but keeps the repo's hooks and config read only", async () => {
    const t = start()
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { sandbox } = await t.send(spaceId)
    const workDir = join(t.garage, 'work', spaceId)
    expect(sandbox?.writable).toEqual([workDir, repo])
    expect(sandbox?.readOnly).toEqual(expect.arrayContaining([join(repo, '.git', 'hooks'), join(repo, '.git', 'config')]))
  })

  it("adds a linked worktree's repository, outside the folder, so commits there work too", async () => {
    const t = start()
    const main = gitRepo()
    const linked = join(tempDir(), 'linked')
    git(main, 'worktree', 'add', '-q', '-b', 'side', linked)
    const spaceId = t.space([linked])
    const { sandbox } = await t.send(spaceId)
    const common = join(main, '.git')
    expect(sandbox?.writable).toEqual(expect.arrayContaining([linked, join(common, 'worktrees', 'linked'), join(common, 'objects'), join(common, 'refs')]))
    expect(sandbox?.readOnly).toEqual(expect.arrayContaining([join(common, 'hooks'), join(common, 'config')]))
  })

  it('gives a subagent a copy of its own from the last commit, so its work comes back for review', async () => {
    const t = start({ gitMode: 'folder' }, { file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    writeFileSync(join(repo, 'README.md'), 'not committed\n')
    const spaceId = t.space([repo])
    const { id, session } = await t.work(spaceId)
    const copy = join(t.garage, 'work', spaceId, 'workers', id, basename(repo))
    expect(session.cwd).toBe(copy)
    expect(session.instructions).toContain(WORKER_CHECKOUT_RULES)
    expect(session.instructions).not.toContain(IN_PLACE_RULES)
    // Its copy starts from the last commit: the user's uncommitted edit isn't in it, and its edit isn't in the folder.
    expect(readFileSync(join(copy, 'README.md'), 'utf8')).toBe('committed\n')
    expect(existsSync(join(repo, 'fix.txt'))).toBe(false)
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('not committed\n')
    const entry = t.chat(spaceId)?.workerBranches?.[id]
    expect(entry).toMatchObject({ state: 'review', repos: [{ folder: repo, path: copy, into: 'main', inPlace: true }] })
    expect(branchesOf(repo)).toContain(entry!.repos[0]!.branch)
    // The lead still works in the folder itself, and nothing is checked out for the space.
    expect((await t.send(spaceId)).cwd).toBe(repo)
    expect(t.chat(spaceId)?.worktrees).toBeUndefined()
  })

  it('still lets a subagent share the folder when it has no copy of its own', async () => {
    const t = start({ gitMode: 'folder' }, { file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { session } = await t.work(spaceId, 'shared')
    expect(session.cwd).toBe(repo)
    expect(session.instructions).not.toContain(WORKER_CHECKOUT_RULES)
    expect(readFileSync(join(repo, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(t.chat(spaceId)?.workerBranches).toBeUndefined()
    expect(branchesOf(repo)).toEqual(['main'])
  })

  it("merges a subagent's copy into the branch the folder has checked out now, keeping the user's own edits", async () => {
    const t = start({ gitMode: 'folder' }, { file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    const branch = t.chat(spaceId)!.workerBranches![id]!.repos[0]!.branch
    // The user moved on: another branch, a commit of their own and an edit not committed, none of them in its files.
    git(repo, 'checkout', '-q', '-b', 'feature')
    writeFileSync(join(repo, 'mine.txt'), 'mine\n')
    git(repo, 'add', '-A')
    git(repo, 'commit', '-q', '-m', 'mine')
    writeFileSync(join(repo, 'README.md'), 'not committed\n')

    const { note } = await t.review(spaceId, id, 'squash')
    expect(note).toMatch(/into feature \(app\)/)
    expect(git(repo, 'log', '-1', '--format=%s', 'feature')).toBe(WORKER_TASK)
    expect(readFileSync(join(repo, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('not committed\n')
    expect(git(repo, 'log', '-1', '--format=%s', 'main')).toBe('first')
    expect(branchesOf(repo)).not.toContain(branch)
    expect(t.chat(spaceId)?.workerBranches).toBeUndefined()
  })

  it("refuses a merge that would touch the user's uncommitted edits, or conflicts, and keeps the subagent's branch", async () => {
    const t = start({ gitMode: 'folder' }, { file: 'README.md', text: 'theirs\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { id } = await t.work(spaceId)
    const branch = t.chat(spaceId)!.workerBranches![id]!.repos[0]!.branch

    // An edit of the user's to the file it changed: nothing starts.
    writeFileSync(join(repo, 'README.md'), 'mine, not committed\n')
    expect((await t.review(spaceId, id, 'merge')).error).toMatch(/uncommitted edits to README\.md.*nothing was merged/)
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('mine, not committed\n')
    expect(git(repo, 'log', '-1', '--format=%s', 'main')).toBe('first')

    // Staged work of the user's: nothing starts either.
    git(repo, 'add', 'README.md')
    expect((await t.review(spaceId, id, 'merge')).error).toMatch(/staged changes/)
    git(repo, 'reset', '-q')

    // Committed, it conflicts: the merge is undone, the user's other edit stays, and the branch waits.
    git(repo, 'commit', '-qam', 'mine')
    writeFileSync(join(repo, 'notes.txt'), 'untouched\n')
    const { note } = await t.review(spaceId, id, 'merge')
    expect(note).toMatch(/app conflicts, so it was left as it was/)
    expect(git(repo, 'status', '--porcelain')).toBe('?? notes.txt')
    expect(readFileSync(join(repo, 'README.md'), 'utf8')).toBe('mine, not committed\n')
    expect(branchesOf(repo)).toContain(branch)
    expect(git(repo, 'show', `${branch}:README.md`)).toBe('theirs')
    expect(t.chat(spaceId)?.workerBranches?.[id]).toMatchObject({ state: 'review' })
  })

  it('lets a space pick worktrees for one folder, and go back to the setting', async () => {
    const t = start()
    const repo = gitRepo()
    const other = gitRepo()
    const spaceId = t.space([repo, other])
    t.handle({ type: 'context.gitMode', chatId: spaceId, path: repo, mode: 'worktree' })
    expect(t.chat(spaceId)?.gitModes).toEqual({ [repo]: 'worktree' })
    expect(t.itemOf(spaceId, repo)).toMatchObject({ git: true, gitMode: 'worktree' })
    expect(t.itemOf(spaceId, other)).toMatchObject({ gitMode: 'folder' })

    const session = await t.send(spaceId)
    const tree = join(t.garage, 'work', spaceId, basename(repo))
    expect(session.cwd).toBe(tree)
    expect(session.extraDirs).toContain(other)
    expect(session.instructions).toContain(CHECKOUT_RULES)
    expect(session.instructions).toContain(`${IN_PLACE_RULES}\n- ${other}`)
    expect(t.host().space(spaceId)?.checkouts.map((c) => c.folder)).toEqual([repo])

    // Back to the setting: the old checkout stays on disk, but the space works in the folder and Changes shows it.
    t.handle({ type: 'context.gitMode', chatId: spaceId, path: repo, mode: undefined })
    expect(t.chat(spaceId)?.gitModes).toBeUndefined()
    expect((await t.send(spaceId)).cwd).toBe(repo)
    expect(t.host().space(spaceId)?.checkouts).toEqual([])
    expect(() => t.handle({ type: 'context.gitMode', chatId: spaceId, path: repo, mode: 'nope' } as never)).toThrow(/Unknown place/)
    expect(() => t.handle({ type: 'context.folderMode', chatId: spaceId, path: repo, mode: 'readOnly' })).toThrow(/pick where agents edit/)
  })

  it.skipIf(process.platform !== 'darwin')('lets an agent edit and commit in the folder but not touch its hooks or config', async (context) => {
    needs(context, cantSandbox, cantWriteTmp)
    const t = start()
    // Outside the per-user temp folder, which a sandbox leaves writable.
    const repo = gitRepo('/tmp')
    const spaceId = t.space([repo])
    const options = await t.send(spaceId)
    const run = (command: string) => localMachine.run('/bin/sh', ['-c', command], { cwd: options.cwd, sandbox: options.sandbox })
    const identity = '-c user.name=Agent -c user.email=agent@example.com'
    expect(await run(`echo change > README.md && git ${identity} commit -qam work`)).toMatchObject({ code: 0 })
    expect(git(repo, 'log', '-1', '--format=%s', 'main')).toBe('work')
    for (const escape of [`echo x > .git/hooks/post-checkout`, `git config core.fsmonitor true`]) {
      expect((await run(escape)).code, escape).not.toBe(0)
    }
  })
})

describe('Where agents edit: On a separate branch', () => {
  it('checks git folders out when the setting says so', async () => {
    const t = start({ gitMode: 'worktree', gitModeVersion: 1 })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    expect(t.itemOf(spaceId, repo)).toMatchObject({ git: true, gitMode: 'worktree' })
    const session = await t.send(spaceId)
    expect(session.cwd).toBe(join(t.garage, 'work', spaceId, basename(repo)))
    expect(branchesOf(repo)).toEqual(['kothar/app', 'main'])
  })
})

describe('Where agents edit: older installs move to In the folder', () => {
  const settingsOf = (garage: string) => JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  const writeSettings = (garage: string, change: (saved: Record<string, unknown>) => Record<string, unknown>) =>
    writeFileSync(join(garage, 'settings.json'), JSON.stringify(change(settingsOf(garage))))

  it("moves once, keeping a space on its copy while it holds work, and leaves the user's own picks alone", async () => {
    // Before: spaces on worktrees, as an older install has them.
    const old = start({ gitMode: 'worktree', gitModeVersion: 1 }, { file: 'fix.txt', text: 'fixed\n' })
    const [clean, dirty, ahead, waiting, pickedIn, pickedOut] = [gitRepo(), gitRepo(), gitRepo(), gitRepo(), gitRepo(), gitRepo()]
    const ids: Record<string, string> = {}
    for (const [name, repo] of Object.entries({ clean, dirty, ahead, waiting })) {
      ids[name] = old.space([repo])
      await old.send(ids[name]!)
    }
    const treeOf = (id: string, repo: string) => old.chat(id)!.worktrees![repo]!
    writeFileSync(join(treeOf(ids.dirty!, dirty).path, 'draft.txt'), 'not committed\n')
    writeFileSync(join(treeOf(ids.ahead!, ahead).path, 'done.txt'), 'committed\n')
    git(treeOf(ids.ahead!, ahead).path, 'add', '-A')
    git(treeOf(ids.ahead!, ahead).path, 'commit', '-qm', 'on the copy')
    // A subagent's copy waiting to merge into the space's checkout.
    const { id: workerId } = await old.work(ids.waiting!)
    expect(old.chat(ids.waiting!)?.workerBranches?.[workerId]).toMatchObject({ state: 'review' })
    ids.picked = old.space([pickedIn, pickedOut])
    old.handle({ type: 'context.gitMode', chatId: ids.picked, path: pickedIn, mode: 'folder' })
    old.handle({ type: 'context.gitMode', chatId: ids.picked, path: pickedOut, mode: 'worktree' })
    await old.send(ids.picked)
    const cleanTree = treeOf(ids.clean!, clean)
    await old.core.close(true)
    // From before the migration: no version, and worktrees as the setting.
    writeSettings(old.garage, ({ gitModeVersion: _, ...saved }) => ({ ...saved, gitMode: 'worktree' }))

    const t = start(undefined, undefined, old.garage)
    // At once: In the folder, every space that had a checkout held on it while it's looked at.
    expect(t.core.workFolder().gitMode).toBe('folder')
    expect(settingsOf(t.garage)).toMatchObject({ gitMode: 'folder', gitModeVersion: 1, gitModeNotice: { kept: 4 } })
    await until(() => t.core.workFolder().gitModeNotice?.kept === 3)
    expect(t.messages.findLast((m) => m.type === 'workFolder.updated')).toMatchObject({ workFolder: { gitModeNotice: { kept: 3 } } })

    // The clean space works in the folder now; its old checkout and branch stay on disk.
    expect(t.chat(ids.clean!)?.gitModes).toBeUndefined()
    expect((await t.send(ids.clean!)).cwd).toBe(clean)
    expect(existsSync(cleanTree.path)).toBe(true)
    expect(branchesOf(clean)).toContain(cleanTree.branch)
    // The others stay on their copies, so nothing in them is stranded.
    for (const [name, repo] of [['dirty', dirty], ['ahead', ahead], ['waiting', waiting]] as const) {
      expect(t.chat(ids[name]!)?.gitModes, name).toEqual({ [repo]: 'worktree' })
      expect((await t.send(ids[name]!)).cwd, name).toBe(join(t.garage, 'work', ids[name]!, basename(repo)))
    }
    expect(t.chat(ids.picked)?.gitModes).toEqual({ [pickedIn]: 'folder', [pickedOut]: 'worktree' })

    // OK: gone for good, in every window.
    t.handle({ type: 'gitMode.dismissNotice' })
    expect(t.core.workFolder().gitModeNotice).toBeUndefined()
    expect(settingsOf(t.garage)).not.toHaveProperty('gitModeNotice')
    expect(t.messages.at(-1)).toMatchObject({ type: 'workFolder.updated' })
    await t.core.close(true)

    // Once only: a user who picks On a separate branch again keeps it.
    writeSettings(t.garage, (saved) => ({ ...saved, gitMode: 'worktree' }))
    const again = start(undefined, undefined, t.garage)
    expect(again.core.workFolder().gitMode).toBe('worktree')
    expect(again.core.workFolder().gitModeNotice).toBeUndefined()
  })

  it('tells an older install with no checkouts, and leaves one already in the folder be', () => {
    const t = start({})
    expect(t.core.workFolder()).toMatchObject({ gitMode: 'folder', gitModeNotice: { kept: 0 } })
    expect(settingsOf(t.garage)).toMatchObject({ gitModeVersion: 1, gitModeNotice: { kept: 0 } })

    const already = start({ gitMode: 'folder' })
    expect(already.core.workFolder().gitModeNotice).toBeUndefined()
    expect(settingsOf(already.garage)).toMatchObject({ gitMode: 'folder', gitModeVersion: 1 })
    expect(settingsOf(already.garage)).not.toHaveProperty('gitModeNotice')

    const fresh = tempDir()
    seedNewInstall(fresh, 'always-ask')
    expect(settingsOf(fresh)).toMatchObject({ gitMode: 'folder', gitModeVersion: 1 })
  })
})
