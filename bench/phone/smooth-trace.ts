// Reading a Chromium trace for smooth.ts: what the page's main thread did, frame by frame.

type TraceEvent = { name: string; ph: string; ts: number; dur?: number; tid: number; pid: number }
export type Work = {
  /** Main-thread frames drawn, and how long the busiest did: half of them, 95%, all. */
  frames: number
  p50: number
  p95: number
  worst: number
  /** Frames whose work wouldn't fit a 120 Hz screen's 8.3 ms, and a 60 Hz one's 16.7. */
  over8: number
  over16: number
  longTasks: number
  /** The longest single task: the longest a touch could wait. A frame's work can be many short tasks with room between,
      above all on a page at rest, which draws few frames. */
  longest: number
  busyMs: number
  scriptMs: number
  styleMs: number
  layoutMs: number
  paintMs: number
  layouts: number
}

export const pct = (xs: number[], p: number) => {
  const s = [...xs].sort((a, b) => a - b)
  return s.length ? s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]! : 0
}
export const median = (xs: number[]) => pct(xs, 50)
const round = (n: number) => Math.round(n * 10) / 10

const SCRIPT = new Set(['FunctionCall', 'EvaluateScript', 'v8.evaluateModule', 'FireAnimationFrame', 'EventDispatch', 'TimerFire', 'RunMicrotasks', 'v8.compile', 'v8.compileModule'])
const STYLE = new Set(['UpdateLayoutTree'])
const LAYOUT = new Set(['Layout'])
const PAINT = new Set(['PrePaint', 'Paint', 'Layerize', 'Commit'])

/** Total time in these events, counting a stretch once when they sit inside each other. */
function covered(events: TraceEvent[], names: Set<string>) {
  let total = 0
  let end = -Infinity
  for (const e of events) {
    if (!names.has(e.name)) continue
    const to = e.ts + (e.dur ?? 0)
    if (to <= end) continue
    total += to - Math.max(e.ts, end)
    end = to
  }
  return total / 1000
}

export function work(events: TraceEvent[]): Work {
  // The page's main thread: the one whose frames begin (the browser's own pages, if any, draw none).
  const begins = events.filter((e) => e.name === 'BeginMainThreadFrame')
  const counts = new Map<string, number>()
  for (const e of begins) counts.set(`${e.pid}:${e.tid}`, (counts.get(`${e.pid}:${e.tid}`) ?? 0) + 1)
  const main = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0]
  const own = events.filter((e) => `${e.pid}:${e.tid}` === main).sort((a, b) => a.ts - b.ts)
  const spans = own.filter((e) => e.ph === 'X')
  const tasks = spans.filter((e) => e.name === 'RunTask')
  // Each frame's work: every task from the end of the last frame's drawing to the end of this one's.
  const edges = own.filter((e) => e.name === 'BeginMainThreadFrame').map((e) => e.ts)
  const perFrame = edges.map(() => 0)
  let at = 0
  for (const t of tasks) {
    const end = t.ts + (t.dur ?? 0)
    while (at < edges.length && edges[at]! < t.ts) at++
    // The task a frame began in, or the first after this task began: that's the frame it held up.
    let frame = at
    while (frame + 1 < edges.length && edges[frame + 1]! < end) frame++
    if (frame < edges.length) perFrame[frame]! += (t.dur ?? 0) / 1000
  }
  return {
    frames: edges.length,
    p50: round(pct(perFrame, 50)),
    p95: round(pct(perFrame, 95)),
    worst: round(Math.max(0, ...perFrame)),
    over8: perFrame.filter((ms) => ms > 8.3).length,
    over16: perFrame.filter((ms) => ms > 16.7).length,
    longTasks: tasks.filter((t) => (t.dur ?? 0) > 50_000).length,
    longest: round(Math.max(0, ...tasks.map((t) => (t.dur ?? 0) / 1000))),
    busyMs: round(tasks.reduce((n, t) => n + (t.dur ?? 0), 0) / 1000),
    scriptMs: round(covered(spans, SCRIPT)),
    styleMs: round(covered(spans, STYLE)),
    layoutMs: round(covered(spans, LAYOUT)),
    paintMs: round(covered(spans, PAINT)),
    layouts: spans.filter((e) => e.name === 'Layout').length,
  }
}
