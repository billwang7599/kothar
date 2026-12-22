// Reading a Chromium trace for the perf suite (run.ts, PERF_TRACE_FORCED): which style recalcs and layouts script
// forced early, and whose script it was. No browser needed here, so tests can feed it events.

/** The name probe.js runs under in the page (its sourceURL), so a trace's stacks can tell it from the app's code. */
export const PROBE_URL = 'kothar-perf-probe.js'

export type TraceEvent = { name: string; ph: string; args?: { beginData?: { stackTrace?: { url?: string }[] } } }
/** Style recalcs and layouts that script forced (they carry the script's stack), the probe's apart from the app's. */
export function forcedCounts(events: TraceEvent[], probeUrl = PROBE_URL) {
  const out: Record<'forcedStyleProbe' | 'forcedLayoutProbe' | 'forcedStyleApp' | 'forcedLayoutApp', number> = { forcedStyleProbe: 0, forcedLayoutProbe: 0, forcedStyleApp: 0, forcedLayoutApp: 0 }
  for (const e of events) {
    if ((e.name !== 'UpdateLayoutTree' && e.name !== 'Layout') || (e.ph !== 'X' && e.ph !== 'B')) continue
    const stack = e.args?.beginData?.stackTrace
    if (!stack?.length) continue
    const who = stack.some((f) => f.url === probeUrl) ? 'Probe' : 'App'
    out[`forced${e.name === 'Layout' ? 'Layout' : 'Style'}${who}` as const]++
  }
  return out
}
