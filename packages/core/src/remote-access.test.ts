import { randomBytes } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect as netConnect, type Socket } from 'node:net'
import { networkInterfaces, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import {
  DEVICES_FILE,
  SEEN_FILE,
  PAIR_ATTEMPTS_PER_MINUTE,
  PAIR_ATTEMPTS_PER_MINUTE_ALL,
  PAIRING_CODE_MS,
  handleAccessRequest,
  normalizeCode,
  openRemoteAccess,
  publicOrigin,
  tokenSecret,
  type RemoteAccess,
} from './remote-access.ts'
import { pairingClient } from './pair-route.ts'
import { startServer } from './server.ts'
import { BAD_TOKEN_CLOSE_CODE } from './shared.ts'
import { until } from './test-wait.ts'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  vi.restoreAllMocks()
})

const tempGarage = () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-access-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  return garage
}

function clock(start = 1_000_000) {
  let at = start
  return { now: () => at, advance: (ms: number) => (at += ms) }
}

const open = (garage = tempGarage(), now = clock().now) => ({ garage, access: openRemoteAccess({ garage, app: '0.6.0', name: 'box', now }) })

describe('a phone’s two halves', () => {
  it('acts only with both, reads with the cookie’s half, keeps only hashes, and comes back in a new core', () => {
    const { garage, access } = open()
    const { code } = access.createPairingCode()
    const phone = access.redeemPhone(code, 'iPhone') as { deviceId: string; read: string; key: string }
    expect(phone).toEqual({ deviceId: expect.any(String), read: expect.any(String), key: expect.any(String) })
    expect(access.verifyPhone(phone.read, phone.key)).toBe(phone.deviceId)
    expect(access.verifyRead(phone.read)).toBe(phone.deviceId)
    expect(access.verifyPhone(phone.read, '')).toBeUndefined()
    expect(access.verifyPhone('', phone.key)).toBeUndefined()
    expect(access.verifyPhone(phone.key, phone.read)).toBeUndefined()
    expect(access.verifyPhone(phone.read, phone.key + 'x')).toBeUndefined()
    expect(access.verifyRead(phone.key)).toBeUndefined()
    // A phone is never a device token, nor a device token a phone.
    expect(access.verify(phone.read)).toBeUndefined()
    expect(access.verify(`${phone.read}:${phone.key}`)).toBeUndefined()
    const mac = access.issue('Mac')
    expect(access.verifyRead(mac.token)).toBeUndefined()
    expect(access.verifyPhone(mac.token, '')).toBeUndefined()
    const text = readFileSync(join(garage, DEVICES_FILE), 'utf8')
    expect(text).not.toContain(phone.read)
    expect(text).not.toContain(phone.key)
    const again = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    expect(again.verifyPhone(phone.read, phone.key)).toBe(phone.deviceId)
    expect(JSON.stringify(again.devices())).not.toMatch(/readHash|tokenHash|[0-9a-f]{64}/)
    // Signed out, neither half works, now or after a restart.
    again.revoke(phone.deviceId)
    expect(again.verifyPhone(phone.read, phone.key)).toBeUndefined()
    expect(again.verifyRead(phone.read)).toBeUndefined()
    expect(openRemoteAccess({ garage, app: '0.6.0', name: 'box' }).verifyRead(phone.read)).toBeUndefined()
  })
})

