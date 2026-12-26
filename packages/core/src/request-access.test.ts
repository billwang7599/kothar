// Who may do what on the core's door, as one table: which Origin, with which credential, may read a picture or a file
// over HTTP, act over HTTP (an upload), and open the socket. Asked of the real server (server.ts), with a stand-in core.
// A new way in needs a row here.
import { mkdtempSync, rmSync } from 'node:fs'
import { request as httpRequest } from 'node:http'
import { connect, createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import type { Core } from './core.ts'
import { openRemoteAccess, type PhoneRedeemed, type RemoteAccess } from './remote-access.ts'
import { startServer } from './server.ts'
import { DEVICE_KEY_HEADER, DEVICE_PROTOCOL } from './shared.ts'

const UI = 'http://localhost:4318'
const PUBLIC = 'https://box.example.ts.net'
const REMOVED = 'https://old.example.ts.net'
const FOREIGN = 'https://evil.example'
const WINDOW = 'window-token-0123456789'
const CLI = 'cli-token-0123456789'

type Asking = { origin?: string; token?: string; cookie?: string; key?: string }
type Door = { port: number; loopback: string; ui: string; access: RemoteAccess; mac: string; phone: PhoneRedeemed; other: PhoneRedeemed; close: () => Promise<void> }

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as AddressInfo
      probe.close(() => resolve(port))
    })
  })

// `opened`: whether other computers have a way in at all. `sharing`: whether the Tailscale address is allowed.
// `packaged`: the window's page comes from this core, as in the app.
async function openDoor({ opened = true, sharing = true, packaged = false } = {}): Promise<Door> {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-request-access-'))
  let now = 1_000_000
  const access = openRemoteAccess({ garage, app: '0.0.0', name: 'box', now: () => ++now })
  access.setPublicOrigin(REMOVED, true)
  access.setPublicOrigin(REMOVED, false)
  if (sharing) access.setPublicOrigin(PUBLIC, true)
  const own: Record<string, unknown> = {
    startupProblems: () => [],
    serveMcp: () => async (_request: unknown, response: { writeHead: (status: number) => { end: () => void } }) => response.writeHead(200).end(),
    chatImage: () => undefined,
  }
  const core = new Proxy(own, { get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : () => []) })
  const port = packaged ? await freePort() : 0
  const ui = packaged ? `http://127.0.0.1:${port}` : UI
  const server = await startServer({ core: core as unknown as Core, port, uiOrigin: ui, token: WINDOW, cliToken: CLI, ...(opened && { access }) })
  const pairPhone = (name: string) => access.redeemPhone(access.createPairingCode().code, name) as PhoneRedeemed
  return {
    port: server.port,
    loopback: `http://127.0.0.1:${server.port}`,
    ui,
    access,
    mac: access.issue('Mac').token,
    phone: pairPhone('Phone'),
    other: pairPhone('Other'),
    close: async () => {
      await server.close()
      rmSync(garage, { recursive: true, force: true })
    },
  }
}

type Answer = { status: number; headers: Record<string, string | string[] | undefined>; body: string }
const call = (port: number, method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
  new Promise<Answer>((resolve, reject) => {
    const req = httpRequest({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = ''
      res.on('data', (chunk) => (text += chunk))
      res.on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body: text }))
    })
    req.on('error', reject)
    req.end(body)
  })

const lastSeen = (access: RemoteAccess) => Math.max(...access.devices().map((d) => d.lastSeenAt ?? 0))
const query = (asking: Asking) => (asking.token === undefined ? '' : `token=${encodeURIComponent(asking.token)}`)
const headersOf = ({ origin, cookie }: Asking) => ({
  ...(origin !== undefined && { origin }),
  ...(cookie && { cookie: `__Host-kothar-device=${cookie}` }),
})
const withKey = (asking: Asking) => ({ ...headersOf(asking), ...(asking.key && { [DEVICE_KEY_HEADER]: asking.key }) })

