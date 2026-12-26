import { useSyncExternalStore } from 'react'
import type { WatchSocket } from './connection.ts'
import { quietCheck } from './quiet-check.ts'

/**
 * Whether the core has stopped answering though its socket is open: it's stuck, or busy with something long. The
 * chat column says so (banners.tsx LostConnection) until the core says anything again. While the window is in front and
 * nothing has come for 20 s it's asked once (quiet-check.ts), and not again while it's silent: the ask waits in the
 * socket, so the core answers it the moment it's free. A hidden window asks nothing.
 */
let busy = false
const listeners = new Set<() => void>()
const set = (next: boolean) => {
  if (next === busy) return
  busy = next
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export const useCoreBusy = () => useSyncExternalStore(subscribe, () => busy)

/** The window's watch on its socket; a phone page has its own, which replaces the socket (phone/socket.ts). */
export const watchCore: WatchSocket = ({ socket, stopped }) => {
  const check = quietCheck({
    live: () => !stopped() && !document.hidden && socket()?.readyState === WebSocket.OPEN,
    ask: () => socket()!.send(JSON.stringify({ type: 'access.ping' })),
    silent: () => set(true),
  })
  const shown = () => (document.hidden ? check.stop() : check.back())
  const closed = () => {
    check.stop()
    set(false)
  }
  document.addEventListener('visibilitychange', shown)
  return {
    opening() {},
    closed,
    heard() {
      check.heard()
      set(false)
    },
    stop() {
      document.removeEventListener('visibilitychange', shown)
      closed()
    },
  }
}
