import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { defaultGarage, envVar, HIDDEN_ENGINES, registeredAdapters, startCore } from './main.ts'
import { realPath, sandboxed } from './machine.ts'
import { BAD_TOKEN_CLOSE_CODE, type Adapter, type CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

// A port no one is using, picked for each test: a fixed one (it was 4451) failed with "Port 4451 is in use" whenever
// two runs of the suite shared a computer. The tests still pass it in KOTHAR_PORT, to check the core uses it.
let port = 0
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer().once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })
beforeEach(async () => {
  port = await freePort()
})
const adapters: Adapter[] = [
  createFakeAdapter(),
  { ...createFakeAdapter(), id: 'broken', detect: () => Promise.reject(new Error('no binary')) },
]
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function firstMessage(origin: string, token: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${token}`, { origin })
  cleanups.push(() => socket.terminate())
  return new Promise<CoreMessage | number>((resolve) => {
    socket.on('message', (data) => resolve(JSON.parse(String(data))))
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    socket.on('close', (code) => resolve(code))
    socket.on('error', () => {})
  })
}

it('reads KOTHAR_ variables only', () => {
  expect(envVar({ KOTHAR_GARAGE: '/new' }, 'GARAGE')).toBe('/new')
  expect(envVar({ HOTROD_GARAGE: '/old' }, 'GARAGE')).toBeUndefined()
})

it('offers the fake engine only in development and tests', () => {
  const ids = (env: Record<string, string>) => registeredAdapters(env).map((a) => a.id)
  expect(ids({})).not.toContain('fake')
  expect(ids({ KOTHAR_DEV: '1' })).toContain('fake')
  expect(ids({ KOTHAR_ENGINE: 'fake' })).toContain('fake')
})

it("gives the development fake engine Kothar's MCP server, so plans and subagents can be tried", () => {
  expect(registeredAdapters({ KOTHAR_DEV: '1' }).find((a) => a.id === 'fake')?.kotharMcp).toBe(true)
})

it('every engine setup offers to install says whose AI it is and what it works with, Node.js where the command is npm, and how to update it', () => {
  const engines = registeredAdapters({}).filter((a) => a.install)
  expect(engines.map((a) => a.id)).toEqual(['claude-code', 'codex', 'opencode', 'antigravity'])
  for (const { about, needs, install, update } of engines) {
    expect(update).toBeTruthy()
    expect(about).toMatch(/account|plan|free/)
    expect(needs?.name === 'Node.js').toBe(install!.startsWith('npm '))
  }
})

it('hides pi but keeps its adapter', () => {
  expect(registeredAdapters({}).map((a) => a.id)).not.toContain('pi')
  expect(HIDDEN_ENGINES.map((a) => a.id)).toEqual(['pi'])
})

it('keeps the garage in Application Support/Kothar on macOS', () => {
  expect(defaultGarage('/Users/someone', 'darwin')).toBe('/Users/someone/Library/Application Support/Kothar')
  expect(defaultGarage('/Users/someone', 'darwin', { XDG_DATA_HOME: '/data' }, () => false)).toBe('/Users/someone/Library/Application Support/Kothar')
})

it('keeps the garage in the XDG data folder on Linux, unless one is already at the macOS path', () => {
  const none = () => false
  expect(defaultGarage('/home/me', 'linux', {}, none)).toBe('/home/me/.local/share/kothar')
  expect(defaultGarage('/home/me', 'linux', { XDG_DATA_HOME: '/srv/data' }, none)).toBe('/srv/data/kothar')
  expect(defaultGarage('/home/me', 'linux', { XDG_DATA_HOME: 'relative' }, none)).toBe('/home/me/.local/share/kothar')
  const old = (path: string) => path === '/home/me/Library/Application Support/Kothar'
  expect(defaultGarage('/home/me', 'linux', { XDG_DATA_HOME: '/srv/data' }, old)).toBe('/home/me/Library/Application Support/Kothar')
})

it('starts the core from the environment and stops it', async () => {
  const garage = tempDir()
  const env = {
    KOTHAR_ENGINE: 'fake',
    KOTHAR_GARAGE: garage,
    KOTHAR_PORT: String(port),
    KOTHAR_UI_ORIGIN: 'http://ui.test',
  }
  const kothar = await startCore({ env, adapters })
  expect(kothar.port).toBe(port)
  expect(await firstMessage('http://ui.test', kothar.token)).toMatchObject({
    type: 'snapshot',
    engines: [
      { id: 'fake', enabled: true, installed: true, signedIn: true },
      { id: 'broken', enabled: false, installed: false, signedIn: false, detail: 'no binary' },
    ],
  })
  expect(await firstMessage('http://localhost:4318', kothar.token)).toBe(403)
  expect(await firstMessage('http://ui.test', 'wrong')).toBe(BAD_TOKEN_CLOSE_CODE)

  kothar.core.handle({ type: 'chat.create', name: 'App', folders: [tempDir()] }, () => {})
  // General (id main) is there beside the space.
  expect(kothar.core.chats().map((chat) => chat.name).sort()).toEqual(['App', 'General'])

  await kothar.close()
  const again = await startCore({ env, adapters })
  // A token from an earlier run, still on disk somewhere (an older build's Session Storage), opens nothing.
  expect(await firstMessage('http://ui.test', kothar.token)).toBe(BAD_TOKEN_CLOSE_CODE)
  await again.close()
  expect(again.token).not.toBe(kothar.token)
  expect(again.token.length).toBeGreaterThanOrEqual(32)
})

it('stops where it is when its host quits while it starts, and leaves the main folder free', async () => {
  const garage = tempDir()
  const quitting = new AbortController()
  let asked = () => {}
  const asking = new Promise<void>((resolve) => (asked = resolve))
  // An engine that never answers whether it's installed.
  const silent: Adapter = { ...createFakeAdapter(), id: 'silent', detect: () => (asked(), new Promise(() => {})) }
  const env = { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }
  const starting = startCore({ env, adapters: [silent], signal: quitting.signal })
  await asking
  quitting.abort()
  await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
  expect(readdirSync(garage).filter((name) => /kothar\.lock|cli\.json/.test(name))).toEqual([])
  const again = await startCore({ env, adapters })
  await again.close()
})

it('waits for the PATH its host asks the shell for before it runs any engine', async () => {
  let found = () => {}
  const path = new Promise<void>((resolve) => (found = resolve))
  let asked = false
  const engine: Adapter = { ...createFakeAdapter(), detect: async () => ((asked = true), { installed: true, signedIn: true }) }
  const garage = tempDir()
  const starting = startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters: [engine], path })
  await until(() => existsSync(join(garage, 'kothar.lock')))
  // Far more turns than a start with nothing to wait for takes.
  for (let turn = 0; turn < 500; turn++) await new Promise((resolve) => setImmediate(resolve))
  expect(asked).toBe(false)
  found()
  await (await starting).close()
  expect(asked).toBe(true)
})

it('stops while its host still waits for the PATH, and leaves the main folder free', async () => {
  const garage = tempDir()
  const quitting = new AbortController()
  // As the desktop app's: a quit ends the shell it asks, which settles it.
  const path = new Promise<void>((resolve) => quitting.signal.addEventListener('abort', () => resolve()))
  const starting = startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters, path, signal: quitting.signal })
  await until(() => existsSync(join(garage, 'kothar.lock')))
  quitting.abort()
  await expect(starting).rejects.toMatchObject({ name: 'AbortError' })
  expect(existsSync(join(garage, 'kothar.lock'))).toBe(false)
})

it('is up on the engines it knows from the last start, before they answer again, and closes meanwhile', async () => {
  const garage = tempDir()
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port), KOTHAR_UI_ORIGIN: 'http://ui.test' }
  await (await startCore({ env, adapters: [createFakeAdapter()] })).close()
  let answer = () => {}
  let asks = 0
  const slow: Adapter = { ...createFakeAdapter(), detect: () => (asks++, new Promise((resolve) => (answer = () => resolve({ installed: false, signedIn: false })))) }
  const again = await startCore({ env, adapters: [slow] })
  expect(await firstMessage('http://ui.test', again.token)).toMatchObject({ type: 'snapshot', engines: [{ id: 'fake', installed: true, signedIn: true }] })
  answer()
  await again.resumed
  expect(again.core.engines()).toMatchObject([{ id: 'fake', installed: false }])
  await again.close()
  // Not installed any more, and on: the next start waits for it.
  let up = false
  const third = startCore({ env, adapters: [slow] }).then((kothar) => ((up = true), kothar))
  await until(() => asks === 2)
  await new Promise((resolve) => setImmediate(resolve))
  expect(up).toBe(false)
  answer()
  await (await third).close()
})

it('leaves the main folder free when its port is taken', async () => {
  const garage = tempDir()
  const other = createServer()
  await new Promise<void>((resolve) => other.listen(port, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => other.close(() => resolve())))
  await expect(startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters })).rejects.toThrow(`Port ${port} is in use`)
  expect(existsSync(join(garage, 'kothar.lock'))).toBe(false)
})

it('turns no engine on without KOTHAR_ENGINE', async () => {
  const kothar = await startCore({ env: { KOTHAR_GARAGE: tempDir(), KOTHAR_PORT: String(port) }, adapters })
  cleanups.push(() => kothar.close())
  expect(kothar.core.engines().map((e) => e.enabled)).toEqual([false, false])
})

it('starts a new install on Allow within space, and leaves an existing garage as it was', async () => {
  const garage = tempDir()
  const kothar = await startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters })
  cleanups.push(() => kothar.close())
  const saved = JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  expect(saved.defaultProfile).toBe('allow-within-space')
  expect(kothar.core.workFolder().defaultProfile).toBe('allow-within-space')
  expect(saved).toMatchObject({ autoReadInSpace: true, autoRunCommands: true, autoRead: false, autoNetworkCommands: false, allowAll: false })
  // General starts on it too.
  expect(kothar.core.chats()).toMatchObject([{ id: 'main', profile: 'allow-within-space', autoRunCommands: true }])
  await kothar.close()

  const old = tempDir()
  writeFileSync(join(old, 'settings.json'), JSON.stringify({ engines: {}, autoRunCommands: true }))
  const again = await startCore({ env: { KOTHAR_GARAGE: old, KOTHAR_PORT: String(port) }, adapters })
  cleanups.push(() => again.close())
  const kept = JSON.parse(readFileSync(join(old, 'settings.json'), 'utf8'))
  expect(kept.defaultProfile).toBeUndefined()
  expect(kept.autoRunCommands).toBe(true)
})

it('finishes a Marketplace update cut off by a quit before it reads what is installed', async () => {
  const garage = tempDir()
  const aside = join(garage, 'community', 'hello-ext.0123abcd.old')
  mkdirSync(aside, { recursive: true })
  mkdirSync(join(garage, 'community', 'hello-ext.0123abcd.tmp'))
  writeFileSync(join(aside, 'manifest.json'), JSON.stringify({ id: 'hello-ext', name: 'Hello', version: '1.0.0', author: 'a', description: 'd', api: 1, uses: [] }))
  writeFileSync(join(aside, 'main.mjs'), "export default { id: 'hello-ext' }")
  writeFileSync(join(aside, 'installed.json'), JSON.stringify({ source: 'local', path: '/x', version: '1.0.0', installedAt: '2026-12-01T00:00:00.000Z', sha256: {} }))
  const kothar = await startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters })
  cleanups.push(() => kothar.close())
  expect(kothar.core.installed().map((item) => `${item.id}@${item.version}`)).toEqual(['hello-ext@1.0.0'])
  expect(readdirSync(join(garage, 'community')).filter((name) => name.startsWith('hello-ext'))).toEqual(['hello-ext'])
})

it('takes its token from KOTHAR_TOKEN and hands the UI a link that carries it', async () => {
  const env = { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: tempDir(), KOTHAR_PORT: String(port), KOTHAR_TOKEN: 'dev-token' }
  const kothar = await startCore({ env, adapters })
  cleanups.push(() => kothar.close())
  expect(kothar.token).toBe('dev-token')
  expect(kothar.openUrl).toBe('http://localhost:4318/#token=dev-token')
  expect(await firstMessage('http://localhost:4318', 'dev-token')).toMatchObject({ type: 'snapshot' })
})

it('accepts only its own origin when it serves the UI', async () => {
  const kothar = await startCore({
    env: { KOTHAR_ENGINE: 'fake', KOTHAR_GARAGE: tempDir(), KOTHAR_PORT: String(port) },
    uiDir: tempDir(),
    adapters,
  })
  cleanups.push(() => kothar.close())
  expect(kothar.uiUrl).toBe(`http://127.0.0.1:${port}`)
  expect(kothar.openUrl).toBe(`http://127.0.0.1:${port}/#token=${kothar.token}`)
  expect(await firstMessage(kothar.uiUrl, kothar.token)).toMatchObject({ type: 'snapshot' })
  expect(await firstMessage('http://localhost:4318', kothar.token)).toBe(403)
})

