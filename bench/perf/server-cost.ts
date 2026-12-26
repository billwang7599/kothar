// What Kothar's core costs per unit of work, for the server check (server-check.ts, docs/performance.md): CPU per
// streamed word, tool call, message and running agent, memory per chat, message and finished agent, what it uses idle,
// and its longest freeze.
//
// Never a total: each scenario runs at two or more sizes and reports the slope between them, so doing more work can't
// fail the check and the fixed cost and most of the machine's noise cancel out. `*.growth` is the cost of a unit at the
// largest size over its cost at a smaller one: about 1 when the cost is linear.
//
//   node bench/perf/server-cost.ts [--rounds 5] [--only streaming,sending] [--root ../base-checkout] [--out r.json]
import { spawn, type ChildProcess } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { WebSocket } from 'ws'
import type { Heap, Usage } from './server-core.ts'
import { median, pairedOrder } from './paired.ts'
import { HEAP_FLAGS, openBench, overMemory, peakMB, pinned, processMs, type Bench } from './server-env.ts'
import { messageFor, seedServer, type Load, type SeedChat } from './server-load.ts'

export type Metrics = Record<string, number>
export const REPO = fileURLToPath(new URL('../../', import.meta.url))
const ORIGIN = 'http://localhost:4318'

// ── Fits ─────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Each number's median over these rounds. */
export const medians = (rounds: Metrics[]): Metrics =>
  Object.fromEntries([...new Set(rounds.flatMap((r) => Object.keys(r)))].map((name) => [name, median(rounds.flatMap((r) => (name in r ? [r[name]!] : [])))]))

export type Point = { size: number; cost: number }

/** The least-squares line through the points: cost = fixed + perUnit × size. */
export function fit(points: Point[]) {
  const n = points.length
  const mx = points.reduce((sum, p) => sum + p.size, 0) / n
  const my = points.reduce((sum, p) => sum + p.cost, 0) / n
  const sxx = points.reduce((sum, p) => sum + (p.size - mx) ** 2, 0)
  if (sxx === 0) throw new Error('a slope needs two sizes')
  const perUnit = points.reduce((sum, p) => sum + (p.size - mx) * (p.cost - my), 0) / sxx
  return { perUnit, fixed: my - perUnit * mx }
}

/** How much more a unit costs between the two largest sizes than between the two smallest: 1 when the cost is linear,
 *  about 4 when it grows with the square of the size and the sizes go up 4×. Needs three sizes. */
export function growth(points: Point[]) {
  // A size measured more than once counts as its mean.
  const sorted = [...Map.groupBy(points, (p) => p.size)].map(([size, same]) => ({ size, cost: same.reduce((sum, p) => sum + p.cost, 0) / same.length })).sort((a, b) => a.size - b.size)
  const slope = (a: Point, b: Point) => (b.cost - a.cost) / (b.size - a.size)
  if (sorted.length < 3) throw new Error('growth needs three sizes')
  return slope(sorted.at(-2)!, sorted.at(-1)!) / slope(sorted[0]!, sorted[1]!)
}

// ── A core in its own process, and a window on it ────────────────────────────────────────────────────────────────

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const server = createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => resolve(port))
    })
  })

type Chat = { id: string; status?: string }
const DEADLINE_MS = 120_000

/** One core in a process of its own, with one window connected, as in the desktop app. */
class Server {
  readonly frames = { count: 0, bytes: 0 }
  readonly status = new Map<string, string>()
  /** The chats it started with. */
  readonly own = new Set<string>()
  private readonly child: ChildProcess
  private readonly dir: string
  private socket!: WebSocket
  private asked = 0
  private readonly answers = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>()
  private readonly checks = new Set<() => void>()
  private failure: Error | undefined

  private readonly kept: boolean
  private readonly bounded: boolean

  private constructor(child: ChildProcess, dir: string, kept: boolean, bounded: boolean) {
    this.kept = kept
    this.bounded = bounded
    this.child = child
    this.dir = dir
  }

