// Phone access (phone-access.ts, server.ts): a phone pairs once over the Tailscale address and from then on is known
// only by an HttpOnly cookie; the window turns it on and off with a fake Tailscale. Never a real Tailscale.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { missingCommand } from './machine.ts'
import { DEVICES_FILE, openRemoteAccess, PAIRING_CODE_MS, type RemoteAccess } from './remote-access.ts'
import { cookieToken, DEVICE_COOKIE, startServer } from './server.ts'
import { BAD_TOKEN_CLOSE_CODE, type Machine } from './shared.ts'
import { PUBLISHED_FILE } from './tailscale.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

const UI = 'http://127.0.0.1:1'
const NAME = 'mac.tail1234.ts.net'
const PUBLIC = `https://${NAME}`
const WINDOW_TOKEN = 'window-token-0123456789'
const CLI_TOKEN = 'cli-token-0123456789'

const tempGarage = () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-phone-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}

type Config = { TCP?: Record<string, unknown>; Web?: Record<string, { Handlers: Record<string, { Proxy?: string }> }> }

/** A pretend `tailscale`: status as given, and a Serve config that `serve` really changes. */
function fakeTailscale(setup: { installed?: boolean; status?: unknown } = {}) {
  let config: Config = {}
  const calls: string[][] = []
  const run: Machine['run'] = async (command, args) => {
    calls.push(args)
    if (setup.installed === false) return { code: null, stdout: '', stderr: missingCommand(command) }
    if (args[0] === 'status') {
      const status = setup.status ?? { BackendState: 'Running', Self: { DNSName: `${NAME}.`, CapMap: { https: null } } }
      return { code: 0, stdout: JSON.stringify(status), stderr: '' }
    }
    if (args[1] === 'status') return { code: 0, stdout: JSON.stringify(config), stderr: '' }
    const port = /^--https=(\d+)$/.exec(args.find((arg) => arg.startsWith('--https=')) ?? '')?.[1]
    if (!port) return { code: 1, stdout: '', stderr: 'bad args' }
    const key = `${NAME}:${port}`
    if (args.at(-1) === 'off') {
      delete config.Web?.[key]
      delete (config.TCP as Record<string, unknown> | undefined)?.[port]
      return { code: 0, stdout: '', stderr: '' }
    }
    config = { TCP: { ...config.TCP, [port]: { HTTPS: true } }, Web: { ...config.Web, [key]: { Handlers: { '/': { Proxy: args.at(-1) } } } } }
    return { code: 0, stdout: '', stderr: '' }
  }
  return { machine: { run }, calls, config: () => config, changes: () => calls.filter((a) => a[0] === 'serve' && a[1] !== 'status') }
}

async function serve(options: { access?: 'none' | 'on'; tailscale?: ReturnType<typeof fakeTailscale>; now?: () => number } = {}) {
  const garage = tempGarage()
  const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  cleanups.push(() => core.close())
  const open = () => openRemoteAccess({ garage, app: '0.6.0', name: 'mac', ...(options.now && { now: options.now }) })
  let access: RemoteAccess | undefined
  if (options.access === 'on') {
    access = open()
    access.setPublicOrigin(PUBLIC, true)
  }
  const tailscale = options.tailscale ?? fakeTailscale()
  const server = await startServer({
    core,
    port: 0,
    uiOrigin: UI,
    token: WINDOW_TOKEN,
    cliToken: CLI_TOKEN,
    ...(access && { access }),
    phone: {
      open: () => (access = open()),
      tailscale: { machine: tailscale.machine, cwd: garage, platform: 'linux' },
      garage,
    },
  })
  cleanups.push(() => server.close())
  return { garage, port: server.port, core, tailscale, access: () => access! }
}

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
function call(port: number, method: string, path: string, options: { origin?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Promise<Answer>((resolve, reject) => {
    const req = httpRequest(
      { host: '127.0.0.1', port, method, path, headers: { ...(options.origin && { origin: options.origin }), ...options.headers } },
      (res) => {
        let body = ''
        res.on('data', (chunk) => (body += chunk))
        res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }))
      },
    )
    req.on('error', reject)
    req.end(options.body)
  })
}

