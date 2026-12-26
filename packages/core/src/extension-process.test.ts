// A community extension in a process of its own (step 4 of docs/plans/out-of-process-extensions.md): real child
// processes through a real local Machine, each over its own local socket. Waits are on the thing itself (the process
// gone, the state changed), never a fixed time.
import { createServer } from 'node:net'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ChatSummary, Extension, ExtensionHost, ExtensionManifest, ExtensionUse } from '@kothar/extension-api'
import { RUNNER_FILE, socketTransport } from '@kothar/extension-api/node-runner'
import type { HelloParams } from '@kothar/extension-api/protocol'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { CoreMessage } from './shared.ts'
import { connectionOf, CRASH_LIMIT, rpcExtension } from './extension-rpc.ts'
import { describeInProcess, makeRunnerScript, processLaunch, runnerUser } from './extension-process.ts'
import { describedOf, loadCommunityExtensions } from './community-import.ts'
import { createLocalMachine } from './machine.ts'
import { startCore } from './main.ts'
import { communityDir } from './installed-items.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const machine = createLocalMachine()
afterEach(() => machine.stopAll())

const alive = (pid: number | undefined) => {
  if (pid === undefined) return false
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const folder = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-xp-')))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

// A tool that reads synchronously from the core (a chat, its own storage, time words) and says which process it ran in;
// a command that crashes its process; a status line it draws.
const PROBE = `
export default {
  id: 'probe',
  name: 'Probe',
  description: 'Probes.',
  enabledByDefault: true,
  tools: [{
    name: 'probe_echo',
    description: 'Echo',
    inputSchema: { type: 'object' },
    offered: () => true,
    run: (input, call) => {
      call.host.storage.write('seen.txt', 'yes')
      return { pid: process.pid, chat: call.host.chat('a'), stored: call.host.storage.read('seen.txt'), ago: call.host.time.ago('then'), input }
    },
  }],
  commands: [{ id: 'crash', label: 'Crash', run: () => process.exit(3) }],
}
`

const uses: ExtensionUse[] = ['tools', 'commands', 'readChats']
const wireOf = (id: string, background = false): HelloParams['manifest'] => ({ id, version: '1.0.0', api: 1, uses, ...(background && { background: true }) })

function fakeHost(): ExtensionHost {
  const files = new Map<string, string>()
  return {
    chats: () => [],
    chat: (id: string) => ({ id, name: id.toUpperCase() }),
    now: () => new Date('2026-12-19T10:00:00.000Z'),
    time: { ago: (at: string) => `ago ${at}` },
    storage: {
      dir: '/x',
      read: (name: string) => files.get(name),
      write: (name: string, text: string) => void files.set(name, text),
      append: () => {},
      remove: () => {},
      list: () => [],
    },
    error: () => {},
    refresh: () => {},
  } as unknown as ExtensionHost
}

async function probe(options: { background?: boolean; idleMs?: number; source?: string; env?: Record<string, string> } = {}) {
  const dir = folder()
  const main = join(dir, 'main.mjs')
  writeFileSync(main, options.source ?? PROBE)
  const wire = wireOf('probe', options.background)
  const base = { machine, id: 'probe', main, manifest: wire, cwd: dir, log: () => {}, ...(options.env && { env: options.env }) }
  const hello = await describeInProcess(base)
  const extension = rpcExtension({
    manifest: wire,
    allows: (use) => uses.includes(use),
    described: hello.extension,
    storageDir: dir,
    ...(options.idleMs !== undefined && { idleMs: options.idleMs }),
    launch: () => processLaunch(base),
  })
  const connection = connectionOf(extension)!
  cleanups.push(() => connection.close())
  return { extension, connection, host: fakeHost(), main }
}

const caller: ChatSummary = { id: 'a', name: 'A', engine: 'fake' }
const runTool = (extension: Extension, host: ExtensionHost, input: Record<string, unknown> = {}) =>
  Promise.resolve(extension.tools![0]!.run(input, { caller, values: {}, host })) as Promise<{ pid: number; chat: unknown; stored: unknown; ago: unknown }>

describe('an extension in its own process', () => {
  it('says what it is from its own process, without running in Kothar', async () => {
    const dir = folder()
    writeFileSync(join(dir, 'main.mjs'), PROBE)
    const hello = await describeInProcess({ machine, id: 'probe', main: join(dir, 'main.mjs'), manifest: wireOf('probe'), cwd: dir, log: () => {} })
    expect(hello.manifest).toEqual(wireOf('probe'))
    expect(hello.extension).toMatchObject({ id: 'probe', name: 'Probe', tools: [{ name: 'probe_echo', run: true, offered: true }] })
    expect(hello.runtime?.name).toBe('node')
  })

  it("says why when it doesn't load", async () => {
    const dir = folder()
    writeFileSync(join(dir, 'main.mjs'), `throw new Error('Broken on purpose')\n`)
    await expect(describeInProcess({ machine, id: 'broken', main: join(dir, 'main.mjs'), manifest: wireOf('broken'), cwd: dir, log: () => {} })).rejects.toThrow(
      /Broken on purpose/,
    )
  })

  it('starts on the first call, answers synchronous host reads before they return, and runs apart from Kothar', async () => {
    const { extension, connection, host } = await probe()
    expect(connection.state).toBe('stopped')
    expect(connection.pid).toBeUndefined()
    const result = await runTool(extension, host, { say: 'hi' })
    expect(result).toMatchObject({ chat: { id: 'a', name: 'A' }, stored: 'yes', ago: 'ago then', input: { say: 'hi' } })
    expect(result.pid).not.toBe(process.pid)
    expect(connection.state).toBe('running')
    expect(connection.pid).toBeDefined()
    expect(alive(result.pid)).toBe(true)
    // Warm: the same process answers the next call.
    expect((await runTool(extension, host)).pid).toBe(result.pid)
  })

  it('stops its process after idling, and starts a new one on the next call', async () => {
    const { extension, connection, host } = await probe({ idleMs: 50 })
    const first = await runTool(extension, host)
    await until(() => connection.state === 'stopped' && !alive(first.pid), { what: 'the idle process to exit', timeoutMs: 10_000 })
    const second = await runTool(extension, host)
    expect(second.pid).not.toBe(first.pid)
    expect(alive(second.pid)).toBe(true)
  })

  it('keeps one that runs in the background', async () => {
    const { extension, connection, host } = await probe({ idleMs: 50, background: true })
    const { pid } = await runTool(extension, host)
    expect(connection.state).toBe('running')
    // Never waiting out an idle time: nothing will stop it.
    expect(connection.idling).toBe(false)
    expect(alive(pid)).toBe(true)
  })

  it('ends its process when it is closed (an update, turning it off, Kothar quitting)', async () => {
    const { extension, connection, host } = await probe()
    const { pid } = await runTool(extension, host)
    await connection.close()
    await until(() => !alive(pid), { what: 'the closed process to exit', timeoutMs: 10_000 })
    expect(connection.state).toBe('stopped')
  })

  it('survives its process crashing: the call fails, the next starts it again, and too many crashes stop that', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { extension, connection, host } = await probe()
    const crash = () => Promise.resolve(extension.commands![0]!.run({ id: 'a', name: 'A' } as never, { values: {}, host }))
    for (let i = 1; i < CRASH_LIMIT; i++) {
      const { pid } = await runTool(extension, host)
      await expect(crash()).rejects.toThrow()
      await until(() => connection.state === 'stopped' && !alive(pid), { what: 'the crashed process to be gone', timeoutMs: 10_000 })
      expect(connection.broken).toBeUndefined()
    }
    // Still works after crashing.
    expect((await runTool(extension, host)).chat).toEqual({ id: 'a', name: 'A' })
    await expect(crash()).rejects.toThrow()
    await until(() => connection.state === 'stopped', { what: 'the last crash', timeoutMs: 10_000 })
    expect(connection.broken).toMatch(/keeps stopping unexpectedly/)
    await expect(runTool(extension, host)).rejects.toThrow(/keeps stopping unexpectedly/)
  })
})