  /** saves: an existing folder to start from (Saves), used in place; else a new one with these chats, deleted after. */
  static async start({ root, bench, cpus }: On, chats: SeedChat[] | string) {
    const dir = typeof chats === 'string' ? chats : mkdtempSync(join(tmpdir(), 'kothar-server-'))
    if (typeof chats !== 'string') seedServer(dir, chats)
    const port = await freePort()
    const options = { root, dir, port, token: 'perf', origin: ORIGIN }
    const node = [process.execPath, ...(bench ? HEAP_FLAGS : ['--expose-gc']), fileURLToPath(new URL('./server-core.ts', import.meta.url)), JSON.stringify(options)]
    // taskset becomes the command it's given, so the child's pid is the core's own.
    const [command, ...args] = bench ? pinned(cpus ?? bench.coreCpus, node) : node
    const child = spawn(command!, args, { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] })
    const server = new Server(child, dir, typeof chats === 'string', !!bench)
    let said = ''
    child.stderr!.on('data', (text) => (said = (said + text).slice(-2000)))
    // Node ends a process past its heap with SIGABRT.
    const stopped = (code: number | null, signal: string | null) =>
      new Error(`the core ${signal === 'SIGABRT' || code === 134 ? 'ran out of the memory this check gives it (server-env.ts)' : `stopped (${signal ?? `exit ${code}`})`}\n${said}`)
    try {
      await new Promise<void>((resolve, reject) => {
        child.once('error', reject)
        child.once('exit', (code, signal) => reject(stopped(code, signal)))
        child.once('message', () => resolve())
      })
      child.removeAllListeners('exit')
      child.on('exit', (code, signal) => server.fail(stopped(code, signal)))
      child.on('message', ({ id, value, error }: { id: number; value?: unknown; error?: string }) => {
        const answer = server.answers.get(id)
        server.answers.delete(id)
        if (error) answer?.reject(new Error(error))
        else answer?.resolve(value)
      })
      await server.connect(port)
      // More than two subagents at once; the check never limits how much work there is.
      server.send({ type: 'workers.set', limit: -1 })
      return server
    } catch (error) {
      await server.close()
      throw error
    }
  }

  private connect(port: number) {
    return new Promise<void>((resolve, reject) => {
      this.socket = new WebSocket(`ws://127.0.0.1:${port}/?token=perf`, { origin: ORIGIN, perMessageDeflate: false })
      this.socket.once('error', reject)
      this.socket.on('message', (data: Buffer) => {
        this.frames.count++
        this.frames.bytes += data.length
        // Streamed words need no reading; parsing them would only keep this process busy.
        const type = data.subarray(0, 40).toString()
        if (type.startsWith('{"type":"chat.delta"') || type.startsWith('{"type":"chat.entry"')) return
        const message = JSON.parse(String(data))
        if (message.type === 'snapshot') {
          for (const chat of message.chats as Chat[]) {
            this.status.set(chat.id, chat.status ?? 'idle')
            this.own.add(chat.id)
          }
          resolve()
        }
        if (message.type === 'chat.added') this.status.set(message.chat.id, message.chat.status ?? 'idle')
        if (message.type === 'chat.removed') this.status.delete(message.chatId)
        if (message.type === 'chat.status') this.status.set(message.chatId, message.status)
        if (message.type === 'error') this.fail(new Error(`the core reported: ${message.message}`))
        for (const check of [...this.checks]) check()
      })
    })
  }

  private fail(error: Error) {
    this.failure ??= error
    for (const { reject } of this.answers.values()) reject(error)
    this.answers.clear()
    for (const check of [...this.checks]) check()
  }

  ask<T>(what: string) {
    if (this.failure) return Promise.reject(this.failure)
    const id = ++this.asked
    return new Promise<T>((resolve, reject) => {
      this.answers.set(id, { resolve, reject })
      this.child.send({ id, ask: what })
    })
  }

  send(message: object) {
    this.socket.send(JSON.stringify(message))
  }

  /** Resolves once done() is true; looked at after every message from the core. */
  until(done: () => boolean, what: string) {
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => finish(new Error(`timed out waiting for ${what}`)), DEADLINE_MS)
      const finish = (error?: Error) => {
        clearTimeout(timer)
        this.checks.delete(check)
        if (error) reject(error)
        else resolve()
      }
      const check = () => (this.failure ? finish(this.failure) : done() && finish())
      this.checks.add(check)
      check()
    })
  }

  /** Sends each chat a message that asks for load, and waits for every turn to end. */
  async turns(chats: string[], load: Load) {
    for (const id of chats) this.status.set(id, 'sent')
    for (const id of chats) this.send({ type: 'chat.send', chatId: id, text: messageFor(load) })
    await this.until(() => chats.every((id) => this.status.get(id) === 'idle'), 'turns to end')
  }

  /** What fn made the core do. */
  async measured(fn: () => Promise<unknown>, { idle = false } = {}) {
    await this.ask(idle ? 'startIdle' : 'start')
    const { count, bytes } = this.frames
    await fn()
    const usage = await this.ask<Usage>('stop')
    const over = this.bounded && overMemory(peakMB(this.child.pid!))
    if (over) throw new Error(over)
    return { ...usage, frames: this.frames.count - count, sentKB: (this.frames.bytes - bytes) / 1024 }
  }

  /** Waits until the core has nothing left to do: Memory's summaries start 2 s after a turn, and follow one another. */
  async settle() {
    const cpu = async () => {
      const { user, system } = await this.ask<NodeJS.CpuUsage>('cpu')
      return (user + system) / 1000
    }
    let quiet = 0
    let last = await cpu()
    for (const start = Date.now(); quiet < 9; ) {
      // real-time: quiet can only be seen by waiting; a debounced summary shows as CPU used after a pause.
      await wait(250)
      const now = await cpu()
      quiet = now - last < 8 ? quiet + 1 : 0
      last = now
      if (Date.now() - start > DEADLINE_MS) throw new Error('the core never went quiet')
    }
  }

  async close() {
    this.child.removeAllListeners('exit')
    if (this.child.exitCode === null && this.child.signalCode === null && this.child.connected) {
      const gone = new Promise<void>((resolve) => this.child.once('exit', () => resolve()))
      const stop = setTimeout(() => this.child.kill('SIGKILL'), 10_000)
      this.child.send({ id: 0, ask: 'close' })
      await gone
      clearTimeout(stop)
    }
    this.socket?.terminate()
    if (!this.kept) rmSync(this.dir, { recursive: true, force: true })
  }

  get cpuMs() {
    return processMs(this.child.pid!)
  }
}

