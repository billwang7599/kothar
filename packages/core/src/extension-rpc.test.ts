// An extension behind the protocol (step 2 of docs/plans/out-of-process-extensions.md): its hooks run in a runner over
// an in-memory pipe, its host calls come back to the real host through the grant, it starts on the first call and
// stops after 60 s idle, and the flag that turns it on is off by default. Fake host, fake engine, fake timers.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost, ExtensionManifest, ExtensionUse } from '@kothar/extension-api'
import { memoryPipe } from '@kothar/extension-api/rpc'
import { describeExtension, serveExtension } from '@kothar/extension-api/runner'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { communityDir } from './installed-items.ts'
import { connectionOf, EXTENSION_IDLE_MS, extensionsOverRpc, inProcessExtension, rpcExtension, whenAnswered } from './extension-rpc.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const manifestOf = (id: string, uses: ExtensionUse[]): ExtensionManifest => ({
  id,
  name: id,
  version: '1.0.0',
  author: 'Someone',
  description: 'Does a thing.',
  api: 1,
  uses,
})

// A host that records what it was asked, with files in memory.
function fakeHost(calls: string[], change: Record<string, unknown> = {}): ExtensionHost {
  const files = new Map<string, string>()
  const record =
    (name: string) =>
    (...args: unknown[]) =>
      void calls.push(`${name} ${JSON.stringify(args)}`)
  return {
    chats: () => [{ id: 'a', name: 'A' }],
    chat: (id: string) => ({ id, name: id.toUpperCase() }),
    read: (id: string) => {
      calls.push(`read ${id}`)
      return [{ text: `log of ${id}` }]
    },
    globalInstructions: () => 'Be brief.',
    home: '/home/someone',
    now: () => new Date('2026-12-19T10:00:00.000Z'),
    time: { ago: (at: string) => `ago ${at}` },
    storage: {
      dir: '/garage/extensions/x',
      read: (name: string) => files.get(name),
      write: (name: string, text: string) => void files.set(name, text),
      append: (name: string, text: string) => void files.set(name, (files.get(name) ?? '') + text),
      remove: (name: string) => void files.delete(name),
      list: () => [...files].map(([name, text]) => ({ name, size: text.length })),
    },
    complete: async (request: { prompt: string }) => `completed ${request.prompt}`,
    send: record('send'),
    note: record('note'),
    error: record('error'),
    refresh: record('refresh'),
    provide: record('provide'),
    use: () => undefined,
    ...change,
  } as unknown as ExtensionHost
}

// Lets promise callbacks run, with the clock faked: microtasks only, never a fixed time.
const settle = async () => {
  for (let i = 0; i < 50; i++) await Promise.resolve()
}

const chat = { id: 'a', name: 'A', status: 'idle' } as unknown as ChatDetail
const contextOf = (host: ExtensionHost, values = {}): ExtensionContext => ({ values, host })
const behind = (extension: Extension, uses: ExtensionUse[], idleMs?: number) =>
  inProcessExtension(extension, manifestOf(extension.id, uses), {
    allows: (use) => uses.includes(use),
    storageDir: '/garage/extensions/x',
    ...(idleMs !== undefined && { idleMs }),
  })

