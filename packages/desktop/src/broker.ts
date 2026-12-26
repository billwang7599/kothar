// The broker: a loopback door in the desktop shell that relays the window to the computer it shows (a server paired
// over Tailscale or SSH). The window keeps its own trusted page (served by this Mac's core) and only ever holds the
// broker's token; the broker adds the server's device token and the Origin that server expects, so device tokens never
// reach the page, its storage or its URLs.
//
// It's a door of its own, so every caller is hostile until checked, and nothing reaches the server before the checks:
// - It listens on 127.0.0.1 only, on a port the system picks.
// - Host must be exactly 127.0.0.1:<its port> (a DNS-rebinding page sends its own name).
// - Origin must be exactly the window's. A socket always has one; an HTTP request without one (an <img> or a PDF
//   frame) must be a GET or HEAD that Chromium marks same-site (Sec-Fetch-Site, which no page can set).
// - The broker's token (?token=, as the core's own routes take it) on every socket and request.
// - Only the core's known routes: the socket at /, uploads, attachments, a chat's image or file, an extension's files,
//   fonts. Anything else is refused. Fonts are this Mac's (its core's /fonts): the window draws with the Mac's fonts.
// - What the window sent is cut down to a short list of request headers: no cookies, no hop-by-hop headers, no
//   Tailscale-User-*, no Authorization. Replies are cut down too, and their CORS is the broker's own.
// - Redirects are never followed: the token is on the request.
// - Socket messages are capped (maxMessageBytes), and a side that can't keep up pauses the other (highWaterBytes), so
//   a slow link can't grow memory without limit. HTTP bodies stream through with the same backpressure (pipe).
//
// The first frame (the server's hello) and close codes, 4401 (signed out) included, pass through untouched.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, request as httpRequest, type IncomingMessage, type OutgoingHttpHeaders, type ServerResponse } from 'node:http'
import { request as httpsRequest } from 'node:https'
import type { AddressInfo, Socket } from 'node:net'
import WebSocket, { WebSocketServer, type RawData } from 'ws'
import { isLoopbackHost } from './servers.ts'

export type BrokerTarget = {
  /** The server core's address: https://box.tailnet.ts.net, or http://127.0.0.1:<port> through an SSH tunnel. */
  base: string
  /** The Origin that core takes from this device. */
  origin: string
  /** This device's token there. */
  token: string
}

export type BrokerOptions = {
  /** The window's own origin (this Mac's core's UI address). */
  windowOrigin: string
  /** Where the window's sockets and requests go now; undefined while the computer can't be reached. */
  target: () => BrokerTarget | undefined | Promise<BrokerTarget | undefined>
  /** This Mac's own core, for /fonts. */
  local?: BrokerTarget
  maxMessageBytes?: number
  highWaterBytes?: number
  /** The server's socket closed (4401: signed out) or couldn't open (status: what it answered, if anything). */
  onRemoteClose?: (code: number) => void
  /**
   * The server's first frame arrived (its hello, or a snapshot from a core without one). Not the socket opening: the
   * server takes the upgrade before it checks the token, and closes a signed-out device's socket with 4401 after.
   */
  onRemoteReady?: () => void
  onRemoteFailed?: (status: number | undefined) => void
}

export type Broker = { port: number; token: string; url: string; close: () => Promise<void> }

const MAX_MESSAGE_BYTES = 64 * 1024 * 1024
const HIGH_WATER_BYTES = 8 * 1024 * 1024
// No data either way for this long ends an HTTP relay. A big upload keeps sending, so it isn't cut off.
const IDLE_MS = 120_000
const HANDSHAKE_MS = 15_000
const TRY_AGAIN_LATER = 1013

