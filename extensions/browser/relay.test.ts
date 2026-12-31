import { once } from 'node:events'
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { until as waitUntil } from '@kothar/core/test-wait'
import { createAgent, parseCode } from './chrome-extension/agent.js'
import { sendBrokenFrame, statusesOf } from './test-bad-requests.ts'
import { fakeChrome, socketWith } from './test-chrome.ts'
import { REFUSED_CALLS, REFUSED_ON_TAB } from './test-refused.ts'
import { ENDPOINT_ANSWERS } from './safety.ts'
import { CdpClient, Pages } from './client.ts'
import { extensionId, EXTENSION_DIR, launchFailed, notConnected, type Relay, startRelay, WRONG_CODE } from './relay.ts'

const dirs: string[] = []
const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const until = (check: () => boolean | Promise<boolean>, ms = 3000) => waitUntil(check, { tries: ms / 10, everyMs: 10 })

const ORIGIN = `chrome-extension://${extensionId()}`

async function setup(options: { origin?: string } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-relay-')))
  dirs.push(dir)
  const names: Record<string, string> = { sales: 'Sales', web: 'Website' }
  const relay = await startRelay({ stateFile: join(dir, 'relay.json'), port: 0, nameOf: (id) => names[id] })
  cleanups.push(() => relay.close())
  const fake = fakeChrome()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(options.origin ?? ORIGIN), setTimer: () => 0 })
  cleanups.push(() => agent.unpair())
  return { relay, fake, agent, dir }
}

async function paired(options: { origin?: string } = {}) {
  const s = await setup(options)
  await s.agent.pair(s.relay.code)
  // The relay takes the connection before its answer reaches the extension, so wait for both ends.
  await until(() => s.relay.connected && s.agent.status === 'connected')
  return s
}

// A DevTools client on the space's endpoint, as Kothar's browser tools connect.
async function cdpClient(relay: Relay, space: string) {
  const version = await (await fetch(`${relay.cdpUrl(space)}/json/version/`)).json()
  const ws = new WebSocket(version.webSocketDebuggerUrl)
  await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)))
  const events: { method: string; params: any; sessionId?: string }[] = []
  const answers = new Map<number, (message: any) => void>()
  let next = 0
  let closed = false
  ws.on('message', (data) => {
    const message = JSON.parse(String(data))
    if (message.id !== undefined) answers.get(message.id)?.(message)
    else events.push(message)
  })
  ws.on('close', () => (closed = true))
  cleanups.push(() => ws.close())
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<any>((resolve, reject) => {
      const id = ++next
      answers.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)))
      ws.send(JSON.stringify({ id, method, params, ...(sessionId && { sessionId }) }))
    })
  return { send, events, closed: () => closed }
}

it('tries a closed Kothar again soon, then every half minute once it has been gone a few minutes', async () => {
  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  const port = (holder.address() as AddressInfo).port
  await new Promise<void>((resolve) => holder.close(() => resolve()))
  const fake = fakeChrome()
  let clock = 0
  const waits: number[] = []
  let again: (() => void) | undefined
  const agent = createAgent({
    chrome: fake.chrome,
    WebSocket: socketWith(ORIGIN),
    now: () => clock,
    setTimer: (run: () => void, ms: number) => {
      // A try's own time limit (reconnect.test.ts covers it), not a wait between tries.
      if (ms === 10_000) return 0
      waits.push(ms)
      again = run
      return 0
    },
  })
  cleanups.push(() => agent.unpair())
  // Nothing listens on the port: each try fails, and the next is planned.
  await agent.pair(`KOTHAR:${port}:abcdefghijklmnopqrstuvwx`)
  for (const at of [0, 1000, 3000, 7000, 12_000, 200_000, 230_000]) {
    await until(() => waits.length > 0 && again !== undefined)
    clock = at
    const run = again!
    again = undefined
    run()
  }
  await until(() => waits.length >= 7)
  expect(waits.slice(0, 7)).toEqual([1000, 2000, 4000, 5000, 5000, 5000, 30_000])
})

it('pairing codes carry the port and token, and only well-formed ones are taken', () => {
  expect(parseCode('KOTHAR:41751:abcdefghijklmnopqrstuvwx')).toEqual({ port: 41751, token: 'abcdefghijklmnopqrstuvwx' })
  expect(parseCode(' KOTHAR:41751:abcdefghijklmnopqrstuvwx\n')).toBeDefined()
  expect(parseCode('KOTHAR:99999:abcdefghijklmnopqrstuvwx')).toBeUndefined()
  expect(parseCode('KOTHAR:41751:short')).toBeUndefined()
  expect(parseCode('http://evil')).toBeUndefined()
})

it('the extension id comes from its manifest key, so it is the same wherever it is loaded from', () => {
  const manifest = readFileSync(join(EXTENSION_DIR, 'manifest.json'), 'utf8')
  expect(extensionId(manifest)).toMatch(/^[a-p]{32}$/)
  expect(JSON.parse(manifest).permissions).toEqual(['tabs', 'tabGroups', 'debugger', 'storage', 'alarms', 'nativeMessaging'])
})

it('refuses an extension connection without the token, with a wrong one, or from another origin', async () => {
  const { relay } = await setup()
  const status = (url: string, origin?: string) =>
    new Promise<number>((resolve) => {
      const ws = new WebSocket(url, origin ? { origin } : {})
      ws.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
      // A wrong code is taken and closed at once, saying so: a WebSocket can't see a 401.
      ws.on('close', (code) => resolve(code))
      ws.on('open', () => ws.once('message', () => {}))
      ws.on('error', () => {})
    })
  const token = relay.code.split(':')[2]!
  const base = `ws://127.0.0.1:${relay.port}/extension`
  expect(await status(base, ORIGIN)).toBe(WRONG_CODE)
  expect(await status(`${base}?token=wrong-token-wrong-token`, ORIGIN)).toBe(WRONG_CODE)
  expect(relay.connected).toBe(false)
  expect(await status(`${base}?token=${token}`, 'https://evil.example')).toBe(403)
  expect(await status(`${base}?token=${token}`)).toBe(403)
  expect(await status(`${base}?token=${token}`, 'chrome-extension://abcdefghijklmnopabcdefghijklmnop')).toBe(403)
  const right = new WebSocket(`${base}?token=${token}`, { origin: ORIGIN })
  cleanups.push(() => right.close())
  await new Promise((resolve) => right.once('open', resolve))
  await until(() => relay.connected)
})

