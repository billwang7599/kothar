// A device's socket (a phone through Tailscale Serve, or another computer through an SSH tunnel) that stops reading
// can't make the core's memory grow without limit (device-sockets.ts, phone-presence.ts): it's cut once too much waits for it,
// or once it stops answering pings, and it connects again to a fresh snapshot. A slow one still taking in a big first
// frame isn't cut, and this computer's own windows never are. A stand-in core, so each broadcast is exactly what the
// test sends; no engine, no Tailscale.
import { randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { connect as netConnect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import WebSocket, { WebSocketServer } from 'ws'
import type { Core } from './core.ts'
import { PRESENCE_EVERY_MS, type PresenceClock } from './phone-presence.ts'
import { openRemoteAccess } from './remote-access.ts'
import { DEVICE_WAITING_BYTES, openDeviceSockets } from './device-sockets.ts'
import { startServer } from './server.ts'
import type { CoreMessage } from './shared.ts'
import { until } from './test-wait.ts'

const UI = 'http://localhost:4318'
const PUBLIC = 'https://box.example.ts.net'
const WINDOW_TOKEN = 'window-token-0123456789'

const cleanups: (() => void | Promise<void>)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// A clock the test moves; `every` runs its job each time the interval comes round.
function testClock() {
  let now = 0
  const jobs = new Set<{ run: () => void; ms: number; next: number }>()
  const clock: PresenceClock = {
    now: () => now,
    every: (run, ms) => {
      const job = { run, ms, next: now + ms }
      jobs.add(job)
      return () => void jobs.delete(job)
    },
  }
  const tick = () => {
    const end = now + PRESENCE_EVERY_MS
    for (;;) {
      const due = [...jobs].filter((j) => j.next <= end).sort((a, b) => a.next - b.next)[0]
      if (!due) break
      now = due.next
      due.next += due.ms
      due.run()
    }
    now = end
  }
  return { clock, tick }
}

// The core as far as the server uses it: what it broadcasts is up to the test, its snapshot holds `chats`.
function standInCore() {
  let broadcast: (message: CoreMessage) => void = () => {}
  const state = { chats: [] as unknown[], closed: 0, holds: [] as [string, boolean][] }
  const own: Record<string, unknown> = {
    onMessage: (listener: typeof broadcast) => (broadcast = listener),
    chats: () => state.chats,
    startupProblems: () => [],
    windowClosed: () => state.closed++,
    holdAwakeForPhone: (key: string, on: boolean) => state.holds.push([key, on]),
    serveMcp: () => async () => {},
    handle: () => {},
  }
  const core = new Proxy(own, { get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : () => []) })
  return { core: core as unknown as Core, state, broadcast: (message: CoreMessage) => broadcast(message) }
}

async function serve(clock?: PresenceClock) {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-devices-'))
  cleanups.push(() => rmSync(garage, { recursive: true, force: true }))
  const access = openRemoteAccess({ garage, app: '0.6.0', name: 'box' })
  access.setPublicOrigin(PUBLIC, true)
  const stand = standInCore()
  const server = await startServer({ core: stand.core, port: 0, uiOrigin: UI, token: WINDOW_TOKEN, access, ...(clock && { presenceClock: clock }) })
  cleanups.push(() => server.close())
  const pair = () => (access.redeem(access.createPairingCode().code, 'Mac') as { token: string }).token
  return { ...stand, port: server.port, loopback: `http://127.0.0.1:${server.port}`, pair }
}

// A WebSocket client by hand, so the test decides when it reads (`pause`, as a device asleep or on a weak signal, lets
// the system's buffers fill and then the server's) and whether it answers pings. It never offers compression.
function rawSocket(port: number, token: string, origin: string, { answersPings = true, reading = true } = {}) {
  const socket = netConnect({ host: '127.0.0.1', port })
  cleanups.push(() => void socket.destroy())
  if (!reading) socket.pause()
  const texts: { type: string }[] = []
  let pings = 0
  let ended = false
  socket.on('close', () => (ended = true))
  socket.on('error', () => {})
  const write = (opcode: number, payload: Buffer) => {
    const mask = randomBytes(4)
    const head = payload.length < 126 ? Buffer.from([0x80 | opcode, 0x80 | payload.length]) : Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 0xff])
    socket.write(Buffer.concat([head, mask, payload.map((byte, i) => byte ^ mask[i % 4]!)]))
  }
  socket.once('connect', () =>
    socket.write(
      `GET /?token=${encodeURIComponent(token)} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\nOrigin: ${origin}\r\n\r\n`,
    ),
  )
  let chunks: Buffer[] = []
  let buffered = 0
  let upgraded = false
  socket.on('data', (chunk: Buffer) => {
    chunks.push(chunk)
    buffered += chunk.length
    let buffer = Buffer.concat(chunks)
    if (!upgraded) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end < 0) return
      upgraded = true
      buffer = buffer.subarray(end + 4)
    }
    // Server frames are never masked; a frame's length is read only once it's all here.
    for (;;) {
      if (buffer.length < 2) break
      let length = buffer[1]! & 0x7f
      let at = 2
      if (length === 126) {
        if (buffer.length < 4) break
        length = buffer.readUInt16BE(2)
        at = 4
      } else if (length === 127) {
        if (buffer.length < 10) break
        length = Number(buffer.readBigUInt64BE(2))
        at = 10
      }
      if (buffer.length < at + length) break
      const opcode = buffer[0]! & 0x0f
      const data = buffer.subarray(at, at + length)
      if (opcode === 1) texts.push(JSON.parse(String(data)) as { type: string })
      if (opcode === 9) {
        pings++
        if (answersPings) write(10, Buffer.from(data))
      }
      buffer = buffer.subarray(at + length)
    }
    chunks = [buffer]
    buffered = buffer.length
  })
  return {
    texts,
    pings: () => pings,
    ended: () => ended,
    buffered: () => buffered,
    pause: () => socket.pause(),
    resume: () => socket.resume(),
    // Asks the server something and waits for its answer, so everything sent before has been handled there.
    roundTrip: async () => {
      const before = texts.filter((m) => m.type === 'access.pong').length
      write(1, Buffer.from(JSON.stringify({ type: 'access.ping' })))
      await until(() => texts.filter((m) => m.type === 'access.pong').length > before, { what: 'access.pong' })
    },
  }
}

