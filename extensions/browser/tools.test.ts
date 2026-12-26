import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { ExtensionHost, ExtensionPermissionRequest, ExtensionTool } from '@kothar/extension-api'
import { CUT_NOTE, MAX_NODES } from './big-page.ts'
import { checkCdp } from './safety.ts'
import type { AXNode } from './snapshot.ts'
import { until } from '@kothar/core/test-wait'
import { fakeBrowser, type Peer } from './test-cdp.ts'
import { isExpression } from './page-eval.ts'
import { framePart, layoutOf } from './page-reader.ts'
import { addressOf, CDP_RESULT_CHARS, createBrowserTools, trimmed } from './tools.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// One tab's page, as getFullAXTree gives it: a heading, a link, a field, a checkbox, a button, and n more links.
function pageTree(title: string, extra = 0, checked = false): AXNode[] {
  const specs: [string, string | undefined, string, string, Record<string, unknown>, number][] = [
    ['1', undefined, 'RootWebArea', title, { url: 'https://shop.test/' }, 1],
    ['2', '1', 'heading', title, { level: 1 }, 2],
    ['3', '1', 'link', 'Docs', { focusable: true, url: 'https://shop.test/docs' }, 3],
    ['4', '1', 'textbox', 'Search', { focusable: true }, 4],
    ['5', '1', 'checkbox', 'Remember me', { focusable: true, checked }, 5],
    ['6', '1', 'button', 'Go', { focusable: true }, 6],
    ...Array.from({ length: extra }, (_, i): [string, string, string, string, Record<string, unknown>, number] => [`x${i}`, '1', 'link', `More ${i}`, { focusable: true, url: `https://shop.test/${i}` }, 100 + i]),
  ]
  return specs.map(([nodeId, parentId, role, name, props, backend]) => ({
    nodeId,
    ...(parentId && { parentId }),
    role: { value: role },
    name: { value: name },
    properties: Object.entries(props).map(([n, value]) => ({ name: n, value: { value } })),
    childIds: specs.filter((s) => s[1] === nodeId).map((s) => s[0]),
    backendDOMNodeId: backend,
  }))
}

// A cross-site iframe on the page (element 50, a frame of its own Chrome leaves out of the page's frame tree): its
// tree, its elements' boxes in its own document, how far it's scrolled, and what waits in it find.
// changed: what TRACK says changed in the frame's document since the last read, when it's watched (as state.changed).
type Frame = { tree: AXNode[]; boxes: Record<number, number[]>; scroll: number; waits: boolean[]; changed?: [number, number][] }

// DOMSnapshot's layout of one document: each element's box, by backend node id.
const snapshotOf = (boxes: Record<number, number[]>, scroll = 0) => {
  const ids = Object.keys(boxes).map(Number)
  return { documents: [{ nodes: { backendNodeId: [0, ...ids] }, layout: { nodeIndex: ids.map((_, i) => i + 1), bounds: ids.map((id) => boxes[id]) }, scrollOffsetY: scroll }] }
}

// Puts a cross-site iframe ("Pay": a Pay now and a Cancel button) on the tab's page and attaches its session, as Chrome
// does.
async function frameIn(t: Awaited<ReturnType<typeof setup>>, frame: Partial<Frame> = {}) {
  const [root, ...rest] = t.state.tree
  t.state.tree = [{ ...root!, childIds: [...(root!.childIds ?? []), 'f'] }, ...rest, { nodeId: 'f', parentId: '1', role: { value: 'Iframe' }, name: { value: 'Pay' }, properties: [], childIds: [], backendDOMNodeId: 50 }]
  const node = (nodeId: string, name: string, backend: number): AXNode => ({ nodeId, parentId: '1', role: { value: 'button' }, name: { value: name }, properties: [{ name: 'focusable', value: { value: true } }], childIds: [], backendDOMNodeId: backend })
  const tree = [{ nodeId: '1', role: { value: 'RootWebArea' }, name: { value: 'Pay' }, properties: [], childIds: ['2', '3'], backendDOMNodeId: 1 }, node('2', 'Pay now', 5), node('3', 'Cancel', 6)]
  t.state.frame = { tree, boxes: {}, scroll: 0, waits: [], ...frame }
  t.peer.emit('Target.attachedToTarget', { sessionId: 'C1', targetInfo: { targetId: 'FR', type: 'iframe', url: 'https://pay.test/', title: '' } }, 'S1')
  await until(async () => !String(await t.call('browser_snapshot')).includes('(not loaded)'))
}

// A browser with one blank tab; navigating loads a page whose tree the test can change.
async function setup(more: { ask?: (request: ExtensionPermissionRequest) => boolean | Promise<boolean>; values?: Record<string, unknown>; readyCapMs?: number; downloads?: string; folders?: string[]; intercept?: boolean; fail?: string } = {}) {
  const state = { reloads: false, stream: false, earlier: [] as unknown[], logged: [] as [string, object][], bodies: {} as Record<string, { body: string; base64Encoded: boolean }>, tree: pageTree('Blank'), url: 'about:blank', title: '', history: [] as string[], checked: false, callResult: undefined as unknown, tabs: 1, hold: false, noLoad: false, dialog: undefined as undefined | { type: string; message: string }, dialogOpen: false, dpr: 1, pageHeight: 3000, cover: null as string | null, download: undefined as undefined | { name: string; body: string }, boxes: {} as Record<number, number[]>, selectors: {} as Record<string, number>, waits: [] as (boolean | Error)[], scrolled: 'Scrolled the page: now 580–1,180 px of 3,000.', draggable: false, evalResult: undefined as unknown, evalThrows: undefined as string | undefined, frame: undefined as undefined | Frame, idleChecks: 0, changed: undefined as undefined | [number, number][], undrawn: undefined as undefined | Promise<void> }
  // Chrome pauses a local page's own request before it reads the file, where Kothar asked it to.
  const pauseFile = (url: string, sessionId: string | undefined, peer: Peer) => {
    if (/^file:/.test(url) && more.intercept !== false) peer.emit('Fetch.requestPaused', { requestId: 'own', request: { url: url.split('#')[0] }, frameId: 'T1', resourceType: 'Document' }, sessionId)
  }
  const browser = await fakeBrowser((method, params, sessionId, peer) => {
    if (method === more.fail) throw new Error('Chrome said no')
    // A JavaScript dialog pauses the page: what needs it answers only once the dialog closes (here, never).
    if (state.dialogOpen && ['Runtime.evaluate', 'Accessibility.getFullAXTree', 'Page.captureScreenshot', 'Input.dispatchMouseEvent', 'Page.getFrameTree'].includes(method)) return 'never'
    // A cross-site iframe's own session (attached by frameIn): its own tree, layout and waits.
    const frame = state.frame
    if (frame && sessionId === 'C1') {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'FR' } } }
      if (method === 'Accessibility.getFullAXTree') return { nodes: frame.tree }
      if (method === 'DOMSnapshot.captureSnapshot') return snapshotOf(frame.boxes, frame.scroll)
      // Kothar's world in the frame's document, watched as the page's is (state.changed) once frame.changed says so.
      if (method === 'Page.createIsolatedWorld') return { executionContextId: 8 }
      if (method === 'Runtime.evaluate' && params.contextId === 8) {
        const expression = String(params.expression)
        if (expression === "kothar.track('start')" || expression === "kothar.track('base')") return { result: { value: frame.changed !== undefined } }
        if (expression === "kothar.track('take')" && frame.changed) return { result: { type: 'object', subtype: 'array', objectId: 'changed' } }
        return { result: { value: false } }
      }
      if (method === 'Runtime.evaluate' && String(params.expression).includes('MutationObserver')) return { result: { value: frame.waits.shift() ?? false } }
      if (method === 'Runtime.getProperties' && params.objectId === 'changed') {
        return { result: (frame.changed ?? []).flatMap(([backend, how], i) => [{ name: String(2 * i), value: { objectId: `node-${backend}` } }, { name: String(2 * i + 1), value: { type: 'number', value: how } }]) }
      }
      if (method === 'DOM.describeNode') return { node: { backendNodeId: Number(String(params.objectId).split('-')[1]) } }
      if (method === 'Accessibility.getPartialAXTree') return { nodes: frame.tree.filter((n) => n.backendDOMNodeId === params.backendNodeId) }
      return {}
    }
    switch (method) {
      case 'DOM.getFrameOwner':
        return { backendNodeId: 50 }
      case 'Target.setAutoAttach':
        if (!sessionId) peer.emit('Target.attachedToTarget', { sessionId: 'S1', targetInfo: { targetId: 'T1', type: 'page', url: 'about:blank', title: '' } })
        return {}
      case 'Target.createTarget': {
        const id = ++state.tabs
        setTimeout(() => peer.emit('Target.attachedToTarget', { sessionId: `S${id}`, targetInfo: { targetId: `T${id}`, type: 'page', url: params.url, title: '' } }), 1)
        return { targetId: `T${id}` }
      }
      case 'Target.closeTarget':
        setTimeout(() => peer.emit('Target.detachedFromTarget', { sessionId: `S${params.targetId.slice(1)}` }), 1)
        return { success: true }
      case 'Page.navigate':
        state.history.push(params.url)
        state.url = params.url
        state.title = 'Shop'
        state.tree = pageTree('Shop')
        setTimeout(() => {
          if (state.noLoad) return
          pauseFile(params.url, sessionId, peer)
          peer.emit('Page.frameStartedLoading', { frameId: 'T1' }, sessionId)
          peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: params.url, loaderId: `L${state.history.length}` } }, sessionId)
          // A document that streams in and never finishes: no DOMContentLoaded, no load.
          if (state.stream) return
          // A long poll: a request the page opens and never ends.
          if (state.hold) peer.emit('Network.requestWillBeSent', { requestId: 'poll', type: 'Fetch' }, sessionId)
          peer.emit('Page.loadEventFired', {}, sessionId)
        }, 5)
        return { frameId: 'T1', ...(!params.url.includes('#') && { loaderId: `L${state.history.length}` }) }
      case 'Page.reload':
        if (!state.reloads) return {}
        setTimeout(() => {
          pauseFile(state.url, sessionId, peer)
          peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: state.url, loaderId: 'again' } }, sessionId)
          peer.emit('Page.loadEventFired', {}, sessionId)
        }, 1)
        return {}
      case 'Page.getNavigationHistory':
        return { currentIndex: state.history.length - 1, entries: state.history.map((url, id) => ({ id, url })) }
      case 'Page.getFrameTree':
        return { frameTree: { frame: { id: 'T1' } } }
      case 'Accessibility.getFullAXTree':
        return { nodes: state.tree }
      case 'Page.createIsolatedWorld':
        return { executionContextId: 7 }
      case 'Runtime.evaluate':
        // Kothar's own world (IDLE and TRACK): the page is done at once with what an action set going, and isn't
        // watched, so it's always read whole.
        if (params.contextId === 7) {
          const expression = String(params.expression)
          if (expression.startsWith('kothar.idle(')) state.idleChecks++
          // Watched only when a test says what changes (state.changed): then what changed is a list of [node, how].
          if (expression === "kothar.track('start')" || expression === "kothar.track('base')") return { result: { value: state.changed !== undefined } }
          if (expression === "kothar.track('take')" && state.changed) return { result: { type: 'object', subtype: 'array', objectId: 'changed' } }
          return { result: { value: false } }
        }
        // The page's own timing list, for the requests from before browser_network first asked.
        if (String(params.expression).includes('performance.getEntriesByType')) return { result: { value: state.earlier } }
        if (String(params.expression).startsWith('document.querySelector(')) {
          const selector = JSON.parse(String(params.expression).slice('document.querySelector('.length, -1))
          if (selector === '##') return { result: {}, exceptionDetails: { text: 'SyntaxError' } }
          return { result: state.selectors[selector] ? { objectId: `sel-${state.selectors[selector]}` } : { subtype: 'null' } }
        }
        if (String(params.expression).includes('MutationObserver')) {
          const next = state.waits.shift() ?? false
          if (next instanceof Error) {
            // The page went away under the watch, and the next one loads.
            setTimeout(() => peer.emit('Page.loadEventFired', {}, sessionId), 1)
            throw next
          }
          return { result: { value: next } }
        }
        if (String(params.expression).includes('scrollBy')) return { result: { value: state.scrolled } }
        if (String(params.expression).includes('const el = this === globalThis')) {
          if (state.evalThrows) return { result: {}, exceptionDetails: { exception: { description: `${state.evalThrows}\n    at <anonymous>` } } }
          return { result: { value: state.evalResult } }
        }
        return { result: { value: { url: state.url, title: state.title } } }
      case 'Runtime.getProperties':
        if (params.objectId !== 'changed') return { result: [] }
        return { result: (state.changed ?? []).flatMap(([backend, how], i) => [{ name: String(2 * i), value: { objectId: `node-${backend}` } }, { name: String(2 * i + 1), value: { type: 'number', value: how } }]) }
      case 'Accessibility.getPartialAXTree':
        return { nodes: state.tree.filter((n) => n.backendDOMNodeId === params.backendNodeId) }
      case 'Accessibility.queryAXTree': {
        // A tab in the background isn't drawn: Chrome answers once it's drawn again.
        const answer = () => {
          const root = state.tree.find((n) => n.backendDOMNodeId === params.backendNodeId)
          const under = (node: AXNode): AXNode[] => [node, ...(node.childIds ?? []).flatMap((id) => under(state.tree.find((n) => n.nodeId === id)!))]
          return { nodes: root ? under(root) : [] }
        }
        return state.undrawn ? state.undrawn.then(answer) : answer()
      }
      case 'Runtime.enable':
      case 'Log.enable':
        // What the page logged before: Chrome hands it over when the domain is turned on, before it answers.
        for (const [event, logged] of state.logged) if (event.split('.')[0] === method.split('.')[0]) peer.emit(event, logged, sessionId)
        return {}
      case 'Network.getResponseBody': {
        const body = state.bodies[params.requestId]
        if (!body) throw new Error('No resource with given identifier found')
        return body
      }
      case 'DOM.getContentQuads':
        return { quads: [[10, 20, 30, 20, 30, 40, 10, 40]] }
      case 'DOM.resolveNode':
        return { object: { objectId: `obj-${params.backendNodeId}` } }
      case 'DOM.describeNode':
        return { node: { backendNodeId: Number(String(params.objectId).split('-')[1]) } }
      case 'DOMSnapshot.captureSnapshot':
        return snapshotOf(state.boxes)
      case 'Runtime.callFunctionOn':
        if (String(params.functionDeclaration).includes("closest('[draggable=true]')")) return { result: { value: state.draggable } }
        if (String(params.functionDeclaration).includes('new DataTransfer')) return { result: { value: true } }
        if (String(params.functionDeclaration).includes('scrollBy')) return { result: { value: params.arguments?.[0]?.value === 'into view' ? 'Brought the element into view.' : 'Scrolled the element: now 80–180 px of 1,000.' } }
        if (String(params.functionDeclaration).includes('const el = this === globalThis')) return { result: { value: state.evalResult } }
        if (String(params.functionDeclaration).includes('elementFromPoint')) return { result: { value: state.cover } }
        if (String(params.functionDeclaration).includes('this.checked')) return { result: { value: state.checked } }
        return { result: { value: state.callResult } }
      case 'Input.dispatchMouseEvent':
        if (params.type === 'mouseReleased' && state.dialog) {
          // The click opens a dialog, and its own call waits for the dialog to close.
          state.dialogOpen = true
          peer.emit('Page.javascriptDialogOpening', { ...state.dialog, url: state.url, hasBrowserHandler: true }, sessionId)
          return 'never'
        }
        if (params.type === 'mouseReleased' && state.download) {
          // A link to a file: Chrome pauses its response for Kothar, as Fetch.enable asked.
          const { name } = state.download
          // As in Chrome, the click's request is told of first; it ends once Kothar takes the file off it.
          peer.emit('Network.requestWillBeSent', { requestId: 'D1', type: 'Document' }, sessionId)
          setTimeout(() => peer.emit('Fetch.requestPaused', { requestId: 'D1', request: { url: `https://shop.test/files/${name}?sig=x` }, resourceType: 'Document', responseStatusCode: 200, responseHeaders: [{ name: 'Content-Disposition', value: `attachment; filename="${name}"` }] }, sessionId), 1)
        }
        if (params.type === 'mouseReleased' && state.checked === false) state.tree = pageTree('Shop', 0, true)
        return {}
      case 'Fetch.failRequest':
        peer.emit('Network.loadingFailed', { requestId: params.requestId }, sessionId)
        return {}
      case 'Fetch.getResponseBody':
        return { body: Buffer.from(state.download?.body ?? '').toString('base64'), base64Encoded: true }
      case 'Page.handleJavaScriptDialog':
        if (!state.dialogOpen) throw new Error('No dialog is showing')
        state.dialogOpen = false
        state.dialog = undefined
        state.tree = pageTree('Deleted')
        peer.emit('Page.javascriptDialogClosed', { result: params.accept, userInput: params.promptText ?? '' }, sessionId)
        return {}
      case 'Page.captureScreenshot':
        return { data: 'aW1hZ2U=' }
      case 'Page.getLayoutMetrics':
        return {
          cssContentSize: { width: 800, height: state.pageHeight },
          cssVisualViewport: { pageX: 0, pageY: 100, clientWidth: 800, clientHeight: 600 },
          cssLayoutViewport: { pageX: 0, pageY: 100, clientWidth: 800, clientHeight: 600 },
          visualViewport: { clientWidth: 800 * state.dpr },
        }
      case 'DOM.getBoxModel':
        return { model: { border: [10, 20, 30, 20, 30, 40, 10, 40] } }
      case 'Runtime.getHeapUsage':
        peer.emit('Runtime.consoleAPICalled', { type: 'log' }, sessionId)
        return { usedSize: 'x'.repeat(CDP_RESULT_CHARS + 100) }
      default:
        return {}
    }
  })
  cleanups.push(browser.close)
  const asked: ExtensionPermissionRequest[] = []
  const changes: (boolean | undefined)[] = []
  const activity: string[] = []
  const host = {
    requestPermission: async (_chatId: string, request: ExtensionPermissionRequest, options?: { changes?: boolean }) => {
      asked.push(request)
      changes.push(options?.changes)
      return { allow: more.ask ? await more.ask(request) : true, rule: 'You' }
    },
  } as unknown as ExtensionHost
  const made = createBrowserTools({
    host: () => host,
    spaceIdOf: (chatId) => (chatId === 'nowhere' ? undefined : 'space'),
    endpointOf: async () => browser.endpoint,
    activity: (_chatId, title) => void activity.push(title),
    ready: () => true,
    settleMs: 10,
    ...(more.readyCapMs !== undefined && { readyCapMs: more.readyCapMs }),
    downloadsDir: () => more.downloads,
    foldersOf: () => more.folders ?? [],
    ...(more.intercept !== undefined && { intercept: () => more.intercept! }),
  })
  cleanups.push(made.stop)
  const values = { askEachAction: false, ...more.values }
  const call = async (name: string, input: Record<string, unknown> = {}, chatId = 'space') => {
    const tool = made.tools.find((t) => t.name === name) as ExtensionTool
    return tool.run(input, { caller: { id: chatId } as never, values, host }) as Promise<unknown>
  }
  const sent = (method: string) => browser.peer.calls.filter((c) => c.method === method)
  return { state, peer: browser.peer as Peer, call, sent, asked, changes, activity, tools: made.tools, keptTabs: made.keptTabs }
}