it('leaves out a message from the extension that is not one of its own, and goes on', async () => {
  const { relay } = await setup()
  const extension = new WebSocket(`ws://127.0.0.1:${relay.port}/extension?token=${relay.code.split(':')[2]}`, { origin: ORIGIN })
  cleanups.push(() => extension.close())
  await once(extension, 'open')
  for (const odd of ['not JSON', 'null', '1', '"text"', '[]', '[null]', 'true']) extension.send(odd)
  extension.send(JSON.stringify({ method: 'hello', params: { protocol: 1, version: '9.9' } }))
  await until(() => relay.version === '9.9')
  expect(relay.connected).toBe(true)
})

it('an extension paired with the right code connects; pairing again drops it until it has the new code', async () => {
  const { relay, agent } = await paired()
  expect(agent.status).toBe('connected')
  const old = relay.code
  relay.repair()
  expect(relay.code).not.toBe(old)
  await until(() => !relay.connected)
  expect(relay.state).toBe('newCode')
  await agent.pair(old)
  // The extension hears its code was refused, rather than that Kothar isn't running.
  await until(() => agent.status === 'wrongCode')
  expect(relay.connected).toBe(false)
  await agent.pair(relay.code)
  await until(() => relay.connected)
})

it('says why Chrome is not there, and what the user does about it, never the old Settings path', async () => {
  const { relay, agent } = await setup()
  expect(relay.state).toBe('unpaired')
  for (const state of ['off', 'unpaired', 'newCode', 'closed', 'portBusy'] as const) {
    const text = notConnected(state, 41751)
    // Closed, there's nothing for the user to do: the next browser call opens Chrome.
    if (state === 'closed') expect(text).not.toMatch(/Ask the user/)
    else expect(text, state).toMatch(/Ask the user to/)
    expect(text, state).not.toContain('Extensions → Browser')
  }
  expect(new Set(['off', 'unpaired', 'newCode', 'closed', 'portBusy'].map((s) => notConnected(s as never))).size).toBe(5)
  expect(notConnected('unpaired')).toContain('Settings → Browser')
  expect(notConnected('portBusy', 41751)).toContain('port 41751')
  expect(notConnected('closed')).toContain('Kothar opens Chrome by itself')
  // Opened in vain, each says what went wrong and never asks for what Kothar just did.
  expect(launchFailed('noAnswer')).toContain('Kothar opened Chrome')
  expect(launchFailed('noAnswer')).toContain('chrome://extensions')
  expect(launchFailed('noAnswer')).not.toMatch(/to open (Chrome|it)/)
  expect(launchFailed('notStarted')).toContain("didn't start")
  expect(launchFailed('noChrome')).toContain("couldn't find Chrome")
  await agent.pair(relay.code)
  await until(() => relay.state === 'connected')
})

it('keeps the paired port when something else holds it at start, says so, and takes it once it is free', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-relay-')))
  dirs.push(dir)
  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  const busy = (holder.address() as AddressInfo).port
  const stateFile = join(dir, 'relay.json')
  writeFileSync(stateFile, JSON.stringify({ port: busy, token: 'kept-token-kept-token-kept', paired: true }))
  let changes = 0
  const relay = await startRelay({ stateFile, portRetryMs: 20, onChange: () => changes++ })
  cleanups.push(() => relay.close())
  expect(relay.state).toBe('portBusy')
  expect(relay.code).toBe(`KOTHAR:${busy}:kept-token-kept-token-kept`)
  expect(JSON.parse(readFileSync(stateFile, 'utf8')).port).toBe(busy)
  await new Promise<void>((resolve) => holder.close(() => resolve()))
  await until(() => relay.state === 'closed')
  expect(relay.port).toBe(busy)
  expect(changes).toBeGreaterThan(0)
  // The extension, paired on that port all along, connects.
  const fake = fakeChrome()
  const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  cleanups.push(() => agent.unpair())
  await agent.pair(relay.code)
  await until(() => relay.connected)
})

it('moves to a free port only when the user asks, with a new code to paste', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-relay-')))
  dirs.push(dir)
  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => holder.close(() => resolve())))
  const busy = (holder.address() as AddressInfo).port
  const stateFile = join(dir, 'relay.json')
  writeFileSync(stateFile, JSON.stringify({ port: busy, token: 'kept-token-kept-token-kept', paired: true }))
  const relay = await startRelay({ stateFile, portRetryMs: 20 })
  cleanups.push(() => relay.close())
  expect(relay.state).toBe('portBusy')
  await relay.movePort()
  expect(relay.port).not.toBe(busy)
  expect(relay.state).toBe('newCode')
  expect(JSON.parse(readFileSync(stateFile, 'utf8')).port).toBe(relay.port)
})

it('before any pairing, a taken port is simply swapped for a free one', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-relay-')))
  dirs.push(dir)
  const holder = createServer()
  await new Promise<void>((resolve) => holder.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => holder.close(() => resolve())))
  const busy = (holder.address() as AddressInfo).port
  const stateFile = join(dir, 'relay.json')
  writeFileSync(stateFile, JSON.stringify({ port: busy, token: 'kept-token-kept-token-kept' }))
  const relay = await startRelay({ stateFile })
  cleanups.push(() => relay.close())
  expect(relay.state).toBe('unpaired')
  expect(relay.port).not.toBe(busy)
  expect(JSON.parse(readFileSync(stateFile, 'utf8')).port).toBe(relay.port)
})

it('the pairing token and port are kept for the next start', async () => {
  const { relay, dir } = await setup()
  const saved = JSON.parse(readFileSync(join(dir, 'relay.json'), 'utf8'))
  expect(`KOTHAR:${saved.port}:${saved.token}`).toBe(relay.code)
  await relay.close()
  const again = await startRelay({ stateFile: join(dir, 'relay.json'), port: 0 })
  cleanups.push(() => again.close())
  expect(again.code.split(':')[2]).toBe(saved.token)
})

