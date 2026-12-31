// A turn that fails as it starts, once its message is in the log and before the engine has it: it ends as a failed turn
// that says why, the chat is free again, and whatever waits (a queued message, a lead) goes on. A faulty extension tool
// doesn't fail it at all: the tool is left out.
import { existsSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { EngineEvent, Extension, ExtensionHost, ExtensionTool } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { SESSION_KEYS_DIR } from './session-keys.ts'
import type { Adapter, ChatEntry, ClientMessage, SessionOptions } from './shared.ts'
import { until } from './test-wait.ts'

// Kothar's own code failing at each half of a turn's start: working out what the session is told (planSession), and
// where it runs (openSession, before the engine starts).
const fault = vi.hoisted(() => ({ planning: false, opening: false }))
vi.mock('./folder-modes.ts', async (original) => {
  const real = await original<typeof import('./folder-modes.ts')>()
  const placesOf: typeof real.placesOf = (...args) => {
    if (fault.planning) throw new Error('planning broke')
    return real.placesOf(...args)
  }
  return { ...real, placesOf }
})
vi.mock('./instructions.ts', async (original) => {
  const real = await original<typeof import('./instructions.ts')>()
  const instructionSections: typeof real.instructionSections = (...args) => {
    if (fault.opening) throw new Error('opening broke')
    return real.instructionSections(...args)
  }
  return { ...real, instructionSections }
})
const { openCore } = await import('./core.ts')

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  fault.planning = fault.opening = false
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const extension = (id: string, more: Partial<Extension>): Extension => ({ id, name: id[0]!.toUpperCase() + id.slice(1), description: '', enabledByDefault: true, ...more })
const tool = (name: string, more: { offered?: unknown } = { offered: () => true }) =>
  ({ name, description: `Does ${name}`, inputSchema: { type: 'object' }, ...more, run: () => 'ok' }) as ExtensionTool

// An engine that says "Done" to each prompt, or, held, leaves the turn running until the test ends it.
function start(extensions: Extension[] = []) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-turn-start-')))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const sessions: { prompt: string; options: SessionOptions; emit: (event: EngineEvent) => void }[] = []
  const engine = { held: false }
  const adapter: Adapter = {
    id: 'fake',
    name: 'Fake',
    kotharMcp: true,
    detect: async () => ({ installed: true, signedIn: true }),
    start: (_machine, options, emit) => ({
      prompt(prompt) {
        sessions.push({ prompt, options, emit })
        emit({ type: 'turn.started' })
        if (engine.held) return
        emit({ type: 'text.completed', text: 'Done' })
        emit({ type: 'turn.completed' })
      },
      interrupt() {},
      respond() {},
      close() {},
    }),
  }
  let host!: ExtensionHost
  const watcher = extension('watcher', { onChatCreated: (_chat, context) => void (host = context.host) })
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [watcher, ...extensions] })
  cleanups.push(() => core.close(true))
  core.serveMcp('http://127.0.0.1:1/mcp')
  const errors: string[] = []
  core.onMessage((m) => m.type === 'error' && errors.push(m.message))
  const handle = (m: ClientMessage) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  const chat = (id: string) => core.chats().find((c) => c.id === id)
  const space = (name: string) => {
    handle({ type: 'chat.create', name })
    return core.chats().find((c) => c.name === name)!.id
  }
  const send = (chatId: string, text: string) => handle({ type: 'chat.send', chatId, text })
  // The chat's log in short: what was said, and how each turn ended.
  const log = (id: string) =>
    (chat(id)?.entries ?? []).flatMap((e: ChatEntry) =>
      e.type === 'user.message' || e.type === 'text.completed' ? [e.text] : e.type === 'turn.completed' ? [e.error ? `failed: ${e.error}` : 'ended'] : [],
    )
  const keys = () => readdirSync(join(garage, SESSION_KEYS_DIR))
  return { core, garage, sessions, engine, errors, handle, chat, space, send, log, keys, host: () => host }
}