type Measured = Awaited<ReturnType<Server['measured']>>
/** What to run: a checkout's core, on the bench's cores (server-env.ts), or anywhere to show what that's worth.
 *  cpus: other ones, for a core whose CPU time isn't read. */
export type On = { root: string; bench?: Bench; cpus?: number[] }

class Disturbed extends Error {}
/** A core with these chats, once it has nothing left to do; timed says its CPU is what's measured, so the cores it runs
 *  on must be its alone. */
const withServer = async <T>(on: On, chats: SeedChat[] | string, run: (server: Server) => Promise<T>, { timed = true } = {}) => {
  const server = await Server.start(on, chats)
  try {
    await server.settle()
    const ownMs = on.bench && server.cpuMs
    const watched = timed ? on.bench?.watch() : undefined
    const result = await run(server)
    const why = watched?.(server.cpuMs - ownMs!)
    if (why) throw new Disturbed(why)
    return result
  } finally {
    await server.close()
  }
}

const TRIES = 4
/** Runs a scenario again when other work got onto its cores; "not measured" when that keeps happening. */
async function undisturbed(name: string, run: () => Promise<Metrics>) {
  for (let i = 1; ; i++) {
    try {
      return await run()
    } catch (error) {
      if (!(error instanceof Disturbed)) throw error
      console.error(`  ${name}: ${error.message}; again`)
      if (i === TRIES) throw Object.assign(new Error(`${name}: ${error.message}, ${TRIES} times in a row`), { code: 'PERF_MACHINE_BUSY' })
    }
  }
}
const named = (name: string, count: number, turns = 0): SeedChat[] => Array.from({ length: count }, (_, i) => ({ id: `${name}${i}`, turns }))
const points = (runs: { size: number; used: Measured }[], cost: (used: Measured) => number): Point[] => runs.map(({ size, used }) => ({ size, cost: cost(used) }))
const longest = (runs: { used: Measured }[]) => Math.max(...runs.map(({ used }) => used.blockMs))