it("the Kothar group is made on the first tab: blue, named Kothar, in the user's window, in the background", async () => {
  const { relay, fake } = await paired()
  const userTab = fake.addTab({ url: 'https://mail.example', active: true })
  const cdp = await cdpClient(relay, 'sales')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
  expect(cdp.events).toEqual([])
  const { targetId } = await cdp.send('Target.createTarget', { url: 'https://example.com' })
  const groups = [...fake.groups.values()]
  expect(groups).toHaveLength(1)
  expect(groups[0]).toMatchObject({ title: 'Kothar', color: 'blue' })
  // In the window the user is in, not one of its own, and nothing took focus or switched the user's tab.
  expect(groups[0]!.windowId).toBe(userTab.windowId)
  expect(fake.created).toEqual([])
  expect(fake.focused).toEqual([])
  expect(fake.tabs.get(userTab.id)!.active).toBe(true)
  const tab = [...fake.tabs.values()].find((t) => t.groupId === groups[0]!.id)!
  expect(tab.active).toBe(false)
  const attached = cdp.events.find((e) => e.method === 'Target.attachedToTarget')!
  expect(attached.params.targetInfo).toMatchObject({ targetId, type: 'page', attached: true })
  const { result } = await cdp.send('Runtime.evaluate', { expression: 'location.href' }, attached.params.sessionId)
  expect(result.value).toBe('https://example.com')

  // A second tab joins the same group, also in the background, and the user's own tab was never touched.
  await cdp.send('Target.createTarget', { url: 'https://example.org' })
  expect(fake.groups.size).toBe(1)
  const ours = [...fake.tabs.values()].filter((t) => t.groupId === groups[0]!.id)
  expect(ours).toHaveLength(2)
  expect(ours.every((t) => !t.active)).toBe(true)
  expect(fake.tabs.get(userTab.id)!.active).toBe(true)
  expect(fake.attached.has(userTab.id)).toBe(false)
  expect(fake.sent.some((s) => s.tabId === userTab.id)).toBe(false)

  // Another space's first tab joins the same one group: one Kothar group in Chrome, however many spaces browse.
  const web = await cdpClient(relay, 'web')
  await web.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  expect(web.events).toEqual([])
  await web.send('Target.createTarget', { url: 'https://example.net' })
  expect(fake.groups.size).toBe(1)
  expect([...fake.tabs.values()].filter((t) => t.groupId === groups[0]!.id)).toHaveLength(3)
  expect(web.events.filter((e) => e.method === 'Target.attachedToTarget')).toHaveLength(1)
  expect(await relay.tabs('web')).toEqual([{ url: 'https://example.net', title: '', active: false }])
  expect((await relay.tabs('sales')).map((t) => t.url)).toEqual(['https://example.com', 'https://example.org'])
})

it("a new group skips incognito and popup windows, and with no window open it opens one unfocused", async () => {
  const { relay, fake } = await paired()
  // The last window used is incognito, then a popup; the user's normal window is further back.
  fake.windows.unshift({ id: 7, type: 'popup', incognito: false }, { id: 8, type: 'normal', incognito: true })
  fake.windows.unshift(fake.windows.splice(1, 1)[0]!)
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  expect([...fake.groups.values()][0]!.windowId).toBe(1)
  expect(fake.created).toEqual([])

  // No normal window at all: one opens, unfocused, with the space's tab grouped in it.
  const empty = await paired()
  empty.fake.windows.splice(0)
  const web = await cdpClient(empty.relay, 'web')
  await web.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await web.send('Target.createTarget', { url: 'https://example.org' })
  expect(empty.fake.created).toEqual([{ focused: false }])
  const group = [...empty.fake.groups.values()].find((g) => g.title === 'Kothar')!
  expect(group.windowId).not.toBe(1)
  expect(empty.fake.focused).toEqual([])
})

