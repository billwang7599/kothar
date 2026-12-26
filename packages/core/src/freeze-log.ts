// The freeze log: when Kothar's main thread (the core, and in the desktop app Electron's main process with it) stops
// answering for a few seconds, a line goes to private/freezes.log in the main folder saying when, for how long, and what Kothar
// was doing. A frozen thread can't write its own freeze, and the user usually force-quits one, so a worker thread
// watches a heartbeat the main thread ticks once a second and writes the entry while the freeze is still going on; if
// the thread comes back, a second line gives the length.
//
// Kept on this computer only: nothing is sent anywhere. It never holds a command, a message, a file's text, a key or a
// token, only step names, chat ids, tool names and lengths. The step being run is written into memory the worker can
// read (a SharedArrayBuffer) as it starts, so the worker still knows it while the main thread is stuck.
//
// Costs: one timer a second on the main thread, a few bytes written per marked step, and one small worker thread that
// wakes once a second. Nothing is written while nothing freezes.
import { appendFileSync, readFileSync, rmSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { url as inspectorUrl } from 'node:inspector'
import { dirname, join } from 'node:path'
import { privateFolder } from './private-folder.ts'

export const FREEZE_LOG_FILE = 'freezes.log'
/** What the log is written through when it's trimmed, beside it. */
export const FREEZE_LOG_TEMP = `${FREEZE_LOG_FILE}.tmp`

/** Where the log is: in the private folder, as it names chats in every space, which no space's agent has any business seeing. */
export const freezeLogFile = (garage: string) => join(privateFolder(garage), FREEZE_LOG_FILE)

/** Kothar 0.6.0 kept the log in the main folder itself. What's there (again, after going back to 0.6.0) is added to this one. */
export function moveOldFreezeLog(garage: string) {
  const old = join(garage, FREEZE_LOG_FILE)
  try {
    appendFileSync(freezeLogFile(garage), readFileSync(old), { mode: 0o600 })
    rmSync(old)
  } catch {}
}

/** The steps marked as they run (doing). Their place in this list is what's written to shared memory. */
export const STEPS = [
  '',
  'checking a command',
  'handling engine output',
  'saving a chat',
  'handling a request from a window',
] as const
export type Step = Exclude<(typeof STEPS)[number], ''>

// The shared memory's layout: eight int32s, then three float64s, then the current step's details as UTF-8.
const I_BEAT = 0
const I_FLAGS = 1
const I_STEP = 2
const I_LAST_DONE = 3
const I_DETAIL_BYTES = 4
const I_CHARS = 5
const I_WATCH_TICKS = 6
const F_STEP_AT = 4
const F_LAST_DONE_AT = 5
const F_BEAT_AT = 6
const DETAIL_AT = 64
const DETAIL_MAX = 192
const FLAG_DEBUGGER = 1

let ints: Int32Array | undefined
let floats: Float64Array | undefined
let detail: Uint8Array | undefined
const encoder = new TextEncoder()

type Mark = { index: number; chatId: string; tool: string; chars: number; at: number }
const NONE: Mark = { index: 0, chatId: '', tool: '', chars: -1, at: 0 }
let current = NONE

// An id or a tool name, as written: letters, digits and a few marks, at most 80 characters. Anything else (a space, a
// quote) is dropped, so not even a name an engine made up from its input carries text through.
export const safeName = (text: string | undefined) => (text ?? '').replace(/[^\w.:@/-]/g, '').slice(0, 80)

function show(mark: Mark) {
  current = mark
  if (!ints || !floats || !detail) return
  ints[I_STEP] = mark.index
  floats[F_STEP_AT] = mark.at
  ints[I_CHARS] = mark.chars
  ints[I_DETAIL_BYTES] = mark.index ? encoder.encodeInto(`${mark.chatId}\n${mark.tool}`, detail).written : 0
}

/**
 * Marks the step the main thread starts now, until the returned function is called: what a freeze entry says Kothar was
 * doing. tool: a tool's name (or an event's or request's type, with that label); chars: a length worth knowing (a
 * command's), never the text. Does nothing (one check) when no watch runs.
 */
export function doing(step: Step, chatId?: string, tool?: string, chars?: number, label: 'tool' | 'event' | 'request' = 'tool'): () => void {
  if (!ints) return noop
  const before = current
  const mine: Mark = { index: STEPS.indexOf(step), chatId: safeName(chatId), tool: tool ? `${label} ${safeName(tool)}` : '', chars: chars ?? -1, at: Date.now() }
  show(mine)
  return () => {
    if (current !== mine) return
    if (ints) {
      ints[I_LAST_DONE] = mine.index
      floats![F_LAST_DONE_AT] = Date.now()
    }
    // Back to the step this one ran inside, as it was.
    show(before)
  }
}
const noop = () => {}

/**
 * doing() for an engine's event or a permission request: the tool's name for a tool or a request, otherwise the event's
 * type, and a command's length. The command, summary and input themselves are never read.
 */
export function doingEvent(step: Step, chatId: string, event: { type: string; name?: unknown; command?: unknown }) {
  if (!ints) return noop
  const named = (event.type === 'tool.started' || event.type === 'permission.requested') && typeof event.name === 'string'
  const chars = typeof event.command === 'string' ? event.command.length : undefined
  return named ? doing(step, chatId, event.name as string, chars) : doing(step, chatId, event.type, chars, 'event')
}

/** How many times the watch has looked: tests wait on it rather than on the clock. */
export const watchTicks = () => (ints ? Atomics.load(ints, I_WATCH_TICKS) : 0)

export type FreezeWatchOptions = {
  /** The log file (freezeLogFile). */
  file: string
  /** The app's version, written in each entry. */
  version: string
  /** How long the main thread may go without a heartbeat before it counts as frozen. */
  thresholdMs?: number
  /** How often the heartbeat ticks, and the worker looks. */
  tickMs?: number
  /** The most the file may hold; past it, the oldest entries are dropped. */
  maxBytes?: number
  /** Whether to try for the stuck thread's stack (a brief debugger pause from the worker); on unless turned off. */
  stack?: boolean
}

export type WindowEvent =
  | { type: 'unresponsive' }
  | { type: 'responsive' }
  | { type: 'gone'; reason: string; exitCode: number }

export type FreezeWatch = {
  /** Records something the window did: froze, came back, or its page crashed. */
  window: (event: WindowEvent) => void
  /** Stops watching (the worker ends; nothing is written). */
  stop: () => Promise<void>
}

/** Starts the watch. One per process: a second call stops nothing and returns a watch that does nothing. */
export function watchFreezes(options: FreezeWatchOptions): FreezeWatch {
  if (ints) return { window: noop, stop: async () => {} }
  const shared = new SharedArrayBuffer(DETAIL_AT + DETAIL_MAX)
  ints = new Int32Array(shared, 0, 8)
  floats = new Float64Array(shared, 0, 8)
  detail = new Uint8Array(shared, DETAIL_AT, DETAIL_MAX)
  const tickMs = options.tickMs ?? 1000
  const beat = () => {
    Atomics.add(ints!, I_BEAT, 1)
    floats![F_BEAT_AT] = Date.now()
    // An attached debugger stops the thread at breakpoints: not a freeze.
    ints![I_FLAGS] = inspectorUrl() ? FLAG_DEBUGGER : 0
  }
  beat()
  const timer = setInterval(beat, tickMs)
  timer.unref()
  const worker = new Worker(WORKER_SOURCE, {
    eval: true,
    workerData: {
      shared,
      file: options.file,
      temp: join(dirname(options.file), FREEZE_LOG_TEMP),
      version: options.version,
      startedAt: Date.now() - Math.round(process.uptime() * 1000),
      steps: STEPS,
      thresholdMs: options.thresholdMs ?? 4000,
      tickMs,
      maxBytes: options.maxBytes ?? 256 * 1024,
      stack: options.stack ?? true,
    },
    // It holds a few numbers and writes a line now and then.
    resourceLimits: { maxOldGenerationSizeMb: 16, maxYoungGenerationSizeMb: 4, stackSizeMb: 1 },
    stdout: false,
    stderr: false,
  })
  worker.unref()
  // A worker that fails (its limits, a file it can't write) just ends; the app goes on without the log.
  worker.on('error', (error: Error) => console.warn(`Kothar's freeze log stopped: ${error.message}`))
  let stopped = false
  return {
    window: (event) => {
      if (stopped) return
      const safeEvent = event.type === 'gone' ? { type: 'gone', reason: safeName(event.reason), exitCode: Number(event.exitCode) | 0 } : { type: event.type }
      worker.postMessage(safeEvent)
    },
    stop: async () => {
      if (stopped) return
      stopped = true
      clearInterval(timer)
      await worker.terminate()
      ints = floats = detail = undefined
      current = NONE
    },
  }
}

// The worker, as plain CommonJS: the desktop app bundles the core into one file, so it can't load a worker from a file
// of its own. It only reads the shared memory, and writes the log file.
const WORKER_SOURCE = String.raw`
const { workerData, parentPort } = require('node:worker_threads')
const fs = require('node:fs')
const path = require('node:path')
const { shared, file, temp, version, startedAt, steps, thresholdMs, tickMs, maxBytes, stack } = workerData
const ints = new Int32Array(shared, 0, 8)
const floats = new Float64Array(shared, 0, 8)
const detail = new Uint8Array(shared, ${DETAIL_AT}, ${DETAIL_MAX})
const decoder = new TextDecoder()

const pad = (n, w = 2) => String(n).padStart(w, '0')
function clock(ms) {
  const d = new Date(ms)
  const off = -d.getTimezoneOffset()
  const zone = (off >= 0 ? '+' : '-') + pad(Math.floor(Math.abs(off) / 60)) + pad(Math.abs(off) % 60)
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' +
    pad(d.getMinutes()) + ':' + pad(d.getSeconds()) + '.' + pad(d.getMilliseconds(), 3) + ' ' + zone
}
function length(ms) {
  if (ms < 10000) return (ms / 1000).toFixed(1) + ' s'
  const s = Math.round(ms / 1000)
  if (s < 60) return s + ' s'
  const m = Math.floor(s / 60)
  if (m < 60) return m + ' min ' + (s % 60) + ' s'
  return Math.floor(m / 60) + ' h ' + (m % 60) + ' min'
}
const mb = (bytes) => Math.round(bytes / 1048576) + ' MB'

const HEADER = '# Kothar freeze log. Kept on this computer only; nothing in it is sent anywhere. It never holds commands,\n' +
  '# messages, file contents, keys or tokens: only step names, chat ids, tool names and lengths. Newest entries last.\n'

function write(text) {
  try {
    const bytes = Buffer.byteLength(text)
    let size = 0
    try {
      size = fs.statSync(file).size
    } catch {}
    if (size && size + bytes > maxBytes) {
      // Drop the oldest entries (each starts at a line that isn't indented or a comment) down to half the cap.
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      const starts = []
      lines.forEach((line, i) => { if (line && line[0] !== ' ' && line[0] !== '#') starts.push(i) })
      let kept = lines.slice(starts[0] ?? lines.length).join('\n')
      for (const start of starts) {
        if (Buffer.byteLength(kept) + bytes <= maxBytes / 2) break
        kept = lines.slice(start).join('\n')
      }
      if (Buffer.byteLength(kept) + bytes > maxBytes / 2) kept = ''
      fs.writeFileSync(temp, HEADER + kept, { mode: 0o600 })
      fs.renameSync(temp, file)
      size = 1
    }
    fs.appendFileSync(file, (size ? '' : HEADER) + text, { mode: 0o600 })
  } catch {
    // The main folder is gone or full: the log is best effort.
  }
}

function step() {
  const index = ints[2]
  if (!index) return undefined
  const [chat, tool] = decoder.decode(detail.slice(0, ints[4])).split('\n')
  return { name: steps[index] || 'step ' + index, chat, tool, chars: ints[5], at: floats[4] }
}

function describe(now, lastBeat, windowOnly) {
  const lines = []
  const s = step()
  if (windowOnly) {
    // The window's own freeze: what the core was doing says nothing about it.
  } else if (s) {
    let line = '  doing: ' + s.name
    const parts = []
    if (s.chat) parts.push('chat ' + s.chat)
    if (s.tool) parts.push(s.tool)
    if (s.chars >= 0) parts.push(s.chars + ' characters')
    if (parts.length) line += ' (' + parts.join(', ') + ')'
    lines.push(line + ', started ' + clock(s.at))
  } else lines.push('  doing: none of the marked steps')
  if (ints[3] && !windowOnly) lines.push('  last step finished: ' + (steps[ints[3]] || 'step ' + ints[3]) + ', at ' + clock(floats[5]))
  const mem = process.memoryUsage.rss()
  lines.push('  Kothar ' + version + ', up ' + length(now - startedAt) + ', memory ' + mb(mem) + (windowOnly ? '' : ', last heartbeat ' + clock(lastBeat)))
  return lines.join('\n') + '\n'
}

function stackOf() {
  return new Promise((resolve) => {
    let session
    let done = false
    const finish = (text) => {
      if (done) return
      done = true
      clearTimeout(timer)
      try { session.post('Debugger.resume', () => { try { session.post('Debugger.disable', () => session.disconnect()) } catch {} }) } catch {}
      resolve(text)
    }
    const timer = setTimeout(() => finish('  stack: not captured (the thread didn\'t reach JavaScript within 2 s; it may be stuck in native code)\n'), 2000)
    try {
      const inspector = require('node:inspector')
      session = new inspector.Session()
      session.connectToMainThread()
      // Frames name their script by id; enabling the debugger reports each script's file once.
      const files = new Map()
      session.on('Debugger.scriptParsed', ({ params }) => { if (params.url) files.set(params.scriptId, params.url) })
      session.once('Debugger.paused', ({ params }) => {
        const frames = (params.callFrames || []).slice(0, 12).map((f) => {
          const url = f.url || files.get(f.location.scriptId)
          const where = url ? path.basename(url.replace(/^file:\/\//, '')) + ':' + (f.location.lineNumber + 1) : 'native'
          return '    at ' + (f.functionName || '(anonymous)') + ' (' + where + ')'
        })
        finish('  stack (function names and places in Kothar\'s code only):\n' + frames.join('\n') + '\n')
      })
      session.post('Debugger.enable', (error) => {
        if (error) return finish('  stack: not captured (' + String(error.message).slice(0, 80) + ')\n')
        session.post('Debugger.pause', (e) => { if (e) finish('  stack: not captured (' + String(e.message).slice(0, 80) + ')\n') })
      })
    } catch (error) {
      finish('  stack: not captured (' + String(error && error.message).slice(0, 80) + ')\n')
    }
  })
}

let lastBeat = Atomics.load(ints, 0)
let lastTick = Date.now()
let stale = 0
let staleFrom = 0
let frozen
let windowFrozenAt

function look() {
  const now = Date.now()
  const gap = now - lastTick
  lastTick = now
  const beat = Atomics.load(ints, 0)
  if (beat !== lastBeat) {
    lastBeat = beat
    if (frozen) write(clock(now) + '  recovered: Kothar answers again, after about ' + length(now - frozen.since) + '\n')
    frozen = undefined
    stale = 0
    return
  }
  // This thread was held as long as the main one (the computer slept, or the whole process was stopped): not a freeze.
  if (gap > tickMs * 3) return void (stale = 0)
  // A debugger holds the thread at a breakpoint.
  if (ints[1] & 1) return void (stale = 0)
  if (!stale) staleFrom = now - gap
  stale += gap
  if (frozen || stale < thresholdMs) return
  // From the last heartbeat, unless the computer slept since: then from when this thread started counting.
  const since = Math.max(floats[6], staleFrom)
  frozen = { since }
  write(clock(now) + '  freeze: Kothar has not answered for ' + length(now - since) + ' (and counting)\n' + describe(now, since))
  if (stack) stackOf().then(write)
}

setInterval(() => {
  try {
    look()
  } finally {
    Atomics.add(ints, 6, 1)
  }
}, tickMs)

parentPort.on('message', (event) => {
  const now = Date.now()
  if (event.type === 'unresponsive') {
    windowFrozenAt = now
    write(clock(now) + '  window: the window stopped responding\n' + describe(now, floats[6], true))
  } else if (event.type === 'responsive') {
    write(clock(now) + '  window: the window responds again' + (windowFrozenAt ? ' after ' + length(now - windowFrozenAt) : '') + '\n')
    windowFrozenAt = undefined
  } else if (event.type === 'gone') {
    write(clock(now) + '  window: the window\'s page ended (' + event.reason + ', exit code ' + event.exitCode + '); it reloads\n' + describe(now, floats[6], true))
  }
})
`
