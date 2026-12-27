// A message the window sends with an id is answered chat.accepted once the core has it, and the same id sent again
// (the connection dropped before the answer came) is answered again and never run twice, across a restart too.
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { localMachine } from './machine.ts'
import { openCore, type Core } from './core.ts'
import { readQueue } from './queue-store.ts'
import type { Adapter, ClientMessage, CoreMessage, Machine } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// An engine whose turns run until the test ends them, and that takes steered messages in when the test says.
function testEngine() {
  const turns: ((event: EngineEvent) => void)[] = []
  const prompts: string[] = []
  const steered: string[] = []
  const adapter: Adapter = {
    id: 'test',
    detect: async () => ({ installed: true, signedIn: true }),
    start(_machine, _options, emit) {
      return {
        prompt(text) {
          prompts.push(text)
          turns.push(emit)
          emit({ type: 'turn.started' })
        },
        steer: (id) => void steered.push(id),
        interrupt: () => emit({ type: 'turn.completed', error: 'Interrupted', errorKind: 'interrupted' }),
        respond() {},
        close() {},
      }
    },
  }
  const emit = (event: EngineEvent) => turns.at(-1)!(event)
  return { adapter, prompts, steered, emit, end: () => emit({ type: 'turn.completed' }) }
}

const MAIN: Extension = {
  id: 'main-extension',
  name: 'Main extension',
  description: '',
  enabledByDefault: true,
  chats: [{ id: 'main', name: 'Main', instructions: 'MAIN ROLE', seesAll: true }],
}

function folder() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-ack-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function open(garage: string, machine: Machine = sandboxingMachine) {
  const engine = testEngine()
  const core: Core = openCore({ garage, adapters: [engine.adapter], defaultEngine: 'test', machine, extensions: [MAIN] })
  let closed = false
  const close = async () => {
    if (closed) return
    closed = true
    await core.close(true)
  }
  cleanups.push(close)
  const replies: CoreMessage[] = []
  const handle = (m: ClientMessage) => core.handle(m, (r) => replies.push(r))
  handle({ type: 'engine.setEnabled', engine: 'test', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, '..', 'work') })
  await core.refreshEngines()
  const chat = (id = 'main') => core.chats().find((c) => c.id === id)!
  const users = (id = 'main') => (chat(id).entries ?? []).filter((e) => e.type === 'user.message')
  const answers = (type: 'chat.accepted' | 'chat.refused') => replies.filter((r) => r.type === type)
  return { core, engine, handle, replies, answers, close, chat, users }
}

const picture = { name: 'shot.png', mimeType: 'image/png', base64: Buffer.from('png bytes').toString('base64') }