const yieldToSockets = () => new Promise<void>((resolve) => setImmediate(resolve))

it("cuts a device that stops reading once too much waits for it, while windows get every message; it then starts afresh", async () => {
  const { port, loopback, pair, broadcast, state } = await serve()
  const token = pair()
  const window = new WebSocket(`ws://127.0.0.1:${port}/?token=${WINDOW_TOKEN}`, { origin: UI, perMessageDeflate: false })
  cleanups.push(() => window.terminate())
  let windowGot = 0
  window.on('message', (data) => (JSON.parse(String(data)) as { type: string }).type === 'chat.delta' && windowGot++)
  // A window that stops reading too, as a window busy drawing does: never cut.
  const stuckWindow = rawSocket(port, WINDOW_TOKEN, UI)
  const mac = rawSocket(port, token, loopback)
  await until(() => window.readyState === WebSocket.OPEN && stuckWindow.texts.length > 0 && mac.texts.some((m) => m.type === 'snapshot'))
  expect(mac.texts.map((m) => m.type)).toEqual(['hello', 'snapshot'])
  mac.pause()
  stuckWindow.pause()

  const text = 'x'.repeat(1024 * 1024)
  let sent = 0
  while (state.closed === 0 && sent < 2 * (DEVICE_WAITING_BYTES / text.length)) {
    broadcast({ type: 'chat.delta', chatId: 'c1', text } as CoreMessage)
    sent++
    await yieldToSockets()
  }
  // Cut only past the cap, and the server let go of it (its close handled, so nothing waits for it any more). The
  // device hears of it once it reads again.
  await until(() => state.closed === 1, { what: 'the stalled device cut' })
  expect(sent * text.length).toBeGreaterThan(DEVICE_WAITING_BYTES)
  mac.resume()
  await until(() => mac.ended(), { what: 'the device to hear it was cut' })
  // Every message reached the window that reads, and the one that doesn't is still open, waiting past the cap.
  await until(() => windowGot === sent, { what: `${sent} messages to the window` })
  expect(stuckWindow.ended()).toBe(false)

  // Connecting again, it starts from a fresh snapshot with what changed while it was gone.
  state.chats = [{ id: 'c2', name: 'Added while it was cut' }]
  const again = rawSocket(port, token, loopback)
  await until(() => again.texts.some((m) => m.type === 'snapshot'))
  expect(again.texts.map((m) => m.type)).toEqual(['hello', 'snapshot'])
  expect(again.texts[1]).toMatchObject({ chats: [{ id: 'c2' }] })
}, 60_000)

