// A Plan first message stays read only through everything that carries it on below and after its turn: the turns that
// take in subagents' reports, and the subagents themselves, at any depth, whenever they're carried on. It ends for all
// of them at once: when the user approves or cancels the plan, or sends a new message without the mode.
import { describe, expect, it } from 'vitest'
import type { ExtensionHost } from '@kothar/extension-api'
import type { FakeStep } from '@kothar/core/fake'
import type { ClientMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { createReconnect } from '../reconnect/index.ts'
import { REPLY, start, TRIES, type Agent } from './plan-test-kit.ts'

type Kothar = Awaited<ReturnType<typeof start>>

const LIMITED: FakeStep[] = [{ type: 'turn.completed', error: 'Usage limit reached', errorKind: 'rate_limit' }]
const ASKS: FakeStep[] = [{ type: 'question', questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: '' }], multiSelect: false }] }]
// Holds a chat at its usage limit until the user presses Resume now.
const paused = () => createReconnect({ limitFirstMs: 3_600_000, limitCapMs: 3_600_000 })
const resumeNow = (t: Kothar, id: string) => t.handle({ type: 'extension.wait.answer', chatId: id, extension: 'reconnect', button: 'now' } as ClientMessage)
const readOnly = (t: Kothar, id: string) => t.sessions.filter((s) => s.chatId === id).map((s) => s.options.readOnly === true)
const childOf = (t: Kothar, id: string) => t.core.chats().find((c) => c.parentId === id)?.id
const ran = (t: Kothar, id: string, turns: number) => until(() => readOnly(t, id).length >= turns)

// An agent that starts a subagent playing steps; every session after it plays next. submit: it then hands in a plan.
const delegate =
  (t: Kothar, steps: FakeStep[], next: FakeStep[] = TRIES, submit?: Agent): Agent =>
  (chatId: string, host: ExtensionHost) => {
    t.setSteps(steps)
    host.createChat({ name: 'Read the code', parentId: chatId, task: 'Read the code' })
    t.setSteps(next)
    return submit?.(chatId, host)
  }

// A space whose Plan first message has handed work to a subagent.
const planning = (t: Kothar, steps: FakeStep[], submit?: Agent) => {
  const id = t.create('Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', delegate(t, steps, TRIES, submit))
  return id
}

describe('a Plan first message stays read only', () => {
  it('in the turn that takes in its subagent’s report', async () => {
    const t = await start()
    const id = planning(t, REPLY)
    await ran(t, id, 2)
    await t.settled(id)
    expect(readOnly(t, id)).toEqual([true, true])
    // An edit, an install, and a command that only reads.
    expect(t.resolved(id)).toEqual([false, false, true])
  })

  it('for its subagent carried on after the lead’s turn ended, and the lead’s next turn', async () => {
    const t = await start({ extensions: [paused()] })
    const id = planning(t, LIMITED)
    await t.settled(id)
    const child = childOf(t, id)!
    await t.waiting(child)
    resumeNow(t, child)
    await ran(t, id, 2)
    await t.settled(id)
    expect(readOnly(t, child)).toEqual([true, true])
    expect(readOnly(t, id)).toEqual([true, true])
  })

  it('for a subagent a restart cut off, when its lead is told and when it’s sent a message', async () => {
    const first = await start()
    const id = planning(first, ASKS)
    await first.settled(id)
    const child = childOf(first, id)!
    await until(() => first.chatOf(child).status === 'waiting')
    await first.close()

    const t = await start({ garage: first.garage, steps: TRIES })
    await ran(t, id, 1)
    await t.settled(id)
    t.host().send(child, 'Go on')
    await ran(t, child, 1)
    await ran(t, id, 2)
    expect(readOnly(t, child)).toEqual([true])
    expect(readOnly(t, id)).toEqual([true, true])
  })

  it('for a subagent’s own subagent', async () => {
    const t = await start()
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode', (chatId, host) => {
      // The subagent's agent, which starts one of its own, as an extension's tool can for it.
      t.queueAgent(delegate(t, TRIES))
      return delegate(t, REPLY)(chatId, host)
    })
    const child = childOf(t, id)!
    expect(childOf(t, child)).toBeTruthy()
    // The three of them, then each lead's turn with the report from below.
    await until(() => t.sessions.length >= 5)
    expect(t.sessions.map((s) => s.options.readOnly === true)).toEqual([true, true, true, true, true])
  })

  it('when the message is sent with one and a report waits with it', async () => {
    const t = await start({ steps: ASKS })
    const id = t.create('Space')
    t.send(id, 'Look around')
    await until(() => t.chatOf(id).status === 'waiting')
    t.setSteps(TRIES)
    t.host().report(id, { name: 'Check', text: 'All good' })
    t.flip(id, true)
    t.send(id, 'Add dark mode')
    t.handle({ type: 'chat.interrupt', chatId: id })
    await ran(t, id, 2)
    expect(readOnly(t, id)).toEqual([false, true])
  })
})

describe('Plan first ends for the lead and the subagents it left running', () => {
  // The lead's Plan first turn is over, its subagent held at a usage limit.
  const held = async (submit?: (t: Kothar) => Agent) => {
    const t = await start({ extensions: [paused()] })
    const id = planning(t, LIMITED, submit?.(t))
    await (submit ? t.waiting(id) : t.settled(id))
    const child = childOf(t, id)!
    await t.waiting(child)
    return { t, id, child }
  }

  it('when the user sends a new message without it', async () => {
    const { t, id, child } = await held()
    t.send(id, 'Just do it')
    await ran(t, id, 2)
    await t.settled(id)
    resumeNow(t, child)
    await ran(t, id, 3)
    expect(readOnly(t, id)).toEqual([true, false, false])
    expect(readOnly(t, child)).toEqual([true, false])
  })

  it('when that message and a report go as one turn: the user’s message decides', async () => {
    const t = await start({ steps: ASKS })
    const id = t.create('Space')
    t.flip(id, true)
    t.send(id, 'Add dark mode')
    await until(() => t.chatOf(id).status === 'waiting')
    t.setSteps(REPLY)
    t.host().report(id, { name: 'Check', text: 'All good' })
    t.send(id, 'Just do it')
    t.handle({ type: 'chat.interrupt', chatId: id })
    await ran(t, id, 2)
    expect(readOnly(t, id)).toEqual([true, false])
  })

  it('when the user approves the plan', async () => {
    const { t, id, child } = await held((k) => k.submit())
    t.answer(id, 'approve')
    await ran(t, id, 2)
    await t.settled(id)
    resumeNow(t, child)
    await ran(t, id, 3)
    expect(readOnly(t, id)).toEqual([true, false, false])
    expect(readOnly(t, child)).toEqual([true, false])
  })

  it('when the user cancels the plan, and the mode picked for the next message stays picked', async () => {
    const { t, id, child } = await held((k) => k.submit())
    t.flip(id, true)
    t.answer(id, 'cancel')
    expect(t.isOn(id)).toBe(true)
    t.flip(id, false)
    await t.settled(id)
    resumeNow(t, child)
    await ran(t, id, 2)
    expect(readOnly(t, id)).toEqual([true, false])
    expect(readOnly(t, child)).toEqual([true, false])
  })

  it('but not while its plan waits for the user', async () => {
    const { t, id, child } = await held((k) => k.submit())
    resumeNow(t, child)
    await ran(t, child, 2)
    expect(readOnly(t, child)).toEqual([true, true])
    expect(readOnly(t, id)).toEqual([true])
  })
})