describe('a send with an id', () => {
  it('is answered chat.accepted once taken, and a resend of it is answered again but not run twice', async () => {
    const t = await open(join(folder(), 'main'))
    const send = { type: 'chat.send', chatId: 'main', text: 'hello', draft: true, id: 'w-1' } as const
    t.handle(send)
    expect(t.answers('chat.accepted')).toEqual([{ type: 'chat.accepted', chatId: 'main', id: 'w-1' }])
    await until(() => t.chat().status === 'running')
    // The answer was lost with the connection: the window sends it again with the same id.
    t.handle(send)
    expect(t.answers('chat.accepted')).toHaveLength(2)
    t.engine.end()
    await until(() => t.chat().status === 'idle')
    t.handle(send)
    expect(t.answers('chat.accepted')).toHaveLength(3)
    expect(t.users().map((e) => e.type === 'user.message' && [e.text, e.sent])).toEqual([['hello', 'w-1']])
    expect(t.engine.prompts).toHaveLength(1)
    // The id never reaches the engine.
    expect(t.engine.prompts[0]).not.toContain('w-1')
  })

  it('queued behind a running turn: a resend is known from the queue, and the id goes with it into the log', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'first', draft: true, id: 'a' })
    await until(() => t.chat().status === 'running')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'second', draft: true, id: 'b' })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'second', draft: true, id: 'b' })
    expect(t.chat().queue.map((q) => [q.text, q.sent])).toEqual([['second', 'b']])
    t.engine.end()
    await until(() => t.users().length === 2)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'second', draft: true, id: 'b' })
    expect(t.users().map((e) => e.type === 'user.message' && e.sent)).toEqual(['a', 'b'])
    expect(t.answers('chat.accepted').map((r) => r.type === 'chat.accepted' && r.id)).toEqual(['a', 'b', 'b', 'b'])
  })

  it('across a restart: a queued message and a logged one are both known again', async () => {
    const garage = join(folder(), 'main')
    const a = await open(garage)
    a.handle({ type: 'chat.send', chatId: 'main', text: 'ran', draft: true, id: 'ran-1' })
    await until(() => a.chat().status === 'running')
    a.handle({ type: 'chat.send', chatId: 'main', text: 'waits', draft: true, id: 'waits-1' })
    // Kothar quits mid-turn: the queued message is on disk with its id.
    await a.close()
    expect(readQueue(join(garage, 'chats', 'main')).map((q) => q.sent)).toEqual(['waits-1'])

    const b = await open(garage)
    // A resend that comes before the queue has run is known from the queue.
    b.handle({ type: 'chat.send', chatId: 'main', text: 'waits', draft: true, id: 'waits-1' })
    // The server is up: what was queued runs (main.ts startCore), then the window's other resend comes.
    b.core.resume()
    await until(() => b.users().length === 2)
    b.handle({ type: 'chat.send', chatId: 'main', text: 'ran', draft: true, id: 'ran-1' })
    b.handle({ type: 'chat.send', chatId: 'main', text: 'waits', draft: true, id: 'waits-1' })
    expect(b.answers('chat.accepted').map((r) => r.type === 'chat.accepted' && r.id)).toEqual(['waits-1', 'ran-1', 'waits-1'])
    expect(b.users().map((e) => e.type === 'user.message' && e.text)).toEqual(['ran', 'waits'])
    expect(b.engine.prompts).toHaveLength(1)
    expect(b.chat().queue).toEqual([])
  })

  it('with a pasted picture: saved once, however often it is sent again', async () => {
    const garage = join(folder(), 'main')
    const t = await open(garage)
    const send: ClientMessage = { type: 'chat.send', chatId: 'main', text: 'look', attachments: [picture], draft: true, id: 'pic' }
    t.handle(send)
    t.handle(send)
    await until(() => t.chat().status === 'running')
    t.handle(send)
    expect(readdirSync(join(garage, 'chats', 'main', 'attachments'))).toEqual(['shot.png'])
    expect(t.users()).toHaveLength(1)
    expect(t.answers('chat.accepted')).toHaveLength(3)
  })

  it('steered into a turn: known once it lands, and a resend after the turn ended is known too', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go', draft: true, id: 'go' })
    await until(() => t.chat().status === 'running' && t.chat().steers === true)
    t.handle({ type: 'chat.send', chatId: 'main', text: 'also this', steer: true, draft: true, id: 'steer-1' })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'also this', steer: true, draft: true, id: 'steer-1' })
    expect(t.engine.steered).toHaveLength(1)
    t.engine.emit({ type: 'steer.landed', id: t.engine.steered[0]! })
    t.engine.end()
    await until(() => t.chat().status === 'idle')
    t.handle({ type: 'chat.send', chatId: 'main', text: 'also this', steer: true, draft: true, id: 'steer-1' })
    expect(t.users().map((e) => e.type === 'user.message' && e.text)).toEqual(['go', 'also this'])
    expect(t.engine.prompts).toHaveLength(1)
  })

  it('a steer that first arrives after its turn ended runs as an ordinary message, not an error', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'late steer', steer: true, draft: true, id: 'late' })
    expect(t.answers('chat.refused')).toEqual([])
    expect(t.answers('chat.accepted')).toHaveLength(1)
    await until(() => t.chat().status === 'running')
    expect(t.users().map((e) => e.type === 'user.message' && e.text)).toEqual(['late steer'])
  })

  it('taken back in another window after it was queued: the first window’s repeat doesn’t run it', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go', draft: true, id: 'go' })
    await until(() => t.chat().status === 'running')
    const send = { type: 'chat.send', chatId: 'main', text: 'waits', draft: true, id: 'waits' } as const
    t.handle(send)
    t.handle({ type: 'chat.unqueue', chatId: 'main', id: t.chat().queue[0]!.id, confirms: true })
    t.handle(send)
    expect(t.chat().queue).toEqual([])
    expect(t.answers('chat.accepted')).toHaveLength(3)
  })

  it('open to edit, or edited, while it waits: a repeat neither doubles it nor brings back its old words', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'go', draft: true, id: 'go' })
    await until(() => t.chat().status === 'running')
    const send = { type: 'chat.send', chatId: 'main', text: 'old words', draft: true, id: 'edited' } as const
    t.handle(send)
    const { id } = t.chat().queue[0]!
    t.handle({ type: 'chat.editQueued', chatId: 'main', id, hold: true })
    t.handle(send)
    t.handle({ type: 'chat.editQueued', chatId: 'main', id, text: 'new words' })
    t.handle(send)
    expect(t.chat().queue.map((q) => [q.text, q.sent])).toEqual([['new words', 'edited']])
  })

  it('Stop, then a repeat: the stopped message isn’t started again', async () => {
    const t = await open(join(folder(), 'main'))
    const send = { type: 'chat.send', chatId: 'main', text: 'go', draft: true, id: 'go' } as const
    t.handle(send)
    await until(() => t.engine.prompts.length === 1)
    t.handle({ type: 'chat.interrupt', chatId: 'main' })
    await until(() => t.chat().status === 'idle')
    t.handle(send)
    expect([t.chat().status, t.engine.prompts.length, t.users().length]).toEqual(['idle', 1, 1])
  })

  it('files streamed ahead that are gone: refused with every one named, and the words and other files come back', async () => {
    const t = await open(join(folder(), 'main'))
    const staged = (name: string, n: string) => ({ name, mimeType: 'text/plain', uploadId: n.repeat(32), size: 5 })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'read these', attachments: [staged('a.txt', 'a'), picture, staged('b.txt', 'b')], draft: true, id: 'gone' })
    expect(t.answers('chat.refused')).toMatchObject([
      { id: 'gone', text: 'read these', attachments: [picture], error: 'a.txt, b.txt are no longer waiting to be sent. Attach them again' },
    ])
    expect(t.users()).toEqual([])
  })

  it('refused: the refusal carries the id, and nothing is logged', async () => {
    const t = await open(join(folder(), 'main'), { ...localMachine, canSandbox: false })
    t.handle({ type: 'chat.send', chatId: 'main', text: 'no', draft: true, id: 'r-1' })
    expect(t.answers('chat.accepted')).toEqual([])
    expect(t.answers('chat.refused')).toMatchObject([{ chatId: 'main', text: 'no', id: 'r-1' }])
    expect(t.users()).toEqual([])
  })

  it('without an id, as an older window sends it: no answer, as before', async () => {
    const t = await open(join(folder(), 'main'))
    t.handle({ type: 'chat.send', chatId: 'main', text: 'old window', draft: true })
    await until(() => t.chat().status === 'running')
    expect(t.answers('chat.accepted')).toEqual([])
    expect(t.users().map((e) => e.type === 'user.message' && 'sent' in e)).toEqual([false])
  })
})
