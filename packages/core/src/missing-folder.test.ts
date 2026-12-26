// A space's folder that was moved, renamed or is on a drive that isn't connected: the windows and the agent both hear
// it, sending still works, and what Kothar made of the folder is left alone.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { missingFolderRules } from './instructions.ts'
import type { ClientMessage, CoreMessage, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function start(gitMode: 'folder' | 'worktree' = 'folder') {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-missing-')))
  cleanups.push(() => rmSync(root, { recursive: true, force: true }))
  const garage = join(root, 'garage')
  mkdirSync(garage)
  writeFileSync(join(garage, 'settings.json'), JSON.stringify({ engines: {}, gitMode, gitModeVersion: 1 }))
  const sessions: SessionOptions[] = []
  const adapter = createFakeAdapter((options) => (sessions.push(options), [{ type: 'text.completed', text: 'Done' }]), 0)
  const core = openCore({ garage, home: root, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [] })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(root, 'work') })
  const project = join(root, 'code', 'invoices')
  mkdirSync(project, { recursive: true })
  writeFileSync(join(project, 'AGENTS.md'), 'Use tabs.\n')
  const create = () => {
    handle({ type: 'chat.create', name: 'Invoices', folders: [project] })
    return core.chats().findLast((c) => c.name === 'Invoices')!.id
  }
  const chat = (id: string) => core.chats().find((c) => c.id === id)!
  const send = async (id: string) => {
    const before = sessions.length
    handle({ type: 'chat.send', chatId: id, text: 'Go' })
    await until(() => sessions.length > before && chat(id).status === 'idle' && !chat(id).queue.length)
    return sessions.at(-1)!
  }
  // The folder's item as the windows were last told, or as one asking now is.
  const folderIn = (found: CoreMessage | undefined) => (found?.type === 'chat.context' ? found.items.find((i) => i.section === 'folders') : undefined)
  const told = () => folderIn(messages.findLast((m) => m.type === 'chat.context'))
  const asked = (id: string) => (handle({ type: 'context.get', chatId: id }), folderIn(replies.findLast((m) => m.type === 'chat.context')))
  const contexts = () => messages.filter((m) => m.type === 'chat.context').length
  return { root, project, moved: join(root, 'code', 'moved'), create, chat, send, told, asked, contexts, sessions }
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()

describe('a folder that is gone', () => {
  it('is said to the agent and to every window as a turn starts, and no more once it is back', async () => {
    const t = start()
    const id = t.create()
    const contexts = t.contexts()
    expect((await t.send(id)).instructions).toContain('Use tabs.')
    // Nothing missing: a turn sends the windows nothing about it.
    expect(t.contexts()).toBe(contexts)

    renameSync(t.project, t.moved)
    const gone = await t.send(id)
    expect(gone.instructions).toContain(`The attached folder ${t.project} isn't where Kothar last found it`)
    expect(gone.instructions).toContain("don't create it again there")
    expect(gone.instructions).not.toContain('Use tabs.')
    expect(t.told()).toMatchObject({ path: t.project, missing: true, was: '~/code/invoices' })
    // Kothar didn't make it again.
    expect(existsSync(t.project)).toBe(false)

    renameSync(t.moved, t.project)
    const back = await t.send(id)
    expect(back.instructions).toContain('Use tabs.')
    expect(back.instructions).not.toContain('last found')
    expect(t.told()?.missing).toBeUndefined()
    const after = t.contexts()
    await t.send(id)
    expect(t.contexts()).toBe(after)
  })

  it('is said to a window that asks, before anything is sent', () => {
    const t = start()
    const id = t.create()
    expect(t.asked(id)?.missing).toBeUndefined()
    renameSync(t.project, t.moved)
    expect(t.asked(id)).toMatchObject({ missing: true, was: '~/code/invoices' })
  })

  it('keeps its worktree, named to the agent, and works in it again once the folder is back', async () => {
    const t = start('worktree')
    git(t.project, 'init', '-q', '-b', 'main')
    git(t.project, 'add', '-A')
    git(t.project, 'commit', '-q', '-m', 'first')
    const id = t.create()
    const worktree = (await t.send(id)).cwd
    writeFileSync(join(worktree, 'draft.txt'), 'not committed\n')

    renameSync(t.project, t.moved)
    const gone = await t.send(id)
    expect(gone.cwd).not.toBe(worktree)
    expect(gone.instructions).toContain(`Leave ${worktree} as it is`)
    expect(t.told()).toMatchObject({ missing: true, was: '~/code/invoices' })
    expect(existsSync(join(worktree, 'draft.txt'))).toBe(true)

    renameSync(t.moved, t.project)
    expect((await t.send(id)).cwd).toBe(worktree)
    expect(git(worktree, 'status', '--short')).toContain('draft.txt')
  })
})

it('names several folders in one line', () => {
  const text = missingFolderRules([{ path: '/a/one' }, { path: '/b/two' }])
  expect(text).toContain("These attached folders aren't where Kothar last found them: /a/one, /b/two (")
  expect(text).not.toContain('\n')
})
