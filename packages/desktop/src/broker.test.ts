import { createServer, request, type IncomingHttpHeaders, type IncomingMessage, type Server } from 'node:http'
import { connect, createServer as createNetServer, type AddressInfo, type Socket } from 'node:net'
import { gunzipSync, gzipSync } from 'node:zlib'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { Worker } from 'node:worker_threads'
import { afterEach, describe, expect, it, vi } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import { until } from '@kothar/core/test-wait'
import { startBroker, type Broker, type BrokerOptions, type BrokerTarget } from './broker.ts'

const WINDOW = 'http://127.0.0.1:4317'
const DEVICE = 'DEVICE-token-that-must-never-reach-the-window'
const SERVER_ORIGIN = 'https://box.tail1.ts.net'
const HELLO = JSON.stringify({ type: 'hello', app: '0.7.0', protocol: 1, min: 1 })

type Seen = { method?: string; url?: string; headers: IncomingHttpHeaders; body?: string }

/** A stand-in for a Kothar core on a server: records everything that reaches it. */
async function fakeServer(options: { onRequest?: (req: IncomingMessage, res: import('node:http').ServerResponse, body: string) => void; signedOut?: boolean; autoPong?: boolean } = {}) {
  const requests: Seen[] = []
  const sockets: { seen: Seen; socket: WebSocket; raw: Socket }[] = []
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
  // autoPong false: a server the network no longer carries anything to; its socket never answers a ping.
  const wss = new WebSocketServer({ server: http, autoPong: options.autoPong ?? true })
  let pings = 0
  wss.on('connection', (socket, req) => {
    sockets.push({ seen: { url: req.url, headers: req.headers }, socket, raw: req.socket as Socket })
    socket.on('ping', () => pings++)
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
    pings: () => pings,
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

/**
 * A link in the middle that takes everything the broker writes at once, as ssh's channel window and the kernel's
 * buffers do, so a part "leaves" long before it arrives; it passes the window's side on at `up.bytesPerTick` each tick
 * (0 holds it all from then on: a link that died with data in its buffers). Past `up.holds` bytes it
 * stops taking more, as a full buffer does. The server's side comes back at once.
 */
async function bufferingLink(port: number, up: { bytesPerTick: number; holds?: number }) {
  const ends = new Set<Socket>()
  const ticks = new Set<NodeJS.Timeout>()
  const server = createNetServer((fromBroker) => {
    const toServer = connect(port, '127.0.0.1')
    for (const end of [fromBroker, toServer]) {
      ends.add(end)
      end.on('error', () => {})
      end.on('close', () => {
        fromBroker.destroy()
        toServer.destroy()
      })
    }
    toServer.pipe(fromBroker)
    const held: Buffer[] = []
    let holding = 0
    const full = () => holding >= (up.holds ?? Infinity)
    fromBroker.on('data', (chunk: Buffer) => {
      held.push(chunk)
      holding += chunk.length
      if (full()) fromBroker.pause()
    })
    const tick = setInterval(() => {
      let room = up.bytesPerTick
      while (room > 0 && held.length > 0) {
        const part = held[0]!.subarray(0, room)
        held[0] = held[0]!.subarray(part.length)
        if (held[0].length === 0) held.shift()
        room -= part.length
        holding -= part.length
        toServer.write(part)
      }
      if (fromBroker.isPaused() && !full()) fromBroker.resume()
    }, 10)
    ticks.add(tick)
    toServer.on('close', () => clearInterval(tick))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    port: (server.address() as AddressInfo).port,
    close: () =>
      new Promise<void>((resolve) => {
        for (const tick of ticks) clearInterval(tick)
        for (const end of ends) end.destroy()
        server.close(() => resolve())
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
    // A test that sets its own beat gives up after one quiet beat, unless it says otherwise.
    quietMs: extra.heartbeatMs,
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
  it("ends the server's socket when it stops answering pings, and says it went stale, so the window reconnects", async () => {
    // Found in the real trial: with the network gone and ssh not yet aware (its keepalive takes 45-60 s), the window
    // said connected while nothing came through for a minute.
    const { broker, events } = await setup({ heartbeatMs: 30, onRemoteStale: () => events.push('stale'), serverOptions: { autoPong: false } })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    await closed(window)
    expect(events).toContain('stale')
  })

  it('keeps a server held up for 20 s, and still ends a dead link within 30 s', async () => {
    // The real timings, on a clock of our own; the sockets are real.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    cleanups.push(() => void vi.useRealTimers())
    const { server, broker, events } = await setup({ onRemoteStale: () => events.push('stale'), serverOptions: { autoPong: false } })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const second = async () => {
      vi.advanceTimersByTime(1000)
      // The beat is judged in a setImmediate of its own.
      for (let i = 0; i < 3; i++) await new Promise((resolve) => setImmediate(resolve))
    }
    // Held up again and again, starting at every point of a beat.
    for (let start = 0; start < 10; start++) {
      for (let s = 0; s < 20; s++) await second()
      expect(events).toEqual(['ready'])
      const answer = nextMessage(window)
      server.sockets[0]!.socket.send('back')
      expect(await answer).toBe('back')
      await second()
    }
    let silent = 1
    while (!events.includes('stale') && silent < 60) {
      await second()
      silent++
    }
    expect(silent).toBeGreaterThan(20)
    expect(silent).toBeLessThanOrEqual(30)
    await closed(window)
  })

  it("keeps a quiet server socket that still answers pings", async () => {
    const { server, broker, events } = await setup({ heartbeatMs: 150, onRemoteStale: () => events.push('stale') })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    await until(() => server.pings() >= 4, { timeoutMs: 5000, what: 'four pings' })
    expect(window.readyState).toBe(WebSocket.OPEN)
    expect(events).not.toContain('stale')
    window.close()
  })

  it('keeps a server socket that is slowly sending one big message, and passes it on whole', async () => {
    // A slow link and the first snapshot of a big chat: no message (and no pong, queued behind it) for several beats,
    // but its bytes keep coming.
    const { server, broker, events } = await setup({ heartbeatMs: 100, onRemoteStale: () => events.push('stale'), serverOptions: { autoPong: false } })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const { socket, raw } = server.sockets[0]!
    let pings = 0
    socket.on('ping', () => pings++)
    // One text frame written by hand, a part after each of the broker's pings: the whole takes six beats.
    const body = Buffer.alloc(600_000, 'k')
    const head = Buffer.alloc(10)
    head[0] = 0x81
    head[1] = 127
    head.writeBigUInt64BE(BigInt(body.length), 2)
    const frame = Buffer.concat([head, body])
    const got = Promise.race([nextMessage(window), closed(window).then(() => 'closed')])
    const parts = 6
    const size = Math.ceil(frame.length / parts)
    for (let i = 0; i < parts; i++) {
      const seen = pings
      await until(() => pings > seen || window.readyState !== WebSocket.OPEN, { timeoutMs: 5000, what: 'the next ping' })
      raw.write(frame.subarray(i * size, (i + 1) * size))
    }
    const text = await got
    expect(text === 'closed' ? 'closed' : text === body.toString()).toBe(true)
    expect(events).not.toContain('stale')
    expect(pings).toBeGreaterThanOrEqual(parts)
    window.close()
  })

  it('keeps a server socket while a big message from the window drains to it slowly, and it arrives whole', async () => {
    // A link that takes only a little at a time: the message goes out over many beats, a ping between its parts.
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, { bytesPerTick: 128 * 1024, holds: 256 * 1024 })
    cleanups.push(link.close)
    const { broker, events } = await setup({
      heartbeatMs: 100,
      target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const big = Buffer.alloc(12 * 1024 * 1024)
    for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) & 0xff
    const started = performance.now()
    const echo = new Promise<Buffer | 'closed'>((resolve) => {
      window.on('message', (data, isBinary) => isBinary && resolve(data as Buffer))
      window.once('close', () => resolve('closed'))
    })
    window.send(big)
    const back = await echo
    expect(back === 'closed' ? 'closed' : back.equals(big)).toBe(true)
    expect(performance.now() - started).toBeGreaterThan(3 * 100)
    expect(events).not.toContain('stale')
    window.close()
  })

  it('still ends a server socket whose big incoming message stops coming', async () => {
    const { server, broker, events } = await setup({ heartbeatMs: 30, onRemoteStale: () => events.push('stale'), serverOptions: { autoPong: false } })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    // The start of a 1 MB frame, then nothing more.
    server.sockets[0]!.raw.write(Buffer.from([0x82, 127, 0, 0, 0, 0, 0, 0x10, 0, 0, 1, 2, 3]))
    await closed(window)
    expect(events).toContain('stale')
  })

  it('still ends a server socket that stops taking a big message from the window', async () => {
    const { server, broker, events } = await setup({ heartbeatMs: 30, maxQuietMs: 200, onRemoteStale: () => events.push('stale') })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    server.sockets[0]!.socket.pause()
    window.send(Buffer.alloc(32 * 1024 * 1024))
    await closed(window)
    expect(events).toContain('stale')
  })

  it('keeps a server socket while a big message from the window sits in buffers it can’t see, draining slowly', async () => {
    // Over ssh, a whole picture's worth fits in ssh's window and the kernel's buffers: every part has "left" at once,
    // and the ping waits behind all of it for many beats while the link carries it fine.
    const up = { bytesPerTick: 64 * 1024 }
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, up)
    cleanups.push(link.close)
    const { broker, events } = await setup({
      heartbeatMs: 50,
      minBytesPerSecond: 1024 * 1024,
      maxQuietMs: 20_000,
      target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const big = Buffer.alloc(4 * 1024 * 1024)
    for (let i = 0; i < big.length; i += 4096) big[i] = (i / 4096) & 0xff
    const started = performance.now()
    const echo = new Promise<Buffer | 'closed'>((resolve) => {
      window.on('message', (data, isBinary) => isBinary && resolve(data as Buffer))
      window.once('close', () => resolve('closed'))
    })
    window.send(big)
    const back = await echo
    expect(back === 'closed' ? 'closed' : back.equals(big)).toBe(true)
    expect(performance.now() - started).toBeGreaterThan(3 * 50)
    expect(events).not.toContain('stale')
    window.close()
  })

  it('still ends a link that dies holding a big message from the window, once the time allowed for it runs out', async () => {
    const up = { bytesPerTick: 1024 * 1024 }
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, up)
    cleanups.push(link.close)
    const { broker, events } = await setup({
      heartbeatMs: 30,
      minBytesPerSecond: 1024 * 1024,
      maxQuietMs: 300,
      target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    up.bytesPerTick = 0
    const started = performance.now()
    window.send(Buffer.alloc(4 * 1024 * 1024))
    await closed(window)
    expect(events).toContain('stale')
    // 4 MB at 1 MB/s would be 4 s; the cap holds it to 300 ms, plus up to two beats.
    expect(performance.now() - started).toBeGreaterThanOrEqual(300)
  })

  it('still ends a dead link soon after a small message', async () => {
    const up = { bytesPerTick: 1024 * 1024 }
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, up)
    cleanups.push(link.close)
    const { broker, events } = await setup({
      heartbeatMs: 30,
      target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    up.bytesPerTick = 0
    const started = performance.now()
    window.send('{"type":"chat.send","text":"hi"}')
    await closed(window)
    expect(events).toContain('stale')
    // The default allows 32 KB a second: a few bytes add nothing that shows. Generous for a busy machine.
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it('closes the window promptly when the server closes during a big send the window was paused for', async () => {
    // Found with a throttled link: the server's close was answered only behind all 20 MB (over 20 s here), and the
    // window, paused with too much waiting to go out, then couldn't read its own close until ws's 30 s timer.
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, { bytesPerTick: 8 * 1024, holds: 8 * 1024 * 1024 })
    cleanups.push(link.close)
    const { broker, events } = await setup({
      target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const { socket, raw } = server.sockets[0]!
    raw.once('data', () => socket.close(1001, 'Going away'))
    window.send(Buffer.alloc(20 * 1024 * 1024))
    const started = performance.now()
    const { code } = await closed(window)
    expect(code).toBe(1001)
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(events).not.toContain('stale')
  })

  it('tells the window it was signed out during a big send it was paused for, promptly', async () => {
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, { bytesPerTick: 8 * 1024, holds: 8 * 1024 * 1024 })
    cleanups.push(link.close)
    const { broker, events } = await setup({ target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }) })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const { socket, raw } = server.sockets[0]!
    raw.once('data', () => socket.close(4401, 'This device was signed out'))
    window.send(Buffer.alloc(20 * 1024 * 1024))
    const started = performance.now()
    expect(await closed(window)).toEqual({ code: 4401, reason: 'This device was signed out' })
    expect(performance.now() - started).toBeLessThan(5_000)
    expect(events).toEqual(['ready', 'close:4401'])
  })

  it('tells the window it was signed out while small messages were on their way', async () => {
    const server = await fakeServer()
    cleanups.push(server.close)
    const link = await bufferingLink(server.port, { bytesPerTick: 8 * 1024, holds: 64 * 1024 })
    cleanups.push(link.close)
    const { broker, events } = await setup({ highWaterBytes: 1024 * 1024, target: () => ({ ...server.target, base: `http://127.0.0.1:${link.port}` }) })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    // Each message fits in one part. The broker stops reading the window once 1 MB of them waits for the link, so when
    // the server closes, some are sure to be on their way.
    const paused = vi.spyOn(WebSocket.prototype, 'pause')
    cleanups.push(() => paused.mockRestore())
    for (let i = 0; i < 640; i++) window.send(Buffer.alloc(32 * 1024))
    await until(() => paused.mock.calls.length > 0, { what: 'messages waiting for the link' })
    server.sockets[0]!.socket.close(4401, 'This device was signed out')
    expect(await closed(window)).toEqual({ code: 4401, reason: 'This device was signed out' })
    expect(events).toEqual(['ready', 'close:4401'])
  })

  it('tells the window it was signed out when messages it sent early meet a close right behind the upgrade', async () => {
    // The upgrade's answer and the close in one packet: the broker sends the early messages, then reads the close
    // before it hears that they left.
    const reason = 'Missing or wrong token'
    const close = Buffer.concat([Buffer.from([0x88, 2 + reason.length, 4401 >> 8, 4401 & 0xff]), Buffer.from(reason)])
    const http = createServer()
    http.on('upgrade', (req: IncomingMessage, socket: Socket) => {
      socket.on('error', () => {})
      const accept = createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
      const head = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
      socket.write(Buffer.concat([Buffer.from(head), close]))
      socket.on('end', () => socket.end())
      socket.resume()
    })
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>((resolve) => (http.closeAllConnections(), http.close(() => resolve()))))
    const { port } = http.address() as AddressInfo
    let connect = () => {}
    const { broker, events } = await setup({
      target: () => new Promise((resolve) => (connect = () => resolve({ base: `http://127.0.0.1:${port}`, origin: SERVER_ORIGIN, token: DEVICE }))),
    })
    const window = windowSocket(broker)
    await new Promise((resolve) => window.once('open', resolve))
    for (let i = 0; i < 5; i++) window.send(`early ${i}`)
    // Answered once the broker has read the messages before it.
    const pong = new Promise((resolve) => window.once('pong', resolve))
    window.ping()
    await pong
    connect()
    expect(await closed(window)).toEqual({ code: 4401, reason })
    expect(events).toEqual(['close:4401'])
  })

  it('tells the window it was signed out every time, however its early messages and the close fall', async () => {
    const { broker, events } = await setup({ serverOptions: { signedOut: true } })
    const tries = 60
    const codes: number[] = []
    for (let i = 0; i < tries; i++) {
      const window = windowSocket(broker)
      window.once('open', () => {
        for (let n = 0; n <= i % 4; n++) window.send(Buffer.alloc(n % 2 ? 200 * 1024 : 100))
      })
      codes.push((await closed(window)).code)
    }
    expect(codes).toEqual(Array(tries).fill(4401))
    expect(events).toEqual(Array(tries).fill('close:4401'))
  })

  it('still sends all of a big message when the window closes right after it', async () => {
    const { server, broker } = await setup({ highWaterBytes: 64 * 1024 })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const { socket } = server.sockets[0]!
    const arrived = new Promise<number | 'closed'>((resolve) => {
      socket.once('message', (data) => resolve((data as Buffer).length))
      socket.once('close', () => resolve('closed'))
    })
    window.send(Buffer.alloc(16 * 1024 * 1024))
    window.close()
    expect(await arrived).toBe(16 * 1024 * 1024)
    // And then the server's side closes too.
    await closed(socket)
  })

  it('judges the link only after reading what waited while this process was held up', async () => {
    // The app itself busy past a beat (a long task, the Mac waking): the pong is there, unread, when the timer fires.
    const worker = new Worker(
      `const { WebSocketServer } = require(${JSON.stringify(createRequire(import.meta.url).resolve('ws'))})
       const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' }, () => require('node:worker_threads').parentPort.postMessage(wss.address().port))
       wss.on('connection', (socket) => socket.send('hello'))`,
      { eval: true },
    )
    cleanups.push(async () => void (await worker.terminate()))
    const port = await new Promise<number>((resolve) => worker.once('message', resolve))
    const { broker, events } = await setup({
      heartbeatMs: 150,
      target: () => ({ base: `http://127.0.0.1:${port}`, origin: SERVER_ORIGIN, token: DEVICE }),
      onRemoteStale: () => events.push('stale'),
    })
    const window = windowSocket(broker)
    await nextMessage(window)
    const ping = WebSocket.prototype.ping
    let pings = 0
    const heldUp = vi.spyOn(WebSocket.prototype, 'ping').mockImplementation(function (this: WebSocket) {
      ping.call(this)
      pings++
      setImmediate(() => {
        const free = performance.now() + 250
        while (performance.now() < free);
      })
    })
    cleanups.push(() => heldUp.mockRestore())
    await until(() => pings >= 5 || window.readyState !== WebSocket.OPEN, { what: 'five pings' })
    expect(events).not.toContain('stale')
    expect(window.readyState).toBe(WebSocket.OPEN)
  })

  it('gives a pong held up behind a file upload the time that upload may take, and no more than the most allowed', async () => {
    // Over SSH the upload and the socket share one connection, so the ping waits behind the file.
    const { server, broker, events } = await setup({
      heartbeatMs: 30,
      minBytesPerSecond: 1024 * 1024,
      maxQuietMs: 400,
      onRemoteStale: () => events.push('stale'),
      serverOptions: { autoPong: false, onRequest: () => {} },
    })
    // Taken whole by the server, which never answers it: still on its way, as far as the broker can tell.
    const upload = fetchRaw(broker, '/uploads', { method: 'POST', body: 'u'.repeat(4 * 1024 * 1024) }).catch(() => undefined)
    await until(() => server.requests.length === 1, { what: 'the upload' })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    const started = performance.now()
    await closed(window)
    expect(events).toContain('stale')
    expect(performance.now() - started).toBeGreaterThanOrEqual(350)
    await broker.close()
    await upload
  })

  it('counts a file coming from the server as an answer', async () => {
    let answering: import('node:http').ServerResponse | undefined
    const { server, broker, events } = await setup({
      heartbeatMs: 150,
      onRemoteStale: () => events.push('stale'),
      serverOptions: { autoPong: false, onRequest: (_req, res) => void (answering = res) },
    })
    const file = fetchRaw(broker, '/chats/c1/file?path=big.pdf')
    await until(() => answering !== undefined, { what: 'the request' })
    const window = windowSocket(broker)
    expect(await nextMessage(window)).toBe(HELLO)
    server.sockets[0]!.socket.on('ping', () => answering!.write('part'))
    await until(() => server.pings() >= 5 || window.readyState !== WebSocket.OPEN, { what: 'five pings' })
    expect(events).not.toContain('stale')
    answering!.end()
    await file
    // The file done and still no pong: the link is dead after all.
    await closed(window)
    expect(events).toContain('stale')
  })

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