// ── Scenarios ────────────────────────────────────────────────────────────────────────────────────────────────────

/** One chat streaming replies of different lengths, then turns with different numbers of tool calls. */
async function streaming(on: On): Promise<Metrics> {
  return withServer(on, named('chat', 3), async (server) => {
    // Run once unmeasured, so the slope isn't the JIT compiling the code.
    await server.turns(['chat0'], { words: 60_000, tools: 1500 })
    const words = []
    const tools = []
    for (let i = 0; i < 2; i++) {
      for (const size of [10_000, 30_000, 90_000]) words.push({ size: size / 1000, used: await server.measured(() => server.turns(['chat1'], { words: size })) })
      for (const size of [200, 600, 1800]) tools.push({ size, used: await server.measured(() => server.turns(['chat2'], { tools: size })) })
    }
    return {
      'words.cpuMsPer1000': fit(points(words, (u) => u.cpuMs)).perUnit,
      'words.growth': growth(points(words, (u) => u.cpuMs)),
      'words.framesPer1000': fit(points(words, (u) => u.frames)).perUnit,
      'words.sentKBPer1000': fit(points(words, (u) => u.sentKB)).perUnit,
      'words.blockMs': longest(words),
      'tools.cpuMsPerCall': fit(points(tools, (u) => u.cpuMs)).perUnit,
      'tools.growth': growth(points(tools, (u) => u.cpuMs)),
      'tools.sentKBPerCall': fit(points(tools, (u) => u.sentKB)).perUnit,
      'tools.writtenKBPerCall': fit(points(tools, (u) => u.writtenKB)).perUnit,
      'tools.writesPerCall': fit(points(tools, (u) => u.fileWrites)).perUnit,
      'tools.readsPerCall': fit(points(tools, (u) => u.fileReads)).perUnit,
      'tools.flushesPerCall': fit(points(tools, (u) => u.flushes)).perUnit,
      'tools.processesPerCall': fit(points(tools, (u) => u.processes)).perUnit,
      'tools.blockMs': longest(tools),
    }
  })
}

const AGENT: Load = { words: 1000, tools: 12 }

/** Agents in chats of their own, all at once: the CPU one more takes for the same turn, Memory's summaries included. */
async function agents(on: On): Promise<Metrics> {
  return withServer(on, named('agent', 32), async (server) => {
    const ids = [...server.status.keys()].filter((id) => id.startsWith('agent'))
    for (let i = 0; i < 2; i++) await server.turns(ids, AGENT)
    await server.settle()
    const runs: { size: number; used: Measured }[] = []
    for (const size of [1, 4, 16, 32]) {
      runs.push({ size, used: await server.measured(async () => {
        await server.turns(ids.slice(0, size), AGENT)
        await server.settle()
      }) })
    }
    const cpu = points(runs, (u) => u.cpuMs)
    return {
      'agents.cpuMsEach': fit(cpu).perUnit,
      'agents.growth': growth(cpu.slice(1)),
      'agents.sentKBEach': fit(points(runs, (u) => u.sentKB)).perUnit,
      'agents.writesEach': fit(points(runs, (u) => u.fileWrites)).perUnit,
      'agents.flushesEach': fit(points(runs, (u) => u.flushes)).perUnit,
      'agents.processesEach': fit(points(runs, (u) => u.processes)).perUnit,
      'agents.blockMsEach': fit(points(runs, (u) => u.blockMs)).perUnit,
    }
  })
}

