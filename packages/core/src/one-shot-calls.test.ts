import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ActivityEmit } from './activity.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import type { Chat } from './chat.ts'
import { type OneShotCallDeps, openOneShotCalls } from './one-shot-calls.ts'
import type { Adapter, CompleteOptions } from './shared.ts'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })))

const memory = { id: 'memory', name: 'Memory' } as Extension
const request = { system: 'Sum up', prompt: 'Long text', timeoutMs: 60_000 }

function start(reply: (options: CompleteOptions) => Promise<string>, change: Partial<OneShotCallDeps> = {}) {
  const work = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-one-shot-')))
  dirs.push(work)
  let at = Date.parse('2026-01-01T00:00:00.000Z')
  const asked: CompleteOptions[] = []
  const activity: { chatId: string | undefined; event: ActivityEmit }[] = []
  const adapter = {
    id: 'fake',
    name: 'Fake',
    complete: (_machine: unknown, options: CompleteOptions) => {
      asked.push(options)
      return reply(options)
    },
  } as unknown as Adapter
  const connectivity = { osOffline: vi.fn(() => false), networkError: vi.fn(), success: vi.fn() }
  const recordUsage = vi.fn()
  const chat = { info: { id: 'c1' } } as Chat
  const { complete } = openOneShotCalls({
    chats: new Map([['c1', chat]]),
    machine: sandboxingMachine,
    now: () => new Date(at),
    models: { memory: () => ({ engine: 'fake', model: 'small' }) },
    adapterFor: (engine) => (engine === 'fake' ? adapter : undefined),
    checkEnabled: () => {},
    chosenWorkFolder: () => work,
    sandboxIn: () => undefined,
    accounts: { sessionFor: () => ({}) },
    connectivity,
    keepAwake: { during: (run) => run() },
    activity: { emit: (chatId, build) => void activity.push({ chatId, event: build() }) },
    recordUsage,
    ...change,
  })
  return { complete, work, chat, asked, activity, connectivity, recordUsage, pass: (ms: number) => void (at += ms) }
}
const failure = (run: Promise<unknown>) => run.then(() => expect.unreachable('it should have failed'), (error: unknown) => error as Error & { kind?: string })

describe('a one-shot call', () => {
  it("runs the summary model in Home's scratch folder and lists the call, with its time by the clock it was given", async () => {
    const t = start(async () => {
      t.pass(2500)
      return 'Short'
    })
    expect(await t.complete({ ...request, chatId: 'c1' }, memory)).toBe('Short')
    expect(t.asked).toEqual([expect.objectContaining({ ...request, model: 'small', cwd: join(t.work, 'scratch') })])
    // Which chat it's for is Kothar's to know, not the engine's.
    expect(t.asked[0]).not.toHaveProperty('chatId')
    expect(t.connectivity.success).toHaveBeenCalledTimes(1)
    expect(t.activity).toEqual([
      { chatId: 'c1', event: expect.objectContaining({ kind: 'model', by: memory, title: 'Called small on Fake', detail: '2.5 s', result: 'Short' }) },
    ])
  })

  it('records what it used, on its chat and for the extension that asked', async () => {
    const usage = { inputTokens: 1200, outputTokens: 34 }
    const t = start(async (options) => {
      options.onUsage?.(usage)
      return 'Short'
    })
    await t.complete({ ...request, chatId: 'c1' }, memory)
    expect(t.recordUsage).toHaveBeenCalledExactlyOnceWith(t.chat, { model: 'small', ...usage }, { engine: 'fake', source: 'complete', extension: 'memory' })
    expect(t.activity[0]!.event.detail).toBe('0.0 s, 1.2k tokens')
  })

  it('counts a call for a chat that is gone under no chat', async () => {
    const t = start(async (options) => {
      options.onUsage?.({ inputTokens: 1 })
      return 'Short'
    })
    await t.complete({ ...request, chatId: 'gone' })
    expect(t.activity[0]!.chatId).toBeUndefined()
    expect(t.recordUsage.mock.calls[0]![0]).toBeUndefined()
  })
})

describe('a one-shot call that fails', () => {
  it('on the network: tells connectivity, and rejects as offline so the caller waits', async () => {
    const error = new Error('fetch failed')
    const t = start(() => Promise.reject(error))
    expect(await failure(t.complete(request))).toBe(error)
    expect(error).toMatchObject({ kind: 'offline' })
    expect(t.connectivity.networkError).toHaveBeenCalledTimes(1)
    expect(t.connectivity.success).not.toHaveBeenCalled()
    expect(t.activity[0]!.event).toMatchObject({ error: 'fetch failed' })
  })

  it('for another reason, or one already named: passes the error on as it is', async () => {
    for (const error of [new Error('The model refused'), Object.assign(new Error('fetch failed'), { kind: 'slept' })]) {
      const kind = (error as { kind?: string }).kind
      const t = start(() => Promise.reject(error))
      expect(await failure(t.complete(request))).toBe(error)
      expect((error as { kind?: string }).kind).toBe(kind)
      expect(t.connectivity.networkError).not.toHaveBeenCalled()
    }
  })

  it('while the computer says it is offline: the engine is never asked', async () => {
    const t = start(async () => 'Short', { connectivity: { osOffline: () => true, networkError: vi.fn(), success: vi.fn() } })
    expect(await failure(t.complete(request))).toMatchObject({ message: "You're offline", kind: 'offline' })
    expect(t.asked).toEqual([])
    expect(t.activity[0]!.event).toMatchObject({ error: "You're offline" })
  })

  it('with no engine to ask, or its engine off: says so, and lists it', async () => {
    const none = start(async () => 'Short', { models: { memory: () => ({ engine: undefined, model: undefined }) } })
    expect((await failure(none.complete(request))).message).toBe('No engine that is on can write summaries')
    expect(none.activity[0]!.event.title).toBe('Called a model')
    const off = start(async () => 'Short', {
      checkEnabled: () => {
        throw new Error('Fake is off. Turn it on in Settings.')
      },
    })
    expect((await failure(off.complete(request))).message).toBe('Fake is off. Turn it on in Settings.')
    expect(off.asked).toEqual([])
  })
})