/** Pairs as a phone does (cookie: true, from the Tailscale address) and returns the answer and the cookie it set. */
async function phonePair(port: number, code: string, origin = PUBLIC) {
  const answer = await call(port, 'POST', '/pair', {
    origin,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, device: 'iPhone', cookie: true }),
  })
  const setCookie = ([] as string[]).concat(answer.headers['set-cookie'] ?? [])
  return { answer, setCookie, token: cookieToken(setCookie[0]?.split(';')[0]) }
}

const cookie = (token: string) => ({ cookie: `${DEVICE_COOKIE}=${token}` })

type Opened = { socket: WebSocket; messages: { type: string; [key: string]: unknown }[]; closed: Promise<number>; refused: Promise<number | undefined> }
function socketTo(port: number, options: { token?: string; origin?: string; headers?: Record<string, string> } = {}): Opened {
  const query = options.token === undefined ? '' : `?token=${encodeURIComponent(options.token)}`
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, { ...(options.origin && { origin: options.origin }), headers: options.headers ?? {} })
  const messages: Opened['messages'] = []
  socket.on('message', (data) => messages.push(JSON.parse(String(data))))
  socket.on('error', () => {})
  const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)))
  const refused = new Promise<number | undefined>((resolve) => {
    socket.on('unexpected-response', (_request, response) => resolve(response.statusCode))
    socket.on('open', () => resolve(undefined))
  })
  cleanups.push(() => socket.terminate())
  return { socket, messages, closed, refused }
}

const typesOf = async (opened: Opened, count: number) => {
  await until(() => opened.messages.length >= count, { what: `${count} messages` })
  return opened.messages.slice(0, count).map((m) => m.type)
}

/** Sends one request on a socket and waits for the first reply of a type. */
async function ask(opened: Opened, message: object, type: string) {
  await opened.refused
  const before = opened.messages.length
  opened.socket.send(JSON.stringify(message))
  await until(() => opened.messages.slice(before).some((m) => m.type === type), { what: type })
  return opened.messages.slice(before).find((m) => m.type === type)!
}

