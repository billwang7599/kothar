// @vitest-environment jsdom
import { act } from 'react'
import { flushSync } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'
import { Tooltip } from 'radix-ui'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { ClientMessage, ToolFramePage } from '@kothar/core/shared'
import { appCsp, appOrigins } from '../html-frame.tsx'
import { foldSteps, type Item } from '../state.ts'
import { FILL_MS, fromPage, messageTextOf, ToolFrameView } from './tool-frame.tsx'
import { ToolFrameView as LateFrame } from './tool-frame-late.tsx'
import { dropToolFrameRequests, toolFrameReplied } from './tool-frame-requests.ts'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

let root: Root
let host: HTMLElement
let sent: ClientMessage[]
beforeEach(() => {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  sent = []
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  dropToolFrameRequests()
  vi.restoreAllMocks()
})

const PAGE: ToolFramePage = {
  html: '<!doctype html><p>Forecast</p>',
  label: 'Weather: Forecast',
  extension: 'mcp',
  input: { city: 'Oslo' },
  result: { content: [{ type: 'text', text: 'Sunny' }], structuredContent: { high: 21 } },
  tool: { name: 'chart' },
  csp: { connectDomains: ['https://api.example.com'] },
}
let frameNo = 0

async function shown(running = false, page: ToolFramePage | string = PAGE, id = `f${frameNo++}-000000000000`) {
  await act(async () =>
    root.render(
      <Tooltip.Provider>
        <ToolFrameView chatId="c1" frame={{ id, extension: 'mcp', label: PAGE.label }} send={(m) => sent.push(m)} connected running={running} />
      </Tooltip.Provider>,
    ),
  )
  expect(sent[0]).toEqual({ type: 'toolFrame.get', chatId: 'c1', frame: id })
  await act(async () =>
    toolFrameReplied(typeof page === 'string' ? { type: 'toolFrame', chatId: 'c1', frame: id, error: page } : { type: 'toolFrame', chatId: 'c1', frame: id, page }),
  )
  const iframe = host.querySelector('iframe')
  const posted: unknown[] = []
  if (iframe) vi.spyOn(iframe.contentWindow!, 'postMessage').mockImplementation((m: unknown) => void posted.push(m))
  const fromPageRpc = (data: unknown) =>
    act(async () => {
      dispatchEvent(new MessageEvent('message', { data: { jsonrpc: '2.0', ...(data as object) }, source: iframe!.contentWindow }))
    })
  return { id, iframe, posted, fromPageRpc }
}
const button = (name: string) => [...host.querySelectorAll('button')].find((b) => b.textContent === name)

test("in a chat, the page's label holds its place until the page's code is in", async () => {
  await act(async () => {
    root.render(
      <Tooltip.Provider>
        <LateFrame chatId="c1" frame={{ id: 'late-000000000000', extension: 'mcp', label: PAGE.label }} send={(m) => sent.push(m)} connected running={false} />
      </Tooltip.Provider>,
    )
  })
  if (!LateFrame.late.get()) {
    expect(host.querySelector('[data-tool-frame-loading]')!.textContent).toBe(PAGE.label)
    await act(() => LateFrame.late.start())
  }
  expect(host.querySelector('[data-tool-frame-loading]')).toBeNull()
  expect(host.querySelector('[data-tool-frame-label]')!.textContent).toBe(PAGE.label)
  expect(sent).toEqual([{ type: 'toolFrame.get', chatId: 'c1', frame: 'late-000000000000' }])
})

test('runs the page sandboxed, with only the origins its server declared', async () => {
  const { iframe } = await shown()
  expect(iframe!.getAttribute('sandbox')).toBe('allow-scripts')
  expect(iframe!.getAttribute('srcdoc')).toContain('connect-src https://api.example.com')
  expect(iframe!.title).toBe('Weather: Forecast')
  expect(appCsp()).toContain("connect-src 'none'")
  expect(appOrigins(['https://*.cdn.com', 'http://evil.com', '*', 'https://a.com/path', 'http://localhost:5173', 'wss://x.io'])).toEqual([
    'https://*.cdn.com',
    'http://localhost:5173',
  ])
  expect(appOrigins(['wss://x.io'], true)).toEqual(['wss://x.io'])
})

