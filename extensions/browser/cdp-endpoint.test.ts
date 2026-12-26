// The local DevTools endpoint by itself, with no Chrome behind it: who may connect, and how connections end.
import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import { WebSocket } from 'ws'
import { type CdpEndpoint, type CdpEndpointOptions, createCdpEndpoint } from './cdp-endpoint.ts'
import { sendBrokenFrame, statusesOf } from './test-bad-requests.ts'

const cleanups: (() => unknown)[] = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function create(options: Partial<CdpEndpointOptions> = {}) {
  const endpoint = createCdpEndpoint({ browser: 'Chrome/Test', whyNot: () => undefined, handle: async (client) => ({ space: client.space }), ...options })
  cleanups.push(() => endpoint.close())
  return endpoint
}

async function setup(options: Partial<CdpEndpointOptions> = {}) {
  const endpoint = create(options)
  const port = await endpoint.listen(0)
  const path = (space: string) => new URL(endpoint.url(space)).pathname
  return { endpoint, port, path }
}

/** A client connected as Kothar's own is: to the address /json/version gives. */
async function connect(endpoint: CdpEndpoint, space: string) {
  const { webSocketDebuggerUrl } = await (await fetch(`${endpoint.url(space)}/json/version`)).json()
  const ws = new WebSocket(webSocketDebuggerUrl)
  cleanups.push(() => ws.terminate())
  await once(ws, 'open')
  const next = async () => JSON.parse(String((await once(ws, 'message'))[0]))
  const ask = (message: object) => {
    const answer = next()
    ws.send(JSON.stringify(message))
    return answer
  }
  return { ws, next, ask }
}

/** A promise and what settles it. */
const gate = <T = void>() => Promise.withResolvers<T>()

it('serves a space its own address, and its client’s calls, answers and errors', async () => {
  const { endpoint, port } = await setup({
    handle: async (client, method, params, sessionId) => {
      if (method === 'Page.fail') throw new Error('No such page')
      return { space: client.space, method, params, sessionId }
    },
  })
  const version = await (await fetch(`${endpoint.url('a space/é')}/json/version`)).json()
  expect(version).toMatchObject({ Browser: 'Chrome/Test', 'Protocol-Version': '1.3' })
  expect(version.webSocketDebuggerUrl).toContain(`ws://127.0.0.1:${port}/`)
  const { ask } = await connect(endpoint, 'a space/é')
  expect(await ask({ id: 1, method: 'Page.enable', params: { a: 1 }, sessionId: 'S1' })).toEqual({
    id: 1,
    sessionId: 'S1',
    result: { space: 'a space/é', method: 'Page.enable', params: { a: 1 }, sessionId: 'S1' },
  })
  expect(await ask({ id: 2, method: 'Page.fail', sessionId: 'S1' })).toEqual({ id: 2, sessionId: 'S1', error: { code: -32000, message: 'No such page' } })
})

it('refuses a wrong or missing token, a missing space and a path it doesn’t serve', async () => {
  const { port, path } = await setup()
  const [, token] = path('sales').split('/') as [string, string]
  const other = (token.startsWith('A') ? 'B' : 'A') + token.slice(1)
  for (const wrong of [
    `/${other}/sales`, // as long as the right one
    `/${token.slice(1)}/sales`,
    `/${token}x/sales`,
    '/sales',
    '//sales',
    `/${token}`,
    '',
  ]) {
    expect(await statusesOf(port, `${wrong}/json/version`), wrong).toEqual([404, 404])
    expect(await statusesOf(port, `${wrong}/cdp`), wrong).toEqual([404, 404])
  }
  for (const unknown of ['', '/json/new', '/json/version/more', '/cdp/more', '/extension']) {
    expect(await statusesOf(port, path('sales') + unknown), unknown).toEqual([404, 404])
  }
  expect(await statusesOf(port, '/extension')).toEqual([404, 404])
  for (const unreadable of ['//', '/%']) expect(await statusesOf(port, unreadable), unreadable).toEqual([400, 400])
})

it('refuses any request with an Origin, as a web page’s has, but says nothing more to one without the token', async () => {
  const { port, path } = await setup()
  for (const origin of ['https://evil.example', 'http://127.0.0.1', 'chrome-extension://abc', 'null']) {
    expect((await statusesOf(port, `${path('sales')}/json/version`, { origin }))[0], origin).toBe(403)
    expect((await statusesOf(port, `${path('sales')}/cdp`, { origin }))[1], origin).toBe(403)
    expect(await statusesOf(port, '/wrong/sales/cdp', { origin }), origin).toEqual([404, 404])
  }
})

it('with no Chrome, says why to its client and opens no socket', async () => {
  const { endpoint, port, path } = await setup({ whyNot: () => 'Chrome is closed' })
  const answer = await fetch(`${endpoint.url('sales')}/json/version`)
  expect([answer.status, await answer.text()]).toEqual([503, 'Chrome is closed'])
  expect((await statusesOf(port, `${path('sales')}/cdp`))[1]).toBe(404)
})