describe('device tokens', () => {
  it('keeps only hashes, at 0600, written whole, and reads them back in a new core', () => {
    const { garage, access } = open()
    const { token, deviceId } = access.issue('My Mac')
    const file = join(garage, DEVICES_FILE)
    expect(statSync(file).mode & 0o777).toBe(0o600)
    const text = readFileSync(file, 'utf8')
    expect(text).not.toContain(token)
    expect(JSON.parse(text).devices[0]).toMatchObject({ id: deviceId, name: 'My Mac', revokedAt: null })
    expect(readdirSync(garage)).toEqual([DEVICES_FILE])
    expect(access.verify(token)).toBe(deviceId)
    expect(statSync(join(garage, SEEN_FILE)).mode & 0o777).toBe(0o600)
    expect(readFileSync(join(garage, SEEN_FILE), 'utf8')).not.toContain(token)
    expect(access.verify(token + 'x')).toBeUndefined()
    expect(access.verify('')).toBeUndefined()
    const again = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    expect(again.verify(token)).toBe(deviceId)
    expect(again.devices()).toEqual([expect.objectContaining({ id: deviceId, name: 'My Mac' })])
    // Lists never carry the token or its hash.
    expect(JSON.stringify(again.devices())).not.toMatch(/tokenHash|[0-9a-f]{64}/)
  })

  it('starts empty without a file, and revokes', () => {
    const { access } = open()
    expect(access.damaged).toBeUndefined()
    expect(access.devices()).toEqual([])
    const a = access.issue('a')
    const b = access.issue('b')
    const signedOut: string[] = []
    access.onRevoke((id) => signedOut.push(id))
    expect(access.revoke(a.deviceId)).toBe(true)
    expect(access.revoke(a.deviceId)).toBe(false)
    expect(signedOut).toEqual([a.deviceId])
    expect(access.verify(a.token)).toBeUndefined()
    expect(access.verify(b.token)).toBe(b.deviceId)
    expect(access.devices().map((d) => d.id)).toEqual([b.deviceId])
  })

  it('renames a device, which stays signed in, and keeps the name in a new core', () => {
    const { garage, access } = open()
    const { code } = access.createPairingCode()
    const phone = access.redeemPhone(code, 'iPhone') as { deviceId: string; read: string; key: string }
    const mac = access.issue('Mac')
    const signedOut = vi.fn()
    access.onRevoke(signedOut)
    expect(access.verifyPhone(phone.read, phone.key)).toBe(phone.deviceId)
    const before = access.devices()
    expect(access.rename(phone.deviceId, '  Kitchen\niPad ')).toBe(true)
    expect(access.devices()).toEqual([{ ...before[0], name: 'Kitchen iPad' }, before[1]])
    expect(access.verifyPhone(phone.read, phone.key)).toBe(phone.deviceId)
    expect(access.verify(mac.token)).toBe(mac.deviceId)
    expect(signedOut).not.toHaveBeenCalled()
    const again = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    expect(again.devices().map((d) => d.name)).toEqual(['Kitchen iPad', 'Mac'])
    expect(again.verifyPhone(phone.read, phone.key)).toBe(phone.deviceId)
  })

  it('keeps the old name for an empty one, cuts a long one, and refuses what it can’t read', () => {
    const { access } = open()
    const { deviceId } = access.issue('Mac')
    const rename = (id: unknown, name: unknown) =>
      handleAccessRequest(access, { kind: 'cli' }, { type: 'access.device.rename', deviceId: id, name } as Parameters<typeof handleAccessRequest>[2])
    const heard = vi.fn()
    access.onChange(heard)
    for (const empty of ['', '   ', '\n\t']) {
      expect(rename(deviceId, empty)).toMatchObject({ type: 'access.devices', renamed: deviceId, devices: [{ name: 'Mac' }] })
    }
    for (const [id, name] of [['nope', 'x'], [undefined, 'x'], [7, 'x'], [{}, 'x'], [deviceId, undefined], [deviceId, 7], [deviceId, null], [deviceId, {}]]) {
      expect(rename(id, name)).toMatchObject({ type: 'access.error', request: 'access.device.rename', message: expect.any(String) })
    }
    expect(access.devices()[0]!.name).toBe('Mac')
    expect(heard).not.toHaveBeenCalled()
    rename(deviceId, 'x'.repeat(500))
    expect(access.devices()[0]!.name).toBe('x'.repeat(100))
    expect(heard).toHaveBeenCalledTimes(1)
  })

  it('marks a device seen in its own file, writing at most once a minute, never rewriting devices.json', () => {
    const time = clock()
    const { garage, access } = open(undefined, time.now)
    const { token, deviceId } = access.issue('a')
    const devicesText = readFileSync(join(garage, DEVICES_FILE), 'utf8')
    const saved = () => JSON.parse(readFileSync(join(garage, SEEN_FILE), 'utf8'))[deviceId]
    access.verify(token)
    expect(saved()).toBe(time.now())
    const first = time.now()
    time.advance(1000)
    access.verify(token)
    expect(access.devices()[0]!.lastSeenAt).toBe(time.now())
    expect(saved()).toBe(first)
    time.advance(60_000)
    access.verify(token)
    expect(saved()).toBe(time.now())
    expect(readFileSync(join(garage, DEVICES_FILE), 'utf8')).toBe(devicesText)
    // A new core reads it back; a damaged hint is no hint, and locks nobody out.
    expect(openRemoteAccess({ garage, app: '0.6.0', name: 'box' }).devices()[0]!.lastSeenAt).toBe(time.now())
    for (const broken of ['', '{', 'null', '[1]', '{"x": "y"}']) {
      writeFileSync(join(garage, SEEN_FILE), broken)
      const again = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
      expect(again.damaged, broken).toBeUndefined()
      expect(again.verify(token), broken).toBe(deviceId)
    }
  })

  it('drops a signed-out device from devices.json, hash and all', () => {
    const { garage, access } = open()
    const a = access.issue('a')
    const b = access.issue('b')
    access.revoke(a.deviceId)
    const text = readFileSync(join(garage, DEVICES_FILE), 'utf8')
    expect(text).not.toContain(a.deviceId)
    expect(JSON.parse(text).devices.map((d: { id: string }) => d.id)).toEqual([b.deviceId])
    // A file that still lists one marked signed out (as this branch first wrote them) lets it in nowhere.
    const marked = JSON.parse(text)
    marked.devices.push({ ...marked.devices[0], id: 'ab'.repeat(8), tokenHash: 'cd'.repeat(32), revokedAt: 5 })
    writeFileSync(join(garage, DEVICES_FILE), JSON.stringify(marked))
    const again = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    expect(again.devices().map((d) => d.id)).toEqual([b.deviceId])
    expect(again.revoke('ab'.repeat(8))).toBe(false)
  })

  it('reads a public routing prefix before one dot and compares only the secret', () => {
    const { access } = open()
    const { token, deviceId } = access.issue('a')
    expect(token).not.toContain('.')
    expect(access.verify(token)).toBe(deviceId)
    expect(access.verify(`r-1_x.${token}`)).toBe(deviceId)
    // The prefix grants nothing.
    // Always a different last character: 32 random bytes end in 'A' one time in sixteen.
    const changed = `${token.slice(0, -1)}${token.endsWith('A') ? 'B' : 'A'}`
    expect(changed).not.toBe(token)
    expect(access.verify(`r-1_x.${changed}`)).toBeUndefined()
    expect(access.verify('r-1_x.')).toBeUndefined()
    for (const bad of [`.${token}`, `${token}.`, `a.b.${token}`, `a.${token}.b`, `bad prefix.${token}`, `a/b.${token}`, `${'a'.repeat(65)}.${token}`, '.']) {
      expect(tokenSecret(bad), bad).toBeUndefined()
      expect(access.verify(bad), bad).toBeUndefined()
    }
    expect(tokenSecret(`${'a'.repeat(64)}.s`)).toBe('s')
  })

  it('lets nobody in from a damaged file, and never rewrites it', () => {
    const { garage, access } = open()
    const { token } = access.issue('a')
    const file = join(garage, DEVICES_FILE)
    for (const broken of ['{"devices": [', '{"devices": [{"id": "x"}]}', '{"devices": [], "publicOrigins": ["http://*"]}', 'null']) {
      writeFileSync(file, broken)
      const damaged = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
      expect(damaged.damaged, broken).toBeTruthy()
      expect(damaged.verify(token)).toBeUndefined()
      expect(damaged.isPublicOrigin('https://box.example.ts.net')).toBe(false)
      expect(() => damaged.issue('b')).toThrow(/Fix or move it/)
      expect(() => damaged.createPairingCode()).toThrow(/Fix or move it/)
      expect(() => damaged.setPublicOrigin('https://box.example.ts.net', true)).toThrow()
      expect(damaged.redeem('KOTHAR-00000-00000', 'b')).toEqual({ error: 'unavailable' })
      expect(readFileSync(file, 'utf8')).toBe(broken)
    }
  })

  it('takes only exact https origins as public', () => {
    expect(publicOrigin('https://box.example.ts.net')).toBe('https://box.example.ts.net')
    expect(publicOrigin('https://box.example.ts.net:8443')).toBe('https://box.example.ts.net:8443')
    for (const bad of ['http://box.example.ts.net', 'https://box.example.ts.net/', 'https://BOX.example.ts.net', 'https://u:p@box.example.ts.net', '*', 'null', 'https://box.example.ts.net:443']) {
      expect(publicOrigin(bad), bad).toBeUndefined()
    }
    const { access } = open()
    access.setPublicOrigin('https://box.example.ts.net', true)
    expect(access.isPublicOrigin('https://box.example.ts.net')).toBe(true)
    expect(access.isPublicOrigin('https://box.example.ts.net.evil.com')).toBe(false)
    access.setPublicOrigin('https://box.example.ts.net', false)
    expect(access.isPublicOrigin('https://box.example.ts.net')).toBe(false)
  })
})

