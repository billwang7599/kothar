// What each HTTP route answers, to the last header, for every method and for a file that isn't there. The headers are
// what keeps a file an agent wrote from running as Kothar's own page, and they differ between routes on purpose, so a
// change to one shows here.
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Core } from './core.ts'
import { openRemoteAccess, type PhoneRedeemed } from './remote-access.ts'
import { startServer } from './server.ts'
import { DEVICE_KEY_HEADER } from './shared.ts'

const UI = 'http://localhost:4318'
const PUBLIC = 'https://box.example.ts.net'
const TOKEN = 'window-token-0123456789'

const cleanups: (() => void | Promise<void>)[] = []
let port = 0
let phone: PhoneRedeemed
beforeAll(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kothar-server-routes-'))
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }))
  const file = (name: string) => {
    const path = join(dir, name)
    writeFileSync(path, 'hello')
    utimesSync(path, 1_700_000_000, 1_700_000_000)
    return path
  }
  const png = file('a.png')
  const pdf = file('a.pdf')
  const text = file('a.txt')
  file('index.html')
  const own: Record<string, unknown> = {
    startupProblems: () => [],
    serveMcp: () => async (_request: unknown, response: { writeHead: (status: number) => { end: () => void } }) => response.writeHead(202).end(),
    attachment: (_chat: string, name: string) =>
      name === 'a.png' ? { path: png, mimeType: 'image/png', name } : name === 'a.txt' ? { path: text, mimeType: 'text/html', name: 'a b.txt' } : name === 'gone' ? { path: join(dir, 'gone'), mimeType: 'image/png', name } : undefined,
    chatImage: (_chat: string, path: string) => (path === 'a.png' ? { path: png, mimeType: 'image/png', size: 5 } : path === 'none' ? undefined : { error: path }),
    chatFile: (_chat: string, path: string) => (path === 'a.pdf' ? { path: pdf, mimeType: 'application/pdf', size: 5 } : path === 'none' ? undefined : { error: path }),
    extensionFile: (_id: string, path: string) => (path === 'a.png' ? { path: png, mimeType: 'image/png' } : undefined),
    receiveUpload: async () => ({ id: '0'.repeat(32), size: 5 }),
  }
  const core = new Proxy(own, { get: (target, key: string) => (key in target ? target[key] : key === 'then' ? undefined : () => []) })
  const access = openRemoteAccess({ garage: dir, app: '0.0.0', name: 'box' })
  access.setPublicOrigin(PUBLIC, true)
  phone = access.redeemPhone(access.createPairingCode().code, 'Phone') as PhoneRedeemed
  const server = await startServer({ core: core as unknown as Core, port: 0, uiOrigin: UI, token: TOKEN, uiDir: dir, access })
  cleanups.push(() => server.close())
  port = server.port
})
afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

// One line for an answer: its status, every header but the ones Node adds to all, and its body.
const answer = (method: string, path: string, headers: Record<string, string> = { origin: UI }) =>
  new Promise<string>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let body = ''
      res.on('data', (chunk) => (body += chunk))
      res.on('end', () => {
        const { date: _date, connection: _connection, 'keep-alive': _keepAlive, ...rest } = res.headers
        const named = Object.entries(rest).map(([name, value]) => `${name}: ${String(value).replaceAll(phone.read, '<read>')}`)
        resolve([res.statusCode, ...named.sort(), JSON.stringify(body)].join(' | '))
      })
    })
    req.on('error', reject)
    req.end()
  })
const answers = async (path: string, headers?: Record<string, string>) => ({
  GET: await answer('GET', path, headers),
  HEAD: await answer('HEAD', path, headers),
  POST: await answer('POST', path, headers),
})
const withToken = (path: string) => `${path}${path.includes('?') ? '&' : '?'}token=${TOKEN}`

