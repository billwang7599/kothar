import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gunzipSync, gzipSync } from 'node:zlib'
import { afterEach, describe, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { startBroker, type Broker, type BrokerOptions, type BrokerTarget } from './broker.ts'

const WINDOW = 'http://127.0.0.1:4317'
const DEVICE = 'DEVICE-token-that-must-never-reach-the-window'
const SERVER_ORIGIN = 'https://box.tail1.ts.net'
const HELLO = JSON.stringify({ type: 'hello', app: '0.7.0', protocol: 1, min: 1 })

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body?: string }

/** A stand-in for a Kothar core on a server: records everything that reaches it. */
async function fakeServer(options: { onRequest?: (req: IncomingMessage, res: import('node:http').ServerResponse, body: string) => void; signedOut?: boolean } = {}) {
  const requests: Seen[] = []
  const sockets: { seen: Seen; socket: WebSocket }[] = []
  const http: Server = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      requests.push({ method: req.method, url: req.url, headers: req.headers, body })
      if (options.onRequest) return options.onRequest(req, res, body)
      res.writeHead(200, {
        'content-type': 'image/png',
        'set-cookie': 'session=1',
        'access-control-allow-origin': SERVER_ORIGIN,
        'x-content-type-options': 'nosniff',
      })
      res.end('PNG')
    })
  })
  const wss = new WebSocketServer({ server: http })
  wss.on('connection', (socket, req) => {
    sockets.push({ seen: { url: req.url, headers: req.headers }, socket })
    // As the real core does for a revoked device: it takes the upgrade, then closes with 4401 before any frame.
    if (options.signedOut) return socket.close(4401, 'Missing or wrong token')
    socket.send(HELLO)
    socket.on('message', (data, isBinary) => socket.send(isBinary ? data : `echo:${data}`, { binary: isBinary }))
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  const { port } = http.address() as AddressInfo
  return {
    port,
    requests,
    sockets,
    target: { base: `http://127.0.0.1:${port}`, origin: SERVER_ORIGIN, token: DEVICE } satisfies BrokerTarget,
    close: () =>
      new Promise<void>((resolve) => {
        for (const client of wss.clients) client.terminate()
        wss.close()
        http.closeAllConnections()
        http.close(() => resolve())
      }),
  }
}

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function setup(extra: Partial<BrokerOptions> & { serverOptions?: Parameters<typeof fakeServer>[0] } = {}) {
  const server = await fakeServer(extra.serverOptions)
  cleanups.push(server.close)
  const events: string[] = []
  const broker = await startBroker({
    windowOrigin: WINDOW,
    target: () => server.target,
    onRemoteClose: (code) => events.push(`close:${code}`),
    onRemoteReady: () => events.push('ready'),
    onRemoteFailed: (status) => events.push(`failed:${status}`),
    ...extra,
  })
  cleanups.push(broker.close)
  return { server, broker, events }
}

/** What the window would open, with any part swapped. */
function windowSocket(broker: Broker, options: { origin?: string | null; host?: string; token?: string | null; path?: string } = {}) {
  const url = new URL(options.path ?? '/', `http://127.0.0.1:${broker.port}`)
  url.protocol = 'ws:'
  if (options.token !== null) url.searchParams.set('token', options.token ?? broker.token)
  const headers: Record<string, string> = {}
  if (options.host) headers.host = options.host
  return new WebSocket(url, {
    ...(options.origin !== null && { origin: options.origin ?? WINDOW }),
    headers,
  })
}

const refused = (socket: WebSocket) =>
  new Promise<number | undefined>((resolve) => {
    socket.on('unexpected-response', (_req, res) => resolve(res.statusCode))
    socket.on('open', () => resolve(undefined))
    socket.on('error', () => resolve(-1))
  })

type Reply = { status: number; headers: IncomingHttpHeaders; body: string }
function fetchRaw(broker: Broker, path: string, options: { method?: string; headers?: Record<string, string>; body?: string; token?: string | null } = {}): Promise<Reply> {
  const url = new URL(path.replace('{token}', broker.token), `http://127.0.0.1:${broker.port}`)
  if (options.token !== null) url.searchParams.set('token', options.token ?? broker.token)
  // An empty value leaves the header out.
  const headers = Object.fromEntries(Object.entries({ origin: WINDOW, ...options.headers }).filter(([, value]) => value !== ''))
  return new Promise((resolve, reject) => {
    const req = request(url, { method: options.method ?? 'GET', headers, setHost: !options.headers?.host }, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }))
    })
    req.on('error', reject)
    req.end(options.body)
  })
}

