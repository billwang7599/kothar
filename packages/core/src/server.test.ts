import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { request as httpRequest } from 'node:http'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import type { ActivityEvent, Extension, SentTurn } from '@kothar/extension-api'
import { afterEach, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createFakeAdapter } from './adapters/fake.ts'
import { sandboxingMachine } from './adapters/test-machine.ts'
import { openCore } from './core.ts'
import { WORKER_INSTRUCTIONS } from './workers.ts'
import { startServer } from './server.ts'
import {
  BAD_TOKEN_CLOSE_CODE,
  GLOBAL_CONTEXT,
  type Adapter,
  type CoreMessage,
  type EngineEvent,
  type SessionOptions,
  type ThinkingLevel,
} from './shared.ts'
import { until } from './test-wait.ts'

const origin = 'http://localhost:4318'
const token = 'test-token-0123456789'
const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function start(port = 0, cliToken?: string) {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const project = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const core = openCore({
    garage,
    adapters: [createFakeAdapter(undefined, 0)],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
  })
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  cleanups.push(async () => {
    await core.close()
    rmSync(garage, { recursive: true, force: true })
    rmSync(project, { recursive: true, force: true })
  })
  const server = await startServer({
    core,
    port,
    uiOrigin: origin,
    token,
    cliToken,
  })
  cleanups.push(() => server.close())
  const base = `ws://127.0.0.1:${server.port}`
  return { base, url: `${base}/?token=${token}`, project, garage, core }
}

function connect(url: string, headers: { origin?: string; headers?: Record<string, string> }) {
  const socket = new WebSocket(url, headers)
  const messages: CoreMessage[] = []
  socket.on('message', (data) => messages.push(JSON.parse(String(data))))
  socket.on('error', () => {})
  cleanups.push(() => socket.terminate())
  return { socket, messages }
}

it('rejects other origins', async () => {
  const { url } = await start()
  for (const headers of [{ origin: 'http://evil.example' }, {}]) {
    const { socket } = connect(url, headers)
    const status = await new Promise<number>((resolve) =>
      socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0)),
    )
    expect(status).toBe(403)
  }
})

it("takes the CLI's token only from a socket with no Origin, and the UI's only from the UI's origin", async () => {
  const cliToken = 'cli-token-0123456789'
  const { base } = await start(0, cliToken)
  const closeOf = (query: string, headers: { origin?: string }) => {
    const { socket, messages } = connect(`${base}/?token=${query}`, headers)
    return new Promise<{ code: number; messages: CoreMessage[] }>((resolve) =>
      socket.on('close', (code) => resolve({ code, messages })),
    )
  }
  // The wrong token for each kind of client is refused before anything is sent.
  for (const [query, headers] of [[token, {}], [cliToken, { origin }]] as const) {
    expect(await closeOf(query, headers)).toEqual({ code: BAD_TOKEN_CLOSE_CODE, messages: [] })
  }
  // Another origin is still refused outright, whichever token it brings.
  const evil = connect(`${base}/?token=${cliToken}`, { origin: 'http://evil.example' })
  expect(
    await new Promise<number>((resolve) => evil.socket.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))),
  ).toBe(403)
  const cli = connect(`${base}/?token=${cliToken}`, {})
  await until(() => cli.messages.length > 0)
  expect(cli.messages[0]?.type).toBe('snapshot')
})

it('compresses a socket from elsewhere, and never one straight from this machine', async () => {
  const { url, core } = await start()
  // A first frame worth compressing: a chat with a long reply in its latest page.
  core.handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true }, () => {})
  core.handle({ type: 'chat.create', name: 'Long' }, () => {})
  const opened = (socket: WebSocket) => new Promise<void>((resolve) => socket.once('open', () => resolve()))
  // As Tailscale Serve passes a phone's socket on: its X-Forwarded-Host, the phone's Host.
  const through = connect(url, { origin, headers: { host: 'mac.tail1.ts.net', 'x-forwarded-host': 'mac.tail1.ts.net' } })
  const straight = connect(url, { origin })
  await Promise.all([opened(through.socket), opened(straight.socket)])
  expect(through.socket.extensions).toContain('permessage-deflate')
  expect(straight.socket.extensions).toBe('')
  await until(() => through.messages.length > 0 && straight.messages.length > 0)
  // The same snapshot either way.
  expect(through.messages[0]).toEqual(straight.messages[0])
  expect((through.messages[0] as { chats: { name: string }[] }).chats.map((c) => c.name)).toContain('Long')
})

it('rejects with a readable error when the port is taken, leaving nothing uncaught', async () => {
  const taken = createServer()
  await new Promise<void>((resolve) => taken.listen(0, '127.0.0.1', resolve))
  cleanups.push(() => new Promise<void>((resolve) => taken.close(() => resolve())))
  const { port } = taken.address() as AddressInfo
  const uncaught: unknown[] = []
  const onUncaught = (error: unknown) => uncaught.push(error)
  process.on('uncaughtException', onUncaught)
  cleanups.push(() => void process.off('uncaughtException', onUncaught))

  await expect(start(port)).rejects.toThrow(`Port ${port} is in use, so Kothar may already be running.`)
  // real-time: absence check: no uncaught error after a failed start
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(uncaught).toEqual([])
})

it('closes connections without the right token before sending anything', async () => {
  const { base } = await start()
  for (const query of ['', '?token=', '?token=wrong', `?token=${token.slice(0, -1)}X`, `?token=${token}x`]) {
    const { socket, messages } = connect(`${base}/${query}`, { origin })
    const close = await new Promise<{ code: number; reason: string }>((resolve) =>
      socket.on('close', (code, reason) => resolve({ code, reason: String(reason) })),
    )
    expect(close).toEqual({ code: BAD_TOKEN_CLOSE_CODE, reason: 'Missing or wrong token' })
    expect(messages).toEqual([])
  }
})

it('sends a snapshot, then broadcasts to every client', async () => {
  const { url, project } = await start()
  const a = connect(url, { origin })
  const b = connect(url, { origin })
  await until(() => a.messages.length > 0 && b.messages.length > 0)
  expect(a.messages[0]).toMatchObject({
    type: 'snapshot',
    engines: [{ id: 'fake', enabled: false }],
    chats: [],
    accounts: [{ engine: 'fake', active: 'default' }],
    modelLists: { chat: [], workers: [] },
    memory: {},
    extensions: [],
    workers: { start: true, limit: 4, instructions: { id: 'instructions', text: WORKER_INSTRUCTIONS, default: WORKER_INSTRUCTIONS } },
    // The global AGENTS.md, for Settings → Agents → About you with no chat open.
    instructions: { path: expect.stringMatching(/\/AGENTS\.md$/), text: '' },
  })

  expect(a.messages[0]).not.toHaveProperty('projects')

  a.socket.send(JSON.stringify({ type: 'chat.create', name: 'App', folders: [project] }))
  await until(() => b.messages.some((m) => m.type === 'chat.added'))
  const added = b.messages.find((m) => m.type === 'chat.added')
  if (added?.type !== 'chat.added') throw new Error('no chat')

  a.socket.send(JSON.stringify({ type: 'chat.setModel', chatId: added.chat.id, engine: 'nope', model: 'x' }))
  await until(() => a.messages.some((m) => m.type === 'error'))
  a.socket.send(JSON.stringify({ type: 'engine.setEnabled', engine: 'fake', enabled: true }))
  await until(() => b.messages.some((m) => m.type === 'engine.updated' && m.engine.enabled))
  a.socket.send(JSON.stringify({ type: 'chat.rename', chatId: added.chat.id, name: 'App 2' }))
  await until(() => b.messages.some((m) => m.type === 'chat.updated'))
  expect(b.messages.some((m) => m.type === 'error')).toBe(false)

  a.socket.send(JSON.stringify({ type: 'chat.send', chatId: added.chat.id, text: 'hi' }))
  await until(() => b.messages.some((m) => m.type === 'chat.status' && m.status === 'waiting'))
  expect(b.messages.some((m) => m.type === 'chat.delta')).toBe(true)

  a.socket.send(JSON.stringify({ type: 'chat.send', chatId: added.chat.id, text: 'again' }))
  await until(() => b.messages.some((m) => m.type === 'chat.queue' && m.queue[0]?.text === 'again'))
  expect(b.messages.some((m) => m.type === 'error')).toBe(false)
})

it('answers bad messages with an error', async () => {
  const { url } = await start()
  const a = connect(url, { origin })
  await until(() => a.messages.length > 0)
  a.socket.send('not json')
  a.socket.send(JSON.stringify({ type: 'chat.send', chatId: 'nope', text: 'hi' }))
  await until(() => a.messages.filter((m) => m.type === 'error').length === 2)
})

it("answers a request for a chat that's gone with an error, and keeps running, async handlers too", async () => {
  // A second window, one reconnecting after a restart, or a card left from a discarded subagent can name a chat that
  // no longer exists. These handlers are async, so they reject rather than throw; that used to end the core.
  const { url } = await start()
  const a = connect(url, { origin })
  await until(() => a.messages.length > 0)
  const gone = { chatId: 'gone1234', extension: 'plan' }
  const stale = [
    { type: 'extension.message.action', ...gone, action: 'a', entry: 1 },
    { type: 'extension.detail.get', ...gone, detail: 'x', entry: 1 },
    { type: 'extension.noteView.get', ...gone, noteView: 'card', key: 'k' },
    { type: 'extension.noteView.action', ...gone, noteView: 'card', key: 'k', action: { name: 'a' } },
    { type: 'extension.toggle', ...gone, toggle: 't', on: true },
    { type: 'chat.rename', chatId: 'gone1234', name: 'x' },
    { type: 'acpAgent.save', agent: { id: 'fake' } },
  ]
  for (const message of stale) a.socket.send(JSON.stringify(message))
  const errors = () => a.messages.filter((m) => m.type === 'error')
  await until(() => errors().length === stale.length)
  expect(errors().filter((m) => /Unknown chat "gone1234"/.test(String(m.message)))).toHaveLength(stale.length - 1)
  // Still answering.
  a.socket.send(JSON.stringify({ type: 'search', id: 7, query: 'x' }))
  await until(() => a.messages.some((m) => m.type === 'search.results'))
  expect(a.socket.readyState).toBe(WebSocket.OPEN)
})