/** One short message in chats of different lengths: Kothar's chats are endless, so length should cost next to nothing. */
async function sending(on: On): Promise<Metrics> {
  const SENDS = 10
  const chats = [{ id: 'short', turns: 20 }, { id: 'medium', turns: 2000 }, { id: 'long', turns: 8000 }]
  return withServer(on, savesFor(on, [{ id: 'warm', turns: 200 }, ...chats]), async (server) => {
    for (let i = 0; i < 40; i++) await server.turns(['warm'], { words: 20 })
    // Each chat's first message rebuilds what's kept of it, once per start; that isn't what a message costs.
    for (const { id } of chats) await server.turns([id], { words: 20 })
    await server.settle()
    const runs: { size: number; used: Measured }[] = []
    for (const { id, turns } of chats) {
      const used = await server.measured(async () => {
        for (let i = 0; i < SENDS; i++) await server.turns([id], { words: 20 })
        await server.settle()
      })
      runs.push({ size: (turns * 2) / 1000, used })
    }
    const cpu = points(runs, (u) => u.cpuMs / SENDS)
    const perSend = (cost: (used: Measured) => number) => cost(runs[0]!.used) / SENDS
    return {
      'send.cpuMsShort': cpu[0]!.cost,
      'send.cpuMsLong': cpu[2]!.cost,
      'send.cpuMsPer1000Messages': fit(cpu).perUnit,
      'send.writtenKB': perSend((u) => u.writtenKB),
      'send.writtenKBPer1000Messages': fit(points(runs, (u) => u.writtenKB / SENDS)).perUnit,
      'send.writes': perSend((u) => u.fileWrites),
      'send.reads': perSend((u) => u.fileReads),
      'send.flushes': perSend((u) => u.flushes),
      'send.processes': perSend((u) => u.processes),
      'send.blockMs': longest(runs),
    }
  })
}

/** CPU with nothing happening, in a core with no chats and in one with many. */
async function idle(on: On): Promise<Metrics> {
  const SECONDS = 4
  const cpuOf = (chats: SeedChat[]) =>
    withServer(on, chats, async (server) => {
      // real-time: idle CPU is what's used over a stretch of nothing.
      const used = await server.measured(() => wait(SECONDS * 1000), { idle: true })
      return used.cpuMs / SECONDS
    })
  const none = await cpuOf([])
  const many = await cpuOf(named('chat', 200, 5))
  return { 'idle.cpuMsPerS': none, 'idle.cpuMsPerSPer100Chats': (many - none) / 2 }
}

const heapKB = async (server: Server) => {
  const { heapMB, externalMB } = await server.ask<Heap>('heap')
  return (heapMB + externalMB) * 1024
}
const untimed = { timed: false }

/** Memory of open chats and of what's in them, from cores started with different saves. */
async function memoryOf(on: On): Promise<Metrics> {
  const of = (chats: SeedChat[]) =>
    withServer(on, chats, async (server) => ({ KB: await heapKB(server), rssMB: (await server.ask<Heap>('heap')).rssMB }), untimed)
  const [few, many, long] = await Promise.all([of(named('chat', 10)), of(named('chat', 210)), of(named('chat', 10, 500))])
  return {
    'memory.startMB': few.KB / 1024,
    'memory.startRssMB': few.rssMB,
    'memory.KBPerChat': (many.KB - few.KB) / 200,
    // Messages as the user counts them, theirs and the replies: 10 chats of 1,000.
    'memory.KBPer1000Messages': (long.KB - few.KB) / 10,
  }
}

/** Memory an agent holds half way through its turn, and what it leaves in its chat's core once the turn is over. */
async function running(on: On, sizes = [1, 4, 16, 32]): Promise<Metrics> {
  return withServer(on, named('agent', 32), async (server) => {
    const ids = [...server.status.keys()].filter((id) => id.startsWith('agent'))
    await server.turns(ids, AGENT)
    await server.settle()
    const held: Point[] = []
    for (const size of sizes) {
      const using = ids.slice(0, size)
      const before = await heapKB(server)
      await server.ask('hold')
      const ended = server.turns(using, { ...AGENT, park: true })
      // real-time: a parked agent says nothing more, so there is no message to wait for.
      for (const start = Date.now(); (await server.ask<number>('parked')) < size; await wait(20)) if (Date.now() - start > DEADLINE_MS) throw new Error('agents never got half way')
      held.push({ size, cost: (await heapKB(server)) - before })
      await server.ask('release')
      await ended
      await server.settle()
    }
    return { 'agents.heapKBEach': fit(held).perUnit }
  }, untimed)
}

