import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { ComputerError } from './computer-errors.ts'
import { pairOverHttps, protocolGap } from './pairing.ts'

const TOKEN = 'paired-device-token-0123456789abcdef'
type Handler = (path: string, body: string, res: ServerResponse) => void
const seen: { method?: string; path?: string; body: string; headers: IncomingHttpHeaders }[] = []
const closers: (() => void)[] = []
afterEach(() => {
  seen.length = 0
  for (const close of closers.splice(0)) close()
})

async function fakeServer(handler: Handler) {
  const http = createServer((req, res) => {
    let body = ''
    req.on('data', (chunk) => (body += chunk))
    req.on('end', () => {
      seen.push({ method: req.method, path: req.url, body, headers: req.headers })
      handler(req.url ?? '', body, res)
    })
  })
  await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve))
  closers.push(() => {
    http.closeAllConnections()
    http.close()
  })
  return `http://127.0.0.1:${(http.address() as AddressInfo).port}`
}

const json = (res: ServerResponse, status: number, body: unknown) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body))
const kothar = (pair: (body: string, res: ServerResponse) => void, wellKnown: unknown = { app: '0.7.0', protocol: 1, name: 'Bill’s box', pairing: 'code' }): Handler =>
  (path, body, res) => {
    if (path === '/.well-known/kothar') return json(res, 200, wellKnown)
    if (path === '/pair') return pair(body, res)
    res.writeHead(404).end()
  }

const failure = async (run: Promise<unknown>) => {
  try {
    await run
  } catch (error) {
    return error instanceof ComputerError ? error.info() : { kind: 'other', message: String(error) }
  }
  return { kind: 'none', message: '' }
}

describe('pairing over https', () => {
  it('checks the server first, then trades the code for a token', async () => {
    const address = await fakeServer(kothar((_body, res) => json(res, 200, { token: TOKEN, deviceId: 'abc123' })))
    const paired = await pairOverHttps({ address, code: ' KOTHAR-7F3Q-2K9D ', device: 'Bill’s MacBook' })
    expect(paired).toEqual({ origin: address, name: 'Bill’s box', token: TOKEN, deviceId: 'abc123' })
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual(['GET /.well-known/kothar', 'POST /pair'])
    expect(JSON.parse(seen[1]!.body)).toEqual({ code: 'KOTHAR-7F3Q-2K9D', device: 'Bill’s MacBook' })
    expect(seen[1]!.headers.origin).toBe(address)
  })

  it.each([
    ['expired', 'code-expired', 'That code has expired. Run kothar server pair for a new one.'],
    ['used', 'code-used', 'That code was already used. Run kothar server pair for a new one.'],
    ['bad-code', 'bad-code', 'That code isn’t right. Check it, or run kothar server pair for a new one.'],
    ['toString', 'pair-failed', 'Couldn’t pair with Bill’s box. Check that Kothar server is running there.'],
  ])('says plainly when the code is %s', async (error, kind, message) => {
    const address = await fakeServer(kothar((_body, res) => json(res, 400, { error })))
    expect(await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).toEqual({ kind, message })
  })

  it('says so when it’s throttled', async () => {
    const address = await fakeServer(kothar((_body, res) => json(res, 429, {})))
    expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('rate-limited')
  })

  it('never sends the code to something that isn’t a Kothar server', async () => {
    for (const notKothar of [{ hello: 1 }, 'not json', { app: 1, protocol: '1' }]) {
      const address = await fakeServer((path, _body, res) =>
        typeof notKothar === 'string' ? res.writeHead(200).end(notKothar) : json(res, 200, notKothar),
      )
      expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('not-kothar')
    }
    expect(seen.every((s) => s.path === '/.well-known/kothar')).toBe(true)
  })

  it('never follows a redirect with the code', async () => {
    const address = await fakeServer((path, _body, res) =>
      path === '/.well-known/kothar' ? res.writeHead(302, { location: 'https://elsewhere.example/' }).end() : res.writeHead(500).end(),
    )
    expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('not-kothar')
    expect(seen).toHaveLength(1)
  })

  it('refuses a server on another protocol before pairing', async () => {
    const newer = await fakeServer(kothar(() => {}, { app: '2.0.0', protocol: 2, name: 'box' }))
    expect(await failure(pairOverHttps({ address: newer, code: 'KOTHAR-1', device: 'Mac' }))).toEqual({
      kind: 'server-newer',
      message: 'box runs a newer Kothar. Update this app to connect.',
    })
    const older = await fakeServer(kothar(() => {}, { app: '0.5.0', protocol: 0, name: 'box' }))
    expect((await failure(pairOverHttps({ address: older, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('server-older')
  })

  it('pairs with a newer server that still takes this protocol', async () => {
    const address = await fakeServer(kothar((_body, res) => json(res, 200, { token: TOKEN, deviceId: 'abc123' }), { app: '2.0.0', protocol: 2, min: 1, name: 'box' }))
    expect((await pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' })).token).toBe(TOKEN)
  })

  it('refuses a newer server that no longer takes this protocol', async () => {
    const address = await fakeServer(kothar(() => {}, { app: '3.0.0', protocol: 3, min: 2, name: 'box' }))
    expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('server-newer')
    expect(seen.map((s) => s.path)).toEqual(['/.well-known/kothar'])
  })

  it.each([
    // An app two changes on, which still speaks the first of them.
    [{ protocol: 1, min: 1 }, 'server-older'],
    [{ protocol: 1 }, 'server-older'],
    [{ protocol: 2, min: 1 }, undefined],
    [{ protocol: 3, min: 3 }, undefined],
    [{ protocol: 4, min: 3 }, undefined],
    [{ protocol: 4, min: 4 }, 'server-newer'],
    // No min, or one that makes no sense: only its own protocol.
    [{ protocol: 2 }, undefined],
    [{ protocol: 4 }, 'server-newer'],
    [{ protocol: 4, min: '1' }, 'server-newer'],
    [{ protocol: 2, min: 9 }, undefined],
  ])('with an app that speaks 2 and 3, a server that says %j: %s', (server, gap) => {
    expect(protocolGap(server, { protocol: 3, min: 2 })).toBe(gap)
  })

  it('refuses a token that isn’t one', async () => {
    const address = await fakeServer(kothar((_body, res) => json(res, 200, { token: 'x', deviceId: 'abc' })))
    expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('pair-failed')
  })

  it('says unreachable, without the network’s words, when nothing answers', async () => {
    const address = await fakeServer(() => {})
    closers.splice(0).forEach((close) => close())
    expect(await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).toEqual({
      kind: 'unreachable',
      message: 'Can’t reach 127.0.0.1. Is it on, and are you on the tailnet?',
    })
  })

  it('checks the address and code before sending anything', async () => {
    expect((await failure(pairOverHttps({ address: 'http://box.tail1.ts.net', code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('insecure-url')
    expect((await failure(pairOverHttps({ address: 'https://box.ts.net', code: 'a;b', device: 'Mac' }))).kind).toBe('bad-code')
    expect(seen).toEqual([])
  })

  it('caps what it reads', async () => {
    const address = await fakeServer((_path, _body, res) => json(res, 200, { app: '1', protocol: 1, name: 'x'.repeat(100_000) }))
    expect((await failure(pairOverHttps({ address, code: 'KOTHAR-1', device: 'Mac' }))).kind).toBe('not-kothar')
  })
})
