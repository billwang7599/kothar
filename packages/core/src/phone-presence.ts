// A device's socket while it's open (device-sockets.ts): whether it's still really there, and, for a phone, keeping the
// computer awake while it's in use, so it doesn't idle-sleep under the user mid-reply when nothing else is running.
//
// Two checks, each with a deadline, so neither a dead socket nor a forgotten one holds anything for long:
// - Alive (every device: a phone, or another computer through an SSH tunnel): a WebSocket ping every
//   PRESENCE_EVERY_MS, and a socket that doesn't answer in time is cut: a phone that went out of range or slept, or a
//   Mac asleep with its tunnel open. Tailscale Serve and sshd keep their side of the connection open, so no close ever
//   comes, and everything sent to it would wait in this process. A ping waits behind what was sent before it, though,
//   so a slow link still taking in a big message (the first frame holds every chat's latest page) answers late. How
//   much of that has arrived can't be seen from here (most of it sits in the system's and the proxy's buffers, and
//   Node counts a big write only once it's all out), so a ping's answer gets one interval, and as many more as the
//   bytes sent ahead of it since the last answer need at SLOWEST_BYTES_PER_SECOND.
// - In use (phones only): the page itself said something within PHONE_AWAY_MS. A phone page in front asks
//   access.ping when it's been quiet (ui connection.ts), and stops when it's hidden, so a page left in the background,
//   whose socket the phone's system may still answer pings for, lets go too.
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

// The slowest link a device is still taken to be on (128 kbit/s, a weak mobile signal): a first frame of 1 MB on the
// wire gives its ping a minute more.
export const SLOWEST_BYTES_PER_SECOND = 16 * 1024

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

/**
 * Watches one device socket until it closes, and cuts it once a ping goes unanswered past its time. `written`: the
 * bytes sent on it so far, those still waiting here included.
 */
export function watchDeviceSocket(socket: PresenceSocket, written: () => number = () => 0, clock: PresenceClock = realClock) {
  // Bytes sent before the last answered ping, which the device has had; and the ping waiting for its answer: how far
  // into what was sent it went, and how many more intervals it may take.
  let had = written()
  let asked: { at: number; intervals: number } | undefined
  const stop = clock.every(() => {
    if (asked) {
      if (--asked.intervals <= 0) socket.terminate()
      return
    }
    const at = written()
    const late = ((at - had) / SLOWEST_BYTES_PER_SECOND) * 1000
    asked = { at, intervals: 1 + Math.floor(late / PRESENCE_EVERY_MS) }
    socket.ping()
  }, PRESENCE_EVERY_MS)
  socket.on('pong', () => {
    if (asked) had = asked.at
    asked = undefined
  })
  // The device said something, so it's there; what it's had stays as it was.
  socket.on('message', () => (asked = undefined))
  socket.on('close', stop)
}

/** Watches one phone socket until it closes, as any device's; `awake(on)` holds the computer awake for it, or lets go. */
export function watchPhoneSocket(
  socket: PresenceSocket,
  awake: (on: boolean) => void,
  clock: PresenceClock = realClock,
  written: () => number = () => 0,
) {
  watchDeviceSocket(socket, written, clock)
  let heardAt = clock.now()
  let holding = false
  const hold = (on: boolean) => {
    if (on === holding) return
    holding = on
    awake(on)
  }
  hold(true)
  const stop = clock.every(() => hold(clock.now() - heardAt < PHONE_AWAY_MS), PRESENCE_EVERY_MS)
  socket.on('message', () => {
    heardAt = clock.now()
    hold(true)
  })
  socket.on('close', () => {
    stop()
    hold(false)
  })
}
