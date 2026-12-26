// A Plan first message is read only until the user approves a plan, whatever runs it: the turn it starts, and anything
// that carries that message on (Reconnect, a usage limit, an account switch, Try again, Edit), also after a restart.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { FakeStep } from '@kothar/core/fake'
import type { ClientMessage } from '@kothar/core/shared'
import { until } from '@kothar/core/test-wait'
import { createReconnect } from '../reconnect/index.ts'
import { REPLY, start, TRIES } from './plan-test-kit.ts'

type Kothar = Awaited<ReturnType<typeof start>>

const failing = (errorKind: 'overloaded' | 'rate_limit' | 'other'): FakeStep[] => [
  { type: 'text.completed', text: 'Reading…' },
  { type: 'turn.completed', error: 'API Error', errorKind },
]
const readOnly = (t: Kothar) => t.sessions.map((s) => s.options.readOnly === true)
const quick = () => createReconnect({ firstMs: 5, capMs: 10 })
// Holds a chat at its usage limit until the user presses Resume now.
const paused = () => createReconnect({ limitFirstMs: 3_600_000, limitCapMs: 3_600_000 })
const resumeNow = (t: Kothar, id: string) => t.handle({ type: 'extension.wait.answer', chatId: id, extension: 'reconnect', button: 'now' } as ClientMessage)
const tryAgain = (t: Kothar, id: string) =>
  t.handle({ type: 'chat.retry', chatId: id, entry: t.chatOf(id).entries.findLastIndex((e) => e.type === 'turn.completed') })
const edit = (t: Kothar, id: string, text: string) =>
  t.handle({ type: 'chat.editMessage', chatId: id, entry: t.chatOf(id).entries.findLastIndex((e) => e.type === 'user.message'), text })
const ran = async (t: Kothar, id: string, sessions: number) => {
  await until(() => t.sessions.length >= sessions)
  await t.settled(id)
}
// A space whose first message, sent with Plan first, has started. next: what the sessions after it play.
const planFirst = (t: Kothar, next: FakeStep[] = TRIES, agent?: Parameters<Kothar['send']>[2]) => {
  const id = t.create('Space')
  t.flip(id, true)
  t.send(id, 'Add dark mode', (...args) => {
    t.setSteps(next)
    return agent?.(...args)
  })
  return id
}

describe('a Plan first message stays read only', () => {
  it('when Reconnect carries it on, and its edit and install are refused', async () => {
    const t = await start({ extensions: [quick()], steps: failing('overloaded') })
    const id = planFirst(t)
    await ran(t, id, 2)
    expect(readOnly(t)).toEqual([true, true])
    // An edit, an install, and a command that only reads.
    expect(t.resolved(id)).toEqual([false, false, true])
  })

  it('when it carries on after a usage limit, also after a restart', async () => {
    const first = await start({ extensions: [paused()], steps: failing('rate_limit') })
    const id = planFirst(first)
    await first.waiting(id)
    await first.close()

    const t = await start({ garage: first.garage, extensions: [paused()], steps: TRIES })
    await t.waiting(id)
    resumeNow(t, id)
    await ran(t, id, 1)
    expect(readOnly(t)).toEqual([true])
    expect(t.resolved(id)).toEqual([false, false, true])
  })

  it('when an extension runs it again, as Account switching does on another account', async () => {
    const t = await start({ steps: failing('rate_limit') })
    const id = planFirst(t)
    await t.settled(id)
    t.host().retry(id)
    await ran(t, id, 2)
    t.setSteps(TRIES)
    t.host().continue(id, 'Carry on')
    await ran(t, id, 3)
    expect(readOnly(t)).toEqual([true, true, true])
  })

  it('on Try again, as often as it fails and after a restart', async () => {
    const first = await start({ steps: failing('other') })
    const id = planFirst(first, failing('other'))
    await first.settled(id)
    tryAgain(first, id)
    await ran(first, id, 2)
    expect(readOnly(first)).toEqual([true, true])
    await first.close()

    const t = await start({ garage: first.garage, steps: TRIES })
    tryAgain(t, id)
    await ran(t, id, 1)
    expect(readOnly(t)).toEqual([true])
    expect(t.resolved(id)).toEqual([false, false, true])
  })

  it('on Try again after Kothar quit during its turn', async () => {
    const first = await start({ steps: [{ type: 'question', questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: '' }], multiSelect: false }] }] })
    const id = planFirst(first)
    await until(() => first.chatOf(id).status === 'waiting')
    await first.close()

    const t = await start({ garage: first.garage, steps: TRIES })
    tryAgain(t, id)
    await ran(t, id, 1)
    expect(readOnly(t)).toEqual([true])
  })

  it('on Edit, also after a restart and with other messages sent since', async () => {
    const first = await start()
    const id = planFirst(first, REPLY)
    await first.settled(id)
    edit(first, id, 'Add dark mode, please')
    await ran(first, id, 2)
    expect(readOnly(first)).toEqual([true, true])
    first.send(id, 'Thanks')
    await ran(first, id, 3)
    await first.close()

    const t = await start({ garage: first.garage })
    const entry = t.chatOf(id).entries.findIndex((e) => e.type === 'user.message')
    t.handle({ type: 'chat.editMessage', chatId: id, entry, text: 'Add a dark mode' })
    await ran(t, id, 1)
    expect(readOnly(t)).toEqual([true])
  })
})

describe('Plan first ends for a message', () => {
  it('once its plan is approved: the work may make changes, also when it drops, runs again or Kothar restarts', async () => {
    const first = await start({ extensions: [quick()] })
    const id = planFirst(first, failing('overloaded'), (chatId, host) => first.submit()(chatId, host))
    await first.waiting(id)
    first.queueAgent(() => first.setSteps(failing('other')))
    first.answer(id, 'approve')
    // The approved work drops, Reconnect carries it on, and that fails for good.
    await ran(first, id, 3)
    // Account switching runs the message again.
    first.host().retry(id)
    await ran(first, id, 4)
    expect(readOnly(first)).toEqual([true, false, false, false])
    await first.close()

    const t = await start({ garage: first.garage, steps: TRIES })
    t.host().continue(id, 'Carry on')
    await ran(t, id, 1)
    expect(readOnly(t)).toEqual([false])
  })

  it('when the user sends a new one, whether the last ended well or failed', async () => {
    const t = await start({ extensions: [quick()], steps: failing('other') })
    const id = planFirst(t, failing('overloaded'))
    await t.settled(id)
    t.queueAgent(() => t.setSteps(REPLY))
    t.send(id, 'Something else')
    // The new message drops too: what carries it on is as free as it was.
    await ran(t, id, 3)
    expect(readOnly(t)).toEqual([true, false, false])
  })
})

it('a chat saved before modes were kept still opens, and its failed message can be tried again', async () => {
  const first = await start({ steps: failing('other') })
  const id = planFirst(first)
  await first.settled(id)
  await first.close()
  const dir = join(first.garage, 'chats', id)
  const { turnModes, ...info } = JSON.parse(readFileSync(join(dir, 'chat.json'), 'utf8'))
  expect(turnModes).toEqual(['plan\nplan'])
  writeFileSync(join(dir, 'chat.json'), JSON.stringify(info))
  const log = readFileSync(join(dir, 'log.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  writeFileSync(join(dir, 'log.jsonl'), log.map(({ modes: _, ...entry }) => JSON.stringify(entry) + '\n').join(''))

  const t = await start({ garage: first.garage })
  tryAgain(t, id)
  await ran(t, id, 1)
  expect(t.chatOf(id).entries.at(-1)).toMatchObject({ type: 'turn.completed' })
})
