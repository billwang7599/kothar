import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionChat, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { ChatEntry, ClientMessage } from './shared.ts'
import { until } from './test-wait.ts'
import { STOPPED_AWAITING } from './turn.ts'

// A lead starts subagent A, A starts subagent B, and A's turn ends first, as a real agent's does: it's told not to
// wait on its subagents. B must still run, and its result must reach someone.

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const HOME: ExtensionChat = { id: 'main', name: 'Home', instructions: 'HOME ROLE' }

// A turn that waits on a question until the test answers it, then replies with text.
const held = (text: string): FakeStep[] => [
  { type: 'question', questions: [{ header: 'Go', question: 'Go on?', options: [{ label: 'Yes', description: 'Go on' }], multiSelect: false }] },
  { type: 'text.completed', text },
]

function start(reopen?: string) {
  const garage = reopen ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-nested-')))
  if (!reopen) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  // Each session takes the next planned script, in the order sessions start; an unplanned one (a lead woken by a
  // report) just replies.
  const planned: FakeStep[][] = []
  let sessions = 0
  const script = (): FakeStep[] => {
    sessions++
    return planned.shift() ?? [{ type: 'text.completed', text: `Reply ${sessions}` }]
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
  // A test may close it itself first, to open the garage again.
  cleanups.push(() => core.close(true).catch(() => {}))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  if (!reopen) handle({ type: 'chat.create', name: 'App' })
  const spaceId = core.chats().findLast((c) => c.name === 'App')!.id
  // Every entry each chat logged, kept after the chat goes.
  const log = new Map<string, ChatEntry[]>()
  core.onMessage((m) => {
    if (m.type === 'chat.entry') log.set(m.chatId, [...(log.get(m.chatId) ?? []), m.entry])
  })
  const logged = (id: string) => log.get(id) ?? []

  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const entries = (id: string): ChatEntry[] => chat(id)?.entries ?? []
  const reports = (id: string, from: string) => entries(id).filter((e) => e.type === 'worker.report' && e.chatId === from)
  const dirOf = (id: string) => join(garage, 'chats', id)
  const asking = async (id: string) => {
    await until(() => chat(id)?.status === 'waiting')
    const asked = entries(id).findLast((e) => e.type === 'question.asked')
    if (asked?.type !== 'question.asked') throw new Error('no question')
    return asked.requestId
  }
  const answer = (id: string, requestId: string) => handle({ type: 'question.respond', chatId: id, requestId, answers: { 'Go on?': ['Yes'] } })
  const settled = (id: string) => until(() => chat(id)?.status === 'idle' && !chat(id)?.queue?.length)

  // Lead → A → B, both holding on a question, so the test picks who ends first.
  const nest = async (b: FakeStep[] = held('B found the bug')) => {
    planned.push(held('Started.'))
    const a = host!.createChat({ parentId: spaceId, task: 'Middle: start one more subagent and report' }).id
    const askA = await asking(a)
    planned.push(b)
    const bId = host!.createChat({ parentId: a, task: 'Deep: find the bug' }).id
    return { a, b: bId, askA }
  }
  return { garage, core, handle, spaceId, logged, host: () => host!, chat, entries, reports, dirOf, asking, answer, settled, nest, planned }
}

describe('a subagent that finishes before the subagents it started', () => {
  it('stays until its subagent reports, then reports the result to its lead and goes', async () => {
    const t = start()
    const { a, b, askA } = await t.nest()
    const askB = await t.asking(b)

    // A ends first. Its lead hears "Started." and wakes; A and B stay, B still at work.
    t.answer(a, askA)
    await until(() => t.reports(t.spaceId, a).length === 1)
    await t.settled(t.spaceId)
    expect(t.chat(a)).toMatchObject({ status: 'idle', worker: true })
    expect(t.chat(b)).toMatchObject({ status: 'waiting', worker: true })
    expect(existsSync(t.dirOf(a))).toBe(true)
    expect(existsSync(t.dirOf(b))).toBe(true)

    // B ends: its report wakes A, whose next reply goes to the lead, and both go.
    t.planned.push([{ type: 'text.completed', text: 'A: B found the bug' }])
    t.answer(b, askB)
    await until(() => t.reports(t.spaceId, a).length === 2)
    await until(() => !t.chat(a) && !t.chat(b))
    await t.settled(t.spaceId)
    expect(t.reports(t.spaceId, a)).toMatchObject([{ text: 'Started.' }, { text: 'A: B found the bug' }])
    expect(existsSync(t.dirOf(a))).toBe(false)
    expect(existsSync(t.dirOf(b))).toBe(false)
  })

  it('hears of a subagent that crashed, and passes that on', async () => {
    const t = start()
    const { a, b, askA } = await t.nest([held('never')[0]!, { type: 'session.ended', error: 'crashed' }])
    const askB = await t.asking(b)
    t.answer(a, askA)
    await until(() => t.reports(t.spaceId, a).length === 1)
    expect(t.chat(b)).toBeDefined()

    t.answer(b, askB)
    await until(() => t.reports(t.spaceId, a).length === 2)
    await until(() => !t.chat(a) && !t.chat(b))
    // A's wake turn started from B's report, with the crash in it.
    expect(t.logged(a).find((e) => e.type === 'worker.report' && e.chatId === b)).toMatchObject({ error: 'crashed' })
  })

  it('takes its subagents down with it when it is stopped mid-turn', async () => {
    const t = start()
    const { a, b } = await t.nest()
    await t.asking(b)
    t.handle({ type: 'chat.interrupt', chatId: a, force: true })
    await until(() => !t.chat(a) && !t.chat(b))
    expect(existsSync(t.dirOf(b))).toBe(false)
    expect(t.reports(t.spaceId, a)).toHaveLength(1)
    expect(t.reports(t.spaceId, a)[0]).toMatchObject({ error: expect.any(String) })
  })

  it('takes its subagents down with it when it is stopped while it waits on them, and tells its lead', async () => {
    const t = start()
    const { a, b, askA } = await t.nest()
    await t.asking(b)
    t.answer(a, askA)
    await until(() => t.reports(t.spaceId, a).length === 1)
    await t.settled(t.spaceId)
    expect(t.chat(a)?.status).toBe('idle')

    t.handle({ type: 'chat.interrupt', chatId: a })
    expect(t.chat(a)).toBeUndefined()
    expect(t.chat(b)).toBeUndefined()
    expect(existsSync(t.dirOf(b))).toBe(false)
    await until(() => t.reports(t.spaceId, a).length === 2)
    expect(t.reports(t.spaceId, a)[1]).toMatchObject({ error: STOPPED_AWAITING })
  })

  it('goes once a quiet subagent it started is done, though that one reports to nobody', async () => {
    const t = start()
    t.planned.push(held('Started.'))
    const a = t.host().createChat({ parentId: t.spaceId, task: 'Middle: start a quiet one' }).id
    const askA = await t.asking(a)
    t.planned.push(held('Quiet work'))
    const b = t.host().createChat({ parentId: a, task: 'Quiet: tidy up', quiet: true }).id
    const askB = await t.asking(b)
    t.answer(a, askA)
    await until(() => t.reports(t.spaceId, a).length === 1)
    expect(t.chat(a)?.status).toBe('idle')

    t.answer(b, askB)
    await until(() => !t.chat(a) && !t.chat(b))
    expect(existsSync(t.dirOf(a))).toBe(false)
    expect(t.reports(t.spaceId, a)).toHaveLength(1)
  })

  it('keeps both across a restart: the cut-off subagent reports to the one that started it, which reports on', async () => {
    const t = start()
    const { a, b, askA } = await t.nest()
    await t.asking(b)
    t.answer(a, askA)
    await until(() => t.reports(t.spaceId, a).length === 1)
    await t.settled(t.spaceId)
    await t.core.close()

    const again = start(t.garage)
    expect(again.chat(a)).toMatchObject({ status: 'idle', worker: true })
    expect(again.chat(b)).toMatchObject({ status: 'idle', worker: true })
    expect(again.chat(a)?.queue).toMatchObject([{ report: { chatId: b, error: expect.any(String) } }])

    again.core.resume()
    await until(() => again.reports(again.spaceId, a).length === 2)
    await again.settled(again.spaceId)
    // B was cut off, so it stays for A to carry on; A stays with it, as a finished one waiting on its subagent.
    expect(again.chat(b)).toMatchObject({ status: 'idle' })
    expect(again.chat(a)).toMatchObject({ status: 'idle' })

    // The user deletes the cut-off one: the one waiting on it has nothing left to wait for, and goes too.
    again.handle({ type: 'chat.delete', chatId: b })
    expect(again.chat(b)).toBeUndefined()
    expect(again.chat(a)).toBeUndefined()
    expect(existsSync(again.dirOf(a))).toBe(false)
  })
})
