// How smoothly Kothar's startup intro plays, from its first dot to the end of its hand-off, on generated main folders:
//
//   small    a few short spaces
//   large    60 spaces, one of them a very long chat (~40 MB)
//   cutoff   the large one, whose last quit cut twelve subagents off under four leads
//
// `moving.*` counts only the frames in which something moves: the ring, the dots forming the K and the light over it, then
// the hand-off. Between them the K stands still for about half a second, and a long frame there shows nowhere.
//
// The core starts, then the window opens, as the desktop app does it. Two threads can hold the dots up, so both are read:
// the window's (each frame's length) and the core's (stretches it was blocked). The desktop app runs the core on its own
// main thread, which a Mac needs to put a window's frames on screen; `seen.*` is each frame with the core's blocks counted.
// Never a real engine, model or main folder. Run it on kothar-ci, two built checkouts in turn (docs/performance.md):
//
//   cd bench && node perf/intro.ts --root ~/base --root ~/mine [--runs 5] [--only cutoff] [--slow 4] [--trace out/]
import { execFileSync, fork } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { SEEDED_AT } from '../seeded-at.ts'
import { takeLock } from '../../scripts/ci-lock.mjs'
import { seedNewInstall } from '../../packages/core/src/settings-file.ts'
import { seed, turns } from './seed.ts'
import { cpuList, openBench, pinned } from './server-env.ts'

const { values: args } = parseArgs({
  options: {
    root: { type: 'string', multiple: true },
    runs: { type: 'string', default: '5' },
    only: { type: 'string' },
    slow: { type: 'string', default: '4' },
    trace: { type: 'string' },
  },
})
const roots = (args.root ?? [fileURLToPath(new URL('../../', import.meta.url))]).map((root) => resolve(root))
const LEAD = 'introlong'

type Case = 'small' | 'large' | 'cutoff'
const cases = (['small', 'large', 'cutoff'] as Case[]).filter((name) => !args.only || args.only.split(',').includes(name))

const jsonl = (entries: object[]) => entries.map((entry) => JSON.stringify(entry) + '\n').join('')

/** A main folder for a case, in `dir`. */
function seedCase(name: Case, dir: string) {
  const small = Array.from({ length: 4 }, (_, i) => ({ id: `intro${i}`, name: `Space ${i + 1}`, turns: 15 }))
  const large = Array.from({ length: 59 }, (_, i) => ({ id: `intro${i}`, name: `Space ${i + 1}`, turns: 60 }))
  seed(dir, [{ id: LEAD, name: 'Long chat', turns: name === 'small' ? 15 : 100 }, ...(name === 'small' ? small : large)])
  // As the suite's own folder (core.ts): Allow all, since kothar-ci has no sandbox, and Memory off.
  seedNewInstall(dir, 'allow-all')
  const settings = join(dir, 'settings.json')
  writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, 'utf8')), gitMode: 'folder', setup: { done: true }, extensions: { memory: { enabled: false } } }))
  if (name === 'small') return
  // Command output is most of a real long chat's size.
  const long = turns(6000, 1).map((entry: any) => (entry.type === 'tool.completed' && entry.toolId.startsWith('sh') ? { ...entry, output: `${entry.output}\n`.repeat(70) } : entry))
  writeFileSync(join(dir, 'chats', LEAD, 'log.jsonl'), jsonl(long))
  if (name === 'large') return
  ;[LEAD, 'intro0', 'intro1', 'intro2'].forEach((parentId, l) => {
    for (let i = 0; i < 3; i++) {
      const id = `cut${l}${i}`
      const chat = join(dir, 'chats', id)
      mkdirSync(chat, { recursive: true })
      const info = { id, name: `Task ${l}${i}`, folders: [], files: [], engine: 'fake', archived: false, createdAt: SEEDED_AT, parentId, worker: true, role: 'workers', parentMessages: 2, checkout: 'shared' }
      writeFileSync(join(chat, 'chat.json'), JSON.stringify(info))
      // Its last turn never ended: Kothar quit while it worked.
      writeFileSync(join(chat, 'log.jsonl'), jsonl(turns(80, l * 10 + i + 50).slice(0, -1)))
    }
  })
}

const freePort = () =>
  new Promise<number>((done, fail) => {
    const server = createServer().once('error', fail)
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as { port: number }
      server.close(() => done(port))
    })
  })