describe('a Kothar group already in Chrome that is not known to be its own (Chrome restarted and restored it)', () => {
  const agentOn = (fake: ReturnType<typeof fakeChrome>) => createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
  const groupOf = (fake: ReturnType<typeof fakeChrome>, tabId: number) => fake.tabs.get(tabId)!.groupId

  it("takes the next tab, and the tabs already in it stay the user's", async () => {
    const fake = fakeChrome()
    const before = agentOn(fake)
    const { tabId: old } = await before.call('create', { space: 'sales', url: 'https://old.example' })
    await before.call('attach', { space: 'sales', tabId: old })
    fake.reloaded({ restarted: true })
    const agent = agentOn(fake)
    const { tabId } = await agent.call('create', { space: 'sales', url: 'https://new.example' })
    expect([...fake.groups.values()]).toMatchObject([{ title: 'Kothar', color: 'blue', windowId: 1 }])
    expect(groupOf(fake, tabId)).toBe(groupOf(fake, old))
    expect(fake.tabs.get(tabId)!.active).toBe(false)
    // Another space's tab joins it too.
    const { tabId: web } = await agent.call('create', { space: 'web', url: 'https://web.example' })
    expect(fake.groups.size).toBe(1)

    // The old tab is no space's: not listed, driven, let go of or closed.
    expect(await agent.call('tabs', { space: 'sales' })).toMatchObject([{ tabId }])
    expect(await agent.call('tabs', { space: 'web' })).toMatchObject([{ tabId: web }])
    for (const method of ['attach', 'close', 'letGo', 'watch', 'events']) {
      await expect(agent.call(method, { space: 'sales', tabId: old })).rejects.toThrow("isn't one of this space's tabs")
    }
    expect(fake.attached.has(old)).toBe(false)
    expect(fake.tabs.get(old)).toMatchObject({ url: 'https://old.example' })

    // Nor after the extension reloads, which finds its own tabs again; nor is a tab the user opens from it.
    await agent.call('attach', { space: 'sales', tabId })
    fake.reloaded()
    const again = agentOn(fake)
    expect(await again.call('tabs', { space: 'sales' })).toMatchObject([{ tabId }])
    again.events.onTabCreated(fake.addTab({ url: 'https://link.example', openerTabId: old, groupId: groupOf(fake, old) }))
    expect(await again.call('tabs', { space: 'sales' })).toMatchObject([{ tabId }])
    await again.call('create', { space: 'sales', url: 'https://more.example' })
    expect(fake.groups.size).toBe(1)
    expect(fake.created).toEqual([])
    expect(fake.focused).toEqual([])
  })

  describe("whose tabs are exactly those written down before the restart", () => {
    // Its timers run when the test says.
    const timedAgent = (fake: ReturnType<typeof fakeChrome>, clock = { at: 0 }) => {
      const timers: (() => void)[] = []
      const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: (run: () => void) => timers.push(run), now: () => clock.at })
      const layout = () => JSON.stringify(fake.store.local!.layout)
      const written = async () => {
        const before = layout()
        for (const run of timers.splice(0)) run()
        await waitUntil(() => layout() !== before, { tries: 100, everyMs: 5 })
      }
      return { agent, written, timers, clock }
    }
    // Two spaces' tabs with one of the user's between them, then Chrome restarted.
    const before = async () => {
      const fake = fakeChrome()
      const { agent, written } = timedAgent(fake)
      const { tabId: a } = await agent.call('create', { space: 'sales', url: 'https://a.example/p?token=secret' })
      const users = fake.addTab({ url: 'https://mine.example', groupId: groupOf(fake, a) }).id
      const { tabId: b } = await agent.call('create', { space: 'web', url: 'https://a.example/p?token=other' })
      for (const [space, tabId] of [['sales', a], ['web', b]] as const) await agent.call('attach', { space, tabId })
      await written()
      return { fake, a, b, users, agent }
    }

    it("has its agents' tabs back, told by their old ids and without attaching; the user's in it stays theirs", async () => {
      const { fake, a, b, users } = await before()
      expect(JSON.stringify(fake.store.local)).not.toMatch(/secret|a\.example|mine\.example/)
      fake.reloaded({ restarted: true })
      fake.tabs.get(b)!.status = 'unloaded'
      const { agent } = timedAgent(fake)
      expect(await agent.call('tabs', { space: 'sales' })).toMatchObject([{ tabId: a, was: [`T${a}`], targetInfo: { targetId: `Tagain-${a}` } }])
      expect(await agent.call('tabs', { space: 'web' })).toMatchObject([{ tabId: b, was: [`T${b}`], unloaded: true }])
      expect(fake.attached.size).toBe(0)
      await expect(agent.call('close', { space: 'sales', tabId: users })).rejects.toThrow("isn't one of this space's tabs")
      await agent.call('close', { space: 'sales', tabId: a })
      expect([...fake.tabs.keys()]).toEqual([users, b])
      expect([fake.focused, fake.created]).toEqual([[], []])
    })

    it('has them back after Chrome quit window by window, and after it restarts twice', async () => {
      const { fake, a, b, users, agent } = await before()
      for (const id of [a, users, b]) agent.events.onTabRemoved(id, { isWindowClosing: true })
      agent.events.onGroupRemoved({ id: groupOf(fake, a) })
      await waitUntil(() => (fake.store.local!.kept as { group?: number }).group === undefined, { tries: 100, everyMs: 5 })
      fake.reloaded({ restarted: true })
      const next = timedAgent(fake)
      expect(await next.agent.call('tabs', { space: 'sales' })).toMatchObject([{ tabId: a, was: [`T${a}`] }])
      await next.written()
      fake.reloaded({ restarted: true })
      const { agent: last } = timedAgent(fake)
      expect(await last.call('tabs', { space: 'sales' })).toMatchObject([{ tabId: a, was: [`T${a}`, `Tagain-${a}`] }])
    })

    it('has none back when anything in it differs, or too long after', async () => {
      type Fake = Awaited<ReturnType<typeof before>>
      const changes: Record<string, (at: Fake) => void> = {
        'one went elsewhere': ({ fake, b }) => void (fake.tabs.get(b)!.url = 'https://a.example/other'),
        'one is gone': ({ fake, users }) => void fake.tabs.delete(users),
        'one was added': ({ fake, a }) => void fake.addTab({ url: 'https://a.example/p', groupId: groupOf(fake, a) }),
        'one was moved': ({ fake, a, users, b }) => [a, users, b].forEach((id, i) => (fake.tabs.get(id)!.index = 2 - ((i + 1) % 3))),
        'one was dragged out': ({ fake, a }) => void (fake.tabs.get(a)!.groupId = -1),
        'there is another just like it': ({ fake }) => {
          const ids = ['https://a.example/p', 'https://mine.example', 'https://a.example/p'].map((url) => fake.addTab({ url }).id)
          fake.addGroup({ title: 'Kothar' }, ids)
        },
      }
      for (const [what, change] of Object.entries(changes)) {
        const at = await before()
        at.fake.reloaded({ restarted: true })
        change(at)
        const { agent } = timedAgent(at.fake)
        for (const space of ['sales', 'web']) expect(await agent.call('tabs', { space }), what).toEqual([])
      }
      const { fake } = await before()
      fake.reloaded({ restarted: true })
      const tabs = [...fake.tabs.values()].map((t) => ({ ...t }))
      fake.tabs.clear()
      const { agent, clock } = timedAgent(fake)
      expect(await agent.call('tabs', { space: 'sales' })).toEqual([])
      for (const tab of tabs) fake.tabs.set(tab.id, tab)
      clock.at += 5 * 60_000 + 1
      expect(await agent.call('tabs', { space: 'sales' })).toEqual([])
    })

    it('waits for Chrome to bring the tabs back, and then tells Kothar', async () => {
      const { fake, a } = await before()
      fake.reloaded({ restarted: true })
      const tabs = [...fake.tabs.values()].map((t) => ({ ...t }))
      fake.tabs.clear()
      const { agent } = timedAgent(fake)
      expect(await agent.call('tabs', { space: 'sales' })).toEqual([])
      const { tabId } = await agent.call('create', { space: 'sales', url: 'https://new.example' })
      for (const tab of tabs) fake.tabs.set(tab.id, tab)
      expect((await agent.call('tabs', { space: 'sales' })).map((t: { tabId: number }) => t.tabId).sort()).toEqual([a, tabId].sort())
      expect(fake.groups.size).toBe(1)
    })
  })

  it('is never one in an incognito window, nor one with another title or colour', async () => {
    const fake = fakeChrome()
    fake.windows.unshift({ id: 8, type: 'normal', incognito: true })
    const theirs = [
      fake.addGroup({ title: 'Kothar', windowId: 8 }, [fake.addTab({ windowId: 8 }).id]),
      fake.addGroup({ title: 'Kothar', color: 'red' }, [fake.addTab().id]),
      fake.addGroup({ title: 'Kothar notes' }, [fake.addTab().id]),
    ]
    const { tabId } = await agentOn(fake).call('create', { space: 'sales', url: 'https://new.example' })
    expect(theirs).not.toContain(groupOf(fake, tabId))
    expect(fake.groups.get(groupOf(fake, tabId))).toMatchObject({ title: 'Kothar', color: 'blue', windowId: 1 })
  })

  it('of several, is the one in the window the user last used, and the others stay as they are', async () => {
    const fake = fakeChrome()
    fake.windows.unshift({ id: 5, type: 'normal', incognito: false })
    const [a, b] = [fake.addTab({ windowId: 1 }).id, fake.addTab({ windowId: 5 }).id]
    const far = fake.addGroup({ title: 'Kothar', windowId: 1 }, [a])
    const near = fake.addGroup({ title: 'Kothar', windowId: 5 }, [b])
    const { tabId } = await agentOn(fake).call('create', { space: 'sales', url: 'https://new.example' })
    expect(fake.tabs.get(tabId)).toMatchObject({ groupId: near, windowId: 5 })
    expect([...fake.groups.keys()]).toEqual([far, near])
    expect([fake.tabs.get(a), fake.tabs.get(b)]).toMatchObject([{ groupId: far, windowId: 1 }, { groupId: near, windowId: 5 }])
  })

  it('gone before the tab is in it, alone or with its window, leaves the tab in a new group', async () => {
    for (const windowToo of [false, true]) {
      const fake = fakeChrome()
      fake.windows.push({ id: 5, type: 'normal', incognito: false })
      const left = fake.addGroup({ title: 'Kothar', windowId: 5 }, [fake.addTab({ windowId: 5 }).id])
      const create = fake.chrome.tabs.create
      fake.chrome.tabs.create = async (p) => {
        fake.groups.delete(left)
        if (windowToo && p.windowId === 5) throw new Error('No window with id: 5.')
        return create(p)
      }
      const agent = agentOn(fake)
      const { tabId } = await agent.call('create', { space: 'sales', url: 'https://new.example' })
      expect([...fake.groups.values()]).toMatchObject([{ id: groupOf(fake, tabId), title: 'Kothar', color: 'blue', windowId: windowToo ? 1 : 5 }])
      expect(await agent.call('tabs', { space: 'sales' })).toMatchObject([{ tabId }])
      expect([...fake.tabs.values()].filter((t) => t.url === 'https://new.example')).toHaveLength(1)
      // The next tab joins the new one.
      await agent.call('create', { space: 'web', url: 'https://web.example' })
      expect(fake.groups.size).toBe(1)
    }
  })
})