describe('a phone pairs once and is known by its cookie', () => {
  it('puts the token only in an HttpOnly, Secure, SameSite=Strict __Host- cookie, never in the answer', async () => {
    const { port, access, garage } = await serve({ access: 'on' })
    const { code } = access().createPairingCode()
    const { answer, setCookie, token } = await phonePair(port, code)
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ deviceId: expect.any(String) })
    expect(answer.body).not.toContain(token)
    expect(setCookie).toHaveLength(1)
    expect(setCookie[0]).toMatch(/^__Host-kothar-device=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/)
    expect(access().verify(token)).toBeTruthy()
    // Stored only as a hash.
    expect(readFileSync(join(garage, DEVICES_FILE), 'utf8')).not.toContain(token)
  })

  it('opens the socket and the app’s routes with the cookie alone, with nothing in any URL', async () => {
    const { port, access } = await serve({ access: 'on' })
    const { token } = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(token) })
    expect(await typesOf(phone, 2)).toEqual(['hello', 'snapshot'])
    // A picture asks with no Origin (a same-origin <img>), an upload's delete with the Tailscale address.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(token) })).status).toBe(404)
    expect((await call(port, 'GET', '/fonts', { origin: PUBLIC, headers: cookie(token) })).status).toBe(200)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, { origin: PUBLIC, headers: cookie(token) })).status).toBe(204)
    // Without it, every one of them is refused.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png')).status).toBe(401)
    expect((await call(port, 'GET', '/fonts', { origin: PUBLIC })).status).toBe(401)
    expect(await socketTo(port, { origin: PUBLIC }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('refuses the cookie from any other Origin, and with no Origin on the socket', async () => {
    const { port, access } = await serve({ access: 'on' })
    const { token } = await phonePair(port, access().createPairingCode().code)
    for (const origin of ['https://evil.example', `${PUBLIC}.evil.com`, 'http://mac.tail1234.ts.net', 'https://other.tail1234.ts.net']) {
      expect(await socketTo(port, { origin, headers: cookie(token) }).refused, origin).toBe(403)
      expect((await call(port, 'GET', '/device', { origin, headers: cookie(token) })).status, origin).toBe(403)
      expect((await call(port, 'GET', '/fonts', { origin, headers: cookie(token) })).status, origin).toBe(401)
    }
    // No Origin on a socket is the CLI's way in, which takes only the CLI's token.
    expect(await socketTo(port, { headers: cookie(token) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('never pairs from a wrong Origin, and a code is good once and for ten minutes', async () => {
    let at = 1_000_000
    const { port, access } = await serve({ access: 'on', now: () => at })
    const { code } = access().createPairingCode()
    expect((await phonePair(port, code, 'https://evil.example')).answer.status).toBe(403)
    expect((await phonePair(port, code, 'https://evil.example')).setCookie).toEqual([])
    expect((await phonePair(port, code)).answer.status).toBe(200)
    const reused = await phonePair(port, code)
    expect(reused.answer.status).toBe(400)
    expect(JSON.parse(reused.answer.body)).toEqual({ error: 'used' })
    expect(reused.setCookie).toEqual([])
    const late = access().createPairingCode().code
    at += PAIRING_CODE_MS
    const expired = await phonePair(port, late)
    expect(JSON.parse(expired.answer.body)).toEqual({ error: 'expired' })
    expect(expired.setCookie).toEqual([])
    expect(access().devices()).toHaveLength(1)
  })

  it('never lets the window’s or the CLI’s token in from the Tailscale address, cookie or not', async () => {
    const { port } = await serve({ access: 'on' })
    for (const given of [WINDOW_TOKEN, CLI_TOKEN]) {
      expect(await socketTo(port, { origin: PUBLIC, token: given }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
      expect(await socketTo(port, { origin: PUBLIC, headers: cookie(given) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
      expect((await call(port, 'GET', `/fonts?token=${given}`, { origin: PUBLIC })).status).toBe(401)
      expect((await call(port, 'GET', '/device', { headers: cookie(given) })).status).toBe(401)
      expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(given) })).status).toBe(401)
    }
  })

  it('says whether this browser is paired, without saying who', async () => {
    const { port, access } = await serve({ access: 'on' })
    expect((await call(port, 'GET', '/device')).status).toBe(401)
    const wrong = await call(port, 'GET', '/device', { headers: cookie('nope') })
    expect(wrong.status).toBe(401)
    // A cookie that no longer works is cleared.
    expect(String(wrong.headers['set-cookie'])).toContain('Max-Age=0')
    const { token } = await phonePair(port, access().createPairingCode().code)
    const paired = await call(port, 'GET', '/device', { origin: PUBLIC, headers: cookie(token) })
    expect(paired.status).toBe(200)
    expect(JSON.parse(paired.body)).toEqual({ name: 'mac' })
    expect(paired.headers['cache-control']).toBe('no-store')
    // Each visit starts the cookie's count again.
    expect(String(paired.headers['set-cookie'])).toContain(`${DEVICE_COOKIE}=${token};`)
  })
})

describe('signing a phone out and turning phone access off', () => {
  it('a signed-out phone is cut off at once, everywhere', async () => {
    const { port, access } = await serve({ access: 'on' })
    const { token, answer } = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(token) })
    await typesOf(phone, 2)
    access().revoke(JSON.parse(answer.body).deviceId)
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect((await call(port, 'GET', '/device', { headers: cookie(token) })).status).toBe(401)
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(token) })).status).toBe(401)
    expect(await socketTo(port, { origin: PUBLIC, headers: cookie(token) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('off shuts every phone out at once, though they stay paired', async () => {
    const { port, access } = await serve({ access: 'on' })
    const { token } = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(token) })
    await typesOf(phone, 2)
    access().setPublicOrigin(PUBLIC, false)
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { origin: PUBLIC, headers: cookie(token) }).refused).toBe(403)
    // A picture by cookie alone is refused too, and the page hears it's off.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(token) })).status).toBe(401)
    expect((await call(port, 'GET', '/device', { headers: cookie(token) })).status).toBe(404)
    expect(access().devices()).toHaveLength(1)
  })
})

describe('Settings → Phone access through the window', () => {
  const windowSocket = (port: number) => socketTo(port, { origin: UI, token: WINDOW_TOKEN })

  it('is off, and runs nothing, until it’s turned on', async () => {
    const { port, garage, tailscale } = await serve()
    const status = await ask(windowSocket(port), { type: 'access.phone.status' }, 'access.phone')
    expect(status).toMatchObject({ on: false, devices: [] })
    expect(tailscale.calls).toEqual([])
    expect(existsSync(join(garage, DEVICES_FILE))).toBe(false)
    // The front door stays shut: no pairing, no descriptor.
    expect((await call(port, 'GET', '/.well-known/kothar')).body).not.toContain('protocol')
    expect((await call(port, 'GET', '/device')).status).toBe(404)
  })

  it('on shares only Kothar’s port on Tailscale and allows that address; off takes only that down', async () => {
    const { port, garage, tailscale, access } = await serve()
    const window = windowSocket(port)
    const on = await ask(window, { type: 'access.phone.set', on: true }, 'access.phone')
    expect(on).toMatchObject({ on: true, url: `${PUBLIC}/` })
    expect(tailscale.changes()).toEqual([['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`]])
    expect(access().publicOrigins()).toEqual([PUBLIC])
    expect(existsSync(join(garage, DEVICES_FILE))).toBe(true)
    expect(JSON.parse(readFileSync(join(garage, PUBLISHED_FILE), 'utf8'))).toEqual({ corePorts: [port] })
    // A code to pair with, from the window only.
    const pairing = await ask(window, { type: 'access.pairing.create' }, 'access.pairing')
    const { token } = await phonePair(port, String(pairing.code))
    // The window hears the new device at once.
    await until(() => window.messages.some((m) => m.type === 'access.devices' && (m.devices as unknown[]).length === 1), { what: 'devices' })
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(token) })
    await typesOf(phone, 2)
    // And sees it connected.
    await until(() => window.messages.some((m) => m.type === 'access.devices' && (m.devices as { lastSeenAt: number | null }[])[0]?.lastSeenAt !== null), { what: 'last seen' })

    const off = await ask(window, { type: 'access.phone.set', on: false }, 'access.phone')
    expect(off).toMatchObject({ on: false, devices: [expect.objectContaining({ name: 'iPhone' })] })
    expect(tailscale.changes().at(-1)).toEqual(['serve', '--https=443', '--set-path=/', 'off'])
    expect(tailscale.config().Web).toEqual({})
    expect(access().publicOrigins()).toEqual([])
    expect(existsSync(join(garage, PUBLISHED_FILE))).toBe(false)
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    // Kothar never ran anything but status and serve, and never reset Serve or touched Funnel.
    expect(tailscale.calls.every((args) => args[0] === 'status' || args[0] === 'serve')).toBe(true)
    expect(tailscale.calls.flat()).not.toContain('reset')
  })

  it.each([
    ['missing', { installed: false }, 'not-installed'],
    ['signed out', { status: { BackendState: 'NeedsLogin' } }, 'signed-out'],
    ['HTTPS off', { status: { BackendState: 'Running', Self: { DNSName: `${NAME}.`, CapMap: {} } } }, 'https-off'],
  ] as const)('stays off with Tailscale %s, says what to do, and writes nothing', async (_name, setup, kind) => {
    const tailscale = fakeTailscale(setup)
    const { port, garage } = await serve({ tailscale })
    const answer = await ask(windowSocket(port), { type: 'access.phone.set', on: true }, 'access.phone')
    expect(answer).toMatchObject({ on: false, problem: { kind, message: expect.any(String) } })
    expect(tailscale.changes()).toEqual([])
    expect(existsSync(join(garage, DEVICES_FILE))).toBe(false)
    expect((await call(port, 'GET', '/device')).status).toBe(404)
  })

  it('a phone can’t turn it on or off, or make codes', async () => {
    const { port, access, tailscale } = await serve({ access: 'on' })
    const { token } = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(token) })
    await typesOf(phone, 2)
    for (const message of [{ type: 'access.phone.set', on: false }, { type: 'access.phone.status' }]) {
      expect(await ask(phone, message, 'access.error')).toMatchObject({ message: 'Only the computer itself can do that.' })
    }
    expect(await ask(phone, { type: 'access.pairing.create' }, 'access.error')).toMatchObject({ message: 'Only the server itself can do that.' })
    expect(tailscale.calls).toEqual([])
    expect(access().publicOrigins()).toEqual([PUBLIC])
  })
})

it('reads the cookie out of a Cookie header', () => {
  expect(cookieToken(`a=1; ${DEVICE_COOKIE}=abc; b=2`)).toBe('abc')
  expect(cookieToken(`x${DEVICE_COOKIE}=abc`)).toBe('')
  expect(cookieToken(undefined)).toBe('')
})
