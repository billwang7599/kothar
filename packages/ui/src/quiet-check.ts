// Whether the core still answers on a socket that reads as open. Shared by the window (core-busy.ts) and a phone page
// (phone/socket.ts), which differ only in what they do about silence.

// Nothing heard from the core this long, and it's asked (access.ping, answered at once with access.pong).
export const QUIET_PING_MS = 20_000
// No answer this long after asking is silence.
export const PONG_DEADLINE_MS = 8_000
// Back in front, a socket quiet this long is asked at once.
const CHECK_ON_RETURN_MS = 3_000
// The wait for an answer is counted in short steps. One that ends late by a whole step means this page itself was held
// (the computer slept, or a long task ran), and the core's answer may be waiting behind it: the wait starts over.
const STEP_MS = 1_000

type Check = {
  /** Whether there's anything to check now: the page is in front and its socket open. */
  live: () => boolean
  ask: () => void
  /** Asked, and nothing came by the deadline. Not asked again until something is heard. */
  silent: () => void
}

export function quietCheck({ live, ask, silent }: Check) {
  // When the core last said anything, and the timers that check it's still there.
  let heardAt = 0
  let beat: ReturnType<typeof setTimeout> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  const stop = () => {
    clearTimeout(beat)
    clearTimeout(deadline)
    beat = undefined
  }
  const wait = (left = PONG_DEADLINE_MS) => {
    const due = Date.now() + STEP_MS
    deadline = setTimeout(() => {
      if (!live()) return
      if (Date.now() - due >= STEP_MS) wait()
      else if (left > STEP_MS) wait(left - STEP_MS)
      else silent()
    }, STEP_MS)
  }
  const probe = () => {
    stop()
    if (!live()) return
    ask()
    wait()
  }
  // Waits for the socket to go quiet, then asks. Streamed words come many times a second, so a message only notes the
  // time; the one timer looks at it when it's due.
  const listen = () => {
    clearTimeout(beat)
    beat = undefined
    if (!live()) return
    beat = setTimeout(() => {
      beat = undefined
      if (performance.now() - heardAt < QUIET_PING_MS) listen()
      else probe()
    }, Math.max(0, QUIET_PING_MS - (performance.now() - heardAt)))
  }
  return {
    heard() {
      heardAt = performance.now()
      clearTimeout(deadline)
      if (beat === undefined) listen()
    },
    /** The page is in front again: a core quiet a while is asked at once. */
    back() {
      if (performance.now() - heardAt >= CHECK_ON_RETURN_MS) probe()
      else listen()
    },
    stop,
  }
}
