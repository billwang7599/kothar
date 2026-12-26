// When Kothar lets go of a tab nobody is using, when it doesn't, and that a tab taken up again is as it was: on a fake
// DevTools client and clock, then through the relay and the Kothar Chrome extension on a fake Chrome.
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChatDetail, ExtensionHost, ExtensionTool } from '@kothar/extension-api'
import { until } from '@kothar/core/test-wait'
import { createCdpLeft } from './cdp-leaves.ts'
import { createAgent } from './chrome-extension/agent.js'
import { type CdpClient, Pages } from './client.ts'
import { canLetGo, createBrowserExtension } from './index.ts'
import { createLetGo, LET_GO_MS } from './let-go.ts'
import { ConsoleLog, NetworkLog } from './logs.ts'
import { AWAY_SCRIPT, BINDING, createQuiet, QUIET_SCRIPT } from './quiet.ts'
import { extensionId, LET_GO, TAKE_UP } from './relay.ts'
import { type Tab, tabOf } from './tab-connections.ts'
import { fakeChrome, socketWith } from './test-chrome.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})

describe('on a fake client and clock', () => {
  beforeEach(() => void vi.useFakeTimers())
  afterEach(() => void vi.useRealTimers())

  // Tabs A and B, each on a page of the web, with the tools' own Pages and quiet set-up. frames: the documents a session
  // shows, by loader; a tab's cross-site frame F is a session of its own, new each time the tab is attached to.
  const setup = async () => {
    const listeners = new Map<string, Set<(params: any, session?: string) => void>>()
    const closers = new Set<() => void>()
    const calls: string[] = []
    const holds = new Map<string, Promise<void>>()
    const loaders: Record<string, string> = { A: 'L1', B: 'L1', F: 'LF' }
    let frameOf: string | undefined
    let attach = 0
    const emit = (method: string, params: object, session?: string) => {
      for (const listener of [...(listeners.get(method) ?? [])]) listener(params, session)
    }
    const client = {
      closed: false,
      on: (method: string, listener: any) => {
        listeners.set(method, (listeners.get(method) ?? new Set()).add(listener))
        return () => void listeners.get(method)!.delete(listener)
      },
      onClose: (closer: () => void) => (closers.add(closer), () => void closers.delete(closer)),
      send: async (method: string, _params: object = {}, session?: string) => {
        calls.push(`${method} ${session ?? ''}`.trim())
        await holds.get(method)
        if (method === 'Page.getFrameTree') {
          const id = session!.startsWith('F') ? 'F' : session!.slice(2)
          return { frameTree: { frame: { id, loaderId: loaders[id], url: `https://${id.toLowerCase()}.test/${loaders[id]}` } } }
        }
        if (method === 'Target.setAutoAttach' && session && session === frameOf) emit('Target.attachedToTarget', { sessionId: `F${++attach}`, targetInfo: { targetId: 'F', type: 'iframe' } }, session)
        return method === 'Runtime.evaluate' ? { result: { value: 7 } } : {}
      },
    } as unknown as CdpClient
    const quiet = createQuiet({ client, folder: () => undefined, allowDownloads: () => true, intercept: true })
    const pages = new Pages(client, (page) => quiet.prepare(page.sessionId))
    const tabs = new Map<string, Tab>()
    await pages.start()
    const letGo = createLetGo({ client, pages, quiet, tabs })
    const open = (id: string, url = `https://${id.toLowerCase()}.test/`, more = {}) => {
      emit('Target.attachedToTarget', { sessionId: `S-${id}`, targetInfo: { targetId: id, type: 'page', url, ...more } })
      return pages.get(id)!
    }
    const count = (call: string) => calls.filter((c) => c === call).length
    const goes = (id: string) => count(`${LET_GO} S-${id}`)
    const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms)
    const close = () => {
      ;(client as { closed: boolean }).closed = true
      for (const closer of closers) closer()
    }
    return { client, quiet, pages, tabs, letGo, open, emit, calls, count, goes, pass, close, holds, loaders, withFrame: (session: string) => void (frameOf = session) }
  }

  it('lets go of a tab a while after its last call, each tab by itself, and has no timer then', async () => {
    const t = await setup()
    const [a, b] = [t.open('A'), t.open('B')]
    await t.letGo.use('one', a)
    await t.letGo.use('two', b)
    // However long the calls take.
    await t.pass(10 * LET_GO_MS)
    expect([t.goes('A'), t.goes('B')]).toEqual([0, 0])
    expect(vi.getTimerCount()).toBe(0)
    t.letGo.done('one')
    await t.pass(LET_GO_MS - 1)
    expect(t.goes('A')).toBe(0)
    await t.pass(1)
    expect([t.goes('A'), t.goes('B')]).toEqual([1, 0])
    expect(a.away).toBe(true)
    t.letGo.done('two')
    await t.pass(LET_GO_MS)
    expect(t.goes('B')).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
    await t.pass(10 * LET_GO_MS)
    expect([t.goes('A'), t.goes('B')]).toEqual([1, 1])
  })

  it('a call before then starts the wait over, and costs nothing more', async () => {
    const t = await setup()
    const a = t.open('A')
    await t.letGo.use('one', a)
    t.letGo.done('one')
    await t.pass(LET_GO_MS - 1)
    const before = t.calls.length
    await t.letGo.use('one', a)
    expect(t.calls.length).toBe(before)
    t.letGo.done('one')
    await t.pass(LET_GO_MS - 1)
    expect(t.goes('A')).toBe(0)
    await t.pass(1)
    expect(t.goes('A')).toBe(1)
  })

  it('lets go of a tab no agent has used (one a page opened)', async () => {
    const t = await setup()
    t.open('A')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
  })

  it('two calls at once after take it up once, both set up', async () => {
    const t = await setup()
    const a = t.open('A')
    await t.letGo.use('one', a)
    t.letGo.done('one')
    await t.pass(LET_GO_MS)
    const enabled = t.count('Page.enable S-A')
    await Promise.all([t.letGo.use('one', a), t.letGo.use('two', a)])
    expect(t.count(`${TAKE_UP} S-A`)).toBe(1)
    expect(t.count('Page.enable S-A')).toBe(enabled + 1)
    expect(a.away).toBe(false)
    // The one still going keeps it.
    t.letGo.done('one')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
  })

  it('a call that comes as it looks the tab over keeps it; one as it lets go waits, then takes it up', async () => {
    const t = await setup()
    const a = t.open('A')
    const hold = (method: string) => {
      let release!: () => void
      t.holds.set(method, new Promise((resolve) => (release = resolve)))
      return () => (t.holds.delete(method), release())
    }
    await t.letGo.use('one', a)
    t.letGo.done('one')
    const looked = hold('Page.getFrameTree')
    await t.pass(LET_GO_MS)
    const kept = t.letGo.use('one', a)
    looked()
    await kept
    expect([t.goes('A'), t.count(`${TAKE_UP} S-A`)]).toEqual([0, 0])
    t.letGo.done('one')
    const gone = hold(LET_GO)
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
    const back = t.letGo.use('one', a)
    await t.pass(0)
    expect(t.count(`${TAKE_UP} S-A`)).toBe(0)
    gone()
    await back
    expect(t.calls.indexOf(`${TAKE_UP} S-A`)).toBeGreaterThan(t.calls.indexOf(`${LET_GO} S-A`))
    expect(a.away).toBe(false)
  })

  it('keeps a tab with an open dialog, until a while after it closes', async () => {
    const t = await setup()
    t.open('A')
    t.emit('Page.javascriptDialogOpening', { type: 'confirm', message: 'Sure?' }, 'S-A')
    await t.pass(5 * LET_GO_MS)
    expect(t.goes('A')).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
    t.emit('Page.javascriptDialogClosed', {}, 'S-A')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
  })

  it('keeps a tab while its next page, or a download, is on its way', async () => {
    const t = await setup()
    const a = t.open('A')
    t.emit('Network.requestWillBeSent', { requestId: '1', type: 'Document', frameId: 'A' }, 'S-A')
    await t.pass(3 * LET_GO_MS)
    expect(t.goes('A')).toBe(0)
    let saved!: () => void
    const saving = vi.spyOn(t.quiet, 'saving').mockReturnValue(new Promise<void>((resolve) => (saved = resolve)))
    t.emit('Network.loadingFailed', { requestId: '1' }, 'S-A')
    expect(a.arriving).toBeUndefined()
    await t.pass(3 * LET_GO_MS)
    expect(t.goes('A')).toBe(0)
    saving.mockReturnValue(undefined)
    saved()
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
  })

  it('keeps a tab on a page of this computer, which only stays held to its files while attached', async () => {
    const t = await setup()
    t.open('A', 'file:///work/a.html')
    await t.pass(3 * LET_GO_MS)
    expect(t.goes('A')).toBe(0)
    t.emit('Page.frameNavigated', { frame: { id: 'A', loaderId: 'L2', url: 'https://a.test/' } }, 'S-A')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
  })

  it("keeps a tab an agent's raw calls set something on until it's undone, and one it has ids or requests from for its turn", async () => {
    const t = await setup()
    const a = t.open('A')
    const cdp = async (method: string, params: Record<string, unknown> = {}, answer = '{}') => {
      await t.letGo.use('one', a)
      t.letGo.sent('one', a, method, params, answer, false, false)
      t.letGo.done('one')
      await t.pass(LET_GO_MS)
    }
    await cdp('Emulation.setDeviceMetricsOverride', { width: 390 })
    t.letGo.turnEnded('one')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(0)
    await cdp('Emulation.clearDeviceMetricsOverride')
    expect(t.goes('A')).toBe(1)
    await cdp('DOM.getDocument', {}, '{"root":{"nodeId":1}}')
    expect(t.goes('A')).toBe(1)
    t.letGo.turnEnded('one')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(2)
    await t.letGo.use('one', a)
    t.letGo.keepForTurn('one', a)
    t.letGo.done('one')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(2)
    t.letGo.turnEnded('one')
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(3)
    // A domain it turned on is on again after.
    await cdp('CSS.enable')
    expect(t.goes('A')).toBe(4)
    await t.letGo.use('one', a)
    expect(t.calls.slice(t.calls.lastIndexOf(`${TAKE_UP} S-A`))).toContain('CSS.enable S-A')
  })

  it('refs go on in the same document, a cross-site frame by its new session, and go with a document that went', async () => {
    const t = await setup()
    t.withFrame('S-A')
    const a = t.open('A')
    const { refs } = tabOf({ tabs: t.tabs }, a)
    const pause = async (meanwhile = {}) => {
      t.letGo.done('one')
      await t.pass(LET_GO_MS)
      expect(a.away).toBe(true)
      Object.assign(t.loaders, meanwhile)
      await t.letGo.use('one', a)
    }
    await t.letGo.use('one', a)
    const top = refs.of({ session: 'S-A', backendNodeId: 5 })
    const inFrame = refs.of({ session: 'F1', backendNodeId: 5 })
    await pause()
    expect(refs.get(top)).toEqual({ session: 'S-A', backendNodeId: 5 })
    expect(refs.get(inFrame)).toEqual({ session: 'F2', backendNodeId: 5 })
    // The same element, read again, is still the same ref.
    expect(refs.of({ session: 'F2', backendNodeId: 5 })).toBe(inFrame)
    await pause({ F: 'LF2' })
    expect(refs.get(top)).toBeDefined()
    expect(refs.get(inFrame)).toBeUndefined()
    await pause({ A: 'L2' })
    expect(refs.get(top)).toBeUndefined()
    expect(a.url).toBe('https://a.test/L2')
  })

  it('a page that no longer answers says so, and is let go of again', async () => {
    const t = await setup()
    const a = t.open('A')
    await t.pass(LET_GO_MS)
    const send = vi.spyOn(t.client, 'send').mockImplementation(async (method: string) => {
      if (method === 'Page.enable') throw new Error("Chrome didn't answer send in time")
      return {} as never
    })
    await expect(t.letGo.use('one', a)).rejects.toThrow(/a dialog may be open/)
    expect(send.mock.calls.some(([method]) => method === LET_GO)).toBe(true)
    expect(a.away).toBe(true)
    send.mockRestore()
    await t.letGo.use('one', a)
    expect(a.away).toBe(false)
  })

  it('a call as one that failed to take it up lets go again waits for that, then takes it up', async () => {
    const t = await setup()
    const a = t.open('A')
    await t.pass(LET_GO_MS)
    let gone!: () => void
    t.holds.set(LET_GO, new Promise((resolve) => (gone = resolve)))
    vi.spyOn(t.pages, 'prepare').mockRejectedValueOnce(new Error('No'))
    const failed = expect(t.letGo.use('one', a)).rejects.toThrow('No')
    await t.pass(0)
    expect(t.goes('A')).toBe(2)
    const next = t.letGo.use('two', a).catch(() => t.letGo.use('two', a))
    await t.pass(0)
    expect(t.count(`${TAKE_UP} S-A`)).toBe(1)
    gone()
    await Promise.all([failed, next])
    expect(t.count(`${TAKE_UP} S-A`)).toBe(2)
    expect(a.away).toBe(false)
  })

  it('a tab too busy to be let go of is tried again after a while', async () => {
    const t = await setup()
    const a = t.open('A')
    await t.letGo.use('one', a)
    t.letGo.done('one')
    const busy = vi.spyOn(t.client, 'send').mockRejectedValue(new Error('Page.getFrameTree timed out after 30s'))
    await t.pass(LET_GO_MS)
    expect(a.away).toBeFalsy()
    busy.mockRestore()
    await t.pass(LET_GO_MS)
    expect(t.goes('A')).toBe(1)
    expect(a.away).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('has no timer left for a tab that went, or once the connection closed', async () => {
    const t = await setup()
    t.open('A')
    t.open('B')
    expect(vi.getTimerCount()).toBe(2)
    t.emit('Target.detachedFromTarget', { sessionId: 'S-A' })
    expect(vi.getTimerCount()).toBe(1)
    t.close()
    expect(vi.getTimerCount()).toBe(0)
    await t.pass(LET_GO_MS)
    expect(t.goes('B')).toBe(0)
  })
})

describe('what raw DevTools calls leave in a tab', () => {
  const after = (...calls: [method: string, params?: Record<string, unknown>][]) => {
    const left = createCdpLeft()
    for (const [method, params = {}] of calls) left.sent(method, params, '{}', false)
    return left
  }
  it.each([
    ['Runtime.evaluate'], ['Page.captureScreenshot'], ['Page.navigate'], ['Input.dispatchKeyEvent'], ['DOM.setAttributeValue'], ['Network.getResponseBody'], ['Accessibility.getFullAXTree'], ['Page.handleJavaScriptDialog'],
  ])('%s: nothing', (method) => expect(after([method, { a: 1 }]).set).toBe(false))
  it.each([
    ['Emulation.setUserAgentOverride'], ['Page.addScriptToEvaluateOnNewDocument'], ['Fetch.enable'], ['Network.emulateNetworkConditions'], ['Overlay.highlightNode'], ['Page.startScreencast'], ['Some.newThing'],
  ])('%s: a setting', (method) => expect(after([method, { a: 1 }]).set).toBe(true))
  it.each([
    [['Emulation.setEmulatedMedia', { media: 'print' }], ['Emulation.setEmulatedMedia', { media: '' }]],
    [['Page.addScriptToEvaluateOnNewDocument', { source: '1' }], ['Page.removeScriptToEvaluateOnNewDocument', { identifier: '1' }]],
    [['Page.startScreencast', { a: 1 }], ['Page.stopScreencast']],
    [['Overlay.highlightNode', { a: 1 }], ['Overlay.hideHighlight']],
    [['Fetch.enable'], ['Fetch.disable']],
  ] as [string, Record<string, unknown>?][][])('%j is undone by %j', (on, off) => {
    expect(after(on!).set).toBe(true)
    expect(after(on!, off!).set).toBe(false)
  })
  it('knows an id that ends with the attachment, and the domains to turn on again', () => {
    const left = after(['DOM.enable'], ['CSS.enable'], ['Log.enable'], ['Log.disable'])
    expect(left.set).toBe(false)
    expect(left.enabled.map(([method]) => method)).toEqual(['DOM.enable', 'CSS.enable'])
    const holds = (answer: unknown) => left.sent('Runtime.evaluate', {}, JSON.stringify(answer), false)
    expect(holds({ result: { objectId: '1.2' } })).toBe(true)
    expect(holds({ nodeIds: [4] })).toBe(true)
    expect(holds({ node: { nodeId: 0, backendNodeId: 9 } })).toBe(false)
    expect(holds({ result: { value: 2 } })).toBe(false)
    // One in a frame can't be turned on again: the frame's session is another then.
    left.sent('DOM.enable', {}, '{}', true)
    expect(left.set).toBe(true)
  })
})

describe('what the tab said and asked for meanwhile', () => {
  const said = (text: string, timestamp: number) => ({ type: 'log', args: [{ type: 'string', value: text }], timestamp })
  const base = 'https://a.test/'

  it("the console keeps what it had, and adds only what's new of all Chrome hands over again, in order", () => {
    const log = new ConsoleLog()
    log.api(said('one', 1), base)
    log.api(said('two', 2), base)
    log.api(said('two again', 2), base)
    log.entry({ entry: { level: 'error', text: 'blocked', timestamp: 3 } }, base)
    log.catchUp()
    for (const [text, at] of [['one', 1], ['two', 2], ['two again', 2], ['two, a third time', 2], ['five', 5]] as const) log.api(said(text, at), base)
    log.entry({ entry: { level: 'error', text: 'blocked', timestamp: 3 } }, base)
    log.entry({ entry: { level: 'error', text: 'four', timestamp: 4 } }, base)
    log.caughtUp()
    expect(log.entries.map((e) => e.text)).toEqual(['one', 'two', 'two again', 'two, a third time', 'blocked', 'four', 'five'])
    log.api(said('six', 6), base)
    expect(log.entries).toHaveLength(8)
  })

  it('requests from meanwhile are listed as such; one that was going ends', () => {
    const log = new NetworkLog()
    log.sent({ requestId: '1', type: 'Fetch', request: { url: `${base}slow` } })
    log.missed([{ url: `${base}slow`, type: 'fetch', status: 200, ms: 900, size: 10 }, { url: `${base}new`, type: 'fetch', status: 404, ms: 5, size: 0 }])
    expect(log.gap).toBe(true)
    expect(log.requests).toHaveLength(2)
    expect(log.requests[0]).toMatchObject({ done: true, status: 200, ms: 900, bodyGone: true })
    expect(log.requests[1]).toMatchObject({ missed: true, status: 404 })
    log.newDocument('L2')
    expect(log.gap).toBe(false)
  })

  it("the page's own script leaves downloads to Chrome while Kothar is away, and tells what it turned down once it's back", () => {
    const told: string[] = []
    const clicks: ((event: object) => void)[] = []
    class Notification {
      static permission = 'default'
      static requestPermission: () => Promise<string>
    }
    const window: Record<string, any> = { addEventListener() {}, removeEventListener() {}, Notification, [BINDING]: (message: string) => void told.push(JSON.parse(message).t) }
    const page = {
      window, Notification, navigator: {}, setTimeout: () => 0, DOMException: class {}, Uint8Array,
      document: { addEventListener: (_type: string, listener: (event: object) => void) => void clicks.push(listener) },
      HTMLAnchorElement: class { click() {} }, EventTarget: class { dispatchEvent() {} },
      fetch: () => new Promise(() => {}),
    }
    const run = (script: string) => runInNewContext(script, page)
    const link = { href: 'https://a.test/file.zip', hasAttribute: () => true, getAttribute: () => 'file.zip' }
    const click = () => {
      let taken = false
      clicks[0]!({ target: { closest: () => link }, defaultPrevented: false, preventDefault: () => (taken = true) })
      return taken
    }
    run(QUIET_SCRIPT)
    expect(click()).toBe(true)
    run(AWAY_SCRIPT)
    expect(click()).toBe(false)
    void Notification.requestPermission()
    expect(told).toEqual(['file'])
    run(QUIET_SCRIPT)
    expect(told).toEqual(['file', 'denied'])
    expect(click()).toBe(true)
  })
})

it('only a Chrome extension that keeps the tab it lets go of is asked to', () => {
  expect(['1.6.4', undefined, '1.6.5', '1.10', '2.0'].map(canLetGo)).toEqual([false, false, true, true, true])
})

describe('through the relay and the Kothar Chrome extension', () => {
  const ORIGIN = `chrome-extension://${extensionId()}`
  const button = (id: string, name: string) => ({ nodeId: id, parentId: '1', role: { value: 'button' }, name: { value: name }, properties: [{ name: 'focusable', value: { value: true } }], childIds: [], backendDOMNodeId: Number(id) })

  async function setup({ version, letGoMs = 30 }: { version?: string; letGoMs?: number } = {}) {
    const storage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-let-go-')))
    dirs.push(storage)
    const fake = fakeChrome({ ...(version && { version }) })
    fake.answers.set('Page.getFrameTree', { frameTree: { frame: { id: 'F', loaderId: 'L1' } } })
    fake.answers.set('Accessibility.getFullAXTree', { nodes: [{ nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Shop' }, properties: [], childIds: ['5'], backendDOMNodeId: 1 }, button('5', 'Go')] })
    fake.answers.set('DOM.getContentQuads', { quads: [[0, 0, 10, 0, 10, 10, 0, 10]] })
    fake.answers.set('DOM.resolveNode', { object: { objectId: 'o' } })
    fake.answers.set('Runtime.callFunctionOn', { result: { value: null } })
    const detached: number[] = []
    const detach = fake.chrome.debugger.detach
    fake.chrome.debugger.detach = async (at) => {
      if (fake.attached.has(at.tabId)) detached.push(at.tabId)
      await detach(at)
    }
    const agent = createAgent({ chrome: fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
    cleanups.push(() => agent.unpair())
    const { extension } = createBrowserExtension({ settleMs: 5, letGoMs, reconnectMs: 50, route: 'extension', relay: { port: 0, origin: ORIGIN } })
    const chat = { id: 'sales', name: 'sales' } as unknown as ChatDetail
    const host = { notify() {}, wait() {}, endWait() {}, chat: () => chat, space: () => ({ id: 'sales', name: 'Sales', folders: [], checkouts: [] }), storage: { dir: storage } } as unknown as ExtensionHost
    const context = { values: {}, host }
    await extension.onStart!(context)
    cleanups.push(() => extension.onStop!(context))
    const view = () => JSON.stringify(extension.settingsView!.render(context))
    await agent.pair(/KOTHAR:\d+:[\w-]+/.exec(view())![0])
    await until(() => view().includes('"Connected"'))
    const run = async (name: string, input: Record<string, unknown> = {}) =>
      String(await (extension.tools!.find((t) => t.name === name) as ExtensionTool).run(input, { caller: chat, ...context } as never))
    await run('browser_open', { url: 'https://shop.test' })
    const [tab] = [...fake.tabs.values()]
    return { fake, agent, run, tab: tab!, detached, away: () => until(() => fake.attached.size === 0) }
  }

  it("lets go of the tab, still its chat's and in the group, and the next call takes it up with the refs it had", async () => {
    const t = await setup()
    const ref = /button "Go" \[(e\d+)\]/.exec(await t.run('browser_snapshot'))![1]
    await t.away()
    expect(t.tab.groupId).not.toBe(-1)
    // Listing tabs asks Chrome, not the page.
    t.tab.title = 'Shop, later'
    expect(await t.run('browser_tabs', { action: 'list' })).toContain('(yours) Shop, later')
    expect(t.fake.attached.size).toBe(0)
    t.fake.sent.length = 0
    await t.run('browser_act', { action: 'click', ref })
    expect(t.fake.sent.some((c) => c.method === 'Input.dispatchMouseEvent')).toBe(true)
    expect(t.fake.tabs.size).toBe(1)
    expect(t.fake.focused).toEqual([])
    await t.away()
  })

  it("a page that went elsewhere meanwhile: the agent hears its refs are old, not that the tab is gone", async () => {
    const t = await setup()
    const ref = /button "Go" \[(e\d+)\]/.exec(await t.run('browser_snapshot'))![1]
    await t.away()
    t.fake.answers.set('Page.getFrameTree', { frameTree: { frame: { id: 'F', loaderId: 'L2', url: 'https://shop.test/two' } } })
    await expect(t.run('browser_act', { action: 'click', ref })).rejects.toThrow(/take a browser_snapshot/)
    expect(t.fake.tabs.size).toBe(1)
  })

  it('a tab closed, or dragged out, while away is gone: the next call opens another', async () => {
    const t = await setup()
    await t.away()
    t.fake.tabs.delete(t.tab.id)
    t.agent.events.onTabRemoved(t.tab.id)
    await until(async () => (await t.run('browser_tabs', { action: 'list' })) === '(no tabs)')
    await t.run('browser_open', { url: 'https://shop.test' })
    const [second] = [...t.fake.tabs.values()]
    await t.away()
    second!.groupId = -1
    t.agent.events.onTabUpdated(second!.id, { groupId: -1 })
    await until(async () => (await t.run('browser_tabs', { action: 'list' })) === '(no tabs)')
    await t.run('browser_open', { url: 'https://shop.test' })
    expect(t.fake.tabs.size).toBe(2)
  })

  it("Cancel on Chrome's bar still takes the tab from the agent", async () => {
    const t = await setup({ letGoMs: 60_000 })
    t.fake.attached.delete(t.tab.id)
    t.agent.events.onDebuggerDetach({ tabId: t.tab.id }, 'canceled_by_user')
    await until(async () => (await t.run('browser_tabs', { action: 'list' })) === '(no tabs)')
    expect(t.detached).toEqual([])
  })

  it('a tab opened from one it let go of is the space’s without being attached, until an agent uses it', async () => {
    const t = await setup()
    await t.away()
    const popup = t.fake.addTab({ url: 'https://sign-in.test', title: 'Sign in', openerTabId: t.tab.id })
    let attaches = 0
    const attach = t.fake.chrome.debugger.attach
    t.fake.chrome.debugger.attach = async (at) => (attaches++, attach(at))
    t.agent.events.onTabCreated(popup)
    let list = ''
    await until(async () => (list = await t.run('browser_tabs', { action: 'list' })).includes('Sign in'))
    expect(attaches).toBe(0)
    await t.run('browser_tabs', { action: 'switch', tab: /(t\d+): Sign in/.exec(list)![1] })
    expect(attaches).toBe(1)
  })

  it('an older extension is never asked to: its tab stays attached', async () => {
    const t = await setup({ version: '1.6.4' })
    await t.run('browser_snapshot')
    await expect(until(() => t.fake.attached.size === 0, { tries: 10, everyMs: 10 })).rejects.toThrow()
    await t.run('browser_snapshot')
  })

  it("a service worker started again lets go of what the one before it left attached", async () => {
    const t = await setup({ letGoMs: 60_000 })
    expect(t.fake.attached.size).toBe(1)
    const next = createAgent({ chrome: t.fake.chrome, WebSocket: socketWith(ORIGIN), setTimer: () => 0 })
    expect(await next.call('tabs', { space: 'sales' })).toHaveLength(1)
    expect(t.fake.attached.size).toBe(0)
  })

  it("closing a tab it let go of still takes the page's say in leaving away first", async () => {
    const t = await setup()
    await t.run('browser_open', { url: 'https://shop.test/2', newTab: true })
    await t.away()
    t.fake.sent.length = 0
    const list = await t.run('browser_tabs', { action: 'list' })
    await t.run('browser_tabs', { action: 'close', tab: /(t\d+): \(yours\)/.exec(list)![1] })
    expect(t.fake.tabs.size).toBe(1)
  })
})
