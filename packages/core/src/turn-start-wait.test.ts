import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { ClientMessage, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'
import { settledWithin } from './turn-start-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

type Hook = NonNullable<Extension['onTurnStarted']>
// Longer than any test runs, so only a settled hook starts the agent.
const NEVER_MS = 600_000

// A core with an extension for each hook. started: the prompts of the engine sessions that started, in order.
function setup(hooks: Hook[], { turnStartWaitMs = NEVER_MS, garage }: { turnStartWaitMs?: number; garage?: string } = {}) {
  const dir = garage ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-turnwait-')))
  if (!garage) cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const started: string[] = []
  const completed: (string | undefined)[] = []
  const base = createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0, { steering: true })
  const adapter: typeof base = {
    ...base,
    start(...given) {
      const session = base.start(...given)
      return { ...session, prompt: (text, images) => (started.push(text), session.prompt(text, images)) }
    },
  }
  const extensions = hooks.map((onTurnStarted, i): Extension => ({
    id: `look${i}`,
    name: `Look ${i}`,
    description: '',
    enabledByDefault: true,
    onTurnStarted,
    ...(i === 0 && { onTurnCompleted: ({ errorKind }) => void completed.push(errorKind) }),
  }))
  const core = openCore({ garage: dir, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions, turnStartWaitMs })
  cleanups.push(() => core.close(true))
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(dir, 'work') })
  const create = (name = 'Space') => {
    handle({ type: 'chat.create', name })
    return core.chats().findLast((c) => c.name === name)!.id
  }
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const send = (chatId: string, text: string) => handle({ type: 'chat.send', chatId, text })
  // Whatever a settled wait set off has run once another chat's whole turn has.
  const later = async () => {
    const id = create('Other')
    send(id, 'other')
    await until(() => chat(id)?.status === 'idle' && chat(id)!.entries.some((e) => e.type === 'turn.completed'))
  }
  return { core, dir, started, completed, messages, handle, create, chat, send, later }
}

// A hook that takes its time in the chat its first message is sent in, until it's let go.
function slow() {
  let letGo = () => {}
  const looking = new Promise<void>((resolve) => (letGo = resolve))
  const hook: Hook = ({ text }) => (text === 'other' ? undefined : looking)
  return { hook, letGo: () => letGo() }
}

