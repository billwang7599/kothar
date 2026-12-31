import { afterEach, describe, expect, it, vi } from 'vitest'
import { until as waitUntil } from '@kothar/core/test-wait'
import { CdpClient, CdpError, nextLoad, nextReady, type Page, Pages, RawResult, replyText, resultText, settle, STREAMING } from './client.ts'
import { fakeBrowser as fake } from './test-cdp.ts'
import { type AXNode, changes, format, paginate, readFrames, Refs, render } from './snapshot.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const until = (check: () => boolean) => waitUntil(check, { tries: 300, everyMs: 10 })
const fakeBrowser = async (...given: Parameters<typeof fake>) => {
  const browser = await fake(...given)
  cleanups.push(browser.close)
  return browser
}

const page = (targetId: string, url = 'about:blank', type = 'page') => ({ targetId, type, url, title: '' })

describe('CdpClient', () => {
  it('connects through the endpoint, answers calls, passes errors on and times out', async () => {
    const { endpoint } = await fakeBrowser((method) => {
      if (method === 'Browser.getVersion') return { product: 'Chrome/1' }
      if (method === 'Nope.never') return 'never'
      throw new Error(`'${method}' wasn't found`)
    }, { anyCall: true })
    const client = await CdpClient.connect(endpoint, { callMs: 200 })
    cleanups.push(() => client.close())
    expect(await client.send('Browser.getVersion')).toEqual({ product: 'Chrome/1' })
    const error = await client.send('Bad.method').catch((e) => e)
    expect(error).toBeInstanceOf(CdpError)
    expect(error).toMatchObject({ method: 'Bad.method', message: "'Bad.method' wasn't found", code: -32000 })
    await expect(client.send('Nope.never')).rejects.toThrow('Nope.never timed out')
  })

  it('passes a result on unparsed for a relay: cut from the reply as sent, or written out again from any other layout', async () => {
    const { endpoint } = await fakeBrowser((method) => {
      if (method === 'Big.tree') return { nodes: [{ nodeId: '1', name: { value: 'é ✓ "q" }' } }] }
      throw new Error('nope')
    }, { anyCall: true })
    const client = await CdpClient.connect(endpoint)
    cleanups.push(() => client.close())
    for (const session of [undefined, 'S1']) {
      const raw = await client.sendRaw('Big.tree', {}, session)
      expect(raw).toBeInstanceOf(RawResult)
      expect(JSON.parse(raw.json)).toEqual({ nodes: [{ nodeId: '1', name: { value: 'é ✓ "q" }' } }] })
    }
    await expect(client.sendRaw('Bad.call')).rejects.toThrow('nope')
    // A plain send next to it still parses.
    expect(await client.send('Big.tree')).toEqual({ nodes: [{ nodeId: '1', name: { value: 'é ✓ "q" }' } }] })
  })

  it('cuts a result out only from the layouts it knows, and writes replies the same either way', () => {
    expect(resultText('{"id":3,"result":{"a":1}}', 3)).toBe('{"a":1}')
    expect(resultText('{"id":3,"result":{"a":1},"sessionId":"S"}', 3, 'S')).toBe('{"a":1}')
    // As the relays write one, the session first.
    expect(resultText(replyText(3, 'S', { a: 1 }), 3, 'S')).toBe('{"a":1}')
    expect(resultText(replyText(3, 'T', { a: 1 }), 3, 'S')).toBeUndefined()
    // Another id, an error, or another session: parsed as usual.
    expect(resultText('{"id":3,"result":{"a":1}}', 4)).toBeUndefined()
    expect(resultText('{"id":3,"error":{"message":"x"}}', 3)).toBeUndefined()
    expect(resultText('{"id":3,"result":{"a":1},"sessionId":"T"}', 3, 'S')).toBeUndefined()
    expect(resultText('{"id":3,"result":{"a":1},"sessionId":"S"}', 3)).toBeUndefined()
    // A result that itself ends like a session is still cut whole.
    expect(resultText('{"id":3,"result":{"sessionId":"S"}}', 3, 'S')).toBe('{"sessionId":"S"}')
    const result = { nodes: [{ nodeId: '1' }] }
    for (const session of [undefined, 'S1']) {
      expect(JSON.parse(replyText(7, session, new RawResult(JSON.stringify(result))))).toEqual(JSON.parse(replyText(7, session, result)))
    }
    expect(replyText(7, undefined, undefined)).toBe('{"id":7,"result":{}}')
  })

  it('waiting for an event on a connection that closed already ends at once, without failing', async () => {
    const { endpoint } = await fakeBrowser(() => ({}), { anyCall: true })
    const client = await CdpClient.connect(endpoint)
    client.close()
    expect(await client.waitFor('Page.loadEventFired')).toBeUndefined()
  })

  it('hands events to listeners, by method and all of them, and waits for one', async () => {
    const { endpoint, peer } = await fakeBrowser(() => ({}), { anyCall: true })
    const client = await CdpClient.connect(endpoint)
    cleanups.push(() => client.close())
    const seen: unknown[] = []
    const all: unknown[] = []
    const off = client.on('Page.loadEventFired', (params, sessionId) => seen.push([params, sessionId]))
    client.on('*', (event) => all.push(event))
    const waited = client.waitFor('Page.frameNavigated', (p) => p.frame.id === 'B', 2000, 'S1')
    peer.emit('Page.loadEventFired', { timestamp: 1 }, 'S1')
    peer.emit('Page.frameNavigated', { frame: { id: 'A' } }, 'S1')
    peer.emit('Page.frameNavigated', { frame: { id: 'B' } }, 'S2')
    peer.emit('Page.frameNavigated', { frame: { id: 'B' } }, 'S1')
    expect(await waited).toEqual({ frame: { id: 'B' } })
    expect(seen).toEqual([[{ timestamp: 1 }, 'S1']])
    expect(all[0]).toEqual({ method: 'Page.loadEventFired', params: { timestamp: 1 } })
    off()
    peer.emit('Page.loadEventFired', { timestamp: 2 })
    await client.send('Any.call')
    expect(seen).toHaveLength(1)
    expect(await client.waitFor('Never.comes', () => true, 30)).toBeUndefined()
  })

  it('leaves out a message that is not a DevTools one, and goes on', async () => {
    const { endpoint, peer } = await fakeBrowser(() => ({ ok: true }), { anyCall: true })
    const client = await CdpClient.connect(endpoint)
    cleanups.push(() => client.close())
    const all: unknown[] = []
    client.on('*', (event) => all.push(event))
    for (const odd of ['not JSON', 'null', '1', '"text"', '[]', '[null]', 'true']) peer.say(odd)
    expect(await client.send('Any.call')).toEqual({ ok: true })
    expect(all).toEqual([])
  })

  it('fails the calls in flight when the browser goes, and every call after', async () => {
    const { endpoint, peer } = await fakeBrowser((method) => (method === 'Slow.call' ? 'never' : {}), { anyCall: true })
    const client = await CdpClient.connect(endpoint)
    const closed: string[] = []
    client.onClose((why) => closed.push(why))
    const pending = client.send('Slow.call')
    peer.drop()
    await expect(pending).rejects.toThrow('closed the DevTools connection')
    await expect(client.send('Any.call')).rejects.toThrow('closed the DevTools connection')
    expect(client.closed).toBe(true)
    expect(closed).toHaveLength(1)
  })
})