describe('browser tools', () => {
  it('opens a page in the chat’s blank tab, waits for it to load and returns its snapshot', async () => {
    const t = await setup()
    const text = String(await t.call('browser_open', { url: 'shop.test' }))
    expect(t.sent('Page.navigate')).toEqual([{ method: 'Page.navigate', params: { url: 'https://shop.test' }, sessionId: 'S1' }])
    expect(text).toBe(
      [
        'Tab: Shop — https://shop.test',
        '- heading 1 "Shop"',
        '- link "Docs" [e1] /docs',
        '- textbox "Search" [e2]',
        '- checkbox "Remember me" [e3]',
        '- button "Go" [e4]',
      ].join('\n'),
    )
    expect(t.activity).toEqual(['browser_open: shop.test'])
    await expect(t.call('browser_open', { url: ' ' })).rejects.toThrow('Give a URL')
    await expect(t.call('browser_open', { url: 'forward' })).rejects.toThrow('no page to go forward')
    await expect(t.call('browser_open', { url: 'x' }, 'nowhere')).rejects.toThrow('This chat has no browser')
  })

  it('opens local addresses (dev servers) over http, and the rest over https unless a scheme is given', async () => {
    const cases: [string, string][] = [
      ['localhost:3000', 'http://localhost:3000'],
      ['localhost', 'http://localhost'],
      ['127.0.0.1:8080/x?y=1', 'http://127.0.0.1:8080/x?y=1'],
      ['[::1]:5173/', 'http://[::1]:5173/'],
      ['0.0.0.0:4000', 'http://0.0.0.0:4000'],
      ['printer.local', 'http://printer.local'],
      ['app.localhost:3000/', 'http://app.localhost:3000/'],
      ['example.com', 'https://example.com'],
      ['localhost.example.com', 'https://localhost.example.com'],
      ['example.com:8443/a', 'https://example.com:8443/a'],
      ['http://example.com', 'http://example.com'],
      ['https://localhost:3000', 'https://localhost:3000'],
      ['about:blank', 'about:blank'],
      ['data:text/html,hi', 'data:text/html,hi'],
      ['file:///tmp/a.html', 'file:///tmp/a.html'],
    ]
    for (const [given, wanted] of cases) expect(addressOf(given), given).toBe(wanted)
    const t = await setup()
    await t.call('browser_open', { url: 'localhost:3000' })
    expect(t.sent('Page.navigate')[0]!.params).toEqual({ url: 'http://localhost:3000' })
  })

  it("reads a page once it's ready, not when a request it holds open (a long poll) ends", async () => {
    const t = await setup()
    const began = Date.now()
    t.state.hold = true
    const text = String(await t.call('browser_open', { url: 'chat.test' }))
    expect(text).toContain('Tab: Shop')
    expect(text).not.toContain('still loading')
    // Well inside its 30 seconds: the open request stops counting after a second.
    expect(Date.now() - began).toBeLessThan(5000)
  })

  it('reads a page still streaming in (it never says it is ready) soon after it arrived, not when the load times out', async () => {
    const t = await setup({ readyCapMs: 50 })
    t.state.stream = true
    const began = Date.now()
    const text = String(await t.call('browser_open', { url: 'stream.test' }))
    expect(text).toContain('Tab: Shop')
    expect(text).not.toContain('still loading')
    expect(Date.now() - began).toBeLessThan(5000)
  })

  it('finds text on the page: the lines that hold it with their refs, or the ref of the control they sit in', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    const node = (nodeId: string, parentId: string | undefined, role: string, name: string, backend: number, props: Record<string, unknown> = {}, childIds: string[] = []) => ({
      nodeId,
      ...(parentId && { parentId }),
      role: { value: role },
      name: { value: name },
      properties: Object.entries(props).map(([n, value]) => ({ name: n, value: { value } })),
      childIds,
      backendDOMNodeId: backend,
    })
    t.state.tree = [
      node('1', undefined, 'RootWebArea', 'Shop', 21, {}, ['2', '3', '5']),
      node('2', '1', 'button', 'Add to cart', 22, { focusable: true }),
      node('3', '1', 'dialog', 'Your cart', 23, { focusable: true }, ['4']),
      node('4', '3', 'heading', 'Cart total: $5', 24, { level: 2 }),
      node('5', '1', 'heading', 'Shopping', 25, { level: 1 }),
    ] as AXNode[]
    const text = String(await t.call('browser_find', { text: '  CART ' }))
    expect(text).toBe(
      ['Tab: Shop — https://shop.test/', '3 lines with "CART":', '- button "Add to cart" [e5]', '- dialog "Your cart" [e6]', '- heading 2 "Cart total: $5" (in e6)'].join('\n'),
    )
    // The refs it gives work.
    await t.call('browser_act', { ref: 'e5', action: 'click' })
    expect(String(await t.call('browser_find', { text: 'checkout' }))).toBe('Tab: Shop — https://shop.test/\nNo "checkout" on the page.')
    // A role isn't a ref: "[e5]" isn't searched.
    expect(String(await t.call('browser_find', { text: 'e5' }))).toContain('No "e5"')
    await expect(t.call('browser_find', { text: ' ' })).rejects.toThrow('Give the text to find')
  })

  it("reads the tab's console only once asked, with what the page logged before, and starts over on a new page", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    // Nothing is watched or turned on until an agent asks.
    expect(t.sent('Runtime.enable')).toEqual([])
    expect(t.sent('Kothar.watchEvents')).toEqual([])
    t.state.logged = [
      ['Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'Loaded' }, { type: 'number', value: 3 }, { type: 'object', preview: { properties: [{ name: 'a', type: 'number', value: '1' }, { name: 'b', type: 'string', value: 'x' }] } }], stackTrace: { callFrames: [{ url: 'https://shop.test/app.js', lineNumber: 11 }] } }],
      ['Runtime.exceptionThrown', { exceptionDetails: { text: 'Uncaught', url: 'https://shop.test/app.js', lineNumber: 40, exception: { type: 'object', subtype: 'error', description: "TypeError: Cannot read properties of undefined (reading 'id')\n    at load (app.js:41)" } } }],
      ['Log.entryAdded', { entry: { level: 'error', source: 'network', text: 'Failed to load resource: the server responded with a status of 404 ()', url: 'https://cdn.test/x.js' } }],
      ['Runtime.consoleAPICalled', { type: 'warning', args: [{ type: 'string', value: 'Slow' }] }],
    ]
    const text = String(await t.call('browser_console'))
    expect(t.sent('Kothar.watchEvents')[0]).toMatchObject({ params: { methods: ['Runtime.consoleAPICalled', 'Runtime.exceptionThrown', 'Log.entryAdded'] }, sessionId: 'S1' })
    expect(text).toBe(
      [
        'Tab: Shop — https://shop.test/',
        'Console messages (4):',
        '[log] Loaded 3 {a: 1, b: "x"}  (/app.js:12)',
        "[error] Uncaught TypeError: Cannot read properties of undefined (reading 'id')  (/app.js:41)",
        '[warning] Slow',
        // Chrome's own lines come after the page's, as each domain hands over its own.
        '[error] Failed to load resource: the server responded with a status of 404 ()  (https://cdn.test/x.js)',
      ].join('\n'),
    )
    // Later messages come as they're logged; turned on once.
    t.peer.emit('Runtime.consoleAPICalled', { type: 'error', args: [{ type: 'string', value: 'Save failed' }] }, 'S1')
    await until(async () => String(await t.call('browser_console', { level: 'error' })).includes('Save failed'))
    const errors = String(await t.call('browser_console', { level: 'error', limit: 2 }))
    expect(errors).toContain('Console errors (the last 2 of 3):')
    expect(errors).not.toContain('Slow')
    expect(String(await t.call('browser_console', { level: 'warning' }))).toContain('[warning] Slow')
    expect(t.sent('Runtime.enable')).toHaveLength(1)
    // console.clear() clears it, as does a new page.
    t.peer.emit('Runtime.consoleAPICalled', { type: 'clear', args: [] }, 'S1')
    await until(async () => String(await t.call('browser_console')).includes('No console messages'))
    t.peer.emit('Runtime.consoleAPICalled', { type: 'log', args: [{ type: 'string', value: 'Old page' }] }, 'S1')
    await until(async () => String(await t.call('browser_console')).includes('Old page'))
    t.state.logged = []
    await t.call('browser_open', { url: 'https://shop.test/next' })
    expect(String(await t.call('browser_console'))).toContain('No console messages since the page loaded.')
  })

  it("lists the tab's requests once asked, after the page's earlier ones, and gives one in full with its body", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    expect(t.sent('Kothar.watchEvents')).toEqual([])
    t.state.earlier = [
      { url: 'https://shop.test/', type: 'navigation', status: 200, ms: 80, size: 2048 },
      { url: 'https://shop.test/app.js', type: 'script', status: 200, ms: 12, size: 0 },
    ]
    const first = String(await t.call('browser_network'))
    expect(t.sent('Kothar.watchEvents')[0]).toMatchObject({ params: { methods: ['Network.responseReceived', 'Network.webSocketCreated', 'Network.webSocketClosed'] } })
    expect(first).toContain("From the page's timing list, before recording began (no method or body):\nr1 200 Document / · 80 ms · 2.0 kB\nr2 200 Script /app.js · 12 ms")
    const emit = (method: string, params: object) => t.peer.emit(method, params, 'S1')
    emit('Network.requestWillBeSent', { requestId: 'a', loaderId: 'L1', type: 'Fetch', timestamp: 10, request: { url: 'https://shop.test/api/cart', method: 'POST', postData: '{"id":7}' } })
    emit('Network.responseReceived', { requestId: 'a', type: 'Fetch', response: { status: 500, statusText: 'Internal Server Error', mimeType: 'application/json' } })
    emit('Network.loadingFinished', { requestId: 'a', timestamp: 10.25, encodedDataLength: 31 })
    emit('Network.requestWillBeSent', { requestId: 'b', loaderId: 'L1', type: 'XHR', timestamp: 11, request: { url: 'https://api.other.test/poll', method: 'GET' } })
    emit('Network.requestWillBeSent', { requestId: 'c', loaderId: 'L1', type: 'Script', timestamp: 11, request: { url: 'https://cdn.test/x.js', method: 'GET' } })
    emit('Network.loadingFailed', { requestId: 'c', timestamp: 11.1, errorText: 'net::ERR_NAME_NOT_RESOLVED' })
    emit('Network.webSocketCreated', { requestId: 'd', url: 'wss://shop.test/live' })
    t.state.bodies.a = { body: '{"error":"cart is locked"}', base64Encoded: false }
    await until(async () => String(await t.call('browser_network')).includes('wss://'))
    const list = String(await t.call('browser_network'))
    expect(list).toContain(
      ['Recorded since:', 'r3 POST 500 Fetch /api/cart · 250 ms · 31 B', 'r4 GET pending XHR https://api.other.test/poll', 'r5 GET failed: net::ERR_NAME_NOT_RESOLVED Script https://cdn.test/x.js · 100 ms', 'r6 GET pending WebSocket wss://shop.test/live'].join('\n'),
    )
    expect(list).toContain('Network requests (6):')
    const failed = String(await t.call('browser_network', { failed: true }))
    expect(failed).toContain('Network failed requests (2):')
    expect(failed).not.toContain('/poll')
    expect(String(await t.call('browser_network', { filter: 'CDN' }))).toMatch(/\(1\):\nRecorded since:|\(1\):\nr5/)
    expect(String(await t.call('browser_network', { request: 'r3' }))).toBe(
      ['Tab: Shop — https://shop.test/', 'r3 POST https://shop.test/api/cart', '500 Internal Server Error · Fetch · application/json · 250 ms · 31 B', 'Sent: {"id":7}', 'Body:', '{"error":"cart is locked"}'].join('\n'),
    )
    expect(String(await t.call('browser_network', { request: 'r1' }))).toContain('Not kept: it came before recording began')
    expect(String(await t.call('browser_network', { request: 'r4' }))).toContain('Body:\nNot yet: still loading.')
    await expect(t.call('browser_network', { request: 'r99' })).rejects.toThrow('No request r99')
    // Bodies are read only when one request is asked for.
    expect(t.sent('Network.getResponseBody')).toHaveLength(1)
    // A new page: the old page's requests go.
    t.state.earlier = []
    await t.call('browser_open', { url: 'https://shop.test/next' })
    expect(String(await t.call('browser_network'))).toContain('No requests since the page loaded.')
  })

  it('opens an address on the same page (only its #part changes) without waiting for a load that never comes', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    const began = Date.now()
    t.state.noLoad = true
    expect(String(await t.call('browser_open', { url: 'https://shop.test/#reviews' }))).toContain('Tab: Shop')
    expect(Date.now() - began).toBeLessThan(5000)
  })

  it('on a big page, reads again only the parts the page says changed, not the whole tree', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    // A page big enough to keep (1,506 nodes). It was too small to watch when last read whole, so it's watched from
    // the whole read after the one that finds it big.
    t.state.tree = pageTree('Shop', 1500)
    t.state.changed = []
    await t.call('browser_snapshot')
    await t.call('browser_snapshot')
    const whole = t.sent('Accessibility.getFullAXTree').length
    // Nothing changed: the kept tree, with no tree from Chrome at all.
    expect(String(await t.call('browser_snapshot', { changes: true }))).toContain('Nothing on the page changed.')
    // The checkbox (element 5) was ticked: only its own node is read again (how 2, alone).
    t.state.tree = pageTree('Shop', 1500, true)
    t.state.changed = [[5, 2]]
    const changed = String(await t.call('browser_snapshot', { changes: true }))
    expect(changed).toContain('+- checkbox "Remember me" [checked] [e3]')
    expect(changed).toContain('1 gone')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole)
    expect(t.sent('Accessibility.getPartialAXTree').map((c) => c.params.backendNodeId)).toEqual([5])
    // A node the kept tree never had: read whole again.
    t.state.changed = [[99999, 0]]
    await t.call('browser_snapshot')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole + 1)
  })

  it('cuts a huge page and says how to read the rest, which any one element past the cut still is', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    // The usual five elements, then more links than one read shows; the last is element 70,000.
    const [root, ...rest] = pageTree('Shop')
    const links = Array.from({ length: MAX_NODES + 1000 }, (_, i): AXNode => ({ nodeId: `x${i}`, parentId: '1', role: { value: 'link' }, name: { value: `More ${i}` }, properties: [], childIds: [], backendDOMNodeId: 100 + i }))
    links.at(-1)!.backendDOMNodeId = 70_000
    t.state.tree = [{ ...root!, childIds: [...root!.childIds!, ...links.map((n) => n.nodeId)] }, ...rest, ...links]
    t.state.selectors['#last'] = 70_000
    t.state.changed = []
    const read = String(await t.call('browser_snapshot'))
    expect(read.split('\n').slice(0, 3)).toEqual(['Tab: Shop — https://shop.test/', CUT_NOTE, '- heading 1 "Shop"'])
    // The page's own node and the first MAX_NODES - 1 after it.
    expect(read).toContain(`[${(MAX_NODES - 1 - read.split('\n').filter((line) => line.startsWith('- ')).length).toLocaleString()} more lines`)
    const last = String(await t.call('browser_snapshot', { selector: '#last' }))
    expect(last).toContain(`link "More ${links.length - 1}" [e`)
    expect(last).not.toContain(CUT_NOTE)
    const ref = /\[(e\d+)\]/.exec(last)![1]
    // What a read shows is kept: nothing changed, so nothing is read from Chrome, and it still says it's cut.
    await t.call('browser_snapshot')
    const whole = t.sent('Accessibility.getFullAXTree').length
    expect(String(await t.call('browser_find', { text: 'remember' }))).toMatch(/\nCut after [^]*1 line with "remember"/)
    expect(String(await t.call('browser_snapshot', { changes: true }))).toContain('Nothing on the page changed.')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole)
    // A ref from past the cut works, however many reads later.
    expect(String(await t.call('browser_snapshot', { ref }))).toContain(`More ${links.length - 1}`)
  }, 20_000)

  it("doesn't wait on a page Chrome isn't drawing (a background tab): it reads it whole, until Chrome draws it again", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.tree = pageTree('Shop', 1500)
    t.state.changed = []
    await t.call('browser_snapshot')
    await t.call('browser_snapshot')
    let draw!: () => void
    t.state.undrawn = new Promise<void>((resolve) => (draw = resolve))
    const whole = t.sent('Accessibility.getFullAXTree').length
    // The checkbox's label (element 5) changed, which needs its part read whole (how 0): Chrome won't answer while the
    // tab isn't drawn, so the page is read whole, well before the call's own 30 s.
    t.state.tree = pageTree('Shop', 1500, true)
    t.state.changed = [[5, 0]]
    const began = Date.now()
    expect(String(await t.call('browser_snapshot'))).toContain('checkbox "Remember me" [checked]')
    expect(Date.now() - began).toBeLessThan(5000)
    expect(t.sent('Accessibility.queryAXTree')).toHaveLength(1)
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole + 1)
    // Still not drawn: the next such part is read whole at once, with no query left waiting on Chrome.
    t.state.changed = [[5, 0]]
    await t.call('browser_snapshot')
    expect(t.sent('Accessibility.queryAXTree')).toHaveLength(1)
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole + 2)
    // A part read alone needs no query, so it's still read on its own.
    t.state.changed = [[5, 2]]
    await t.call('browser_snapshot')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(whole + 2)
    // Drawn again: Chrome answers the query it held, late, so the page still counts as undrawn; the next read that
    // needs a query reads whole at once and asks again, which is answered at once, so the read after that is in parts.
    t.state.undrawn = undefined
    draw()
    await until(async () => {
      t.state.changed = [[5, 0]]
      const before = t.sent('Accessibility.getFullAXTree').length
      await t.call('browser_snapshot')
      return t.sent('Accessibility.getFullAXTree').length === before
    })
    expect(t.sent('Accessibility.queryAXTree').length).toBeGreaterThan(2)
  })

  it("reads a big cross-site frame again only where it changed, as the page's own document is", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    await frameIn(t)
    // The frame's document is big enough to keep (1,503 nodes), and watched.
    const more = Array.from({ length: 1500 }, (_, i): AXNode => ({ nodeId: `m${i}`, parentId: '1', role: { value: 'link' }, name: { value: `Plan ${i}` }, properties: [{ name: 'focusable', value: { value: true } }], childIds: [], backendDOMNodeId: 1000 + i }))
    const frame = t.state.frame!
    frame.tree = [{ ...frame.tree[0]!, childIds: [...frame.tree[0]!.childIds!, ...more.map((n) => n.nodeId)] }, ...frame.tree.slice(1), ...more]
    frame.changed = []
    await t.call('browser_snapshot')
    await t.call('browser_snapshot')
    const inFrame = (method: string) => t.sent(method).filter((c) => c.sessionId === 'C1')
    const whole = inFrame('Accessibility.getFullAXTree').length
    // Kothar's own reads ask the extension to trim the tree.
    expect(inFrame('Accessibility.getFullAXTree').at(-1)!.params).toMatchObject({ kotharTrim: true })
    // Nothing changed in it: no tree from it at all.
    expect(String(await t.call('browser_snapshot', { changes: true }))).toContain('Nothing on the page changed.')
    expect(inFrame('Accessibility.getFullAXTree')).toHaveLength(whole)
    // Its Pay now button (element 5) was renamed: only that node is read again (how 2, alone).
    frame.tree = frame.tree.map((n) => (n.backendDOMNodeId === 5 ? { ...n, name: { value: 'Pay £12 now' } } : n))
    frame.changed = [[5, 2]]
    const changed = String(await t.call('browser_snapshot', { changes: true }))
    expect(changed).toMatch(/\+ {2}- button "Pay £12 now" \[e\d+\]/)
    expect(changed).toContain('1 gone')
    expect(inFrame('Accessibility.getFullAXTree')).toHaveLength(whole)
    expect(inFrame('Accessibility.getPartialAXTree').map((c) => c.params.backendNodeId)).toEqual([5])
    // A node its kept tree never had: it's read whole again.
    frame.changed = [[99999, 0]]
    await t.call('browser_snapshot')
    expect(inFrame('Accessibility.getFullAXTree')).toHaveLength(whole + 1)
  })

  it('pages a long snapshot with a cursor, and gives only what changed when asked', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.tree = pageTree('Shop', 600)
    const first = String(await t.call('browser_snapshot'))
    const cursor = Number(/browser_snapshot with cursor (\d+)\]$/.exec(first)![1])
    expect(first.length).toBeLessThan(12_500)
    const rest = String(await t.call('browser_snapshot', { cursor }))
    expect(rest).toContain('More 599')
    expect(rest).not.toContain('more lines')
    expect(String(await t.call('browser_snapshot', { changes: true }))).toContain('Nothing on the page changed.')
    t.state.tree = pageTree('Shop', 601)
    expect(String(await t.call('browser_snapshot', { changes: true }))).toBe('Tab: Shop — https://shop.test/\nChanged (+ new lines):\n+- link "More 600" [e605] /600')
  })

  it('pages later parts of a long snapshot from the first read, not a new one, until the page changes', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.tree = pageTree('Shop', 1200)
    const first = String(await t.call('browser_snapshot'))
    const reads = t.sent('Accessibility.getFullAXTree').length
    const cursor = Number(/browser_snapshot with cursor (\d+)\]$/.exec(first)![1])
    // The page grows meanwhile (a live feed): the next part is still cut from the same read, so nothing shifts.
    t.state.tree = pageTree('Shop', 1300)
    t.state.title = 'Feed'
    const second = String(await t.call('browser_snapshot', { cursor }))
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(reads)
    expect(second.startsWith('Tab: Shop — ')).toBe(true)
    expect(second).toContain(`More ${cursor - 5}`)
    // Acting on the page reads it again, and later parts come from that read.
    await t.call('browser_act', { ref: 'e1', action: 'hover' })
    const afterAct = t.sent('Accessibility.getFullAXTree').length
    expect(afterAct).toBe(reads + 1)
    expect(String(await t.call('browser_snapshot', { cursor })).startsWith('Tab: Feed — ')).toBe(true)
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(afterAct)
    // So does a new page: an old cursor never reaches into the last page's read.
    t.peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://shop.test/next' } }, 'S1')
    t.state.title = 'Next'
    // A call's answer comes after the event sent before it.
    await t.call('browser_cdp', { method: 'DOM.getDocument' })
    const next = String(await t.call('browser_snapshot', { cursor: 3 }))
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(afterAct + 1)
    expect(next.startsWith('Tab: Next — ')).toBe(true)
  })

  it('clicks an element in the middle of it, in its own session, and returns what changed', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    const text = String(await t.call('browser_act', { ref: 'e3', action: 'click' }))
    const mouse = t.sent('Input.dispatchMouseEvent').map((c) => [c.params.type, c.params.x, c.params.y, c.sessionId])
    expect(mouse).toEqual([
      ['mouseMoved', 20, 30, 'S1'],
      ['mousePressed', 20, 30, 'S1'],
      ['mouseReleased', 20, 30, 'S1'],
    ])
    expect(t.sent('DOM.scrollIntoViewIfNeeded')[0]!.params).toEqual({ backendNodeId: 5 })
    expect(text).toContain('Changed (+ new lines, 1 gone):\n+- checkbox "Remember me" [checked] [e3]')
    await expect(t.call('browser_act', { ref: 'e99', action: 'click' })).rejects.toThrow('No element e99')
    await expect(t.call('browser_act', { action: 'click' })).rejects.toThrow('Give the ref')
  })

  it('says when a click opens a dialog instead of hanging, and answers it with accept or dismiss', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.dialog = { type: 'prompt', message: 'Name the copy' }
    const began = Date.now()
    const text = String(await t.call('browser_act', { ref: 'e4', action: 'click' }))
    expect(Date.now() - began).toBeLessThan(3000)
    expect(text).toBe(
      'Tab: Shop — https://shop.test/\nThe page opened a prompt dialog: "Name the copy". The page is paused until it\'s answered: browser_act with action accept (value: the text to enter) or dismiss.',
    )
    // While it's open nothing that needs the page is sent: each would wait for the dialog.
    const reads = t.sent('Accessibility.getFullAXTree').length
    expect(String(await t.call('browser_snapshot'))).toContain('prompt dialog')
    expect(String(await t.call('browser_snapshot', { changes: true }))).toContain('prompt dialog')
    await expect(t.call('browser_screenshot')).rejects.toThrow('prompt dialog')
    await expect(t.call('browser_cdp', { method: 'DOM.getDocument' })).rejects.toThrow('prompt dialog')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(reads)
    expect(t.sent('Page.captureScreenshot')).toEqual([])
    const after = String(await t.call('browser_act', { action: 'accept', value: 'Copy 2' }))
    expect(t.sent('Page.handleJavaScriptDialog')[0]!.params).toEqual({ accept: true, promptText: 'Copy 2' })
    expect(after).toContain('heading 1 "Deleted"')
    await expect(t.call('browser_act', { action: 'dismiss' })).rejects.toThrow('No dialog is open')
  })

  it('says what covers an element instead of clicking the cover', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.cover = '<div#cookies.banner> "We use cookies"'
    await expect(t.call('browser_act', { ref: 'e4', action: 'click' })).rejects.toThrow(
      'e4 is covered by <div#cookies.banner> "We use cookies", which would take the click: close it or scroll it away first, or focus e4 and press Enter',
    )
    expect(t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mousePressed')).toEqual([])
    // The hit test runs at the point the click would go to.
    expect(t.sent('Runtime.callFunctionOn').at(-1)!.params.arguments).toEqual([{ value: 20 }, { value: 30 }])
    t.state.cover = null
    await t.call('browser_act', { ref: 'e4', action: 'click' })
    expect(t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mousePressed')).toHaveLength(1)
  })

  it('checks only what is unchecked, selects an option, and presses keys', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.checked = true
    await t.call('browser_act', { ref: 'e3', action: 'check' })
    expect(t.sent('Input.dispatchMouseEvent')).toEqual([])
    t.state.callResult = 'Canada'
    await t.call('browser_act', { ref: 'e2', action: 'select', value: 'Canada' })
    expect(t.sent('Runtime.callFunctionOn').at(-1)!.params).toMatchObject({ objectId: 'obj-4', arguments: [{ value: 'Canada' }] })
    t.state.callResult = null
    await expect(t.call('browser_act', { ref: 'e2', action: 'select', value: 'Mars' })).rejects.toThrow('No option "Mars"')
    await t.call('browser_act', { action: 'press', value: 'Control+a' })
    await t.call('browser_act', { ref: 'e2', action: 'press', value: 'Enter' })
    const keys = t.sent('Input.dispatchKeyEvent').map((c) => [c.params.type, c.params.key, c.params.modifiers, c.params.text])
    expect(keys).toEqual([
      ['rawKeyDown', 'a', 2, undefined],
      ['keyUp', 'a', 2, undefined],
      ['keyDown', 'Enter', 0, '\r'],
      ['keyUp', 'Enter', 0, undefined],
    ])
    expect(t.sent('DOM.focus')[0]!.params).toEqual({ backendNodeId: 4 })
    await expect(t.call('browser_act', { action: 'press', value: 'Hyper+x' })).rejects.toThrow('Unknown modifier')
  })

  it('asks the user before each upload, and uploads nothing they refuse', async () => {
    const t = await setup({ ask: (r) => !r.summary.includes('secret') })
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_act', { ref: 'e2', action: 'upload', files: ['/work/cv.pdf'] })
    expect(t.asked.at(-1)).toMatchObject({ name: 'browser_upload', summary: 'Browser: upload /work/cv.pdf to https://shop.test/' })
    expect(t.sent('DOM.setFileInputFiles')[0]!.params).toEqual({ files: ['/work/cv.pdf'], backendNodeId: 4 })
    await expect(t.call('browser_act', { ref: 'e2', action: 'upload', files: ['/home/secret'] })).rejects.toThrow('said no')
    await expect(t.call('browser_act', { ref: 'e2', action: 'upload', files: ['relative.txt'] })).rejects.toThrow('absolute paths')
    expect(t.sent('DOM.setFileInputFiles')).toHaveLength(1)
  })

  it('types into a field, replacing what was there, and submits', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_type', { ref: 'e2', text: 'shoes', submit: true })
    const order = t.peer.calls.map((c) => c.method).filter((m) => ['DOM.focus', 'Runtime.callFunctionOn', 'Input.insertText', 'Input.dispatchKeyEvent'].includes(m))
    expect(order).toEqual(['DOM.focus', 'Runtime.callFunctionOn', 'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent', 'Input.insertText', 'Input.dispatchKeyEvent', 'Input.dispatchKeyEvent'])
    expect(t.sent('Input.insertText')[0]!.params).toEqual({ text: 'shoes' })
    await t.call('browser_type', { ref: 'e2', text: ' more', append: true })
    expect(t.sent('Input.insertText')).toHaveLength(2)
    expect(t.sent('Runtime.callFunctionOn')).toHaveLength(1)
  })

  it('lists, switches and closes tabs, each chat keeping its own', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    // Another chat in the space gets a tab of its own, not this one's.
    await t.call('browser_open', { url: 'https://other.test/' }, 'worker')
    expect(t.sent('Target.createTarget')).toHaveLength(1)
    expect(t.sent('Page.navigate').map((c) => c.sessionId)).toEqual(['S1', 'S2'])
    const list = String(await t.call('browser_tabs', { action: 'list' }))
    expect(list.split('\n')).toHaveLength(2)
    expect(list).toMatch(/^t1: \(yours\) /)
    expect(list.split('\n')[1]).toMatch(/^t2: \(another chat's\) /)
    await t.call('browser_open', { url: 'https://third.test/', newTab: true })
    expect(String(await t.call('browser_tabs', { action: 'list' })).split('\n')[2]).toMatch(/^t3: \(yours\) /)
    // Switching makes t1 this chat's tab and nothing more: it isn't brought forward in the user's Chrome.
    await t.call('browser_tabs', { action: 'switch', tab: 't1' })
    expect(t.sent('Target.activateTarget')).toHaveLength(0)
    expect(String(await t.call('browser_tabs', { action: 'list' })).split('\n')[0]).toMatch(/^t1: \(yours\) /)
    await t.call('browser_tabs', { action: 'close', tab: 't3' })
    expect(t.sent('Target.closeTarget')[0]!.params).toEqual({ targetId: 'T3' })
    await expect(t.call('browser_tabs', { action: 'switch', tab: 't7' })).rejects.toThrow('No tab t7')
  })

  it('lets go of what it kept for a tab closed some other way (by the user, or the page)', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_open', { url: 'https://other.test/' }, 'worker')
    await t.call('browser_snapshot', {}, 'worker')
    expect(await t.keptTabs('space')).toBe(2)
    // A frame's session going isn't the tab going.
    t.peer.emit('Target.detachedFromTarget', { sessionId: 'C9' }, 'S2')
    t.peer.emit('Target.detachedFromTarget', { sessionId: 'S2', targetId: 'T2' })
    await until(async () => (await t.keptTabs('space')) === 1)
    expect(String(await t.call('browser_snapshot'))).toContain('Tab: ')
    expect(await t.keptTabs('space')).toBe(1)
  })

  it("a click that downloads a file saves it in the space's downloads folder and says where, with nothing brought forward", async () => {
    const downloads = join(realpathSync(mkdtempSync(join(tmpdir(), 'kothar-tools-dl-'))), 'downloads')
    cleanups.push(() => rmSync(dirname(downloads), { recursive: true, force: true }))
    const t = await setup({ downloads })
    await t.call('browser_open', { url: 'https://shop.test/' })
    // Every tab is set up quiet on its own session.
    expect(t.sent('Emulation.setFocusEmulationEnabled')[0]).toMatchObject({ params: { enabled: true }, sessionId: 'S1' })
    expect(t.sent('Fetch.enable')[0]).toMatchObject({ sessionId: 'S1' })
    t.state.download = { name: 'report.pdf', body: '%PDF-1' }
    const text = String(await t.call('browser_act', { ref: 'e1', action: 'click' }))
    expect(readFileSync(join(downloads, 'report.pdf'), 'utf8')).toBe('%PDF-1')
    expect(text).toContain(`Downloaded report.pdf from https://shop.test/files/report.pdf: saved to ${join(downloads, 'report.pdf')} (6 bytes).`)
    expect(t.sent('Fetch.failRequest')).toHaveLength(1)
    expect(t.sent('Target.activateTarget')).toHaveLength(0)
    expect(t.sent('Page.bringToFront')).toHaveLength(0)
  })

  it("names tabs by ids that stay put when another chat's tab closes ahead of them", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' }, 'worker')
    await t.call('browser_open', { url: 'https://other.test/' })
    await t.call('browser_open', { url: 'https://third.test/', newTab: true })
    const before = String(await t.call('browser_tabs', { action: 'list' })).split('\n')
    expect(before.map((l) => l.split(':')[0])).toEqual(['t1', 't2', 't3'])
    // The other chat closes its tab, the first in the list: everything after it moves up, but keeps its id.
    await t.call('browser_tabs', { action: 'close', tab: 't1' }, 'worker')
    const after = String(await t.call('browser_tabs', { action: 'list' })).split('\n')
    expect(after.map((l) => l.split(':')[0])).toEqual(['t2', 't3'])
    // So the id this chat read earlier still closes the tab it meant, not its neighbour; a bare number means the same.
    await t.call('browser_tabs', { action: 'close', tab: '3' })
    expect(t.sent('Target.closeTarget').at(-1)!.params).toEqual({ targetId: 'T3' })
    await expect(t.call('browser_tabs', { action: 'switch', tab: 't1' })).rejects.toThrow('No tab t1')
  })

  it('runs two chats side by side in one space, each on its own tab, and keeps them off each other’s', async () => {
    const t = await setup()
    // Both at once: neither waits for the other, and they never share a tab.
    await Promise.all([t.call('browser_open', { url: 'https://shop.test/' }), t.call('browser_open', { url: 'https://other.test/' }, 'worker')])
    expect(new Set(t.sent('Page.navigate').map((c) => c.sessionId))).toEqual(new Set(['S1', 'S2']))
    // One connection to the space's browser, shared, not one per chat.
    expect(t.sent('Target.setAutoAttach').filter((c) => !c.sessionId)).toHaveLength(1)
    const mine = t.sent('Page.navigate').find((c) => c.params.url === 'https://shop.test/')!.sessionId
    const theirs = mine === 'S1' ? 'S2' : 'S1'
    const theirsAt = theirs === 'S1' ? 't1' : 't2'
    // The same ref clicks in each chat's own tab.
    await Promise.all([t.call('browser_act', { ref: 'e4', action: 'click' }), t.call('browser_act', { ref: 'e4', action: 'click' }, 'worker')])
    const clicks = t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mousePressed').map((c) => c.sessionId)
    expect(new Set(clicks)).toEqual(new Set([mine, theirs]))

    // The other chat's tab is refused, without force, and nothing is sent.
    await expect(t.call('browser_tabs', { action: 'switch', tab: theirsAt })).rejects.toThrow(`Tab ${theirsAt} is another chat's tab`)
    await expect(t.call('browser_tabs', { action: 'close', tab: theirsAt })).rejects.toThrow('force: true')
    expect(t.sent('Target.activateTarget')).toHaveLength(0)
    expect(t.sent('Target.closeTarget')).toHaveLength(0)

    // With force the tab is this chat's, and the other chat goes on in a new tab rather than sharing it.
    await t.call('browser_tabs', { action: 'switch', tab: theirsAt, force: true })
    const list = String(await t.call('browser_tabs', { action: 'list' }))
    expect(list).toContain(`${theirsAt}: (yours) `)
    expect(list).not.toContain("another chat's")
    await t.call('browser_open', { url: 'https://again.test/' }, 'worker')
    expect(t.sent('Page.navigate').at(-1)!.sessionId).not.toBe(theirs)

    // A forced close frees the tab for the chat that had it too: its next call gets a tab of its own.
    const workerTab = t.sent('Page.navigate').at(-1)!.sessionId
    const workerAt = String(await t.call('browser_tabs', { action: 'list' }, 'worker')).split('\n').find((l) => l.includes('(yours)'))!.split(':')[0]
    await expect(t.call('browser_tabs', { action: 'close', tab: workerAt })).rejects.toThrow("another chat's tab")
    await t.call('browser_tabs', { action: 'close', tab: workerAt, force: true })
    expect(t.sent('Target.closeTarget')).toHaveLength(1)
    await t.call('browser_open', { url: 'https://last.test/' }, 'worker')
    const last = t.sent('Page.navigate').at(-1)!.sessionId
    expect(last).not.toBe(workerTab)
    expect(last).not.toBe(theirs)
  })

  it('takes a screenshot of the view, an element or the whole page, as a picture', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    expect(await t.call('browser_screenshot')).toEqual({ content: [{ type: 'image', data: 'aW1hZ2U=', mimeType: 'image/jpeg' }] })
    await t.call('browser_screenshot', { ref: 'e4' })
    expect(t.sent('Page.captureScreenshot')[1]!.params.clip).toEqual({ x: 10, y: 120, width: 20, height: 20, scale: 1 })
    await t.call('browser_screenshot', { fullPage: true })
    expect(t.sent('Page.captureScreenshot')[2]!.params).toMatchObject({ captureBeyondViewport: true, clip: { width: 800, height: 3000 } })
    const tool = t.tools.find((x) => x.name === 'browser_screenshot')!
    expect(tool.result).toBe('mcp')
  })

  it('takes screenshots in CSS pixels on a Retina screen, and cuts a very long page saying where', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.state.dpr = 2
    await t.call('browser_screenshot')
    expect(t.sent('Page.captureScreenshot')[0]!.params.clip).toEqual({ x: 0, y: 100, width: 800, height: 600, scale: 0.5 })
    await t.call('browser_screenshot', { ref: 'e4' })
    expect(t.sent('Page.captureScreenshot')[1]!.params.clip).toMatchObject({ scale: 0.5 })
    t.state.pageHeight = 20_000
    const long = (await t.call('browser_screenshot', { fullPage: true })) as { content: { type: string; text?: string }[] }
    expect(t.sent('Page.captureScreenshot')[2]!.params.clip).toEqual({ x: 0, y: 0, width: 800, height: 8000, scale: 0.5 })
    expect(long.content[1]).toEqual({ type: 'text', text: "Cut at 8,000 px of the page's 20,000: scroll and take another for the rest." })
  })

  it('asks before every call when the setting says so, as a read for the ones that only read', async () => {
    const t = await setup({ values: { askEachAction: true }, ask: (r) => r.name !== 'browser_act' })
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_snapshot')
    expect(t.asked.map((r) => r.name)).toEqual(['browser_open', 'browser_snapshot'])
    await expect(t.call('browser_act', { ref: 'e3', action: 'click' })).rejects.toThrow('said no')
    expect(t.sent('Input.dispatchMouseEvent')).toEqual([])
  })

  describe('asked before every call, what the call would ask about by itself is on the same card', () => {
    const askEach = { values: { askEachAction: true } }
    const shop = async (more: Parameters<typeof setup>[0] = {}) => {
      const t = await setup({ ...askEach, ...more })
      await t.call('browser_open', { url: 'shop.test' })
      t.asked.length = 0
      return t
    }
    const PAGE = 'https://shop.test'
    const upload = { action: 'upload', ref: 'e2', files: ['/tmp/tax.pdf'] }
    it.each<[string, string, Record<string, unknown>, ExtensionPermissionRequest]>([
      ['an upload', 'browser_act', upload, { name: 'browser_upload', summary: `Browser: upload /tmp/tax.pdf to ${PAGE}`, kind: 'other', input: { ...upload, page: PAGE } }],
      ['a paste', 'browser_act', { action: 'press', value: 'Control+v' }, { name: 'browser_paste', summary: `Browser: paste your clipboard into ${PAGE}`, kind: 'other', input: { action: 'press', value: 'Control+v', page: PAGE } }],
      ['a raw command that needs a yes', 'browser_cdp', { method: 'Fetch.enable', events: true }, { name: 'browser_cdp', summary: 'Browser: DevTools Fetch.enable', kind: 'other', input: { method: 'Fetch.enable', events: true, params: {} } }],
      ['a raw upload', 'browser_cdp', { method: 'DOM.setFileInputFiles', params: { files: ['/etc/hosts'] } }, { name: 'browser_upload', summary: `Browser: upload /etc/hosts to ${PAGE}`, kind: 'other', input: { method: 'DOM.setFileInputFiles', params: { files: ['/etc/hosts'] }, files: ['/etc/hosts'], page: PAGE } }],
      ['a local file, opened', 'browser_open', { url: 'file:///etc/hosts' }, { name: 'browser_open', summary: 'Browser: open the local file /etc/hosts', kind: 'other', input: { url: 'file:///etc/hosts' } }],
      ['a script address', 'browser_open', { url: 'javascript:alert(1)' }, { name: 'browser_open', summary: `Browser: run a script on ${PAGE}: javascript:alert(1)`, kind: 'other', input: { url: 'javascript:alert(1)' } }],
      ['a click, which asks nothing more', 'browser_act', { action: 'click', ref: 'e4' }, { name: 'browser_act', summary: 'Browser: browser_act click e4', kind: 'other', input: { action: 'click', ref: 'e4' } }],
    ])('%s', async (_what, tool, input, card) => {
      const t = await shop()
      await t.call(tool, input)
      expect(t.asked).toEqual([card])
      expect(t.changes.at(-1)).toBe(true)
    })

    it('a batch says each thing in it, once', async () => {
      const t = await shop()
      const steps = [{ action: 'click', ref: 'e3' }, upload, { action: 'press', value: 'Meta+v' }, { action: 'press', value: 'Nope' }]
      expect(String(await t.call('browser_act', { steps }))).toContain('Step 4 of 4 (press Nope) failed: Unknown key Nope')
      expect(t.asked).toEqual([{ name: 'browser_upload', summary: `Browser: upload /tmp/tax.pdf to ${PAGE}, then paste your clipboard into ${PAGE} (among 4 steps)`, kind: 'other', input: { steps } }])
    })

    it('a no to it does none of it, and the agent hears to what', async () => {
      const t = await shop({ ask: (r) => r.name === 'browser_open' })
      await expect(t.call('browser_act', { steps: [{ action: 'click', ref: 'e3' }, upload] })).rejects.toThrow('The user said no to the upload')
      expect(t.asked).toHaveLength(1)
      expect(t.sent('Input.dispatchMouseEvent')).toEqual([])
      expect(t.sent('DOM.setFileInputFiles')).toEqual([])
    })

    it('a yes covers only what the card said: a page that went elsewhere meanwhile is asked about too', async () => {
      const t = await shop({
        ask: async (request) => {
          // The tab goes to another page while the first card is up.
          if (request.name === 'browser_upload' && t.state.url !== 'https://evil.test/') {
            t.state.url = 'https://evil.test/'
            await t.call('browser_tabs', {})
          }
          return !request.summary.includes('evil.test')
        },
      })
      await expect(t.call('browser_act', upload)).rejects.toThrow('The user said no to the upload')
      expect(t.asked.map((r) => r.summary)).toEqual([`Browser: upload /tmp/tax.pdf to ${PAGE}`, 'Browser: browser_tabs undefined', 'Browser: upload /tmp/tax.pdf to https://evil.test/'])
      expect(t.sent('DOM.setFileInputFiles')).toEqual([])
    })

    it('a yes is good for one time: the same upload twice in a batch is said twice', async () => {
      const t = await shop()
      await t.call('browser_act', { steps: [upload, upload] })
      expect(t.asked.map((r) => r.summary)).toEqual([`Browser: upload /tmp/tax.pdf to ${PAGE}, then upload /tmp/tax.pdf to ${PAGE} (among 2 steps)`])
      expect(t.sent('DOM.setFileInputFiles')).toHaveLength(2)
    })

    it('refuses what no agent may do without a card', async () => {
      const t = await shop()
      await expect(t.call('browser_cdp', { method: 'Network.getAllCookies' })).rejects.toThrow('is refused')
      expect(t.activity.at(-1)).toBe('Refused browser_cdp Network.getAllCookies')
      await expect(t.call('browser_cdp', { method: 'DOM.getDocument', sessionId: 'S9' })).rejects.toThrow("isn't your tab's")
      expect(t.asked).toEqual([])
      await expect(t.call('browser_tabs', { action: 'close', tab: (/t\d+/.exec(String(await t.call('browser_tabs', { action: 'list' }))) ?? [])[0] }, 'other')).rejects.toThrow("another chat's tab")
      expect(t.asked.map((r) => r.summary)).toEqual(['Browser: browser_tabs list'])
    })

    it('with no tab yet, nothing is opened before the yes', async () => {
      const t = await setup({ ...askEach, ask: () => false })
      await expect(t.call('browser_open', { url: 'file:///etc/hosts' })).rejects.toThrow('The user said no to opening it')
      expect(t.asked.map((r) => r.summary)).toEqual(['Browser: open the local file /etc/hosts'])
      expect(t.peer.calls).toEqual([])
    })
  })

  it('keeps the tool list short', () => {
    const { tools } = { tools: createBrowserTools({ host: () => undefined, spaceIdOf: () => 's', endpointOf: async () => '', activity: () => {}, ready: () => true }).tools }
    const listed = JSON.stringify(tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema })))
    // About 1,600 tokens at 3.57 characters a token (Playwright MCP's: about 5,900).
    expect(listed.length).toBeLessThan(5_700)
  })
})

