// A held chat (paused for a usage limit, say) that can't be carried on: its engine is off, its folder is gone. The
// pause stays, so it can be resumed once that's put right; and one already let go of ends with its reason. Either way
// nobody is left waiting on a chat that sits idle, and queued messages keep their order.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

const LIMIT = 'The usage limit is reached'
const PROMPT = 'Carry on where you stopped'

// Every session's prompt and emit, in the order they started; a turn runs until the test ends it.
async function start() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-failed-resume-')))
  dirs.push(garage)
  const live: { prompt: string; emit: (event: EngineEvent) => void }[] = []
  const adapter: Adapter = {
    id: 'fake',
    name: 'Fake',
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, _options, emit) => ({
      prompt(prompt) {
        live.push({ prompt, emit })
        emit({ type: 'turn.started' })
      },
      interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
      respond() {},
      close() {},
    }),
  }
  let host!: ExtensionHost
  // Holds a chat whose turn hit a limit until its button is pressed, and carries it on then.
  const hold: Extension = {
    id: 'hold',
    name: 'Hold',
    description: '',
    enabledByDefault: true,
    onStart: (context) => void (host = context.host),
    onTurnCompleted({ chat, errorKind }, context) {
      if (errorKind === 'rate_limit') context.host.wait(chat.id, { text: 'Paused', buttons: [{ id: 'now', label: 'Resume now' }], keep: true })
    },
    onWaitAction: (chat, _answer, context) => context.host.continue(chat.id, PROMPT),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [hold] })
  cores.push(core)
  const errors: string[] = []
  core.onMessage((m: CoreMessage) => m.type === 'error' && errors.push(m.message))
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  const engine = (enabled: boolean) => handle({ type: 'engine.setEnabled', engine: 'fake', enabled })
  engine(true)
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'extension.setEnabled', extensionId: 'hold', enabled: true })
  // Extensions start once the engines have answered.
  await core.refreshEngines()
  await until(() => !!host)
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = (folders?: string[]) => {
    handle({ type: 'chat.create', name: 'Space', ...(folders && { folders }) })
    return core.chats().find((c) => c.name === 'Space')!.id
  }
  const limited = (n: number) => live[n]!.emit({ type: 'turn.completed', error: LIMIT, errorKind: 'rate_limit' })
  const resume = (id: string) => handle({ type: 'extension.wait.answer', chatId: id, extension: 'hold', button: 'now' })
  const heldFile = (id: string) => join(garage, 'chats', id, 'held.json')
  return { garage, live, errors, handle, engine, chat, space, limited, resume, heldFile, host }
}

const pausedSubagent = async () => {
  const t = await start()
  const lead = t.space()
  const worker = t.host.createChat({ name: 'Helper', parentId: lead, task: 'Do the task' }).id
  await until(() => t.live.length === 1)
  t.limited(0)
  expect(t.chat(worker)?.status).toBe('waiting')
  return { ...t, lead, worker }
}

it('a subagent whose resume is refused stays paused, and resumes once it can', async () => {
  const t = await pausedSubagent()
  t.engine(false)
  t.resume(t.worker)
  expect(t.errors.join()).toContain('Fake is off')
  expect(t.chat(t.worker)).toMatchObject({ status: 'waiting', waits: [{ extension: 'hold' }] })
  expect(existsSync(t.heldFile(t.worker))).toBe(true)

  t.engine(true)
  t.resume(t.worker)
  expect(t.live[1]?.prompt).toContain(PROMPT)
  t.live[1]!.emit({ type: 'text.completed', text: 'All done' })
  t.live[1]!.emit({ type: 'turn.completed' })
  await until(() => t.live.length === 3)
  expect(t.live[2]!.prompt).toContain('All done')
  expect(t.chat(t.worker)).toBeUndefined()
})

it('Stop ends a subagent whose resume was refused, and its lead hears why', async () => {
  const t = await pausedSubagent()
  t.engine(false)
  t.resume(t.worker)
  t.engine(true)
  t.handle({ type: 'chat.interrupt', chatId: t.worker })
  await until(() => t.live.length === 2)
  expect(t.live[1]!.prompt).toContain(LIMIT)
  expect(t.chat(t.worker)).toBeUndefined()
})

it('a space keeps its queue behind the paused turn, which goes first once it resumes', async () => {
  const t = await start()
  const id = t.space()
  t.handle({ type: 'chat.send', chatId: id, text: 'Build it' })
  t.handle({ type: 'chat.send', chatId: id, text: 'and then this' })
  t.limited(0)
  t.engine(false)
  t.resume(id)
  t.engine(true)
  expect(t.chat(id)).toMatchObject({ status: 'waiting', queue: [{ text: 'and then this' }] })
  expect(t.live).toHaveLength(1)

  t.resume(id)
  expect(t.live[1]?.prompt).toContain(PROMPT)
  t.live[1]!.emit({ type: 'turn.completed' })
  await until(() => t.live.length === 3)
  expect(t.live[2]!.prompt).toContain('and then this')
  expect(t.chat(id)!.queue).toEqual([])
})

// Resumed while the last turn's changes line is still made (a git status), so it only starts after: too late to keep
// the pause.
it('one that fails after the pause was let go of ends with its reason, and the queue goes once it can', async () => {
  const t = await start()
  const repo = join(t.garage, 'repo')
  mkdirSync(repo)
  const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo })
  git('init', '-q')
  git('commit', '-q', '--allow-empty', '-m', 'first')
  const id = t.space([repo])
  t.handle({ type: 'chat.send', chatId: id, text: 'Build it' })
  await until(() => t.live.length === 1)
  t.handle({ type: 'chat.send', chatId: id, text: 'and then this' })
  // A command in a git folder: what it changed is asked of git, which takes a moment.
  t.live[0]!.emit({ type: 'tool.started', toolId: 'a', name: 'Bash', kind: 'shell', summary: 'make', input: {} })
  t.live[0]!.emit({ type: 'tool.completed', toolId: 'a', output: '', isError: false })
  t.limited(0)
  t.resume(id)
  expect(t.chat(id)?.status).toBe('idle')
  t.engine(false)
  await until(() => t.errors.some((error) => error.includes('Fake is off')))
  expect(t.chat(id)).toMatchObject({ status: 'idle', queue: [{ text: 'and then this' }] })
  t.engine(true)
  await until(() => t.live.length === 2)
  expect(t.live[1]!.prompt).toContain('and then this')
  expect(t.chat(id)!.queue).toEqual([])
})
