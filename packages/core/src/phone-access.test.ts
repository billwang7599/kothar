// Phone access (phone-access.ts, server.ts): a phone pairs once over the Tailscale address and from then on is known
// by two halves, an HttpOnly cookie (which alone only reads) and a key its page keeps (sent in a header or the
// socket's subprotocol); the window turns it on and off with a fake Tailscale. Never a real Tailscale.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import type { KeepAwakeHold } from './keep-awake.ts'
import { missingCommand } from './machine.ts'
import { DEVICES_FILE, openRemoteAccess, PAIRING_CODE_MS, type RemoteAccess } from './remote-access.ts'
import { cookieToken, DEVICE_COOKIE } from './request-access.ts'
import { startServer } from './server.ts'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, type Machine } from './shared.ts'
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
  // The commands (counted from 1) that fail, doing nothing.
  const failing = new Set<number>()
  const run: Machine['run'] = async (command, args) => {
    calls.push(args)
    if (failing.has(calls.length)) return { code: 1, stdout: '', stderr: 'boom' }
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
  return { machine: { run }, calls, failing, config: () => config, changes: () => calls.filter((a) => a[0] === 'serve' && a[1] !== 'status') }
}

async function serve(
  options: {
    // saved: opened from devices.json as startup does (main.ts), with whatever it already allows.
    access?: 'none' | 'on' | 'saved'
    tailscale?: ReturnType<typeof fakeTailscale>
    now?: () => number
    garage?: string
    port?: number
    keepAwake?: KeepAwakeHold
  } = {},
) {
  const garage = options.garage ?? tempGarage()
  const core = openCore({
    garage,
    adapters: [{ ...createFakeAdapter(undefined, 0), localModels: { modelId: (id) => `local/${id}` } }],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
    ...(options.keepAwake && { keepAwake: options.keepAwake, keepAwakeGraceMs: 0 }),
  })
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const open = () => openRemoteAccess({ garage, app: '0.6.0', name: 'mac', ...(options.now && { now: options.now }) })
  let access: RemoteAccess | undefined
  if (options.access === 'on' || options.access === 'saved') access = open()
  if (options.access === 'on') access!.setPublicOrigin(PUBLIC, true)
  const tailscale = options.tailscale ?? fakeTailscale()
  const server = await startServer({
    core,
    port: options.port ?? 0,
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
  let closed: Promise<void> | undefined
  const close = () => (closed ??= server.close().then(async () => void (await core.close())))
  cleanups.push(close)
  return { garage, port: server.port, core, tailscale, access: () => access!, close }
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

/**
 * Pairs as a phone does (cookie: true, from the Tailscale address) and returns the answer, the cookie it set (`read`)
 * and the key the page keeps.
 */
async function phonePair(port: number, code: string, origin = PUBLIC) {
  const answer = await call(port, 'POST', '/pair', {
    origin,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, device: 'iPhone', cookie: true }),
  })
  const setCookie = ([] as string[]).concat(answer.headers['set-cookie'] ?? [])
  const key = answer.status === 200 ? String(JSON.parse(answer.body).key ?? '') : ''
  return { answer, setCookie, read: cookieToken(setCookie[0]?.split(';')[0]), key }
}

const cookie = (read: string) => ({ cookie: `${DEVICE_COOKIE}=${read}` })
/** Both halves on an HTTP request, as the page sends them. */
const both = (p: { read: string; key: string }) => ({ ...cookie(p.read), [DEVICE_KEY_HEADER]: p.key })
/** The socket's subprotocols for a key, as the page offers them. */
const offer = (key: string) => [DEVICE_PROTOCOL, key]

type Opened = { socket: WebSocket; messages: { type: string; [key: string]: unknown }[]; closed: Promise<number>; refused: Promise<number | undefined> }
function socketTo(port: number, options: { token?: string; origin?: string; headers?: Record<string, string>; protocols?: string[] } = {}): Opened {
  const query = options.token === undefined ? '' : `?token=${encodeURIComponent(options.token)}`
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${query}`, options.protocols ?? [], {
    ...(options.origin && { origin: options.origin }),
    headers: options.headers ?? {},
  })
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

describe('a phone pairs once and is known by its two halves', () => {
  it('puts one half only in an HttpOnly, Secure, SameSite=Strict __Host- cookie, the other in the answer', async () => {
    const { port, access, garage } = await serve({ access: 'on' })
    const { code } = access().createPairingCode()
    const { answer, setCookie, read, key } = await phonePair(port, code)
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ deviceId: expect.any(String), key: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) })
    expect(answer.body).not.toContain(read)
    expect(key).not.toBe(read)
    expect(setCookie).toHaveLength(1)
    expect(setCookie[0]).toMatch(/^__Host-kothar-device=[A-Za-z0-9_-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict; Max-Age=\d+$/)
    expect(access().verifyPhone(read, key)).toBeTruthy()
    // Neither half, nor both run together, passes as a device token.
    for (const given of [read, key, `${read}:${key}`]) expect(access().verify(given)).toBeUndefined()
    // Stored only as hashes.
    const saved = readFileSync(join(garage, DEVICES_FILE), 'utf8')
    expect(saved).not.toContain(read)
    expect(saved).not.toContain(key)
  })

  it('opens the socket and the app’s routes with both halves, with nothing in any URL', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    expect(await typesOf(phone, 2)).toEqual(['hello', 'snapshot'])
    // The core names back only the protocol, never the key.
    expect(phone.socket.protocol).toBe(DEVICE_PROTOCOL)
    // A picture asks with no Origin (a same-origin <img>), by the cookie alone; an upload's delete with the Tailscale
    // address and both halves.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(paired.read) })).status).toBe(404)
    expect((await call(port, 'GET', '/fonts', { origin: PUBLIC, headers: cookie(paired.read) })).status).toBe(200)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, { origin: PUBLIC, headers: both(paired) })).status).toBe(204)
    // Without it, every one of them is refused.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png')).status).toBe(401)
    expect((await call(port, 'GET', '/fonts', { origin: PUBLIC })).status).toBe(401)
    expect(await socketTo(port, { origin: PUBLIC }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('marks a sign-in a phone asks for as away from this computer’s browser, and never the window’s', async () => {
    const { port, core, access } = await serve({ access: 'on' })
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    const login = () => core.accounts().find((a) => a.engine === 'fake')!.login
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    phone.socket.send(JSON.stringify({ type: 'account.login', engine: 'fake' }))
    await until(() => login() !== undefined)
    expect(login()!.away).toBe(true)
    core.handle({ type: 'account.cancelLogin', engine: 'fake' }, () => {})
    const window = socketTo(port, { origin: UI, token: WINDOW_TOKEN })
    await typesOf(window, 1)
    window.socket.send(JSON.stringify({ type: 'account.signInAgain', engine: 'fake', accountId: 'default' }))
    await until(() => login() !== undefined)
    expect(login()!.away).toBeUndefined()
  })

  it('takes a local model server from a paired device', async () => {
    const { port, core, access } = await serve({ access: 'on' })
    core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    // An address Kothar can't use, so nothing is asked of any server.
    phone.socket.send(JSON.stringify({ type: 'localModels.save', engine: 'fake', url: 'no good' }))
    const local = () => core.accounts().find((a) => a.engine === 'fake')!.local!
    await until(() => local().error !== undefined)
    expect(local()).toEqual({ url: 'no good', models: [], error: 'A server address has no spaces' })
  })

  it('refuses both halves from any other Origin, and with no Origin on the socket', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    for (const origin of ['https://evil.example', `${PUBLIC}.evil.com`, 'http://mac.tail1234.ts.net', 'https://other.tail1234.ts.net']) {
      expect(await socketTo(port, { origin, headers: cookie(paired.read), protocols: offer(paired.key) }).refused, origin).toBe(403)
      expect((await call(port, 'GET', '/device', { origin, headers: both(paired) })).status, origin).toBe(403)
      expect((await call(port, 'GET', '/fonts', { origin, headers: both(paired) })).status, origin).toBe(401)
    }
    // No Origin on a socket is the CLI's way in, which takes only the CLI's token.
    expect(await socketTo(port, { headers: cookie(paired.read), protocols: offer(paired.key) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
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
      expect(await socketTo(port, { origin: PUBLIC, protocols: offer(given) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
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
    const halves = await phonePair(port, access().createPairingCode().code)
    const paired = await call(port, 'GET', '/device', { origin: PUBLIC, headers: both(halves) })
    expect(paired.status).toBe(200)
    expect(JSON.parse(paired.body)).toEqual({ name: 'mac' })
    expect(paired.headers['cache-control']).toBe('no-store')
    // Each visit starts the cookie's count again.
    expect(String(paired.headers['set-cookie'])).toContain(`${DEVICE_COOKIE}=${halves.read};`)
  })

  it('sends a phone holding only one half back to pairing: 401, and the cookie cleared', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const cookieOnly = await call(port, 'GET', '/device', { origin: PUBLIC, headers: cookie(paired.read) })
    expect(cookieOnly.status).toBe(401)
    expect(String(cookieOnly.headers['set-cookie'])).toContain('Max-Age=0')
    const keyOnly = await call(port, 'GET', '/device', { origin: PUBLIC, headers: { [DEVICE_KEY_HEADER]: paired.key } })
    expect(keyOnly.status).toBe(401)
    expect(keyOnly.headers['set-cookie']).toBeUndefined()
    // Another phone's key with this one's cookie is no better.
    const other = await phonePair(port, access().createPairingCode().code)
    expect((await call(port, 'GET', '/device', { origin: PUBLIC, headers: both({ read: paired.read, key: other.key }) })).status).toBe(401)
  })
})

describe('another program on another port of the same name gets only the cookie', () => {
  // A cookie is scoped to a host, not a port: the phone's browser sends Kothar's to anything served on, say,
  // https://mac.tail1234.ts.net:8443. That program can replay it from its own server with a forged Origin. It must not
  // be enough for anything that acts.
  it('refuses the socket, uploads and /device to the cookie alone, even with the right Origin', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const stolen = { origin: PUBLIC, headers: cookie(paired.read) }
    expect(await socketTo(port, stolen).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { ...stolen, protocols: [DEVICE_PROTOCOL] }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { ...stolen, protocols: offer('x'.repeat(43)) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { ...stolen, protocols: offer(paired.read) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect((await call(port, 'POST', '/uploads', { ...stolen, body: 'hello' })).status).toBe(401)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, stolen)).status).toBe(401)
    expect((await call(port, 'GET', '/device', stolen)).status).toBe(401)
    // Nor as a token, in a URL.
    expect(await socketTo(port, { origin: PUBLIC, token: paired.read }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}?token=${paired.read}`, { origin: PUBLIC })).status).toBe(401)
    // Nothing it tried signed the phone out or changed it.
    expect(access().verifyPhone(paired.read, paired.key)).toBeTruthy()
  })

  it('refuses the page’s half alone, by header, subprotocol or URL', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const keyOnly = { origin: PUBLIC, headers: { [DEVICE_KEY_HEADER]: paired.key } }
    expect(await socketTo(port, { origin: PUBLIC, protocols: offer(paired.key) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { origin: PUBLIC, token: paired.key }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect((await call(port, 'POST', '/uploads', { ...keyOnly, body: 'hello' })).status).toBe(401)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, keyOnly)).status).toBe(401)
    expect((await call(port, 'GET', '/device', keyOnly)).status).toBe(401)
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', keyOnly)).status).toBe(401)
  })

  it('takes both halves for the socket, an upload and /device', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    expect(await typesOf(socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) }), 2)).toEqual(['hello', 'snapshot'])
    const sent = await call(port, 'POST', '/uploads', { origin: PUBLIC, headers: { ...both(paired), 'content-type': 'application/octet-stream' }, body: 'hello' })
    expect(sent.status).toBe(200)
    const { id } = JSON.parse(sent.body) as { id: string }
    expect((await call(port, 'DELETE', `/uploads/${id}`, { origin: PUBLIC, headers: both(paired) })).status).toBe(204)
    expect((await call(port, 'GET', '/device', { origin: PUBLIC, headers: both(paired) })).status).toBe(200)
    // The upload's preflight lets the page's header through.
    const preflight = await call(port, 'OPTIONS', '/uploads', { origin: PUBLIC })
    expect(String(preflight.headers['access-control-allow-headers'])).toContain(DEVICE_KEY_HEADER)
  })

  it('keeps the app’s page out of any frame, and only the page', async () => {
    const uiDir = tempGarage()
    writeFileSync(join(uiDir, 'index.html'), '<!doctype html><title>Kothar</title>')
    writeFileSync(join(uiDir, 'app.js'), '')
    const garage = tempGarage()
    const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
    cleanups.push(() => core.close())
    const server = await startServer({ core, port: 0, uiOrigin: UI, token: WINDOW_TOKEN, uiDir })
    cleanups.push(() => server.close())
    for (const path of ['/', '/index.html', '/anything']) {
      const page = await call(server.port, 'GET', path)
      expect(page.headers['content-security-policy'], path).toBe("frame-ancestors 'none'")
      expect(page.headers['x-frame-options'], path).toBe('DENY')
    }
    const script = await call(server.port, 'GET', '/app.js')
    expect(script.headers['content-security-policy']).toBeUndefined()
    expect(script.headers['x-frame-options']).toBeUndefined()
  })
})