it('rejects an unknown engine', async () => {
  await expect(startCore({ env: { KOTHAR_ENGINE: 'nope', KOTHAR_GARAGE: tempDir() } })).rejects.toThrow(
    /Unknown engine "nope"/,
  )
})

async function runCore(engine: string, signalOptions = '{}') {
  const garage = tempDir()
  const script = `
    import { closeOnSignals } from ${JSON.stringify(new URL('./core-process.ts', import.meta.url).href)}
    import { startCore } from ${JSON.stringify(new URL('./main.ts', import.meta.url).href)}
    const engine = {
      id: 'node',
      detect: async () => ({ installed: true, signedIn: true }),
      start(machine, { cwd }, emit) {
        const proc = machine.spawn(process.execPath, ['-e', ${JSON.stringify(engine)}], { cwd })
        proc.onStdout((chunk) => {
          console.log(chunk.trim())
          if (chunk.includes('turn ended')) emit({ type: 'turn.completed', error: 'Interrupted' })
        })
        return { prompt() {}, interrupt: () => proc.write('interrupt\\n'), respond() {}, close: () => proc.kill() }
      },
    }
    const env = {
      KOTHAR_ENGINE: 'node',
      KOTHAR_GARAGE: ${JSON.stringify(garage)},
      KOTHAR_WORK: ${JSON.stringify(join(garage, 'work'))},
      KOTHAR_PORT: '0',
    }
    // A chat an extension owns: it runs in the scratch folder, work/scratch.
    const owner = { id: 'owner', name: 'Owner', description: '', enabledByDefault: true, chats: [{ id: 'main', name: 'Main', instructions: '' }] }
    const kothar = await startCore({ env, adapters: [engine], extensions: [owner] })
    closeOnSignals(kothar.close, ${signalOptions})
    kothar.core.handle({ type: 'chat.setPermission', chatId: 'main', name: 'editAnywhere', enabled: true }, () => {})
    kothar.core.handle({ type: 'chat.send', chatId: 'main', text: 'hi' }, () => {})`
  const core = spawn(process.execPath, ['--input-type=module', '-e', script], { stdio: ['ignore', 'pipe', 'inherit'] })
  // A core that's still running when the test ends (it failed or ran out of time) is SIGKILLed, which skips the machine's
  // own exit handler, and its engines run in process groups of their own: kill those groups first, by the pids ps
  // lists as the core's children, or they outlive the run on the test computer.
  cleanups.push(() => {
    if (core.exitCode === null && core.signalCode === null) for (const child of childrenOf(core.pid!)) killGroup(child)
    core.kill('SIGKILL')
  })
  const exited = new Promise<number | null>((resolve) => core.on('exit', resolve))
  const lines: string[] = []
  const waiters: { match: RegExp; resolve: (line: string) => void }[] = []
  let buffered = ''
  core.stdout.setEncoding('utf8').on('data', (chunk: string) => {
    const parts = (buffered + chunk).split('\n')
    buffered = parts.pop() ?? ''
    for (const line of parts) {
      lines.push(line)
      for (const waiter of waiters.filter((w) => w.match.test(line))) waiter.resolve(line)
    }
  })
  const nextLine = (match: RegExp) =>
    new Promise<string>((resolve) => {
      const seen = lines.find((line) => match.test(line))
      if (seen) resolve(seen)
      else waiters.push({ match, resolve })
    })
  const enginePid = Number(await nextLine(/^\d+$/))
  cleanups.push(() => void (alive(enginePid) && process.kill(enginePid, 'SIGKILL')))
  return { core, exited, enginePid, garage, lines, nextLine }
}