describe('Pages', () => {
  // A browser with two tabs and a service worker; new tabs attach as Chrome attaches them.
  async function browser() {
    let next = 3
    const fake = await fakeBrowser((method, params, sessionId, peer) => {
      if (method === 'Target.setAutoAttach' && !sessionId) {
        peer.emit('Target.attachedToTarget', { sessionId: 'S1', targetInfo: page('T1', 'https://a.test/') })
        peer.emit('Target.attachedToTarget', { sessionId: 'S2', targetInfo: page('T2', 'https://b.test/') })
        peer.emit('Target.attachedToTarget', { sessionId: 'SW', targetInfo: page('W1', 'https://a.test/sw.js', 'service_worker') })
      }
      if (method === 'Target.setAutoAttach' && sessionId === 'S1') {
        peer.emit('Target.attachedToTarget', { sessionId: 'F1', targetInfo: page('FRAME1', 'https://pay.test/', 'iframe') }, 'S1')
      }
      if (method === 'Target.createTarget') {
        const id = `T${next++}`
        setTimeout(() => peer.emit('Target.attachedToTarget', { sessionId: `S${id}`, targetInfo: page(id, params.url) }), 5)
        return { targetId: id }
      }
      if (method === 'Target.closeTarget') {
        setTimeout(() => peer.emit('Target.detachedFromTarget', { sessionId: `S${params.targetId.slice(1)}`, targetId: params.targetId }), 5)
        return { success: true }
      }
      if (method === 'Runtime.evaluate') return { result: { value: { url: 'https://a.test/now', title: 'Now' } } }
      return {}
    })
    const client = await CdpClient.connect(fake.endpoint)
    cleanups.push(() => client.close())
    const pages = new Pages(client)
    await pages.start()
    await until(() => pages.list().length === 2)
    return { ...fake, client, pages }
  }

  it('learns the tabs by auto-attaching, leaving out what is not a page', async () => {
    const { pages, peer } = await browser()
    expect(pages.list().map((p) => [p.targetId, p.sessionId, p.url])).toEqual([
      ['T1', 'S1', 'https://a.test/'],
      ['T2', 'S2', 'https://b.test/'],
    ])
    expect(peer.calls.find((c) => c.method === 'Target.setAutoAttach')).toBeDefined()
    peer.emit('Target.targetInfoChanged', { targetInfo: { ...page('T2', 'https://b.test/x'), title: 'X' } })
    await until(() => pages.get('T2')!.title === 'X')
    peer.emit('Target.detachedFromTarget', { sessionId: 'S2', targetId: 'T2' })
    await until(() => pages.list().length === 1)
  })

  it('opens, describes and closes tabs, and prepares one once, with its cross-site frames', async () => {
    const { pages, peer } = await browser()
    const made = await pages.create('https://c.test/')
    expect(made).toMatchObject({ targetId: 'T3', sessionId: 'ST3' })
    const first = pages.get('T1')!
    await Promise.all([pages.prepare(first), pages.prepare(first)])
    expect(peer.calls.filter((c) => c.method === 'Page.enable' && c.sessionId === 'S1')).toHaveLength(1)
    await until(() => first.children.get('FRAME1') === 'F1')
    expect(await pages.describe(first)).toEqual({ url: 'https://a.test/now', title: 'Now' })
    await pages.close('T3')
    expect(pages.get('T3')).toBeUndefined()
  })

  it('waits for the load and a quiet network, and says when it runs out of time', async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    peer.emit('Network.requestWillBeSent', { requestId: 'r1' }, 'S1')
    peer.emit('Network.requestWillBeSent', { requestId: 'r2' }, 'S1')
    await until(() => tab.inflight.size === 2)
    const load = nextLoad(client, tab, 2000)
    const settled = settle(client, tab, { load, timeoutMs: 2000, quietMs: 30 })
    peer.emit('Page.loadEventFired', {}, 'S1')
    peer.emit('Network.loadingFinished', { requestId: 'r1' }, 'S1')
    peer.emit('Network.loadingFailed', { requestId: 'r2' }, 'S1')
    expect(await settled).toBe('settled')
    peer.emit('Network.requestWillBeSent', { requestId: 'r3' }, 'S1')
    await until(() => tab.inflight.size === 1)
    expect(await settle(client, tab, { timeoutMs: 80, quietMs: 10 })).toBe('timeout')
    expect(await settle(client, tab, { load: new Promise(() => {}), timeoutMs: 30 })).toBe('timeout')
  })

  it("waits only on what the page's content needs: pictures, beacons and streams don't hold it up", async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    for (const [requestId, type] of [['img', 'Image'], ['font', 'Font'], ['ping', 'Ping'], ['sse', 'EventSource'], ['ws', 'WebSocket']]) {
      peer.emit('Network.requestWillBeSent', { requestId, type }, 'S1')
    }
    peer.emit('Network.requestWillBeSent', { requestId: 'api', type: 'Fetch' }, 'S1')
    await until(() => tab.inflight.size === 1)
    expect([...tab.inflight.keys()]).toEqual(['api'])
    const settled = settle(client, tab, { timeoutMs: 2000, quietMs: 10 })
    peer.emit('Network.loadingFinished', { requestId: 'api' }, 'S1')
    expect(await settled).toBe('settled')
  })

  it("forgets the old document's requests when a new one comes, such as a long poll Chrome never says ended", async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    peer.emit('Network.requestWillBeSent', { requestId: 'poll', type: 'Fetch' }, 'S1')
    await until(() => tab.inflight.size === 1)
    peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://b.test/' } }, 'S1')
    await until(() => tab.inflight.size === 0)
    expect(await settle(client, tab, { timeoutMs: 2000, quietMs: 10 })).toBe('settled')
  })

  it('reads a page that keeps fetching as it is once capMs pass, saying it was busy', async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    peer.emit('Network.requestWillBeSent', { requestId: 'slow', type: 'XHR' }, 'S1')
    await until(() => tab.inflight.size === 1)
    expect(await settle(client, tab, { timeoutMs: 30_000, quietMs: 10, capMs: 40 })).toBe('busy')
  })

  it('stops counting a request held open (a long poll) half a second after it started, and reads a quiet page as fast as before', async () => {
    vi.useFakeTimers()
    try {
      // No browser: settle only listens to the client, and the clock is fake.
      const client = { closed: false, on: () => () => {}, onClose: () => () => {} } as unknown as CdpClient
      const tab: Page = { targetId: 'T1', sessionId: 'S1', url: '', title: '', children: new Map(), inflight: new Map([['poll', Date.now()]]), activeAt: Date.now() }
      let how: string | undefined
      void settle(client, tab, { timeoutMs: 30_000, quietMs: 200 }).then((h) => (how = h))
      await vi.advanceTimersByTimeAsync(450)
      expect(how).toBeUndefined()
      await vi.advanceTimersByTimeAsync(100)
      expect(how).toBe('settled')
      // Nothing going: quiet once quietMs pass after the last request, as before.
      const quiet: Page = { ...tab, inflight: new Map(), activeAt: Date.now() }
      let done: string | undefined
      void settle(client, quiet, { timeoutMs: 30_000, quietMs: 200 }).then((h) => (done = h))
      await vi.advanceTimersByTimeAsync(199)
      expect(done).toBeUndefined()
      await vi.advanceTimersByTimeAsync(2)
      expect(done).toBe('settled')
    } finally {
      vi.useRealTimers()
    }
  })

  it("once the page's load event has fired, a shorter quiet will do; before it, and on a new document, the usual one", async () => {
    vi.useFakeTimers()
    try {
      // The client calls back on the page's load event, as Chrome's would.
      const listeners = new Map<string, (params: unknown, sessionId?: string) => void>()
      const client = { closed: false, on: (event: string, fn: (p: unknown, s?: string) => void) => (listeners.set(event, fn), () => listeners.delete(event)), onClose: () => () => {} } as unknown as CdpClient
      const tab: Page = { targetId: 'T1', sessionId: 'S1', url: '', title: '', children: new Map(), inflight: new Map(), activeAt: Date.now() }
      let how: string | undefined
      void settle(client, tab, { timeoutMs: 30_000, quietMs: 200, loadedQuietMs: 60 }).then((h) => (how = h))
      await vi.advanceTimersByTimeAsync(100)
      expect(how).toBeUndefined()
      // Loaded now, long past the shorter quiet: done at once.
      tab.loaded = true
      listeners.get('Page.loadEventFired')?.({}, 'S1')
      await vi.advanceTimersByTimeAsync(1)
      expect(how).toBe('settled')
      // Loaded from the start: 60 ms, not 200.
      let fast: string | undefined
      const loaded: Page = { ...tab, loaded: true, activeAt: Date.now() }
      void settle(client, loaded, { timeoutMs: 30_000, quietMs: 200, loadedQuietMs: 60 }).then((h) => (fast = h))
      await vi.advanceTimersByTimeAsync(59)
      expect(fast).toBeUndefined()
      await vi.advanceTimersByTimeAsync(2)
      expect(fast).toBe('settled')
      // After an action (since), still a full quietMs for what it sets off a moment later; a request it set off that
      // ended is then followed by only the shorter quiet.
      let action: string | undefined
      const acted = { ...loaded, activeAt: 0 }
      void settle(client, acted, { since: Date.now(), timeoutMs: 30_000, quietMs: 120, loadedQuietMs: 60 }).then((h) => (action = h))
      await vi.advanceTimersByTimeAsync(119)
      expect(action).toBeUndefined()
      await vi.advanceTimersByTimeAsync(2)
      expect(action).toBe('settled')
      let fetched: string | undefined
      const started = Date.now()
      const fetching: Page = { ...loaded, inflight: new Map([['save', started]]), activeAt: started }
      void settle(client, fetching, { since: started, timeoutMs: 30_000, quietMs: 120, loadedQuietMs: 60 }).then((h) => (fetched = h))
      await vi.advanceTimersByTimeAsync(100)
      fetching.inflight.delete('save')
      fetching.activeAt = Date.now()
      listeners.get('Page.loadEventFired')?.({}, 'S1')
      await vi.advanceTimersByTimeAsync(59)
      expect(fetched).toBeUndefined()
      await vi.advanceTimersByTimeAsync(2)
      expect(fetched).toBe('settled')
    } finally {
      vi.useRealTimers()
    }
  })

  it('once the network is quiet, asks the page whether it is done, and waits for a request it starts meanwhile', async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    let asked = 0
    let seen = false
    const idle = async () => {
      // The first time, the page starts a request while it's asked (a fetch a moment after a click).
      if (++asked === 1) {
        peer.emit('Network.requestWillBeSent', { requestId: 'late', type: 'Fetch' }, 'S1')
        await until(() => tab.inflight.size === 1)
        seen = true
      }
    }
    let how: string | undefined
    void settle(client, tab, { timeoutMs: 2000, quietMs: 0, idle }).then((h) => (how = h))
    await until(() => seen)
    expect(how).toBeUndefined()
    peer.emit('Network.loadingFinished', { requestId: 'late' }, 'S1')
    await until(() => how !== undefined)
    expect(how).toBe('settled')
    expect(asked).toBe(2)
  })

  it('with nothing going and the page done, an action is read at once, with no quiet timer', async () => {
    vi.useFakeTimers()
    try {
      const client = { closed: false, on: () => () => {}, onClose: () => () => {} } as unknown as CdpClient
      const tab: Page = { targetId: 'T1', sessionId: 'S1', url: '', title: '', children: new Map(), inflight: new Map(), activeAt: Date.now(), loaded: true }
      let how: string | undefined
      void settle(client, tab, { timeoutMs: 1500, quietMs: 0, idle: async () => {} }).then((h) => (how = h))
      await vi.advanceTimersByTimeAsync(0)
      expect(how).toBe('settled')
      // A loaded page after a navigation: no 200 ms, nor the 60 ms there was, once the page says it's done.
      let opened: string | undefined
      void settle(client, { ...tab, activeAt: Date.now() }, { timeoutMs: 1500, quietMs: 200, loadedQuietMs: 0, idle: async () => {} }).then((h) => (opened = h))
      await vi.advanceTimersByTimeAsync(0)
      expect(opened).toBe('settled')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a page is loaded once its load event fires, and not once a new document comes', async () => {
    const { pages, peer } = await browser()
    const tab = pages.get('T1')!
    expect(tab.loaded).toBeFalsy()
    peer.emit('Page.loadEventFired', { timestamp: 1 }, 'S1')
    await until(() => tab.loaded === true)
    peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://a.test/next' } }, 'S1')
    await until(() => tab.loaded === false)
  })

  it('reads a document still streaming in (no DOMContentLoaded) capMs after it arrived, with no more waiting', async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    const began = Date.now()
    const ready = nextReady(client, tab, 30_000, 60)
    // The page arrives and keeps fetching: it would never be quiet.
    peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://a.test/stream' } }, 'S1')
    peer.emit('Network.requestWillBeSent', { requestId: 'chunk', type: 'Fetch' }, 'S1')
    expect(await settle(client, tab, { load: ready, timeoutMs: 30_000, quietMs: 10, capMs: 1500 })).toBe('busy')
    expect(await ready).toBe(STREAMING)
    expect(Date.now() - began).toBeLessThan(1000)
    // A page whose DOMContentLoaded comes is ready then, as before.
    const next = nextReady(client, tab, 30_000, 60_000)
    peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://a.test/' } }, 'S1')
    peer.emit('Page.domContentEventFired', { timestamp: 1 }, 'S1')
    expect(await next).toEqual({ timestamp: 1 })
  })

  it('waits at least quietMs after since, for what an action sets off a moment later', async () => {
    const { client, pages, peer } = await browser()
    const tab = pages.get('T1')!
    const since = Date.now()
    const settled = settle(client, tab, { since, timeoutMs: 2000, quietMs: 50 })
    peer.emit('Network.requestWillBeSent', { requestId: 'save', type: 'Fetch' }, 'S1')
    await until(() => tab.inflight.size === 1)
    peer.emit('Network.loadingFinished', { requestId: 'save' }, 'S1')
    expect(await settled).toBe('settled')
    expect(Date.now() - since).toBeGreaterThanOrEqual(50)
    expect(tab.inflight.size).toBe(0)
  })
})

