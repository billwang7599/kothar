// A phone's socket keeps the computer awake only while the phone is really there and in use (phone-presence.ts), and
// one that stops answering is cut, so a dead or forgotten socket never holds the computer awake for long.
import { EventEmitter } from 'node:events'
import { describe, expect, it } from 'vitest'
import { PHONE_AWAY_MS, PRESENCE_EVERY_MS, watchPhoneSocket, type PresenceClock } from './phone-presence.ts'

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
