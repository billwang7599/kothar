import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { readCliAccess } from './cli-access.ts'
import { runsAsService, startLines, TERM_WAIT_MS, termWaitFor } from './core-process.ts'
import { startCore } from './main.ts'
import type { AccessReply, Machine } from './shared.ts'
import { publishedPorts, savePublishedPorts } from './tailscale.ts'

// The front door (remote-access.ts) as startCore wires it: shut on a desktop with nothing paired, open on a server.

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-access-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

type StartOptions = { server?: boolean; uiDir?: string; garage?: string; env?: Record<string, string>; tailscale?: Pick<Machine, 'run'> }
async function start(options: StartOptions = {}) {
  const garage = options.garage ?? tempDir()
  const kothar = await startCore({
    env: { KOTHAR_GARAGE: garage, KOTHAR_PORT: '0', ...options.env },
    adapters: [createFakeAdapter()],
    extensions: [],
    startProfile: null,
    version: '9.9.9',
    ...(options.server !== undefined && { server: options.server }),
    ...(options.uiDir && { uiDir: options.uiDir }),
    ...(options.tailscale && { tailscale: options.tailscale }),
  })
  cleanups.push(() => kothar.close())
  return { garage, kothar }
}

// The first frame a socket gets, or its close code / HTTP status.
function firstFrame(port: number, token: string, origin?: string) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/?token=${encodeURIComponent(token)}`, origin ? { origin } : {})
  cleanups.push(() => socket.terminate())
  return new Promise<{ type: string } | number>((resolve) => {
    socket.on('message', (data) => resolve(JSON.parse(String(data))))
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    socket.on('close', (code) => resolve(code))
    socket.on('error', () => {})
  })
}

// Asks the core one access.* question as the CLI does: cli.json's token, no Origin.
async function askAsCli(garage: string, request: object): Promise<AccessReply> {
  const cli = readCliAccess(garage)!
  const socket = new WebSocket(`ws://127.0.0.1:${cli.port}/?token=${encodeURIComponent(cli.token)}`)
  cleanups.push(() => socket.terminate())
  return new Promise((resolve, reject) => {
    socket.on('message', (data) => {
      const message = JSON.parse(String(data))
      if (message.type === 'snapshot') socket.send(JSON.stringify(request))
      else if (String(message.type).startsWith('access.')) resolve(message)
    })
    socket.on('close', (code) => reject(new Error(`closed ${code}`)))
  })
}

it('keeps the front door shut on a desktop with nothing paired: no routes, no device origin, no file', async () => {
  const uiDir = tempDir()
  writeFileSync(join(uiDir, 'index.html'), '<p>ui</p>')
  const { garage, kothar } = await start({ uiDir })
  expect(kothar.access).toBeUndefined()
  // Both new routes fall through to the UI, as any unknown path did before.
  const known = await fetch(`http://127.0.0.1:${kothar.port}/.well-known/kothar`)
  expect(await known.text()).toBe('<p>ui</p>')
  const pair = await fetch(`http://127.0.0.1:${kothar.port}/pair`, { method: 'POST', body: '{}' })
  expect(await pair.text()).toBe('<p>ui</p>')
  // The window gets its snapshot first, with no hello frame.
  expect(await firstFrame(kothar.port, kothar.token, kothar.uiUrl)).toMatchObject({ type: 'snapshot' })
  expect(existsSync(join(garage, 'devices.json'))).toBe(false)
})