// Who the server took an HTTP request to be, or the status it refused with. A device's request marks it as seen.
async function http(door: Door, method: string, path: string, asking: Asking) {
  const before = lastSeen(door.access)
  const { status } = await call(door.port, method, `${path}?${query(asking)}`, withKey(asking))
  if (status === 401 || status === 403) return status
  return lastSeen(door.access) > before ? 'device' : 'window'
}
const read = (door: Door, asking: Asking) => http(door, 'GET', '/chats/c/image', asking)
const act = (door: Door, asking: Asking) => http(door, 'DELETE', `/uploads/${'0'.repeat(32)}`, asking)

// Who the server took a socket to be, or how it refused: 403 before it opened, 4401 after.
async function socket(door: Door, asking: Asking) {
  const ws = new WebSocket(`ws://127.0.0.1:${door.port}/?${query(asking)}`, asking.key ? [DEVICE_PROTOCOL, asking.key] : [], { headers: headersOf(asking) })
  const types: string[] = []
  try {
    return await new Promise<string | number>((resolve, reject) => {
      ws.on('error', reject)
      ws.on('unexpected-response', (_request, response) => resolve(response.statusCode!))
      ws.on('close', (code) => resolve(code))
      ws.on('message', (data) => {
        const { type } = JSON.parse(String(data)) as { type: string }
        types.push(type)
        if (type === 'hello') return resolve('device')
        if (type === 'snapshot') {
          // Only this computer's own windows hear that the paired devices changed.
          door.access.setPublicOrigin(REMOVED, false)
          ws.send(JSON.stringify({ type: 'access.ping' }))
        }
        if (type === 'access.pong') resolve(types.includes('access.devices') ? 'window' : 'cli')
      })
    })
  } finally {
    ws.on('error', () => {})
    ws.terminate()
  }
}
const outcomes = async (door: Door, asking: Asking) => [await read(door, asking), await act(door, asking), await socket(door, asking)]

type Outcome = [read: string | number, act: string | number, socket: string | number]
type Row = { what: string; asking: (door: Door) => Asking; is: Outcome; closed?: Outcome }

