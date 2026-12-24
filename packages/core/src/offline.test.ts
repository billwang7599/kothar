import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Extension, ExtensionHost } from '@kothar/extension-api'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FAKE_DEFAULTS, FAKE_MODELS } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openConnectivity, RETRY_FIRST_MS } from './connectivity.ts'
import { openCore, type Core } from './core.ts'
import { SUMMARY_MODELS } from './models.ts'
import type { Adapter, CoreMessage, EngineEvent } from './shared.ts'
import { until } from './test-wait.ts'

const dirs: string[] = []
const cores: Core[] = []
afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(cores.splice(0).map((core) => core.close(true)))
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('openConnectivity', () => {
  it('is offline when every window says so, and a closed window takes its report with it', () => {
    const changes: unknown[] = []
    const c = openConnectivity({ changed: (s) => changes.push(s), now: () => new Date('2026-12-15T10:00:00Z') })
    const a = {}
    const b = {}
    expect(c.state()).toEqual({ offline: false })
    c.report(a, false)
    expect(c.state()).toEqual({ offline: true, reason: 'os', since: '2026-12-15T10:00:00.000Z' })
    expect(c.osOffline()).toBe(true)
    c.report(b, true)
    expect(c.state().offline).toBe(false)
    c.forget(b)
    expect(c.osOffline()).toBe(true)
    c.forget(a)
    expect(c.state()).toEqual({ offline: false })
    expect(changes).toHaveLength(4)
  })

  it('counts network errors as offline until something succeeds, without holding messages', () => {
    const c = openConnectivity()
    c.networkError()
    expect(c.state()).toMatchObject({ offline: true, reason: 'errors' })
    expect(c.osOffline()).toBe(false)
    c.success()
    expect(c.state()).toEqual({ offline: false })
  })

  it('clears network errors when the OS says it is online again', () => {
    const c = openConnectivity()
    const w = {}
    c.report(w, false)
    c.networkError()
    c.report(w, true)
    expect(c.state()).toEqual({ offline: false })
  })

  it('whenOnline waits for the OS, and on errors alone also for a backing-off retry, never a probe', async () => {
    vi.useFakeTimers()
    const c = openConnectivity()
    const w = {}
    await c.whenOnline()
    c.report(w, false)
    let back = false
    void c.whenOnline().then(() => (back = true))
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(back).toBe(false)
    c.report(w, true)
    await vi.advanceTimersByTimeAsync(0)
    expect(back).toBe(true)

    c.networkError()
    let retried = false
    void c.whenOnline().then(() => (retried = true))
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS - 1)
    expect(retried).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(retried).toBe(true)
    // Still failing: the next wait is twice as long.
    c.networkError()
    let again = false
    void c.whenOnline().then(() => (again = true))
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS)
    expect(again).toBe(false)
    await vi.advanceTimersByTimeAsync(RETRY_FIRST_MS * 3)
    expect(again).toBe(true)
  })
})

function setup() {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-offline-')))
  dirs.push(garage)
  const prompts: string[] = []
  let emitTurn: ((event: EngineEvent) => void) | undefined
  const completes: string[] = []
  let completeError: Error | undefined
  const adapter: Adapter = {
    id: 'stub',
    detect: async () => ({ installed: true, signedIn: true, ...FAKE_DEFAULTS, models: [...FAKE_MODELS, SUMMARY_MODELS[0]!] }),
    start: (_machine, _options, emit) => ({
      prompt(text) {
        prompts.push(text)
        emitTurn = emit
        emit({ type: 'turn.started' })
      },
      interrupt() {},
      respond() {},
      close() {},
    }),
    complete: async (_machine, options) => {
      completes.push(options.prompt)
      if (completeError) throw completeError
      return 'DONE'
    },
  }
  let host: ExtensionHost | undefined
  const extension: Extension = {
    id: 'grabs-host',
    name: 'Grabs host',
    description: '',
    enabledByDefault: true,
    onStart: ({ host: given }) => void (host = given),
  }
  const core = openCore({ garage, adapters: [adapter], defaultEngine: 'stub', machine: sandboxingMachine, extensions: [extension] })
  cores.push(core)
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const handle = (m: Parameters<Core['handle']>[0], reply: (m: CoreMessage) => void = () => {}) => core.handle(m, reply)
  handle({ type: 'engine.setEnabled', engine: 'stub', enabled: true })
  handle({ type: 'workFolder.set', path: join(garage, 'work') })
  handle({ type: 'extension.setEnabled', extensionId: 'grabs-host', enabled: true })
  handle({ type: 'chat.create', name: 'Space' })
  const chatId = core.chats().at(-1)!.id
  const chat = () => core.chats().find((c) => c.id === chatId)!
  // One window, its socket's reply kept, as the server keeps one per socket.
  const window = (m: CoreMessage) => void m
  return {
    core,
    chatId,
    chat,
    prompts,
    completes,
    messages,
    host: () => host!,
    failCompletes: (error?: Error) => (completeError = error),
    online: (online: boolean) => handle({ type: 'connectivity.report', online }, window),
    closeWindow: () => core.windowClosed(window),
    send: (text: string) => handle({ type: 'chat.send', chatId, text }),
    end: (event: Omit<Extract<EngineEvent, { type: 'turn.completed' }>, 'type'> = {}) => emitTurn!({ type: 'turn.completed', ...event }),
    connectivity: () => messages.filter((m) => m.type === 'connectivity').map((m) => (m as Extract<CoreMessage, { type: 'connectivity' }>).connectivity),
  }
}