it('a chat’s attachment', async () => {
  expect(await answers(withToken('/chats/c/attachments/a.png'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-security-policy: sandbox | content-type: image/png | transfer-encoding: chunked | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-security-policy: sandbox | content-type: image/png | x-content-type-options: nosniff | """,
      "POST": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-security-policy: sandbox | content-type: image/png | transfer-encoding: chunked | x-content-type-options: nosniff | "hello"",
    }
  `)
  expect(await answers(withToken('/chats/c/attachments/a.txt'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-disposition: attachment; filename*=UTF-8''a%20b.txt | content-security-policy: sandbox | content-type: application/octet-stream | transfer-encoding: chunked | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-disposition: attachment; filename*=UTF-8''a%20b.txt | content-security-policy: sandbox | content-type: application/octet-stream | x-content-type-options: nosniff | """,
      "POST": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-disposition: attachment; filename*=UTF-8''a%20b.txt | content-security-policy: sandbox | content-type: application/octet-stream | transfer-encoding: chunked | x-content-type-options: nosniff | "hello"",
    }
  `)
  expect(await answers(withToken('/chats/c/attachments/none'))).toMatchInlineSnapshot(`
    {
      "GET": "404 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "404 | cache-control: no-store | """,
      "POST": "404 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  expect(await answer('GET', withToken('/chats/c/attachments/gone'))).toMatchInlineSnapshot(`"404 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answer('GET', withToken('/chats/%/attachments/a.png'))).toMatchInlineSnapshot(`"404 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answers('/chats/c/attachments/a.png?token=wrong')).toMatchInlineSnapshot(`
    {
      "GET": "401 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "401 | cache-control: no-store | """,
      "POST": "401 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
})

it('a picture in a chat’s reply', async () => {
  expect(await answers(withToken('/chats/c/image?path=a.png'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-length: 5 | content-security-policy: sandbox; default-src 'none'; style-src 'unsafe-inline' | content-type: image/png | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-length: 5 | content-security-policy: sandbox; default-src 'none'; style-src 'unsafe-inline' | content-type: image/png | x-content-type-options: nosniff | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  expect(await answers(withToken('/chats/c/image?path=none'))).toMatchInlineSnapshot(`
    {
      "GET": "404 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "404 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  for (const [why, status] of [['not-found', 404], ['not-image', 415], ['too-big', 413], ['cleaned-up', 410]] as const) {
    expect(await answer('GET', withToken(`/chats/c/image?path=${why}`))).toBe(`${status} | access-control-allow-origin: ${UI} | cache-control: no-store | transfer-encoding: chunked | ""`)
  }
  expect(await answers('/chats/c/image?path=a.png&token=wrong')).toMatchInlineSnapshot(`
    {
      "GET": "401 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "401 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
})

it('a file in an extension’s view of a chat', async () => {
  expect(await answers(withToken('/chats/c/file?path=a.pdf'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-length: 5 | content-security-policy: sandbox | content-type: application/pdf | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-length: 5 | content-security-policy: sandbox | content-type: application/pdf | x-content-type-options: nosniff | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  expect(await answers(withToken('/chats/c/file?path=none'))).toMatchInlineSnapshot(`
    {
      "GET": "404 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "404 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  for (const [why, status] of [['not-found', 404], ['not-image', 415], ['too-big', 413], ['cleaned-up', 404]] as const) {
    expect(await answer('GET', withToken(`/chats/c/file?path=${why}`))).toBe(`${status} | access-control-allow-origin: ${UI} | cache-control: no-store | transfer-encoding: chunked | ""`)
  }
  expect(await answers('/chats/c/file?path=a.pdf&token=wrong')).toMatchInlineSnapshot(`
    {
      "GET": "401 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "401 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
})

it('a picture in an extension’s own folders', async () => {
  expect(await answers(withToken('/extensions/x/files?path=a.png'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-security-policy: sandbox | content-type: image/png | transfer-encoding: chunked | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-security-policy: sandbox | content-type: image/png | x-content-type-options: nosniff | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  expect(await answers(withToken('/extensions/x/files?path=none'))).toMatchInlineSnapshot(`
    {
      "GET": "404 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "404 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
  expect(await answers('/extensions/x/files?path=a.png&token=wrong')).toMatchInlineSnapshot(`
    {
      "GET": "401 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "401 | cache-control: no-store | """,
      "POST": "405 | cache-control: no-store | transfer-encoding: chunked | """,
    }
  `)
})

it('a phone reading by its cookie, whose answers name no token to keep out of a cache', async () => {
  const headers = { cookie: `__Host-kothar-device=${phone.read}` }
  expect(await answers('/chats/c/image?path=a.png', headers)).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | content-length: 5 | content-security-policy: sandbox; default-src 'none'; style-src 'unsafe-inline' | content-type: image/png | x-content-type-options: nosniff | "hello"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | content-length: 5 | content-security-policy: sandbox; default-src 'none'; style-src 'unsafe-inline' | content-type: image/png | x-content-type-options: nosniff | """,
      "POST": "405 | transfer-encoding: chunked | """,
    }
  `)
  expect(await answer('GET', '/chats/c/attachments/a.png', { ...headers, origin: PUBLIC })).toMatchInlineSnapshot(`"200 | access-control-allow-origin: https://box.example.ts.net | content-security-policy: sandbox | content-type: image/png | transfer-encoding: chunked | x-content-type-options: nosniff | "hello""`)
})

it('uploads', async () => {
  const id = '0'.repeat(32)
  expect(await answers(withToken('/uploads'))).toMatchInlineSnapshot(`
    {
      "GET": "405 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """,
      "HEAD": "405 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | """,
      "POST": "200 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-type: application/json | transfer-encoding: chunked | "{\\"id\\":\\"00000000000000000000000000000000\\",\\"size\\":5}"",
    }
  `)
  expect(await answer('OPTIONS', '/uploads')).toMatchInlineSnapshot(`"204 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | """`)
  expect(await answer('DELETE', withToken('/uploads'))).toMatchInlineSnapshot(`"405 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answer('DELETE', withToken(`/uploads/${id}`))).toMatchInlineSnapshot(`"204 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | """`)
  expect(await answer('POST', withToken(`/uploads/${id}`))).toMatchInlineSnapshot(`"405 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answer('POST', '/uploads?token=wrong')).toMatchInlineSnapshot(`"401 | access-control-allow-headers: content-type, x-kothar-device | access-control-allow-methods: POST, DELETE | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answer('POST', withToken('/uploads'), {})).toMatchInlineSnapshot(`"403 | cache-control: no-store | transfer-encoding: chunked | """`)
})

it('fonts: refusals (the list itself is this machine’s)', async () => {
  expect(await answer('HEAD', withToken('/fonts'))).toMatchInlineSnapshot(`"405 | cache-control: no-store | """`)
  expect(await answer('POST', withToken('/fonts'))).toMatchInlineSnapshot(`"405 | cache-control: no-store | transfer-encoding: chunked | """`)
  expect(await answer('GET', '/fonts?token=wrong')).toMatchInlineSnapshot(`"401 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | transfer-encoding: chunked | """`)
})

it('that a Kothar answers here', async () => {
  expect(await answers('/.well-known/kothar')).toMatchInlineSnapshot(`
    {
      "GET": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-type: application/json | transfer-encoding: chunked | vary: Origin | "{\\"app\\":\\"0.0.0\\",\\"protocol\\":1,\\"min\\":1,\\"name\\":\\"box\\",\\"pairing\\":\\"code\\"}"",
      "HEAD": "200 | access-control-allow-origin: http://localhost:4318 | cache-control: no-store | content-type: application/json | vary: Origin | """,
      "POST": "405 | transfer-encoding: chunked | """,
    }
  `)
  expect(await answer('GET', '/.well-known/kothar', {})).toMatchInlineSnapshot(`"200 | cache-control: no-store | content-type: application/json | transfer-encoding: chunked | "{\\"app\\":\\"0.0.0\\",\\"protocol\\":1,\\"min\\":1,\\"name\\":\\"box\\",\\"pairing\\":\\"code\\"}""`)
  expect(await answer('GET', '/.well-known/kothar', { origin: 'https://evil.example' })).toMatchInlineSnapshot(`"403 | transfer-encoding: chunked | """`)
})

it('whether this browser is a paired phone', async () => {
  expect(await answers('/device', {})).toMatchInlineSnapshot(`
    {
      "GET": "401 | cache-control: no-store | content-type: application/json | transfer-encoding: chunked | "{\\"error\\":\\"not-paired\\"}"",
      "HEAD": "405 | """,
      "POST": "405 | transfer-encoding: chunked | """,
    }
  `)
  expect(await answer('GET', '/device', { cookie: `__Host-kothar-device=${phone.read}` })).toMatchInlineSnapshot(`"401 | cache-control: no-store | content-type: application/json | set-cookie: __Host-kothar-device=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0 | transfer-encoding: chunked | "{\\"error\\":\\"not-paired\\"}""`)
  expect(await answer('GET', '/device', { cookie: `__Host-kothar-device=${phone.read}`, [DEVICE_KEY_HEADER]: phone.key })).toMatchInlineSnapshot(`"200 | cache-control: no-store | content-type: application/json | set-cookie: __Host-kothar-device=<read>; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=34560000 | transfer-encoding: chunked | "{\\"name\\":\\"box\\"}""`)
  expect(await answer('GET', '/device')).toMatchInlineSnapshot(`"403 | transfer-encoding: chunked | """`)
})

it('pairing: refusals', async () => {
  expect(await answers('/pair', { origin: PUBLIC })).toMatchInlineSnapshot(`
    {
      "GET": "405 | access-control-allow-origin: https://box.example.ts.net | transfer-encoding: chunked | vary: Origin | """,
      "HEAD": "405 | access-control-allow-origin: https://box.example.ts.net | vary: Origin | """,
      "POST": "415 | access-control-allow-origin: https://box.example.ts.net | transfer-encoding: chunked | vary: Origin | """,
    }
  `)
  expect(await answer('OPTIONS', '/pair', { origin: PUBLIC })).toMatchInlineSnapshot(`"204 | access-control-allow-headers: content-type | access-control-allow-methods: POST | access-control-allow-origin: https://box.example.ts.net | vary: Origin | """`)
  expect(await answer('POST', '/pair', { origin: PUBLIC, 'content-type': 'application/json', 'content-length': '0' })).toMatchInlineSnapshot(`"400 | access-control-allow-origin: https://box.example.ts.net | transfer-encoding: chunked | vary: Origin | """`)
  expect(await answer('POST', '/pair')).toMatchInlineSnapshot(`"403 | transfer-encoding: chunked | """`)
})

it('agents’ tools, the app’s page and anything else', async () => {
  expect(await answers('/mcp')).toMatchInlineSnapshot(`
    {
      "GET": "202 | transfer-encoding: chunked | """,
      "HEAD": "202 | """,
      "POST": "202 | transfer-encoding: chunked | """,
    }
  `)
  expect(await answer('POST', '/mcp', { 'x-forwarded-host': 'box' })).toMatchInlineSnapshot(`"403 | transfer-encoding: chunked | """`)
  expect(await answers('/anything')).toMatchInlineSnapshot(`
    {
      "GET": "200 | cache-control: no-cache | content-length: 5 | content-security-policy: frame-ancestors 'none' | content-type: text/html; charset=utf-8 | etag: "5-18bcfe56800" | last-modified: Tue, 14 Nov 2023 22:13:20 GMT | x-frame-options: DENY | "hello"",
      "HEAD": "200 | cache-control: no-cache | content-length: 5 | content-security-policy: frame-ancestors 'none' | content-type: text/html; charset=utf-8 | etag: "5-18bcfe56800" | last-modified: Tue, 14 Nov 2023 22:13:20 GMT | x-frame-options: DENY | """,
      "POST": "200 | cache-control: no-cache | content-length: 5 | content-security-policy: frame-ancestors 'none' | content-type: text/html; charset=utf-8 | etag: "5-18bcfe56800" | last-modified: Tue, 14 Nov 2023 22:13:20 GMT | x-frame-options: DENY | "hello"",
    }
  `)
  expect(await answers(withToken('/a.txt'))).toMatchInlineSnapshot(`
    {
      "GET": "200 | cache-control: no-store | content-length: 5 | content-type: application/octet-stream | "hello"",
      "HEAD": "200 | cache-control: no-store | content-length: 5 | content-type: application/octet-stream | """,
      "POST": "200 | cache-control: no-store | content-length: 5 | content-type: application/octet-stream | "hello"",
    }
  `)
  expect(await answers('/assets/none.js')).toMatchInlineSnapshot(`
    {
      "GET": "404 | transfer-encoding: chunked | """,
      "HEAD": "404 | """,
      "POST": "404 | transfer-encoding: chunked | """,
    }
  `)
})