const childrenOf = (pid: number) =>
  spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' })
    .stdout.split('\n')
    .map((line) => line.trim().split(/\s+/).map(Number))
    .filter(([, ppid]) => ppid === pid)
    .map(([child]) => child!)

const killGroup = (pid: number) => {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    try {
      process.kill(pid, 'SIGKILL')
    } catch {}
  }
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

const onInterrupt = (reaction: string) =>
  `process.stdin.on('data', () => { console.log('engine got interrupt'); ${reaction} })`

it('asks engines to stop, then waits for them to shut down before exiting on a signal', async () => {
  const marker = 'stopped-cleanly'
  const engine = `console.log(process.pid); setInterval(() => {}, 1000)
    ${onInterrupt(`console.log('turn ended')`)}
    process.on('SIGTERM', () => {
      console.log('engine got SIGTERM')
      setTimeout(() => { require('node:fs').writeFileSync('${marker}', ''); process.exit(0) }, 200)
    })`
  const { core, exited, enginePid, garage, lines, nextLine } = await runCore(engine)
  core.kill('SIGTERM')
  await nextLine(/Ctrl\+C again/)
  await nextLine(/engine got SIGTERM/)
  expect(lines).toContain('engine got interrupt')
  expect(lines.indexOf('engine got interrupt')).toBeLessThan(lines.indexOf('engine got SIGTERM'))
  expect(core.exitCode).toBeNull()
  expect(await exited).toBe(0)
  expect(existsSync(join(realpathSync(garage), 'work', 'scratch', marker))).toBe(true)
  expect(alive(enginePid)).toBe(false)
})