describe('readFrames', () => {
  const node = (nodeId: string, parentId: string | undefined, role: string, name = '', backend?: number, props: Record<string, unknown> = {}): AXNode => ({
    nodeId,
    ...(parentId && { parentId }),
    role: { value: role },
    name: { value: name },
    properties: Object.entries(props).map(([n, value]) => ({ name: n, value: { value } })),
    ...(backend !== undefined && { backendDOMNodeId: backend }),
  })
  const kids = (nodes: AXNode[]) => nodes.map((n) => ({ ...n, childIds: nodes.filter((c) => c.parentId === n.nodeId).map((c) => c.nodeId) }))
  const trees: Record<string, AXNode[]> = {
    main: kids([node('1', undefined, 'RootWebArea', 'Shop', 1), node('2', '1', 'Iframe', 'Ad', 20), node('3', '1', 'Iframe', 'Pay', 30), node('4', '1', 'Iframe', 'Gone', 40)]),
    same: kids([node('1', undefined, 'RootWebArea', 'Ad', 1), node('2', '1', 'link', 'Buy', 5, { focusable: true })]),
    cross: kids([node('1', undefined, 'RootWebArea', 'Pay', 1), node('2', '1', 'button', 'Pay now', 5)]),
  }
  const send = async (method: string, params: any = {}, session?: string) => {
    if (method === 'Page.getFrameTree') {
      if (session === 'F1') return { frameTree: { frame: { id: 'PAY' } } }
      return { frameTree: { frame: { id: 'MAIN' }, childFrames: [{ frame: { id: 'AD' } }, { frame: { id: 'PAY' } }, { frame: { id: 'GONE' } }] } }
    }
    if (method === 'DOM.getFrameOwner') return { backendNodeId: { AD: 20, PAY: 30, GONE: 40 }[params.frameId as string] }
    if (method === 'Accessibility.getFullAXTree') {
      if (session === 'F1') return { nodes: trees.cross }
      if (params.frameId === 'AD') return { nodes: trees.same }
      if (params.frameId === 'GONE') throw new Error('Frame not found')
      return { nodes: trees.main }
    }
    throw new Error(method)
  }

  it("reads every frame's tree, a cross-site one through its own session, and refs reach each frame's elements", async () => {
    const tree = await readFrames(send, 'S1', new Map([['PAY', 'F1']]))
    const refs = new Refs()
    expect(format(render(tree, { refs }))).toEqual([
      '- iframe "Ad"',
      '  - link "Buy" [e1]',
      '- iframe "Pay"',
      '  - button "Pay now" [e2]',
      '- iframe "Gone" (not loaded)',
    ])
    expect(refs.get('e1')).toEqual({ session: 'S1', backendNodeId: 5 })
    expect(refs.get('e2')).toEqual({ session: 'F1', backendNodeId: 5 })
  })

  it("finds a cross-site frame Chrome leaves out of the page's frame tree by its <iframe>", async () => {
    const left = async (method: string, params: any = {}, session?: string) =>
      method === 'Page.getFrameTree' && session !== 'F1' ? { frameTree: { frame: { id: 'MAIN' }, childFrames: [{ frame: { id: 'AD' } }, { frame: { id: 'GONE' } }] } } : send(method, params, session)
    const lines = format(render(await readFrames(left, 'S1', new Map([['PAY', 'F1']])), { refs: new Refs() }))
    expect(lines).toContain('- iframe "Pay"')
    expect(lines).toContain('  - button "Pay now" [e2]')
    // One whose <iframe> can't be found isn't read.
    expect(format(render(await readFrames(left, 'S1', new Map([['LOST', 'F2']])), { refs: new Refs() }))).toContain('- iframe "Pay" (not loaded)')
  })
})

describe('paginate and changes', () => {
  const lines = Array.from({ length: 10 }, (_, i) => `- line ${i}`)

  it('gives what fits and a cursor for the rest, always at least one line', () => {
    expect(paginate(lines, { maxChars: 30 })).toEqual({ lines: lines.slice(0, 3), next: 3, total: 10 })
    expect(paginate(lines, { cursor: 9, maxChars: 30 })).toEqual({ lines: [lines[9]], total: 10 })
    expect(paginate(['x'.repeat(100)], { maxChars: 10 }).lines).toHaveLength(1)
    expect(paginate(lines, { cursor: 50 })).toEqual({ lines: [], total: 10 })
  })

  it('marks new lines under the lines they sit in, and counts the ones that went', () => {
    const before = ['- main', '  - list', '    - item "a"', '    - item "b"', '- footer', '  - text "old"']
    const after = ['- main', '  - list', '    - item "a"', '    - item "c"', '    - item "d"', '- footer']
    expect(changes(before, after)).toEqual({
      lines: [' - main', '   - list', '+    - item "c"', '+    - item "d"'],
      added: 2,
      removed: 2,
    })
    expect(changes(after, after)).toEqual({ lines: [], added: 0, removed: 0 })
  })
})