test('answers ui/initialize, then sends the tool input and result once the page says it is ready', async () => {
  const { posted, fromPageRpc } = await shown()
  await fromPageRpc({ id: 1, method: 'ui/initialize', params: {} })
  expect(posted[0]).toMatchObject({
    id: 1,
    result: { protocolVersion: '2026-01-26', hostInfo: { name: 'kothar' }, hostContext: { displayMode: 'inline', toolInfo: { tool: { name: 'chart' } } } },
  })
  await fromPageRpc({ method: 'ui/notifications/initialized' })
  expect(posted.slice(1)).toEqual([
    { jsonrpc: '2.0', method: 'ui/notifications/tool-input', params: { arguments: { city: 'Oslo' } } },
    { jsonrpc: '2.0', method: 'ui/notifications/tool-result', params: PAGE.result },
  ])
})

test('answers a bare initialize the same way', async () => {
  const { posted, fromPageRpc } = await shown()
  await fromPageRpc({ id: 2, method: 'initialize', params: {} })
  expect(posted[0]).toMatchObject({ id: 2, result: { protocolVersion: '2026-01-26' } })
})

test('grows with the page up to its limit, and refuses methods Kothar lacks', async () => {
  const { iframe, posted, fromPageRpc } = await shown()
  await fromPageRpc({ method: 'ui/notifications/size-changed', params: { width: 300, height: 240 } })
  expect(iframe!.style.height).toBe('240px')
  await fromPageRpc({ method: 'ui/notifications/size-changed', params: { width: 300, height: 5000 } })
  expect(iframe!.style.height).toBe('600px')
  await fromPageRpc({ id: 7, method: 'ui/update-model-context', params: {} })
  expect(posted.at(-1)).toMatchObject({ id: 7, error: { code: -32601 } })
})

test('a page seen before keeps its room while it loads and fills again, so a chat opened again ends where it did', async () => {
  const size = (height: number) => ({ method: 'ui/notifications/size-changed', params: { height } })
  const first = await shown()
  expect(first.iframe!.style.height).toBe('160px')
  await first.fromPageRpc(size(420))
  // Another space, then back.
  const back = async () => {
    act(() => root.unmount())
    root = createRoot(host)
    return shown(false, PAGE, first.id)
  }
  vi.useFakeTimers()
  try {
    const second = await back()
    expect(second.iframe!.style.height).toBe('420px')
    // It starts out empty, then its result is in.
    await second.fromPageRpc(size(60))
    expect(second.iframe!.style.height).toBe('420px')
    await second.fromPageRpc(size(420))
    act(() => void vi.advanceTimersByTime(FILL_MS))
    expect(second.iframe!.style.height).toBe('420px')
    // Filled: from here it's as short as it says, at once.
    await second.fromPageRpc(size(300))
    expect(second.iframe!.style.height).toBe('300px')
    // One that stays shorter gives its room up.
    const third = await back()
    await third.fromPageRpc(size(100))
    expect(third.iframe!.style.height).toBe('300px')
    act(() => void vi.advanceTimersByTime(FILL_MS))
    expect(third.iframe!.style.height).toBe('100px')
  } finally {
    vi.useRealTimers()
  }
})

test('a page seen before keeps its room before it’s even in', async () => {
  const { id, fromPageRpc } = await shown()
  await fromPageRpc({ method: 'ui/notifications/size-changed', params: { height: 420 } })
  act(() => root.unmount())
  root = createRoot(host)
  // Drawn, with nothing after the draw run yet, which act() would run.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false })
  flushSync(() =>
    root.render(
      <Tooltip.Provider>
        <ToolFrameView chatId="c1" frame={{ id, extension: 'mcp', label: PAGE.label }} send={(m) => sent.push(m)} connected running={false} />
      </Tooltip.Provider>,
    ),
  )
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  expect(host.querySelector<HTMLElement>('[data-tool-frame-space]')!.style.height).toBe('420px')
  await act(async () => {})
  expect(host.querySelector('[data-tool-frame-space]')).toBeNull()
  expect(host.querySelector('iframe')!.style.height).toBe('420px')
})