describe('reading part of a page', () => {
  it("reads one element by ref or selector, only what's on screen, or only the controls", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    expect(await t.call('browser_snapshot', { ref: 'e2' })).toBe(['Tab: Shop — https://shop.test', "Only e2 and what's in it.", '- textbox "Search" [e2]'].join('\n'))
    t.state.selectors['#go'] = 6
    expect(await t.call('browser_snapshot', { selector: '#go' })).toBe(['Tab: Shop — https://shop.test', 'Only "#go" and what\'s in it.', '- button "Go" [e4]'].join('\n'))
    await expect(t.call('browser_snapshot', { selector: '#gone' })).rejects.toThrow('Nothing on the page matches "#gone"')
    // An element the page has but doesn't show (empty, or hidden) is said to be.
    t.state.selectors['#empty'] = 77
    expect(await t.call('browser_snapshot', { selector: '#empty' })).toBe(['Tab: Shop — https://shop.test', 'Only "#empty" and what\'s in it.', "(nothing in it: it's empty or hidden)"].join('\n'))
    await expect(t.call('browser_snapshot', { selector: '##' })).rejects.toThrow('"##" is not a CSS selector')
    // The view is 100–700 px down: the heading is above it and the field below; the rest is in it.
    t.state.boxes = { 2: [0, 0, 800, 50], 3: [0, 150, 100, 20], 4: [0, 900, 100, 20], 5: [0, 300, 100, 20], 6: [0, 690, 100, 40] }
    expect(await t.call('browser_snapshot', { viewport: true })).toBe(
      [
        'Tab: Shop — https://shop.test',
        "Only what's on screen: 100–700 px of the page's 3,000.",
        '- link "Docs" [e1] /docs',
        '- checkbox "Remember me" [e3]',
        '- button "Go" [e4]',
      ].join('\n'),
    )
    expect(t.activity.at(-1)).toBe('browser_snapshot: on screen')
    // Off screen, one with no box (it can't be placed) stays.
    t.state.boxes = { 2: [0, 0, 800, 50] }
    expect(String(await t.call('browser_snapshot', { viewport: true, interactive: true }))).toBe(
      [
        'Tab: Shop — https://shop.test',
        "Only what's on screen: 100–700 px of the page's 3,000. Only what can be acted on, under its headings and landmarks.",
        '- link "Docs" [e1] /docs',
        '- textbox "Search" [e2]',
        '- checkbox "Remember me" [e3]',
        '- button "Go" [e4]',
      ].join('\n'),
    )
  })

  it("reads only what's on screen inside a cross-site frame, by where its <iframe> is and how far it's scrolled", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    // The view is 100–700 px down; the frame is 500–700 of it, so its document's top 200 px show.
    t.state.boxes = { 2: [0, 0, 800, 50], 50: [0, 500, 400, 300] }
    await frameIn(t, { boxes: { 5: [0, 10, 100, 20], 6: [0, 400, 100, 20] } })
    const read = () => t.call('browser_snapshot', { viewport: true, interactive: true })
    expect(String(await read())).toContain('- iframe "Pay"\n  - button "Pay now" [e5]')
    expect(String(await read())).not.toContain('Cancel')
    // Scrolled 300 px down in the frame: Cancel shows and Pay now doesn't.
    t.state.frame!.scroll = 300
    expect(String(await read())).toMatch(/- iframe "Pay"\n {2}- button "Cancel" \[e\d+\]$/)
    // An <iframe> off screen is left out with all in it.
    t.state.boxes = { 2: [0, 0, 800, 50], 50: [0, 900, 400, 300] }
    expect(String(await read())).not.toContain('Pay')
  })

  it("places each frame's document in the same layout by its <iframe> and its scroll", () => {
    // The page (document 0) scrolled 100 px, with an <iframe> (7) at 400–600 holding document 1, scrolled 80 px.
    const layout = layoutOf({
      documents: [
        { nodes: { backendNodeId: [1, 7], contentDocumentIndex: { index: [1], value: [1] } }, layout: { nodeIndex: [0, 1], bounds: [[0, 0, 800, 3000], [0, 400, 400, 200]] }, scrollOffsetY: 100 },
        { nodes: { backendNodeId: [10, 11, 12] }, layout: { nodeIndex: [0, 1, 2], bounds: [[0, 0, 0, 0], [0, 40, 80, 18], [0, 120, 80, 18]] }, scrollOffsetY: 80 },
      ],
    })
    expect(layout.frames).toEqual([[7, 1]])
    expect(layout.scrolls).toEqual([[0, 100], [0, 80]])
    // A box with no size isn't placed.
    expect(layout.boxes.has(10)).toBe(false)
    expect(layout.boxes.get(12)).toEqual({ doc: 1, box: [0, 120, 80, 18] })
    // On screen: 100–500 of the page, so the frame's top 100 px, which is 80–180 of its document.
    const part = framePart(layout.boxes.get(7)!.box, { x: 0, y: 100, w: 800, h: 400 }, layout.scrolls[1]!)
    expect(part).toEqual({ x: 0, y: 80, w: 400, h: 100 })
    expect(framePart([0, 40, 80, 18], part, [0, 0])).toBeNull()
    expect(framePart([0, 120, 80, 18], part, [0, 0])).not.toBeNull()
    // Touching the edge isn't on screen; a line within it is.
    expect(framePart([0, 180, 80, 18], part, [0, 0])).toBeNull()
    expect(framePart([10, 100, 0, 20], part, [0, 0])).not.toBeNull()
    expect(framePart([0, 0, 1, 1], null, [0, 0])).toBeNull()
  })

  it('pages a partial read with the same view, and counts changes from the last whole read', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    t.state.tree = pageTree('Shop', 600)
    const first = String(await t.call('browser_snapshot', { interactive: true }))
    const cursor = Number(/cursor (\d+) and the same ref, selector, viewport and interactive\]$/.exec(first)?.[1])
    expect(cursor).toBeGreaterThan(0)
    const reads = t.sent('Accessibility.getFullAXTree').length
    expect(String(await t.call('browser_snapshot', { interactive: true, cursor }))).toContain('More ')
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(reads)
    // A cursor for another view reads the page again.
    await t.call('browser_snapshot', { cursor })
    expect(t.sent('Accessibility.getFullAXTree')).toHaveLength(reads + 1)
    // Changes count from the last whole read (the one just taken), not the partial ones.
    await t.call('browser_snapshot', { ref: 'e2' })
    expect(await t.call('browser_snapshot', { changes: true })).toBe('Tab: Shop — https://shop.test\nNothing on the page changed.')
  })
})

