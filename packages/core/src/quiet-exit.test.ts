// An engine that quits in the middle of a turn with exit code 0: its adapter says the session ended, with no error. The
// turn didn't finish, so the user, and a subagent's lead, hear so; one Kothar asked to stop isn't an error.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { Adapter, ChatEntry, ClientMessage, EngineEvent } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const QUIT: FakeStep = { type: 'session.ended' }
const HALF: FakeStep = { type: 'text.delta', text: 'Half a rep' }
const ASK: FakeStep = {
  type: 'question',
  questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: 'Go on' }], multiSelect: false }],
}
const STOPPED = 'Fake stopped before it finished.'

// Each session plays the next planned script; an unplanned one replies. onInterrupt: what the engine does when asked to stop.
function start({ watchesLimits = false, stopGraceMs = 60_000, onInterrupt = (emit: (event: EngineEvent) => void) => emit(QUIT as EngineEvent) } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-quiet-exit-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const planned: FakeStep[][] = []
  const emits: ((event: EngineEvent) => void)[] = []
  const fake = createFakeAdapter(() => planned.shift() ?? [{ type: 'text.completed', text: 'OK' }], 0)
  const adapter: Adapter = {
    ...fake,
    name: 'Fake',
    start(machine, options, emit) {
      emits.push(emit)
      return { ...fake.start(machine, options, emit), interrupt: () => onInterrupt(emit) }
    },
  }
  let host: ExtensionHost | undefined
  const limits: string[] = []
  const extension: Extension = {
    id: 'test',
    name: 'Test',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
    ...(watchesLimits && { onLimitReached: ({ message }) => void limits.push(message) }),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [extension], stopGraceMs })
  cleanups.push(() => core.close(true))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'chat.create', name: 'App' })
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const id = core.chats().find((c) => c.name === 'App')!.id
  const entries = () => chat(id)!.entries
  const ends = () => entries().filter((e) => e.type === 'turn.completed' || e.type === 'session.ended')
  const run = async (...steps: FakeStep[]) => {
    planned.push(steps)
    handle({ type: 'chat.send', chatId: id, text: 'Go' })
    await until(() => chat(id)!.status !== 'running')
  }
  return { core, handle, planned, emits, limits, host: () => host!, chat, id, entries, ends, run }
}

describe('an engine that quits mid-turn with exit code 0', () => {
  it.each([
    ['half a reply', [HALF, QUIT]],
    ['nothing at all', [QUIT]],
  ])('after %s: says it stopped, keeps what came, and Send again runs the message again', async (_what, steps) => {
    const t = start()
    await t.run(...steps)
    expect(t.ends()).toMatchObject([{ type: 'session.ended', error: STOPPED, errorKind: 'other' }])
    const replies = t.entries().flatMap((e) => (e.type === 'text.completed' ? [e.text] : []))
    expect(replies).toEqual(steps.includes(HALF) ? ['Half a rep'] : [])

    t.handle({ type: 'chat.retry', chatId: t.id, entry: t.entries().length - 1 })
    await until(() => t.ends().length === 2)
    expect(t.ends()[1]).not.toHaveProperty('error')
    expect(t.entries().filter((e) => e.type === 'user.message').map((e) => (e as Extract<ChatEntry, { type: 'user.message' }>).text)).toEqual(['Go', 'Go'])
  })

  it("tells a subagent's lead its report is cut short", async () => {
    const t = start()
    t.planned.push([HALF, QUIT])
    const { id } = t.host().createChat({ parentId: t.id, task: 'Count the files' })
    const report = () => t.entries().find((e) => e.type === 'worker.report' && e.chatId === id)
    await until(() => report() !== undefined)
    expect(report()).toMatchObject({ text: 'Half a rep', error: STOPPED })
  })

  it('at its usage limit: shows the limit', async () => {
    const t = start()
    await t.run({ type: 'limit.reached', message: 'Limit reached, resets at 5' }, QUIT)
    expect(t.ends()).toMatchObject([{ error: 'Limit reached, resets at 5', errorKind: 'rate_limit' }])
  })
})

describe('an engine Kothar asked to stop, that ends with no error', () => {
  it('on Stop', async () => {
    const t = start()
    await t.run(HALF, ASK)
    t.handle({ type: 'chat.interrupt', chatId: t.id })
    expect(t.chat(t.id)!.status).toBe('idle')
    expect(t.ends()).toEqual([{ at: expect.any(String), type: 'session.ended' }])
  })

  it('for a usage limit an extension takes on', async () => {
    const t = start({ watchesLimits: true })
    await t.run({ type: 'limit.reached', message: 'Limit reached' })
    expect(t.limits).toEqual(['Limit reached'])
    expect(t.ends()).toEqual([{ at: expect.any(String), type: 'session.ended' }])
  })

  it('as Kothar quits', async () => {
    const t = start()
    await t.run(HALF, ASK)
    await t.core.close()
    expect(t.ends()).toEqual([{ at: expect.any(String), type: 'session.ended' }])
  })

  it('after the stop timer ended the turn, or after a turn that finished', async () => {
    const t = start({ stopGraceMs: 1, onInterrupt: () => {} })
    await t.run(ASK)
    t.handle({ type: 'chat.interrupt', chatId: t.id })
    await until(() => t.chat(t.id)!.status === 'idle')
    t.emits[0]!({ type: 'session.ended' })
    expect(t.ends()).toMatchObject([{ type: 'turn.completed', error: 'Interrupted' }])

    await t.run({ type: 'text.completed', text: 'Done' })
    t.emits[1]!({ type: 'session.ended' })
    expect(t.ends()).toHaveLength(2)
    expect(t.ends()[1]).not.toHaveProperty('error')
  })
})