/** Rounds of subagents that finish and go: what each leaves behind, its report in the lead's chat included. */
async function finished(on: On, rounds = 5): Promise<Metrics> {
  const EACH = 16
  return withServer(on, [{ id: 'lead', turns: 5 }], async (server) => {
    const gone = () => server.status.get('lead') === 'idle' && ![...server.status.keys()].some((id) => id !== 'lead' && !server.own.has(id))
    const round = async () => {
      server.status.set('lead', 'sent')
      server.send({ type: 'chat.send', chatId: 'lead', text: messageFor({ words: 10, spawn: EACH, task: { words: 200, tools: 4 } }) })
      await server.until(gone, 'subagents to finish')
      await server.settle()
    }
    for (let i = 0; i < 2; i++) await round()
    const kept: Point[] = []
    for (let i = 0; i < rounds; i++) {
      kept.push({ size: i * EACH, cost: await heapKB(server) })
      await round()
    }
    return { 'finished.keptKBEach': fit(kept).perUnit }
  }, untimed)
}

/** Saves whose summaries Memory has already written, made once per checkout: writing them for thousands of messages
 *  takes longer than the measurement. Each core starts from the same copy, at the same path. */
const made = new Map<string, string>()
export async function prepareSaves(on: On, chats: SeedChat[]) {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-server-'))
  seedServer(dir, chats)
  made.set(on.root, dir)
  await withServer(on, dir, async () => {}, untimed)
  cpSync(dir, `${dir}.saved`, { recursive: true })
}
const savesFor = (on: On, chats: SeedChat[]) => {
  const dir = made.get(on.root)
  if (!dir) return chats
  rmSync(dir, { recursive: true, force: true })
  cpSync(`${dir}.saved`, dir, { recursive: true })
  return dir
}
const LONG_CHATS = [{ id: 'warm', turns: 200 }, { id: 'short', turns: 20 }, { id: 'medium', turns: 2000 }, { id: 'long', turns: 8000 }]
export const dropSaves = () => {
  for (const dir of made.values()) for (const path of [dir, `${dir}.saved`]) if (existsSync(path)) rmSync(path, { recursive: true, force: true })
  made.clear()
}

type Scenario = (on: On) => Promise<Metrics>
/** Timed ones run one after another, alone on their cores; the ones that only read memory don't mind company. */
export const TIMED: Record<string, Scenario> = { streaming, agents, sending, idle }
export const UNTIMED: Record<string, Scenario> = { memory: memoryOf, running: (on) => running(on), finished: (on) => finished(on) }

/** One round of the scenarios named (all of them by default). */
export async function round(on: On, only: string[] = []): Promise<Metrics> {
  const wanted = (all: Record<string, Scenario>) => Object.entries(all).filter(([name]) => !only.length || only.includes(name))
  const out: Metrics = {}
  if (wanted(TIMED).some(([name]) => name === 'sending') && !made.has(on.root)) await prepareSaves(on, LONG_CHATS)
  for (const [name, run] of wanted(TIMED)) Object.assign(out, await timedAs(name, () => undisturbed(name, () => run(on))))
  for (const result of await Promise.all(wanted(UNTIMED).map(([name, run]) => timedAs(name, () => run(on))))) Object.assign(out, result)
  return out
}
const timedAs = async <T>(name: string, run: () => Promise<T>) => {
  const started = Date.now()
  const result = await run()
  if (process.env.PERF_VERBOSE) console.error(`  ${name} ${((Date.now() - started) / 1000).toFixed(1)}s`)
  return result
}

// ── The short version, for every PR ──────────────────────────────────────────────────────────────────────────────

/** Core processes a side: the same code costs a few percent more or less in one process than in another, for as long as
 *  it lives, so rounds in one process say nothing about the next. Each process counts once in the verdict. */
export const QUICK_PROCESSES = 3
/** Rounds in each process: together they make its one number. */
export const QUICK_ROUNDS = 2
const QUICK_LONG = 4000
const QUICK_CHATS: SeedChat[] = [{ id: 'talk', turns: 0 }, { id: 'tools', turns: 0 }, { id: 'short', turns: 20 }, { id: 'long', turns: QUICK_LONG }, ...named('agent', 32), ...named('other', 100, 5)]
const QUICK_SENDS = 10