it('lets nothing in from another computer on a desktop with nothing paired, and Phone access off runs no tailscale', async () => {
  const t = oldEntryTailscale()
  const { garage, kothar } = await start({ tailscale: t.machine })
  const tailnet = 'https://box.example.ts.net'
  // A socket from a Tailscale address is refused before it opens, a phone's halves or not.
  const socket = new WebSocket(`ws://127.0.0.1:${kothar.port}/`, ['kothar-device', 'key'], {
    origin: tailnet,
    headers: { cookie: '__Host-kothar-device=read' },
  })
  cleanups.push(() => socket.terminate())
  const refused = await new Promise<number>((resolve) => {
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
    socket.on('open', () => resolve(0))
    socket.on('error', () => {})
  })
  expect(refused).toBe(403)
  // No route takes a phone's cookie, and /device says phone access is off.
  const cookie = { cookie: '__Host-kothar-device=read', 'x-kothar-device': 'key' }
  expect((await fetch(`http://127.0.0.1:${kothar.port}/fonts`, { headers: cookie })).status).toBe(401)
  expect((await fetch(`http://127.0.0.1:${kothar.port}/fonts`, { headers: { ...cookie, origin: tailnet } })).status).toBe(401)
  const device = await fetch(`http://127.0.0.1:${kothar.port}/device`, { headers: cookie })
  expect([device.status, await device.json()]).toEqual([404, { error: 'off' }])
  // The window asking whether Phone access is on (Settings) gets off, and Tailscale isn't run.
  const window = new WebSocket(`ws://127.0.0.1:${kothar.port}/?token=${encodeURIComponent(kothar.token)}`, { origin: kothar.uiUrl })
  cleanups.push(() => window.terminate())
  const status = await new Promise<AccessReply>((resolve) => {
    window.on('message', (data) => {
      const message = JSON.parse(String(data))
      if (message.type === 'snapshot') window.send(JSON.stringify({ type: 'access.phone.status' }))
      else if (String(message.type).startsWith('access.')) resolve(message)
    })
  })
  expect(status).toMatchObject({ type: 'access.phone', on: false, devices: [] })
  expect(t.calls).toEqual([])
  expect(kothar.access).toBeUndefined()
  expect(existsSync(join(garage, 'devices.json'))).toBe(false)
})

it('opens the front door on a server: the CLI pairs a device, which then connects with a hello first', async () => {
  const { garage, kothar } = await start({ server: true })
  expect(kothar.access).toBeDefined()
  const descriptor = await (await fetch(`http://127.0.0.1:${kothar.port}/.well-known/kothar`)).json()
  expect(descriptor).toMatchObject({ app: '9.9.9', protocol: 1, pairing: 'code' })

  const code = await askAsCli(garage, { type: 'access.pairing.create' })
  expect(code).toMatchObject({ type: 'access.pairing', code: expect.stringMatching(/^KOTHAR-/) })
  const issued = await askAsCli(garage, { type: 'access.device.issue', name: 'Laptop' })
  if (issued.type !== 'access.device.issued') throw new Error(JSON.stringify(issued))
  // Over an SSH tunnel a device arrives from the core's own loopback origin.
  expect(await firstFrame(kothar.port, issued.token, `http://127.0.0.1:${kothar.port}`)).toMatchObject({ type: 'hello', app: '9.9.9' })
  expect(existsSync(join(garage, 'devices.json'))).toBe(true)
})

it('opens the front door with KOTHAR_SERVER=1, and on a desktop once a device was paired with its main folder', async () => {
  const { kothar } = await start({ env: { KOTHAR_SERVER: '1' } })
  expect(kothar.access).toBeDefined()
  const garage = tempDir()
  writeFileSync(join(garage, 'devices.json'), JSON.stringify({ devices: [], publicOrigins: [] }))
  const again = await start({ garage })
  expect(again.kothar.access).toBeDefined()
})

it('logs no token on a server: not the window\'s, the CLI\'s or a device\'s', async () => {
  const logged: unknown[][] = []
  for (const name of ['log', 'error', 'warn', 'info', 'debug'] as const) {
    vi.spyOn(console, name).mockImplementation((...args: unknown[]) => void logged.push(args))
  }
  cleanups.push(() => void vi.restoreAllMocks())
  const { garage, kothar } = await start({ server: true })
  const cli = readCliAccess(garage)!
  await askAsCli(garage, { type: 'access.pairing.create' })
  const issued = await askAsCli(garage, { type: 'access.device.issue', name: 'Laptop' })
  if (issued.type !== 'access.device.issued') throw new Error(issued.type)
  await firstFrame(kothar.port, issued.token, `http://127.0.0.1:${kothar.port}`)
  await askAsCli(garage, { type: 'access.device.revoke', deviceId: issued.deviceId })
  const text = logged.map((args) => args.map(String).join(' ')).join('\n')
  for (const secret of [kothar.token, cli.token, issued.token]) expect(text).not.toContain(secret)
})