it("trims Kothar's own reads of a page's tree in the extension, and passes anything else on as Chrome gave it", async () => {
  const { relay, fake } = await paired()
  const web = await cdpClient(relay, 'web')
  await web.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await web.send('Target.createTarget', { url: 'https://example.com' })
  const session = web.events.find((e) => e.method === 'Target.attachedToTarget')!.params.sessionId
  const tree = {
    nodes: [
      { nodeId: '1', ignored: false, role: { type: 'internalRole', value: 'RootWebArea' }, chromeRole: { type: 'internalRole', value: 144 }, name: { type: 'computedString', value: 'Shop', sources: [{ type: 'attribute', attribute: 'aria-label' }] }, properties: [], childIds: ['2'], backendDOMNodeId: 1 },
      { nodeId: '2', ignored: false, role: { type: 'role', value: 'StaticText' }, chromeRole: { type: 'internalRole', value: 158 }, name: { type: 'computedString', value: 'Hi', sources: [{ type: 'contents', value: { type: 'computedString', value: 'Hi' } }] }, properties: [], parentId: '1', childIds: ['-3'], backendDOMNodeId: 2 },
      { nodeId: '-3', ignored: false, role: { type: 'internalRole', value: 'InlineTextBox' }, chromeRole: { type: 'internalRole', value: 101 }, name: { type: 'computedString', value: 'Hi' }, properties: [], parentId: '2', childIds: [] },
    ],
  }
  fake.answers.set('Accessibility.getFullAXTree', tree)
  expect(await web.send('Accessibility.getFullAXTree', { kotharTrim: true }, session)).toEqual({
    nodes: [
      { nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Shop' }, childIds: ['2'], backendDOMNodeId: 1 },
      { nodeId: '2', role: { value: 'StaticText' }, name: { value: 'Hi', sources: [{ type: 'contents', value: true }] }, parentId: '1', backendDOMNodeId: 2 },
    ],
  })
  // Chrome isn't given Kothar's own parameter.
  expect(fake.given.get('Accessibility.getFullAXTree')).toEqual({})
  // Asked without it (an agent's browser_cdp), the tree is Chrome's.
  expect(await web.send('Accessibility.getFullAXTree', {}, session)).toEqual(tree)
})

it("agents can't reach tabs outside the Kothar group, nor another space's tabs in it", async () => {
  const { relay, fake, agent } = await paired()
  const userTab = fake.addTab({ url: 'https://bank.example' })
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  const web = await cdpClient(relay, 'web')
  await web.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  const salesSession = sales.events.find((e) => e.method === 'Target.attachedToTarget')!.params.sessionId
  const salesTab = Number(salesSession.replace('kothar-tab-', ''))

  // Web's client sees none of Sales' tabs and can't use Sales' session.
  expect(web.events).toEqual([])
  await expect(web.send('Runtime.evaluate', { expression: '1' }, salesSession)).rejects.toThrow(/No tab in this space/)
  await expect(sales.send('Runtime.evaluate', { expression: '1' }, `kothar-tab-${userTab.id}`)).rejects.toThrow(/No tab/)
  // And the extension itself refuses, whatever it's asked.
  await expect(agent.call('attach', { space: 'sales', tabId: userTab.id })).rejects.toThrow(/isn't one of this space's tabs/)
  await expect(agent.call('send', { space: 'web', tabId: salesTab, method: 'Runtime.evaluate' })).rejects.toThrow(/isn't one of this space's tabs/)
  await expect(agent.call('close', { space: 'sales', tabId: userTab.id })).rejects.toThrow(/isn't one of this space's tabs/)
  await expect(agent.call('send', { tabId: salesTab, method: 'Runtime.evaluate' })).rejects.toThrow(/No space/)
  await expect(agent.call('eval', { space: 'sales' })).rejects.toThrow(/Unknown command/)
  expect(fake.attached.has(userTab.id)).toBe(false)
  expect(fake.tabs.has(userTab.id)).toBe(true)
})

it('a tab dragged out of the group is lost to agents and detached', async () => {
  const { relay, fake, agent } = await paired()
  const cdp = await cdpClient(relay, 'sales')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await cdp.send('Target.createTarget', { url: 'https://example.com' })
  const { sessionId } = cdp.events.find((e) => e.method === 'Target.attachedToTarget')!.params
  const tabId = Number(sessionId.replace('kothar-tab-', ''))
  expect(fake.attached.has(tabId)).toBe(true)

  fake.tabs.get(tabId)!.groupId = -1
  agent.events.onTabUpdated(tabId, { groupId: -1 })
  await until(() => cdp.events.some((e) => e.method === 'Target.detachedFromTarget'))
  expect(fake.attached.has(tabId)).toBe(false)
  await expect(cdp.send('Runtime.evaluate', { expression: '1' }, sessionId)).rejects.toThrow(/No tab/)

  // Dragged back in, it stays the user's: no space opened it, so no agent gets it.
  const group = [...fake.groups.keys()][0]!
  fake.tabs.get(tabId)!.groupId = group
  agent.events.onTabUpdated(tabId, { groupId: group })
  await expect(agent.call('attach', { space: 'sales', tabId })).rejects.toThrow(/isn't one of this space's tabs/)
  expect(fake.attached.has(tabId)).toBe(false)
})

it("a tab the user drags into the Kothar group stays theirs, and a tab moving within it stays its space's", async () => {
  const { relay, fake, agent } = await paired()
  const cdp = await cdpClient(relay, 'sales')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await cdp.send('Target.createTarget', { url: 'https://example.com' })
  const group = [...fake.groups.keys()][0]!
  const mine = fake.addTab({ url: 'https://bank.example' })
  fake.tabs.get(mine.id)!.groupId = group
  agent.events.onTabUpdated(mine.id, { groupId: group })
  expect(await relay.tabs('sales')).toEqual([{ url: 'https://example.com', title: '', active: false }])
  await expect(agent.call('attach', { space: 'sales', tabId: mine.id })).rejects.toThrow(/isn't one of this space's tabs/)
  expect(fake.attached.has(mine.id)).toBe(false)
})

it("merges an older extension's group per space into the one Kothar group, each tab kept for its space, and touches nothing else", async () => {
  const { relay, fake, agent } = await paired()
  // What the older Kothar extension left: a group per space, and the user's own tabs and group beside them.
  const sales = [fake.addTab({ url: 'https://a.example' }), fake.addTab({ url: 'https://b.example' })]
  const web = [fake.addTab({ url: 'https://c.example', windowId: 2 })]
  const user = fake.addTab({ url: 'https://mail.example', active: true })
  const userGrouped = fake.addTab({ url: 'https://docs.example' })
  const salesGroup = fake.addGroup({ title: 'Kothar · Sales' }, sales.map((t) => t.id))
  const webGroup = fake.addGroup({ title: 'Kothar · Website', windowId: 2 }, web.map((t) => t.id))
  const userGroup = fake.addGroup({ title: 'Reading' }, [userGrouped.id])
  fake.store.session!.groups = { sales: salesGroup, web: webGroup }

  // The first call after the update reads what was saved and merges.
  expect((await relay.tabs('sales')).map((t) => t.url)).toEqual(['https://a.example', 'https://b.example'])
  expect((await relay.tabs('web')).map((t) => t.url)).toEqual(['https://c.example'])
  const kothar = fake.groups.get(salesGroup)!
  expect(kothar).toMatchObject({ title: 'Kothar', color: 'blue' })
  expect(fake.tabs.get(web[0]!.id)!.groupId).toBe(salesGroup)
  expect(fake.store.session!.groups).toBeUndefined()
  // Each tab still answers only to its space.
  await expect(agent.call('attach', { space: 'sales', tabId: web[0]!.id })).rejects.toThrow(/isn't one of this space's tabs/)
  expect(await agent.call('attach', { space: 'web', tabId: web[0]!.id })).toMatchObject({ targetInfo: { type: 'page' } })
  // The user's own tabs and group are as they were.
  expect(fake.tabs.get(user.id)).toMatchObject({ groupId: -1, active: true })
  expect(fake.tabs.get(userGrouped.id)!.groupId).toBe(userGroup)
  expect(fake.groups.get(userGroup)!.title).toBe('Reading')
  expect(fake.attached.has(user.id)).toBe(false)
  // A new tab for either space goes into the one group.
  const cdp = await cdpClient(relay, 'web')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await cdp.send('Target.createTarget', { url: 'https://d.example' })
  expect([...fake.tabs.values()].find((t) => t.url === 'https://d.example')!.groupId).toBe(salesGroup)
})

it("hands a tab back to the user when it can't join the one group", async () => {
  const { relay, fake } = await paired()
  const sales = fake.addTab({ url: 'https://a.example' })
  const web = fake.addTab({ url: 'https://c.example' })
  const salesGroup = fake.addGroup({ title: 'Kothar · Sales' }, [sales.id])
  const webGroup = fake.addGroup({ title: 'Kothar · Website' }, [web.id])
  fake.store.session!.groups = { sales: salesGroup, web: webGroup }
  const group = fake.chrome.tabs.group
  fake.chrome.tabs.group = async (p) => {
    if (p.tabIds.includes(web.id)) throw new Error('Tabs cannot be edited right now')
    return group(p)
  }
  expect(await relay.tabs('web')).toEqual([])
  expect(fake.tabs.get(web.id)!.groupId).toBe(-1)
  expect(fake.tabs.has(web.id)).toBe(true)
  expect((await relay.tabs('sales')).map((t) => t.url)).toEqual(['https://a.example'])
})

it('passes on only the events the tools use, unless a call asks for all of a tab\'s for a while', async () => {
  const { relay, agent } = await paired()
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  const session = sales.events[0]!.params.sessionId as string
  const tabId = Number(session.replace('kothar-tab-', ''))
  const seen = () => sales.events.map((e) => e.method).filter((m) => m !== 'Target.attachedToTarget')
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '1', dataLength: 9 })
  agent.events.onDebuggerEvent({ tabId }, 'Network.responseReceivedExtraInfo', { requestId: '1', headers: {} })
  agent.events.onDebuggerEvent({ tabId }, 'Network.requestWillBeSent', { requestId: '1', type: 'Fetch' })
  await until(() => seen().includes('Network.requestWillBeSent'))
  expect(seen()).toEqual(['Network.requestWillBeSent'])
  await sales.send('Kothar.allEvents', { on: true }, session)
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '2', dataLength: 9 })
  await until(() => seen().includes('Network.dataReceived'))
  await sales.send('Kothar.allEvents', { on: false }, session)
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '3', dataLength: 9 })
  agent.events.onDebuggerEvent({ tabId }, 'Page.loadEventFired', {})
  await until(() => seen().includes('Page.loadEventFired'))
  expect(seen()).toEqual(['Network.requestWillBeSent', 'Network.dataReceived', 'Page.loadEventFired'])
})