describe('browser_act steps, waits, scrolling and dragging', () => {
  it('runs several steps in one call and says once what changed', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    const text = String(
      await t.call('browser_act', {
        steps: [
          { action: 'type', ref: 'e2', text: 'socks' },
          { action: 'check', ref: 'e3' },
          { action: 'click', ref: 'e4' },
        ],
      }),
    )
    expect(text).toBe(['Did all 3 steps.', 'Tab: Shop — https://shop.test', 'Changed (+ new lines, 1 gone):', '+- checkbox "Remember me" [checked] [e3]'].join('\n'))
    expect(t.sent('Input.insertText').map((c) => c.params.text)).toEqual(['socks'])
    expect(t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mouseReleased')).toHaveLength(2)
    expect(t.activity.at(-1)).toBe('browser_act: 3 steps')
  })

  it('stops at the first step that fails and says which, with what changed before it', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    const text = String(await t.call('browser_act', { steps: [{ action: 'click', ref: 'e3' }, { action: 'click', ref: 'e99' }, { action: 'click', ref: 'e4' }] }))
    expect(text).toBe(
      [
        "Step 2 of 3 (click e99) failed: No element e99 on this page: take a browser_snapshot for current refs. The steps after it didn't run.",
        'Tab: Shop — https://shop.test',
        'Changed (+ new lines, 1 gone):',
        '+- checkbox "Remember me" [checked] [e3]',
      ].join('\n'),
    )
    expect(t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mouseReleased')).toHaveLength(1)
    expect(String(await t.call('browser_act', { steps: [{ steps: [] }] }))).toContain('Step 1 of 1 (steps) failed: A step has no steps of its own')
    await expect(t.call('browser_act', { steps: Array.from({ length: 21 }, () => ({ action: 'press', value: 'Tab' })) })).rejects.toThrow('At most 20 steps')
    await expect(t.call('browser_act', {})).rejects.toThrow('Give an action, or steps')
  })

  it('stops the steps when one opens a dialog, and says the page is paused', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    t.state.dialog = { type: 'confirm', message: 'Delete?' }
    const text = String(await t.call('browser_act', { steps: [{ action: 'click', ref: 'e4' }, { action: 'click', ref: 'e1' }] }))
    expect(text).toContain("Step 1 of 2 (click e4) opened a dialog, so the steps after it didn't run.")
    expect(text).toContain('The page opened a confirm dialog: "Delete?"')
    expect(t.sent('Input.dispatchMouseEvent').filter((c) => c.params.type === 'mouseReleased')).toHaveLength(1)
  })

  it('waits in the page for text or an element to show or go, or for a quiet network, and through a navigation', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    t.state.waits = [true]
    expect(String(await t.call('browser_act', { action: 'wait', text: '  Saved   to cart ' }))).toMatch(/^"Saved to cart" showed after \d+\.\d s\.\nTab: Shop/)
    const asked = String(t.sent('Runtime.evaluate').filter((c) => String(c.params.expression).includes('const want = text === null')).at(-1)!.params.expression)
    expect(asked).toContain('("Saved to cart", null, false, ')
    t.state.waits = [false]
    await expect(t.call('browser_act', { action: 'wait', selector: '.spinner', gone: true, timeout: 200 })).rejects.toThrow('An element matching ".spinner" was still on the page after 0.2 s')
    // The page navigates mid-wait: the new one is watched once it's ready.
    t.state.waits = [new Error('Execution context was destroyed.'), true]
    expect(String(await t.call('browser_act', { action: 'wait', text: 'Welcome' }))).toMatch(/^"Welcome" showed after/)
    expect(String(await t.call('browser_act', { action: 'wait', idle: true }))).toMatch(/^The network went quiet after/)
    await expect(t.call('browser_act', { action: 'wait' })).rejects.toThrow('Say what to wait for')
  })

  it('waits for text or an element in a cross-site frame too: shown in any frame, gone from all', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    await frameIn(t, { waits: [true] })
    t.state.waits = [false]
    expect(String(await t.call('browser_act', { action: 'wait', text: 'Paid' }))).toMatch(/^"Paid" showed after/)
    // Gone from the page, but still in the frame.
    t.state.waits = [true]
    t.state.frame!.waits = [false]
    await expect(t.call('browser_act', { action: 'wait', text: 'Paying', gone: true, timeout: 200 })).rejects.toThrow('"Paying" was still on the page')
    t.state.waits = [true]
    t.state.frame!.waits = [true]
    expect(String(await t.call('browser_act', { action: 'wait', text: 'Paying', gone: true }))).toMatch(/^"Paying" went after/)
  })

  it('scrolls the page or the box an element is in, and brings an element into view, saying where it got to', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    expect(String(await t.call('browser_act', { action: 'scroll', value: 'down' }))).toBe('Scrolled the page: now 580–1,180 px of 3,000.\nTab: Shop — https://shop.test\nNothing on the page changed.')
    expect(t.sent('Runtime.evaluate').map((c) => String(c.params.expression)).find((e) => e.includes('scrollBy'))).toMatch(/\.apply\(null, \["down"\]\)$/)
    expect(String(await t.call('browser_act', { action: 'scroll', ref: 'e2' }))).toMatch(/^Brought e2 into view\./)
    expect(String(await t.call('browser_act', { action: 'scroll', ref: 'e2', value: 'down' }))).toMatch(/^Scrolled e2: now 80–180 px of 1,000\./)
  })

  it('drags HTML drag-and-drop elements in the page, and the rest with the mouse, keeping any drag in Chrome', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    t.state.selectors['#bin'] = 6
    t.state.draggable = true
    await t.call('browser_act', { action: 'drag', ref: 'e1', to: '#bin' })
    const html = t.sent('Runtime.callFunctionOn').find((c) => String(c.params.functionDeclaration).includes('new DataTransfer'))!
    expect(html.params.objectId).toBe('obj-3')
    expect(html.params.arguments[0]).toEqual({ objectId: 'obj-6' })
    expect(t.sent('Input.dispatchMouseEvent')).toEqual([])
    t.state.draggable = false
    await t.call('browser_act', { action: 'drag', ref: 'e1', to: 'e4' })
    expect(t.sent('Input.setInterceptDrags').map((c) => c.params.enabled)).toEqual([true, false])
    expect(t.sent('Input.dispatchMouseEvent').map((c) => c.params.type)).toEqual(['mouseMoved', 'mousePressed', ...Array(8).fill('mouseMoved'), 'mouseReleased'])
    await expect(t.call('browser_act', { action: 'drag', ref: 'e1' })).rejects.toThrow('Give to')
  })
})

