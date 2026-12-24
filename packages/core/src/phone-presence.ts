// A phone's socket while it's open (server.ts): whether it's still really there, and keeping the computer awake while
// the phone is in use, so it doesn't idle-sleep under the user mid-reply when nothing else is running.
//
// Two checks, each with a deadline, so neither a dead socket nor a forgotten one holds the computer awake for long:
// - Alive: a WebSocket ping every PRESENCE_EVERY_MS. A socket that hasn't answered the one before is cut (a phone that
//   went out of range or slept: Tailscale Serve keeps its side of the connection open, so no close ever comes).
// - In use: the page itself said something within PHONE_AWAY_MS. A phone page in front asks access.ping when it's
//   been quiet (ui connection.ts), and stops when it's hidden, so a page left in the background, whose socket the
//   phone's system may still answer pings for, lets go too.
//
// The hold is the core's keep-awake (keep-awake.ts, idle sleep only: the display may still sleep), let go after its
// grace once the phone leaves. It can't stop a lid being closed, low battery, or a computer already asleep.
export const PRESENCE_EVERY_MS = 30_000
export const PHONE_AWAY_MS = 120_000

export type PresenceSocket = {
  ping(): void
  terminate(): void
  on(event: 'pong' | 'message' | 'close', listener: () => void): unknown
}

export type PresenceClock = {
  now: () => number
  every: (run: () => void, ms: number) => () => void
}

const realClock: PresenceClock = {
  now: () => performance.now(),
  every: (run, ms) => {
    const timer = setInterval(run, ms)
    timer.unref?.()
    return () => clearInterval(timer)
  },
}

/** Watches one phone socket until it closes; `awake(on)` holds the computer awake for it, or lets go. */
export function watchPhoneSocket(socket: PresenceSocket, awake: (on: boolean) => void, clock: PresenceClock = realClock) {
  let alive = true
  let heardAt = clock.now()
  let holding = false
  const hold = (on: boolean) => {
    if (on === holding) return
    holding = on
    awake(on)
  }
  hold(true)
  const stop = clock.every(() => {
    if (!alive) return socket.terminate()
    alive = false
    socket.ping()
    hold(clock.now() - heardAt < PHONE_AWAY_MS)
  }, PRESENCE_EVERY_MS)
  socket.on('pong', () => (alive = true))
  socket.on('message', () => {
    alive = true
    heardAt = clock.now()
    hold(true)
  })
  socket.on('close', () => {
    stop()
    hold(false)
  })
}
