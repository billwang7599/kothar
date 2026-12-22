// New tabs held at their start (popups a page opens, tabs Kothar opens) and the plain route's connect, on a fake
// browser; and on a real headless Chrome when CHROME names one (CHROME=/path/to/chrome): a window.open click answers
// at once, a PDF link is saved, and a page asking "Leave site?" is told of.
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { until as waitUntil } from '@kothar/core/test-wait'
import { page, serve, startChrome } from './bench/harness.ts'
import { CdpClient, Pages, RESUME_WAIT_MS, socketUrl } from './client.ts'
import { fakeBrowser } from './test-cdp.ts'
import { createBrowserTools } from './tools.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})
const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true })
})
const until = (check: () => boolean, ms = 3000) => waitUntil(check, { timeoutMs: ms, everyMs: 10 })

describe('a new tab held at its start', () => {
  // A browser that tells of a tab held at its start (S1) and a worker held too (W1) once auto-attach is on.
  async function held(answer: (method: string, sessionId: string | undefined) => unknown = () => ({})) {
    const browser = await fakeBrowser((method, _params, sessionId, peer) => {
      if (method === 'Target.setAutoAttach' && !sessionId) {
        setTimeout(() => {
          peer.emit('Target.attachedToTarget', { sessionId: 'S1', targetInfo: { targetId: 'T1', type: 'page', url: 'about:blank', title: '' }, waitingForDebugger: true })
          peer.emit('Target.attachedToTarget', { sessionId: 'W1', targetInfo: { targetId: 'TW', type: 'service_worker', url: '', title: '' }, waitingForDebugger: true })
        }, 0)
      }
      return answer(method, sessionId)
    })
    cleanups.push(browser.close)
    const client = await CdpClient.connect(browser.endpoint)
    cleanups.push(() => client.close())
    const calls = browser.peer.calls
    const order = (method: string, sessionId: string) => calls.findIndex((c) => c.method === method && c.sessionId === sessionId)
    return { client, calls, order }
  }

  it('asks Chrome to hold new tabs, sets one up first and only then lets it run; anything else runs at once', async () => {
    const { client, calls, order } = await held()
    const pages = new Pages(client, async (p) => void (await client.send('Runtime.addBinding', { name: 'b' }, p.sessionId)))
    await pages.start()
    expect(calls.find((c) => c.method === 'Target.setAutoAttach' && !c.sessionId)?.params).toEqual({ autoAttach: true, waitForDebuggerOnStart: true, flatten: true })
    await until(() => order('Runtime.runIfWaitingForDebugger', 'S1') >= 0 && order('Runtime.runIfWaitingForDebugger', 'W1') >= 0)
    // Its set-up (the page script's binding, page events) went in before it ran.
    for (const method of ['Page.enable', 'Runtime.addBinding', 'Target.setAutoAttach']) {
      expect(order(method, 'S1')).toBeGreaterThanOrEqual(0)
      expect(order(method, 'S1')).toBeLessThan(order('Runtime.runIfWaitingForDebugger', 'S1'))
    }
    // The tab's own frames aren't held.
    expect(calls.find((c) => c.method === 'Target.setAutoAttach' && c.sessionId === 'S1')?.params).toMatchObject({ waitForDebuggerOnStart: false })
    // Once each.
    expect(calls.filter((c) => c.method === 'Runtime.runIfWaitingForDebugger')).toHaveLength(2)
    expect(pages.get('T1')?.sessionId).toBe('S1')
  })

  it('never keeps a tab held on its account: a set-up that never answers lets it run after RESUME_WAIT_MS', async () => {
    const { client, calls } = await held((method, sessionId) => (method === 'Page.enable' && sessionId === 'S1' ? 'never' : {}))
    const pages = new Pages(client)
    const at = Date.now()
    await pages.start()
    await until(() => calls.some((c) => c.method === 'Runtime.runIfWaitingForDebugger' && c.sessionId === 'S1'), RESUME_WAIT_MS + 2000)
    expect(Date.now() - at).toBeGreaterThanOrEqual(RESUME_WAIT_MS - 50)
  })
})

