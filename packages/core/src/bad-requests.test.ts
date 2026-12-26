// No request can end the core, whoever sends it and whatever it holds (server.ts). Each one here goes to the real server
// in a process of its own (bad-requests.child.ts), where an error nothing catches ends the process as it would end the
// core; then an ordinary request has to be answered by that same process.
import { fork, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { connect } from 'node:net'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { DEVICE_KEY_HEADER } from './shared.ts'
import { until } from './test-wait.ts'

const UI = 'http://localhost:4318'
const PUBLIC = 'https://box.example.ts.net'
const TOKEN = 'window-token-0123456789'
const CLI_TOKEN = 'cli-token-0123456789'

type Running = { proc: ChildProcess; port: number; errors: () => string }
let running: Running | undefined
const cleanups: (() => void)[] = []
afterEach(() => cleanups.splice(0).forEach((cleanup) => cleanup()))
// Disconnected, it clears its folder and exits.
afterAll(async () => {
  if (!running || !alive(running.proc)) return
  const gone = new Promise((resolve) => running!.proc.once('exit', resolve))
  running.proc.disconnect()
  await gone
})

const alive = (proc: ChildProcess) => proc.exitCode === null && proc.signalCode === null

// One process serves every test, and a new one only when the last ended.
async function server(): Promise<Running> {
  if (running && alive(running.proc)) return running
  const proc = fork(join(import.meta.dirname, 'bad-requests.child.ts'), [UI, TOKEN, CLI_TOKEN, PUBLIC], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
  let errors = ''
  proc.stderr!.on('data', (chunk) => (errors += chunk))
  const port = await new Promise<number>((resolve, reject) => {
    proc.on('message', (message: { port?: number }) => message.port && resolve(message.port))
    proc.once('exit', () => reject(new Error(`The server never started: ${errors}`)))
  })
  return (running = { proc, port, errors: () => errors })
}

// Sends these exact bytes and gives everything that comes back once the server closes the connection.
function send(port: number, bytes: string | Buffer, then?: Buffer) {
  return new Promise<string>((resolve) => {
    let reply = ''
    const socket = connect(port, '127.0.0.1', () => socket.write(bytes))
    cleanups.push(() => socket.destroy())
    socket.on('data', (chunk) => {
      if (then && !reply) socket.write(then)
      reply += chunk.toString('latin1')
    })
    socket.on('error', () => {})
    socket.on('close', () => resolve(reply))
  })
}
const statusOf = (reply: string) => Number(reply.split(' ')[1])
const http = (port: number, target: string, { method = 'GET', headers = {} as Record<string, string> } = {}) =>
  send(port, [`${method} ${target} HTTP/1.1`, ...Object.entries({ host: `127.0.0.1:${port}`, connection: 'close', ...headers }).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n'))
const upgrade = (port: number, target: string, headers: Record<string, string>, then?: Buffer) => {
  const all = {
    host: `127.0.0.1:${port}`,
    connection: 'Upgrade',
    upgrade: 'websocket',
    'sec-websocket-version': '13',
    'sec-websocket-key': randomBytes(16).toString('base64'),
    ...headers,
  }
  return send(port, [`GET ${target} HTTP/1.1`, ...Object.entries(all).map(([k, v]) => `${k}: ${v}`), '', ''].join('\r\n'), then)
}

// The same process still answers an ordinary request.
async function stillUp({ proc, port, errors }: Running) {
  const page = await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)
  expect(alive(proc) && page?.status, errors()).toBe(200)
}

// An address the URL parser refuses: no host after the slashes, a broken one, a port that can't be.
const UNREADABLE = ['//', '//?token=x', 'http://[', 'http://x:99999/']

describe('an address that can’t be read', () => {
  it.each(UNREADABLE)('answers 400 for %s, without a token', async (target) => {
    const at = await server()
    expect(statusOf(await http(at.port, target))).toBe(400)
    await stillUp(at)
  })

  it.each(UNREADABLE)('refuses a socket asking for %s before it opens', async (target) => {
    const at = await server()
    expect(statusOf(await upgrade(at.port, target, { origin: UI }))).toBe(400)
    await stillUp(at)
  })

  it('answers odd encodings, methods and headers as any request without a token', async () => {
    const at = await server()
    const odd = [
      http(at.port, '/%'),
      http(at.port, '*', { method: 'OPTIONS' }),
      http(at.port, '/chats/%/image?path=%&token=x'),
      http(at.port, `/chats/%/attachments/%?token=${TOKEN}`),
      http(at.port, '/device', { headers: { cookie: '=;;%;__Host-kothar-device', [DEVICE_KEY_HEADER]: '%' } }),
      http(at.port, '/device', { headers: { origin: PUBLIC, cookie: '__Host-kothar-device=%ff', [DEVICE_KEY_HEADER]: '..' } }),
      http(at.port, '/fonts?token=..', { headers: { origin: PUBLIC } }),
      http(at.port, '/mcp', { headers: { host: '//' } }),
      http(at.port, '/', { headers: { origin: '//', host: '[', 'if-none-match': ',,"', 'accept-encoding': ';q=;,' } }),
      http(at.port, '/nothing', { method: 'CONNECT' }),
    ]
    for (const reply of await Promise.all(odd)) expect(statusOf(reply) < 500 || reply === '', reply).toBe(true)
    await stillUp(at)
  })
})

// Client frames by hand: ws's own client can't send broken ones.
const BROKEN = {
  'an unmasked frame': Buffer.from([0x81, 0x01, 0x41]),
  'a frame of an unknown kind': Buffer.from([0x83, 0x80, 0, 0, 0, 0]),
  'text that isn’t UTF-8': Buffer.from([0x81, 0x81, 0, 0, 0, 0, 0xff]),
  'a message past the size limit': Buffer.concat([Buffer.from([0x81, 0xff, 0, 0, 0, 1, 0, 0, 0, 0]), Buffer.alloc(4)]),
}

describe('a broken socket frame', () => {
  const cases = Object.entries(BROKEN).flatMap(([what, frame]) => [[what, 'signed in', TOKEN, frame] as const, [what, 'without a good token', 'wrong', frame] as const])
  it.each(cases)('closes only the socket that sent %s, %s', async (_what, _who, token, frame) => {
    const at = await server()
    const window = new WebSocket(`ws://127.0.0.1:${at.port}/?token=${CLI_TOKEN}`)
    cleanups.push(() => window.close())
    await new Promise((resolve) => (window.onmessage = resolve))
    expect(statusOf(await upgrade(at.port, `/?token=${token}`, { origin: UI }, frame))).toBe(101)
    await stillUp(at)
    expect(window.readyState).toBe(WebSocket.OPEN)
  })
})

describe('a file that can’t be served', () => {
  const routes = (path: string) => [`/chats/c/attachments/${path}`, `/chats/c/image?path=${path}`, `/chats/c/file?path=${path}`, `/extensions/x/files?path=${path}`]
  const withToken = (route: string) => `${route}${route.includes('?') ? '&' : '?'}token=${TOKEN}`

  it.each(routes('gone').concat(routes('folder')))('ends only the answer when the file fails as it’s read: %s', async (route) => {
    const at = await server()
    await http(at.port, withToken(route))
    await stillUp(at)
  })

  it('answers 404 when looking for it fails, and 500 when removing it does', async () => {
    const at = await server()
    expect(statusOf(await http(at.port, withToken('/extensions/x/files?path=throws')))).toBe(404)
    expect(statusOf(await http(at.port, withToken('/chats/c/image?path=throws')))).toBe(404)
    expect(statusOf(await http(at.port, withToken(`/uploads/${'0'.repeat(32)}`), { method: 'DELETE', headers: { origin: UI } }))).toBe(500)
    await stillUp(at)
  })

  it('serves an attachment whose name holds half a character', async () => {
    const at = await server()
    const reply = await http(at.port, withToken('/chats/c/attachments/odd-name'))
    expect(statusOf(reply)).toBe(200)
    expect(reply).toContain("filename*=UTF-8''%EF%BF%BD.txt")
    await stillUp(at)
  })

  it.each([withToken('/chats/c/image?path=big'), '/big.js'])('closes the file when a download is left halfway: %s', async (route) => {
    const at = await server()
    const files = () =>
      new Promise<number>((resolve) => {
        at.proc.once('message', (message: { files: number }) => resolve(message.files))
        at.proc.send('files')
      })
    const before = await files()
    const leave = () =>
      new Promise<void>((resolve) => {
        const socket = connect(at.port, '127.0.0.1', () => socket.write(`GET ${route} HTTP/1.1\r\nhost: x\r\n\r\n`))
        socket.once('data', () => socket.destroy())
        socket.on('error', () => {})
        socket.on('close', () => resolve())
      })
    await Promise.all(Array.from({ length: 5 }, leave))
    await until(async () => (await files()) <= before, { timeoutMs: 5000, what: 'the files to close' })
  })
})