/** One side's round: everything timed once, on a core that's already warm. */
async function quickRound(server: Server): Promise<Metrics> {
  const agents = named('agent', 32).map(({ id }) => id)
  const sends = async (id: string) => {
    const used = await server.measured(async () => {
      for (let i = 0; i < QUICK_SENDS; i++) await server.turns([id], { words: 20 })
    })
    return { size: 0, used }
  }
  const sizes = async (each: number[], run: (size: number) => Promise<void>) => {
    const out: { size: number; used: Measured }[] = []
    for (const size of each) out.push({ size, used: await server.measured(() => run(size)) })
    return out
  }
  const short = await sends('short')
  const long = await sends('long')
  const tools = await sizes([100, 300, 900], (size) => server.turns(['tools'], { tools: size }))
  const words = await sizes([5, 15, 45], (size) => server.turns(['talk'], { words: size * 1000 }))
  const busy = await sizes([4, 12, 32], (size) => server.turns(agents.slice(0, size), AGENT))
  // Memory's summaries of all those turns start 2 s after each one.
  const after = await server.measured(() => server.settle())
  const cpu = (u: Measured) => u.cpuMs
  const slope = (runs: typeof words, cost: (used: Measured) => number) => fit(points(runs, cost)).perUnit
  return {
    'words.cpuMsPer1000': slope(words, cpu),
    'words.growth': growth(points(words, cpu)),
    'words.framesPer1000': slope(words, (u) => u.frames),
    'words.sentKBPer1000': slope(words, (u) => u.sentKB),
    'words.blockMs': longest(words),
    'tools.cpuMsPerCall': slope(tools, cpu),
    'tools.growth': growth(points(tools, cpu)),
    'tools.sentKBPerCall': slope(tools, (u) => u.sentKB),
    'tools.writtenKBPerCall': slope(tools, (u) => u.writtenKB),
    'tools.writesPerCall': slope(tools, (u) => u.fileWrites),
    'tools.readsPerCall': slope(tools, (u) => u.fileReads),
    'tools.flushesPerCall': slope(tools, (u) => u.flushes),
    'tools.processesPerCall': slope(tools, (u) => u.processes),
    'tools.blockMs': longest(tools),
    'agents.cpuMsEach': slope(busy, cpu),
    'agents.growth': growth(points(busy, cpu)),
    'agents.sentKBEach': slope(busy, (u) => u.sentKB),
    'agents.writesEach': slope(busy, (u) => u.fileWrites),
    'agents.flushesEach': slope(busy, (u) => u.flushes),
    'agents.processesEach': slope(busy, (u) => u.processes),
    // Turns sent at the same instant start in one go, so this block is as long as there are agents: per agent, then.
    'agents.blockMsEach': slope(busy, (u) => u.blockMs),
    'send.cpuMsShort': short.used.cpuMs / QUICK_SENDS,
    'send.cpuMsLong': long.used.cpuMs / QUICK_SENDS,
    'send.cpuMsPer1000Messages': (long.used.cpuMs - short.used.cpuMs) / QUICK_SENDS / ((QUICK_LONG * 2) / 1000),
    'send.writtenKB': short.used.writtenKB / QUICK_SENDS,
    'send.writes': short.used.fileWrites / QUICK_SENDS,
    'send.reads': short.used.fileReads / QUICK_SENDS,
    'send.flushes': short.used.flushes / QUICK_SENDS,
    'send.processes': short.used.processes / QUICK_SENDS,
    'send.blockMs': longest([short, long]),
    // The four chats and 32 agents above, each summed up once.
    'summary.cpuMsPerChat': after.cpuMs / 36,
    'summary.blockMs': after.blockMs,
  }
}

/**
 * The short version: QUICK_PROCESSES times over, a new core of each checkout, warmed, then measured in turn
 * (pairedOrder) while the other sits idle. Both sit on the same two cores, so whatever changes there hits both alike.
 * Returns one set of numbers a process, the median of its rounds. Heap needs no quiet and no base: it's read meanwhile,
 * on the CPUs left over, from this checkout only.
 */
