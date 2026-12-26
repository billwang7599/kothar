// Kothar's core in a process of its own, for the intro check (intro.ts): the fake engine only, on a main folder the
// harness seeded. It writes down when its thread was blocked, since in the desktop app that thread is the app's own main
// one: on a Mac nothing reaches the screen while it's busy, however free the window is.
import { writeFileSync } from 'node:fs'
import { Session } from 'node:inspector/promises'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'

type Options = { root: string; garage: string; port: number; profile?: string }
const options = JSON.parse(process.argv[2]!) as Options
const at = (path: string) => new URL(path, pathToFileURL(join(options.root, '/'))).href
const epoch = () => performance.timeOrigin + performance.now()

const { startCore } = await import(at('packages/core/src/main.ts'))
const { createFakeAdapter } = await import(at('packages/core/src/adapters/fake.ts'))

// Each stretch the loop didn't turn for over 12 ms: a timer due every 4 ms, and how late it came.
const blocks: { from: number; to: number }[] = []
let last = epoch()
const ticker = setInterval(() => {
  const now = epoch()
  if (now - last > 12) blocks.push({ from: last, to: now })
  last = now
}, 4)

const session = options.profile ? new Session() : undefined
if (session) {
  session.connect()
  await session.post('Profiler.enable')
  await session.post('Profiler.setSamplingInterval', { interval: 500 })
  await session.post('Profiler.start')
}
const profileFrom = epoch()

// A reply as an engine sends one: thinking, words, tool calls, words. When each turn was asked for is kept.
const turns: { at: number; cwd: string }[] = []
const words = (type: string, n: number) => Array.from({ length: n }, (_, i) => ({ type, text: `word${i % 7} ` }))
const reply = (n: number) => 'word '.repeat(n)
const script = [
  ...words('thinking.delta', 30),
  ...words('text.delta', 120),
  { type: 'text.completed', text: reply(120) },
  ...Array.from({ length: 4 }, (_, i) => [
    { type: 'tool.started', toolId: `t${i}`, name: 'Bash', kind: 'shell', summary: 'npm test', input: { command: 'npm test' } },
    { type: 'tool.completed', toolId: `t${i}`, output: 'ok\n'.repeat(200), isError: false },
  ]).flat(),
  ...words('text.delta', 200),
  { type: 'text.completed', text: reply(200) },
]
const fake = createFakeAdapter(script, 8, { kotharMcp: true })
const adapter = {
  ...fake,
  start(machine: unknown, session: { cwd: string }, emit: unknown) {
    const running = fake.start(machine, session, emit)
    return { ...running, prompt: (...args: unknown[]) => (turns.push({ at: epoch(), cwd: session.cwd }), running.prompt(...args)) }
  },
}

const openedAt = epoch()
const kothar = await startCore({
  env: {
    PATH: process.env.PATH,
    HOME: options.garage,
    KOTHAR_GARAGE: options.garage,
    KOTHAR_WORK: join(options.garage, 'work'),
    KOTHAR_ENGINE: 'fake',
    KOTHAR_TOKEN: 'perf',
    KOTHAR_PORT: String(options.port),
  },
  home: options.garage,
  uiDir: new URL('packages/ui/dist', at('./')).pathname,
  adapters: [adapter],
  startProfile: 'allow-all',
})

process.on('message', async (ask: string) => {
  if (ask === 'read') return process.send!({ blocks, turns })
  if (ask !== 'close') return
  clearInterval(ticker)
  if (session) {
    const { profile } = await session.post('Profiler.stop')
    writeFileSync(options.profile!, JSON.stringify({ epoch: profileFrom, profile, blocks }))
  }
  await kothar.close(true)
  process.exit(0)
})
// The harness is gone: nothing may be left running on the test server.
process.on('disconnect', () => process.exit(1))
process.send!({ ready: true, url: `${kothar.uiUrl}/#token=perf`, startMs: epoch() - openedAt })