describe('signing a phone out and turning phone access off', () => {
  it('a signed-out phone is cut off at once, everywhere, both halves', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    access().revoke(JSON.parse(paired.answer.body).deviceId)
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect((await call(port, 'GET', '/device', { origin: PUBLIC, headers: both(paired) })).status).toBe(401)
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(paired.read) })).status).toBe(401)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, { origin: PUBLIC, headers: both(paired) })).status).toBe(401)
    expect(await socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) }).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('a signed-out phone’s cookie stops reading a chat’s pictures and files at once, and its open socket closes', async () => {
    const { port, access, core, garage } = await serve({ access: 'on' })
    const folder = join(garage, 'project')
    mkdirSync(folder)
    writeFileSync(join(folder, 'plot.png'), Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'))
    writeFileSync(join(folder, 'report.pdf'), '%PDF-1.4\n')
    core.handle({ type: 'chat.create', name: 'Space', folders: [folder] }, () => {})
    const chatId = encodeURIComponent(core.chats().find((c) => c.name === 'Space')!.id)
    const picture = `/chats/${chatId}/image?path=plot.png`
    const file = `/chats/${chatId}/file?path=report.pdf`
    const paired = await phonePair(port, access().createPairingCode().code)
    const other = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    // As the page asks for them: an <img> or a same-origin GET names no Origin; a fetch from the page names its own.
    const asks = [{}, { origin: PUBLIC }]
    for (const path of [picture, file]) {
      for (const ask of asks) expect((await call(port, 'GET', path, { ...ask, headers: cookie(paired.read) })).status, path).toBe(200)
    }

    access().revoke(JSON.parse(paired.answer.body).deviceId)
    // Nothing awaited between the sign-out and these: the very next request is refused.
    const after = await Promise.all(
      [picture, file].flatMap((path) => asks.map((ask) => call(port, 'GET', path, { ...ask, headers: cookie(paired.read) }))),
    )
    expect(after.map((a) => a.status)).toEqual([401, 401, 401, 401])
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    // Another phone, still paired, reads on.
    expect((await call(port, 'GET', picture, { headers: cookie(other.read) })).status).toBe(200)
  })

  it('off shuts every phone out at once, though they stay paired', async () => {
    const { port, access } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    access().setPublicOrigin(PUBLIC, false)
    expect(await phone.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) }).refused).toBe(403)
    // A picture by cookie alone is refused too, as is an upload with both, and the page hears it's off.
    expect((await call(port, 'GET', '/chats/nope/image?path=x.png', { headers: cookie(paired.read) })).status).toBe(401)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}`, { origin: PUBLIC, headers: both(paired) })).status).toBe(403)
    expect((await call(port, 'GET', '/device', { origin: PUBLIC, headers: both(paired) })).status).toBe(403)
    expect((await call(port, 'GET', '/device', { headers: both(paired) })).status).toBe(404)
    expect(access().devices()).toHaveLength(1)
  })
})

describe('Settings → Paired devices through the window', () => {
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
    const paired = await phonePair(port, String(pairing.code))
    // The window hears the new device at once.
    await until(() => window.messages.some((m) => m.type === 'access.devices' && (m.devices as unknown[]).length === 1), { what: 'devices' })
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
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

  it.each([DEVICES_FILE, PUBLISHED_FILE])('turning it on takes its entry down again and allows nothing when %s can’t be saved', async (file) => {
    const { port, garage, tailscale, access } = await serve({ access: 'saved' })
    mkdirSync(join(garage, `${file}.tmp`))
    const answer = await ask(windowSocket(port), { type: 'access.phone.set', on: true }, 'access.phone')
    expect(answer).toMatchObject({ on: false, problem: { kind: 'save-failed' } })
    expect(tailscale.config().Web).toEqual({})
    expect(access().publicOrigins()).toEqual([])
  })

  it('turning it on never takes down an entry that was there before, and says it’s still there', async () => {
    const { port, garage, tailscale, access } = await serve({ access: 'saved' })
    await tailscale.machine.run('tailscale', ['serve', '--bg', '--https=443', `http://127.0.0.1:${port}`], { cwd: '/' })
    mkdirSync(join(garage, `${DEVICES_FILE}.tmp`))
    const answer = await ask(windowSocket(port), { type: 'access.phone.set', on: true }, 'access.phone')
    expect(answer).toMatchObject({ on: false, problem: { kind: 'save-failed', message: expect.stringContaining('may still be in Tailscale') } })
    expect(Object.keys(tailscale.config().Web!)).toEqual([`${NAME}:443`])
    expect(access().publicOrigins()).toEqual([])
  })

  // On runs status, serve status, serve --bg, serve status; then the undo: status, serve status, serve off, serve status.
  it.each([
    ['only the check after sharing fails', [4], false],
    ['the undo fails too', [4, 5], true],
    ['taking it down fails', [4, 7], true],
  ] as const)('turning it on leaves nothing, or says so, when %s', async (_name, failing, left) => {
    const tailscale = fakeTailscale()
    for (const nth of failing) tailscale.failing.add(nth)
    const { port, garage } = await serve({ tailscale })
    const answer = await ask(windowSocket(port), { type: 'access.phone.set', on: true }, 'access.phone')
    expect(answer).toMatchObject({ on: false, problem: { kind: 'unknown' } })
    expect(Object.keys(tailscale.config().Web ?? {})).toHaveLength(left ? 1 : 0)
    expect(String((answer.problem as { message: string }).message).includes('may still be in Tailscale')).toBe(left)
    expect(existsSync(join(garage, DEVICES_FILE))).toBe(false)
  })

  it('a phone can’t turn it on or off, or make codes', async () => {
    const { port, access, tailscale } = await serve({ access: 'on' })
    const paired = await phonePair(port, access().createPairingCode().code)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await typesOf(phone, 2)
    for (const message of [
      { type: 'access.phone.set', on: false },
      { type: 'access.phone.status' },
      { type: 'access.sharing.get' },
      { type: 'access.sharing.set', since: '', change: { allow: 'https://elsewhere.ts.net' } },
    ]) {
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

describe('a phone after the computer sleeps, wakes or restarts', () => {
  it('keeps the computer awake while it’s connected, answers its ping, and lets go once it leaves', async () => {
    let held = 0
    const { port, access } = await serve({ access: 'on', keepAwake: () => (held++, () => void held--) })
    const paired = await phonePair(port, access().createPairingCode().code)
    expect(held).toBe(0)
    const phone = socketTo(port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    await until(() => held === 1, { what: 'the computer held awake' })
    expect(await ask(phone, { type: 'access.ping' }, 'access.pong')).toEqual({ type: 'access.pong' })
    phone.socket.close()
    await until(() => held === 0, { what: 'the computer let go' })
  })

  it('a window’s or the CLI’s socket never holds the computer awake', async () => {
    let held = 0
    const { port } = await serve({ access: 'on', keepAwake: () => (held++, () => void held--) })
    const window = socketTo(port, { token: WINDOW_TOKEN, origin: UI })
    await typesOf(window, 1)
    expect(await ask(window, { type: 'access.ping' }, 'access.pong')).toEqual({ type: 'access.pong' })
    expect(held).toBe(0)
  })

  it('after a restart on the same main folder and port, the same phone gets straight back in, no pairing', async () => {
    const first = await serve({ access: 'on' })
    const paired = await phonePair(first.port, first.access().createPairingCode().code)
    const before = socketTo(first.port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    expect(await before.refused).toBeUndefined()
    await first.close()
    await before.closed
    // Kothar opened again (or the computer restarted): devices.json still has the address and the phone.
    const again = await serve({ garage: first.garage, port: first.port, access: 'saved' })
    expect(again.port).toBe(first.port)
    expect((await call(again.port, 'GET', '/device', { origin: PUBLIC, headers: both(paired) })).status).toBe(200)
    const after = socketTo(again.port, { origin: PUBLIC, headers: cookie(paired.read), protocols: offer(paired.key) })
    expect(await typesOf(after, 2)).toEqual(['hello', 'snapshot'])
  })
})