it('serves the UI folder when given one', async () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const uiDir = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  mkdirSync(join(uiDir, 'assets'))
  writeFileSync(join(uiDir, 'index.html'), '<html>kothar</html>')
  writeFileSync(join(uiDir, 'assets', 'app.js'), 'console.log(1)')
  writeFileSync(join(garage, 'secret.txt'), 'secret')
  const core = openCore({
    garage,
    adapters: [createFakeAdapter(undefined, 0)],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
  })
  const server = await startServer({
    core,
    port: 0,
    uiOrigin: origin,
    token,
    uiDir,
  })
  cleanups.push(async () => {
    await core.close()
    rmSync(garage, { recursive: true, force: true })
    rmSync(uiDir, { recursive: true, force: true })
  })
  cleanups.push(() => server.close())
  const base = `http://127.0.0.1:${server.port}`

  const index = await fetch(`${base}/`)
  expect(index.headers.get('content-type')).toContain('text/html')
  expect(await index.text()).toBe('<html>kothar</html>')
  const script = await fetch(`${base}/assets/app.js`)
  expect(script.headers.get('content-type')).toContain('text/javascript')
  expect(await script.text()).toBe('console.log(1)')
  expect(await (await fetch(`${base}/projects/x`)).text()).toBe('<html>kothar</html>')
  const escaped = await fetch(`${base}/..%2f${basename(garage)}%2fsecret.txt`)
  expect(await escaped.text()).not.toContain('secret')
})

it("serves a chat's attachments with the token, images and PDFs inline and anything else as a download", async () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const core = openCore({
    garage,
    adapters: [createFakeAdapter([], 0)],
    defaultEngine: 'fake',
    machine: sandboxingMachine,
  })
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const server = await startServer({ core, port: 0, uiOrigin: origin, token })
  cleanups.push(async () => {
    await core.close()
    rmSync(garage, { recursive: true, force: true })
  })
  cleanups.push(() => server.close())
  const handle = (m: Parameters<typeof core.handle>[0]) => core.handle(m, () => {})
  handle({ type: 'engine.setEnabled', engine: 'fake', enabled: true })
  handle({ type: 'chat.create', name: 'Mine' })
  const mine = core.chats().find((c) => c.name === 'Mine')!.id
  const upload = (name: string, mimeType: string, text: string) => ({
    name,
    mimeType,
    base64: Buffer.from(text).toString('base64'),
  })
  handle({
    type: 'chat.send',
    chatId: mine,
    text: 'files',
    attachments: [
      upload('shot.png', 'image/png', 'png bytes'),
      upload('page é.html', 'text/html', '<script>'),
      upload('doc.pdf', 'application/pdf', '%PDF-1.4'),
    ],
  })
  handle({ type: 'chat.create', name: 'Other' })
  const other = core.chats().find((c) => c.name === 'Other')!
  await until(() => core.chats().every((c) => c.status === 'idle'))
  const base = `http://127.0.0.1:${server.port}`
  const get = (path: string, key = token) => fetch(`${base}${path}?token=${encodeURIComponent(key)}`)

  const image = await get(`/chats/${mine}/attachments/shot.png`)
  expect(image.status).toBe(200)
  expect(image.headers.get('content-type')).toBe('image/png')
  expect(image.headers.get('content-disposition')).toBeNull()
  expect(image.headers.get('x-content-type-options')).toBe('nosniff')
  expect(image.headers.get('content-security-policy')).toBe('sandbox')
  expect(image.headers.get('access-control-allow-origin')).toBe(origin)
  expect(await image.text()).toBe('png bytes')
  const pdf = await get(`/chats/${mine}/attachments/doc.pdf`)
  expect(pdf.headers.get('content-type')).toBe('application/pdf')
  expect(pdf.headers.get('content-disposition')).toBeNull()
  expect(pdf.headers.get('content-security-policy')).toBe('sandbox')
  expect(pdf.headers.get('x-content-type-options')).toBe('nosniff')
  const page = await get(`/chats/${mine}/attachments/${encodeURIComponent('page é.html')}`)
  expect(page.headers.get('content-type')).toBe('application/octet-stream')
  expect(page.headers.get('content-disposition')).toBe(`attachment; filename*=UTF-8''page%20%C3%A9.html`)
  expect(page.headers.get('content-security-policy')).toBe('sandbox')
  expect(await page.text()).toBe('<script>')

  // A URL carrying the token is never kept in Chromium's disk cache, where any program could read it: not a file, not a
  // refusal.
  for (const response of [image, pdf, page, await get(`/chats/${mine}/attachments/shot.png`, 'wrong'), await get('/chats/nope/attachments/x.png')]) {
    expect(response.headers.get('cache-control'), response.url).toBe('no-store')
  }
  expect((await get(`/chats/${mine}/attachments/shot.png`, 'wrong')).status).toBe(401)
  expect((await fetch(`${base}/chats/${mine}/attachments/shot.png`)).status).toBe(401)
  for (const path of [
    `/chats/${mine}/attachments/log.jsonl`,
    `/chats/${mine}/attachments/%2E%2E%2Flog.jsonl`,
    `/chats/${mine}/attachments/..%2Fchat.json`,
    `/chats/${mine}/attachments/%E0%A4%A`,
    `/chats/${other.id}/attachments/shot.png`,
    '/chats/nope/attachments/shot.png',
  ]) {
    expect((await get(path)).status, path).toBe(404)
  }
})

it('takes a file streamed ahead, past the WebSocket message limit, from the window only, for a message to send', async () => {
  const { base, url } = await start()
  const http = base.replace('ws:', 'http:')
  // `duplex: 'half'` lets a body be a stream (Node's fetch asks for it; the DOM's RequestInit type doesn't know it). A
  // string or Blob doesn't mind it.
  const post = (body: BodyInit, headers: Record<string, string> = { origin }, key = token) => {
    const init: RequestInit & { duplex: 'half' } = { method: 'POST', body, headers, duplex: 'half' }
    return fetch(`${http}/uploads?token=${key}`, init)
  }
  const preflight = await fetch(`${http}/uploads`, { method: 'OPTIONS', headers: { origin } })
  expect(preflight.status).toBe(204)
  expect(preflight.headers.get('access-control-allow-origin')).toBe(origin)
  expect(preflight.headers.get('access-control-allow-methods')).toContain('DELETE')
  expect((await post('x', { origin: 'http://evil.test' })).status).toBe(403)
  expect((await post('x', {})).status).toBe(403)
  expect((await post('x', { origin }, 'wrong')).status).toBe(401)

  // Over ws's 100 MiB message limit even before base64. Streamed 1 MiB at a time as it's read, never held whole: one
  // 110 MiB array (and its Blob copy) is what failed with "fetch failed" on a machine short of memory.
  const chunk = new Uint8Array(1024 * 1024).fill(7)
  const size = 110 * chunk.length
  let sent = 0
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent === size) return controller.close()
      sent += chunk.length
      controller.enqueue(chunk)
    },
  })
  const response = await post(body)
  expect(response.status).toBe(200)
  expect(response.headers.get('access-control-allow-origin')).toBe(origin)
  const staged = (await response.json()) as { id: string; size: number }
  expect(staged).toEqual({ id: expect.stringMatching(/^[0-9a-f]{32}$/), size })

  const dropped = (await (await post('bye')).json()) as { id: string }
  const remove = await fetch(`${http}/uploads/${dropped.id}?token=${token}`, { method: 'DELETE', headers: { origin } })
  expect(remove.status).toBe(204)

  const { socket, messages } = connect(url, { origin })
  await until(() => messages.some((m) => m.type === 'snapshot'))
  socket.send(JSON.stringify({ type: 'engine.setEnabled', engine: 'fake', enabled: true }))
  socket.send(JSON.stringify({ type: 'chat.create', name: 'Big' }))
  await until(() => messages.some((m) => m.type === 'chat.added'))
  const added = messages.find((m) => m.type === 'chat.added')
  if (added?.type !== 'chat.added') throw new Error('no chat')
  const send = (uploadId: string, name: string) =>
    socket.send(JSON.stringify({ type: 'chat.send', chatId: added.chat.id, text: 'big', attachments: [{ name, mimeType: 'video/mp4', uploadId, size }] }))
  send(dropped.id, 'gone.mp4')
  await until(() => messages.some((m) => m.type === 'error'))
  expect(messages.find((m) => m.type === 'error')).toMatchObject({ message: expect.stringContaining('gone.mp4 is no longer waiting') })
  send(staged.id, 'clip.mp4')
  await until(() =>
    messages.some((m) => m.type === 'chat.entry' && m.entry.type === 'user.message' && m.entry.attachments?.[0]?.size === size),
  )
})

// POSTs to /uploads by hand: with length, a Content-Length that says so (nothing need follow); body, chunks sent
// chunked. The status and body the core answers with.
function postUpload(http: string, { length, body = [] }: { length?: number; body?: Buffer[] }) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const headers: Record<string, string | number> = { origin, 'content-type': 'application/octet-stream' }
    if (length !== undefined) headers['content-length'] = length
    const req = httpRequest(`${http}/uploads?token=${token}`, { method: 'POST', headers }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.flushHeaders()
    for (const chunk of body) req.write(chunk)
    // A declared length that's never sent: the core must answer from the header alone.
    if (length === undefined) req.end()
  })
}