const nextMessage = (socket: WebSocket) =>
  new Promise<string>((resolve) => socket.once('message', (data) => resolve(String(data))))
const closed = (socket: WebSocket) =>
  new Promise<{ code: number; reason: string }>((resolve) => {
    if (socket.readyState === WebSocket.CLOSED) return resolve({ code: -1, reason: '' })
    socket.once('close', (code, reason) => resolve({ code, reason: String(reason) }))
  })

describe('the broker’s socket', () => {
  it('relays both ways, passes the hello through untouched, and adds the device token and the server’s Origin', async () => {
    const { server, broker, events } = await setup()
    const window = windowSocket(broker)
    const received: string[] = []
    window.on('message', (data) => received.push(String(data)))
    expect(await nextMessage(window)).toBe(HELLO)
    window.send('{"type":"ping"}')
    await new Promise<void>((resolve) => window.once('message', () => resolve()))
    expect(received).toEqual([HELLO, 'echo:{"type":"ping"}'])
    window.send(Buffer.from([1, 2, 3]), { binary: true })
    const binary = await new Promise<Buffer>((resolve) => window.once('message', (data, isBinary) => isBinary && resolve(data as Buffer)))
    expect([...binary]).toEqual([1, 2, 3])

    expect(server.sockets).toHaveLength(1)
    const seen = server.sockets[0]!.seen
    expect(new URL(seen.url!, 'http://x').searchParams.getAll('token')).toEqual([DEVICE])
    expect(seen.headers.origin).toBe(SERVER_ORIGIN)
    expect(seen.url).not.toContain(broker.token)
    expect(events).toEqual(['ready'])
    window.close()
  })

  it.each([
    ['a wrong Origin', { origin: 'https://evil.example' }],
    ['the core’s Origin on another port', { origin: 'http://127.0.0.1:4318' }],
    ['no Origin', { origin: null }],
    ['a wrong Host (DNS rebinding)', { host: 'evil.example:1234' }],
    ['localhost instead of 127.0.0.1', { host: 'localhost' }],
    ['no token', { token: null }],
    ['a wrong token', { token: 'nope' }],
    ['the server’s own token', { token: DEVICE }],
    ['another path', { path: '/mcp' }],
  ] as const)('refuses %s, and the server sees nothing', async (_label, swap) => {
    const { server, broker, events } = await setup()
    const socket = windowSocket(broker, { ...swap, ...('host' in swap && { host: swap.host === 'localhost' ? `localhost:${broker.port}` : swap.host }) })
    expect(await refused(socket)).toBe(403)
    expect(server.sockets).toEqual([])
    expect(server.requests).toEqual([])
    expect(events).toEqual([])
  })

  it('closes the server’s side when the window closes', async () => {
    const { server, broker } = await setup()
    const window = windowSocket(broker)
    await nextMessage(window)
    const remote = server.sockets[0]!.socket
    const remoteClosed = closed(remote)
    window.close(1000)
    expect((await remoteClosed).code).toBe(1000)
  })

  it('passes the server’s 4401 (signed out) to the window and reports it', async () => {
    const { server, broker, events } = await setup()
    const window = windowSocket(broker)
    await nextMessage(window)
    const windowClosed = closed(window)
    server.sockets[0]!.socket.close(4401, 'Missing or wrong token')
    expect(await windowClosed).toEqual({ code: 4401, reason: 'Missing or wrong token' })
    expect(events).toEqual(['ready', 'close:4401'])
  })

  it('reports ready only on the server’s first frame: a socket it takes and then closes with 4401 never is', async () => {
    const { broker, events } = await setup({ serverOptions: { signedOut: true } })
    for (let i = 0; i < 2; i++) expect(await closed(windowSocket(broker))).toEqual({ code: 4401, reason: 'Missing or wrong token' })
    expect(events).toEqual(['close:4401', 'close:4401'])
  })

  it('tells the window to try again later when the server drops or can’t be reached', async () => {
    const { server, broker, events } = await setup()
    const window = windowSocket(broker)
    await nextMessage(window)
    const windowClosed = closed(window)
    server.sockets[0]!.socket.terminate()
    expect((await windowClosed).code).toBe(1001)

    await server.close()
    const again = windowSocket(broker)
    expect((await closed(again)).code).toBe(1013)
    expect(events).toEqual(['ready', 'close:1006', 'failed:undefined'])
  })

  it('tells the window to try again later while there is no connection', async () => {
    const { broker, events } = await setup({ target: () => undefined })
    expect((await closed(windowSocket(broker))).code).toBe(1013)
    expect(events).toEqual(['failed:undefined'])
  })

  it('never dials a server over plain ws:// unless it is on this Mac', async () => {
    let dialed = false
    const { broker } = await setup({
      target: () => {
        dialed = true
        return { base: 'http://box.tail1.ts.net', origin: SERVER_ORIGIN, token: DEVICE }
      },
    })
    expect((await closed(windowSocket(broker))).code).toBe(1013)
    expect(dialed).toBe(true)
  })

  it('refuses a message past the cap', async () => {
    const { broker } = await setup({ maxMessageBytes: 1024 })
    const window = windowSocket(broker)
    await nextMessage(window)
    const windowClosed = closed(window)
    window.send('x'.repeat(2048))
    expect((await windowClosed).code).toBe(1009)
  })

  it('keeps order through backpressure', async () => {
    const { broker } = await setup({ highWaterBytes: 16 })
    const window = windowSocket(broker)
    await nextMessage(window)
    const got: string[] = []
    const all = new Promise<void>((resolve) =>
      window.on('message', (data) => {
        got.push(String(data))
        if (got.length === 200) resolve()
      }),
    )
    for (let i = 0; i < 200; i++) window.send(`m${i}-${'y'.repeat(100)}`)
    await all
    expect(got).toEqual(Array.from({ length: 200 }, (_, i) => `echo:m${i}-${'y'.repeat(100)}`))
  })

  it('holds what the window sends before the server answers', async () => {
    let release: (target: BrokerTarget) => void = () => {}
    const server = await fakeServer()
    cleanups.push(server.close)
    const broker = await startBroker({ windowOrigin: WINDOW, target: () => new Promise((resolve) => (release = resolve)) })
    cleanups.push(broker.close)
    const window = windowSocket(broker)
    const got: string[] = []
    const two = new Promise<void>((resolve) => window.on('message', (data) => got.push(String(data)) === 2 && resolve()))
    await new Promise((resolve) => window.once('open', resolve))
    window.send('early')
    // The broker answers a ping after the frames before it, so the pong means it has the message.
    await new Promise<void>((resolve) => {
      window.once('pong', () => resolve())
      window.ping()
    })
    release(server.target)
    await two
    expect(got).toEqual([HELLO, 'echo:early'])
  })
})

