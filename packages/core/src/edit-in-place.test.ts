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
import { openSettings, seedNewInstall } from './chat-store.ts'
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
function start(garageSettings: { gitMode?: 'folder' | 'worktree' } = { gitMode: 'folder' }, edit?: { file: string; text: string }) {
  const garage = tempDir()
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, ...garageSettings }))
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
  const work = async (spaceId: string) => {
    const before = sessions.length
    const { id } = host!.createChat({ parentId: spaceId, task: WORKER_TASK, checkout: 'own' })
    await until(() => !chat(id))
    await until(() => chat(spaceId)!.status === 'idle' && chat(spaceId)!.entries.some((e) => e.type === 'worker.report' && e.chatId === id))
    return { id, session: sessions[before]! }
  }
  const itemOf = (chatId: string, path: string) => {
    handle({ type: 'context.get', chatId })
    const reply = replies.findLast((m) => m.type === 'chat.context')
    return reply?.type === 'chat.context' ? reply.items.find((i) => i.path === path) : undefined
  }
  return { core, garage, messages, handle, chat, space, send, work, itemOf, sessions, host: () => host! }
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
    expect(JSON.parse(readFileSync(join(earlier, 'settings.json'), 'utf8'))).toEqual({ engines: { fake: true }, workFolder: '/work', gitMode: 'worktree' })
    // seedNewInstall leaves an existing garage alone.
    seedNewInstall(earlier, 'always-ask')
    expect(openSettings(earlier).settings.gitMode).toBe('worktree')
  })

  it('shows in the work folder settings, and saving it tells every window', () => {
    const t = start({})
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

  it("has a subagent share the folder: no worktree, branch or review of its own", async () => {
    const t = start({ gitMode: 'folder' }, { file: 'fix.txt', text: 'fixed\n' })
    const repo = gitRepo()
    const spaceId = t.space([repo])
    const { session } = await t.work(spaceId)
    expect(session.cwd).toBe(repo)
    expect(session.instructions).not.toContain(WORKER_CHECKOUT_RULES)
    expect(readFileSync(join(repo, 'fix.txt'), 'utf8')).toBe('fixed\n')
    expect(t.chat(spaceId)?.workerBranches).toBeUndefined()
    expect(branchesOf(repo)).toEqual(['main'])
    expect(existsSync(join(t.garage, 'work', spaceId, 'workers'))).toBe(false)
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
  it('works as before for a garage from before the setting', async () => {
    const t = start({})
    const repo = gitRepo()
    const spaceId = t.space([repo])
    expect(t.itemOf(spaceId, repo)).toMatchObject({ git: true, gitMode: 'worktree' })
    const session = await t.send(spaceId)
    expect(session.cwd).toBe(join(t.garage, 'work', spaceId, basename(repo)))
    expect(branchesOf(repo)).toEqual(['kothar/app', 'main'])
  })
})
