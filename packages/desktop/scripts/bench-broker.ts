// How much delay the broker (src/broker.ts) adds to a streaming reply. Three processes, as in the app: a stand-in for
// a server's core that streams a fake turn, the broker, and a client in place of the window. Each message carries the
// time it was sent (CLOCK_MONOTONIC, shared by processes on one machine); the client reads its arrival time. Rounds
// alternate between connecting straight to the core and through the broker.
//
//   node packages/desktop/scripts/bench-broker.ts [rounds=6] [messages=2000]
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { fileURLToPath } from 'node:url'
import WebSocket, { WebSocketServer } from 'ws'
import { startBroker } from '../src/broker.ts'

const WINDOW = 'http://127.0.0.1:4317'
const args = process.argv.slice(2)
const mode = args[0] === 'core' || args[0] === 'broker' ? args.shift()! : 'run'
const rest = args
const now = () => process.hrtime.bigint()
// A helper ends with the run that started it, even one that was killed.
if (mode !== 'run') process.stdin.on('end', () => process.exit(0)).resume()

if (mode === 'core') {
  // Streams `messages` deltas, one a millisecond (a fast engine), each about the size of a text delta event.
  const http = createServer()
  const wss = new WebSocketServer({ server: http })
  wss.on('connection', (socket) => {
    socket.on('message', (data) => {
      const count = Number(String(data))
      let sent = 0
      const text = 'x'.repeat(80)
      const timer = setInterval(() => {
        for (let i = 0; i < 2 && sent < count; i++, sent++)
          socket.send(`{"type":"chat.event","chatId":"c1","event":{"type":"text.delta","text":"${text}"},"t":"${now()}"}`)
        if (sent >= count) {
          clearInterval(timer)
          socket.send('done')
        }
      }, 1)
    })
  })
  http.listen(0, '127.0.0.1', () => console.log(JSON.stringify({ port: (http.address() as AddressInfo).port })))
} else if (mode === 'broker') {
  const corePort = Number(rest[0])
  const broker = await startBroker({
    windowOrigin: WINDOW,
    target: () => ({ base: `http://127.0.0.1:${corePort}`, origin: WINDOW, token: 'device-token-for-the-bench-000' }),
  })
  console.log(JSON.stringify({ url: broker.url, token: broker.token }))
} else {
  const rounds = Number(rest[0] ?? 6)
  const messages = Number(rest[1] ?? 2000)
  const self = fileURLToPath(import.meta.url)
  const children: ReturnType<typeof spawn>[] = []
  const start = (args: string[]) =>
    new Promise<Record<string, string | number>>((resolve, reject) => {
      const child = spawn(process.execPath, [self, ...args], { stdio: ['pipe', 'pipe', 'inherit'] })
      children.push(child)
      child.stdout.setEncoding('utf8')
      child.stdout.once('data', (line: string) => resolve(JSON.parse(line)))
      child.once('exit', (code) => reject(new Error(`${args[0]} exited ${code}`)))
    })
  const turn = (url: string) =>
    new Promise<number[]>((resolve, reject) => {
      const socket = new WebSocket(url, { origin: WINDOW })
      const delays: number[] = []
      socket.on('open', () => socket.send(String(messages)))
      socket.on('message', (data) => {
        const text = String(data)
        if (text === 'done') {
          socket.close()
          return resolve(delays)
        }
        const sent = BigInt(text.slice(text.lastIndexOf('"t":"') + 5, -2))
        delays.push(Number(now() - sent) / 1e6)
      })
      socket.on('error', reject)
    })
  const stats = (all: number[]) => {
    const sorted = [...all].sort((a, b) => a - b)
    const at = (p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))]!.toFixed(3)
    return { n: sorted.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: sorted.at(-1)!.toFixed(3) }
  }
  try {
    const core = await start(['core'])
    const broker = await start(['broker', String(core.port)])
    const direct = `ws://127.0.0.1:${core.port}/?token=x`
    const brokered = `${broker.url}/?token=${broker.token}`
    // One warm-up turn each, not counted.
    await turn(direct)
    await turn(brokered)
    const results = { direct: [] as number[], broker: [] as number[] }
    for (let i = 0; i < rounds; i++) {
      results.direct.push(...(await turn(direct)))
      results.broker.push(...(await turn(brokered)))
    }
    console.log('delay from send to arrival, ms')
    console.table({ direct: stats(results.direct), 'through broker': stats(results.broker) })
  } finally {
    for (const child of children) child.kill()
  }
}