it("passes on a tab's console and response events only once asked to watch them, and never what isn't watchable", async () => {
  const { relay, agent } = await paired()
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  const session = sales.events[0]!.params.sessionId as string
  const tabId = Number(session.replace('kothar-tab-', ''))
  const seen = () => sales.events.map((e) => e.method).filter((m) => m !== 'Target.attachedToTarget')
  agent.events.onDebuggerEvent({ tabId }, 'Runtime.consoleAPICalled', { type: 'log', args: [] })
  agent.events.onDebuggerEvent({ tabId }, 'Network.responseReceived', { requestId: '1' })
  agent.events.onDebuggerEvent({ tabId }, 'Page.loadEventFired', {})
  await until(() => seen().includes('Page.loadEventFired'))
  expect(seen()).toEqual(['Page.loadEventFired'])
  await sales.send('Kothar.watchEvents', { methods: ['Runtime.consoleAPICalled', 'Network.responseReceived', 'Network.dataReceived'] }, session)
  agent.events.onDebuggerEvent({ tabId }, 'Network.dataReceived', { requestId: '2', dataLength: 9 })
  agent.events.onDebuggerEvent({ tabId }, 'Runtime.consoleAPICalled', { type: 'log', args: [] })
  agent.events.onDebuggerEvent({ tabId }, 'Network.responseReceived', { requestId: '2' })
  await until(() => seen().includes('Network.responseReceived'))
  expect(seen()).toEqual(['Page.loadEventFired', 'Runtime.consoleAPICalled', 'Network.responseReceived'])
})

