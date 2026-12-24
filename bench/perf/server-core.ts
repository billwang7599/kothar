// Kothar's core in a process of its own, for the server cost check (server-cost.ts): started with fork(), it runs one
// core on a scripted engine and answers the harness over IPC, so the harness's own CPU and memory never count. No real
// engine or model is ever called.
//
// It reads its own CPU (process.cpuUsage: every thread, so garbage collection and file work count), its heap after
// forced collections, its longest event-loop block, and counts of what it did (file operations, child processes),
// which don't move with the machine.
import childProcess from 'node:child_process'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { pathToFileURL } from 'node:url'
import { engineScript, loadOf, type Load } from './server-load.ts'

type Options = { root: string; dir: string; port: number; token: string; origin: string }
export type Usage = { cpuMs: number; blockMs: number; fileReads: number; fileWrites: number; writtenKB: number; flushes: number; processes: number }
export type Heap = { heapMB: number; externalMB: number; rssMB: number }

const options = JSON.parse(process.argv[2]!) as Options
const home = join(options.dir, 'home')
const garage = join(options.dir, 'main')

// ── Counts of what the core does, made before it loads so its imports of node:fs get these ───────────────────────

const counts = { fileReads: 0, fileWrites: 0, writtenBytes: 0, flushes: 0, processes: 0 }
const wrap = (target: any, name: string, note: (args: any[]) => void) => {
  const real = target[name]
  target[name] = function (this: unknown, ...args: any[]) {
    note(args)
    return real.apply(this, args)
  }
  // execFile and exec carry a promisified form; keep it.
  Object.defineProperties(target[name], Object.getOwnPropertyDescriptors(real))
}
const sizeOf = (data: unknown) => (typeof data === 'string' ? Buffer.byteLength(data) : ((data as ArrayBufferView)?.byteLength ?? 0))
for (const name of ['readFileSync', 'readFile', 'readdirSync', 'createReadStream']) wrap(fs, name, () => counts.fileReads++)
for (const name of ['writeFileSync', 'appendFileSync', 'writeSync', 'writeFile', 'appendFile']) {
  wrap(fs, name, ([, data]) => {
    counts.fileWrites++
    counts.writtenBytes += sizeOf(data)
  })
}
// A flush makes the main thread wait for the disk, a few ms on a quiet one and over 100 on a busy shared one. Counted,
// not done: the count is the code's, the wait is the machine's and would read as freezes.
fs.fsyncSync = () => void counts.flushes++
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync']) wrap(childProcess, name, () => counts.processes++)
syncBuiltinESMExports()

// ── The scripted engine ──────────────────────────────────────────────────────────────────────────────────────────

let released: (() => void)[] = []
let holding = false
let parked = 0