it('stops waiting for the turn on a second signal: SIGTERM, then exit', async () => {
  const engine = `console.log(process.pid); setInterval(() => {}, 1000)
    ${onInterrupt('')}
    process.on('SIGTERM', () => { console.log('engine got SIGTERM'); process.exit(0) })`
  const { core, exited, enginePid, lines, nextLine } = await runCore(engine)
  core.kill('SIGTERM')
  await nextLine(/engine got interrupt/)
  expect(lines).not.toContain('engine got SIGTERM')
  core.kill('SIGTERM')
  await nextLine(/force quitting/i)
  await nextLine(/engine got SIGTERM/)
  expect(await exited).not.toBe(0)
  expect(alive(enginePid)).toBe(false)
})

it('exits at once on a third signal and still kills engines that ignore SIGTERM', async () => {
  const engine = `console.log(process.pid); setInterval(() => {}, 1000)
    ${onInterrupt('')}
    process.on('SIGTERM', () => console.log('engine ignores SIGTERM'))`
  const { core, exited, enginePid, nextLine } = await runCore(engine)
  core.kill('SIGTERM')
  await nextLine(/engine got interrupt/)
  core.kill('SIGTERM')
  await nextLine(/engine ignores SIGTERM/)
  expect(core.exitCode).toBeNull()
  core.kill('SIGTERM')
  expect(await exited).not.toBe(0)
  await waitFor(() => !alive(enginePid))
})