describe('a turn whose extensions look at the files first', () => {
  it('shows the message and runs at once, and starts the agent when every one has settled', async () => {
    const [one, two] = [slow(), slow()]
    const t = setup([one.hook, two.hook])
    const id = t.create()
    t.send(id, 'Go')
    expect(t.chat(id)).toMatchObject({ status: 'running', entries: [{ type: 'user.message', text: 'Go' }] })
    one.letGo()
    await t.later()
    expect(t.started.filter((p) => p.includes('Go'))).toEqual([])
    two.letGo()
    await until(() => t.chat(id)?.status === 'idle')
    expect(t.started.filter((p) => p.includes('Go'))).toHaveLength(1)
  })

  it('starts the agent in the same step as the send when none returns a promise', () => {
    const t = setup([() => {}, () => undefined])
    t.send(t.create(), 'Go')
    expect(t.started).toHaveLength(1)
  })

  it('waits no longer than the limit for one that hangs', async () => {
    const t = setup([slow().hook], { turnStartWaitMs: 1 })
    const id = t.create()
    t.send(id, 'Go')
    await until(() => t.chat(id)?.status === 'idle')
    expect(t.started).toHaveLength(1)
    expect(t.completed).toEqual([undefined])
  })

  it('one that throws or rejects shows its error and holds nothing up', async () => {
    const t = setup([
      () => {
        throw new Error('broken')
      },
      async () => {
        throw new Error('rejected')
      },
    ])
    const id = t.create()
    t.send(id, 'Go')
    await until(() => t.chat(id)?.status === 'idle')
    expect(t.started).toHaveLength(1)
    expect(t.messages.flatMap((m) => (m.type === 'error' ? [m.message] : []))).toEqual(['Look 0: broken', 'Look 1: rejected'])
  })

  it('stopped meanwhile, ends at once and never starts its agent', async () => {
    const look = slow()
    const t = setup([look.hook])
    const id = t.create()
    t.send(id, 'Go')
    t.handle({ type: 'chat.interrupt', chatId: id })
    expect(t.chat(id)?.status).toBe('idle')
    expect(t.completed).toEqual(['interrupted'])
    look.letGo()
    await t.later()
    expect(t.started.filter((p) => p.includes('Go'))).toEqual([])
    expect(t.chat(id)?.entries.filter((e) => e.type === 'turn.completed')).toHaveLength(1)
  })

  it('stopped, then sent to again, starts only the new turn', async () => {
    const look = slow()
    const t = setup([look.hook])
    const id = t.create()
    t.send(id, 'First')
    t.handle({ type: 'chat.interrupt', chatId: id })
    t.send(id, 'Second')
    look.letGo()
    await until(() => t.chat(id)?.status === 'idle')
    await t.later()
    expect(t.started.filter((p) => p.endsWith('First'))).toEqual([])
    expect(t.started.filter((p) => p.endsWith('Second'))).toHaveLength(1)
  })

  // Kothar deletes only an idle chat, so the window stops it first.
  it('its chat stopped and deleted meanwhile, never starts its agent', async () => {
    const look = slow()
    const t = setup([look.hook])
    const id = t.create()
    t.send(id, 'Go')
    t.handle({ type: 'chat.interrupt', chatId: id })
    t.handle({ type: 'chat.create', name: 'Another' })
    t.handle({ type: 'chat.delete', chatId: id })
    expect(t.chat(id)).toBeUndefined()
    look.letGo()
    await t.later()
    expect(t.started.filter((p) => p.includes('Go'))).toEqual([])
    expect(t.messages.filter((m) => m.type === 'error')).toEqual([])
  })

  it('Kothar quit meanwhile, never starts its agent, and the chat takes a message after the restart', async () => {
    const look = slow()
    const t = setup([look.hook])
    const id = t.create()
    t.send(id, 'Go')
    await t.core.close(true)
    look.letGo()
    const again = setup([], { garage: t.dir })
    expect(again.chat(id)?.status).toBe('idle')
    again.send(id, 'Once more')
    await until(() => again.chat(id)?.status === 'idle')
    expect(again.started).toHaveLength(1)
    expect(t.started).toEqual([])
  })

  it('a message sent meanwhile waits for the turn, and goes after it', async () => {
    const look = slow()
    const t = setup([look.hook])
    const id = t.create()
    t.send(id, 'First')
    t.handle({ type: 'chat.send', chatId: id, text: 'Second', steer: true })
    expect(t.chat(id)?.queue).toMatchObject([{ text: 'Second' }])
    expect(t.started).toEqual([])
    look.letGo()
    await until(() => t.chat(id)?.status === 'idle' && !t.chat(id)!.queue.length)
    expect(t.started).toHaveLength(2)
    expect(t.started[0]).not.toContain('Second')
    expect(t.started[1]?.endsWith('Second')).toBe(true)
  })
})

describe('settledWithin', () => {
  const hung = new Promise<never>(() => {})

  it('ends at the limit, and leaves no timer behind once it ends', async () => {
    vi.useFakeTimers()
    let done = false
    const wait = settledWithin([hung], 500, new AbortController().signal).then(() => (done = true))
    await vi.advanceTimersByTimeAsync(499)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    await wait
    await settledWithin([Promise.resolve(), Promise.reject(new Error('no'))], 500, new AbortController().signal)
    const stop = new AbortController()
    const stopped = settledWithin([hung], 500, stop.signal)
    stop.abort()
    await stopped
    expect(vi.getTimerCount()).toBe(0)
  })
})
