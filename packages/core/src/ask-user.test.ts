import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it } from 'vitest'
import { createFakeAdapter, type FakeStep } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { answersText, questionsFrom } from './ask-user.ts'
import { openCore } from './core.ts'
import type { Adapter, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

const waitUntil = (check: () => boolean) => until(check, { tries: 600 })

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// A turn held open on the engine's own permission request, so Kothar has a session to ask in.
const waiting: FakeStep[] = [
  { type: 'tool.started', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' } },
  { type: 'permission', toolId: 't1', name: 'Bash', kind: 'shell', summary: 'touch x', input: { command: 'touch x' }, output: 'created' },
  { type: 'text.completed', text: 'Done' },
]

const which = {
  question: 'Which database?',
  header: 'Database',
  options: [{ label: 'Postgres', description: 'The one in docker-compose' }, { label: 'SQLite' }],
}

async function start(engine: Partial<Adapter> = {}, script: FakeStep[] = waiting) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-ask-user-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  let host: ExtensionHost | undefined
  const asker: Extension = {
    id: 'asker',
    name: 'Asker',
    description: '',
    enabledByDefault: true,
    onChatCreated: (_chat, context) => void (host = context.host),
  }
  const sessions: SessionOptions[] = []
  const fake = createFakeAdapter(script, 0)
  const adapter: Adapter = {
    ...fake,
    kotharMcp: true,
    ...engine,
    start(machine, options, emit) {
      sessions.push(options)
      return fake.start(machine, options, emit)
    },
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [asker] })
  cleanups.push(() => core.close(true))
  const http = createServer()
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => (http.close(() => resolve()), http.closeAllConnections())))
  const url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`
  const handler = core.serveMcp(url)
  http.on('request', (request, response) => void handler(request, response))
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  core.handle({ type: 'chat.create', name: 'Space' }, () => {})
  const id = core.chats()[0]!.id
  const chat = () => core.chats().find((c) => c.id === id)!
  const entries = () => chat().entries
  const requests = () => entries().filter((e) => e.type === 'permission.requested')
  const running = async () => {
    const before = requests().length
    core.handle({ type: 'chat.send', chatId: id, text: 'go' }, () => {})
    await waitUntil(() => requests().length > before)
  }
  let rpcId = 0
  const rpc = async (method: string, params: unknown = {}) => {
    const token = sessions.at(-1)?.kotharMcp?.token
    if (!token) throw new Error('the session got no Kothar MCP server')
    const response = await fetch(url, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
    })
    return (await response.json()).result
  }
  const toolNames = async () => (await rpc('tools/list')).tools.map((t: { name: string }) => t.name) as string[]
  const askUser = async (args: unknown) => {
    const result = await rpc('tools/call', { name: 'ask_user', arguments: args })
    return { isError: result.isError === true, text: result.content.map((c: { text: string }) => c.text).join('\n') }
  }
  const asked = () => entries().findLast((e) => e.type === 'question.asked')
  const finish = async () => {
    const bash = requests().at(-1)
    if (bash?.type === 'permission.requested') core.handle({ type: 'permission.respond', chatId: id, requestId: bash.requestId, allow: true }, () => {})
    await waitUntil(() => chat().status === 'idle')
  }
  return { core, id, chat, entries, running, toolNames, askUser, asked, finish, host: () => host! }
}

describe('ask_user', () => {
  it('asks on the question card and gives the agent the answers as its result', async () => {
    const t = await start()
    await t.running()
    expect(await t.toolNames()).toContain('ask_user')
    const result = t.askUser({ questions: [which, { question: 'Seed it?', options: [{ label: 'Yes' }, { label: 'No' }] }] })
    await waitUntil(() => t.asked() !== undefined)
    const card = t.asked()!
    if (card.type !== 'question.asked') throw new Error('no card')
    expect(card.requestId).toMatch(/^q-/)
    expect(card.questions[0]).toEqual({
      header: 'Database',
      question: 'Which database?',
      options: [
        { label: 'Postgres', description: 'The one in docker-compose' },
        { label: 'SQLite', description: '' },
      ],
      multiSelect: false,
    })
    expect(t.chat().status).toBe('waiting')
    t.core.handle(
      { type: 'question.respond', chatId: t.id, requestId: card.requestId, answers: { 'Which database?': ['SQLite'], 'Seed it?': ['Yes', 'with demo data'] } },
      () => {},
    )
    expect(await result).toEqual({ isError: false, text: '"Which database?" = SQLite\n"Seed it?" = Yes, with demo data' })
    expect(t.entries().some((e) => e.type === 'question.resolved' && e.requestId === card.requestId)).toBe(true)
    // The engine's own request still waits, so the chat does too.
    expect(t.chat().status).toBe('waiting')
    await t.finish()
  })

  it("tells the agent the user didn't answer when the turn stops first", async () => {
    const t = await start()
    await t.running()
    const result = t.askUser({ questions: [which] })
    await waitUntil(() => t.asked() !== undefined)
    t.core.handle({ type: 'chat.interrupt', chatId: t.id }, () => {})
    expect(await result).toEqual({ isError: false, text: "The user didn't answer." })
    await waitUntil(() => t.chat().status === 'idle')
  })

  it('refuses questions it cannot show, with a reason the agent can fix', async () => {
    const t = await start()
    await t.running()
    const one = await t.askUser({ questions: [{ question: 'Go?', options: [{ label: 'Yes' }] }] })
    expect(one.isError).toBe(true)
    expect(one.text).toMatch(/options/)
    const twice = await t.askUser({ questions: [which, which] })
    expect(twice).toEqual({ isError: true, text: 'Questions: each question needs its own text' })
    await t.finish()
  })

  it("isn't offered while the engine's own question tool is on", async () => {
    const tools: Adapter['tools'] = [{ name: 'AskUserQuestion', capability: 'questions', group: 'core' }]
    const t = await start({ tools })
    await t.running()
    expect(await t.toolNames()).not.toContain('ask_user')
    await t.finish()
    t.core.handle({ type: 'engineTools.setTool', engine: 'fake', tool: 'AskUserQuestion', on: false }, () => {})
    await t.running()
    expect(await t.toolNames()).toContain('ask_user')
    await t.finish()
  })
})

describe("the fake engine's Kothar tool step", () => {
  it('calls ask_user for real and carries on with its answer, as pi would', async () => {
    const t = await start({}, [
      { type: 'kothar', toolId: 'a1', tool: 'ask_user', input: { questions: [which] } },
      { type: 'text.completed', text: 'Going with it.' },
    ])
    t.core.handle({ type: 'chat.send', chatId: t.id, text: 'go' }, () => {})
    await waitUntil(() => t.asked() !== undefined)
    const card = t.asked()!
    if (card.type !== 'question.asked') throw new Error('no card')
    t.core.handle({ type: 'question.respond', chatId: t.id, requestId: card.requestId, answers: { 'Which database?': ['Postgres'] } }, () => {})
    await waitUntil(() => t.chat().status === 'idle')
    const done = t.entries().find((e) => e.type === 'tool.completed')
    expect(done).toMatchObject({ output: '"Which database?" = Postgres' })
    expect(done).toMatchObject({ isError: false })
    expect(t.entries().find((e) => e.type === 'tool.started')).toMatchObject({ name: 'mcp__kothar__ask_user', kind: 'mcp' })
  })
})

describe('host.askUser', () => {
  it('asks on the same card and resolves with the answers, or undefined when the turn ends', async () => {
    const t = await start()
    await expect(t.host().askUser!(t.id, [which])).rejects.toThrow('has no turn running to ask in')
    await t.running()
    await expect(t.host().askUser!(t.id, [])).rejects.toThrow(/Questions/)
    const answer = t.host().askUser!(t.id, [{ ...which, multiSelect: true }])
    await waitUntil(() => t.asked() !== undefined)
    const card = t.asked()!
    if (card.type !== 'question.asked') throw new Error('no card')
    expect(card.questions[0]!.multiSelect).toBe(true)
    t.core.handle({ type: 'question.respond', chatId: t.id, requestId: card.requestId, answers: { 'Which database?': ['Postgres', 'SQLite'] } }, () => {})
    expect(await answer).toEqual({ 'Which database?': ['Postgres', 'SQLite'] })
    const late = t.host().askUser!(t.id, [which])
    await t.finish()
    expect(await late).toBeUndefined()
  })
})

describe('answersText', () => {
  it('lists every question in order, marking the ones left blank', () => {
    const questions = questionsFrom([which, { question: 'Seed it?', options: [{ label: 'Yes' }, { label: 'No' }] }])
    expect(answersText(questions, { 'Which database?': ['Postgres'] })).toBe('"Which database?" = Postgres\n"Seed it?" = (no answer)')
    expect(answersText(questions, {})).toBe('"Which database?" = (no answer)\n"Seed it?" = (no answer)')
  })
})