/** Calls a Kothar tool as an engine would, over the session's own MCP server. */
const callKothar = async (server: { url: string; token: string }, name: string, args: object) => {
  const response = await fetch(server.url, {
    method: 'POST',
    headers: { authorization: `Bearer ${server.token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  const body = (await response.json()) as { result?: { isError?: boolean; content?: { text?: string }[] }; error?: { message?: string } }
  if (!body.result || body.result.isError) throw new Error(body.error?.message ?? body.result?.content?.[0]?.text ?? `HTTP ${response.status}`)
}

/**
 * The fake adapter with its sessions replaced: what a turn does comes from the message that started it (server-load.ts),
 * and its events go out one per trip round the event loop with no delay, so a round measures work, not waiting, and
 * several agents' events interleave as they do in real use. (fake.ts's own player copies the rest of its script at
 * every step, which would cost more than the core for a reply of thousands of words.)
 */
function loadAdapter(base: any) {
  return {
    ...base,
    start(_machine: unknown, session: any, emit: (event: any) => void) {
      let live = false
      let answered: (() => void) | undefined
      const run = async (load: Load) => {
        emit({ type: 'turn.started' })
        for (const step of engineScript(load, session.cwd)) {
          if (!live) return
          if (step.type === 'park') {
            if (!holding) continue
            parked++
            await new Promise<void>((resolve) => released.push(resolve))
            continue
          }
          if (step.type === 'spawn') {
            await callKothar(session.kotharMcp, 'spawn_subagent', { task: step.task, checkout: 'shared' })
            continue
          }
          if (step.type === 'permission.requested') {
            const reply = new Promise<void>((resolve) => (answered = resolve))
            emit(step)
            await reply
          } else emit(step)
          await new Promise((resolve) => setImmediate(resolve))
        }
        if (!live) return
        live = false
        emit({ type: 'turn.completed' })
      }
      return {
        prompt(text: string) {
          live = true
          void run(loadOf(text)).catch((error) => {
            live = false
            emit({ type: 'turn.completed', error: String(error) })
          })
        },
        respond() {
          answered?.()
        },
        interrupt() {
          if (!live) return
          live = false
          emit({ type: 'turn.completed', error: 'Interrupted' })
        },
        close() {
          live = false
        },
      }
    },
  }
}

// ── The core ─────────────────────────────────────────────────────────────────────────────────────────────────────

const at = (path: string) => new URL(path, pathToFileURL(join(options.root, '/'))).href
const { startCore } = await import(at('packages/core/src/main.ts'))
const { createFakeAdapter } = await import(at('packages/core/src/adapters/fake.ts'))
// The desktop app always runs the freeze log beside the core; a base commit from before it has none.
const freeze = await import(at('packages/core/src/freeze-log.ts')).catch(() => undefined)

const kothar = await startCore({
  env: {
    PATH: process.env.PATH,
    HOME: home,
    KOTHAR_GARAGE: garage,
    KOTHAR_WORK: join(options.dir, 'work'),
    KOTHAR_ENGINE: 'fake',
    KOTHAR_TOKEN: options.token,
    KOTHAR_PORT: String(options.port),
    KOTHAR_UI_ORIGIN: options.origin,
  },
  home,
  adapters: [loadAdapter(createFakeAdapter([], 0, { kotharMcp: true }))],
  startProfile: 'allow-all',
})
const watch = freeze?.watchFreezes({ file: join(garage, 'freezes.log'), version: 'perf' })

const collect = () => {
  for (let i = 0; i < 4; i++) globalThis.gc!()
}
const MB = 1048576
const heap = (): Heap => {
  collect()
  const { heapUsed, external, rss } = process.memoryUsage()
  return { heapMB: heapUsed / MB, externalMB: external / MB, rssMB: rss / MB }
}

const loop = monitorEventLoopDelay({ resolution: 10 })
let from = { cpu: process.cpuUsage(), counts: { ...counts } }

const handlers: Record<string, () => unknown | Promise<unknown>> = {
  // Collected first, so each measured part pays for its own garbage and not for the part before.
  async start() {
    await handlers.startIdle!()
    loop.reset()
    loop.enable()
  },
  // Without watching for blocks, which wakes the process 100 times a second: that would be most of an idle core's CPU.
  async startIdle() {
    collect()
    await new Promise((resolve) => setTimeout(resolve, 20))
    from = { cpu: process.cpuUsage(), counts: { ...counts } }
  },
  stop(): Usage {
    const cpu = process.cpuUsage(from.cpu)
    loop.disable()
    return {
      cpuMs: (cpu.user + cpu.system) / 1000,
      blockMs: loop.max > 0 ? loop.max / 1e6 : 0,
      fileReads: counts.fileReads - from.counts.fileReads,
      fileWrites: counts.fileWrites - from.counts.fileWrites,
      writtenKB: (counts.writtenBytes - from.counts.writtenBytes) / 1024,
      flushes: counts.flushes - from.counts.flushes,
      processes: counts.processes - from.counts.processes,
    }
  },
  cpu: () => process.cpuUsage(),
  heap,
  hold() {
    holding = true
    parked = 0
  },
  parked: () => parked,
  release() {
    holding = false
    for (const go of released.splice(0)) go()
  },
  // What the scripted engine itself costs, with nothing listening: subtracted from what the core is charged.
  async engine() {
    const load: Load = { words: 4000, tools: 200 }
    const times: number[] = []
    for (let i = 0; i < 5; i++) {
      const before = process.cpuUsage()
      let steps = 0
      for (const _ of engineScript(load, garage)) {
        steps++
        await new Promise((resolve) => setImmediate(resolve))
      }
      const used = process.cpuUsage(before)
      times.push((used.user + used.system) / 1000 / (steps / 1000))
    }
    return times.sort((a, b) => a - b)[2]
  },
  async close() {
    await watch?.stop()
    await kothar.close(true)
    setImmediate(() => process.exit(0))
  },
}

process.on('message', async ({ id, ask }: { id: number; ask: string }) => {
  try {
    process.send!({ id, value: await handlers[ask]!() })
  } catch (error) {
    process.send!({ id, error: String(error) })
  }
})
// The harness is gone: nothing may be left running on the test server.
process.on('disconnect', () => process.exit(1))
process.send!({ ready: true, engine: 'scripted' })