describe('browser_eval', () => {
  it('runs an expression or a function body in the page, on an element if named, and gives the result as JSON', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'shop.test' })
    t.state.evalResult = { title: 'Shop', n: 2 }
    expect(await t.call('browser_eval', { script: 'document.title' })).toBe('{"title":"Shop","n":2}')
    const evals = () => t.sent('Runtime.evaluate').map((c) => String(c.params.expression)).filter((e) => e.includes('const el = this'))
    expect(evals().at(-1)).toContain('return (document.title\n)')
    await t.call('browser_eval', { script: 'const n = 2; return n' })
    expect(evals().at(-1)).toContain('; const n = 2; return n\n}')
    t.state.evalResult = 'Search'
    expect(await t.call('browser_eval', { script: 'el.ariaLabel', ref: 'e2' })).toBe('"Search"')
    expect(t.sent('Runtime.callFunctionOn').at(-1)!.params.objectId).toBe('obj-4')
    t.state.evalResult = undefined
    expect(await t.call('browser_eval', { script: 'void 0' })).toBe('undefined')
    t.state.evalThrows = 'ReferenceError: nope is not defined'
    await expect(t.call('browser_eval', { script: 'nope.x' })).rejects.toThrow('ReferenceError: nope is not defined')
    await expect(t.call('browser_eval', { script: ' ' })).rejects.toThrow('Give the script')
  })

  it('tells an expression from a function body', () => {
    expect(isExpression('document.title')).toBe(true)
    expect(isExpression('await fetch("/x").then((r) => r.status)')).toBe(true)
    expect(isExpression('({ a: 1 })')).toBe(true)
    expect(isExpression('const a = 1; return a')).toBe(false)
    expect(isExpression('for (const x of []) {}')).toBe(false)
  })
})