// With the Tailscale address allowed. `closed`: what differs while other computers have no way in at all, where every
// Origin but the window's is a stranger's.
const DEVICE: Outcome = ['device', 'device', 'device']
const REFUSED: Outcome = [401, 401, 4401]
const STRANGER: Outcome = [401, 403, 403]
const ROWS: Row[] = [
  // This computer's own window and CLI.
  { what: 'the window, its token', asking: (d) => ({ origin: d.ui, token: WINDOW }), is: ['window', 'window', 'window'] },
  { what: 'the window, the CLI’s token', asking: (d) => ({ origin: d.ui, token: CLI }), is: REFUSED },
  { what: 'the window, a device token', asking: (d) => ({ origin: d.ui, token: d.mac }), is: REFUSED },
  { what: 'the window, a phone’s two halves', asking: (d) => ({ origin: d.ui, cookie: d.phone.read, key: d.phone.key }), is: REFUSED },
  { what: 'no Origin, the window’s token', asking: () => ({ token: WINDOW }), is: ['window', 403, 4401] },
  { what: 'no Origin, the CLI’s token', asking: () => ({ token: CLI }), is: [401, 403, 'cli'] },
  { what: 'no Origin, nothing', asking: () => ({}), is: [401, 403, 4401] },
  // A device that names no Origin: only a phone's cookie, and only to read.
  { what: 'no Origin, a device token', asking: (d) => ({ token: d.mac }), is: [401, 403, 4401] },
  { what: 'no Origin, a cookie', asking: (d) => ({ cookie: d.phone.read }), is: ['device', 403, 4401], closed: [401, 403, 4401] },
  { what: 'no Origin, a cookie and its key', asking: (d) => ({ cookie: d.phone.read, key: d.phone.key }), is: ['device', 403, 4401], closed: [401, 403, 4401] },
  { what: 'no Origin, a wrong token and a cookie', asking: (d) => ({ token: 'wrong', cookie: d.phone.read }), is: [401, 403, 4401] },
  // Strangers. The window's token reads from anywhere, as an <img> sends no Origin or a sandboxed page's null.
  { what: 'another site, the window’s token', asking: () => ({ origin: FOREIGN, token: WINDOW }), is: ['window', 403, 403] },
  { what: 'a null Origin, the window’s token', asking: () => ({ origin: 'null', token: WINDOW }), is: ['window', 403, 403] },
  { what: 'another site, the CLI’s token', asking: () => ({ origin: FOREIGN, token: CLI }), is: STRANGER },
  { what: 'another site, a device token', asking: (d) => ({ origin: FOREIGN, token: d.mac }), is: STRANGER },
  { what: 'a null Origin, a device token', asking: (d) => ({ origin: 'null', token: d.mac }), is: STRANGER },
  { what: 'another site, a phone’s two halves', asking: (d) => ({ origin: FOREIGN, cookie: d.phone.read, key: d.phone.key }), is: STRANGER },
  { what: 'an address no longer allowed, a device token', asking: (d) => ({ origin: REMOVED, token: d.mac }), is: STRANGER },
  { what: 'an address no longer allowed, a phone’s two halves', asking: (d) => ({ origin: REMOVED, cookie: d.phone.read, key: d.phone.key }), is: STRANGER },
  // The Tailscale address: devices only.
  { what: 'the Tailscale address, the window’s token', asking: () => ({ origin: PUBLIC, token: WINDOW }), is: REFUSED, closed: ['window', 403, 403] },
  { what: 'the Tailscale address, the CLI’s token', asking: () => ({ origin: PUBLIC, token: CLI }), is: REFUSED, closed: STRANGER },
  { what: 'the Tailscale address, a device token', asking: (d) => ({ origin: PUBLIC, token: d.mac }), is: DEVICE, closed: STRANGER },
  { what: 'the Tailscale address, a cookie alone', asking: (d) => ({ origin: PUBLIC, cookie: d.phone.read }), is: ['device', 401, 4401], closed: STRANGER },
  { what: 'the Tailscale address, a cookie and its key', asking: (d) => ({ origin: PUBLIC, cookie: d.phone.read, key: d.phone.key }), is: DEVICE, closed: STRANGER },
  { what: 'the Tailscale address, a key alone', asking: (d) => ({ origin: PUBLIC, key: d.phone.key }), is: REFUSED, closed: STRANGER },
  // The cookie is good by itself for reading, whatever key comes with it.
  { what: 'the Tailscale address, two phones’ halves', asking: (d) => ({ origin: PUBLIC, cookie: d.phone.read, key: d.other.key }), is: ['device', 401, 4401], closed: STRANGER },
  { what: 'the Tailscale address, a wrong token and both halves', asking: (d) => ({ origin: PUBLIC, token: 'wrong', cookie: d.phone.read, key: d.phone.key }), is: REFUSED, closed: STRANGER },
  // This core's own address, where an SSH tunnel arrives.
  { what: 'the core’s own address, the window’s token', asking: (d) => ({ origin: d.loopback, token: WINDOW }), is: ['window', 401, 4401], closed: ['window', 403, 403] },
  { what: 'the core’s own address, the CLI’s token', asking: (d) => ({ origin: d.loopback, token: CLI }), is: REFUSED, closed: STRANGER },
  { what: 'the core’s own address, a device token', asking: (d) => ({ origin: d.loopback, token: d.mac }), is: DEVICE, closed: STRANGER },
  { what: 'the core’s own address, a cookie', asking: (d) => ({ origin: d.loopback, cookie: d.phone.read }), is: REFUSED, closed: STRANGER },
  { what: 'the core’s own address, a cookie and its key', asking: (d) => ({ origin: d.loopback, cookie: d.phone.read, key: d.phone.key }), is: REFUSED, closed: STRANGER },
]

// The same rows with every known caller refused: what's left when the credential is no good.
const refused = (is: Outcome): Outcome => is.map((who, i) => (typeof who === 'number' ? who : i === 2 ? 4401 : 401)) as Outcome