it("a popup from an agent's tab is its space's, in the Kothar group, and Chrome's events reach that space's clients only", async () => {
  const { relay, fake, agent } = await paired()
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  const web = await cdpClient(relay, 'web')
  await web.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  const opener = Number(sales.events[0]!.params.sessionId.replace('kothar-tab-', ''))

  agent.events.onDebuggerEvent({ tabId: opener }, 'Page.loadEventFired', { timestamp: 1 })
  await until(() => sales.events.some((e) => e.method === 'Page.loadEventFired'))
  expect(sales.events.find((e) => e.method === 'Page.loadEventFired')!.sessionId).toBe(`kothar-tab-${opener}`)

  // Behind the user's own tab, which Chrome then names as its opener.
  const front = fake.addTab({ url: 'https://mail.example', active: true })
  const popup = fake.addTab({ url: 'https://example.com/popup', openerTabId: front.id, openedBy: opener, windowId: fake.tabs.get(opener)!.windowId, groupId: fake.tabs.get(opener)!.groupId })
  agent.events.onTabCreated(popup)
  await until(() => popup.groupId === fake.tabs.get(opener)!.groupId)
  agent.events.onTabUpdated(popup.id, { groupId: popup.groupId })
  await until(() => sales.events.filter((e) => e.method === 'Target.attachedToTarget').length === 2)
  expect(web.events).toEqual([])

  // A user's own tab opening a page is left alone.
  const mine = fake.addTab({ url: 'https://mine.example' })
  const theirs = fake.addTab({ url: 'https://other.example', openerTabId: mine.id })
  agent.events.onTabCreated(theirs)
  // real-time: absence check: the user's own tab is never grouped
  await new Promise((r) => setTimeout(r, 30))
  expect(theirs.groupId).toBe(-1)
})

it("a sign-in pop-up window from an agent's tab stays its space's outside the group, until it closes", async () => {
  const { relay, fake, agent } = await paired()
  const sales = await cdpClient(relay, 'sales')
  await sales.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await sales.send('Target.createTarget', { url: 'https://example.com' })
  const opener = Number(sales.events[0]!.params.sessionId.replace('kothar-tab-', ''))

  // The page opens "Sign in with Google" in a pop-up window, whose tab Chrome won't group.
  fake.windows.push({ id: 9, type: 'popup', incognito: false })
  const popup = fake.addTab({ url: 'https://accounts.example/signin', openerTabId: opener, windowId: 9, active: true })
  agent.events.onTabCreated(popup)
  // The agent gets it all the same: attached, and acted on like any of its tabs.
  await until(() => sales.events.filter((e) => e.method === 'Target.attachedToTarget').length === 2)
  expect(popup.groupId).toBe(-1)
  const session = `kothar-tab-${popup.id}`
  expect(sales.events.at(-1)!.params.sessionId).toBe(session)
  await sales.send('Runtime.evaluate', { expression: 'location.href' }, session)
  expect(fake.sent.at(-1)).toMatchObject({ tabId: popup.id, method: 'Runtime.evaluate' })
  // And a hand-off's tab list says where the sign-in went.
  expect(await relay.tabs('sales')).toEqual([
    { url: 'https://example.com', title: '', active: false },
    { url: 'https://accounts.example/signin', title: '', active: true, popup: true },
  ])
  // The sign-in is done and the window closes: the agent loses it.
  fake.tabs.delete(popup.id)
  agent.events.onTabRemoved(popup.id)
  await until(() => sales.events.some((e) => e.method === 'Target.detachedFromTarget'))
  expect(await relay.tabs('sales')).toHaveLength(1)

  // A pop-up from the user's own tab is still left alone.
  const mine = fake.addTab({ url: 'https://mine.example' })
  const theirs = fake.addTab({ url: 'https://other.example/signin', openerTabId: mine.id, windowId: 9 })
  agent.events.onTabCreated(theirs)
  // real-time: absence check: the user's own pop-up is never taken
  await new Promise((r) => setTimeout(r, 30))
  expect(await relay.tabs('sales')).toHaveLength(1)
})

