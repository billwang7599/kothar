// The Kothar Chrome extension (chrome-extension/agent.js) staying light in the user's Chrome: one connection per try,
// and nothing per tab left behind once Kothar or the tab is gone. A fake socket stands in for Kothar, so each test
// drives the connection's open, messages and close itself.
import { expect, it } from 'vitest'
import { createAgent } from './chrome-extension/agent.js'
import { fakeChrome } from './test-chrome.ts'

const CODE = 'KOTHAR:41751:abcdefghijklmnop-qrs'

// The sockets the extension opened, each answering when the test says.
function fakeSockets() {
  const opened: FakeSocket[] = []
  class FakeSocket {
    readyState = 0
    sent: any[] = []
    onopen?: () => void
    onmessage?: (event: { data: string }) => void
    onclose?: (event: { code?: number }) => void
    url: string
    constructor(url: string) {
      this.url = url
      opened.push(this)
    }
    send(text: string) {
      this.sent.push(JSON.parse(text))
    }
    close() {
      this.readyState = 3
    }
    open() {
      this.readyState = 1
      this.onopen?.()
    }
    drop() {
      this.readyState = 3
      this.onclose?.({ code: 1006 })
    }
    // A command from Kothar, and its answer.
    async call(method: string, params: object) {
      const id = this.sent.length + 1000
      this.onmessage?.({ data: JSON.stringify({ id, method, params }) })
      await expect.poll(() => this.sent.find((m) => m.id === id)).toBeTruthy()
      return this.sent.find((m) => m.id === id)
    }
  }
  return { FakeSocket, opened }
}

async function connected() {
  const fake = fakeChrome()
  const sockets = fakeSockets()
  const timers: (() => void)[] = []
  const agent = createAgent({ chrome: fake.chrome, WebSocket: sockets.FakeSocket, setTimer: (run: () => void) => void timers.push(run) })
  await fake.chrome.storage.local.set({ pairing: { port: 41751, token: 'abcdefghijklmnop-qrs' } })
  await agent.connect()
  const ws = sockets.opened.at(-1)!
  ws.open()
  return { fake, agent, sockets, ws, timers }
}

it('a waking service worker connecting twice at once opens one socket and asks Kothar’s host once', async () => {
  const fake = fakeChrome()
  const sockets = fakeSockets()
  let asked = 0
  Object.assign(fake.chrome.runtime, {
    sendNativeMessage: async () => {
      asked++
      return { code: CODE }
    },
  })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: sockets.FakeSocket, setTimer: () => 0 })
  // background.js's first line, and the alarm that woke it.
  await Promise.all([agent.connect(), agent.connect()])
  expect(sockets.opened).toHaveLength(1)
  expect(asked).toBe(1)
  // Once that try is done, the next one is its own.
  sockets.opened[0]!.drop()
  await agent.connect()
  expect(sockets.opened).toHaveLength(2)
})

it('a code pasted while a try is under way connects with the new code', async () => {
  const fake = fakeChrome()
  const sockets = fakeSockets()
  await fake.chrome.storage.local.set({ pairing: { port: 1111, token: 'old-old-old-old-old-old' } })
  const agent = createAgent({ chrome: fake.chrome, WebSocket: sockets.FakeSocket, setTimer: () => 0 })
  const trying = agent.connect()
  await agent.pair(CODE)
  await trying
  expect(sockets.opened.at(-1)!.url).toContain(':41751/')
  expect(sockets.opened.at(-1)!.url).toContain('abcdefghijklmnop-qrs')
})

it('a tab’s every-event switch goes with the connection, so a dropped browser_cdp call leaves only the usual events', async () => {
  const { fake, agent, sockets, ws } = await connected()
  const { tabId } = (await ws.call('create', { space: 'web', url: 'https://example.com' })).result
  await ws.call('attach', { space: 'web', tabId })
  // A browser_cdp call turns every event on, then Kothar goes before it turns them off.
  await ws.call('events', { space: 'web', tabId, all: true })
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '1' })
  expect(ws.sent.filter((m) => m.method === 'event')).toHaveLength(1)
  ws.drop()

  await agent.connect()
  const again = sockets.opened.at(-1)!
  again.open()
  await again.call('attach', { space: 'web', tabId })
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '2' })
  agent.events.onDebuggerEvent({ tabId }, 'Network.loadingFinished', { requestId: '2' })
  expect(again.sent.filter((m) => m.method === 'event').map((m) => m.params.method)).toEqual(['Network.loadingFinished'])
  expect(fake.attached.has(tabId)).toBe(true)
})

it('a tab that leaves the group takes its watched events and every-event switch with it', async () => {
  const { fake, agent, ws } = await connected()
  const { tabId } = (await ws.call('create', { space: 'web', url: 'https://example.com' })).result
  await ws.call('attach', { space: 'web', tabId })
  await ws.call('watch', { space: 'web', tabId, methods: ['Runtime.consoleAPICalled'] })
  await ws.call('events', { space: 'web', tabId, all: true })
  // The user drags it out of the Kothar group.
  fake.tabs.get(tabId)!.groupId = -1
  agent.events.onTabUpdated(tabId, { groupId: -1 })
  await expect.poll(() => ws.sent.some((m) => m.method === 'tabRemoved')).toBe(true)
  expect(fake.attached.has(tabId)).toBe(false)
  agent.events.onDebuggerEvent({ tabId }, 'Runtime.consoleAPICalled', {})
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', {})
  expect(ws.sent.filter((m) => m.method === 'event')).toHaveLength(0)
})

it('a tab closed as it wakes the service worker leaves its saved tabs', async () => {
  const { fake, ws } = await connected()
  const { tabId } = (await ws.call('create', { space: 'web', url: 'https://example.com' })).result
  const { tabId: kept } = (await ws.call('create', { space: 'web', url: 'https://example.org' })).result
  expect(Object.keys(fake.store.session!.owners as object)).toEqual([String(tabId), String(kept)])
  // Chrome stopped the service worker; closing the tab starts a new one, whose first news is the close.
  const woken = createAgent({ chrome: fake.chrome, WebSocket: fakeSockets().FakeSocket, setTimer: () => 0 })
  fake.tabs.delete(tabId)
  woken.events.onTabRemoved(tabId)
  await expect.poll(() => Object.keys(fake.store.session!.owners as object)).toEqual([String(kept)])
})

it('lets go of the debugger when the Kothar group is gone without Chrome saying so', async () => {
  const { fake, ws } = await connected()
  const { tabId } = (await ws.call('create', { space: 'web', url: 'https://example.com' })).result
  await ws.call('attach', { space: 'web', tabId })
  expect(fake.attached.has(tabId)).toBe(true)
  // The group went while the service worker slept (no onRemoved came).
  fake.groups.clear()
  const answer = await ws.call('tabs', { space: 'web' })
  expect(answer.result).toEqual([])
  expect(fake.attached.has(tabId)).toBe(false)
})