describe('who may read, act and open the socket', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor()))
  afterAll(() => door.close())

  it.each(ROWS)('$what', async ({ asking, is }) => {
    expect(await outcomes(door, asking(door))).toEqual(is)
  })

  it.each(ROWS.filter((row) => row.asking.toString().includes('token')))('with a routing id before the token: $what', async ({ asking, is }) => {
    const asked = asking(door)
    // Only a device token may carry one.
    const expected = asked.token === door.mac ? is : refused(is)
    expect(await outcomes(door, { ...asked, token: `route.${asked.token}` })).toEqual(expected)
  })

  it.each(ROWS.filter((row) => row.asking.toString().includes('token')))('with an empty token: $what', async ({ asking, is }) => {
    // Empty is as good as none: a wrong token beside a phone's halves no longer spoils them.
    const { token: _token, ...rest } = asking(door)
    expect(await outcomes(door, { ...rest, token: '' })).toEqual(await outcomes(door, rest))
    if (!rest.cookie) expect(await outcomes(door, { ...rest, token: '' })).toEqual(refused(is))
  })
})

describe('while the Tailscale address isn’t allowed', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor({ sharing: false })))
  afterAll(() => door.close())

  it.each(ROWS)('$what', async ({ what, asking, is, closed }) => {
    const { origin } = asking(door)
    // Its own address still takes devices (an SSH tunnel); the Tailscale one is a stranger's, and cookies are off.
    const expected = origin === door.loopback ? is : what.startsWith('no Origin') || origin === PUBLIC ? (closed ?? is) : is
    expect(await outcomes(door, asking(door))).toEqual(expected)
  })
})

describe('while other computers have no way in', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor({ opened: false })))
  afterAll(() => door.close())

  // Without other computers nothing is told of them, so a window looks like the CLI here: both get the snapshot.
  it.each(ROWS)('$what', async ({ asking, is, closed }) => {
    const [reads, acts, opens] = closed ?? is
    expect(await outcomes(door, asking(door))).toEqual([reads, acts, opens === 'window' ? 'cli' : opens])
  })
})

describe('once a device is signed out', () => {
  let door: Door
  beforeAll(async () => {
    door = await openDoor()
    for (const { id } of door.access.devices()) door.access.revoke(id)
  })
  afterAll(() => door.close())

  it.each(ROWS)('$what', async ({ asking, is }) => {
    expect(await outcomes(door, asking(door))).toEqual(is.includes('device') ? refused(is) : is)
  })
})

describe('in the packaged app, where the window’s page comes from this core', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor({ packaged: true })))
  afterAll(() => door.close())

  it.each<Row>([
    { what: 'the window’s token', asking: (d) => ({ origin: d.loopback, token: WINDOW }), is: ['window', 'window', 'window'] },
    { what: 'a device token', asking: (d) => ({ origin: d.loopback, token: d.mac }), is: DEVICE },
    { what: 'the CLI’s token', asking: (d) => ({ origin: d.loopback, token: CLI }), is: REFUSED },
    { what: 'a phone’s two halves', asking: (d) => ({ origin: d.loopback, cookie: d.phone.read, key: d.phone.key }), is: REFUSED },
  ])('$what', async ({ asking, is }) => {
    expect(await outcomes(door, asking(door))).toEqual(is)
  })
})

describe('the Origin an answer names, never *', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor()))
  afterAll(() => door.close())
  const named = async (method: string, path: string, asking: Asking) =>
    (await call(door.port, method, `${path}?${query(asking)}`, withKey(asking))).headers['access-control-allow-origin']

  it('is the asking one for a device, and the window’s for anyone else, a refusal too', async () => {
    const { mac, phone, loopback } = door
    expect(await named('GET', '/chats/c/image', { origin: PUBLIC, token: mac })).toBe(PUBLIC)
    expect(await named('GET', '/chats/c/image', { origin: loopback, token: mac })).toBe(loopback)
    expect(await named('GET', '/chats/c/image', { cookie: phone.read })).toBe(UI)
    expect(await named('GET', '/chats/c/image', { origin: FOREIGN, token: WINDOW })).toBe(UI)
    for (const [origin, answer] of [[PUBLIC, PUBLIC], [loopback, loopback], [UI, UI], [FOREIGN, UI], [REMOVED, UI], ['null', UI], [undefined, UI]] as const) {
      expect(await named('GET', '/fonts', { origin, token: 'wrong' }), String(origin)).toBe(answer)
      expect(await named('OPTIONS', '/uploads', { origin }), String(origin)).toBe(answer)
    }
  })
})