describe('an extension behind the protocol', () => {
  it('is off unless KOTHAR_EXTENSION_RPC=1', () => {
    expect(extensionsOverRpc({})).toBe(false)
    expect(extensionsOverRpc({ KOTHAR_EXTENSION_RPC: '0' })).toBe(false)
    expect(extensionsOverRpc({ KOTHAR_EXTENSION_RPC: '1' })).toBe(true)
  })

  it('wraps community extensions when the flag is on, and only then', async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-rpc-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const dir = join(communityDir(garage), 'wrapped')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifestOf('wrapped', ['commands'])))
    writeFileSync(join(dir, 'main.mjs'), `export default { id: 'wrapped', name: 'Wrapped', description: '', enabledByDefault: true }\n`)
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'marketplace', repo: 'someone/wrapped', tag: 'v1', version: '1.0.0', installedAt: '', sha256: {} }))
    const off = await loadCommunityExtensions(garage, () => true)
    expect(connectionOf(off[0]!.extension!)).toBeUndefined()
    const on = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    expect(connectionOf(on[0]!.extension!)?.state).toBe('stopped')
    expect(on[0]!.extension!.name).toBe('Wrapped')
  })

  it('looks the same to the core: its data as it was, every hook a function', () => {
    const real: Extension = {
      id: 'weather',
      name: 'Weather',
      description: 'Forecasts.',
      enabledByDefault: true,
      settings: [{ key: 'city', label: 'City', type: 'text', default: 'Oslo' }],
      tools: [{ name: 'forecast', description: 'A forecast', inputSchema: { type: 'object' }, offered: () => true, run: () => 'Snow' }],
    } as Extension
    const proxy = behind(real, ['tools', 'settings'])
    expect(describeExtension(proxy)).toEqual(describeExtension(real))
    expect(typeof proxy.tools![0]!.run).toBe('function')
    expect(connectionOf(proxy)?.state).toBe('stopped')
    expect(connectionOf(real)).toBeUndefined()
  })

  it("hands a panel's action over whole, an editor's key with it", async () => {
    const got: unknown[] = []
    const real: Extension = {
      id: 'pages',
      name: 'Pages',
      description: '',
      enabledByDefault: true,
      panels: [{ id: 'pages', title: 'Pages', render: () => ({ type: 'text', text: '' }), onAction: (action) => void got.push(action) }],
    }
    const typed = { name: 'save', key: 'a.md', value: 'Typed' }
    await behind(real, ['panels']).panels![0]!.onAction!(typed, chat, contextOf(fakeHost([])))
    expect(got).toEqual([typed])
  })

  it('runs a tool in the runner and answers its host calls both ways: snapshot, synchronous and async', async () => {
    const calls: string[] = []
    const host = fakeHost(calls)
    const real: Extension = {
      id: 'look',
      name: 'Look',
      description: '',
      enabledByDefault: true,
      tools: [
        {
          name: 'look',
          description: '',
          inputSchema: { type: 'object' },
          offered: () => true,
          run: async (input, call) => {
            call.host.storage.write('seen.txt', String(input.what))
            return {
              chats: call.host.chats(),
              chat: call.host.chat('b'),
              file: call.host.storage.read('seen.txt'),
              instructions: call.host.globalInstructions(),
              now: call.host.now().toISOString(),
              ago: call.host.time.ago('2026-12-19T09:00:00.000Z'),
              done: await call.host.complete({ system: '', prompt: 'hi', timeoutMs: 1000 }),
              values: call.values,
            }
          },
        },
      ],
    }
    const proxy = behind(real, ['tools', 'readChats', 'models', 'memory'])
    const result = await proxy.tools![0]!.run({ what: 'rain' }, { caller: chat, values: { units: 'metric' }, host })
    expect(result).toEqual({
      chats: [{ id: 'a', name: 'A' }],
      chat: { id: 'b', name: 'B' },
      file: 'rain',
      instructions: 'Be brief.',
      now: '2026-12-19T10:00:00.000Z',
      ago: 'ago 2026-12-19T09:00:00.000Z',
      done: 'completed hi',
      values: { units: 'metric' },
    })
    expect(connectionOf(proxy)?.state).toBe('running')
  })

  it('runs a tool without the call’s stop signal, which can’t be sent as data: missing, not a broken one', async () => {
    const real: Extension = {
      id: 'plain',
      name: 'Plain',
      description: '',
      enabledByDefault: true,
      tools: [
        {
          name: 'plain',
          description: '',
          inputSchema: { type: 'object' },
          offered: () => true,
          run: async (_input, { signal, ...call }) => {
            signal?.throwIfAborted()
            return { signal: signal === undefined, caller: call.caller.id }
          },
        },
      ],
    }
    const { signal } = new AbortController()
    const host = fakeHost([])
    expect(await behind(real, ['tools']).tools![0]!.run({}, { caller: chat, values: {}, host, signal })).toEqual({ signal: true, caller: chat.id })
  })

  it('reads its own writes: a chat it just made is in the chats it reads next', async () => {
    const chats = [{ id: 'a', name: 'A' }]
    const host = fakeHost([], {
      chats: () => chats.map((one) => ({ ...one })),
      createChat: (spec: { name: string }) => {
        chats.push({ id: 'b', name: spec.name })
        return { id: 'b' }
      },
    })
    const real: Extension = {
      id: 'maker',
      name: 'Maker',
      description: '',
      enabledByDefault: true,
      tools: [
        {
          name: 'make',
          description: '',
          inputSchema: { type: 'object' },
          offered: () => true,
          run: (_input, call) => {
            const before = call.host.chats().length
            const made = call.host.createChat({ name: 'B' })
            return { before, made, after: call.host.chats().map((one) => one.name) }
          },
        },
      ],
    }
    const proxy = behind(real, ['tools', 'readChats', 'sendMessages'])
    expect(await proxy.tools![0]!.run({}, { caller: chat, values: {}, host })).toEqual({ before: 1, made: { id: 'b' }, after: ['A', 'B'] })
  })

  it('refuses a host call outside the grant before the host sees it', async () => {
    const calls: string[] = []
    const real: Extension = {
      id: 'nosy',
      name: 'Nosy',
      description: '',
      enabledByDefault: true,
      tools: [
        {
          name: 'nosy',
          description: '',
          inputSchema: { type: 'object' },
          offered: () => true,
          run: (_input, call) => {
            try {
              return call.host.read('a')
            } catch (error) {
              return { refused: (error as { code?: number }).code, message: (error as Error).message }
            }
          },
        },
      ],
    }
    const proxy = behind(real, ['tools'])
    const result = await proxy.tools![0]!.run({}, { caller: chat, values: {}, host: fakeHost(calls) })
    expect(result).toEqual({
      refused: -32001,
      message: `Nosy needs an update: it calls host.read without asking to. Update it in Settings (host.read needs "readChats" in its manifest's uses)`,
    })
    expect(calls).toEqual([])
  })

  it("doesn't wait on a write, and reports one that fails as a background error that retries (Debug mode only)", async () => {
    const calls: string[] = []
    const host = fakeHost(calls, {
      send: () => {
        throw new Error('That chat is gone')
      },
    })
    const real: Extension = {
      id: 'sender',
      name: 'Sender',
      description: '',
      enabledByDefault: true,
      commands: [
        {
          id: 'go',
          label: 'Go',
          run: (_chat, context) => {
            context.host.send('gone', 'hi')
            context.host.note('a', 'Sent')
          },
        },
      ],
    } as Extension
    const proxy = behind(real, ['commands', 'sendMessages'])
    await proxy.commands![0]!.run(chat, contextOf(host))
    expect(calls).toEqual(['error ["That chat is gone (host.send)",{"retrying":true}]', 'note ["a","Sent"]'])
  })

  it('starts on the first call with its start step, stops after 60 s idle with its stop step, and starts again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const steps: string[] = []
    const real: Extension = {
      id: 'lines',
      name: 'Lines',
      description: '',
      enabledByDefault: true,
      onStart: () => void steps.push('start'),
      onStop: () => void steps.push('stop'),
      statusLine: () => ({ text: 'Ready' }),
    }
    const proxy = behind(real, ['events', 'commands'])
    const host = fakeHost([])
    const connection = connectionOf(proxy)!
    // The core's own start, at launch.
    await proxy.onStart!(contextOf(host))
    expect(steps).toEqual(['start'])
    expect(proxy.statusLine!(chat, contextOf(host))).toEqual({ text: 'Ready' })
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS - 1)
    expect(connection.state).toBe('running')
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(connection.state).toBe('stopped')
    expect(steps).toEqual(['start', 'stop'])
    // Woken on demand: its start step again, then the call.
    expect(proxy.statusLine!(chat, contextOf(host))).toEqual({ text: 'Ready' })
    expect(steps).toEqual(['start', 'stop', 'start'])
    // Each call puts the idle stop off again.
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS / 2)
    proxy.statusLine!(chat, contextOf(host))
    await vi.advanceTimersByTimeAsync(EXTENSION_IDLE_MS / 2 + 1)
    expect(connection.state).toBe('running')
    // The user turns it off: one stop step, and it stays stopped.
    await proxy.onStop!(contextOf(host))
    expect(connection.state).toBe('stopped')
    expect(steps).toEqual(['start', 'stop', 'start', 'stop'])
  })

  it('keeps an extension the user turned on to run in the background, and only that one', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const real: Extension = { id: 'watcher', name: 'Watcher', description: '', enabledByDefault: true, statusLine: () => ({ text: 'Watching' }) }
    const manifest: ExtensionManifest = { id: 'watcher', name: 'Watcher', version: '1.0.0', author: 'Someone', description: '', api: 1, uses: ['commands'] }
    const stateAfterIdling = async (approved: ExtensionManifest) => {
      const proxy = inProcessExtension(real, approved, { allows: (use) => use === 'commands', storageDir: '/x' })
      proxy.statusLine!(chat, contextOf(fakeHost([])))
      await vi.advanceTimersByTimeAsync(10 * EXTENSION_IDLE_MS)
      return connectionOf(proxy)!.state
    }
    expect(await stateAfterIdling({ ...manifest, background: true })).toBe('running')
    expect(await stateAfterIdling(manifest)).toBe('stopped')
  })

  it("over a connection that answers later: holds calls until the hello, in order, and answers a synchronous hook with its last answer", async () => {
    const calls: string[] = []
    const host = fakeHost(calls)
    const ran: string[] = []
    let text = 'First'
    const real: Extension = {
      id: 'later',
      name: 'Later',
      description: '',
      enabledByDefault: true,
      statusLine: () => ({ text }),
      commands: [
        { id: 'one', label: 'One', run: () => void ran.push('one') },
        { id: 'two', label: 'Two', run: () => void ran.push('two') },
      ],
    } as Extension
    const proxy = rpcExtension({
      manifest: { id: 'later', version: '1.0.0', uses: ['commands'] },
      allows: (use) => use === 'commands',
      described: describeExtension(real),
      storageDir: '/x',
      launch: () => {
        const [core, runner] = memoryPipe({ sync: false })
        return {
          transport: core,
          run: () => void serveExtension(real, { manifest: { id: 'later', version: '1.0.0', api: 1, uses: ['commands'] }, transport: runner }),
          stop: () => {},
        }
      },
    })
    const first = proxy.commands![0]!.run(chat, contextOf(host))
    const second = proxy.commands![1]!.run(chat, contextOf(host))
    expect(connectionOf(proxy)!.state).toBe('starting')
    await Promise.all([first, second])
    expect(ran).toEqual(['one', 'two'])
    // Not answered at once: nothing yet, then the answer once it's in, and the panels are drawn again.
    expect(proxy.statusLine!(chat, contextOf(host))).toBeUndefined()
    await whenAnswered(proxy)
    expect(calls).toEqual(['refresh []'])
    text = 'Second'
    expect(proxy.statusLine!(chat, contextOf(host))).toEqual({ text: 'First' })
    await whenAnswered(proxy)
    expect(proxy.statusLine!(chat, contextOf(host))).toEqual({ text: 'Second' })
  })

  it('refuses a runner that is another version, or asks for more than was granted', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const real: Extension = { id: 'grabby', name: 'Grabby', description: '', enabledByDefault: true, commands: [{ id: 'go', label: 'Go', run: () => {} }] }
    for (const sent of [
      { version: '2.0.0', uses: ['commands'] as ExtensionUse[] },
      { version: '1.0.0', uses: ['commands', 'network'] as ExtensionUse[] },
      { version: '1.0.0', uses: ['commands'] as ExtensionUse[], background: true },
    ]) {
      const proxy = rpcExtension({
        manifest: { id: 'grabby', version: '1.0.0', uses: ['commands'] },
        allows: (use) => use === 'commands',
        described: describeExtension(real),
        storageDir: '/x',
        launch: () => {
          const [core, runner] = memoryPipe()
          return {
            transport: core,
            run: () => void serveExtension(real, { manifest: { id: 'grabby', api: 1, ...sent }, transport: runner }),
            stop: () => {},
          }
        },
      })
      await expect(proxy.commands![0]!.run(chat, contextOf(fakeHost([])))).rejects.toThrow('Grabby stopped before it could answer')
      expect(connectionOf(proxy)!.state).toBe('stopped')
    }
  })

  it('shares APIs between extensions as async, JSON-only calls', async () => {
    let given: Record<string, (...args: unknown[]) => Promise<unknown>> | undefined
    const host = fakeHost([], {
      provide: (_name: string, api: typeof given) => (given = api),
      use: (name: string) => (name === 'doubler' ? { twice: (n: number) => n * 2 } : undefined),
    })
    const real: Extension = {
      id: 'counter',
      name: 'Counter',
      description: '',
      enabledByDefault: true,
      onStart: ({ host: own }) => own.provide('counter', { add: (n: number) => n + 1 }),
      commands: [
        {
          id: 'go',
          label: 'Go',
          run: async (_chat, context) => {
            const doubler = context.host.use('doubler') as { twice(n: number): Promise<number> }
            ran.push(await doubler.twice(2), context.host.use('missing') === undefined)
          },
        },
      ],
    } as Extension
    const ran: unknown[] = []
    const proxy = behind(real, ['events', 'commands'])
    await proxy.onStart!(contextOf(host))
    expect(await given!.add!(2)).toBe(3)
    await proxy.commands![0]!.run(chat, contextOf(host))
    expect(ran).toEqual([4, true])
  })

  it("streams a command's output and a spawned process's, and stops the process", async () => {
    let output: ((chunk: string) => void) | undefined
    let exit: ((code: number | null, tail: string) => void) | undefined
    let stopped = 0
    const host = fakeHost([], {
      run: async (_command: string, _args: string[], options?: { onStdout?: (chunk: string) => void }) => {
        options?.onStdout?.('a')
        options?.onStdout?.('b')
        return { code: 0, stdout: 'ab', stderr: '' }
      },
      spawn: async () => ({ onOutput: (listener: typeof output) => (output = listener), onExit: (listener: typeof exit) => (exit = listener), stop: () => stopped++ }),
    })
    const seen: unknown[] = []
    const real: Extension = {
      id: 'runner',
      name: 'Runner',
      description: '',
      enabledByDefault: true,
      commands: [
        {
          id: 'go',
          label: 'Go',
          run: async (_chat, context) => {
            const result = await context.host.run('echo', ['ab'], { onStdout: (chunk) => seen.push(chunk) })
            seen.push(result.code)
            const proc = await context.host.spawn('tail', ['-f', 'x'])
            proc.onOutput((chunk) => seen.push(`out ${chunk}`))
            proc.onExit((code) => {
              seen.push(`exit ${code}`)
            })
            proc.stop()
          },
        },
      ],
    } as Extension
    const proxy = behind(real, ['commands', 'run'])
    await proxy.commands![0]!.run(chat, contextOf(host))
    output!('line')
    exit!(0, '')
    expect(seen).toEqual(['a', 'b', 0, 'out line', 'exit 0'])
    expect(stopped).toBe(1)
  })

  it("sends setup's report as progress on the core's request", async () => {
    const reports: unknown[] = []
    const real: Extension = {
      id: 'setup',
      name: 'Setup',
      description: '',
      enabledByDefault: true,
      setup: {
        description: 'Installs a thing.',
        check: async () => ({ ready: true }),
        install: async (_run, report) => {
          report({ text: 'Half', progress: 0.5 })
          report({ text: 'Done', progress: 1 })
        },
      },
    }
    const proxy = behind(real, ['setup'])
    await proxy.setup!.install(async () => ({ code: 0, stdout: '', stderr: '' }), (update) => reports.push(update), {}, contextOf(fakeHost([])))
    expect(reports).toEqual([
      { text: 'Half', progress: 0.5 },
      { text: 'Done', progress: 1 },
    ])
  })

  it("rethrows a hook's error with its message", async () => {
    const real: Extension = {
      id: 'broken',
      name: 'Broken',
      description: '',
      enabledByDefault: true,
      statusLine: () => {
        throw new Error('No line today')
      },
    }
    const proxy = behind(real, ['commands'])
    expect(() => proxy.statusLine!(chat, contextOf(fakeHost([])))).toThrow('No line today')
  })

  it("runs against the core's real host", async () => {
    const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-rpc-')))
    cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
    const seen: unknown[] = []
    const real: Extension = {
      id: 'probe',
      name: 'Probe',
      description: '',
      enabledByDefault: true,
      onStart: ({ host }) => {
        host.storage.write('hello.txt', 'hi')
        seen.push(Array.isArray(host.chats()), host.storage.read('hello.txt'), host.now() instanceof Date, typeof host.time.ago(host.now()))
      },
    }
    const core = openCore({
      garage,
      adapters: [createFakeAdapter([{ type: 'text.completed', text: 'Done' }], 0)],
      defaultEngine: 'fake',
      machine: sandboxingMachine,
      extensions: [behind(real, ['events', 'readChats'])],
    })
    cleanups.push(() => core.close(true))
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
    await core.refreshEngines()
    await until(() => seen.length > 0, { what: 'the probe to start' })
    expect(seen).toEqual([true, 'hi', true, 'string'])
  })
})