// In the page, before Kothar's code: every frame's time from the intro's first canvas until its screen has gone.
const PROBE = `(() => {
  const intro = { frames: [], tasks: [], first: 0, k: 0, exit: 0, over: 0, usable: 0 }
  const tick = (t) => {
    const screen = document.querySelector('[data-setup-screen]')
    if (!intro.first && document.querySelector('[data-intro-canvas]')) intro.first = t
    if (intro.first && !intro.k && document.querySelector('[data-intro-canvas=k]')) intro.k = t
    if (intro.first && !intro.over) intro.frames.push(t)
    if (intro.first && !intro.exit && document.querySelector('[data-intro][data-exit]')) intro.exit = t
    if (intro.first && !intro.over && !screen) intro.over = t
    if (!screen && !intro.usable && document.querySelector('[data-composer] textarea') && document.querySelector('[data-feed-article]')) intro.usable = t
    if (!intro.usable || !intro.over) requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
  new PerformanceObserver((list) => { for (const e of list.getEntries()) intro.tasks.push([e.startTime, e.duration]) }).observe({ type: 'longtask', buffered: true })
  window.__intro = intro
})()`

type Numbers = Record<string, number>
const FRAME_MS = 1000 / 60
/** When the light has passed over the K and nothing moves (SHIMMER_MS, packages/ui/src/intro-field.ts), from the ring's
 * breaking up; or from the first dot, in a Kothar from before there was a ring. */
const formedAt = (intro: { first: number; k: number }) => (intro.k ? intro.k + 1650 : intro.first + 2400)
/** Frames as lengths: the longest, how many over 50 ms (a hitch anyone sees), and all the time past a frame's own 16.7 ms. */
const judge = (lengths: number[], prefix: string): Numbers => ({
  [`${prefix}.worstMs`]: Math.max(0, ...lengths),
  [`${prefix}.over50`]: lengths.filter((ms) => ms > 50).length,
  [`${prefix}.jankMs`]: lengths.filter((ms) => ms > 1.5 * FRAME_MS).reduce((sum, ms) => sum + ms - FRAME_MS, 0),
})

