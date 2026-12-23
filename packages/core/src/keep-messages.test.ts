import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionChat, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { QUEUE_FILE } from './queue-store.ts'
import type { ChatEntry, ClientMessage, CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

// A message Kothar can't start a turn with (the engine is off, signed out, no model runs, the sandbox refuses) must
// wait, not vanish: a subagent's report stays in its lead's queue, saved, and runs once the lead can start.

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

// Lets whatever a change scheduled run (core.ts unblockSoon), without waiting for any time.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

function start(reopen?: string, engineOn = true) {
  const garage = reopen ?? realpathSync(mkdtempSync(join(tmpdir(), 'kothar-keep-')))
  if (!reopen) cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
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
  cleanups.push(() => core.close(true).catch(() => {}))
  const errors: string[] = []
  const starts: string[] = []
  core.onMessage((m: CoreMessage) => {
    if (m.type === 'error') errors.push(m.message)
    if (m.type === 'chat.status' && m.status === 'running') starts.push(m.chatId)
  })
  const handle = (m: ClientMessage, reply: (m: CoreMessage) => void = () => {}) => core.handle(m, reply)
  const engine = (enabled: boolean) => handle({ type: 'engine.setEnabled', engine: 'fake', enabled })
  if (engineOn) engine(true)
  if (!reopen) {
    handle({ type: 'workFolder.set', path: join(garage, 'work') })
    handle({ type: 'chat.create', name: 'App' })
  }
  const spaceId = core.chats().findLast((c) => c.name === 'App')!.id
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const entries = (id: string): ChatEntry[] => chat(id)?.entries ?? []
  const reports = (id: string, from: string) => entries(id).filter((e) => e.type === 'worker.report' && e.chatId === from)
  const queueFile = (id: string) => join(garage, 'chats', id, QUEUE_FILE)
  const asking = async (id: string) => {
    await until(() => chat(id)?.status === 'waiting')
    const asked = entries(id).findLast((e) => e.type === 'question.asked')
    if (asked?.type !== 'question.asked') throw new Error('no question')
    return asked.requestId
  }
  const answer = (id: string, requestId: string) => handle({ type: 'question.respond', chatId: id, requestId, answers: { 'Go on?': ['Yes'] } })
  const settled = (id: string) => until(() => chat(id)?.status === 'idle' && !chat(id)?.queue?.length)
  return { garage, core, handle, engine, spaceId, host: () => host!, chat, entries, reports, queueFile, asking, answer, settled, planned, errors, starts }
}

// The lead starts a subagent and goes idle; the engine is turned off; the subagent finishes.
async function reportWhileOff() {
  const t = start()
  t.planned.push(held('Found it.'))
  const sub = t.host().createChat({ parentId: t.spaceId, task: 'Look into it' }).id
  const ask = await t.asking(sub)
  await t.settled(t.spaceId)
  t.engine(false)
  t.answer(sub, ask)
  await until(() => !t.chat(sub), { what: 'the subagent to go' })
  return { t, sub }
}

describe("a subagent's report while its lead can't start", () => {
  it('waits in the lead’s queue, saved, says so once, and arrives once when the engine is on again', async () => {
    const { t, sub } = await reportWhileOff()
    expect(t.chat(t.spaceId)?.queue).toMatchObject([{ text: 'Found it.', report: { chatId: sub } }])
    expect(readFileSync(t.queueFile(t.spaceId), 'utf8')).toContain('Found it.')
    expect(t.reports(t.spaceId, sub)).toEqual([])
    expect(t.errors).toEqual([expect.stringContaining('Its report waits in "App"')])
    expect(t.errors[0]).toContain('Fake is off')

    // A change that doesn't unblock it: tried quietly, nothing starts, no second error.
    const startsBefore = t.starts.length
    t.engine(false)
    t.handle({ type: 'chat.rename', chatId: t.spaceId, name: 'App' })
    await settle()
    expect(t.errors).toHaveLength(1)
    expect(t.starts).toHaveLength(startsBefore)
    expect(t.chat(t.spaceId)?.queue).toHaveLength(1)

    const leadStarts = () => t.starts.filter((id) => id === t.spaceId).length
    const leadBefore = leadStarts()
    t.engine(true)
    await until(() => t.reports(t.spaceId, sub).length === 1, { what: 'the report' })
    await t.settled(t.spaceId)
    await settle()
    expect(t.reports(t.spaceId, sub)).toHaveLength(1)
    expect(leadStarts()).toBe(leadBefore + 1)
    expect(t.chat(t.spaceId)?.queue).toEqual([])
    expect(t.errors).toHaveLength(1)
  })

  it('still waits after a restart with the engine off, and arrives once when it is turned on', async () => {
    const { t, sub } = await reportWhileOff()
    await t.core.close(true)
    const u = start(t.garage, false)
    u.core.resume()
    await settle()
    expect(u.chat(t.spaceId)?.queue).toMatchObject([{ text: 'Found it.', report: { chatId: sub } }])
    expect(u.starts).toEqual([])

    u.engine(true)
    await until(() => u.reports(t.spaceId, sub).length === 1, { what: 'the report' })
    await u.settled(t.spaceId)
    await settle()
    expect(u.reports(t.spaceId, sub)).toHaveLength(1)
    expect(u.starts.filter((id) => id === t.spaceId)).toHaveLength(1)
    expect(existsSync(u.queueFile(t.spaceId)) ? JSON.parse(readFileSync(u.queueFile(t.spaceId), 'utf8')) : []).toEqual([])
  })

  it('waits for a lead that is itself a subagent, which stays until the report has run', async () => {
    const t = start()
    t.planned.push(held('Middle started.'))
    const middle = t.host().createChat({ parentId: t.spaceId, task: 'Middle: start one more and report' }).id
    const askMiddle = await t.asking(middle)
    t.planned.push(held('Deep found it.'))
    const deep = t.host().createChat({ parentId: middle, task: 'Deep: find it' }).id
    const askDeep = await t.asking(deep)
    t.answer(middle, askMiddle)
    await until(() => t.reports(t.spaceId, middle).length === 1)
    await t.settled(t.spaceId)

    t.engine(false)
    t.answer(deep, askDeep)
    await until(() => !t.chat(deep))
    expect(t.chat(middle)?.queue).toMatchObject([{ text: 'Deep found it.' }])

    t.engine(true)
    await until(() => t.reports(t.spaceId, middle).length === 2, { what: "the middle subagent's second report" })
    await until(() => !t.chat(middle))
    await t.settled(t.spaceId)
    expect(t.reports(t.spaceId, middle)).toHaveLength(2)
  })
})

describe("the user's own send while the chat can't start", () => {
  it('is refused and given back, not also queued to run later', async () => {
    const t = start()
    t.engine(false)
    const replies: CoreMessage[] = []
    t.handle({ type: 'chat.send', chatId: t.spaceId, text: 'hello there', draft: true }, (m) => replies.push(m))
    expect(replies).toMatchObject([{ type: 'chat.refused', text: 'hello there' }])
    expect(t.chat(t.spaceId)?.queue).toEqual([])
    expect(existsSync(t.queueFile(t.spaceId))).toBe(false)

    t.engine(true)
    await settle()
    expect(t.starts).toEqual([])
    expect(t.entries(t.spaceId).some((e) => e.type === 'user.message')).toBe(false)
  })
})