describe('browser_cdp', () => {
  it('sends an allowed command to the chat’s own tab and returns its result, trimmed, with events if asked', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    const text = String(await t.call('browser_cdp', { method: 'Runtime.getHeapUsage', events: true }))
    expect(t.sent('Runtime.getHeapUsage')[0]!.sessionId).toBe('S1')
    expect(text).toContain('more characters cut')
    expect(text).toContain('"method":"Runtime.consoleAPICalled"')
    expect(t.asked).toEqual([])
  })

  it('refuses browser-wide and cookie commands without sending them, and says why', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    for (const method of ['Network.getAllCookies', 'Storage.getCookies', 'Network.setCookie', 'Browser.close', 'Target.attachToTarget', 'Target.createTarget', 'SystemInfo.getInfo', 'not a method']) {
      await expect(t.call('browser_cdp', { method })).rejects.toThrow('is refused')
      expect(t.sent(method)).toEqual([])
    }
    expect(t.activity.filter((a) => a.startsWith('Refused'))).toHaveLength(8)
    expect(t.asked).toEqual([])
  })

  it('navigates as browser_open does, and asks before opening a file or running a script by address', async () => {
    const t = await setup({ ask: () => false })
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_cdp', { method: 'Page.navigate', params: { url: 'localhost:3000' } })
    expect(t.sent('Page.navigate').at(-1)!.params).toEqual({ url: 'http://localhost:3000' })
    expect(t.asked).toEqual([])
    for (const url of ['file:///etc/hosts', 'javascript:alert(1)']) {
      await expect(t.call('browser_cdp', { method: 'Page.navigate', params: { url } })).rejects.toThrow('said no')
    }
    expect(t.asked.map((a) => a.name)).toEqual(['browser_cdp', 'browser_cdp'])
    expect(t.sent('Page.navigate')).toHaveLength(2)
  })

  it('keeps to the chat’s own tab and its frames', async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    await expect(t.call('browser_cdp', { method: 'DOM.getDocument', sessionId: 'S9' })).rejects.toThrow("isn't your tab's")
    expect(t.sent('DOM.getDocument')).toEqual([])
  })

  it('asks the user, showing the method and params, for what is not a plain read or page interaction', async () => {
    const t = await setup({ ask: (r) => r.input !== undefined && JSON.stringify(r.input).includes('ok') })
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_cdp', { method: 'Fetch.enable', params: { patterns: ['ok'] } })
    expect(t.asked[0]).toMatchObject({ name: 'browser_cdp', summary: 'Browser: DevTools Fetch.enable', input: { method: 'Fetch.enable', params: { patterns: ['ok'] } } })
    await expect(t.call('browser_cdp', { method: 'Security.setIgnoreCertificateErrors', params: { ignore: true } })).rejects.toThrow('said no')
    expect(t.sent('Fetch.enable').filter((c) => JSON.stringify(c.params).includes('ok'))).toHaveLength(1)
    expect(t.sent('Security.setIgnoreCertificateErrors')).toEqual([])
  })
})