describe('an extension tool whose offered is faulty', () => {
  const boom = { offered: () => { throw new Error('boom') } }
  const FAULTS: [string, { offered?: unknown }, string][] = [
    ['throws', boom, 'boom'],
    ['is missing', {}, 'its "offered" must be a function'],
    ['is not a function', { offered: true }, 'its "offered" must be a function'],
  ]
  it.each(FAULTS)('is left out when it %s: every space answers with the other tools, and the error names the extension once', async (_what, faulty, why) => {
    const t = start([extension('digger', { tools: [tool('dig', faulty), tool('fill')] }), extension('healthy', { tools: [tool('water')] })])
    const [one, two] = [t.space('One'), t.space('Two')]
    t.send(one, 'hi one')
    t.send(two, 'hi two')
    await until(() => t.log(one).length === 3 && t.log(two).length === 3)
    expect(t.log(one)).toEqual(['hi one', 'Done', 'ended'])
    expect(t.log(two)).toEqual(['hi two', 'Done', 'ended'])
    for (const { options } of t.sessions) {
      expect(options.kotharMcp).toBeDefined()
      expect(options.instructions).toContain('fill')
      expect(options.instructions).toContain('water')
      expect(options.instructions).not.toMatch(/\bdig\b/)
    }
    t.send(one, 'again')
    await until(() => t.log(one).length === 6)
    expect(t.errors).toEqual([`Digger: Its tool "dig" was left out: ${why}`])
  })

  it('is told of for each faulty tool, and a healthy one that says no is no fault', async () => {
    const t = start([extension('digger', { tools: [tool('dig', boom), tool('hide', { offered: () => false })], toolsFor: () => [tool('made', boom)] })])
    const id = t.space('One')
    t.send(id, 'hi')
    await until(() => t.log(id).length === 3)
    expect(t.errors).toEqual(['Digger: Its tool "dig" was left out: boom', 'Digger: Its tool "made" was left out: boom'])
    expect(t.sessions[0]!.options.instructions).not.toContain('hide')
  })

  it("is not on for another extension that calls it, which hears so; the healthy ones still answer", async () => {
    const t = start([extension('digger', { tools: [tool('dig', boom), tool('fill')] })])
    const id = t.space('One')
    await expect(t.host().callTool(id, 'dig', {})).rejects.toThrow('No tool "dig" is on for One')
    await expect(t.host().callTool(id, 'fill', {})).resolves.toBe('ok')
    expect(t.errors).toEqual(['Digger: Its tool "dig" was left out: boom'])
  })
})

describe.each(['planning', 'opening'] as const)('a turn whose %s throws', (where) => {
  it('ends as a failed one that keeps the message, says why, and leaves no key; the next message works', async () => {
    const t = start()
    const id = t.space('One')
    fault[where] = true
    t.send(id, 'first')
    expect(t.log(id)).toEqual(['first', `failed: ${where} broke`])
    expect(t.chat(id)).toMatchObject({ status: 'idle', queue: [] })
    expect(t.sessions).toEqual([])
    expect(t.keys()).toEqual([])
    // The failed turn says it, so it isn't also an error on its own.
    expect(t.errors).toEqual([])

    fault[where] = false
    t.send(id, 'second')
    await until(() => t.log(id).length === 5)
    expect(t.log(id).slice(2)).toEqual(['second', 'Done', 'ended'])
    expect(t.keys()).toEqual([])
  })

  it('runs what waited behind it', async () => {
    const t = start()
    const id = t.space('One')
    t.engine.held = true
    t.send(id, 'first')
    t.send(id, 'waits')
    expect(t.chat(id)?.queue).toMatchObject([{ text: 'waits' }])
    // The waiting message's own turn is the one that fails: it's in the log, neither lost nor back in the queue.
    fault[where] = true
    t.sessions[0]!.emit({ type: 'turn.completed' })
    await until(() => t.log(id).length === 4)
    expect(t.log(id)).toEqual(['first', 'ended', 'waits', `failed: ${where} broke`])
    expect(t.chat(id)).toMatchObject({ status: 'idle', queue: [] })
  })

  it('tells the lead when it was a subagent’s, which then goes', async () => {
    const t = start()
    const lead = t.space('Lead')
    t.engine.held = true
    t.send(lead, 'go')
    fault[where] = true
    const child = t.host().createChat({ parentId: lead, name: 'Helper', task: 'Help' }).id
    await until(() => !t.chat(child))
    expect(t.chat(lead)?.queue).toMatchObject([{ report: { chatId: child, name: 'Helper', error: `${where} broke` } }])
    expect(existsSync(join(t.garage, 'chats', child))).toBe(false)

    fault[where] = false
    t.engine.held = false
    t.sessions[0]!.emit({ type: 'turn.completed' })
    await until(() => t.sessions.length === 2 && t.chat(lead)?.status === 'idle')
    expect(t.sessions[1]!.prompt).toContain(`${where} broke`)
  })

  it('ends a carried-on turn as failed too', async () => {
    const t = start()
    const id = t.space('One')
    t.send(id, 'first')
    await until(() => t.log(id).length === 3)
    fault[where] = true
    t.host().continue(id, 'carry on')
    await until(() => t.log(id).length === 4)
    expect(t.log(id)).toEqual(['first', 'Done', 'ended', `failed: ${where} broke`])
    expect(t.chat(id)?.status).toBe('idle')
  })
})

it('a turn that breaks after waiting for extensions to look at the files ends as failed, and runs what waited meanwhile', async () => {
  let looked = () => {}
  const looks = extension('looks', { onTurnStarted: () => new Promise<void>((resolve) => void (looked = resolve)) })
  const t = start([looks])
  const id = t.space('One')
  t.send(id, 'first')
  t.send(id, 'waits')
  expect(t.chat(id)).toMatchObject({ status: 'running', queue: [{ text: 'waits' }] })
  fault.opening = true
  t.core.onMessage((m) => {
    if (m.type === 'chat.entry' && m.entry.type === 'turn.completed') fault.opening = false
  })
  looked()
  await until(() => t.log(id).includes('waits'))
  expect(t.log(id)).toEqual(['first', 'failed: opening broke', 'waits'])
  looked()
  await until(() => t.log(id).length === 5)
  expect(t.log(id).slice(3)).toEqual(['Done', 'ended'])
  expect(t.keys()).toEqual([])
})