describe('pairing codes', () => {
  it('carries at least 40 random bits, is good once, for ten minutes', () => {
    const time = clock()
    const { access } = open(undefined, time.now)
    const { code, expiresAt } = access.createPairingCode()
    expect(code).toMatch(/^KOTHAR-[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/)
    // 10 characters of a 32-letter alphabet: 50 bits.
    expect(normalizeCode(code)).toHaveLength(10)
    expect(expiresAt).toBe(time.now() + PAIRING_CODE_MS)
    const paired = access.redeem(code.toLowerCase().replace(/-/g, ' '), 'Mac')
    expect(paired).toMatchObject({ deviceId: expect.any(String), token: expect.any(String) })
    expect(access.verify((paired as { token: string }).token)).toBeTruthy()
    expect(access.redeem(code, 'Mac')).toEqual({ error: 'used' })

    const late = access.createPairingCode().code
    time.advance(PAIRING_CODE_MS)
    expect(access.redeem(late, 'Mac')).toEqual({ error: 'expired' })
    expect(access.devices()).toHaveLength(1)
  })

  it('limits redeem attempts per caller, right or wrong', () => {
    const time = clock()
    const { access } = open(undefined, time.now)
    const { code } = access.createPairingCode()
    for (let i = 0; i < PAIR_ATTEMPTS_PER_MINUTE; i++) expect(access.redeem('KOTHAR-00000-00000', 'x', '100.64.0.9')).toEqual({ error: 'bad-code' })
    // Even the right code waits now, from that caller.
    expect(access.redeem(code, 'x', '100.64.0.9')).toEqual({ error: 'slow-down' })
    expect(access.redeemPhone(code, 'x', '100.64.0.9')).toEqual({ error: 'slow-down' })
    time.advance(59_999)
    expect(access.redeem(code, 'x', '100.64.0.9')).toEqual({ error: 'slow-down' })
    time.advance(1)
    expect(access.redeem(code, 'x', '100.64.0.9')).toMatchObject({ token: expect.any(String) })
  })

  it('lets one caller’s tries never block another’s, up to the core’s own limit', () => {
    const time = clock()
    const { access } = open(undefined, time.now)
    const { code } = access.createPairingCode()
    // One caller trying again and again, long after it's told to slow down: none of that uses up the others' room.
    for (let i = 0; i < 100; i++) access.redeem('KOTHAR-00000-00000', 'x', '100.64.0.66')
    expect(access.redeem(code, 'iPhone', '100.64.0.7')).toMatchObject({ token: expect.any(String) })
    // Callers together reach the core's limit; then everyone waits, a caller with tries of its own left too.
    // So far the core counted 6 (5 from .66, 1 from .7); each new caller below stays within its own 5.
    for (let tried = PAIR_ATTEMPTS_PER_MINUTE + 1; tried < PAIR_ATTEMPTS_PER_MINUTE_ALL; tried++) {
      const caller = `100.64.1.${Math.floor(tried / PAIR_ATTEMPTS_PER_MINUTE)}`
      expect(access.redeem('KOTHAR-00000-00000', 'x', caller)).toEqual({ error: 'bad-code' })
    }
    const next = access.createPairingCode().code
    expect(access.redeem(next, 'x', '100.64.2.1')).toEqual({ error: 'slow-down' })
    expect(access.redeem(next, 'x')).toEqual({ error: 'slow-down' })
    time.advance(60_000)
    expect(access.redeem(next, 'x', '100.64.2.1')).toMatchObject({ token: expect.any(String) })
  })
})

// ---- Through the server ----

const UI = 'http://localhost:4318'
const PUBLIC = 'https://box.example.ts.net'
const WINDOW_TOKEN = 'window-token-0123456789'
const CLI_TOKEN = 'cli-token-0123456789'

async function serve(withAccess = true) {
  const garage = tempGarage()
  const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  cleanups.push(() => core.close())
  const access = withAccess ? openRemoteAccess({ garage, app: '0.6.0', name: 'box' }) : undefined
  access?.setPublicOrigin(PUBLIC, true)
  const server = await startServer({ core, port: 0, uiOrigin: UI, token: WINDOW_TOKEN, cliToken: CLI_TOKEN, ...(access && { access }) })
  cleanups.push(() => server.close())
  return { access: access as RemoteAccess, port: server.port, loopback: `http://127.0.0.1:${server.port}`, core, garage }
}

type Opened = { socket: WebSocket; messages: { type: string }[]; raw: string[]; closed: Promise<number>; refused: Promise<number | undefined> }
function socketTo(port: number, token: string | undefined, origin?: string, headers: Record<string, string> = {}): Opened {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/${token === undefined ? '' : `?token=${encodeURIComponent(token)}`}`, {
    ...(origin && { origin }),
    headers,
  })
  const messages: { type: string }[] = []
  const raw: string[] = []
  socket.on('message', (data) => {
    raw.push(String(data))
    messages.push(JSON.parse(String(data)))
  })
  socket.on('error', () => {})
  const closed = new Promise<number>((resolve) => socket.on('close', (code) => resolve(code)))
  const refused = new Promise<number | undefined>((resolve) => {
    socket.on('unexpected-response', (_request, response) => resolve(response.statusCode))
    socket.on('open', () => resolve(undefined))
  })
  cleanups.push(() => socket.terminate())
  return { socket, messages, raw, closed, refused }
}

// A WebSocket client by hand that never answers a close frame (ws's own client always does), to see what the server
// does with a device that keeps talking after it's signed out.
type Raw = { frames: { opcode: number; data: Buffer }[]; ended: Promise<void>; sendText: (text: string) => void; socket: Socket }
async function rawSocketTo(port: number, token: string, origin: string): Promise<Raw> {
  const socket = netConnect({ host: '127.0.0.1', port })
  cleanups.push(() => void socket.destroy())
  const frames: Raw['frames'] = []
  const ended = new Promise<void>((resolve) => socket.once('close', () => resolve()))
  socket.on('error', () => {})
  await new Promise((resolve) => socket.once('connect', resolve))
  socket.write(
    `GET /?token=${encodeURIComponent(token)} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
      `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`,
  )
  let buffer = Buffer.alloc(0)
  let upgraded = false
  socket.on('data', (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk])
    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      upgraded = true
      buffer = buffer.subarray(end + 4)
    }
    // Server frames are never masked.
    for (;;) {
      if (buffer.length < 2) return
      let length = buffer[1]! & 0x7f
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) return
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) return
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      if (buffer.length < at + length) return
      frames.push({ opcode: buffer[0]! & 0x0f, data: buffer.subarray(at, at + length) })
      buffer = buffer.subarray(at + length)
    }
  })
  const sendText = (text: string) => {
    const payload = Buffer.from(text)
    const mask = randomBytes(4)
    const head =
      payload.length < 126
        ? Buffer.from([0x81, 0x80 | payload.length])
        : Buffer.from([0x81, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
    socket.write(Buffer.concat([head, mask, payload.map((byte, i) => byte ^ mask[i % 4]!)]))
  }
  return { frames, ended, sendText, socket }
}
const textFrames = (raw: Raw) => raw.frames.filter((f) => f.opcode === 1).map((f) => JSON.parse(String(f.data)) as { type: string })

const firstTypes = async (opened: Opened, count: number) => {
  await until(() => opened.messages.length >= count, { what: `${count} messages` })
  return opened.messages.slice(0, count).map((m) => m.type)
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
const pairCall = (port: number, origin: string | undefined, body: unknown, headers: Record<string, string> = {}) =>
  call(port, 'POST', '/pair', { ...(origin && { origin }), headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })

// Every HTTP route that checks a token; nothing they name exists. cors: its not-found answer names an Origin.
const ROUTES = (token: string) => {
  const t = encodeURIComponent(token)
  return [
    { method: 'GET', path: `/chats/nope/attachments/x.png?token=${t}`, cors: false },
    { method: 'GET', path: `/chats/nope/image?path=x.png&token=${t}`, cors: true },
    { method: 'GET', path: `/chats/nope/file?path=x.pdf&token=${t}`, cors: true },
    { method: 'GET', path: `/extensions/nope/files?path=x.png&token=${t}`, cors: false },
    { method: 'GET', path: `/fonts?token=${t}`, cors: true },
    { method: 'DELETE', path: `/uploads/${'0'.repeat(32)}?token=${t}`, cors: true },
  ]
}

describe('the server with remote access', () => {
  it('without access, answers exactly as before: no hello, no pairing, no descriptor', async () => {
    const { port, loopback } = await serve(false)
    const window = socketTo(port, WINDOW_TOKEN, UI)
    expect(await firstTypes(window, 1)).toEqual(['snapshot'])
    // access.* goes to the core like any message, which doesn't know it.
    window.socket.send(JSON.stringify({ type: 'access.pairing.create' }))
    await until(() => window.messages.some((m) => m.type === 'error' || m.type.startsWith('access.')), { what: 'an answer' })
    expect(window.messages.some((m) => m.type.startsWith('access.'))).toBe(false)
    const cli = socketTo(port, CLI_TOKEN)
    expect(await firstTypes(cli, 1)).toEqual(['snapshot'])
    expect(await socketTo(port, WINDOW_TOKEN, loopback).refused).toBe(403)
    expect(await socketTo(port, WINDOW_TOKEN, PUBLIC).refused).toBe(403)
    // No UI folder: these fall through to the UI route as before.
    expect((await call(port, 'GET', '/.well-known/kothar')).status).toBe(426)
    expect((await pairCall(port, loopback, { code: 'x', device: 'y' })).status).toBe(426)
    // The window's token still opens every route, its Origin named in CORS.
    for (const route of ROUTES(WINDOW_TOKEN)) {
      const answer = await call(port, route.method, route.path, { origin: UI })
      expect(answer.status, route.path).not.toBe(401)
      if (route.cors) expect(answer.headers['access-control-allow-origin'], route.path).toBe(UI)
    }
  })

  it("still listens on loopback only: this computer's other addresses refuse", async () => {
    const { port } = await serve()
    const others = Object.values(networkInterfaces()).flat().filter((a) => a && !a.internal).map((a) => a!.address)
    for (const host of others) {
      const outcome = await new Promise<string>((resolve) => {
        const socket = netConnect({ host, port })
        socket.once('connect', () => (socket.destroy(), resolve('connected')))
        socket.once('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'))
      })
      expect(outcome, host).not.toBe('connected')
    }
  })

  it('greets a device from its public origin or the loopback origin with hello, then the snapshot; others get no hello', async () => {
    const { access, port, loopback } = await serve()
    const { token } = access.issue('Mac')
    for (const origin of [PUBLIC, loopback]) {
      const device = socketTo(port, token, origin)
      expect(await firstTypes(device, 2)).toEqual(['hello', 'snapshot'])
      expect(device.messages[0]).toEqual({ type: 'hello', app: '0.6.0', protocol: 1, min: 1 })
    }
    expect(await firstTypes(socketTo(port, WINDOW_TOKEN, UI), 1)).toEqual(['snapshot'])
    expect(await firstTypes(socketTo(port, CLI_TOKEN), 1)).toEqual(['snapshot'])
  })

  it('refuses a foreign origin even with a good token, and any origin without one', async () => {
    const { access, port, loopback } = await serve()
    const { token } = access.issue('Mac')
    for (const origin of ['https://evil.example', 'https://box.example.ts.net.evil.example', 'http://box.example.ts.net', 'http://localhost:4317', 'null']) {
      expect(await socketTo(port, token, origin).refused, origin).toBe(403)
      expect((await call(port, 'GET', `/chats/nope/image?path=x&token=${token}`, { origin })).status, origin).toBe(401)
    }
    for (const origin of [PUBLIC, loopback, UI, undefined]) {
      for (const given of [undefined, '', 'wrong']) {
        const s = socketTo(port, given, origin)
        expect(await s.closed, `${origin} ${given}`).toBe(BAD_TOKEN_CLOSE_CODE)
        expect(s.messages).toEqual([])
      }
    }
    // A device token never works without an Origin, where only the CLI's does.
    expect(await socketTo(port, token).closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it("never takes the window's or the CLI's token from a public origin, on the socket or any route", async () => {
    const { port, loopback } = await serve()
    for (const given of [WINDOW_TOKEN, CLI_TOKEN]) {
      const s = socketTo(port, given, PUBLIC)
      expect(await s.closed).toBe(BAD_TOKEN_CLOSE_CODE)
      expect(s.messages).toEqual([])
      for (const route of ROUTES(given)) {
        expect((await call(port, route.method, route.path, { origin: PUBLIC })).status, `${given} ${route.path}`).toBe(401)
      }
    }
    // Uploads take the window's token only from the window's Origin.
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}?token=${WINDOW_TOKEN}`, { origin: loopback })).status).toBe(401)
    expect((await call(port, 'DELETE', `/uploads/${'0'.repeat(32)}?token=${WINDOW_TOKEN}`, { origin: UI })).status).toBe(204)
  })

  it('opens every route to a device, naming its own Origin in CORS, and closes them all the moment it is signed out', async () => {
    const { access, port, loopback } = await serve()
    const { token, deviceId } = access.issue('Mac')
    const other = access.issue('Phone')
    const live = socketTo(port, token, PUBLIC)
    await firstTypes(live, 2)
    const bystander = socketTo(port, other.token, PUBLIC)
    await firstTypes(bystander, 2)
    for (const origin of [PUBLIC, loopback]) {
      for (const route of ROUTES(`route.${token}`)) {
        const answer = await call(port, route.method, route.path, { origin })
        expect(answer.status, route.path).not.toBe(401)
        if (route.cors) expect(answer.headers['access-control-allow-origin'], route.path).toBe(origin)
      }
    }
    // A preflight from the public origin is answered with it, never *.
    const preflight = await call(port, 'OPTIONS', '/uploads', { origin: PUBLIC })
    expect(preflight.headers['access-control-allow-origin']).toBe(PUBLIC)
    expect((await call(port, 'OPTIONS', '/uploads', { origin: 'https://evil.example' })).headers['access-control-allow-origin']).toBe(UI)

    access.revoke(deviceId)
    expect(await live.closed).toBe(BAD_TOKEN_CLOSE_CODE)
    expect(await socketTo(port, token, PUBLIC).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    for (const origin of [PUBLIC, loopback]) {
      for (const route of ROUTES(token)) expect((await call(port, route.method, route.path, { origin })).status, route.path).toBe(401)
    }
    expect(bystander.socket.readyState).toBe(WebSocket.OPEN)
  })

  it('drops everything a signed-out device sends, even one that never answers the close, and cuts it off soon', async () => {
    const { access, port, core } = await serve()
    const mac = access.issue('Mac')
    const phone = access.issue('Phone')
    const raw = await rawSocketTo(port, mac.token, PUBLIC)
    await until(() => textFrames(raw).length >= 2, { what: 'hello and snapshot' })
    const bystander = socketTo(port, phone.token, PUBLIC)
    await firstTypes(bystander, 2)
    const window = socketTo(port, WINDOW_TOKEN, UI)
    await firstTypes(window, 1)
    const workFolder = core.workFolder()
    const handled = vi.spyOn(core, 'handle')

    access.revoke(mac.deviceId)
    await until(() => raw.frames.some((f) => f.opcode === 8), { what: 'the close frame' })
    expect(raw.frames.find((f) => f.opcode === 8)!.data.readUInt16BE(0)).toBe(BAD_TOKEN_CLOSE_CODE)
    // It ignores the close and goes on: a command for the core, and signing out the other device.
    raw.sendText(JSON.stringify({ type: 'workFolder.set', path: join(tempGarage(), 'stolen') }))
    raw.sendText(JSON.stringify({ type: 'access.device.revoke', deviceId: phone.deviceId }))
    raw.sendText(JSON.stringify({ type: 'access.devices.list' }))
    // ws alone would hand those on for 30 s; the server cuts the socket well inside this wait.
    await raw.ended
    expect(handled).not.toHaveBeenCalled()
    expect(core.workFolder()).toEqual(workFolder)
    expect(access.devices().map((d) => d.id)).toEqual([phone.deviceId])
    expect(textFrames(raw).filter((m) => m.type.startsWith('access.'))).toEqual([])
    // The other device's socket and the window's are untouched and still answered.
    expect(bystander.socket.readyState).toBe(WebSocket.OPEN)
    expect(window.socket.readyState).toBe(WebSocket.OPEN)
    const before = bystander.messages.length
    bystander.socket.send(JSON.stringify({ type: 'access.devices.list' }))
    await until(() => bystander.messages.slice(before).some((m) => m.type === 'access.devices'), { what: 'the list' })
  })

  it('answers a device that signs itself out, even one that never answers the close, then cuts it off', async () => {
    const { access, port } = await serve()
    const mac = access.issue('Mac')
    const other = access.issue('Phone')
    const raw = await rawSocketTo(port, mac.token, PUBLIC)
    await until(() => textFrames(raw).length >= 2, { what: 'hello and snapshot' })
    raw.sendText(JSON.stringify({ type: 'access.device.revoke', deviceId: mac.deviceId }))
    await raw.ended
    const replies = textFrames(raw).filter((m) => m.type.startsWith('access.'))
    expect(replies).toEqual([{ type: 'access.devices', devices: [expect.objectContaining({ id: other.deviceId })], publicOrigins: [PUBLIC] }])
    // The reply came before the close.
    const order = raw.frames.map((f) => f.opcode)
    expect(order.lastIndexOf(1)).toBeLessThan(order.indexOf(8))
  })

  it('pairs once per code, even when two redeems arrive together', async () => {
    const { access, port, loopback } = await serve()
    const { code } = access.createPairingCode()
    const answers = await Promise.all([pairCall(port, PUBLIC, { code, device: 'A' }), pairCall(port, loopback, { code, device: 'B' })])
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400])
    const won = JSON.parse(answers.find((a) => a.status === 200)!.body)
    expect(JSON.parse(answers.find((a) => a.status === 400)!.body)).toEqual({ error: 'used' })
    expect(answers.find((a) => a.status === 200)!.headers['cache-control']).toBe('no-store')
    expect(access.devices()).toHaveLength(1)
    const device = socketTo(port, won.token, PUBLIC)
    expect(await firstTypes(device, 2)).toEqual(['hello', 'snapshot'])
  })

  it('counts pairing tries by the tailnet address Serve forwards, so one device can’t keep another from pairing', async () => {
    const { access, port, loopback } = await serve()
    const from = (address: string) => ({ 'x-forwarded-for': address })
    for (let i = 0; i < PAIR_ATTEMPTS_PER_MINUTE; i++) {
      expect((await pairCall(port, PUBLIC, { code: 'KOTHAR-00000-00000', device: 'x' }, from('100.64.0.66'))).status).toBe(400)
    }
    const { code } = access.createPairingCode()
    const blocked = await pairCall(port, PUBLIC, { code, device: 'x' }, from('100.64.0.66'))
    expect(blocked.status).toBe(429)
    expect(JSON.parse(blocked.body)).toEqual({ error: 'slow-down' })
    // Another device on the tailnet pairs all the same, and so does an SSH tunnel's caller (no address: its own count).
    expect((await pairCall(port, PUBLIC, { code, device: 'iPhone' }, from('100.64.0.7'))).status).toBe(200)
    expect((await pairCall(port, loopback, { code: access.createPairingCode().code, device: 'Mac' })).status).toBe(200)
  })

  it('reads a caller only from a single address in X-Forwarded-For', () => {
    const of = (value?: string) => pairingClient({ headers: value === undefined ? {} : { 'x-forwarded-for': value } })
    expect(of('100.64.0.7')).toBe('100.64.0.7')
    expect(of('fd7a:115c:a1e0::1')).toBe('fd7a:115c:a1e0::1')
    expect(of()).toBe('')
    expect(of('100.64.0.7, 100.64.0.8')).toBe('')
    expect(of('box.example.ts.net')).toBe('')
  })

  it('refuses a pairing from a foreign or missing Origin, a big body, or anything but JSON', async () => {
    const { access, port } = await serve()
    const { code } = access.createPairingCode()
    expect((await pairCall(port, 'https://evil.example', { code, device: 'x' })).status).toBe(403)
    expect((await pairCall(port, undefined, { code, device: 'x' })).status).toBe(403)
    expect((await pairCall(port, PUBLIC, { code, device: 'x'.repeat(5000) })).status).toBe(413)
    expect((await call(port, 'POST', '/pair', { origin: PUBLIC, headers: { 'content-type': 'text/plain' }, body: JSON.stringify({ code }) })).status).toBe(415)
    expect((await call(port, 'GET', '/pair', { origin: PUBLIC })).status).toBe(405)
    expect((await pairCall(port, PUBLIC, 'nope')).status).toBe(400)
    // None of those spent the code.
    expect((await pairCall(port, PUBLIC, { code, device: 'x' })).status).toBe(200)
  })

  it('describes itself without secrets, to its own origins only', async () => {
    const { access, port } = await serve()
    access.issue('Mac')
    const answer = await call(port, 'GET', '/.well-known/kothar', { origin: PUBLIC })
    expect(JSON.parse(answer.body)).toEqual({ app: '0.6.0', protocol: 1, min: 1, name: 'box', pairing: 'code' })
    expect(answer.headers['access-control-allow-origin']).toBe(PUBLIC)
    expect((await call(port, 'GET', '/.well-known/kothar')).status).toBe(200)
    expect((await call(port, 'GET', '/.well-known/kothar', { origin: 'https://evil.example' })).status).toBe(403)
  })

  it('answers access requests to the asking socket only, by who asks, and never logs a code or token', async () => {
    const logged: string[] = []
    for (const level of ['log', 'error', 'warn', 'info', 'debug'] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(' ')))
    }
    const { access, port, core } = await serve()
    const watching = socketTo(port, WINDOW_TOKEN, UI)
    await firstTypes(watching, 1)
    const cli = socketTo(port, CLI_TOKEN)
    await firstTypes(cli, 1)
    const ask = async (who: Opened, message: object) => {
      const before = who.messages.length
      who.socket.send(JSON.stringify(message))
      await until(() => who.messages.slice(before).some((m) => m.type.startsWith('access.')), { what: 'an access reply' })
      return who.messages.slice(before).find((m) => m.type.startsWith('access.')) as Record<string, unknown> & { type: string }
    }
    const issued = await ask(cli, { type: 'access.device.issue', name: 'Mac' })
    expect(issued).toMatchObject({ type: 'access.device.issued', token: expect.any(String), deviceId: expect.any(String) })
    const pairing = await ask(cli, { type: 'access.pairing.create' })
    expect(pairing).toMatchObject({ type: 'access.pairing', code: expect.stringMatching(/^KOTHAR-/) })
    expect(await ask(watching, { type: 'access.pairing.create' })).toMatchObject({ type: 'access.pairing' })
    expect(await ask(watching, { type: 'access.origin.set', origin: 'https://other.example.ts.net' })).toMatchObject({
      type: 'access.devices',
      publicOrigins: [PUBLIC, 'https://other.example.ts.net'],
    })

    // A device may list and sign out, nothing more.
    const device = socketTo(port, issued.token as string, PUBLIC)
    await firstTypes(device, 2)
    for (const type of ['access.pairing.create', 'access.device.issue', 'access.device.rename', 'access.origin.set']) {
      expect(await ask(device, { type, name: 'x', deviceId: issued.deviceId, origin: 'https://evil.example' }), type).toMatchObject({ type: 'access.error', request: type })
    }
    expect(access.isPublicOrigin('https://evil.example')).toBe(false)
    expect(await ask(device, { type: 'access.devices.list' })).toMatchObject({ type: 'access.devices', devices: [expect.objectContaining({ name: 'Mac' })] })

    // A broadcast reaches every socket meanwhile; the secrets must not ride along.
    const seen = watching.messages.length
    core.handle({ type: 'workFolder.set', path: join(tempGarage(), 'work') }, () => {})
    await until(() => watching.messages.length > seen, { what: 'a broadcast' })
    const secrets = [issued.token as string, pairing.code as string]
    for (const other of [watching, device]) for (const secret of secrets) expect(other.raw.join('\n')).not.toContain(secret)
    for (const secret of secrets) expect(logged.join('\n')).not.toContain(secret)

    // Signing itself out: the reply arrives, then the socket closes.
    const own = await ask(device, { type: 'access.device.revoke', deviceId: issued.deviceId })
    expect(own).toMatchObject({ type: 'access.devices', devices: [] })
    expect(await device.closed).toBe(BAD_TOKEN_CLOSE_CODE)
  })

  it('a rename reaches every window of this computer, and the device stays connected', async () => {
    const { access, port } = await serve()
    const { token, deviceId } = access.issue('iPhone')
    const windows = [socketTo(port, WINDOW_TOKEN, UI), socketTo(port, WINDOW_TOKEN, UI)]
    for (const one of windows) await firstTypes(one, 1)
    const device = socketTo(port, token, PUBLIC)
    await firstTypes(device, 2)
    windows[0]!.socket.send(JSON.stringify({ type: 'access.device.rename', deviceId, name: 'Kitchen iPad' }))
    const lists = (one: Opened) => (one.messages as { type: string; renamed?: string; devices?: { name: string }[] }[]).filter((m) => m.type === 'access.devices' && m.devices?.[0]?.name === 'Kitchen iPad')
    for (const one of windows) await until(() => lists(one).length > 0, { what: 'the new name' })
    // Only the window that asked is told its rename was answered.
    await until(() => lists(windows[0]!).some((m) => m.renamed === deviceId), { what: 'the answer' })
    expect(lists(windows[1]!).some((m) => m.renamed)).toBe(false)
    // The device's own socket still answers, and hears nothing of it.
    device.socket.send(JSON.stringify({ type: 'access.ping' }))
    await until(() => device.messages.some((m) => m.type === 'access.pong'), { what: 'the device still connected' })
    expect(device.messages.some((m) => m.type === 'access.devices')).toBe(false)
  })

  it('ignores Tailscale identity headers completely', async () => {
    const { access, port, loopback } = await serve()
    const forged = { 'tailscale-user-login': 'owner@example.com', 'tailscale-user-name': 'Owner', 'tailscale-user-profile-pic': 'x' }
    for (const origin of [PUBLIC, loopback]) {
      expect(await socketTo(port, undefined, origin, forged).closed).toBe(BAD_TOKEN_CLOSE_CODE)
      expect(await socketTo(port, WINDOW_TOKEN, PUBLIC, forged).closed).toBe(BAD_TOKEN_CLOSE_CODE)
      expect((await call(port, 'GET', '/chats/nope/image?path=x', { origin, headers: forged })).status).toBe(401)
      expect(JSON.parse((await pairCall(port, origin, { code: 'KOTHAR-00000-00000', device: 'x' }, forged)).body)).toEqual({ error: 'bad-code' })
    }
    expect(access.devices()).toEqual([])
  })

  it('lets no device in while devices.json is damaged, and leaves the file as it was', async () => {
    const garage = tempGarage()
    const before = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    before.setPublicOrigin(PUBLIC, true)
    const { token } = before.issue('Mac')
    const file = join(garage, DEVICES_FILE)
    const broken = readFileSync(file, 'utf8').slice(0, -10)
    writeFileSync(file, broken)
    const core = openCore({ garage, adapters: [createFakeAdapter(undefined, 0)], defaultEngine: 'fake', machine: sandboxingMachine })
    cleanups.push(() => core.close())
    const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
    const server = await startServer({ core, port: 0, uiOrigin: UI, token: WINDOW_TOKEN, access })
    cleanups.push(() => server.close())
    const loopback = `http://127.0.0.1:${server.port}`
    expect(await socketTo(server.port, token, PUBLIC).refused).toBe(403)
    expect(await socketTo(server.port, token, loopback).closed).toBe(BAD_TOKEN_CLOSE_CODE)
    for (const route of ROUTES(token)) expect((await call(server.port, route.method, route.path, { origin: loopback })).status).toBe(401)
    expect((await pairCall(server.port, loopback, { code: 'KOTHAR-00000-00000', device: 'x' })).status).toBe(503)
    // The window still works: the damage is only the door for other computers.
    expect(await firstTypes(socketTo(server.port, WINDOW_TOKEN, UI), 1)).toEqual(['snapshot'])
    expect(readFileSync(file, 'utf8')).toBe(broken)
  })
})