test('a page’s tool call goes to the core, and one that needs leave waits for Allow', async () => {
  const { id, posted, fromPageRpc } = await shown()
  await fromPageRpc({ id: 3, method: 'tools/call', params: { name: 'refresh', arguments: {} } })
  const asked = sent.at(-1) as Extract<ClientMessage, { type: 'toolFrame.request' }>
  expect(asked).toMatchObject({ type: 'toolFrame.request', chatId: 'c1', frame: id, method: 'tools/call', approved: false })
  await act(async () => toolFrameReplied({ type: 'toolFrame.reply', requestId: asked.requestId, ask: 'Run refresh on Weather' }))
  expect(host.querySelector('[data-tool-frame-ask]')!.textContent).toContain('Run refresh on Weather')
  await act(async () => button('Allow')!.click())
  const again = sent.at(-1) as Extract<ClientMessage, { type: 'toolFrame.request' }>
  expect(again).toMatchObject({ approved: true, params: { name: 'refresh' } })
  await act(async () => toolFrameReplied({ type: 'toolFrame.reply', requestId: again.requestId, result: { content: [] } }))
  expect(posted.at(-1)).toEqual({ jsonrpc: '2.0', id: 3, result: { content: [] } })
  await fromPageRpc({ id: 4, method: 'tools/call', params: { name: 'refresh' } })
  const third = sent.at(-1) as Extract<ClientMessage, { type: 'toolFrame.request' }>
  await act(async () => toolFrameReplied({ type: 'toolFrame.reply', requestId: third.requestId, ask: 'Run refresh on Weather' }))
  await act(async () => button('Deny')!.click())
  expect(posted.at(-1)).toMatchObject({ id: 4, error: { message: 'The user didn’t allow it' } })
})

test('a page’s message waits for Send, then goes to the chat saying who sent it, steered while a turn runs', async () => {
  const { posted, fromPageRpc } = await shown(true)
  await fromPageRpc({ id: 5, method: 'ui/message', params: { role: 'user', content: { type: 'text', text: 'Plan a trip to Oslo' } } })
  expect(sent.some((m) => m.type === 'chat.send')).toBe(false)
  await act(async () => button('Send')!.click())
  expect(sent.at(-1)).toEqual({ type: 'chat.send', chatId: 'c1', text: fromPage('Weather: Forecast', 'Plan a trip to Oslo'), steer: true })
  expect(posted.at(-1)).toEqual({ jsonrpc: '2.0', id: 5, result: {} })
  expect(messageTextOf({ content: [{ type: 'image' }] })).toBeUndefined()
})

test('a link waits for Open in browser; Open larger and Esc switch display mode', async () => {
  const opened = vi.spyOn(window, 'open').mockImplementation(() => null)
  const { posted, fromPageRpc } = await shown()
  await fromPageRpc({ id: 6, method: 'ui/open-link', params: { url: 'https://example.com/a' } })
  expect(opened).not.toHaveBeenCalled()
  await act(async () => button('Open in browser')!.click())
  expect(opened).toHaveBeenCalledWith('https://example.com/a', '_blank', 'noopener,noreferrer')
  await act(async () => button('Open larger')!.click())
  expect(host.querySelector('[role="dialog"]')).not.toBeNull()
  expect(document.activeElement?.textContent).toBe('Close')
  await act(async () => dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })))
  expect(host.querySelector('[role="dialog"]')).toBeNull()
  await fromPageRpc({ id: 8, method: 'ui/request-display-mode', params: { mode: 'fullscreen' } })
  expect(posted.at(-1)).toMatchObject({ id: 8, result: { mode: 'fullscreen' } })
  expect(host.querySelector('[role="dialog"]')).not.toBeNull()
})

test('Hide app folds the page away without reloading it', async () => {
  const { iframe } = await shown()
  await act(async () => button('Hide app')!.click())
  expect(iframe!.parentElement!.className).toContain('hidden')
  await act(async () => button('Show app')!.click())
  expect(host.querySelector('iframe')).toBe(iframe)
})

test('a page that can’t load says so inline', async () => {
  await shown(false, 'The page is missing')
  expect(host.textContent).toContain('Couldn’t show Weather: Forecast: The page is missing')
  expect(host.querySelector('iframe')).toBeNull()
})

test('a tool row with a page stays in view when its turn’s steps fold', () => {
  const tool = (toolId: string, frame?: true): Item => ({
    kind: 'tool',
    toolId,
    name: 'n',
    summary: '',
    state: 'done',
    output: '',
    ...(frame && { frame: { id: 'x', extension: 'mcp', label: 'L' } }),
  })
  const rows = foldSteps([{ kind: 'user', text: 'hi' }, tool('a'), tool('b'), tool('c', true), { kind: 'text', text: 'done' }], false)
  expect(rows.some((row) => 'item' in row && row.item.kind === 'tool' && row.item.toolId === 'c')).toBe(true)
})