it('on a single SIGTERM with a wait set (a Linux service), stops a turn that will not end after the wait', async () => {
  const engine = `console.log(process.pid); setInterval(() => {}, 1000)
    ${onInterrupt('')}
    process.on('SIGTERM', () => { console.log('engine got SIGTERM'); process.exit(0) })`
  const { core, exited, enginePid, lines, nextLine } = await runCore(engine, '{ termWaitMs: 300 }')
  core.kill('SIGTERM')
  await nextLine(/engine got interrupt/)
  await nextLine(/still running after/i)
  await nextLine(/engine got SIGTERM/)
  expect(await exited).not.toBe(0)
  expect(lines.filter((line) => /Ctrl\+C again/.test(line))).toHaveLength(2)
  expect(alive(enginePid)).toBe(false)
})

// Returns as soon as the check passes; a busy computer can take seconds to deliver a signal or reap a process.
const waitFor = (check: () => boolean, timeoutMs = 20_000) => until(check, { timeoutMs, everyMs: 20 })

it("keeps the private folder (the CLI's token, the freeze log), sessions' keys, the host's secrets and Browser's folder (its pairing code) from every sandbox while it runs", async () => {
  const garage = tempDir()
  const secret = tempDir()
  const kothar = await startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters, secrets: [secret] })
  const params = () => sandboxed('/bin/echo', ['hi'], { writable: [] }, 'darwin').args.filter((arg) => /^H\d+=/.test(arg))
  const kept = [join(garage, 'private'), join(garage, 'session-keys'), secret, join(garage, 'extensions', 'browser')].map(realPath)
  expect(params().map((param) => param.replace(/^H\d+=/, '')).sort()).toEqual(kept.sort())
  // The token is only in there: the file commands look for is a link to it.
  expect(realpathSync(join(garage, 'cli.json'))).toBe(realPath(join(garage, 'private', 'cli.json')))
  await kothar.close()
  expect(params()).toEqual([])
})