describe('the broker’s HTTP routes', () => {
  it('relays a known route with the device token and the server’s Origin, and keeps the window’s token, cookies and Tailscale headers to itself', async () => {
    const { server, broker } = await setup()
    const reply = await fetchRaw(broker, '/chats/c1/image?path=a%2Fb.png', {
      headers: {
        cookie: 'a=b',
        authorization: 'Bearer x',
        'tailscale-user-login': 'me@example.com',
        connection: 'x-evil',
        'x-evil': '1',
        'proxy-authorization': 'y',
        accept: 'image/*',
      },
    })
    expect(reply.status).toBe(200)
    expect(reply.body).toBe('PNG')
    expect(reply.headers['access-control-allow-origin']).toBe(WINDOW)
    expect(reply.headers['set-cookie']).toBeUndefined()
    expect(reply.headers['x-content-type-options']).toBe('nosniff')

    expect(server.requests).toHaveLength(1)
    const seen = server.requests[0]!
    const url = new URL(seen.url!, 'http://x')
    expect(url.pathname).toBe('/chats/c1/image')
    expect(url.searchParams.get('path')).toBe('a/b.png')
    expect(url.searchParams.getAll('token')).toEqual([DEVICE])
    expect(seen.headers.origin).toBe(SERVER_ORIGIN)
    expect(seen.headers.accept).toBe('image/*')
    for (const dropped of ['cookie', 'authorization', 'tailscale-user-login', 'x-evil', 'proxy-authorization'])
      expect(seen.headers[dropped], dropped).toBeUndefined()
    expect(JSON.stringify(reply)).not.toContain(DEVICE)
  })

  it('takes a same-site image or PDF load without an Origin, but not a cross-site one', async () => {
    const { server, broker } = await setup()
    const sameSite = await fetchRaw(broker, '/chats/c1/attachments/a.pdf', { headers: { origin: '', 'sec-fetch-site': 'same-site' } })
    expect(sameSite.status).toBe(200)
    for (const site of ['cross-site', 'none', undefined]) {
      const headers: Record<string, string> = { origin: '' }
      if (site) headers['sec-fetch-site'] = site
      expect((await fetchRaw(broker, '/chats/c1/attachments/a.pdf', { headers })).status).toBe(403)
    }
    // A POST without an Origin never counts as a page load.
    expect((await fetchRaw(broker, '/uploads', { method: 'POST', headers: { origin: '', 'sec-fetch-site': 'same-site' } })).status).toBe(403)
    expect(server.requests).toHaveLength(1)
  })

  it.each([
    ['a wrong Origin', '/chats/c1/image', { headers: { origin: 'https://evil.example' } }, 403],
    ['a wrong Host', '/chats/c1/image', { headers: { host: 'evil.example' } }, 403],
    ['no token', '/chats/c1/image', { token: null }, 401],
    ['a wrong token', '/chats/c1/image', { token: 'nope' }, 401],
    ['two tokens', '/chats/c1/image?token=nope&token={token}', { token: null }, 401],
    ['the core’s MCP route', '/mcp', {}, 404],
    ['the UI page', '/', {}, 404],
    ['a pairing route', '/pair', { method: 'POST' }, 404],
    ['a path that climbs out', '/chats/../mcp', {}, 404],
    ['a wrong method', '/chats/c1/image', { method: 'DELETE' }, 404],
    ['an upload id that isn’t one', '/uploads/xyz', { method: 'DELETE' }, 404],
  ] as const)('refuses %s, and the server sees nothing', async (_label, path, options, status) => {
    const { server, broker } = await setup()
    const reply = await fetchRaw(broker, path, options as Parameters<typeof fetchRaw>[2])
    expect(reply.status).toBe(status)
    expect(server.requests).toEqual([])
    expect(server.sockets).toEqual([])
  })

  it('answers an upload’s preflight itself', async () => {
    const { server, broker } = await setup()
    const reply = await fetchRaw(broker, '/uploads', { method: 'OPTIONS', headers: { 'access-control-request-method': 'POST' } })
    expect(reply.status).toBe(204)
    expect(reply.headers['access-control-allow-origin']).toBe(WINDOW)
    expect(reply.headers['access-control-allow-methods']).toBe('POST')
    expect(reply.headers['access-control-allow-headers']).toBe('content-type')
    expect((await fetchRaw(broker, '/uploads', { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status).toBe(403)
    expect((await fetchRaw(broker, '/chats/c1/image', { method: 'OPTIONS' })).status).toBe(403)
    expect(server.requests).toEqual([])
  })

  it('passes caching and encoding headers through unchanged, keeping its own Vary, and never asks the server to compress', async () => {
    const svg = gzipSync('<svg xmlns="http://www.w3.org/2000/svg"/>')
    const { server, broker } = await setup({
      serverOptions: {
        onRequest: (req, res) => {
          if (req.headers['if-none-match'] === '"v1-gzip"') return res.writeHead(304, { etag: '"v1-gzip"', 'cache-control': 'no-cache', vary: 'Accept-Encoding' }).end()
          res.writeHead(200, {
            'content-type': 'image/svg+xml',
            'content-encoding': 'gzip',
            'content-length': String(svg.length),
            vary: 'Accept-Encoding, Origin',
            etag: '"v1-gzip"',
            'last-modified': 'Wed, 23 Dec 2026 10:00:00 GMT',
            'cache-control': 'no-cache',
          })
          res.end(svg)
        },
      },
    })
    const reply = await new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
      const url = new URL(`/chats/c1/image?path=a.svg&token=${broker.token}`, `http://127.0.0.1:${broker.port}`)
      const req = request(url, { headers: { origin: WINDOW, 'accept-encoding': 'gzip, br' } }, (res) => {
        const chunks: Buffer[] = []
        res.on('data', (chunk: Buffer) => chunks.push(chunk))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }))
      })
      req.on('error', reject)
      req.end()
    })
    expect(reply.status).toBe(200)
    expect(reply.headers['content-encoding']).toBe('gzip')
    expect(reply.headers.etag).toBe('"v1-gzip"')
    expect(reply.headers['last-modified']).toBe('Wed, 23 Dec 2026 10:00:00 GMT')
    expect(reply.headers['cache-control']).toBe('no-cache')
    expect(reply.headers.vary).toBe('origin, Accept-Encoding')
    expect(gunzipSync(reply.body).toString()).toContain('<svg')
    // The window's Accept-Encoding stays with the broker: over loopback, compressing only costs time.
    expect(server.requests[0]!.headers['accept-encoding']).toBeUndefined()
    // A revalidation goes through, and its 304 comes back with the tag.
    const again = await fetchRaw(broker, '/chats/c1/image?path=a.svg', { headers: { 'if-none-match': '"v1-gzip"' } })
    expect(again.status).toBe(304)
    expect(again.headers.etag).toBe('"v1-gzip"')
    expect(server.requests[1]!.headers['if-none-match']).toBe('"v1-gzip"')
  })

  it('streams an upload through', async () => {
    const { server, broker } = await setup({
      serverOptions: {
        onRequest: (_req, res, body) => res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ id: 'u', size: body.length })),
      },
    })
    const body = 'z'.repeat(300_000)
    const reply = await fetchRaw(broker, '/uploads', { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } })
    expect(reply.status).toBe(200)
    expect(JSON.parse(reply.body)).toEqual({ id: 'u', size: 300_000 })
    expect(server.requests[0]!.headers['content-type']).toBe('application/octet-stream')
  })

  it('never follows a redirect, nor passes its Location on', async () => {
    const { server, broker } = await setup({
      serverOptions: { onRequest: (_req, res) => res.writeHead(302, { location: `https://elsewhere.example/?token=${DEVICE}` }).end() },
    })
    const reply = await fetchRaw(broker, '/chats/c1/file?path=x.pdf')
    expect(reply.status).toBe(502)
    expect(reply.headers.location).toBeUndefined()
    expect(JSON.stringify(reply)).not.toContain(DEVICE)
    expect(server.requests).toHaveLength(1)
  })

  it('says 502, with nothing of the error, when the server can’t be reached', async () => {
    const { server, broker } = await setup()
    await server.close()
    const reply = await fetchRaw(broker, '/chats/c1/image')
    expect(reply).toMatchObject({ status: 502, body: '' })
  })

  it('serves fonts from this Mac’s own core', async () => {
    const local = await fakeServer({ onRequest: (_req, res) => res.writeHead(200, { 'content-type': 'application/json' }).end('["Inter"]') })
    cleanups.push(local.close)
    const { server, broker } = await setup({ local: { ...local.target, origin: WINDOW, token: 'LOCAL-core-token-xxxxxxxx' } })
    const reply = await fetchRaw(broker, '/fonts')
    expect(reply.body).toBe('["Inter"]')
    expect(server.requests).toEqual([])
    expect(new URL(local.requests[0]!.url!, 'http://x').searchParams.get('token')).toBe('LOCAL-core-token-xxxxxxxx')
  })
})