it('never prints the window token on a server or as a service', () => {
  const kothar = { port: 4317, garage: '/g', openUrl: 'http://127.0.0.1:4317/#token=SECRET' }
  expect(startLines(kothar, { server: false, service: false }).join('\n')).toContain('SECRET')
  expect(startLines(kothar, { server: false, service: true }).join('\n')).not.toContain('SECRET')
  expect(startLines(kothar, { server: true, service: false }).join('\n')).not.toContain('SECRET')
  expect(startLines(kothar, { server: true, service: true }).join('\n')).not.toContain('SECRET')
})

it('knows it runs as a service from its own unit or from systemd', () => {
  expect(runsAsService({})).toBe(false)
  expect(runsAsService({ KOTHAR_SERVICE: '1' })).toBe(true)
  expect(runsAsService({ INVOCATION_ID: 'abc' })).toBe(true)
  expect(runsAsService({ JOURNAL_STREAM: '8:123' })).toBe(true)
})

it('still prints the link in a terminal started by a systemd user service (GNOME Terminal), but never in our own unit', () => {
  // GNOME Terminal runs as a systemd user service and passes these on to every shell it opens.
  const gnome = { INVOCATION_ID: 'abc', JOURNAL_STREAM: '8:123' }
  expect(runsAsService(gnome, { stdoutIsTerminal: true })).toBe(false)
  // Output going anywhere but a terminal may be the journal, which keeps it: no token there.
  expect(runsAsService(gnome, { stdoutIsTerminal: false })).toBe(true)
  expect(runsAsService({ KOTHAR_SERVICE: '1' }, { stdoutIsTerminal: true })).toBe(true)
  expect(runsAsService({}, { stdoutIsTerminal: false })).toBe(false)
})

it('stops running turns 10 s after a SIGTERM on Linux and as our macOS service, and waits for them in a Mac terminal or the app', () => {
  // launchd SIGKILLs our agent after its ExitTimeOut, which skips the exit handler that stops engines.
  expect(termWaitFor('darwin', { KOTHAR_SERVICE: '1' })).toBe(TERM_WAIT_MS)
  expect(termWaitFor('darwin', { KOTHAR_SERVICE: '1' }, { stdoutIsTerminal: true })).toBe(TERM_WAIT_MS)
  expect(termWaitFor('darwin', { KOTHAR_SERVICE: '1', KOTHAR_TERM_WAIT_MS: '300' })).toBe(300)
  // `kothar` in a terminal, the desktop app: nobody's SIGKILL is coming, so a SIGTERM still waits as before.
  expect(termWaitFor('darwin', {}, { stdoutIsTerminal: true })).toBeUndefined()
  expect(termWaitFor('darwin', {})).toBeUndefined()
  expect(termWaitFor('darwin', { KOTHAR_TERM_WAIT_MS: '300' })).toBeUndefined()
  // Linux: always, as before.
  expect(termWaitFor('linux', {}, { stdoutIsTerminal: true })).toBe(TERM_WAIT_MS)
  expect(termWaitFor('linux', { KOTHAR_TERM_WAIT_MS: '300' })).toBe(300)
  expect(termWaitFor('win32', { KOTHAR_SERVICE: '1' })).toBeUndefined()
})

