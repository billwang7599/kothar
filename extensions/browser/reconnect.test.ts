// The Kothar Chrome extension keeps trying to reach Kothar: a try that never opens, a try that never gets as far as a
// socket, and a service worker Chrome stopped and woke again. Each runs agent.js on a fake Chrome with a WebSocket the
// test drives and timers it fires by hand, so nothing waits on a real clock.
import { expect, it } from 'vitest'
import { createAgent, keepAlarm, RECONNECT_ALARM } from './chrome-extension/agent.js'
import { fakeChrome } from './test-chrome.ts'

const CODE = 'KOTHAR:41751:abcdefghijklmnopqrstuvwx'

// A WebSocket that stays CONNECTING until the test opens or closes it, as Chrome's can when its try never completes.
class HeldSocket {
  static made: HeldSocket[] = []
  readyState = 0
  onopen?: () => void
  onclose?: (event: { code: number }) => void
  onmessage?: (event: { data: string }) => void
  sent: string[] = []
  readonly url: string
  constructor(url: string) {
    this.url = url
    HeldSocket.made.push(this)
  }
  send(data: string) {
    this.sent.push(data)
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  close() {
    if (this.readyState === 3) return
    this.readyState = 3
    this.onclose?.({ code: 1006 })
  }
}

// Timers the test fires: each kept with how long it asked for.
function timers() {
  const pending: { run: () => void; ms: number }[] = []
  return {
    pending,
    setTimer: (run: () => void, ms: number) => void pending.push({ run, ms }),
    // Fires every timer of at least `ms` planned so far (the timeouts, not the short retries).
    fire(min = 0) {
      const due = pending.filter((t) => t.ms >= min)
      for (const t of due) pending.splice(pending.indexOf(t), 1)
      for (const t of due) t.run()
    },
  }
}

const flush = () => new Promise((resolve) => setImmediate(resolve))

it('a try that never opens is given up after a while and another starts, so the minute alarm is never a no-op', async () => {
  HeldSocket.made = []
  const fake = fakeChrome()
  await fake.chrome.storage.local.set({ pairing: { port: 41751, token: 'abcdefghijklmnopqrstuvwx' } })
  const clock = timers()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: HeldSocket, setTimer: clock.setTimer })
  await agent.connect()
  expect(HeldSocket.made).toHaveLength(1)
  expect(agent.status).toBe('connecting')

  // The alarm wakes it while the first try hangs: it waits for that try, it doesn't start a second.
  await agent.connect()
  expect(HeldSocket.made).toHaveLength(1)

  // The try's time is up: it's dropped and a retry is planned, and the retry makes a new socket.
  clock.fire(10_000)
  await flush()
  expect(HeldSocket.made[0]!.readyState).toBe(3)
  expect(agent.status).toBe('offline')
  clock.fire()
  await flush()
  expect(HeldSocket.made).toHaveLength(2)
  HeldSocket.made[1]!.open()
  expect(agent.status).toBe('connected')
})

it('a try stuck before its socket (Kothar\'s host never answers) doesn\'t block every later one', async () => {
  HeldSocket.made = []
  const fake = fakeChrome()
  let asks = 0
  const chrome = {
    ...fake.chrome,
    runtime: { ...fake.chrome.runtime, sendNativeMessage: () => (asks++, new Promise(() => {})) },
  }
  const clock = timers()
  const agent = createAgent({ chrome, WebSocket: HeldSocket, setTimer: clock.setTimer })
  const first = agent.connect()
  await flush()
  expect(asks).toBe(1)
  clock.fire(10_000)
  await first
  // The host has the code now: the next try asks again and connects.
  chrome.runtime.sendNativeMessage = () => (asks++, Promise.resolve({ code: CODE }))
  await agent.connect()
  expect(asks).toBe(2)
  expect(HeldSocket.made).toHaveLength(1)
})

it('a woken service worker connects at once and keeps the alarm that wakes it, without pushing it back', async () => {
  HeldSocket.made = []
  const fake = fakeChrome()
  await fake.chrome.storage.local.set({ pairing: { port: 41751, token: 'abcdefghijklmnopqrstuvwx' } })
  const alarms = new Map<string, { name: string; periodInMinutes: number }>()
  const created: string[] = []
  const chrome = {
    ...fake.chrome,
    alarms: {
      get: async (name: string) => alarms.get(name),
      create: async (name: string, info: { periodInMinutes: number }) => {
        created.push(name)
        alarms.set(name, { name, ...info })
      },
    },
  }
  // First start: the alarm is made, every half minute, so a retry lost with a stopped worker waits no longer.
  await keepAlarm(chrome)
  expect(alarms.get(RECONNECT_ALARM)?.periodInMinutes).toBe(0.5)
  // Each wake runs background.js again: the alarm stays as it is, not made again a full period away.
  await keepAlarm(chrome)
  await keepAlarm(chrome)
  expect(created).toHaveLength(1)
  // An older copy's minute alarm is made again at the new period.
  alarms.set(RECONNECT_ALARM, { name: RECONNECT_ALARM, periodInMinutes: 1 })
  await keepAlarm(chrome)
  expect(created).toHaveLength(2)

  // Chrome stopped the worker with a socket open; a fresh one starts with nothing but storage, and connects.
  const woken = createAgent({ chrome, WebSocket: HeldSocket, setTimer: timers().setTimer })
  await woken.connect()
  expect(HeldSocket.made).toHaveLength(1)
  HeldSocket.made[0]!.open()
  expect(woken.status).toBe('connected')
})

it('a socket that closes after it opened plans a retry, and one it dropped itself never leaves it without one', async () => {
  HeldSocket.made = []
  const fake = fakeChrome()
  await fake.chrome.storage.local.set({ pairing: { port: 41751, token: 'abcdefghijklmnopqrstuvwx' } })
  const clock = timers()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: HeldSocket, setTimer: clock.setTimer })
  await agent.connect()
  HeldSocket.made[0]!.open()
  // An open socket's give-up timer does nothing.
  clock.fire(10_000)
  expect(HeldSocket.made[0]!.readyState).toBe(1)
  HeldSocket.made[0]!.close()
  expect(agent.status).toBe('offline')
  expect(clock.pending.length).toBeGreaterThan(0)
  clock.fire()
  await flush()
  expect(HeldSocket.made).toHaveLength(2)
})