it('cuts a Mac or phone that stops answering pings (which lets go of the computer), keeps one that answers, and never pings a window', async () => {
  const { clock, tick } = testClock()
  const { port, loopback, pair, state } = await serve(clock)
  const mac = rawSocket(port, pair(), loopback)
  const asleepMac = rawSocket(port, pair(), loopback, { answersPings: false })
  const asleepPhone = rawSocket(port, pair(), PUBLIC, { answersPings: false })
  const window = rawSocket(port, WINDOW_TOKEN, UI, { answersPings: false })
  await until(() => [mac, asleepMac, asleepPhone, window].every((s) => s.texts.some((m) => m.type === 'snapshot')))
  expect(state.holds).toEqual([['1', true]])

  tick()
  await until(() => [mac, asleepMac, asleepPhone].every((s) => s.pings() === 1), { what: 'a ping each' })
  await mac.roundTrip()
  tick()
  await until(() => asleepMac.ended() && asleepPhone.ended(), { what: 'the silent devices cut' })
  await until(() => state.holds.length === 2)
  expect(state.holds).toEqual([['1', true], ['1', false]])

  for (let i = 0; i < 5; i++) {
    tick()
    await until(() => mac.pings() === i + 2, { what: 'the next ping' })
    await mac.roundTrip()
  }
  expect(mac.ended()).toBe(false)
  expect(window.ended()).toBe(false)
  expect(window.pings()).toBe(0)
})

it('doesn’t cut a phone still taking in a big first frame on a slow link, and its ping is answered once that’s in', async () => {
  const { clock, tick } = testClock()
  const { port, pair, state } = await serve(clock)
  // A snapshot of 2 MB, as a phone with many chats gets; uncompressed here, so all of it goes on the wire.
  state.chats = Array.from({ length: 2048 }, (_, i) => ({ id: `c${i}`, page: 'x'.repeat(1024) }))
  // It reads nothing yet: everything sent waits in the system's buffers and the server's, as behind a weak signal.
  const phone = rawSocket(port, pair(), PUBLIC, { reading: false })
  await until(() => state.holds.length === 1, { what: 'the phone connected' })
  // Two intervals with no answer cut a socket that's had nothing big; this one has had 2 MB, which takes about 2
  // minutes at the slowest link counted on (phone-presence.ts).
  for (let i = 0; i < 4; i++) tick()
  phone.resume()
  await until(() => phone.texts.some((m) => m.type === 'snapshot') && phone.pings() === 1, { what: 'the snapshot, then the ping' })
  await phone.roundTrip()
  expect(phone.ended()).toBe(false)
  for (let i = 0; i < 3; i++) {
    tick()
    await until(() => phone.pings() === i + 2, { what: 'the next ping' })
    await phone.roundTrip()
  }
  expect(phone.ended()).toBe(false)
  expect(state.closed).toBe(0)
})

// take-back.ts deletes the core's copies of a message's files once they're sent, so a false "sent" would lose them.
it('a message its device is cut over counts as not sent, and one within the limit as sent', async () => {
  const sockets = openDeviceSockets({ holdAwake: () => {} })
  const server = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  cleanups.push(() => void server.close())
  const access = { isPublicOrigin: () => false, hello: () => ({ type: 'hello' }), list: () => [] } as unknown as Parameters<typeof sockets.addDevice>[3]
  const sent = new Promise<boolean[]>((resolve) =>
    server.on('connection', (socket, request) => {
      sockets.addDevice(socket, 'phone', request, access)
      const say = (size: number) => sockets.send(socket, { type: 'error', message: 'x'.repeat(size) })
      resolve([say(10), say(DEVICE_WAITING_BYTES + 1), say(10)])
    }),
  )
  await until(() => server.address() !== null)
  const device = new WebSocket(`ws://127.0.0.1:${(server.address() as { port: number }).port}`)
  device.on('error', () => {})
  expect(await sent).toEqual([true, false, false])
})