// A pretend tailscale whose Serve config has Kothar's entry for an old core port, 4400, on 443.
function oldEntryTailscale() {
  const calls: string[][] = []
  let web: Record<string, unknown> = { 'box.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4400' } } } }
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      calls.push(args)
      if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', CapMap: { https: null } } }), stderr: '' }
      if (args[1] === 'status') return { code: 0, stdout: JSON.stringify({ Web: web }), stderr: '' }
      if (args.at(-1) === 'off') web = {}
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  return { machine, calls }
}

it('on a server whose port changed since it was shared, takes the old Tailscale entry and address down, and no more', async () => {
  const garage = tempDir()
  writeFileSync(join(garage, 'devices.json'), JSON.stringify({ devices: [], publicOrigins: ['https://box.tail1234.ts.net'] }))
  savePublishedPorts(garage, [4400])
  const t = oldEntryTailscale()
  const { kothar } = await start({ garage, server: true, tailscale: t.machine })
  await kothar.retired
  expect(t.calls.filter((args) => args[0] === 'serve' && args[1] !== 'status')).toEqual([['serve', '--https=443', '--set-path=/', 'off']])
  expect(kothar.access!.publicOrigins()).toEqual([])
  expect(publishedPorts(garage)).toEqual([])
})

it('an expose during the start-up clean-up keeps its new entry, its saved port and its address', async () => {
  const garage = tempDir()
  writeFileSync(join(garage, 'devices.json'), JSON.stringify({ devices: [], publicOrigins: ['https://box.tail1234.ts.net'] }))
  savePublishedPorts(garage, [4400])
  const calls: string[][] = []
  let web: Record<string, { Handlers: Record<string, { Proxy: string }> }> = {
    'box.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4400' } } },
  }
  let release!: () => void
  const exposed = new Promise<void>((resolve) => (release = resolve))
  let readReached!: () => void
  const reachedRead = new Promise<void>((resolve) => (readReached = resolve))
  let held = false
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      calls.push(args)
      if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', CapMap: { https: null } } }), stderr: '' }
      if (args[1] === 'status') {
        // The clean-up's first read: hold it there until the expose has run, so it then acts on what it read before.
        if (!held) {
          held = true
          const snapshot = JSON.stringify({ Web: web })
          readReached()
          await exposed
          return { code: 0, stdout: snapshot, stderr: '' }
        }
        return { code: 0, stdout: JSON.stringify({ Web: web }), stderr: '' }
      }
      if (args.at(-1) === 'off') delete web[`box.tail1234.ts.net:${/^--https=(\d+)$/.exec(args[1]!)![1]}`]
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  const { kothar } = await start({ garage, server: true, tailscale: machine })
  await reachedRead
  // kothar server expose --tailscale, as it lands: the same Tailscale port now sends to the new core port.
  web = { 'box.tail1234.ts.net:443': { Handlers: { '/': { Proxy: `http://127.0.0.1:${kothar.port}` } } } }
  kothar.access!.setPublicOrigin('https://box.tail1234.ts.net', true)
  savePublishedPorts(garage, [kothar.port])
  release()
  await kothar.retired
  expect(web['box.tail1234.ts.net:443']).toEqual({ Handlers: { '/': { Proxy: `http://127.0.0.1:${kothar.port}` } } })
  expect(calls.filter((args) => args.at(-1) === 'off')).toEqual([])
  expect(publishedPorts(garage)).toEqual([kothar.port])
  expect(kothar.access!.publicOrigins()).toEqual(['https://box.tail1234.ts.net'])
})

it('the start-up clean-up keeps a port saved by an expose while it ran, even with nothing to take down', async () => {
  const garage = tempDir()
  savePublishedPorts(garage, [4400])
  writeFileSync(join(garage, 'devices.json'), JSON.stringify({ devices: [], publicOrigins: [] }))
  let release!: () => void
  const exposed = new Promise<void>((resolve) => (release = resolve))
  let reached!: () => void
  const reachedRead = new Promise<void>((resolve) => (reached = resolve))
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      if (args[0] === 'status') {
        reached()
        await exposed
        return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', CapMap: { https: null } } }), stderr: '' }
      }
      return { code: 0, stdout: JSON.stringify({}), stderr: '' }
    },
  }
  const { kothar } = await start({ garage, server: true, tailscale: machine })
  await reachedRead
  savePublishedPorts(garage, [kothar.port])
  release()
  await kothar.retired
  expect(publishedPorts(garage)).toEqual([kothar.port])
})