type Route = { path: RegExp; methods: readonly string[]; local?: boolean; preflight?: boolean }
const READ = ['GET', 'HEAD'] as const
// The core's HTTP routes (packages/core/src/server.ts and file-routes.ts), and the methods the window uses on each.
const ROUTES: Route[] = [
  { path: /^\/uploads$/, methods: ['POST'], preflight: true },
  { path: /^\/uploads\/[0-9a-f]{32}$/, methods: ['DELETE'], preflight: true },
  { path: /^\/chats\/[^/]+\/attachments\/[^/]+$/, methods: READ },
  { path: /^\/chats\/[^/]+\/image$/, methods: READ },
  { path: /^\/chats\/[^/]+\/file$/, methods: READ },
  { path: /^\/extensions\/[a-z0-9-]+\/files$/, methods: READ },
  { path: /^\/fonts$/, methods: ['GET'], local: true },
]
// What the window may send on. Everything else (cookies, hop-by-hop, Tailscale-User-*, Authorization, Origin, Host)
// is dropped; Origin is the server's own.
const REQUEST_HEADERS = ['content-type', 'content-length', 'accept', 'accept-language', 'range', 'if-range', 'if-none-match', 'if-modified-since']
// What the window gets back. Not Set-Cookie, Location, or the server's own CORS. The window's own Accept-Encoding
// isn't sent on, so a server answers plainly; if one compresses anyway, its Content-Encoding comes back with the bytes
// (without it they'd be garbage), and its Vary beside the broker's own.
const RESPONSE_HEADERS = [
  'content-type',
  'content-length',
  'content-encoding',
  'content-disposition',
  'content-security-policy',
  'content-range',
  'accept-ranges',
  'x-content-type-options',
  'cache-control',
  'etag',
  'last-modified',
  'connection',
]

const digest = (text: string) => createHash('sha256').update(text).digest()
const sameToken = (given: string, token: string) => timingSafeEqual(digest(given), digest(token))
const byteLength = (data: RawData) =>
  Array.isArray(data) ? data.reduce((n, b) => n + b.length, 0) : data instanceof ArrayBuffer ? data.byteLength : data.length
// ws throws on a close code a peer may not send; 1005/1006 (no code, dropped) become "going away".
const sendableCode = (code: number) => (code === 1000 || (code >= 1001 && code <= 1003) || (code >= 1007 && code <= 1014) || (code >= 3000 && code <= 4999) ? code : 1001)
const shortReason = (reason: Buffer | string) => {
  const text = String(reason)
  return Buffer.byteLength(text) <= 123 ? text : ''
}

function assertSafeTarget(target: BrokerTarget) {
  const url = new URL(target.base)
  if (url.protocol === 'https:') return url
  if (url.protocol === 'http:' && isLoopbackHost(url.hostname)) return url
  throw new Error('A server is only ever reached over https, or through a tunnel on this Mac.')
}