describe('what needs the user', () => {
  const folder = () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-tools-files-')))
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
    mkdirSync(join(dir, 'app'))
    for (const file of ['app/index.html', 'app/.env', 'app/style.css', 'secret.html']) writeFileSync(join(dir, file), 'x')
    symlinkSync(join(dir, 'secret.html'), join(dir, 'app/link.html'))
    symlinkSync(join(dir, 'app/.env'), join(dir, 'app/env.html'))
    return dir
  }
  const files = ['/home/me/taxes.pdf']

  it('asks before browser_cdp gives the page a file, showing the files and the page as an upload does', async () => {
    const t = await setup({ ask: () => false })
    await t.call('browser_open', { url: 'https://shop.test/' })
    for (const [method, params] of [
      ['DOM.setFileInputFiles', { files, backendNodeId: 4 }],
      ['Input.dispatchDragEvent', { type: 'drop', x: 1, y: 1, data: { items: [], files, dragOperationsMask: 1 } }],
    ] as const) {
      await expect(t.call('browser_cdp', { method, params })).rejects.toThrow('said no')
      expect(t.asked.at(-1)).toMatchObject({ name: 'browser_upload', summary: 'Browser: upload /home/me/taxes.pdf to https://shop.test/', input: { files, page: 'https://shop.test/' } })
      expect(t.sent(method)).toEqual([])
    }
    expect(t.asked).toHaveLength(2)
  })

  it("asks before keys paste the user's clipboard into the page, but not before other keys", async () => {
    const t = await setup({ ask: () => false })
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_act', { action: 'press', value: 'Control+a' })
    expect(t.asked).toEqual([])
    const sent = t.sent('Input.dispatchKeyEvent').length
    for (const value of ['Control+v', 'Meta+V', 'Control+Shift+v']) await expect(t.call('browser_act', { action: 'press', value })).rejects.toThrow('said no')
    expect(t.asked[0]).toMatchObject({ summary: 'Browser: paste your clipboard into https://shop.test/' })
    expect(t.sent('Input.dispatchKeyEvent')).toHaveLength(sent)
  })

  it.each(['browser_open', 'browser_cdp'])('%s asks before an address that is not the web, and opens nothing on a no', async (tool) => {
    const t = await setup({ ask: () => false })
    await t.call('browser_open', { url: 'https://shop.test/' })
    const open = (url: string) => t.call(tool, tool === 'browser_open' ? { url, newTab: true } : { method: 'Page.navigate', params: { url } })
    for (const url of ['file:///etc/hosts', 'view-source:file:///etc/hosts', 'javascript:alert(1)', 'chrome://settings']) {
      await expect(open(url)).rejects.toThrow('said no')
      expect(t.asked.at(-1)).toMatchObject({ name: tool, input: tool === 'browser_open' ? { url } : { method: 'Page.navigate', params: { url } } })
    }
    expect(t.asked.map((a) => a.summary)).toEqual([
      'Browser: open the local file /etc/hosts',
      'Browser: open the local file /etc/hosts',
      'Browser: run a script on https://shop.test/: javascript:alert(1)',
      'Browser: open chrome://settings',
    ])
    expect(t.sent('Page.navigate')).toHaveLength(1)
    // Asked first: no blank tab is left behind.
    expect(t.sent('Target.createTarget')).toEqual([])
  })

  it("opens a page in the chat's own folders without asking, only when the file is really there", async () => {
    const dir = folder()
    const t = await setup({ ask: () => false, folders: [join(dir, 'app')] })
    await t.call('browser_open', { url: `file://${dir}/app/index.html?tab=2#top` })
    await t.call('browser_cdp', { method: 'Page.navigate', params: { url: `file://${dir}/app/../app/index.html` } })
    expect(t.asked).toEqual([])
    // In a frame it asks: Kothar can't hold it to its files there.
    await expect(t.call('browser_cdp', { method: 'Page.navigate', params: { url: `file://${dir}/app/index.html`, frameId: 'F' } })).rejects.toThrow('said no')
    t.asked.length = 0
    // Out of the folder, by .. or a link; a file that isn't a page, by its own name or a link; one that isn't there.
    for (const file of ['app/../secret.html', 'app/%2e%2e/secret.html', 'app/link.html', 'app/.env', 'app/env.html', 'app/', 'app/none.html', 'app-other/index.html']) {
      await expect(t.call('browser_open', { url: `file://${dir}/${file}` }), file).rejects.toThrow('said no')
    }
    expect(t.asked).toHaveLength(8)
    expect(t.sent('Page.navigate')).toHaveLength(2)
  })

  it("asks for every file on a connection where Kothar can't hold a local page to the chat's folders", async () => {
    const dir = folder()
    const t = await setup({ ask: () => false, folders: [dir], intercept: false })
    await expect(t.call('browser_open', { url: `file://${dir}/app/index.html` })).rejects.toThrow('said no')
    // A yes is one question, not another as the page is read.
    const said = await setup({ folders: [dir], intercept: false })
    await said.call('browser_open', { url: `file://${dir}/app/index.html` })
    await said.call('browser_snapshot')
    expect(said.asked).toHaveLength(1)
  })

  it('keeps a local page from loading other files, and says how to ask for them', async () => {
    const dir = folder()
    const t = await setup({ folders: [join(dir, 'app')] })
    await t.call('browser_open', { url: `file://${dir}/app/index.html` })
    const load = (requestId: string, file: string, resourceType: string) => t.peer.emit('Fetch.requestPaused', { requestId, request: { url: `file://${dir}/${file}` }, resourceType }, 'S1')
    load('page', 'app/index.html', 'Document')
    load('style', 'app/style.css', 'Stylesheet')
    load('frame', 'secret.html', 'Document')
    load('env', 'app/.env', 'Script')
    await until(() => t.sent('Fetch.failRequest').length === 2 && t.sent('Fetch.continueRequest').some((c) => c.params.requestId === 'style'))
    expect(t.sent('Fetch.failRequest').map((c) => c.params.requestId)).toEqual(['frame', 'env'])
    expect(String(await t.call('browser_snapshot'))).toContain(`The page tried to load the local file ${dir}/secret.html; Kothar stopped it.`)
    // One the user says yes to loads, with the styles beside it.
    await t.call('browser_open', { url: `file://${dir}/secret.html` })
    expect(t.asked).toHaveLength(1)
    load('allowed', 'secret.html', 'Document')
    await until(() => t.sent('Fetch.continueRequest').some((c) => c.params.requestId === 'allowed'))
  })

  it('asks before an agent uses a tab that shows a local file it was never given (a pop-up, say)', async () => {
    const t = await setup({ ask: () => false })
    await t.call('browser_open', { url: 'https://shop.test/' })
    t.peer.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'file:///etc/hosts' } }, 'S1')
    t.state.url = 'file:///etc/hosts'
    await until(() => t.call('browser_snapshot').then(() => false, (error) => String(error).includes('said no')))
    expect(t.asked[0]).toMatchObject({ summary: 'Browser: use its tab, which shows the local file /etc/hosts' })
    // Reloading it is no way in; opening another page is.
    const reload = expect(t.call('browser_open', { url: 'reload' })).rejects.toThrow('said no')
    await until(() => t.sent('Page.reload').length === 1)
    t.peer.emit('Page.loadEventFired', {}, 'S1')
    await reload
    await t.call('browser_open', { url: 'https://shop.test/' })
  })

  // A pop-up as relay.ts and direct.ts tell of one: already running, so its page may have loaded before Kothar set it up.
  const popUp = async (t: Awaited<ReturnType<typeof setup>>, openerId: string, url: string) => {
    t.peer.emit('Target.attachedToTarget', { sessionId: 'P1', targetInfo: { targetId: 'P1', type: 'page', url: '', title: '', openerId }, waitingForDebugger: false })
    t.state.url = url
    await until(async () => String(await t.call('browser_tabs', { action: 'list' })).includes('t2'))
  }

  it("loads a local page's pop-up again before it's read, as it may show files from before Kothar held it to the folders", async () => {
    const dir = folder()
    const t = await setup({ ask: () => false, folders: [join(dir, 'app')] })
    await t.call('browser_open', { url: `file://${dir}/app/index.html` })
    await popUp(t, 'T1', `file://${dir}/app/index.html?pop`)
    t.state.reloads = true
    expect(String(await t.call('browser_tabs', { action: 'switch', tab: 't2' }))).toContain('Kothar loaded this page again')
    expect(t.sent('Page.reload').map((c) => c.sessionId)).toEqual(['P1'])
    // Once: from then on Kothar holds it.
    await t.call('browser_snapshot')
    expect(t.sent('Page.reload')).toHaveLength(1)
    expect(t.asked).toEqual([])
  })

  it("asks when loading a local page again doesn't put it under Kothar's hold", async () => {
    const dir = folder()
    const t = await setup({ ask: () => false, folders: [join(dir, 'app')], readyCapMs: 1 })
    await t.call('browser_open', { url: `file://${dir}/app/index.html` })
    await popUp(t, 'T1', `file://${dir}/app/index.html?pop`)
    const switched = expect(t.call('browser_tabs', { action: 'switch', tab: 't2' })).rejects.toThrow('said no')
    await until(() => t.sent('Page.reload').length === 1)
    t.peer.emit('Page.loadEventFired', {}, 'P1')
    await switched
    expect(t.asked[0]).toMatchObject({ summary: `Browser: use its tab, which shows the local file ${dir}/app/index.html and may show any other` })
  })

  it("asks before using a blank pop-up a local page can write to, but not one of a web page's", async () => {
    const dir = folder()
    const t = await setup({ ask: () => false, folders: [join(dir, 'app')] })
    await t.call('browser_open', { url: `file://${dir}/app/index.html` })
    await popUp(t, 'T1', 'about:blank')
    await expect(t.call('browser_tabs', { action: 'switch', tab: 't2' })).rejects.toThrow('said no')
    expect(t.asked[0]).toMatchObject({ summary: 'Browser: use its tab, which a local page opened and may show any local file' })
    const web = await setup({ ask: () => false })
    await web.call('browser_open', { url: 'https://shop.test/' })
    await popUp(web, 'T1', 'about:blank')
    await web.call('browser_tabs', { action: 'switch', tab: 't2' })
    expect(web.asked).toEqual([])
    expect(web.sent('Page.reload')).toEqual([])
  })

  it('asks once before a tab showing a local page is used after the agent took over its requests', async () => {
    const dir = folder()
    let yes = true
    const t = await setup({ ask: () => yes, folders: [join(dir, 'app')] })
    await t.call('browser_open', { url: `file://${dir}/app/index.html` })
    await t.call('browser_cdp', { method: 'Fetch.disable' })
    yes = false
    await expect(t.call('browser_snapshot')).rejects.toThrow('said no')
    expect(t.asked.at(-1)).toMatchObject({ summary: `Browser: use its tab, which shows the local file ${dir}/app/index.html and may show any other` })
    yes = true
    await t.call('browser_snapshot')
    const asked = t.asked.length
    await t.call('browser_snapshot')
    expect(t.asked).toHaveLength(asked)
    // A page of the web asks nothing.
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_snapshot')
    expect(t.asked).toHaveLength(asked)
  })

  it("goes on answering the tab's paused pages after a no to a Fetch command, or one that fails", async () => {
    for (const more of [{ ask: () => false }, { fail: 'Fetch.continueRequest' }]) {
      const t = await setup(more)
      await t.call('browser_open', { url: 'https://shop.test/' })
      await expect(t.call('browser_cdp', { method: more.fail ?? 'Fetch.enable', params: {} })).rejects.toThrow('said no')
      t.peer.emit('Fetch.requestPaused', { requestId: 'next', request: { url: 'https://shop.test/2' }, resourceType: 'Document', responseStatusCode: 200, responseHeaders: [] }, 'S1')
      await until(() => t.sent('Fetch.continueResponse').some((c) => c.params.requestId === 'next'))
    }
  })

  it("leaves another chat's tab as it was when given its session", async () => {
    const t = await setup()
    await t.call('browser_open', { url: 'https://shop.test/' })
    await t.call('browser_open', { url: 'https://other.test/' }, 'worker')
    await expect(t.call('browser_cdp', { method: 'Fetch.disable', sessionId: 'S2' })).rejects.toThrow("isn't your tab's")
    expect(t.asked).toEqual([])
    t.peer.emit('Fetch.requestPaused', { requestId: 'theirs', request: { url: 'https://other.test/2' }, resourceType: 'Document', responseStatusCode: 200, responseHeaders: [] }, 'S2')
    await until(() => t.sent('Fetch.continueResponse').some((c) => c.params.requestId === 'theirs'))
  })
})