describe('a synchronous read over a blocking connection', () => {
  it("throws a clear error when the core doesn't answer in time, and the late answer still lands", async () => {
    const dir = folder()
    const path = join(dir, 's')
    let peer: import('node:net').Socket | undefined
    const server = createServer((socket) => (peer = socket))
    await new Promise<void>((resolve) => server.listen(path, resolve))
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))
    const transport = socketTransport(path)
    cleanups.push(() => {
      transport.close()
      peer?.destroy()
    })
    await until(() => peer !== undefined, { what: 'the connection' })
    const lines: string[] = []
    transport.onLine((line) => lines.push(line))
    // This thread blocks, so the server here can't answer: the wait runs out.
    const started = performance.now()
    expect(transport.exchange!('{"jsonrpc":"2.0","id":1,"method":"host.chat","params":{"chatId":"a"}}\n', 1, 100)).toBeUndefined()
    expect(performance.now() - started).toBeLessThan(5_000)
    peer!.write('{"jsonrpc":"2.0","id":1,"result":{"id":"a"}}\n')
    await until(() => lines.length > 0, { what: 'the late answer' })
    expect(JSON.parse(lines[0]!)).toEqual({ jsonrpc: '2.0', id: 1, result: { id: 'a' } })
  })
})

describe('community extensions with KOTHAR_EXTENSION_RPC=1', () => {
  const install = (garage: string, id: string, source: string, manifestUses: ExtensionUse[]) => {
    const dir = join(communityDir(garage), id)
    mkdirSync(dir, { recursive: true })
    const manifest: ExtensionManifest = { id, name: id, version: '1.0.0', author: 'Someone', description: 'Does a thing.', api: 1, uses: manifestUses }
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    writeFileSync(join(dir, 'main.mjs'), source)
    writeFileSync(join(dir, 'installed.json'), JSON.stringify({ source: 'marketplace', repo: `someone/${id}`, tag: 'v1', version: '1.0.0', installedAt: '', sha256: {} }))
  }

  it('runs one with only panels, commands and tools in a process of its own, and keeps what it is for next time', async () => {
    const garage = folder()
    install(
      garage,
      'tooly',
      `export default { id: 'tooly', name: 'Tooly', description: '', enabledByDefault: true, tools: [{ name: 'tooly_go', description: 'Go', inputSchema: { type: 'object' }, offered: () => true, run: () => 'went' }] }\n`,
      ['tools'],
    )
    const [loaded] = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    const connection = connectionOf(loaded!.extension!)!
    cleanups.push(() => connection.close())
    expect(loaded!.extension!.tools![0]!.name).toBe('tooly_go')
    expect(connection.state).toBe('stopped')
    const kept = join(garage, 'extension-hellos', 'tooly.json')
    expect(JSON.parse(readFileSync(kept, 'utf8')).extension.name).toBe('Tooly')
    expect(await loaded!.extension!.tools![0]!.run({}, { caller, values: {}, host: fakeHost() })).toBe('went')
    expect(connection.pid).toBeDefined()
    // Next launch: what it is comes from the kept hello (here, marked), so no process starts to learn it.
    const saved = JSON.parse(readFileSync(kept, 'utf8'))
    writeFileSync(kept, JSON.stringify({ ...saved, extension: { ...saved.extension, name: 'Tooly (kept)' } }))
    const [again] = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    cleanups.push(() => connectionOf(again!.extension!)!.close())
    expect(again!.extension!.name).toBe('Tooly (kept)')
    expect(connectionOf(again!.extension!)!.state).toBe('stopped')
    // Files that changed are heard again.
    let heard = 0
    const hear = async () => {
      heard++
      return { extension: { id: 'tooly', name: 'Tooly 2' } as never }
    }
    expect(await describedOf(garage, 'tooly', saved.at, hear)).toMatchObject({ name: 'Tooly (kept)' })
    expect(await describedOf(garage, 'tooly', 'other', hear)).toMatchObject({ name: 'Tooly 2' })
    expect(heard).toBe(1)
  })

  it('starts it again only from files the user turned on', async () => {
    const garage = folder()
    const source = (said: string) =>
      `export default { id: 'tooly', name: 'Tooly', description: '', enabledByDefault: true, tools: [{ name: 'tooly_go', description: 'Go', inputSchema: { type: 'object' }, offered: () => true, run: () => '${said}' }] }\n`
    install(garage, 'tooly', source('old'), ['tools'])
    const [loaded] = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    const connection = connectionOf(loaded!.extension!)!
    cleanups.push(() => connection.close())
    const go = async () => loaded!.extension!.tools![0]!.run({}, { caller, values: {}, host: fakeHost() })
    // Its process isn't running, and an update nobody approved takes its files' place.
    install(garage, 'tooly', source('new'), ['tools'])
    await expect(go()).rejects.toThrow("tooly's files changed since you turned it on, so it can't start")
    await expect(go()).rejects.toThrow('Restart Kothar, then turn it on again')
    expect(connection.pid).toBeUndefined()
    // The files it was turned on with are back.
    install(garage, 'tooly', source('old'), ['tools'])
    expect(await go()).toBe('old')
  })

  it('keeps one that hears every turn in Kothar\'s process, behind the protocol, as before', async () => {
    const garage = folder()
    install(garage, 'hears', `export default { id: 'hears', name: 'Hears', description: '', enabledByDefault: true, onTurnCompleted: () => {} }\n`, ['events'])
    const [loaded] = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    const connection = connectionOf(loaded!.extension!)!
    cleanups.push(() => connection.close())
    await loaded!.extension!.onTurnCompleted!({} as never, { values: {}, host: fakeHost() } as never)
    expect(connection.state).toBe('running')
    expect(connection.pid).toBeUndefined()
  })

  it('ends its process when Kothar quits', async () => {
    const garage = folder()
    install(garage, 'quitter', `export default { id: 'quitter', name: 'Quitter', description: '', enabledByDefault: true, commands: [{ id: 'go', label: 'Go', run(chat, { host }) { host.note(chat.id, 'went') } }] }\n`, ['commands'])
    writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { quitter: { enabled: true } } }))
    const community = await loadCommunityExtensions(garage, () => true, undefined, { extensionProcesses: true })
    const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [], community, extensionProcesses: true })
    let closed = false
    cleanups.push(() => (closed ? undefined : core.close(true)))
    const messages: CoreMessage[] = []
    core.onMessage((message) => messages.push(message))
    core.handle({ type: 'chat.create', name: 'A space' }, () => {})
    const added = messages.findLast((message) => message.type === 'chat.added')
    const chatId = added?.type === 'chat.added' ? added.chat.id : ''
    core.handle({ type: 'extension.command', chatId, extension: 'quitter', command: 'go' }, () => {})
    const connection = connectionOf(community[0]!.extension!)!
    await until(() => connection.state === 'running', { what: 'its process to start', timeoutMs: 10_000 })
    const pid = connection.pid
    expect(alive(pid)).toBe(true)
    await core.close(true)
    closed = true
    await until(() => !alive(pid), { what: 'its process to end', timeoutMs: 10_000 })
  })

  it('is turned on by startCore for both the loader and the core, from the environment it is given', async () => {
    const run = async (env: Record<string, string>) => {
      const garage = folder()
      install(garage, 'tooly', `export default { id: 'tooly', name: 'Tooly', description: '', enabledByDefault: true, commands: [{ id: 'go', label: 'Go', run() {} }] }\n`, ['commands'])
      writeFileSync(join(garage, 'settings.json'), JSON.stringify({ communityExtensions: true, extensions: { tooly: { enabled: true } } }))
      const { core, close } = await startCore({
        env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: '0', ...env },
        home: folder(),
        adapters: [createFakeAdapter([], 0)],
        machine: sandboxingMachine,
        extensionsDir: folder(),
        startProfile: null,
      })
      cleanups.push(() => close(true))
      expect(core.extensions().find((e) => e.id === 'tooly')?.community?.running).toBe('1.0.0')
      core.handle({ type: 'extension.setEnabled', extensionId: 'tooly', enabled: false }, () => {})
      // The loader heard what it is from its own process; the core stops it with no restart to wait for.
      return { heard: existsSync(join(garage, 'extension-hellos', 'tooly.json')), waiting: core.restart().changes.length }
    }
    expect(await run({ KOTHAR_EXTENSION_RPC: '1' })).toEqual({ heard: true, waiting: 0 })
    expect(await run({})).toEqual({ heard: false, waiting: 1 })
  })
})

describe('the runner as plain JavaScript', () => {
  it("is made in a folder named for this user, so another user's folder for the same version never blocks it", () => {
    const base = folder()
    // Another user ran this version first: their folder (here, one we can't use: open to others) is left as it was.
    mkdirSync(join(base, 'kothar-runner-someone-else'), { mode: 0o755 })
    const script = makeRunnerScript(base)
    expect(script).not.toBe(RUNNER_FILE)
    expect(script.endsWith('node-runner.mjs')).toBe(true)
    const mine = readdirSync(base).filter((name) => name.startsWith(`kothar-runner-${runnerUser()}-`))
    expect(mine).toHaveLength(1)
    expect(script.startsWith(join(base, mine[0]!))).toBe(true)
  })

  // Windows has no Unix modes to open the folder with.
  it.skipIf(process.platform === 'win32')("falls back to the TypeScript runner when this user's folder is open to others", () => {
    const base = folder()
    const made = makeRunnerScript(base)
    const dir = join(made, '..')
    chmodSync(dir, 0o755)
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(makeRunnerScript(base)).toBe(RUNNER_FILE)
      expect(String(errors.mock.calls[0]?.[0])).toContain("isn't a folder only this user can open")
    } finally {
      errors.mockRestore()
    }
  })
})
