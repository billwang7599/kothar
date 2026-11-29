import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { openCore, type Core } from './core.ts'
import type { Adapter, Session } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

/** An engine whose turn runs until the test ends it, and which takes steers in only when the test says. */
function steeringEngine({ canUnsteer }: { canUnsteer: boolean }) {
  let emit: (event: EngineEvent) => void = () => {}
  const waiting: string[] = []
  const adapter: Adapter = {
    id: 'steer',
    steering: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, sessionEmit) {
      emit = sessionEmit
      const session: Session = {
        prompt: () => emit({ type: 'turn.started' }),
        steer: (id) => void waiting.push(id),
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted' }),
        respond() {},
        close() {},
      }
      if (canUnsteer) {
        session.unsteer = (id) => {
          if (!waiting.includes(id)) return
          waiting.splice(waiting.indexOf(id), 1)
          emit({ type: 'steer.returned', id })
        }
      }
      return session
    },
  }
  const land = () => {
    for (const id of waiting.splice(0)) emit({ type: 'steer.landed', id })
  }
  return { adapter, land, end: () => emit({ type: 'turn.completed' }) }
}

function start(adapter: Adapter) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-unsteer-')))
  dirs.push(garage)
  const core = openCore({ garage, adapters: [adapter], defaultEngine: adapter.id, machine: sandboxingMachine })
  cores.push(core)
  const handle = (m: Parameters<Core['handle']>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: adapter.id, enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  const users = () => chat().entries.flatMap((e) => (e.type === 'user.message' ? [e.text] : []))
  return { handle, chatId, chat, users }
}

it('takes back a steer the engine has not taken in, so the turn never sees it and it is not queued again', async () => {
  const engine = steeringEngine({ canUnsteer: true })
  const t = start(engine.adapter)
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one' })
  await until(() => t.chat().status === 'running')
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'wrong idea', steer: true })
  const [steered] = t.chat().queue
  expect(steered).toMatchObject({ text: 'wrong idea', steering: true, takeBack: true })

  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: steered!.id })
  expect(t.chat().queue).toEqual([])
  engine.land()
  engine.end()
  await until(() => t.chat().status === 'idle')
  expect(t.users()).toEqual(['one'])
  expect(t.chat().queue).toEqual([])
})

it('cannot take back a steer the turn already took in, which stays logged where it landed', async () => {
  const engine = steeringEngine({ canUnsteer: true })
  const t = start(engine.adapter)
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one' })
  await until(() => t.chat().status === 'running')
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'use y', steer: true })
  const id = t.chat().queue[0]!.id
  engine.land()
  expect(t.chat().queue).toEqual([])
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id })
  expect(t.users()).toEqual(['one', 'use y'])
})

it('refuses to take back a steer on an engine that cannot drop one', async () => {
  const engine = steeringEngine({ canUnsteer: false })
  const t = start(engine.adapter)
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one' })
  await until(() => t.chat().status === 'running')
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'nudge', steer: true })
  const [steered] = t.chat().queue
  expect(steered?.takeBack).toBeUndefined()
  expect(() => t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: steered!.id })).toThrow(/already with the engine/)
})

it('takes back a steer on the fake engine before its next tool result', async () => {
  const script: FakeStep[] = [
    { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' } },
    { type: 'permission', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'ls', input: { command: 'ls' }, output: 'a' },
    { type: 'text.completed', text: 'Done' },
  ]
  const t = start(createFakeAdapter(script, 0, { steering: true }))
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'one' })
  await until(() => t.chat().status === 'waiting')
  t.handle({ type: 'chat.send', chatId: t.chatId, text: 'never mind', steer: true })
  t.handle({ type: 'chat.unqueue', chatId: t.chatId, id: t.chat().queue[0]!.id })
  expect(t.chat().queue).toEqual([])
  const request = t.chat().entries.find((e) => e.type === 'permission.requested')
  if (request?.type !== 'permission.requested') throw new Error('no request')
  t.handle({ type: 'permission.respond', chatId: t.chatId, requestId: request.requestId, allow: true })
  await until(() => t.chat().status === 'idle')
  expect(t.users()).toEqual(['one'])
})