it('refuses a streamed file past the largest attachment in Settings, by its length or as it streams, keeping nothing', async () => {
  const { base, garage, core } = await start()
  const http = base.replace('ws:', 'http:')
  const uploads = join(garage, 'uploads')
  const staged = () => (existsSync(uploads) ? readdirSync(uploads) : [])

  // The default, 200 MB: a bigger file is refused from its Content-Length, before a byte of it is read.
  const declared = await postUpload(http, { length: 200_000_001 })
  expect(declared.status).toBe(413)
  expect(JSON.parse(declared.text).error).toBe('This file is 200 MB. The most you can attach is 200 MB: change it in Settings → General.')
  expect(staged()).toEqual([])

  // A lower limit: a body with no length is cut off once it passes it, and what was written is deleted.
  core.handle({ type: 'attachmentLimit.set', bytes: 1000 }, () => {})
  const streamed = await postUpload(http, { body: [Buffer.alloc(600), Buffer.alloc(600)] })
  expect(streamed.status).toBe(413)
  expect(JSON.parse(streamed.text).error).toContain('The most you can attach is 1 KB')
  expect(staged()).toEqual([])
  // Under it, still taken.
  const fits = await postUpload(http, { body: [Buffer.alloc(1000)] })
  expect(fits.status).toBe(200)
  expect(staged()).toHaveLength(1)
})

it("serves pictures from an extension's own folders with the token, and nothing else", async () => {
  const garage = mkdtempSync(join(tmpdir(), 'kothar-test-'))
  const pictures: Extension = { id: 'pictures', name: 'Pictures', description: '', enabledByDefault: true }
  const core = openCore({ garage, adapters: [createFakeAdapter([], 0)], defaultEngine: 'fake', machine: sandboxingMachine, extensions: [pictures] })
  const server = await startServer({ core, port: 0, uiOrigin: origin, token })
  cleanups.push(async () => {
    await core.close()
    rmSync(garage, { recursive: true, force: true })
  })
  cleanups.push(() => server.close())
  const own = join(garage, 'extensions', 'pictures')
  mkdirSync(own, { recursive: true })
  writeFileSync(join(own, 'a.png'), 'png bytes')
  writeFileSync(join(own, 'a.html'), '<script>')
  writeFileSync(join(garage, 'settings.png'), 'not its own')
  const base = `http://127.0.0.1:${server.port}`
  const get = (extension: string, path: string, key = token) =>
    fetch(`${base}/extensions/${extension}/files?path=${encodeURIComponent(path)}&token=${encodeURIComponent(key)}`)
  const ok = await get('pictures', join(own, 'a.png'))
  expect(ok.status).toBe(200)
  expect(ok.headers.get('content-type')).toBe('image/png')
  expect(ok.headers.get('x-content-type-options')).toBe('nosniff')
  expect(ok.headers.get('content-security-policy')).toBe('sandbox')
  expect(await ok.text()).toBe('png bytes')
  expect(ok.headers.get('cache-control')).toBe('no-store')
  expect((await get('pictures', join(own, 'a.png'), 'wrong')).status).toBe(401)
  expect((await fetch(`${base}/extensions/pictures/files?path=${encodeURIComponent(join(own, 'a.png'))}`)).status).toBe(401)
  expect((await fetch(`${base}/extensions/pictures/files?path=${encodeURIComponent(join(own, 'a.png'))}&token=${token}`, { method: 'POST' })).status).toBe(405)
  for (const [extension, path] of [
    ['pictures', join(own, 'a.html')],
    ['pictures', join(garage, 'settings.png')],
    ['pictures', join(own, '..', '..', 'settings.png')],
    ['nope', join(own, 'a.png')],
    ['pictures', 'a.png'],
  ]) {
    expect((await get(extension!, path!)).status, `${extension} ${path}`).toBe(404)
  }
  // Off, it serves nothing.
  core.handle({ type: 'extension.setEnabled', extensionId: 'pictures', enabled: false }, () => {})
  expect((await get('pictures', join(own, 'a.png'))).status).toBe(404)
})

it('serves no files without a UI folder', async () => {
  const { base } = await start()
  const response = await fetch(base.replace('ws:', 'http:'))
  expect(response.ok).toBe(false)
})

const heldOffers = {
  models: ['large', 'small'],
  thinking: ['low', 'high'] as ThinkingLevel[],
}

const mainExtension: Extension = {
  id: 'main-extension',
  name: 'Main extension',
  description: '',
  enabledByDefault: true,
  chats: [{ id: 'main', name: 'Main', instructions: 'MAIN ROLE', seesAll: true }],
  tools: [
    {
      name: 'make_space',
      description: 'Make a space and start it',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          prompt: { type: 'string' },
          folders: { type: 'array', items: { type: 'string' } },
          engine: { type: 'string' },
        },
        required: ['name'],
      },
      offered: (caller) => caller.id === 'main',
      run({ prompt, ...spec }, { host }) {
        const chat = host.createChat(spec as { name: string })
        if (typeof prompt === 'string') host.send(chat.id, prompt)
        return { chatId: chat.id }
      },
    },
  ],
}