async function once(browser: any, bench: Awaited<ReturnType<typeof openBench>>, root: string, template: string, label: string): Promise<Numbers> {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-intro-'))
  cpSync(template, garage, { recursive: true })
  const out = args.trace && resolve(args.trace)
  if (out) mkdirSync(out, { recursive: true })
  const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'no-preference' })
  const page = await context.newPage()
  page.on('pageerror', (error: Error) => console.error('pageerror', String(error).slice(0, 300)))
  await page.addInitScript(PROBE)
  await page.addInitScript(`localStorage.setItem('kothar.selectedChat', '${LEAD}')`)
  const cdp = await context.newCDPSession(page)
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: Number(args.slow) })
  if (out) await browser.startTracing(page, { path: join(out, `${label}.trace.json`), categories: ['devtools.timeline', 'disabled-by-default-devtools.timeline', 'disabled-by-default-v8.cpu_profiler', 'v8.execute', 'blink.user_timing'] })
  const options = { root, garage, port: await freePort(), ...(out && { profile: join(out, `${label}.core.json`) }) }
  const [command, ...rest] = pinned(bench.coreCpus.slice(0, 1), [process.execPath])
  const core = fork(fileURLToPath(new URL('./intro-core.ts', import.meta.url)), [JSON.stringify(options)], { execPath: command, execArgv: rest, stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
  const heard = () => new Promise<any>((done, fail) => (core.once('message', done), core.once('exit', (code) => fail(new Error(`the core stopped (${code})`)))))
  const exited = new Promise((done) => core.once('exit', done))
  try {
    const { url, startMs } = await heard()
    await page.goto(url)
    await page.waitForFunction(() => (window as any).__intro.usable && (window as any).__intro.over, null, { timeout: 60_000, polling: 100 })
    const { origin, intro } = await page.evaluate(() => ({ origin: performance.timeOrigin, intro: (window as any).__intro }))
    const { blocks, turns } = await (core.send('read'), heard())
    const frames: number[] = intro.frames
    const [first, over] = [frames[0]!, frames.at(-1)!]
    const lengths = frames.slice(1).map((t, i) => t - frames[i]!)
    // The core's blocks in the window's clock, inside the intro only.
    const held = blocks.map((b: any) => [Math.max(first, b.from - origin), Math.min(over, b.to - origin)]).filter(([a, b]: number[]) => b! > a!)
    // A frame that would have come while the core was blocked comes when it lets go.
    const shown = [...new Set(frames.map((t) => held.find(([a, b]: number[]) => t > a! && t < b!)?.[1] ?? t))].sort((a, b) => a - b)
    const formed = formedAt(intro)
    // The still stretch ends with the last frame before the hand-off's first.
    const leaving = intro.exit ? (frames.findLast((t) => t < intro.exit) ?? over) : over
    const moving = shown.slice(1).flatMap((t, i) => (shown[i]! < formed || t > leaving + 1 ? [t - shown[i]!] : []))
    const started = turns.map((turn: any) => turn.at - origin)
    return {
      ...judge(moving, 'moving'),
      ...judge(shown.slice(1).map((t, i) => t - shown[i]!), 'seen'),
      ...judge(lengths, 'window'),
      'core.worstMs': Math.max(0, ...held.map(([a, b]: number[]) => b! - a!)),
      'core.over50': held.filter(([a, b]: number[]) => b! - a! > 50).length,
      'core.blockedMs': held.reduce((sum: number, [a, b]: number[]) => sum + b! - a!, 0),
      'time.introMs': over - first,
      'time.firstDotMs': first,
      'time.usableMs': intro.usable,
      'time.coreStartMs': startMs,
      'turns.beforeOver': started.filter((t: number) => t < over).length,
      ...(started.length && { 'turns.firstAfterDotMs': Math.min(...started) - first }),
    }
  } finally {
    if (out) await browser.stopTracing()
    await context.close()
    core.send('close')
    await exited
    rmSync(garage, { recursive: true, force: true })
  }
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!

const bench = await openBench()
const lock = await takeLock('perf')
// The core has a fast core of its own, and the browser the fast ones left over: what it starts keeps the CPUs this
// process has as it starts it.
const fast = cpuList(readFileSync('/sys/devices/cpu_core/cpus', 'utf8'))
const browserCpus = [bench.coreCpus[1]!, ...bench.otherCpus.filter((cpu) => fast.includes(cpu))]
const moveTo = (cpus: number[]) => execFileSync('taskset', ['-a', '-c', '-p', cpus.join(), String(process.pid)], { stdio: 'ignore' })
const templates = mkdtempSync(join(tmpdir(), 'kothar-intro-seed-'))
const all: Record<string, Numbers[]> = {}
try {
  for (const root of roots) if (!existsSync(join(root, 'packages/ui/dist/index.html'))) throw new Error(`${root} isn't built: npm run build -w @kothar/ui`)
  for (const name of cases) seedCase(name, join(templates, name))
  moveTo(browserCpus)
  const browser = await chromium.launch({ args: ['--disable-gpu', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] })
  moveTo(bench.otherCpus.filter((cpu) => !fast.includes(cpu)))
  try {
    for (let run = 0; run < Number(args.runs); run++) {
      for (const name of cases) {
        // The two sides in turn, each first every other time.
        for (const [r, root] of (run % 2 ? [...roots.entries()].reverse() : [...roots.entries()])) {
          const label = `${name}-${r}-${run}`
          ;(all[`${name}|${r}`] ??= []).push(await once(browser, bench, root, join(templates, name), label))
        }
      }
    }
  } finally {
    await browser.close()
  }
} finally {
  rmSync(templates, { recursive: true, force: true })
  await lock.release()
}
for (const name of cases) {
  console.log(`\n${name} (median of ${args.runs}${roots.length > 1 ? `; ${roots.map((_, r) => `side ${r}`).join(' → ')}` : ''}; worst run in brackets)`)
  const sides = roots.map((_, r) => all[`${name}|${r}`]!)
  for (const key of [...new Set(sides.flatMap((side) => side.flatMap((n) => Object.keys(n))))]) {
    const cell = (side: Numbers[]) => {
      const xs = side.flatMap((n) => (n[key] === undefined ? [] : [n[key]!]))
      return xs.length ? `${Math.round(median(xs))} (${Math.round(Math.max(...xs))})` : '-'
    }
    console.log(`  ${key.padEnd(22)} ${sides.map((side) => cell(side).padStart(14)).join('  ')}`)
  }
}
if (process.env.INTRO_OUT) writeFileSync(process.env.INTRO_OUT, JSON.stringify(all, null, 1))