describe('agents’ tool calls, straight to the core only', () => {
  let door: Door
  beforeAll(async () => void (door = await openDoor()))
  afterAll(() => door.close())
  const mcp = async (headers: Record<string, string>) => (await call(door.port, 'POST', '/mcp', headers)).status

  it('answers its exact Host with no proxy header', async () => {
    const host = `127.0.0.1:${door.port}`
    expect(await mcp({ host })).toBe(200)
    for (const other of [`127.0.0.1:${door.port + 1}`, `localhost:${door.port}`, '127.0.0.1', 'box.example.ts.net']) expect(await mcp({ host: other }), other).toBe(403)
    for (const name of ['x-forwarded-host', 'x-forwarded-for', 'x_forwarded_for', 'forwarded', 'tailscale-user-login', 'tailscale_user_login']) {
      expect(await mcp({ host, [name]: 'x' }), name).toBe(403)
    }
    // HTTP/1.0 may leave Host out; Node's own client can't.
    const noHost = await new Promise<string>((resolve) => {
      const raw = connect(door.port, '127.0.0.1', () => raw.write('POST /mcp HTTP/1.0\r\n\r\n'))
      raw.once('data', (data) => (resolve(String(data)), raw.destroy()))
    })
    expect(noHost).toMatch(/^HTTP\/1\.1 403 /)
  })
})

describe('the routes that need no token', () => {
  const ORIGINS = { none: undefined, window: UI, tailscale: PUBLIC, own: 'own', foreign: FOREIGN, removed: REMOVED }
  const statuses = async (door: Door, method: string, path: string, headers: Record<string, string> = {}, body?: string) =>
    Object.fromEntries(
      await Promise.all(
        Object.entries(ORIGINS).map(async ([name, origin]) => {
          const from = origin === 'own' ? door.loopback : origin
          return [name, (await call(door.port, method, path, { ...headers, ...(from && { origin: from }) }, body)).status] as const
        }),
      ),
    )
  const pair = (door: Door) => statuses(door, 'POST', '/pair', { 'content-type': 'application/json' }, '{}')
  const descriptor = (door: Door) => statuses(door, 'GET', '/.well-known/kothar')
  const device = (door: Door) => statuses(door, 'GET', '/device')
  const all = async (options: Parameters<typeof openDoor>[0]) => {
    const door = await openDoor(options)
    try {
      return { pair: await pair(door), descriptor: await descriptor(door), device: await device(door) }
    } finally {
      await door.close()
    }
  }

  it('take the Origins each is for: sharing on', async () => {
    expect(await all({})).toEqual({
      pair: { none: 403, window: 403, tailscale: 400, own: 400, foreign: 403, removed: 403 },
      descriptor: { none: 200, window: 200, tailscale: 200, own: 200, foreign: 403, removed: 403 },
      device: { none: 401, window: 403, tailscale: 401, own: 403, foreign: 403, removed: 403 },
    })
  })

  it('take the Origins each is for: sharing off', async () => {
    expect(await all({ sharing: false })).toEqual({
      pair: { none: 403, window: 403, tailscale: 403, own: 400, foreign: 403, removed: 403 },
      descriptor: { none: 200, window: 200, tailscale: 403, own: 200, foreign: 403, removed: 403 },
      device: { none: 404, window: 403, tailscale: 403, own: 403, foreign: 403, removed: 403 },
    })
  })

  it('aren’t there while other computers have no way in', async () => {
    const page = { none: 426, window: 426, tailscale: 426, own: 426, foreign: 426, removed: 426 }
    expect(await all({ opened: false })).toEqual({
      pair: page,
      descriptor: page,
      device: { none: 404, window: 403, tailscale: 403, own: 403, foreign: 403, removed: 403 },
    })
  })
})