it('takes over a main folder Kothar 0.6.0 used, and the same again after going back to it', async () => {
  const garage = tempDir()
  // What a 0.6.0 core that crashed leaves: its CLI file as a plain file, a session's key, and its freeze log.
  const usedBy060 = (entry: string) => {
    rmSync(join(garage, 'cli.json'), { force: true })
    writeFileSync(join(garage, 'cli.json'), JSON.stringify({ port: 1, token: 'old', pid: 1 }))
    rmSync(join(garage, 'session-keys'), { recursive: true, force: true })
    mkdirSync(join(garage, 'session-keys', 'dead'), { recursive: true })
    writeFileSync(join(garage, 'freezes.log'), entry)
  }
  for (const [entry, log] of [['first\n', 'first\n'], ['second\n', 'first\nsecond\n']] as const) {
    usedBy060(entry)
    const kothar = await startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters })
    // As the 0.6.0 command reads it: <main folder>/cli.json.
    expect(JSON.parse(readFileSync(join(garage, 'cli.json'), 'utf8'))).toMatchObject({ port: kothar.port, pid: process.pid })
    expect(readdirSync(join(garage, 'session-keys'))).toEqual([])
    expect(readFileSync(join(garage, 'private', 'freezes.log'), 'utf8')).toBe(log)
    expect(existsSync(join(garage, 'freezes.log'))).toBe(false)
    await kothar.close()
    expect(readdirSync(garage).filter((name) => name.startsWith('cli.json'))).toEqual([])
    expect(readdirSync(join(garage, 'private'))).toEqual(['freezes.log'])
  }
})

it("keeps what an extension names in its own folder from every sandbox while it runs, on or off (Extension.keepFromAgents)", async () => {
  const garage = tempDir()
  const keeper = { id: 'keeper', name: 'Keeper', description: '', enabledByDefault: false, keepFromAgents: ['pairing.msg', '../other'] }
  const kothar = await startCore({ env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: String(port) }, adapters, extensions: [keeper] })
  const kept = () => sandboxed('/bin/echo', ['hi'], { writable: [] }, 'darwin').args.filter((arg) => /^H\d+=/.test(arg)).map((arg) => arg.replace(/^H\d+=/, ''))
  expect(kept()).toContain(realPath(join(garage, 'extensions', 'keeper', 'pairing.msg')))
  expect(kept().some((path) => path.endsWith('/other'))).toBe(false)
  await kothar.close()
  expect(kept()).toEqual([])
})