export async function quick(bench: Bench, roots: { head: string; base?: string }, rounds = QUICK_ROUNDS, processes = QUICK_PROCESSES) {
  const out = { head: [] as Metrics[], base: [] as Metrics[] }
  const memory = timedAs('heap', async () => {
    const on = { root: roots.head, bench, cpus: bench.otherCpus }
    return Object.assign({}, ...(await Promise.all([memoryOf(on), running(on), finished(on, 9)]))) as Metrics
  })
  // It's awaited last; without this a failure before then would end the process instead of reaching the caller.
  memory.catch(() => {})
  try {
    let idle: Metrics = {}
    for (let i = 0; i < processes; i++) {
      const pair = await quickPair(bench, roots, rounds, i === processes - 1)
      for (const side of ['head', 'base'] as const) if (roots[side]) out[side].push(medians(pair[side]))
      idle = pair.idle
    }
    Object.assign(out.head[0]!, idle, await memory)
    return out
  } finally {
    // Its cores are this process's to stop too.
    await memory.catch(() => {})
  }
}

/** One core of each checkout, from start to stop: every round of each, and what the head's uses idle when asked. */
async function quickPair(bench: Bench, roots: { head: string; base?: string }, rounds: number, readIdle: boolean) {
  const out = { head: [] as Metrics[], base: [] as Metrics[], idle: {} as Metrics }
  const servers = new Map<'head' | 'base', Server>()
  try {
    await timedAs('start', () =>
      Promise.all(
        (['base', 'head'] as const).filter((side) => roots[side]).map(async (side) => {
          const server = await Server.start({ root: roots[side]!, bench }, QUICK_CHATS)
          servers.set(side, server)
          await server.settle()
          // Each chat's first message rebuilds what's kept of it, and the first of everything compiles the code.
          // Once is enough: on kothar-ci a second warm round read as the rounds after it did.
          await quickRound(server)
        }),
      ),
    )
    const measure = async (side: 'head' | 'base') => {
      const used = () => [...servers.values()].reduce((sum, server) => sum + server.cpuMs, 0)
      const before = used()
      const watched = bench.watch()
      const result = await quickRound(servers.get(side)!)
      const why = watched(used() - before)
      if (why) throw new Disturbed(why)
      out[side].push(result)
      return {}
    }
    const order = roots.base ? pairedOrder(rounds) : Array.from({ length: rounds }, () => 'head' as const)
    for (const side of order) await timedAs(`round ${side}`, () => undisturbed('round', () => measure(side)))
    if (readIdle) {
      // real-time: idle CPU is what's used over a stretch of nothing, here with 136 chats.
      const idle = await servers.get('head')!.measured(() => wait(3000), { idle: true })
      out.idle = { 'idle.cpuMsPerS': idle.cpuMs / 3 }
    }
    return out
  } finally {
    await Promise.all([...servers.values()].map((server) => server.close()))
  }
}

export const rounded = (n: number) => Number(n.toPrecision(4))

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const option = (name: string, fallback = '') => {
    const i = process.argv.indexOf(`--${name}`)
    return i >= 0 ? process.argv[i + 1]! : fallback
  }
  // --unpinned: on whatever cores and memory the system gives, to show what fixing them is worth. Never a baseline.
  const { takeLock } = await import('../../scripts/ci-lock.mjs')
  const { waitForQuiet } = await import('./run.ts')
  const lock = await takeLock('perf')
  const rounds: Metrics[] = []
  try {
    await waitForQuiet()
    const bench = process.argv.includes('--unpinned') ? undefined : await openBench()
    const on = { root: option('root') || REPO, bench }
    for (let i = 0; i < Number(option('rounds', '1')); i++) rounds.push(await round(on, option('only').split(',').filter(Boolean)))
    if (option('out')) writeFileSync(option('out'), JSON.stringify({ environment: bench?.environment, rounds }, null, 2))
  } finally {
    dropSaves()
    await lock.release()
  }
  for (const name of Object.keys(rounds[0]!)) {
    const values = rounds.map((r) => r[name]!)
    const spread = ((Math.max(...values) - Math.min(...values)) / Math.abs(median(values))) * 100
    console.log(`${name.padEnd(34)} ${rounded(median(values))}   ${rounded(Math.min(...values))}–${rounded(Math.max(...values))} (${spread.toFixed(0)}%)`)
  }
}
