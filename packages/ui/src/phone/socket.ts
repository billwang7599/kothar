// A phone page's socket (connection.ts useCore), loaded only on a phone page: phone/start.tsx hands it to the
// connection before the app is drawn, so the desktop window never downloads it.
//
// The page's half of the phone's credential goes on the socket as the subprotocol after DEVICE_PROTOCOL (and on
// uploads in a header: connection.ts), never in a URL. A phone's socket dies while it sleeps or changes network, and
// may still read as open for a while after. Back in front, or back online, it doesn't wait out the backoff: a socket
// that isn't open is tried again at once, and one hidden long enough to have gone stale is replaced. In front, one that
// goes quiet and doesn't answer (quiet-check.ts) is taken for dead and replaced: the computer may have slept under it,
// and it then reads as open for as long as the phone keeps it. Never while hidden: the phone's battery comes first.
import type { PhoneSocket } from '../connection.ts'
import { quietCheck } from '../quiet-check.ts'
import { deviceKey } from './key.ts'

// A phone away this long (asleep, in another app) gets a fresh socket when it's back: the old one is likely dead.
const STALE_AFTER_MS = 30_000
// A phone's socket still connecting after this long (the computer asleep or out of reach: the connection waits on the
// phone's system, which tries again ever more slowly) is given up and tried afresh, so it's quick once the computer is back.
export const CONNECT_DEADLINE_MS = 10_000

export const phoneSocket: PhoneSocket = {
  key: deviceKey,
  watch({ socket: current, connect, stopped, retryNow, dispatch }) {
    let hiddenAt = 0
    let openBy: ReturnType<typeof setTimeout> | undefined
    // Stops waiting on a socket it can't trust, and starts a new one now. Its close may not come for a long while on a
    // dead network, so the old one is let go without one.
    const replace = () => {
      check.stop()
      retryNow()
      const socket = current()
      if (socket && socket.readyState <= WebSocket.OPEN) {
        socket.onopen = socket.onclose = socket.onmessage = null
        socket.close()
        dispatch({ type: 'connection', connected: false, rejected: false })
      }
      connect()
    }
    const check = quietCheck({
      live: () => !stopped() && !document.hidden && current()?.readyState === WebSocket.OPEN,
      ask: () => current()!.send(JSON.stringify({ type: 'access.ping' })),
      silent: replace,
    })
    const wake = () => {
      if (stopped() || document.hidden) {
        hiddenAt ||= performance.now()
        return
      }
      const away = hiddenAt ? performance.now() - hiddenAt : 0
      hiddenAt = 0
      const socket = current()
      if (socket?.readyState === WebSocket.OPEN && away < STALE_AFTER_MS) {
        // It may have died while hidden all the same (the computer slept): one quiet a while is asked at once.
        check.back()
        return
      }
      if (socket?.readyState === WebSocket.CONNECTING) return
      replace()
    }
    document.addEventListener('visibilitychange', wake)
    window.addEventListener('online', wake)
    window.addEventListener('pageshow', wake)
    return {
      opening(socket) {
        clearTimeout(openBy)
        openBy = setTimeout(() => socket.readyState === WebSocket.CONNECTING && socket.close(), CONNECT_DEADLINE_MS)
      },
      closed: () => clearTimeout(openBy),
      heard: check.heard,
      stop() {
        document.removeEventListener('visibilitychange', wake)
        window.removeEventListener('online', wake)
        window.removeEventListener('pageshow', wake)
        check.stop()
        clearTimeout(openBy)
      },
    }
  },
}