it("Kothar's own CDP client drives a space's tabs through the relay as it does its own Chrome", async () => {
  const { relay, fake } = await paired()
  const client = await CdpClient.connect(relay.cdpUrl('sales'))
  cleanups.push(() => client.close())
  const pages = new Pages(client)
  await pages.start()
  expect(pages.list()).toEqual([])
  const tab = await pages.create('https://example.com/')
  expect(pages.list()).toHaveLength(1)
  const tabId = [...fake.tabs.values()].find((t) => t.url === 'https://example.com/')!.id
  expect(tab.targetId).toBe(`T${tabId}`)
  const { result } = await client.send<{ result: { value: string } }>('Runtime.evaluate', { expression: 'location.href' }, tab.sessionId)
  expect(result.value).toBe('https://example.com/')
  await expect(client.send('Storage.getCookies')).rejects.toThrow("isn't allowed in your own Chrome")
})

it("refuses what no agent may send, on a tab or none, before it reaches Chrome", async () => {
  const { relay, fake } = await paired()
  const cdp = await cdpClient(relay, 'sales')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await cdp.send('Target.createTarget', { url: 'https://example.com' })
  const { sessionId } = cdp.events[0]!.params
  const before = fake.sent.length
  for (const method of REFUSED_ON_TAB) await expect(cdp.send(method, {}, sessionId), method).rejects.toThrow(/isn't allowed/)
  // On no tab, nothing but what the relay answers itself: another chat's tab would be as good as any.
  for (const method of [...REFUSED_CALLS.filter((m) => !ENDPOINT_ANSWERS.has(m)), 'Runtime.evaluate']) await expect(cdp.send(method), method).rejects.toThrow(/isn't allowed/)
  expect(fake.sent.slice(before)).toEqual([])
  expect(await cdp.send('Browser.getVersion')).toMatchObject({ product: 'Chrome/Kothar-Extension' })
})

it('focus brings the space’s group to the front, and says so when there is none', async () => {
  const { relay, fake } = await paired()
  fake.addTab({ url: 'https://mail.example', active: true })
  expect(await relay.focus('sales')).toBe(false)
  const cdp = await cdpClient(relay, 'sales')
  await cdp.send('Target.setAutoAttach', { autoAttach: true, flatten: true })
  await cdp.send('Target.createTarget', { url: 'https://example.com' })
  expect(await relay.focus('sales')).toBe(true)
  const group = [...fake.groups.values()][0]!
  expect(fake.focused).toEqual([group.windowId])
  expect(group.collapsed).toBe(false)
  expect(await relay.tabs('sales')).toEqual([{ url: 'https://example.com', title: '', active: true }])

  // Given a tab, that one comes to the front, not just the group's first.
  const { targetId } = await cdp.send('Target.createTarget', { url: 'https://example.org' })
  const second = [...fake.tabs.values()].find((t) => t.url === 'https://example.org')!
  expect(second.active).toBe(false)
  expect(await relay.focus('sales', targetId)).toBe(true)
  expect(second.active).toBe(true)
})

it('when the extension disconnects, agents’ connections close and their next call says why', async () => {
  const { relay, agent } = await paired()
  const cdp = await cdpClient(relay, 'sales')
  await agent.unpair()
  await until(() => !relay.connected && cdp.closed())
  const answer = await fetch(`${relay.cdpUrl('sales')}/json/version/`)
  expect(answer.status).toBe(503)
  // Paired before, so Chrome is taken to be closed: it reconnects on its own.
  expect(relay.state).toBe('closed')
  expect(await answer.text()).toBe(notConnected('closed'))
  await expect(relay.focus('sales')).rejects.toThrow(notConnected('closed'))
})

it("the agents' endpoint refuses a wrong token and requests from web pages", async () => {
  const { relay } = await paired()
  const url = relay.cdpUrl('sales')
  expect((await fetch(url.replace(/\/[^/]+\/sales$/, '/wrong/sales') + '/json/version')).status).toBe(404)
  expect((await fetch(`${url}/json/version`, { headers: { origin: 'https://evil.example' } })).status).toBe(403)
  expect((await fetch(`${url}/json/version`)).status).toBe(200)
})

it('refuses an address it can’t read and closes a socket that breaks the protocol, and goes on serving', async () => {
  const { relay } = await paired()
  const { port, pathname } = new URL(relay.cdpUrl('sales'))
  for (const path of ['//', '/%']) expect(await statusesOf(Number(port), path), path).toEqual([400, 400])
  await sendBrokenFrame(Number(port), '/extension?token=wrong', { origin: ORIGIN })
  await sendBrokenFrame(Number(port), `${pathname}/cdp`)
  expect((await fetch(`${relay.cdpUrl('sales')}/json/version`)).status).toBe(200)
})

it('remembers that an extension paired, so callers can wait for it to reconnect, until a new code is made', async () => {
  const { relay, agent, dir } = await setup()
  expect(relay.paired).toBe(false)
  expect(await relay.connection(20)).toBe(false)
  const waited = relay.connection(3000)
  await agent.pair(relay.code)
  expect(await waited).toBe(true)
  expect(relay.paired).toBe(true)
  expect(JSON.parse(readFileSync(join(dir, 'relay.json'), 'utf8')).paired).toBe(true)
  await relay.close()
  const again = await startRelay({ stateFile: join(dir, 'relay.json'), port: 0 })
  cleanups.push(() => again.close())
  expect(again.paired).toBe(true)
  again.repair()
  expect(again.paired).toBe(false)
})

it('answers a call with an empty session id as one with none, as straight to Chrome does', async () => {
  const { relay } = await paired()
  const { webSocketDebuggerUrl } = await (await fetch(`${relay.cdpUrl('sales')}/json/version`)).json()
  const ws = new WebSocket(webSocketDebuggerUrl)
  cleanups.push(() => ws.close())
  await once(ws, 'open')
  ws.send(JSON.stringify({ id: 1, method: 'Target.setDiscoverTargets', sessionId: '' }))
  expect(String((await once(ws, 'message'))[0])).toBe('{"id":1,"result":{}}')
})