it('turns down a call no agent may make before its owner sees it', async () => {
  const handle = vi.fn(async () => ({}))
  const { endpoint } = await setup({ handle })
  const { ask } = await connect(endpoint, 'sales')
  expect((await ask({ id: 1, method: 'Browser.close' })).error.message).toBe("Browser.close isn't allowed in your own Chrome")
  // No tab's session: an empty one is none.
  expect((await ask({ id: 2, method: 'Runtime.evaluate', sessionId: '' })).error.message).toMatch(/isn't allowed/)
  expect(handle).not.toHaveBeenCalled()
})

it('sends a space’s events only to its own clients that asked for its tabs', async () => {
  const { endpoint } = await setup({ handle: async (client, method) => void (client.autoAttach ||= method === 'Target.setAutoAttach') })
  const sales = await connect(endpoint, 'sales')
  const quiet = await connect(endpoint, 'sales')
  const web = await connect(endpoint, 'web')
  expect(endpoint.isWatched('sales')).toBe(false)
  await sales.ask({ id: 1, method: 'Target.setAutoAttach' })
  await web.ask({ id: 1, method: 'Target.setAutoAttach' })
  expect([endpoint.isWatched('sales'), endpoint.isWatched('none')]).toEqual([true, false])
  const heard = sales.next()
  endpoint.sendToSpace('sales', { method: 'Page.loadEventFired' })
  expect(await heard).toEqual({ method: 'Page.loadEventFired' })
  // The next thing each of the others hears is its own answer, not the event.
  for (const { ask } of [quiet, web]) expect(await ask({ id: 2, method: 'Target.setDiscoverTargets' })).toEqual({ id: 2, result: {} })
})

it('a socket that closes with a call going, or breaks the protocol, leaves the others served', async () => {
  const reached = gate()
  const answer = gate<object>()
  const { endpoint, port, path } = await setup({
    handle: async (client, method) => {
      client.autoAttach = true
      if (method !== 'Page.slow') return {}
      reached.resolve()
      return await answer.promise
    },
  })
  const leaving = await connect(endpoint, 'leaving')
  const staying = await connect(endpoint, 'sales')
  leaving.ws.send(JSON.stringify({ id: 1, method: 'Page.slow', sessionId: 'S1' }))
  await reached.promise
  leaving.ws.terminate()
  await vi.waitFor(() => expect(endpoint.isWatched('leaving')).toBe(false))
  answer.resolve({ late: true })
  await sendBrokenFrame(port, `${path('sales')}/cdp`)
  for (const odd of ['not JSON', 'null', '1']) staying.ws.send(odd)
  expect(await staying.ask({ id: 2, method: 'Page.enable', sessionId: 'S1' })).toEqual({ id: 2, sessionId: 'S1', result: {} })
})

it('closes every client with the reason when Chrome goes, and still serves the next', async () => {
  const { endpoint } = await setup()
  const open = [await connect(endpoint, 'sales'), await connect(endpoint, 'web')]
  const ends = open.map(({ ws }) => once(ws, 'close'))
  endpoint.closeClients('Chrome disconnected')
  for (const [code, reason] of await Promise.all(ends)) expect([code, String(reason)]).toEqual([1011, 'Chrome disconnected'])
  expect(await (await connect(endpoint, 'sales')).ask({ id: 1, method: 'Page.enable', sessionId: 'S1' })).toMatchObject({ id: 1, result: { space: 'sales' } })
})

it('close() ends sockets still open, its owner’s own too, and frees the port', async () => {
  const { endpoint, port } = await setup({ others: { extension: ({ accept }) => accept(() => {}) } })
  const { ws } = await connect(endpoint, 'sales')
  const own = new WebSocket(`ws://127.0.0.1:${port}/extension`)
  await once(own, 'open')
  const ends = [once(ws, 'close'), once(own, 'close')]
  await endpoint.close()
  await Promise.all(ends)
  await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow()
  expect(await create().listen(port)).toBe(port)
  // Closing again, or one that never listened, is no error.
  await endpoint.close()
  await create().close()
})

it('can listen again after its port was taken', async () => {
  const { port } = await setup()
  const second = create()
  await expect(second.listen(port)).rejects.toThrow(/EADDRINUSE/)
  const other = await second.listen(0)
  expect(new URL(second.url('sales')).port).toBe(String(other))
  // The address its owner told Chrome of, when that's another.
  expect(new URL(second.url('sales', port)).port).toBe(String(port))
})

it('leaves a connection of its owner’s to its owner, whatever its Origin', async () => {
  const seen: (string | undefined)[] = []
  const { port } = await setup({
    others: {
      extension: ({ url, request, refuse, accept }) => {
        seen.push(request.headers.origin)
        if (url.searchParams.get('token') !== 'right') return refuse(403)
        accept((ws) => ws.send('hello'))
      },
    },
  })
  expect(await statusesOf(port, '/extension?token=wrong')).toEqual([404, 403])
  const ws = new WebSocket(`ws://127.0.0.1:${port}/extension?token=right`, { origin: 'chrome-extension://abc' })
  cleanups.push(() => ws.terminate())
  expect(String((await once(ws, 'message'))[0])).toBe('hello')
  expect(seen).toEqual([undefined, 'chrome-extension://abc'])
})
