// A phone's socket keeps the computer awake only while the phone is really there and in use (phone-presence.ts), and
// any device's socket (a phone, or another computer through an SSH tunnel) that stops answering is cut, so a dead or
// forgotten socket never holds the computer awake, or its unsent messages in memory, for long. A slow one still taking
// in a big message isn't.
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import {
  PHONE_AWAY_MS,
  PRESENCE_EVERY_MS,
  SLOWEST_BYTES_PER_SECOND,
  watchDeviceSocket,
  watchPhoneSocket,
  type PresenceClock,
} from './phone-presence.ts'

// A clock the test moves; `every` runs its job each time the interval comes round.
function testClock() {
  let now = 0
  const jobs = new Set<{ run: () => void; ms: number; next: number }>()
  const clock: PresenceClock = {
    now: () => now,
    every: (run, ms) => {
      const job = { run, ms, next: now + ms }
      jobs.add(job)
      return () => void jobs.delete(job)
    },
  }
  const pass = (ms: number) => {
    const end = now + ms
    for (;;) {
      const due = [...jobs].filter((j) => j.next <= end).sort((a, b) => a.next - b.next)[0]
      if (!due) break
      now = due.next
      due.next += due.ms
      due.run()
    }
    now = end
  }
  return { clock, pass, jobs }
}

// A socket that answers pings only while `answers` is set, as a phone does until it sleeps or leaves.
class TestSocket extends EventEmitter {
  answers = true
  pings = 0
  terminated = false
  ping() {
    this.pings++
    if (this.answers) queueMicrotask(() => this.emit('pong'))
  }
  terminate() {
    if (this.terminated) return
    this.terminated = true
    this.emit('close')
  }
}

const watch = (socket: TestSocket, clock: PresenceClock) => {
  const holds: boolean[] = []
  watchPhoneSocket(socket, (on) => holds.push(on), clock)
  return holds
}
const settle = () => new Promise<void>((resolve) => queueMicrotask(resolve))

describe('a phone socket', () => {
  it('holds the computer awake while the page is in use, and lets go when it closes', async () => {
    const { clock, pass, jobs } = testClock()
    const socket = new TestSocket()
    const holds = watch(socket, clock)
    expect(holds).toEqual([true])
    for (let i = 0; i < 10; i++) {
      socket.emit('message')
      pass(PRESENCE_EVERY_MS)
      await settle()
    }
    expect(holds).toEqual([true])
    socket.emit('close')
    expect(holds).toEqual([true, false])
    expect(jobs.size).toBe(0)
  })

  it('is cut when it stops answering (the phone slept or left), which lets go of the computer', async () => {
    const { clock, pass } = testClock()
    const socket = new TestSocket()
    const holds = watch(socket, clock)
    pass(PRESENCE_EVERY_MS)
    await settle()
    expect(socket.terminated).toBe(false)
    socket.answers = false
    pass(PRESENCE_EVERY_MS)
    await settle()
    pass(PRESENCE_EVERY_MS)
    expect(socket.terminated).toBe(true)
    expect(holds).toEqual([true, false])
  })

  it('answering pings alone (a page left in the background) holds the computer for a while, not for ever', async () => {
    const { clock, pass } = testClock()
    const socket = new TestSocket()
    const holds = watch(socket, clock)
    for (let ms = 0; ms < 60 * 60_000; ms += PRESENCE_EVERY_MS) {
      pass(PRESENCE_EVERY_MS)
      await settle()
    }
    // Still connected, but let go of once the page said nothing for PHONE_AWAY_MS.
    expect(socket.terminated).toBe(false)
    expect(holds).toEqual([true, false])
    // In front again, it asks (access.ping): held again.
    socket.emit('message')
    expect(holds).toEqual([true, false, true])
    expect(PHONE_AWAY_MS).toBeGreaterThan(PRESENCE_EVERY_MS)
  })
})

describe('a device socket (a phone, or a Mac through an SSH tunnel)', () => {
  it('is cut when it stops answering, as a Mac asleep with its tunnel open, and its check stops', async () => {
    const { clock, pass, jobs } = testClock()
    const socket = new TestSocket()
    watchDeviceSocket(socket, () => 0, clock)
    for (let i = 0; i < 5; i++) {
      pass(PRESENCE_EVERY_MS)
      await settle()
    }
    expect(socket.terminated).toBe(false)
    socket.answers = false
    pass(PRESENCE_EVERY_MS)
    await settle()
    expect(socket.terminated).toBe(false)
    pass(PRESENCE_EVERY_MS)
    expect(socket.terminated).toBe(true)
    expect(jobs.size).toBe(0)
  })

  it('counts anything the device says as an answer', () => {
    const { clock, pass } = testClock()
    const socket = new TestSocket()
    socket.answers = false
    watchDeviceSocket(socket, () => 0, clock)
    for (let i = 0; i < 10; i++) {
      socket.emit('message')
      pass(PRESENCE_EVERY_MS)
    }
    expect(socket.terminated).toBe(false)
  })

  // The first frame holds every chat's latest page, and the ping waits behind it: on a weak signal its answer comes
  // late. Cut for that, the phone would connect again, get the same frame and miss the same deadline, for ever.
  it('isn’t cut while the answer can still be on its way behind a big message on a slow link', async () => {
    const { clock, pass } = testClock()
    const socket = new TestSocket()
    socket.answers = false
    let written = 0
    const holds: boolean[] = []
    watchPhoneSocket(socket, (on) => holds.push(on), clock, () => written)
    // The first frame, 1 MB on the wire, on the slowest link counted on: longer than two intervals, where a socket
    // that never answers is cut.
    written += 1024 * 1024
    const takesMs = ((1024 * 1024) / SLOWEST_BYTES_PER_SECOND) * 1000
    expect(takesMs).toBeGreaterThan(2 * PRESENCE_EVERY_MS)
    for (let ms = 0; ms < takesMs; ms += PRESENCE_EVERY_MS) pass(PRESENCE_EVERY_MS)
    expect(socket.terminated).toBe(false)
    expect(socket.pings).toBe(1)
    // It's all arrived: the ping's answer comes, and from then on it's an ordinary socket.
    socket.emit('pong')
    socket.answers = true
    for (let i = 0; i < 5; i++) {
      pass(PRESENCE_EVERY_MS)
      await settle()
    }
    expect(socket.terminated).toBe(false)
    socket.answers = false
    pass(PRESENCE_EVERY_MS)
    pass(PRESENCE_EVERY_MS)
    expect(socket.terminated).toBe(true)
    expect(holds).toEqual([true, false])
  })

  it('is still cut when the answer never comes, after the time its big message would take on the slowest link', () => {
    const { clock, pass } = testClock()
    const socket = new TestSocket()
    socket.answers = false
    let written = 0
    watchDeviceSocket(socket, () => written, clock)
    written += 1024 * 1024
    const slowestMs = ((1024 * 1024) / SLOWEST_BYTES_PER_SECOND) * 1000
    let cutAfter = 0
    while (!socket.terminated && cutAfter < 60 * 60_000) {
      pass(PRESENCE_EVERY_MS)
      cutAfter += PRESENCE_EVERY_MS
    }
    expect(cutAfter).toBeGreaterThan(slowestMs)
    expect(cutAfter).toBeLessThanOrEqual(slowestMs + 3 * PRESENCE_EVERY_MS)
  })
})
