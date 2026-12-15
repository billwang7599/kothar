// Whether Kothar can reach the internet, from what's already happening: never from a probe. Kothar sends nothing
// implicitly, so nothing here pings a server. Two sources:
// - The OS: each window reports navigator.onLine and its online/offline events (connectivity.report). The OS is offline
//   when every window that reported says so; a window that closes takes its report with it.
// - Errors: a turn or a model call that failed on the network (errorKind 'network') counts as offline until something
//   succeeds or the OS says it's online again.
// While the OS says offline, messages wait in their chat's queue and send once it's back (turn.ts). While offline for
// either reason, background work waits (whenOnline): Memory's summaries pause, rather than fail and warn.
import type { Connectivity } from './shared.ts'

// After a network error with the OS online (a dropped connection, a service the network can't reach), background work
// tries again after this, doubling with each failure in a row, up to RETRY_MAX_MS. Its own call is the retry: nothing
// else is sent to find out.
export const RETRY_FIRST_MS = 30_000
export const RETRY_MAX_MS = 5 * 60_000

type Timers = { set(run: () => void, ms: number): unknown; clear(handle: unknown): void }
const realTimers: Timers = {
  set: (run, ms) => {
    const timer = setTimeout(run, ms)
    timer.unref?.()
    return timer
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
}

export function openConnectivity(
  options: {
    changed?: (state: Connectivity) => void
    online?: () => void
    now?: () => Date
    timers?: Timers
    // The wait after a network error, and its cap (RETRY_FIRST_MS, RETRY_MAX_MS); tests pass shorter ones.
    retryFirstMs?: number
    retryMaxMs?: number
  } = {},
) {
  const { now = () => new Date(), timers = realTimers, retryFirstMs = RETRY_FIRST_MS, retryMaxMs = RETRY_MAX_MS } = options
  // Each window's last report, by its socket (the server's per-socket reply).
  const reports = new Map<object, boolean>()
  // Network errors in a row since the last success; when the first of them came.
  let failures = 0
  let since: string | undefined
  let retry: unknown
  const waiters: (() => void)[] = []

  const osOffline = () => reports.size > 0 && [...reports.values()].every((online) => !online)
  const state = (): Connectivity => {
    if (osOffline()) return { offline: true, reason: 'os', ...(since && { since }) }
    if (failures) return { offline: true, reason: 'errors', ...(since && { since }) }
    return { offline: false }
  }
  const key = (s: Connectivity) => `${s.offline}:${s.reason ?? ''}`

  const wake = () => {
    if (retry !== undefined) timers.clear(retry)
    retry = undefined
    waiters.splice(0).forEach((resolve) => resolve())
  }
  // Background work waiting on errors alone tries again after a while: the network may be back with no event to say so.
  const armRetry = () => {
    if (retry !== undefined || !waiters.length || osOffline() || !failures) return
    retry = timers.set(wake, Math.min(retryMaxMs, retryFirstMs * 2 ** (failures - 1)))
  }

  const update = (change: () => void) => {
    const before = state()
    change()
    const after = state()
    if (!after.offline) since = undefined
    if (key(before) === key(after)) return
    options.changed?.(state())
    if (!after.offline) {
      wake()
      options.online?.()
    } else armRetry()
  }

  return {
    state,
    // Whether messages should wait: only when the OS says so. A network error alone doesn't hold them, since the next
    // message is how Kothar finds out the network is back.
    osOffline,
    report(client: object, online: boolean) {
      update(() => {
        reports.set(client, online)
        if (online) failures = 0
        else since ??= now().toISOString()
      })
    },
    // A window closed: its report goes, so a closed window can't keep Kothar offline.
    forget(client: object) {
      if (reports.has(client)) update(() => reports.delete(client))
    },
    networkError() {
      update(() => {
        failures++
        since ??= now().toISOString()
      })
      // A new failure while waiting: the retry backs off further.
      if (retry !== undefined) timers.clear(retry)
      retry = undefined
      armRetry()
    },
    success() {
      if (failures) update(() => (failures = 0))
    },
    /** Resolves at once when online; otherwise when Kothar is back online, or, offline on errors alone, after a wait
     * (RETRY_FIRST_MS, doubling) so the caller's own call can find out. */
    whenOnline(): Promise<void> {
      if (!state().offline) return Promise.resolve()
      return new Promise<void>((resolve) => {
        waiters.push(resolve)
        armRetry()
      })
    },
    close() {
      wake()
    },
  }
}

export type ConnectivityState = ReturnType<typeof openConnectivity>
