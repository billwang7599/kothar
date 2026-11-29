import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionChat, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { storageAt } from './extension-host.ts'
import { WORKER_END_RULES } from './instructions.ts'
import type { ClientMessage, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-worker-end-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const git = (dir: string, ...args: string[]) =>
  execFileSync('git', ['-C', dir, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
const gitRepo = () => {
  const dir = join(tempDir(), 'app')
  mkdirSync(dir, { recursive: true })
  git(dir, 'init', '-q', '-b', 'main')
  writeFileSync(join(dir, 'README.md'), 'committed\n')
  git(dir, 'add', '-A')
  git(dir, 'commit', '-q', '-m', 'first')
  return dir
}

const HOME: ExtensionChat = { id: 'main', name: 'Home', instructions: 'HOME ROLE' }
const PARENT_VIEW = "Your parent chat's memory"

function start() {
  const garage = tempDir()
  const sessions: SessionOptions[] = []
  const script = (options: SessionOptions): FakeStep[] => {
    sessions.push(options)
    return [{ type: 'text.completed', text: 'Done' }]
  }
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    chats: [HOME],
    onChatCreated: (_chat, context) => void (host = context.host),
  }
  const core = openCore({ garage, adapters: [createFakeAdapter(script, 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension] })
  cleanups.push(() => core.close(true))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const idle = (id: string) => until(() => chat(id)?.status === 'idle' && (chat(id)?.queue?.length ?? 0) === 0)
  const send = async (chatId: string) => {
    const before = sessions.length
    handle({ type: 'chat.send', chatId, text: 'hi' })
    await until(() => sessions.length > before)
    await idle(chatId)
    return sessions[before]!
  }
  const space = async (folders: string[] = []) => {
    handle({ type: 'chat.create', name: 'App', folders })
    const id = core.chats().findLast((c) => c.name === 'App')!.id
    const lead = await send(id)
    return { id, lead }
  }
  const work = async (spaceId: string, checkout: 'own' | 'shared') => {
    const { id } = host!.createChat({ parentId: spaceId, task: 'Fix the bug', checkout })
    await until(() => !chat(id))
    await idle(spaceId)
    return { id, session: sessions.find((s) => s.instructions.includes(PARENT_VIEW))! }
  }
  return { garage, chat, send, space, work, host: () => host! }
}

describe('what a worker is told about its end', () => {
  it('tells a worker with its own checkouts, and not its lead', async () => {
    const t = start()
    const { id, lead } = await t.space([gitRepo()])
    const { session } = await t.work(id, 'own')
    expect(session.instructions).toContain(WORKER_END_RULES)
    expect(lead.instructions).not.toContain(WORKER_END_RULES)
  })

  it('tells a worker that shares its space’s folders', async () => {
    const t = start()
    const { id } = await t.space()
    const { session } = await t.work(id, 'shared')
    expect(session.instructions).toContain(WORKER_END_RULES)
  })

  it('never tells an extension’s own chat', async () => {
    const t = start()
    const home = await t.send('main')
    expect(home.instructions).toContain('HOME ROLE')
    expect(home.instructions).not.toContain(WORKER_END_RULES)
  })
})

describe('a removed chat’s storage', () => {
  it('drops a late summary for a removed worker and leaves no folder behind', async () => {
    const t = start()
    const { id: spaceId } = await t.space()
    const { id } = t.host().createChat({ parentId: spaceId, task: 'Fix the bug', checkout: 'shared' })
    const storage = t.host().chatStorage(id)
    const dir = storage.dir
    await until(() => !t.chat(id))
    await until(() => !existsSync(dir))

    storage.append('summaries.jsonl', '{"key":"0+1"}\n')
    storage.write('rolling.json', '{}')
    expect(existsSync(dir)).toBe(false)
    expect(storage.read('summaries.jsonl')).toBeUndefined()
  })

  it('still writes, appends and makes subfolders in a live chat’s folder', () => {
    const dir = join(tempDir(), 'chat')
    mkdirSync(dir)
    const storage = storageAt(dir, 'files in this chat', [], { whileDirExists: true })

    storage.write('a.md', 'one')
    storage.append('a.md', ' two')
    storage.write('deep/b.md', 'three')
    expect(readFileSync(join(dir, 'a.md'), 'utf8')).toBe('one two')
    expect(readFileSync(join(dir, 'deep', 'b.md'), 'utf8')).toBe('three')
  })

  it('still makes an extension’s own storage folder when it is missing', () => {
    const dir = join(tempDir(), 'extensions', 'demo')
    const storage = storageAt(dir, 'storage')

    storage.append('log.jsonl', 'x\n')
    expect(readFileSync(join(dir, 'log.jsonl'), 'utf8')).toBe('x\n')
  })
})