describe("the plain route's connect", () => {
  it('asks a browser too busy to answer once more, and gives up at once on a wrong answer', async () => {
    let asked = 0
    const server = createServer((request, response) => {
      asked++
      // The first ask goes unanswered, as on a loaded machine; the second gets the address.
      if (asked === 1) return
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/browser/x' }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => (server.closeAllConnections(), server.close()))
    const endpoint = `http://127.0.0.1:${(server.address() as { port: number }).port}`
    expect(await socketUrl(endpoint, 100, 2000)).toBe('ws://127.0.0.1:1/devtools/browser/x')
    expect(asked).toBe(2)
    // Without the second ask (a time was given), the first's failure is the answer.
    asked = 0
    await expect(socketUrl(endpoint, 100, 0)).rejects.toThrow()
    expect(asked).toBe(1)
  })

  it("doesn't ask again when the browser answered wrongly", async () => {
    let asked = 0
    const server = createServer((_request, response) => void (asked++, response.writeHead(200, { 'content-type': 'application/json' }).end('{}')))
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    cleanups.push(() => (server.closeAllConnections(), server.close()))
    await expect(socketUrl(`http://127.0.0.1:${(server.address() as { port: number }).port}`)).rejects.toThrow('The browser gave no DevTools address')
    expect(asked).toBe(1)
  })
})

// On a real headless Chrome, through the tools as an agent calls them.
describe.skipIf(!process.env.CHROME)('on a real Chrome', () => {
  const host = { requestPermission: async () => ({ allow: true }) } as unknown as ExtensionHost
  const call = { caller: { id: 'chat', name: 'Test', engine: 'fake' }, values: {}, host } as never
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')

  async function browser() {
    const { base, close } = await serve(
      {
        '/tabs': page('Tabs', `<button id=w onclick="window.open('/form','_blank')">Open form</button> <a id=doc href="/doc">Report</a>`),
        '/form': page('Form', `<form><label>Name <input id=n></label></form>`),
        '/dirty': page('Draft', `<label>Note <input id=n></label> <a id=away href="/form">Away</a>`, `addEventListener('beforeunload', (e) => { if (n.value) e.preventDefault() })`),
      },
      (path, response) => {
        if (path !== '/doc') return false
        response.writeHead(200, { 'content-type': 'application/pdf' }).end(pdf)
        return true
      },
    )
    cleanups.push(close)
    const chrome = await startChrome('kothar-popup-test-')
    cleanups.push(chrome.stop)
    const folder = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-popup-dl-')))
    dirs.push(folder)
    const tools = createBrowserTools({ host: () => host, spaceIdOf: () => 'space', endpointOf: async () => chrome.endpoint, activity: () => {}, ready: () => true, downloadsDir: () => folder })
    cleanups.push(() => tools.stop())
    const run = async (name: string, input: Record<string, unknown>) => String(await tools.tools.find((t) => t.name === name)!.run(input, call))
    return { base, folder, run }
  }

  it('answers a click that opens a popup at once, and the popup loads', async () => {
    const { base, run } = await browser()
    await run('browser_open', { url: `${base}/tabs` })
    const at = performance.now()
    await run('browser_act', { action: 'click', selector: '#w' })
    const took = performance.now() - at
    // It hung 30 s before. Under a second on a quiet machine; the margin is for a loaded one.
    expect(took).toBeLessThan(5000)
    let list = ''
    await waitUntil(async () => (list = await run('browser_tabs', { action: 'list' })).includes('/form'), { tries: 100, everyMs: 50 })
    expect(list).toContain('/form')
  }, 60_000)

  it('saves a PDF the tab opens in the space folder and says so, the tab staying on its page', async () => {
    const { base, folder, run } = await browser()
    await run('browser_open', { url: `${base}/tabs` })
    const said = await run('browser_act', { action: 'click', selector: '#doc' })
    expect(readdirSync(folder)).toEqual(['doc.pdf'])
    expect(readFileSync(join(folder, 'doc.pdf'))).toEqual(pdf)
    expect(said).toContain(`saved to ${join(folder, 'doc.pdf')}`)
  }, 60_000)

  it('tells the agent when a page asked to confirm leaving, and not when it had nothing to keep', async () => {
    const { base, run } = await browser()
    await run('browser_open', { url: `${base}/dirty` })
    const clean = await run('browser_act', { action: 'click', selector: '#away' })
    expect(clean).not.toContain('asked to confirm leaving')
    await run('browser_open', { url: `${base}/dirty` })
    await run('browser_act', { action: 'type', selector: '#n', text: 'half-written' })
    const left = await run('browser_act', { action: 'click', selector: '#away' })
    expect(left).toContain('The page asked to confirm leaving')
  }, 60_000)
})