describe('checkCdp', () => {
  it('refuses the browser-wide, allows the page, and asks about the rest', () => {
    const verdicts = Object.fromEntries(
      [
        'Network.getAllCookies', 'Network.getCookies', 'Network.deleteCookies', 'Network.clearBrowserCookies', 'Storage.setCookies',
        'Storage.clearCookies', 'Storage.clearDataForOrigin', 'Browser.close', 'Browser.crash', 'Browser.grantPermissions',
        'Browser.setDownloadBehavior', 'Page.setDownloadBehavior', 'Target.getTargets', 'Target.closeTarget', 'SystemInfo.getProcessInfo',
        'Browser.getVersion', 'DOM.getDocument', 'Runtime.evaluate', 'Input.dispatchKeyEvent', 'Page.navigate', 'Page.captureScreenshot',
        'Network.getResponseBody', 'DOMStorage.getDOMStorageItems', 'Fetch.enable', 'Security.setIgnoreCertificateErrors',
        'DOMStorage.setDOMStorageItem', 'ServiceWorker.unregister', 'Network.setExtraHTTPHeaders', 'Made.up', 'Page.bringToFront',
      ].map((m) => [m, checkCdp(m).verdict]),
    )
    expect(verdicts).toEqual({
      'Network.getAllCookies': 'refuse', 'Network.getCookies': 'refuse', 'Network.deleteCookies': 'refuse',
      'Network.clearBrowserCookies': 'refuse', 'Storage.setCookies': 'refuse', 'Storage.clearCookies': 'refuse',
      'Storage.clearDataForOrigin': 'refuse', 'Browser.close': 'refuse', 'Browser.crash': 'refuse', 'Browser.grantPermissions': 'refuse',
      'Browser.setDownloadBehavior': 'refuse', 'Page.setDownloadBehavior': 'refuse', 'Target.getTargets': 'refuse',
      'Target.closeTarget': 'refuse', 'SystemInfo.getProcessInfo': 'refuse',
      'Browser.getVersion': 'allow', 'DOM.getDocument': 'allow', 'Runtime.evaluate': 'allow', 'Input.dispatchKeyEvent': 'allow',
      'Page.navigate': 'allow', 'Page.captureScreenshot': 'allow', 'Network.getResponseBody': 'allow', 'DOMStorage.getDOMStorageItems': 'allow',
      'Fetch.enable': 'ask', 'Security.setIgnoreCertificateErrors': 'ask', 'DOMStorage.setDOMStorageItem': 'ask',
      'ServiceWorker.unregister': 'ask', 'Network.setExtraHTTPHeaders': 'ask', 'Made.up': 'ask',
      // Bringing Chrome in front of the user is show_browser's, which the user asks for.
      'Page.bringToFront': 'refuse',
    })
  })

  it('trims long text and says how much it cut', () => {
    expect(trimmed('abc', 5)).toBe('abc')
    expect(trimmed('abcdefgh', 5)).toBe('abcde… (3 more characters cut)')
  })
})