async function startHeld({ kotharMcp = true, extensions = [mainExtension], steering = false } = {}) {
  const garage = realpathSync(mkdtempSync(join(tmpdir(), 'kothar-test-')))
  const sessions: {
    options: SessionOptions
    prompt?: string
    end: (reply?: string, error?: string) => void
    emit: (event: EngineEvent) => void
    interrupted?: boolean
    steered?: string[]
  }[] = []
  const held: Adapter = {
    id: 'held',
    kotharMcp,
    detect: async () => ({ installed: true, signedIn: true, ...heldOffers }),
    start(_machine, options, emit: (event: EngineEvent) => void) {
      const end = (reply?: string, error?: string) => {
        if (reply !== undefined) emit({ type: 'text.completed', text: reply })
        emit({ type: 'turn.completed', ...(error && { error }) })
      }
      const session: (typeof sessions)[number] = { options, end, emit }
      sessions.push(session)
      return {
        prompt: (text) => {
          session.prompt = text
          emit({ type: 'turn.started' })
        },
        interrupt: () => {
          session.interrupted = true
        },
        respond: () => {},
        close: () => {},
        ...(steering && { steer: (_id: string, text: string) => void (session.steered ??= []).push(text) }),
      }
    },
  }
  const core = openCore({
    garage,
    adapters: [held],
    defaultEngine: 'held',
    machine: sandboxingMachine,
    extensions,
  })
  core.handle({ type: 'engine.setEnabled', engine: 'held', enabled: true }, () => {})
  core.handle({ type: 'workFolder.set', path: join(garage, 'work') }, () => {})
  const messages: CoreMessage[] = []
  core.onMessage((m) => messages.push(m))
  const server = await startServer({ core, port: 0, uiOrigin: origin, token })
  // Awaited: closing stops every process of the machine, which all these cores share (localMachine), so a close still
  // running would kill the next test's git, and the garage would be removed while the core still writes to it.
  cleanups.push(async () => {
    await core.close(true)
    rmSync(garage, { recursive: true, force: true })
  })
  cleanups.push(() => server.close())
  const mcpUrl = `http://127.0.0.1:${server.port}/mcp`
  const post = (bearer: string, name: string, args: Record<string, unknown> = {}) =>
    fetch(mcpUrl, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${bearer}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
  const tool = async (bearer: string, name: string, args: Record<string, unknown> = {}) => {
    const { result } = await (await post(bearer, name, args)).json()
    return { isError: result.isError === true, text: result.content[0].text as string }
  }
  const json = async (bearer: string, name: string, args: Record<string, unknown> = {}) => {
    const result = await tool(bearer, name, args)
    expect(result).toMatchObject({ isError: false })
    return JSON.parse(result.text)
  }
  const send = (chatId: string, text: string) => {
    core.handle({ type: 'chat.send', chatId, text }, () => {})
    return sessions.at(-1)!
  }
  const owners = new Map<(typeof sessions)[number], string>()
  core.onMessage((m) => {
    if (m.type === 'chat.entry' && m.entry.type === 'turn.started') owners.set(sessions.at(-1)!, m.chatId)
  })
  const sessionsOf = (chatId: string) => sessions.filter((s) => owners.get(s) === chatId)
  const sessionOf = (chatId: string) => sessionsOf(chatId).at(-1)!
  // when(check): resolves once check() holds, checked now and after each message the core sends (after `owners` sees
  // it). For a state that real work (git, here) reaches, however long that takes under load: unlike a count of polls,
  // it can't run out before the work is done.
  const waiters = new Set<() => void>()
  core.onMessage(() => {
    for (const waiter of [...waiters]) waiter()
  })
  const when = (check: () => boolean) =>
    new Promise<void>((resolve) => {
      const waiter = () => {
        if (!check()) return
        waiters.delete(waiter)
        resolve()
      }
      waiters.add(waiter)
      waiter()
    })
  // The tools a session's token is offered, with their input schemas.
  const rpcList = async (bearer: string) =>
    (
      await (
        await fetch(mcpUrl, {
          method: 'POST',
          headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
        })
      ).json()
    ).result.tools
  return { core, garage, messages, sessions, sessionOf, sessionsOf, mcpUrl, post, tool, json, send, rpcList, when }
}

it("gives a main chat's session the Kothar MCP server, only while the session lives", async () => {
  const { core, mcpUrl, post, json, send } = await startHeld()
  const session = send('main', 'hi')
  const bearer = session.options.kotharMcp?.token ?? ''
  expect(session.options.kotharMcp).toEqual({ url: mcpUrl, token: expect.any(String), dir: expect.any(String) })
  expect(await json(bearer, 'list_chats')).toEqual([])
  expect((await post('wrong', 'list_chats')).status).toBe(401)
  expect((await post('', 'list_chats')).status).toBe(401)

  session.end()
  expect((await post(bearer, 'list_chats')).status).toBe(401)
  core.handle({ type: 'chat.create', name: 'Side' }, () => {})
  const named = core.chats().find((c) => c.id !== 'main')!
  expect(send(named.id, 'hi').options.kotharMcp).toEqual({ url: mcpUrl, token: expect.any(String), dir: expect.any(String) })
})

// A tools/list to /mcp sent by hand, so Host and proxy headers can be set as Tailscale Serve or a tunnel would.
function mcpWith(url: string, bearer: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; text: string }>((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const all = { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers }
    const req = httpRequest(url, { method: 'POST', headers: all }, (response) => {
      let text = ''
      response.on('data', (chunk) => (text += chunk))
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

it("answers agents' tool calls only when they come straight to the core, never through Tailscale Serve or a proxy", async () => {
  const { mcpUrl, send } = await startHeld()
  const bearer = send('main', 'hi').options.kotharMcp!.token
  const direct = await mcpWith(mcpUrl, bearer)
  expect(direct.status).toBe(200)
  expect(direct.text).toContain('list_chats')

  const own = new URL(mcpUrl).host
  const throughProxy: Record<string, string>[] = [
    // As Serve sends it: the tailnet name as Host, and its own forwarding headers.
    { host: 'box.tail1234.ts.net', 'x-forwarded-host': 'box.tail1234.ts.net', 'x-forwarded-proto': 'https', 'x-forwarded-for': '100.64.0.7' },
    { host: 'box.tail1234.ts.net' },
    // A forged local Host still carries what the proxy added.
    { host: own, 'x-forwarded-for': '100.64.0.7' },
    { host: own, 'x-forwarded-host': own },
    { host: own, forwarded: 'for=100.64.0.7' },
    { host: own, 'tailscale-user-login': 'someone@example.com' },
    { host: own, 'x_forwarded_for': '100.64.0.7' },
    // An SSH tunnel from another local port.
    { host: '127.0.0.1:14317' },
    { host: `localhost:${new URL(mcpUrl).port}` },
  ]
  for (const headers of throughProxy) {
    const valid = await mcpWith(mcpUrl, bearer, headers)
    const invalid = await mcpWith(mcpUrl, 'wrong', headers)
    expect(valid, JSON.stringify(headers)).toEqual({ status: 403, text: '' })
    // The same answer either way: a refused caller can't learn whether a key is valid.
    expect(invalid).toEqual(valid)
  }
  expect((await mcpWith(mcpUrl, bearer)).status).toBe(200)
})

it("runs an extension's tool, whose host makes a top-level chat and starts it, shown like ones the user made", async () => {
  const { core, garage, messages, sessions, tool, json, send } = await startHeld()
  const bearer = send('main', 'hi').options.kotharMcp!.token
  const folder = join(garage, 'made', 'app')
  mkdirSync(folder, { recursive: true })

  const bad = { name: 'App', prompt: 'x', folders: [folder], engine: 'nope' }
  expect(await tool(bearer, 'make_space', bad)).toMatchObject({ isError: true })
  const made = { name: 'App', prompt: 'Look around', folders: [folder] }
  const { chatId } = await json(bearer, 'make_space', made)
  const child = core.chats().find((c) => c.id === chatId)
  const folders = [realpathSync(folder)]
  expect(child).toMatchObject({ name: 'App', folders, engine: 'held', status: 'running' })
  expect(child).not.toHaveProperty('parentId')
  expect(messages.some((m) => m.type === 'chat.added' && m.chat.id === chatId)).toBe(true)
  expect(sessions.at(-1)?.prompt).toBe('Look around')
  expect(sessions.at(-1)?.options).toMatchObject({ cwd: join(garage, 'work', chatId), extraDirs: folders })

  // Busy, the message waits for the end of the turn.
  expect(await json(bearer, 'send_message', { chatId, text: 'more' })).toEqual({ delivered: 'queued', replyComesBack: true })
  expect(chatIn(core, chatId).queue).toMatchObject([{ text: 'more' }])
  sessions.at(-1)!.end()
  expect(sessions.at(-1)?.prompt).toContain('more')
  sessions.at(-1)!.end()
  expect(await json(bearer, 'send_message', { chatId, text: 'again' })).toEqual({ delivered: 'sent', replyComesBack: true })
  expect(sessions.at(-1)?.prompt).toContain('again')
})

const handleOn = (core: ReturnType<typeof openCore>) => (m: Parameters<typeof core.handle>[0]) =>
  core.handle(m, () => {})
const workersOn = (core: ReturnType<typeof openCore>, limit?: number) =>
  handleOn(core)({ type: 'workers.set', start: true, ...(limit !== undefined && { limit }) })
const chatIn = (core: ReturnType<typeof openCore>, id: string) => core.chats().find((c) => c.id === id)!

it('lets every user chat spawn subagents while agents may start them, up to the limit of running ones', async () => {
  const { core, garage, sessions, post, tool, json, send } = await startHeld()
  const handle = handleOn(core)
  handle({ type: 'workers.set', start: false })
  const workshop = send('main', 'hi').options.kotharMcp!.token
  expect((await (await post(workshop, 'spawn_subagent', { task: 'x' })).json()).error.message).toBe(
    'Tool spawn_subagent not found',
  )
  handle({ type: 'chat.create', name: 'Side' })
  const subchat = core.chats().find((c) => c.id !== 'main')!
  const offered = send(subchat.id, 'hi').options
  expect(offered.instructions).not.toContain(WORKER_INSTRUCTIONS)
  // Only forget, which every chat gets: no spawn_subagent.
  expect((await (await post(offered.kotharMcp!.token, 'spawn_subagent', { task: 'x' })).json()).error.message).toBe(
    'Tool spawn_subagent not found',
  )

  workersOn(core, 1)
  handle({ type: 'chat.interrupt', chatId: subchat.id, force: true })
  const leading = send(subchat.id, 'again').options
  expect(leading.instructions).toContain(WORKER_INSTRUCTIONS)
  const lead = leading.kotharMcp!.token
  const { chatId } = await json(lead, 'spawn_subagent', { task: 'Read the tests' })
  expect(sessions.at(-1)?.options.instructions).not.toContain(WORKER_INSTRUCTIONS)
  expect(chatIn(core, chatId)).toMatchObject({
    name: 'Read the tests',
    parentId: subchat.id,
    worker: true,
    engine: 'held',
    status: 'running',
  })
  const cwd = join(garage, 'work', subchat.id)
  expect(sessions.at(-1)).toMatchObject({ prompt: 'Read the tests', options: { cwd } })
  expect(JSON.parse(readFileSync(join(garage, 'chats', chatId, 'chat.json'), 'utf8')).parentId).toBe(subchat.id)

  expect(await tool(lead, 'spawn_subagent', { task: 'More' })).toEqual({
    isError: true,
    text: expect.stringContaining('This chat already has 1 subagents running (yours and any its extensions started); the limit is 1.'),
  })
  sessions.at(-1)!.end('Done')
  expect((await json(lead, 'spawn_subagent', { task: 'More' })).chatId).not.toBe(chatId)
  expect((await json(workshop, 'list_chats')).map((c: { id: string }) => c.id)).toEqual([subchat.id])
})

it('leaves no empty subagent when spawn_subagent can’t send its task', async () => {
  const { core, garage, tool, send } = await startHeld()
  workersOn(core)
  const lead = send('main', 'hi').options.kotharMcp!.token
  const before = readdirSync(join(garage, 'chats'))
  // Switched off while the lead's turn runs on.
  handleOn(core)({ type: 'engine.setEnabled', engine: 'held', enabled: false })

  expect(await tool(lead, 'spawn_subagent', { task: 'Read the tests' })).toEqual({
    isError: true,
    text: expect.stringContaining('is off. Turn it on in Settings.'),
  })
  expect(core.chats().filter((c) => c.parentId === 'main')).toEqual([])
  expect(readdirSync(join(garage, 'chats'))).toEqual(before)
})

it('tells a chat that can spawn subagents the saved subagent instructions, or the default when blank', async () => {
  const { core, sessions, send } = await startHeld()
  workersOn(core)
  const setInstructions = (text: string) => handleOn(core)({ type: 'workers.prompt.set', text })
  setInstructions('Spawn one subagent per failing test.')
  const custom = send('main', 'hi').options.instructions
  expect(custom).toContain('Spawn one subagent per failing test.')
  expect(custom).not.toContain(WORKER_INSTRUCTIONS)
  sessions.at(-1)!.end()

  setInstructions('  \n')
  expect(send('main', 'again').options.instructions).toContain(WORKER_INSTRUCTIONS)
})

it("starts a subagent on the Subagents list, else the Chat list, or its role's list, not its parent's model", async () => {
  const plans: Extension = {
    id: 'planner',
    name: 'Planner',
    description: '',
    enabledByDefault: true,
    modelRoles: [{ id: 'planning', label: 'Planning' }],
  }
  const { core, garage, json, send, sessionOf } = await startHeld({ extensions: [mainExtension, plans] })
  const handle = handleOn(core)
  await core.refreshEngines()
  workersOn(core, -1)
  const [large, small] = heldOffers.models as [string, string]
  const row = (model: string, thinking: ThinkingLevel) => ({ engine: 'held', model, thinking })
  handle({ type: 'models.setList', role: 'chat', models: [row(large, 'high')] })
  handle({ type: 'models.setList', role: 'planning', models: [row(small, 'low')] })
  handle({ type: 'chat.setModel', chatId: 'main', engine: 'held', model: small, thinking: 'low' })
  const token = send('main', 'Plan it').options.kotharMcp!.token

  // The Workers list is empty, so a worker runs what Chat does, whatever its parent picked.
  const helper = (await json(token, 'spawn_subagent', { task: 'Go' })).chatId
  expect(chatIn(core, helper)).toMatchObject({ role: 'workers' })
  expect(chatIn(core, helper)).not.toHaveProperty('model')
  expect(sessionOf(helper).options).toMatchObject({ model: large, thinking: 'high' })

  const planner = (await json(token, 'spawn_subagent', { task: 'Plan', role: 'planning' })).chatId
  expect(sessionOf(planner).options).toMatchObject({ model: small, thinking: 'low' })
  expect(JSON.parse(readFileSync(join(garage, 'chats', planner, 'chat.json'), 'utf8')).role).toBe('planning')

  handle({ type: 'models.setList', role: 'workers', models: [row(small, 'high')] })
  const next = (await json(token, 'spawn_subagent', { task: 'Again' })).chatId
  expect(chatIn(core, next)).not.toHaveProperty('thinking')
  expect(sessionOf(next).options).toMatchObject({ model: small, thinking: 'high' })

  // The tool takes no engine: one an agent names anyway is dropped, and the core picks from the list as always.
  const named = (await json(token, 'spawn_subagent', { task: 'On held', engine: 'held' })).chatId
  expect(chatIn(core, named)).not.toHaveProperty('model')
  expect(chatIn(core, named)).toMatchObject({ run: { engine: 'held', model: small, thinking: 'high' } })
  // What runs is worked out each time, never saved with the chat.
  expect(JSON.parse(readFileSync(join(garage, 'chats', named, 'chat.json'), 'utf8'))).not.toHaveProperty('run')
})

it('starts a subagent on the model its agent names, over its role, while Agents pick models is on', async () => {
  const plans: Extension = {
    id: 'planner',
    name: 'Planner',
    description: '',
    enabledByDefault: true,
    modelRoles: [{ id: 'planning', label: 'Planning' }],
  }
  const { core, garage, json, tool, send, sessionOf, rpcList } = await startHeld({ extensions: [mainExtension, plans] })
  const handle = handleOn(core)
  await core.refreshEngines()
  workersOn(core, -1)
  const [large, small] = heldOffers.models as [string, string]
  handle({ type: 'models.setList', role: 'chat', models: [{ engine: 'held', model: large }] })
  handle({ type: 'models.setList', role: 'planning', models: [{ engine: 'held', model: large }] })
  const schemaOf = async (token: string) => (await rpcList(token)).find((t: { name: string }) => t.name === 'spawn_subagent').inputSchema

  // Off by default: no model to give.
  expect(core.workers().pickModels).toBe(false)
  const off = send('main', 'Plan it').options.kotharMcp!.token
  expect((await schemaOf(off)).properties.model).toBeUndefined()
  sessionOf('main').end()

  handle({ type: 'workers.set', pickModels: true })
  expect(core.workers().pickModels).toBe(true)
  expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers.pickModels).toBe(true)
  const token = send('main', 'Plan it').options.kotharMcp!.token
  expect((await schemaOf(token)).properties.model.description).toContain(`${small} (`)

  const picked = (await json(token, 'spawn_subagent', { task: 'Plan', role: 'planning', model: small })).chatId
  expect(chatIn(core, picked)).toMatchObject({ engine: 'held', model: small, run: { engine: 'held', model: small } })
  expect(sessionOf(picked).options).toMatchObject({ model: small })

  const wrong = await tool(token, 'spawn_subagent', { task: 'Nope', model: 'no-such-model' })
  expect(wrong.isError).toBe(true)
  expect(wrong.text).toContain('Model "no-such-model" isn\'t available. Pick one of:')
  expect(wrong.text).toContain(small)

  handle({ type: 'workers.set', pickModels: false })
  expect(JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8')).workers?.pickModels).toBeUndefined()
})

// Its chat goes once it reports, and with it the only copy of the task its name cut short: the report keeps it, for
// the report's heading. The lead's agent still reads only the short name.
it("keeps a subagent's whole task with its report when its name cuts the task short", async () => {
  const { core, sessionOf, json, send } = await startHeld()
  workersOn(core, -1)
  const parent = send('main', 'Plan it')
  const token = parent.options.kotharMcp!.token
  const task = 'Write the release notes for version 0.6.0 from the merged pull requests, grouped as New, Fixed and Changed'
  const { chatId } = await json(token, 'spawn_subagent', { task })
  const short = core.chats().find((c) => c.id === chatId)!.name
  expect(short.endsWith('…')).toBe(true)
  sessionOf(chatId).end('Drafted')
  expect(chatIn(core, 'main').queue).toMatchObject([{ text: 'Drafted', report: { chatId, name: short, task } }])
  parent.end('Waiting')
  const logged = chatIn(core, 'main').entries.find((e) => e.type === 'worker.report')
  expect(logged).toMatchObject({ name: short, task })
  expect(sessionOf('main').prompt).toContain(`Report from subagent "${short}" (${chatId})`)
  expect(sessionOf('main').prompt).not.toContain(task)

  // A task short enough to be its own name isn't kept twice.
  const whole = (await json(sessionOf('main').options.kotharMcp!.token, 'spawn_subagent', { task: 'Look again' })).chatId
  sessionOf(whole).end('Done')
  expect(chatIn(core, 'main').queue.at(-1)?.report).toEqual({ chatId: whole, name: 'Look again', upTo: expect.any(Number) })
})

it("wakes the parent with a subagent's final reply, queued while the parent is busy, then removes the subagent", async () => {
  const { core, garage, sessionOf, sessionsOf, json, tool, send } = await startHeld()
  workersOn(core, -1)
  const parent = send('main', 'Plan it')
  const token = parent.options.kotharMcp!.token
  const { chatId } = await json(token, 'spawn_subagent', { task: 'Search the docs' })
  expect(existsSync(join(garage, 'chats', chatId))).toBe(true)

  sessionOf(chatId).end('Found it')
  const report = { chatId, name: 'Search the docs' }
  expect(chatIn(core, 'main').queue).toMatchObject([{ text: 'Found it', report }])
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
  expect(existsSync(join(garage, 'chats', chatId))).toBe(false)
  expect(await tool(token, 'send_message', { chatId, text: 'more' })).toMatchObject({ isError: true })
  expect(await tool(token, 'read_chat', { chatId })).toMatchObject({ isError: true })
  core.handle({ type: 'chat.send', chatId: 'main', text: 'Also check the FAQ' }, () => {})
  parent.end('Waiting')
  const prompt = sessionOf('main').prompt!
  expect(prompt).toContain(`Report from subagent "Search the docs" (${chatId}):\n\nFound it`)
  expect(prompt.endsWith('New message from the user:\n\nAlso check the FAQ')).toBe(true)
  expect(chatIn(core, 'main').status).toBe('running')
  // The report is its own entry, apart from the user's words, so neither the UI nor memory takes it as theirs.
  const logged = chatIn(core, 'main').entries.filter((e) => e.type === 'user.message' || e.type === 'worker.report')
  expect(logged.slice(-2)).toMatchObject([
    { type: 'worker.report', text: 'Found it', ...report },
    { type: 'user.message', text: 'Also check the FAQ' },
  ])
  const lead = sessionOf('main')

  const stopped = (await json(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Look again' })).chatId
  lead.end('Thanks')
  sessionOf(stopped).end(undefined, 'Interrupted')
  const failed = `Report from subagent "Look again" (${stopped}):\n\n(No reply)\n\n(The turn ended early: Interrupted)`
  expect(sessionOf('main').prompt?.endsWith(failed)).toBe(true)
  expect(sessionOf('main').prompt).not.toContain('New message from the user')
  expect(chatIn(core, 'main').entries.at(-2)).toMatchObject({ type: 'worker.report', text: '', error: 'Interrupted' })
  expect(sessionsOf('main')).toHaveLength(3)
  expect(core.chats().some((c) => c.id === stopped)).toBe(false)
  expect(existsSync(join(garage, 'chats', stopped))).toBe(false)
})

it("lets a lead stop its running subagent as the Stop button does, and nothing outside its reach", async () => {
  const { core, garage, json, tool, send, sessionOf } = await startHeld()
  workersOn(core, -1)
  const handle = handleOn(core)
  handle({ type: 'chat.create', name: 'Lead' })
  handle({ type: 'chat.create', name: 'Other' })
  const [leadId, otherId] = core.chats().filter((c) => c.id !== 'main').map((c) => c.id) as [string, string]
  send(otherId, 'busy elsewhere')
  const lead = send(leadId, 'Plan it')
  const token = lead.options.kotharMcp!.token
  const { chatId } = await json(token, 'spawn_subagent', { task: 'Dig in' })

  const refused = (id: string) => ({ isError: true, text: `No chat "${id}" this chat can reach` })
  for (const id of ['main', leadId]) expect(await tool(token, 'stop_chat', { chatId: id })).toEqual(refused(id))
  // Spaces see each other (on by default), but a space never stops another space.
  const anotherSpace = "\"Other\" is another space: a space can't stop another space. Ask it with send_message instead."
  expect(await tool(token, 'stop_chat', { chatId: otherId })).toEqual({ isError: true, text: anotherSpace })
  expect(chatIn(core, otherId).status).toBe('running')
  expect(sessionOf(otherId).interrupted).toBeUndefined()

  expect(await tool(token, 'stop_chat', { chatId })).toEqual({ isError: false, text: `Stopping chat "${chatId}"` })
  expect(sessionOf(chatId).interrupted).toBe(true)
  expect(chatIn(core, chatId).status).toBe('stopping')
  expect((await tool(token, 'stop_chat', { chatId })).text).toBe(`Chat "${chatId}" is already stopping`)
  // The engine ends the turn, and the worker reports and goes, as after Stop in the UI.
  sessionOf(chatId).end(undefined, 'Interrupted')
  expect(chatIn(core, leadId).queue).toMatchObject([{ text: '', report: { chatId, name: 'Dig in' } }])
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
  expect(existsSync(join(garage, 'chats', chatId))).toBe(false)

  // Home reaches every space, and stopping an idle one says so.
  const homeToken = send('main', 'hi').options.kotharMcp!.token
  expect(await tool(homeToken, 'stop_chat', { chatId: otherId })).toMatchObject({ isError: false })
  expect(sessionOf(otherId).interrupted).toBe(true)
  sessionOf(otherId).end(undefined, 'Interrupted')
  expect(await tool(homeToken, 'stop_chat', { chatId: otherId })).toEqual({
    isError: false,
    text: `Chat "${otherId}" is already idle`,
  })
})

it('steers a message from send_message into a running turn whose engine can steer, and queues it while waiting', async () => {
  const { core, json, send, sessionOf } = await startHeld({ steering: true })
  workersOn(core, -1)
  const token = send('main', 'Plan it').options.kotharMcp!.token
  const { chatId } = await json(token, 'spawn_subagent', { task: 'Dig in' })
  expect(await json(token, 'send_message', { chatId, text: 'use y instead' })).toEqual({ delivered: 'steered' })
  expect(sessionOf(chatId).steered).toEqual(['use y instead'])
  expect(chatIn(core, chatId).queue).toMatchObject([{ text: 'use y instead', steering: true }])

  sessionOf(chatId).emit({ type: 'permission.requested', requestId: 'r1', name: 'Bash', kind: 'shell', summary: 'ls', input: {} })
  expect(chatIn(core, chatId).status).toBe('waiting')
  expect(await json(token, 'send_message', { chatId, text: 'after that' })).toEqual({ delivered: 'queued' })
  expect(sessionOf(chatId).steered).toEqual(['use y instead'])
  expect(chatIn(core, chatId).queue.at(-1)).toMatchObject({ text: 'after that' })
  expect(chatIn(core, chatId).queue.at(-1)).not.toHaveProperty('steering')
})

it("sends a limited turn again whole, a lead's reports included, and keeps a subagent sent again", async () => {
  const retried: string[] = []
  const retrier: Extension = {
    id: 'retrier',
    name: 'Retrier',
    description: '',
    enabledByDefault: true,
    onLimitReached({ chat }, { host }) {
      retried.push(chat.id)
      host.retry(chat.id)
    },
  }
  const { core, sessionOf, sessionsOf, json, send } = await startHeld({ extensions: [mainExtension, retrier] })
  workersOn(core, -1)
  const lead = send('main', 'Plan it')
  const { chatId } = await json(lead.options.kotharMcp!.token, 'spawn_subagent', { task: 'Search' })
  const limit = (chat: string) => {
    sessionOf(chat).emit({ type: 'limit.reached', message: 'Out of usage' })
    sessionOf(chat).end(undefined, 'Out of usage')
  }

  limit(chatId)
  expect(retried).toEqual([chatId])
  expect(chatIn(core, chatId).status).toBe('running')
  expect(sessionsOf(chatId)).toHaveLength(2)
  expect(sessionOf(chatId).prompt).toContain('Search')
  expect(chatIn(core, 'main').queue).toEqual([])

  // The report and the user's message wait for the lead together, so one turn starts with both.
  sessionOf(chatId).end('Found it')
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
  core.handle({ type: 'chat.send', chatId: 'main', text: 'Also the FAQ' }, () => {})
  lead.end('Waiting')
  limit('main')
  expect(retried).toEqual([chatId, 'main'])
  expect(sessionsOf('main')).toHaveLength(3)
  const again = sessionOf('main').prompt!
  expect(again).toContain(`Report from subagent "Search" (${chatId}):\n\nFound it`)
  expect(again.endsWith('New message from the user:\n\nAlso the FAQ')).toBe(true)
  const inputs = chatIn(core, 'main').entries.filter((e) => e.type === 'user.message' || e.type === 'worker.report')
  expect(inputs.slice(-4).map((e) => e.type)).toEqual([
    'worker.report',
    'user.message',
    'worker.report',
    'user.message',
  ])
})

it("gives a subagent its parent's items while it works, and never a chat's own AGENTS.md", async () => {
  const { core, garage, sessionOf, json, send } = await startHeld()
  const handle = handleOn(core)
  workersOn(core)
  handle({ type: 'chat.create', name: 'Side' })
  const subchat = core.chats().find((c) => c.id !== 'main')!
  writeFileSync(join(garage, 'AGENTS.md'), 'WORKSHOP')
  const notes = join(garage, 'notes.md')
  writeFileSync(notes, 'PARENT')
  handle({ type: 'context.add', chatId: subchat.id, section: 'files', path: notes })
  // Left from before spaces lost their own instructions: never read.
  writeFileSync(join(garage, 'chats', subchat.id, 'AGENTS.md'), 'OLD SPACE RULES')
  const lead = send(subchat.id, 'hi').options.kotharMcp!.token
  const { chatId } = await json(lead, 'spawn_subagent', { task: 'Go' })
  writeFileSync(join(garage, 'chats', chatId, 'AGENTS.md'), 'OWN')

  const itemsOf = (id: string) => {
    const replies: CoreMessage[] = []
    core.handle({ type: 'context.get', chatId: id }, (m) => replies.push(m))
    return replies[0]?.type === 'chat.context' ? replies[0].items : []
  }
  expect(itemsOf(chatId).map((i) => i.from)).toEqual([GLOBAL_CONTEXT, subchat.id])
  const instructions = sessionOf(chatId).options.instructions
  expect(instructions).toContain('WORKSHOP')
  expect(instructions).toContain('PARENT')
  expect(instructions).not.toContain('OLD SPACE RULES')
  expect(instructions).not.toContain('OWN')
  sessionOf(chatId).end('ok')
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
})

it('without a memory extension, offers no zoom and sends long messages whole', async () => {
  const long = 'x'.repeat(10_000)
  const { send, post } = await startHeld()
  send('main', long).end('ok')
  const next = send('main', 'next')
  expect(next.options.instructions).not.toContain('zoom')
  expect(next.prompt).toContain(`\n${long}\n`)
  const reply = await (await post(next.options.kotharMcp!.token, 'zoom', { id: 0 })).json()
  expect(reply.error.message).toBe('Tool zoom not found')
})

// An extension that starts a child of whoever calls its tool, as a Workers extension would.
const childExtension: Extension = {
  id: 'kids',
  name: 'Kids',
  description: '',
  enabledByDefault: true,
  modelRoles: [{ id: 'searching', label: 'Searching' }],
  tools: [
    {
      name: 'delegate',
      description: 'Start a child chat',
      offered: (caller) => !caller.worker,
      inputSchema: { type: 'object', properties: { task: { type: 'string' }, spec: { type: 'object' } }, required: ['task'] },
      run({ task, spec }, { caller, host }) {
        const child = host.createChat({ name: String(task), parentId: caller.id, ...(spec as object) })
        host.send(child.id, String(task))
        return { chatId: child.id }
      },
    },
  ],
}

it("lets an extension start a child chat as spawn_subagent does, with agents kept from starting subagents: frozen view, report, removal", async () => {
  const { core, garage, json, tool, post, send, sessionOf } = await startHeld({ extensions: [mainExtension, childExtension] })
  handleOn(core)({ type: 'workers.set', start: false })
  const parent = send('main', 'Plan the release')
  const token = parent.options.kotharMcp!.token
  const { chatId } = await json(token, 'delegate', { task: 'Check the changelog', spec: { role: 'searching' } })
  expect(chatIn(core, chatId)).toMatchObject({ parentId: 'main', worker: true, role: 'searching', parentMessages: 1 })
  const child = sessionOf(chatId)
  expect(child.prompt).toBe('Check the changelog')
  expect(child.options.instructions).toContain('<message id="0" kind="user">\nPlan the release\n</message>')
  // Its tool isn't offered to a child, and no memory extension is on: Kothar's MCP server gives it only forget.
  expect((await (await post(child.options.kotharMcp!.token, 'delegate', { task: 'x' })).json()).error.message).toBe(
    'Tool delegate not found',
  )

  // A child takes its folders from its space. An extension can start one below it (so research a worker runs doesn't
  // wait for the slot that worker holds), but no deeper.
  const refused = await tool(token, 'delegate', { task: 'More', spec: { folders: [garage] } })
  expect(refused).toEqual({ isError: true, text: 'A child chat takes its folders from its space' })
  const grandchild = JSON.parse((await tool(token, 'delegate', { task: 'Deeper', spec: { parentId: chatId, quiet: true } })).text).chatId
  expect(chatIn(core, grandchild)).toMatchObject({ parentId: chatId, worker: true })
  const deepest = await tool(token, 'delegate', { task: 'Deepest', spec: { parentId: grandchild } })
  expect(deepest).toEqual({ isError: true, text: "A subagent's subagent cannot start chats" })
  sessionOf(grandchild).end('Deeper done')
  expect((await tool(token, 'delegate', { task: 'Odd', spec: { role: 'boss' } })).text).toBe('Unknown role "boss"')

  child.end('Checked')
  expect(chatIn(core, 'main').queue).toMatchObject([{ text: 'Checked', report: { chatId, name: 'Check the changelog' } }])
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
  expect(existsSync(join(garage, 'chats', chatId))).toBe(false)
})

// An extension tool that tells what its caller may reach, through the host, next to the core's list_chats.
const peekExtension: Extension = {
  id: 'peek',
  name: 'Peek',
  description: '',
  enabledByDefault: true,
  tools: [
    {
      name: 'peek',
      description: 'What the caller may reach',
      offered: () => true,
      inputSchema: { type: 'object', properties: { chatId: { type: 'string' } } },
      run({ chatId }, { caller, host }) {
        return {
          caller: caller.id,
          reachable: host.reachable(caller.id).map((c) => c.id).sort(),
          ...(typeof chatId === 'string' && { reaches: host.reaches(caller.id, chatId) }),
        }
      },
    },
  ],
}

it("tells an extension's tool who called it and what that caller may reach, by the rule list_chats uses", async () => {
  const { core, json, send } = await startHeld({ extensions: [mainExtension, peekExtension] })
  workersOn(core, -1)
  core.handle({ type: 'chat.create', name: 'Alpha' }, () => {})
  core.handle({ type: 'chat.create', name: 'Beta' }, () => {})
  const [alpha, beta] = ['Alpha', 'Beta'].map((name) => core.chats().find((c) => c.name === name)!.id) as [string, string]
  const lead = send(alpha, 'Go')
  const leadToken = lead.options.kotharMcp!.token
  const worker = (await json(leadToken, 'spawn_subagent', { task: 'Help' })).chatId
  const home = send('main', 'Hi')
  const homeToken = home.options.kotharMcp!.token
  const homeWorker = (await json(homeToken, 'spawn_subagent', { task: 'Look' })).chatId

  const listed = async (token: string) => ((await json(token, 'list_chats')) as { id: string }[]).map((c) => c.id).sort()
  const leadPeek = await json(leadToken, 'peek', { chatId: beta })
  // Spaces see each other (on by default): another space, but not Home.
  expect(leadPeek).toEqual({ caller: alpha, reachable: [beta, worker].sort(), reaches: true })
  expect((await json(leadToken, 'peek', { chatId: 'main' })).reaches).toBe(false)
  expect(leadPeek.reachable).toEqual(await listed(leadToken))
  expect((await json(leadToken, 'peek', { chatId: worker })).reaches).toBe(true)

  const homePeek = await json(homeToken, 'peek', { chatId: worker })
  expect(homePeek.caller).toBe('main')
  expect(homePeek.reachable).toEqual([alpha, beta, homeWorker].sort())
  expect(homePeek.reachable).toEqual(await listed(homeToken))
  // Another chat's worker stays out of Home's reach, and so does Home itself.
  expect(homePeek.reaches).toBe(false)
  expect((await json(homeToken, 'peek', { chatId: 'main' })).reaches).toBe(false)
  expect((await json(homeToken, 'peek', { chatId: 'nope' })).reaches).toBe(false)
})

it("gives a subagent its parent's latest messages frozen at launch when no memory extension is on", async () => {
  const { core, garage, json, post, send, sessionOf } = await startHeld()
  workersOn(core, -1)
  const parent = send('main', 'Plan the release')
  const { chatId } = await json(parent.options.kotharMcp!.token, 'spawn_subagent', { task: 'Check the changelog' })
  const frozen = '<message id="0" kind="user">\nPlan the release\n</message>'
  const first = sessionOf(chatId)
  expect(first.options.instructions).toContain(`Your parent chat's memory when it started you`)
  expect(first.options.instructions).toContain(frozen)
  expect(first.prompt).toBe('Check the changelog')
  expect(chatIn(core, chatId).parentMessages).toBe(1)
  expect(JSON.parse(readFileSync(join(garage, 'chats', chatId, 'chat.json'), 'utf8')).parentMessages).toBe(1)
  expect(first.options.instructions).not.toContain('zoom')
  expect((await (await post(first.options.kotharMcp!.token, 'zoom', { id: 0 })).json()).error.message).toBe('Tool zoom not found')
  first.end('Checked')
  expect(core.chats().some((c) => c.id === chatId)).toBe(false)
})

it('sends named prompts and tool descriptions as the user edited them, and says so in what each turn was sent', async () => {
  const sent: SentTurn[] = []
  const prompted: Extension = {
    id: 'prompted',
    name: 'Prompted',
    description: '',
    enabledByDefault: true,
    prompts: [{ id: 'tone', label: 'How to sound', text: 'Be brief.', where: 'instructions' }],
    instructions: (_session, { host }) => host.prompt('tone'),
    tools: [
      {
        name: 'echo_back',
        description: 'Echoes.',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } } },
        offered: () => true,
        run: ({ text }) => String(text),
      },
    ],
  }
  const old: Extension = { id: 'old', name: 'Old', description: '', enabledByDefault: true, instructions: () => 'OLD TEXT' }
  const watcher: Extension = {
    id: 'watcher',
    name: 'Watcher',
    description: '',
    enabledByDefault: true,
    onTurnSent: (turn) => void sent.push(turn),
  }
  const { core, mcpUrl, send } = await startHeld({ extensions: [mainExtension, prompted, old, watcher] })
  const handle = handleOn(core)
  const listed = async (bearer: string) => {
    const response = await fetch(mcpUrl, {
      method: 'POST',
      headers: { authorization: `Bearer ${bearer}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
    })
    const { result } = await response.json()
    return Object.fromEntries(result.tools.map((t: { name: string; description: string }) => [t.name, t.description]))
  }
  const info = () => core.extensions().find((e) => e.id === 'prompted')!

  expect(info().prompts).toEqual([
    { id: 'tone', label: 'How to sound', where: 'instructions', default: 'Be brief.', text: 'Be brief.' },
    { id: 'tool:echo_back', label: 'Tool description: echo_back', where: 'tool', tool: 'echo_back', default: 'Echoes.', text: 'Echoes.' },
  ])
  expect(info().fixedInstructions).toBeUndefined()
  expect(core.extensions().find((e) => e.id === 'old')!.fixedInstructions).toBe(true)

  let session = send('main', 'hi')
  expect(session.options.instructions).toContain('Be brief.')
  expect((await listed(session.options.kotharMcp!.token))['echo_back']).toBe('Echoes.')
  let turn = sent.at(-1)!
  expect(turn).toMatchObject({ kind: 'turn', engine: 'held', chat: { id: 'main' } })
  // Joined, the sections are exactly what the session got.
  const joined = (part: string) => turn.sections.filter((s) => s.part === part).map((s) => s.text).join('\n\n')
  expect(joined('instructions')).toBe(session.options.instructions)
  expect(joined('prompt')).toBe(session.prompt)
  expect(turn.sections.find((s) => s.extension === 'prompted' && s.part === 'instructions')).toMatchObject({
    source: 'extension',
    label: 'Prompted: instructions',
    text: 'Be brief.',
    prompts: [{ id: 'tone', label: 'How to sound', edited: false }],
    editable: true,
  })
  expect(turn.sections.find((s) => s.extension === 'old')).toMatchObject({ label: 'Old: instructions (not editable)', editable: false })
  expect(turn.sections.find((s) => s.source === 'you')).toMatchObject({ label: 'You', text: 'hi' })
  expect(turn.sections.find((s) => s.label === 'Prompted tool: echo_back')!.text).toContain('Echoes.')
  expect(turn.sections.at(-1)).toMatchObject({ source: 'engine', label: 'Added by held, not visible to Kothar' })
  const order = turn.sections.map((s) => s.source)
  expect(order.indexOf('you')).toBeLessThan(order.indexOf('tools'))
  session.end('ok')

  handle({ type: 'extension.prompt.set', extensionId: 'prompted', promptId: 'tone', text: 'Be thorough.' })
  handle({ type: 'extension.prompt.set', extensionId: 'prompted', promptId: 'tool:echo_back', text: 'Echoes it back.' })
  expect(info().prompts).toMatchObject([
    { id: 'tone', text: 'Be thorough.', default: 'Be brief.', edited: true },
    { id: 'tool:echo_back', text: 'Echoes it back.', edited: true },
  ])
  session = send('main', 'again')
  expect(session.options.instructions).toContain('Be thorough.')
  expect(session.options.instructions).not.toContain('Be brief.')
  expect((await listed(session.options.kotharMcp!.token))['echo_back']).toBe('Echoes it back.')
  turn = sent.at(-1)!
  expect(turn.sections.find((s) => s.extension === 'prompted' && s.part === 'instructions')!.prompts).toEqual([
    { id: 'tone', label: 'How to sound', edited: true },
  ])
  expect(turn.sections.find((s) => s.label === 'Prompted tool: echo_back')).toMatchObject({ editable: true, prompts: [{ edited: true }] })
  session.end('ok')

  // Reset: back to the default, and nothing kept in settings.json.
  handle({ type: 'extension.prompt.set', extensionId: 'prompted', promptId: 'tone' })
  handle({ type: 'extension.prompt.set', extensionId: 'prompted', promptId: 'tool:echo_back', text: 'Echoes.' })
  expect(info().prompts!.every((p) => !p.edited)).toBe(true)
  session = send('main', 'once more')
  expect(session.options.instructions).toContain('Be brief.')
  session.end('ok')
})

it('sends an extension chat’s role from its prompt, as the user edited it', async () => {
  const sent: SentTurn[] = []
  const roled: Extension = {
    ...mainExtension,
    prompts: [{ id: 'role', label: 'Main’s role', text: 'MAIN ROLE', where: 'instructions' }],
    chats: [{ id: 'main', name: 'Main', instructions: 'MAIN ROLE', prompt: 'role', seesAll: true }],
  }
  const watcher: Extension = { id: 'watcher', name: 'Watcher', description: '', enabledByDefault: true, onTurnSent: (turn) => void sent.push(turn) }
  const { core, send } = await startHeld({ extensions: [roled, watcher] })
  const handle = handleOn(core)
  let session = send('main', 'hi')
  expect(session.options.instructions.startsWith('MAIN ROLE')).toBe(true)
  session.end('ok')
  handle({ type: 'extension.prompt.set', extensionId: 'main-extension', promptId: 'role', text: 'MY ROLE' })
  session = send('main', 'again')
  expect(session.options.instructions.startsWith('MY ROLE')).toBe(true)
  expect(session.options.instructions).not.toContain('MAIN ROLE')
  await until(() => sent.length === 2)
  expect(sent[1]!.sections[0]).toMatchObject({
    source: 'extension',
    text: 'MY ROLE',
    prompts: [{ id: 'role', edited: true }],
    editable: true,
  })
  session.end('ok')
})

it('records a message steered into a running turn against that turn', async () => {
  const sent: SentTurn[] = []
  const watcher: Extension = { id: 'watcher', name: 'Watcher', description: '', enabledByDefault: true, onTurnSent: (turn) => void sent.push(turn) }
  const { core, send } = await startHeld({ extensions: [mainExtension, watcher], steering: true })
  const session = send('main', 'start')
  core.handle({ type: 'chat.send', chatId: 'main', text: 'and this', steer: true }, () => {})
  await until(() => sent.length === 2)
  expect(sent[1]).toMatchObject({ kind: 'steer', turn: sent[0]!.turn, sections: [{ source: 'you', text: 'and this' }] })
  session.end('ok')
})

it("lets a lead review a subagent's changes with review_subagent, but merges only once the user says so on a card", async () => {
  const { core, garage, json, tool, send, sessionOf, when } = await startHeld()
  workersOn(core, -1)
  const repo = join(garage, 'repo')
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'hi\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  core.handle({ type: 'chat.create', name: 'App', folders: [repo] }, () => {})
  const spaceId = core.chats().find((c) => c.name === 'App')!.id

  // The lead's session starts once its checkout is made.
  send(spaceId, 'Fix it')
  await when(() => !!sessionOf(spaceId))
  const token = sessionOf(spaceId).options.kotharMcp!.token
  const { chatId } = await json(token, 'spawn_subagent', { task: 'Fix the bug' })
  await when(() => !!sessionOf(chatId))
  const worker = sessionOf(chatId)
  expect(worker.options.cwd).toContain(join('workers', chatId))
  writeFileSync(join(worker.options.cwd, 'fix.txt'), 'fixed\n')
  worker.end('Fixed')
  await when(() => chatIn(core, spaceId).workerBranches?.[chatId]?.state === 'review')
  expect(chatIn(core, spaceId).queue).toMatchObject([{ report: { chatId, changes: [expect.stringContaining('1 file changed')] } }])

  // Keep needs no card; Merge waits for the user's answer.
  expect(await tool(token, 'review_subagent', { workerId: chatId, action: 'keep' })).toMatchObject({ isError: false })
  const cards = () => chatIn(core, spaceId).entries.filter((e) => e.type === 'permission.requested')
  for (const [action, danger] of [['squash', undefined], ['discard', true]] as const) {
    const before = cards().length
    const asking = tool(token, 'review_subagent', { workerId: chatId, action })
    await when(() => cards().length > before)
    const asked = cards().at(-1)!
    if (asked.type !== 'permission.requested') throw new Error('no card')
    expect(asked.buttons?.danger).toBe(danger)
    core.handle({ type: 'permission.respond', chatId: spaceId, requestId: asked.requestId, allow: false }, () => {})
    expect((await asking).text).toMatch(/^The user said no/)
  }
  const asked = cards().length
  const merging = tool(token, 'review_subagent', { workerId: chatId, action: 'merge' })
  await when(() => cards().length > asked)
  const card = chatIn(core, spaceId).entries.findLast((e) => e.type === 'permission.requested')!
  expect(card).toMatchObject({ name: `Merge subagent "Fix the bug"'s changes`, buttons: { allow: 'Merge', deny: 'Cancel' } })
  expect(card.type === 'permission.requested' && card.buttons?.danger).toBeFalsy()
  if (card.type !== 'permission.requested') throw new Error('no card')
  core.handle({ type: 'permission.respond', chatId: spaceId, requestId: card.requestId, allow: true }, () => {})
  expect((await merging).text).toMatch(/^Merged subagent "Fix the bug"'s changes into kothar\/app/)
  const checkout = chatIn(core, spaceId).worktrees![repo]!.path
  expect(readFileSync(join(checkout, 'fix.txt'), 'utf8')).toBe('fixed\n')
  expect(chatIn(core, spaceId).workerBranches).toBeUndefined()
  sessionOf(spaceId).end('Done')
})

// Allow all approves everything, so it also answers the cards that otherwise only the user can (forget, review_subagent).
async function startWatched() {
  const events: ActivityEvent[] = []
  const watcher: Extension = { id: 'watcher', name: 'Watcher', description: '', enabledByDefault: true, onActivity: (event) => void events.push(event) }
  return { ...(await startHeld({ extensions: [mainExtension, watcher] })), events }
}

it("asks the user before a forget while Allow all is off, and lets Allow all approve it, logged and noted", async () => {
  const { core, send, sessionOf, tool, events } = await startWatched()
  core.handle({ type: 'chat.create', name: 'Notes' }, () => {})
  const id = core.chats().find((c) => c.name === 'Notes')!.id
  const cards = () => chatIn(core, id).entries.filter((e) => e.type === 'permission.requested' && e.name === 'Forget 1 message')
  const resolved = (requestId: string) => chatIn(core, id).entries.find((e) => e.type === 'permission.resolved' && e.requestId === requestId)

  send(id, 'the secret is 42')
  await until(() => !!sessionOf(id))
  sessionOf(id).end('Noted')
  await until(() => chatIn(core, id).status === 'idle')

  // Off: the card waits for the user, and Cancel keeps the message.
  send(id, 'forget the secret')
  await until(() => sessionOf(id).prompt !== undefined && chatIn(core, id).status === 'running')
  const bearer = sessionOf(id).options.kotharMcp!.token
  const asking = tool(bearer, 'forget', { ids: [0] })
  await until(() => cards().length === 1)
  const card = cards()[0]!
  if (card.type !== 'permission.requested') throw new Error('no card')
  // real-time: absence check: the request must still be waiting
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(resolved(card.requestId)).toBeUndefined()
  expect(chatIn(core, id).status).toBe('waiting')
  core.handle({ type: 'permission.respond', chatId: id, requestId: card.requestId, allow: false }, () => {})
  expect((await asking).text).toBe('The user kept these messages.')
  expect(events.find((e) => e.kind === 'permission' && e.detail?.startsWith('Forget 1 message'))).toMatchObject({ decision: 'denied', rule: 'You' })

  // On: approved at once with Allow all's rule, in the Activity, with the usual note in the chat.
  core.handle({ type: 'chat.setPermission', chatId: id, name: 'allowAll', enabled: true }, () => {})
  const forgot = await tool(bearer, 'forget', { ids: [0] })
  expect(forgot.text).toMatch(/^Forgot 1 message\./)
  const auto = cards()[1]!
  if (auto.type !== 'permission.requested') throw new Error('no card')
  expect(resolved(auto.requestId)).toMatchObject({ allow: true, auto: true })
  expect(events.findLast((e) => e.kind === 'permission' && e.detail?.startsWith('Forget 1 message'))).toMatchObject({ decision: 'allowed', rule: 'Switch: Allow all' })
  expect(chatIn(core, id).entries.some((e) => e.type === 'extension.note' && /forgotten/.test(e.text))).toBe(true)
  expect(chatIn(core, id).entries.some((e) => e.type === 'user.message' && e.text === 'the secret is 42')).toBe(false)
  sessionOf(id).end('Done')
})

it("lets Allow all approve a lead's review_subagent merge without a card to answer", async () => {
  const { core, garage, json, tool, send, sessionOf, events, when } = await startWatched()
  workersOn(core, -1)
  const repo = join(garage, 'repo')
  mkdirSync(repo, { recursive: true })
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', repo, '-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, 'README.md'), 'hi\n')
  git('add', '-A')
  git('commit', '-q', '-m', 'first')
  core.handle({ type: 'chat.create', name: 'App', folders: [repo] }, () => {})
  const spaceId = core.chats().find((c) => c.name === 'App')!.id
  core.handle({ type: 'chat.setPermission', chatId: spaceId, name: 'allowAll', enabled: true }, () => {})

  send(spaceId, 'Fix it')
  await when(() => !!sessionOf(spaceId))
  const token = sessionOf(spaceId).options.kotharMcp!.token
  const { chatId } = await json(token, 'spawn_subagent', { task: 'Fix the bug' })
  await when(() => !!sessionOf(chatId))
  writeFileSync(join(sessionOf(chatId).options.cwd, 'fix.txt'), 'fixed\n')
  sessionOf(chatId).end('Fixed')
  await when(() => chatIn(core, spaceId).workerBranches?.[chatId]?.state === 'review')

  expect((await tool(token, 'review_subagent', { workerId: chatId, action: 'merge' })).text).toMatch(/^Merged subagent "Fix the bug"'s changes/)
  const card = chatIn(core, spaceId).entries.findLast((e) => e.type === 'permission.requested')!
  if (card.type !== 'permission.requested') throw new Error('no card')
  expect(card.name).toBe(`Merge subagent "Fix the bug"'s changes`)
  expect(chatIn(core, spaceId).entries.find((e) => e.type === 'permission.resolved' && e.requestId === card.requestId)).toMatchObject({ allow: true, auto: true })
  expect(events.find((e) => e.kind === 'permission' && e.detail?.startsWith('Merge subagent'))).toMatchObject({ decision: 'allowed', rule: 'Switch: Allow all' })
  const note = chatIn(core, spaceId).entries.findLast((e) => e.type === 'extension.note' && e.text.startsWith('Merged subagent'))
  // The note also says, for the subagent's report, what became of its changes.
  expect(note).toMatchObject({ reviewed: { worker: chatId, action: 'merge', into: [expect.any(String)] } })
  sessionOf(spaceId).end('Done')
})