describe('offline in the core', () => {
  it('keeps a message sent offline in the queue, and sends it once the window says it is back', async () => {
    const t = setup()
    await t.core.refreshEngines()
    t.online(false)
    expect(t.core.connectivity()).toMatchObject({ offline: true, reason: 'os' })
    expect(t.connectivity().at(-1)).toMatchObject({ offline: true, reason: 'os' })
    t.send('Fix the build')
    expect(t.chat().status).toBe('idle')
    expect(t.chat().queue.map((q) => q.text)).toEqual(['Fix the build'])
    expect(t.prompts).toEqual([])
    t.online(true)
    await until(() => t.chat().status === 'running')
    expect(t.prompts.at(-1)).toContain('Fix the build')
    expect(t.chat().queue).toEqual([])
    expect(t.connectivity().at(-1)).toEqual({ offline: false })
  })

  it('a window that closes while offline can’t keep messages waiting', async () => {
    const t = setup()
    await t.core.refreshEngines()
    t.online(false)
    t.send('Hello')
    expect(t.chat().queue).toHaveLength(1)
    t.closeWindow()
    await until(() => t.chat().status === 'running')
    expect(t.prompts).toHaveLength(1)
  })

  it('a message queued behind a turn waits for the connection when the turn ends offline', async () => {
    const t = setup()
    await t.core.refreshEngines()
    t.send('First')
    await until(() => t.chat().status === 'running')
    t.send('Second')
    t.online(false)
    t.end({ error: 'fetch failed', errorKind: 'network' })
    await until(() => t.chat().status === 'idle')
    expect(t.chat().queue.map((q) => q.text)).toEqual(['Second'])
    expect(t.prompts).toHaveLength(1)
    t.online(true)
    await until(() => t.prompts.length === 2)
  })

  it('a turn that fails on the network marks Kothar offline (errors) until the next turn gets through; messages still send', async () => {
    const t = setup()
    await t.core.refreshEngines()
    t.send('One')
    await until(() => t.chat().status === 'running')
    t.end({ error: 'API Error: Connection error.', errorKind: 'network' })
    await until(() => t.chat().status === 'idle')
    expect(t.core.connectivity()).toMatchObject({ offline: true, reason: 'errors' })
    // The chat isn't broken: the next message runs.
    t.send('Two')
    await until(() => t.chat().status === 'running')
    t.end()
    await until(() => t.chat().status === 'idle')
    expect(t.core.connectivity()).toEqual({ offline: false })
  })

  it('host.complete offline rejects with kind offline without calling the engine', async () => {
    const t = setup()
    await t.core.refreshEngines()
    await until(() => t.host() !== undefined)
    t.online(false)
    await expect(t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })).rejects.toMatchObject({ kind: 'offline' })
    expect(t.completes).toEqual([])
    let back = false
    void t.host().whenOnline().then(() => (back = true))
    await Promise.resolve()
    expect(back).toBe(false)
    t.online(true)
    await until(() => back)
    expect(await t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })).toBe('DONE')
  })

  it('host.complete that fails on the network rejects with kind offline and marks Kothar offline; a success clears it', async () => {
    const t = setup()
    await t.core.refreshEngines()
    await until(() => t.host() !== undefined)
    t.failCompletes(new Error('getaddrinfo ENOTFOUND api.anthropic.com'))
    await expect(t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })).rejects.toMatchObject({ kind: 'offline' })
    expect(t.core.connectivity()).toMatchObject({ offline: true, reason: 'errors' })
    t.failCompletes(new Error('the reply was nonsense'))
    await expect(t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })).rejects.not.toHaveProperty('kind')
    t.failCompletes(undefined)
    expect(await t.host().complete({ system: 'S', prompt: 'P', timeoutMs: 10_000 })).toBe('DONE')
    expect(t.core.connectivity()).toEqual({ offline: false })
  })
})