export async function startBroker(options: BrokerOptions): Promise<Broker> {
  const { windowOrigin } = options
  const maxMessage = options.maxMessageBytes ?? MAX_MESSAGE_BYTES
  const highWater = options.highWaterBytes ?? HIGH_WATER_BYTES
  const token = randomBytes(32).toString('base64url')
  let host = ''

  const tokenOk = (url: URL) => {
    const given = url.searchParams.getAll('token')
    return given.length === 1 && sameToken(given[0]!, token)
  }
  const parse = (request: IncomingMessage) => {
    try {
      return new URL(request.url ?? '/', 'http://broker')
    } catch {
      return undefined
    }
  }

  const http = createServer({ requestTimeout: 0, maxHeaderSize: 16 * 1024 }, (request, response) => {
    void serve(request, response)
  })
  http.maxConnections = 256

  async function serve(request: IncomingMessage, response: ServerResponse) {
    const url = parse(request)
    if (!url || request.headers.host !== host) return response.writeHead(403).end()
    const origin = request.headers.origin
    const method = request.method ?? 'GET'
    const route = ROUTES.find((r) => r.path.test(url.pathname))
    if (method === 'OPTIONS') {
      // A preflight (the window's uploads): answered here, never sent on.
      if (!route?.preflight || origin !== windowOrigin || !tokenOk(url)) return response.writeHead(403).end()
      return response
        .writeHead(204, {
          'access-control-allow-origin': windowOrigin,
          'access-control-allow-methods': route.methods.join(', '),
          'access-control-allow-headers': 'content-type',
          'access-control-max-age': '600',
          vary: 'origin',
        })
        .end()
    }
    if (!route || !route.methods.includes(method)) return response.writeHead(404).end()
    if (origin !== undefined ? origin !== windowOrigin : !READ.includes(method as 'GET') || !sameSite(request))
      return response.writeHead(403).end()
    if (!tokenOk(url)) return response.writeHead(401).end()

    let target: BrokerTarget | undefined
    try {
      target = route.local ? options.local : await options.target()
    } catch {}
    if (!target || response.destroyed) return response.headersSent || response.writeHead(502).end()
    relayHttp(request, response, url, target)
  }

  function sameSite(request: IncomingMessage) {
    const site = request.headers['sec-fetch-site']
    return site === 'same-site' || site === 'same-origin'
  }

  function relayHttp(request: IncomingMessage, response: ServerResponse, url: URL, target: BrokerTarget) {
    let base: URL
    try {
      base = assertSafeTarget(target)
    } catch {
      return response.writeHead(502).end()
    }
    const out = new URL(url.pathname, base)
    for (const [key, value] of url.searchParams) if (key !== 'token') out.searchParams.append(key, value)
    out.searchParams.set('token', target.token)
    const headers: OutgoingHttpHeaders = { origin: target.origin }
    for (const name of REQUEST_HEADERS) {
      const value = request.headers[name]
      if (value !== undefined) headers[name] = value
    }
    const send = out.protocol === 'https:' ? httpsRequest : httpRequest
    const upstream = send(out, { method: request.method, headers, timeout: IDLE_MS })
    const fail = () => {
      if (!response.headersSent) response.writeHead(502).end()
      else response.destroy()
      upstream.destroy()
    }
    upstream.on('timeout', fail)
    upstream.on('error', fail)
    upstream.on('response', (reply) => {
      const status = reply.statusCode ?? 502
      // Never followed, and the Location (which may hold the token) isn't passed on. 304 isn't a redirect: it's the
      // answer to the window's If-None-Match, with no Location, and goes back as it came.
      if (status >= 300 && status < 400 && status !== 304) {
        reply.resume()
        return fail()
      }
      const vary = ['origin', ...String(reply.headers.vary ?? '').split(',').map((v) => v.trim()).filter((v) => v && v.toLowerCase() !== 'origin')]
      const back: OutgoingHttpHeaders = { 'access-control-allow-origin': windowOrigin, vary: vary.join(', ') }
      for (const name of RESPONSE_HEADERS) {
        const value = reply.headers[name]
        if (value !== undefined) back[name] = value
      }
      response.writeHead(status, back)
      reply.pipe(response)
      reply.on('error', () => response.destroy())
    })
    // The window gave up (an image scrolled away, an upload stopped): stop the server's side too.
    response.on('close', () => {
      if (!response.writableFinished) upstream.destroy()
    })
    request.pipe(upstream)
  }

  const wss = new WebSocketServer({ noServer: true, maxPayload: maxMessage, perMessageDeflate: false })
  http.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer) => {
    socket.on('error', () => socket.destroy())
    const url = parse(request)
    const ok = url && request.headers.host === host && request.headers.origin === windowOrigin && url.pathname === '/' && tokenOk(url)
    if (!ok) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
      return void socket.destroy()
    }
    wss.handleUpgrade(request, socket, head, (client) => relaySocket(client))
  })

  /** Sends from one side to the other, pausing the sender while too much is waiting to go out. */
  function pipeMessages(from: WebSocket, to: WebSocket) {
    let waiting = 0
    return (data: RawData, isBinary: boolean) => {
      if (to.readyState !== WebSocket.OPEN) return
      const size = byteLength(data)
      waiting += size
      to.send(data as Buffer, { binary: isBinary }, () => {
        waiting -= size
        if (from.isPaused && waiting <= highWater / 2) from.resume()
      })
      if (waiting > highWater && !from.isPaused) from.pause()
    }
  }

  // The broker's own sockets to servers, so close() ends them too.
  const remotes = new Set<WebSocket>()

  function relaySocket(client: WebSocket) {
    let remote: WebSocket | undefined
    let toRemote: ((data: RawData, isBinary: boolean) => void) | undefined
    let ended = false
    // What the window sends before the server's socket opens, up to one message's worth.
    let early: { data: RawData; isBinary: boolean }[] = []
    let earlyBytes = 0
    const end = (code: number, reason = '') => {
      if (ended) return
      ended = true
      early = []
      if (client.readyState === WebSocket.OPEN || client.readyState === WebSocket.CONNECTING) client.close(sendableCode(code), reason)
      if (remote?.readyState === WebSocket.OPEN) remote.close(sendableCode(code), reason)
      else remote?.terminate()
    }
    client.on('error', () => {
      ended = true
      remote?.terminate()
    })
    client.on('close', (code, reason) => end(code, shortReason(reason)))
    client.on('message', (data, isBinary) => {
      if (remote?.readyState === WebSocket.OPEN) return toRemote?.(data, isBinary)
      earlyBytes += byteLength(data)
      if (earlyBytes > maxMessage) return end(1009, 'Too much before the server answered')
      early.push({ data, isBinary })
    })

    Promise.resolve()
      .then(() => options.target())
      .catch(() => undefined)
      .then((target) => {
        if (ended) return
        let base: URL
        try {
          if (!target) throw new Error('not connected')
          base = assertSafeTarget(target)
        } catch {
          options.onRemoteFailed?.(undefined)
          return end(TRY_AGAIN_LATER, 'Not connected')
        }
        const wsUrl = new URL('/', base)
        wsUrl.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:'
        wsUrl.searchParams.set('token', target!.token)
        const server = new WebSocket(wsUrl, {
          origin: target!.origin,
          maxPayload: maxMessage,
          perMessageDeflate: false,
          followRedirects: false,
          handshakeTimeout: HANDSHAKE_MS,
        })
        remote = server
        remotes.add(server)
        let opened = false
        server.on('unexpected-response', (req, res) => {
          res.resume()
          req.destroy()
          options.onRemoteFailed?.(res.statusCode)
          end(TRY_AGAIN_LATER, 'Server refused')
        })
        server.on('error', () => {
          if (ended) return
          if (!opened) options.onRemoteFailed?.(undefined)
          end(TRY_AGAIN_LATER, 'Server unreachable')
        })
        server.on('open', () => {
          opened = true
          if (ended) return server.close(1001)
          toRemote = pipeMessages(client, server)
          const toWindow = pipeMessages(server, client)
          server.once('message', () => options.onRemoteReady?.())
          server.on('message', toWindow)
          for (const { data, isBinary } of early) toRemote(data, isBinary)
          early = []
        })
        server.on('close', (code, reason) => {
          remotes.delete(server)
          if (opened && !ended) options.onRemoteClose?.(code)
          end(code, shortReason(reason))
        })
      })
  }

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(0, '127.0.0.1', () => {
      http.off('error', reject)
      resolve()
    })
  })
  http.on('error', (error) => console.warn('[computers] broker:', error.message))
  const { port } = http.address() as AddressInfo
  host = `127.0.0.1:${port}`
  return {
    port,
    token,
    url: `ws://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        for (const socket of wss.clients) socket.terminate()
        for (const socket of remotes) socket.terminate()
        wss.close()
        http.closeAllConnections()
        http.close(() => resolve())
      }),
  }
}