it('runs no tailscale at start when nothing was shared, or on a desktop with nothing paired', async () => {
  const t = oldEntryTailscale()
  const server = await start({ server: true, tailscale: t.machine })
  await server.kothar.retired
  const desktopGarage = tempDir()
  savePublishedPorts(desktopGarage, [4400])
  const desktop = await start({ garage: desktopGarage, tailscale: t.machine })
  await desktop.kothar.retired
  expect(t.calls).toEqual([])
})

it('when one old Tailscale entry comes down and the next fails, forgets the address that came down and says what failed', async () => {
  const garage = tempDir()
  writeFileSync(join(garage, 'devices.json'), JSON.stringify({ devices: [], publicOrigins: ['https://box.tail1234.ts.net', 'https://box.tail1234.ts.net:8443'] }))
  savePublishedPorts(garage, [4400, 4401])
  const web: Record<string, unknown> = {
    'box.tail1234.ts.net:443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4400' } } },
    'box.tail1234.ts.net:8443': { Handlers: { '/': { Proxy: 'http://127.0.0.1:4401' } } },
  }
  const offs: string[] = []
  const machine: Pick<Machine, 'run'> = {
    run: async (_command, args) => {
      if (args[0] === 'status') return { code: 0, stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'box.tail1234.ts.net.', CapMap: { https: null } } }), stderr: '' }
      if (args[1] === 'status') return { code: 0, stdout: JSON.stringify({ Web: web }), stderr: '' }
      if (args.at(-1) === 'off') {
        const port = /^--https=(\d+)$/.exec(args[1]!)![1]!
        // The first take-down works; the second one fails.
        if (offs.length > 0) return { code: 1, stdout: '', stderr: 'boom' }
        offs.push(port)
        delete web[`box.tail1234.ts.net:${port}`]
      }
      return { code: 0, stdout: '', stderr: '' }
    },
  }
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
  cleanups.push(() => errors.mockRestore())
  const { kothar } = await start({ garage, server: true, tailscale: machine })
  await kothar.retired
  expect(offs).toHaveLength(1)
  const gone = offs[0] === '443' ? 'https://box.tail1234.ts.net' : `https://box.tail1234.ts.net:${offs[0]}`
  const left = ['https://box.tail1234.ts.net', 'https://box.tail1234.ts.net:8443'].filter((o) => o !== gone)
  expect(kothar.access!.publicOrigins()).toEqual(left)
  expect(errors.mock.calls.flat().join('\n')).toContain("couldn't be taken down")
  // Kept, so the next start tries the one left again.
  expect(publishedPorts(garage)).toEqual([4400, 4401])
})

it('tells engines no one is at a browser on a server (Machine.headless), and nothing on a desktop', async () => {
  const seen = new Map<boolean, (boolean | undefined)[]>()
  for (const server of [true, false]) {
    const fake = createFakeAdapter()
    const runs: (boolean | undefined)[] = []
    seen.set(server, runs)
    const watching = { ...fake, detect: async (machine: Machine) => (runs.push(machine.headless), fake.detect(machine)) }
    const kothar = await startCore({
      env: { KOTHAR_GARAGE: tempDir(), KOTHAR_PORT: '0' },
      adapters: [watching],
      extensions: [],
      startProfile: null,
      version: '9.9.9',
      server,
    })
    cleanups.push(() => kothar.close())
  }
  expect(seen.get(true)!.length).toBeGreaterThan(0)
  expect(seen.get(true)!.every((h) => h === true)).toBe(true)
  expect(seen.get(false)!.every((h) => h === undefined)).toBe(true)
})
