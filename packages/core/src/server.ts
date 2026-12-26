import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync } from 'node:fs'
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import { isIP, type AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { WebSocketServer, WebSocket } from 'ws'
import type { Core } from './core.ts'
import { UploadTooBig } from './uploads.ts'
import { cachedSystemFonts } from './system-fonts.ts'
import { sendFile, staticFiles } from './static-files.ts'
import { messageOf } from './util.ts'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, IMAGE_TYPES, type AccessReply, type CoreMessage, type HelloMessage } from './shared.ts'
import { handleAccessRequest, isAccessRequest, type Caller, type RemoteAccess } from './remote-access.ts'
import { isPhoneRequest, phoneRequests } from './phone-access.ts'
import { watchDeviceSocket, watchPhoneSocket, type PresenceClock } from './phone-presence.ts'
import { doing } from './freeze-log.ts'
import type { TailscaleOptions } from './tailscale.ts'

// Hashing first gives equal lengths, which timingSafeEqual needs, without leaking the token's length.
const digest = (text: string) => createHash('sha256').update(text).digest()
const sameToken = (given: string, token: string) => timingSafeEqual(digest(given), digest(token))

// A phone's credential is two halves (remote-access.ts pairPhone), so neither alone acts:
// - `read`, in an HttpOnly cookie on the Tailscale address: the page's scripts never see it, and it's never in a URL.
//   __Host- makes the browser refuse it without https, a path of / and no Domain; SameSite=Strict keeps other sites
//   from sending it. But a cookie is scoped to a host, not a port: the browser also sends it to any other program
//   served on another port of the same name (phone access falls back to 8443 when 443 is taken). So by itself it only
//   reads, as a picture or a file link must (an <img> or <a> can't carry a header): never the socket, an upload or
//   /device.
// - `key`, which the page keeps in localStorage (scoped to the exact origin, port included) and sends in
//   DEVICE_KEY_HEADER, or on the socket as the subprotocol after DEVICE_PROTOCOL. Never in a URL.
// About 400 days, the longest browsers keep a cookie; every visit starts the count again (GET /device).
export const DEVICE_COOKIE = '__Host-kothar-device'
const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60
const deviceCookie = (read: string) =>
  `${DEVICE_COOKIE}=${read}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${DEVICE_COOKIE_SECONDS}`
const CLEAR_DEVICE_COOKIE = `${DEVICE_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`
/** The device cookie a request carries, or ''. */
export function cookieToken(header: string | undefined): string {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === DEVICE_COOKIE) return part.slice(at + 1).trim()
  }
  return ''
}
/** The page's half a request carries in DEVICE_KEY_HEADER, or ''. */
const pageKey = (request: IncomingMessage) => String(request.headers[DEVICE_KEY_HEADER] ?? '')
/** The page's half a socket offers: the subprotocol after DEVICE_PROTOCOL, or ''. */
export function protocolKey(header: string | undefined): string {
  const offered = (header ?? '').split(',').map((part) => part.trim())
  return offered[0] === DEVICE_PROTOCOL ? (offered[1] ?? '') : ''
}

const ATTACHMENT_PATH = /^\/chats\/([^/]+)\/attachments\/([^/]+)$/
const CHAT_IMAGE_PATH = /^\/chats\/([^/]+)\/image$/
const CHAT_FILE_PATH = /^\/chats\/([^/]+)\/file$/
// Why a chat's image wasn't served, as the status the window reads (file-links.ts ChatImageRefusal).
const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | undefined)?.then === 'function'

const REFUSED_STATUS = { 'not-found': 404, 'not-image': 415, 'too-big': 413, 'cleaned-up': 410 } as const
const EXTENSION_FILE_PATH = /^\/extensions\/([a-z0-9-]+)\/files$/
// Files streamed ahead of their message (uploads.ts): POST /uploads, DELETE /uploads/<id>.
const UPLOADS_PATH = /^\/uploads(?:\/([0-9a-f]{32}))?$/
// POST /pair's body is a code and a name: anything bigger isn't one.
const PAIR_BODY_LIMIT = 4096
const PAIR_BODY_MS = 10_000
// How long a signed-out device's socket may take to answer the close before it's cut. ws would wait 30 s, and keep
// handing on what the device sends meanwhile; its messages are dropped from the sign-out on, so this only frees the
// socket, after the close frame and any last reply have gone out.
const SIGN_OUT_GRACE_MS = 1000
// Headers a proxy adds on the way in: X-Forwarded-*, Forwarded, and Tailscale Serve's own Tailscale-*. Node gives
// names in lower case; `_` counts as `-`, as some servers read them.
const FORWARDED = /^(x[-_]forwarded[-_]|forwarded$|tailscale[-_])/
/**
 * Who a POST /pair is from, for its own attempt limit (remote-access.ts spend): the tailnet address Tailscale Serve put
 * in X-Forwarded-For, or '' when there's no single address there (an SSH tunnel, or anything else). Serve sets that
 * header itself from the connection it accepted, replacing whatever the device sent (ipn/ipnlocal/serve.go,
 * addProxyForwardedHeaders), so a tailnet peer can't pass as another. A program on this machine can write any address,
 * but every caller also counts toward the core's own limit, so it can block pairing no more than it could before.
 */
export function pairingClient(request: Pick<IncomingMessage, 'headers'>): string {
  const forwarded = request.headers['x-forwarded-for']
  const address = typeof forwarded === 'string' ? forwarded.trim() : ''
  return isIP(address) ? address : ''
}
/** A request's address, or undefined for one the URL parser refuses (`//`): its sender chose every character of it. */
const requestUrl = (request: IncomingMessage) => URL.parse(request.url ?? '/', 'http://core') ?? undefined
/** Turns away a socket whose address can't be read, before it opens. */
function refuseUpgrade(socket: Duplex) {
  socket.on('error', () => socket.destroy())
  socket.once('finish', () => socket.destroy())
  socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
}
// The largest message a socket takes, ws's own default, named so an update of ws can't change it. A window's message may
// carry 50 MB of files inline (shared.ts INLINE_ATTACHMENTS_TOTAL_BYTES), 67 MB as base64, and an extension's view may
// send any amount, such as pictures pasted into a note, so there's no smaller size that never cuts off real use.
const SOCKET_MESSAGE_BYTES = 100 * 1024 * 1024
// Compression on a socket from elsewhere (see the WebSocketServer below): frames of 1 KB or more, each on its own.
const SOCKET_DEFLATE = { threshold: 1024, serverNoContextTakeover: true, clientNoContextTakeover: true }
// The most a device's socket (a phone, or another computer) may have waiting here before it's cut: one that stops
// reading would otherwise keep every streamed word from every chat in this process. A cut device connects again and
// starts from a fresh snapshot. The snapshot was about 5 MB in a phone trial, and counts at its full size while it's
// being compressed, so this leaves it many times over; it's also the largest message the desktop app takes from a
// server at all (desktop broker.ts), so no snapshot a Mac can read is cut. This computer's own windows and the CLI
// have no cap.
export const DEVICE_WAITING_BYTES = 64 * 1024 * 1024

export async function startServer(options: {
  core: Core
  port: number
  uiOrigin: string
  token: string
  uiDir?: string
  // The kothar CLI's token (cli-access.ts), taken only on a WebSocket with no Origin, which no browser can open.
  // Without it, such sockets are refused as before.
  cliToken?: string
  // Other computers' way in (remote-access.ts). Without it, everything below is exactly as before: one window token
  // from the window's Origin, the CLI's token from no Origin. With it, a device token is also taken from an Origin in
  // its exact allowlist (Tailscale Serve's https address) or from this core's own loopback origin (how an SSH tunnel
  // arrives), on the WebSocket and every route that checks a token. A request that names a public Origin never gets in
  // with the window's or the CLI's token. One that names no Origin isn't known to be local, though: a program that
  // isn't a browser can leave Origin out through Serve, and then the window's token still opens the HTTP routes and
  // the CLI's the socket, as they do today. Those two tokens are secrets kept on this computer (never shown, printed
  // or logged), which is what keeps them safe there, not the Origin. POST /pair and GET /.well-known/kothar appear,
  // and device sockets get a hello frame first.
  access?: RemoteAccess
  // Phone access (phone-access.ts), asked for by the window or the CLI: how to open the front door when it's shut (the
  // desktop app with nothing paired), and where Tailscale and tailscale.json are. Without it, access.phone.* is unknown.
  phone?: { open: () => RemoteAccess; tailscale: TailscaleOptions; garage: string }
  // The device sockets' liveness checks' clock (phone-presence.ts), for tests.
  presenceClock?: PresenceClock
}) {
  const { core, port, uiOrigin, token, cliToken } = options
  let access = options.access
  // Set once the server listens, before any request can arrive.
  let loopbackOrigin = ''
  let boundPortNow = port
  // Whether a device may come from this Origin: an allowed public one, or this core's own loopback one. Never absent.
  const deviceOrigin = (origin: string | undefined): origin is string =>
    !!access && !!origin && (access.isPublicOrigin(origin) || origin === loopbackOrigin)
  // A token-checked HTTP request's caller, and the Origin its CORS answer names (only ever one that's allowed, never
  // *). The window's token keeps today's rule (any Origin, or none, as an <img> sends) except a public one. `acts`: a
  // request that does something (an upload), where a phone needs both halves; otherwise its cookie alone reads.
  const httpCaller = (request: IncomingMessage, given: string, acts = false): { cors: string; device?: string } | undefined => {
    const { origin } = request.headers
    const read = cookieToken(request.headers.cookie)
    if (access && origin && access.isPublicOrigin(origin)) {
      const device = given ? access.verify(given) : acts ? access.verifyPhone(read, pageKey(request)) : access.verifyRead(read)
      return device ? { cors: origin, device } : undefined
    }
    // A phone's picture or file: same-origin GETs name no Origin, so only its cookie says who it is. Taken only while
    // phone access is on; a cookie can only have been set on the Tailscale address (__Host-, https).
    if (access && !origin && !given && !acts && access.publicOrigins().length > 0) {
      const device = access.verifyRead(read)
      if (device) return { cors: uiOrigin, device }
    }
    if (sameToken(given, token)) return { cors: uiOrigin }
    if (deviceOrigin(origin)) {
      const device = access!.verify(given)
      return device ? { cors: origin, device } : undefined
    }
    return undefined
  }
  // Whether a request came straight to this core from a program on this machine, as agents' tool calls (/mcp) must.
  // The socket's address can't tell: Tailscale Serve and SSH tunnels both arrive from 127.0.0.1. Serve passes the
  // caller's Host on, so that can be forged, but it always adds X-Forwarded-Host (ipn/ipnlocal/serve.go,
  // addProxyForwardedHeaders, checked in v1.106.8) after Go's ReverseProxy has dropped the headers the caller named in
  // Connection, so the caller can't remove it. An SSH tunnel adds nothing: one from another local port fails the Host
  // check, but one kept on the same port number, or a caller who forges Host through it, gets in. That caller already
  // has SSH access as this user, so it gains nothing a shell there doesn't give.
  const straightToCore = (request: IncomingMessage) =>
    request.headers.host === loopbackOrigin.slice('http://'.length) &&
    !Object.keys(request.headers).some((name) => FORWARDED.test(name))
  // The CORS origin for an answer that refuses: the asking Origin when a device may come from it, else the window's.
  const corsOrigin = (origin: string | undefined) => (deviceOrigin(origin) ? origin : uiOrigin)
  const tokenOf = (url: URL) => url.searchParams.get('token') ?? ''
  const uiDir = options.uiDir && resolve(options.uiDir)
  // The built UI (static-files.ts): compressed only for a request that didn't come straight from this machine (a phone
  // through Serve, another computer through a tunnel), so the desktop window reads it as before.
  const uiFiles = uiDir ? staticFiles(uiDir) : undefined
  const serveUi: RequestListener = (request, response) => {
    if (!uiFiles) return response.writeHead(426).end()
    void uiFiles(request, response, !straightToCore(request)).catch(() => response.headersSent || response.writeHead(500).end())
  }
  let serveMcp: ReturnType<Core['serveMcp']> | undefined
  // No time limit on a whole request (Node's default is 5 minutes), so a file of many GB can stream in (POST /uploads).
  // It's a loopback server that checks Origin and token.
  const http = createServer({ requestTimeout: 0 }, (request, response) => {
    const url = requestUrl(request)
    if (!url) return response.writeHead(400).end()
    // Whatever goes wrong answering one request ends that request only: an error out of here would end the core.
    try {
      route(url, request, response)
    } catch (error) {
      console.error('Kothar: a request failed:', error)
      if (response.headersSent) response.destroy()
      else response.writeHead(500).end()
    }
  })
  const route = (url: URL, request: IncomingMessage, response: ServerResponse) => {
    // A URL with the window's token (a picture, a PDF, an upload) never goes in Chromium's disk cache, where any program
    // could read it with the token in its key. Every answer to one, a refusal too.
    if (url.searchParams.has('token')) response.setHeader('cache-control', 'no-store')
    if (serveMcp && url.pathname === '/mcp') {
      // Refused before the key is read, so the answer doesn't tell a valid key from a wrong one.
      if (!straightToCore(request)) return response.writeHead(403).end()
      return void serveMcp(request, response).catch(() => response.headersSent || response.writeHead(500).end())
    }
    const upload = url.pathname.match(UPLOADS_PATH)
    if (upload) {
      const { origin } = request.headers
      const cors = {
        'access-control-allow-origin': corsOrigin(origin),
        'access-control-allow-methods': 'POST, DELETE',
        'access-control-allow-headers': `content-type, ${DEVICE_KEY_HEADER}`,
      }
      if (request.method === 'OPTIONS') return response.writeHead(204, cors).end()
      // Only the window sends files: its Origin and its token. Or a device, from an Origin a device may use.
      if (origin !== uiOrigin && !deviceOrigin(origin)) return response.writeHead(403).end()
      const caller = httpCaller(request, tokenOf(url), true)
      if (!caller || (caller.device === undefined && origin !== uiOrigin)) return response.writeHead(401, cors).end()
      if (request.method === 'DELETE' && upload[1]) {
        core.dropUpload(upload[1])
        return response.writeHead(204, cors).end()
      }
      if (request.method !== 'POST' || upload[1]) return response.writeHead(405, cors).end()
      const length = Number(request.headers['content-length'])
      return void core.receiveUpload(request, Number.isSafeInteger(length) ? length : undefined).then(
        (staged) => response.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify(staged)),
        (error) => {
          if (response.headersSent) return
          // Past the largest attachment: why, for the composer, and the connection closed so the rest isn't sent.
          if (error instanceof UploadTooBig) {
            const json = { ...cors, 'content-type': 'application/json', connection: 'close' }
            return void response.writeHead(413, json).end(JSON.stringify({ error: error.message }))
          }
          response.writeHead(500, cors).end()
        },
      )
    }
    const attachment = url.pathname.match(ATTACHMENT_PATH)
    if (attachment) {
      const caller = httpCaller(request, tokenOf(url))
      if (!caller) return response.writeHead(401).end()
      let found
      try {
        found = core.attachment(decodeURIComponent(attachment[1]!), decodeURIComponent(attachment[2]!))
      } catch {}
      if (!found || !existsSync(found.path)) return response.writeHead(404).end()
      // The UI shares this origin in the desktop app, so nothing but a plain image or a PDF may render here.
      const inline = [...IMAGE_TYPES, 'application/pdf'].includes(found.mimeType)
      response.writeHead(200, {
        'content-type': inline ? found.mimeType : 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'sandbox',
        'access-control-allow-origin': caller.cors,
        ...(!inline && { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(found.name.toWellFormed())}` }),
      })
      return sendFile(found.path, response)
    }
    // The fonts installed on this machine (system-fonts.ts), for Settings → Appearance → Font: family names and weights.
    if (url.pathname === '/fonts') {
      if (request.method !== 'GET') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      const cors = { 'access-control-allow-origin': caller?.cors ?? corsOrigin(request.headers.origin) }
      if (!caller) return response.writeHead(401, cors).end()
      return void cachedSystemFonts().then(
        (fonts) => response.writeHead(200, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(fonts)),
        () => response.writeHead(500, cors).end(),
      )
    }
    // A picture a chat's reply shows inline (core.chatImage): only from the chat's own places, only picture types.
    const chatImage = url.pathname.match(CHAT_IMAGE_PATH)
    if (chatImage) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      if (!caller) return response.writeHead(401).end()
      let found
      try {
        found = core.chatImage(decodeURIComponent(chatImage[1]!), url.searchParams.get('path') ?? '')
      } catch {}
      const cors = { 'access-control-allow-origin': caller.cors }
      if (!found) return response.writeHead(404, cors).end()
      if ('error' in found) return response.writeHead(REFUSED_STATUS[found.error], cors).end()
      response.writeHead(200, {
        'content-type': found.mimeType,
        'content-length': String(found.size),
        'x-content-type-options': 'nosniff',
        // An SVG opened on its own runs nothing and loads nothing; through <img>, as the window shows it, it never
        // could. The UI shares this origin in the desktop app.
        'content-security-policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
        ...cors,
      })
      if (request.method === 'HEAD') return response.end()
      return sendFile(found.path, response)
    }
    // A file an extension's file view shows (core.chatFile): only from the chat's own places, only PDFs.
    const chatFile = url.pathname.match(CHAT_FILE_PATH)
    if (chatFile) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      if (!caller) return response.writeHead(401).end()
      let found
      try {
        found = core.chatFile(decodeURIComponent(chatFile[1]!), url.searchParams.get('path') ?? '')
      } catch {}
      const cors = { 'access-control-allow-origin': caller.cors }
      if (!found) return response.writeHead(404, cors).end()
      // The file view says nothing finer than not found, so cleaned-up stays 404 here.
      if ('error' in found) return response.writeHead(found.error === 'cleaned-up' ? 404 : REFUSED_STATUS[found.error], cors).end()
      response.writeHead(200, {
        'content-type': found.mimeType,
        'content-length': String(found.size),
        'x-content-type-options': 'nosniff',
        // As an attachment's PDF: the UI shares this origin in the desktop app, so nothing in it may run as Kothar.
        'content-security-policy': 'sandbox',
        ...cors,
      })
      if (request.method === 'HEAD') return response.end()
      return sendFile(found.path, response)
    }
    // A picture from an extension's own folders (core.extensionFile), such as one pasted into a note.
    const extensionFile = url.pathname.match(EXTENSION_FILE_PATH)
    if (extensionFile) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      if (!caller) return response.writeHead(401).end()
      let found
      try {
        found = core.extensionFile(extensionFile[1]!, url.searchParams.get('path') ?? '')
      } catch {}
      if (!found) return response.writeHead(404).end()
      response.writeHead(200, {
        'content-type': found.mimeType,
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'sandbox',
        'access-control-allow-origin': caller.cors,
      })
      if (request.method === 'HEAD') return response.end()
      return sendFile(found.path, response)
    }
    if (access && url.pathname === '/.well-known/kothar') return serveDescriptor(access, request, response)
    if (access && url.pathname === '/pair') return pair(access, request, response)
    if (url.pathname === '/device') return serveDevice(request, response)
    serveUi(request, response)
  }
  // That a Kothar core answers here, and which: no token, no secrets. A page from a foreign Origin can't read it.
  const serveDescriptor = (access: RemoteAccess, request: IncomingMessage, response: ServerResponse) => {
    const { origin } = request.headers
    if (origin && origin !== uiOrigin && !deviceOrigin(origin)) return response.writeHead(403).end()
    if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
    response.writeHead(200, {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...(origin && { 'access-control-allow-origin': origin, vary: 'Origin' }),
    })
    response.end(request.method === 'HEAD' ? undefined : JSON.stringify(access.descriptor()))
  }
  // Whether this browser is a paired phone (its cookie and its page's half, both), for the page to choose between the
  // app and pairing. 200 with this computer's name, starting the cookie's count again; 401 (the cookie cleared) when it
  // isn't, so a phone holding only one half pairs again; 404 while phone access is off. Never says which device, or
  // anything about another.
  const serveDevice = (request: IncomingMessage, response: ServerResponse) => {
    const { origin } = request.headers
    if (origin && !(access?.isPublicOrigin(origin) ?? false)) return response.writeHead(403).end()
    if (request.method !== 'GET') return response.writeHead(405).end()
    const json = { 'content-type': 'application/json', 'cache-control': 'no-store' }
    if (!access || access.publicOrigins().length === 0) return response.writeHead(404, json).end(JSON.stringify({ error: 'off' }))
    const read = cookieToken(request.headers.cookie)
    if (!access.verifyPhone(read, pageKey(request))) {
      return response.writeHead(401, { ...json, ...(read && { 'set-cookie': CLEAR_DEVICE_COOKIE }) }).end(JSON.stringify({ error: 'not-paired' }))
    }
    response.writeHead(200, { ...json, 'set-cookie': deviceCookie(read) }).end(JSON.stringify({ name: access.descriptor().name }))
  }
  // A pairing code for a device token (remote-access.ts redeem), only from an Origin a device may use. The body is
  // JSON (so a browser must ask first), small, and must arrive within PAIR_BODY_MS.
  const pair = (access: RemoteAccess, request: IncomingMessage, response: ServerResponse) => {
    const { origin } = request.headers
    if (!deviceOrigin(origin)) return response.writeHead(403).end()
    const cors = { 'access-control-allow-origin': origin, vary: 'Origin' }
    if (request.method === 'OPTIONS') {
      return response.writeHead(204, { ...cors, 'access-control-allow-methods': 'POST', 'access-control-allow-headers': 'content-type' }).end()
    }
    const refuse = (status: number) => {
      if (response.headersSent) return
      // Stop reading what's left: the answer goes out, then the connection closes.
      request.removeAllListeners('data')
      response.writeHead(status, { ...cors, connection: 'close' }).end(() => request.destroy())
    }
    if (request.method !== 'POST') return response.writeHead(405, cors).end()
    if (!/^application\/json(;|$)/i.test(request.headers['content-type'] ?? '')) return refuse(415)
    if (Number(request.headers['content-length']) > PAIR_BODY_LIMIT) return refuse(413)
    const chunks: Buffer[] = []
    let size = 0
    const timer = setTimeout(() => refuse(408), PAIR_BODY_MS).unref()
    request.on('data', (chunk: Buffer) => {
      size += chunk.length
      if (size > PAIR_BODY_LIMIT) {
        clearTimeout(timer)
        return refuse(413)
      }
      chunks.push(chunk)
    })
    request.on('error', () => clearTimeout(timer))
    request.on('end', () => {
      clearTimeout(timer)
      if (size > PAIR_BODY_LIMIT || response.headersSent) return
      let body: { code?: unknown; device?: unknown; cookie?: unknown }
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {}
      } catch {
        return response.writeHead(400, cors).end()
      }
      const json = { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' }
      if (typeof body.code !== 'string' || typeof body.device !== 'string') return response.writeHead(400, cors).end()
      // A phone (cookie: true, from the Tailscale address): one half goes into its cookie, the other to its page.
      const phone = body.cookie === true && access.isPublicOrigin(origin)
      let result
      try {
        const client = pairingClient(request)
        result = phone ? access.redeemPhone(body.code, body.device, client) : access.redeem(body.code, body.device, client)
      } catch {
        return response.writeHead(500, cors).end()
      }
      if ('error' in result) {
        const status = result.error === 'slow-down' ? 429 : result.error === 'unavailable' ? 503 : 400
        return response.writeHead(status, json).end(JSON.stringify({ error: result.error }))
      }
      if ('read' in result) {
        const answer = { deviceId: result.deviceId, key: result.key }
        return response.writeHead(200, { ...json, 'set-cookie': deviceCookie(result.read) }).end(JSON.stringify(answer))
      }
      response.writeHead(200, json).end(JSON.stringify(result))
    })
  }
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: SOCKET_MESSAGE_BYTES,
    // A socket from elsewhere (a phone through Serve, another computer through a tunnel) may compress what it gets:
    // the first frame alone carries every chat's latest page. Those that come straight from this machine (the desktop
    // window, the CLI) never do: their offer is dropped below, as compressing over loopback only costs time. Small
    // frames (a streamed word) go as they are, and no frame shares a dictionary with another, so each socket holds no
    // zlib window between frames.
    perMessageDeflate: SOCKET_DEFLATE,
    // A phone offers DEVICE_PROTOCOL and its half after it: only DEVICE_PROTOCOL is named back, never the half.
    // Anyone else gets ws's usual choice, the first offered.
    handleProtocols: (offered) => (offered.has(DEVICE_PROTOCOL) ? DEVICE_PROTOCOL : (offered.values().next().value ?? false)),
    verifyClient: (info, accept) =>
      accept(
        info.origin === uiOrigin || deviceOrigin(info.req.headers.origin) || (!info.req.headers.origin && !!cliToken),
        403,
        'Origin not allowed',
      ),
  })
  http.on('upgrade', (request, socket, head) => {
    if (!requestUrl(request)) return refuseUpgrade(socket)
    if (straightToCore(request)) delete request.headers['sec-websocket-extensions']
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request))
  })
  // Sockets of signed-out devices: nothing they send is handled, and nothing more is sent to them but the reply to the
  // request that signed them out.
  const signedOut = new WeakSet<WebSocket>()
  // Device sockets, which are cut past DEVICE_WAITING_BYTES.
  const capped = new WeakSet<WebSocket>()
  const sendAnyway = (socket: WebSocket, message: CoreMessage | HelloMessage | AccessReply) => {
    if (socket.readyState !== WebSocket.OPEN) return
    socket.send(JSON.stringify(message))
    // terminate frees what's waiting at once; the device's page or app connects again by itself.
    if (capped.has(socket) && socket.bufferedAmount > DEVICE_WAITING_BYTES) socket.terminate()
  }
  const send = (socket: WebSocket, message: CoreMessage | HelloMessage | AccessReply) => {
    if (!signedOut.has(socket)) sendAnyway(socket, message)
  }

  core.onMessage((message) => wss.clients.forEach((socket) => send(socket, message)))

  // Phone sockets so far, each one's keep-awake key (phone-presence.ts).
  let phoneSockets = 0
  // Each device's open sockets, to close when it's signed out.
  const deviceSockets = new Map<string, Set<WebSocket>>()
  // The public Origin each device socket came from, to close it once that address is no longer allowed (phone access
  // turned off, kothar server unexpose).
  const socketOrigins = new Map<WebSocket, string>()
  // This computer's own windows, which hear when the paired devices change (a phone just paired).
  const windows = new Set<WebSocket>()
  const cutOff = (socket: WebSocket, reason: string) => {
    signedOut.add(socket)
    queueMicrotask(() => {
      socket.close(BAD_TOKEN_CLOSE_CODE, reason)
      setTimeout(() => socket.terminate(), SIGN_OUT_GRACE_MS).unref()
    })
  }
  // The paired devices, to every window of this computer's (Settings → Paired devices lists them).
  const tellWindows = (opened: RemoteAccess) => {
    if (windows.size === 0) return
    const warning = opened.unsaved()
    const list: AccessReply = { type: 'access.devices', devices: opened.devices(), publicOrigins: opened.publicOrigins(), ...(warning && { warning }) }
    windows.forEach((socket) => send(socket, list))
  }
  const watch = (opened: RemoteAccess) => {
    opened.onRevoke(revoked)
    opened.onChange(() => {
      for (const [socket, origin] of socketOrigins) if (!opened.isPublicOrigin(origin)) cutOff(socket, 'This computer isn’t letting devices in')
      tellWindows(opened)
    })
    return opened
  }
  const revoked = (deviceId: string) => {
    const sockets = deviceSockets.get(deviceId)
    deviceSockets.delete(deviceId)
    if (!sockets) return
    // At once: ws hands on messages until the other side answers the close, which a client may never do.
    for (const socket of sockets) signedOut.add(socket)
    // The close after the current message's reply, so a device signing itself out still hears it.
    queueMicrotask(() =>
      sockets.forEach((socket) => {
        socket.close(BAD_TOKEN_CLOSE_CODE, 'Signed out')
        setTimeout(() => socket.terminate(), SIGN_OUT_GRACE_MS).unref()
      }),
    )
  }
  if (access) watch(access)
  const phone = options.phone
    ? phoneRequests({
        access: () => access,
        open: () => (access ??= watch(options.phone!.open())),
        tailscale: options.phone.tailscale,
        garage: options.phone.garage,
        corePort: () => boundPortNow,
      })
    : undefined
  // Who a new socket is (remote-access.ts Caller), or undefined to refuse it. The window's Origin takes the window's
  // token; no Origin (the CLI) takes only the CLI's; an Origin a device may use takes a device token, and a public one
  // also a phone's two halves (its cookie and its page's half as the subprotocol). A public Origin takes nothing else.
  const socketCaller = (origin: string | undefined, given: string, request: IncomingMessage): Caller | undefined => {
    if (!origin) return cliToken && sameToken(given, cliToken) ? { kind: 'cli' } : undefined
    if (access?.isPublicOrigin(origin)) {
      const read = cookieToken(request.headers.cookie)
      const deviceId = given ? access.verify(given) : access.verifyPhone(read, protocolKey(request.headers['sec-websocket-protocol']))
      return deviceId ? { kind: 'device', deviceId } : undefined
    }
    if (origin === uiOrigin && sameToken(given, token)) return { kind: 'window' }
    if (deviceOrigin(origin)) {
      const deviceId = access!.verify(given)
      return deviceId ? { kind: 'device', deviceId } : undefined
    }
    return undefined
  }

  wss.on('connection', (socket, request) => {
    // A broken frame, or a message past SOCKET_MESSAGE_BYTES: ws closes this socket itself, and says so here. With nobody
    // listening, that would be an uncaught error, from anyone who can open a socket, token or not.
    socket.on('error', () => {})
    const given = requestUrl(request)?.searchParams.get('token') ?? ''
    const { origin } = request.headers
    const caller = socketCaller(origin, given, request)
    if (!caller) return socket.close(BAD_TOKEN_CLOSE_CODE, 'Missing or wrong token')
    if (caller.kind === 'device') {
      const sockets = deviceSockets.get(caller.deviceId) ?? new Set()
      deviceSockets.set(caller.deviceId, sockets.add(socket))
      capped.add(socket)
      // Cut when it stops answering (phone-presence.ts), by the bytes sent on it so far.
      const written = () => request.socket.bytesWritten ?? 0
      if (origin && access!.isPublicOrigin(origin)) {
        socketOrigins.set(socket, origin)
        // A phone also keeps the computer awake while it's in use.
        const key = String(++phoneSockets)
        watchPhoneSocket(socket, (on) => core.holdAwakeForPhone?.(key, on), options.presenceClock, written)
      } else watchDeviceSocket(socket, written, options.presenceClock)
      socket.on('close', () => {
        sockets.delete(socket)
        socketOrigins.delete(socket)
      })
      send(socket, access!.hello())
      // Its "last seen" is now.
      tellWindows(access!)
    }
    if (caller.kind === 'window') {
      windows.add(socket)
      socket.on('close', () => windows.delete(socket))
    }
    send(socket, {
      type: 'snapshot',
      engines: core.engines(),
      instructions: core.instructions(),
      chats: core.chats(),
      accounts: core.accounts(),
      extensions: core.extensions(),
      modelLists: core.modelLists(),
      groups: core.groups(),
      memory: core.memory(),
      workers: core.workers(),
      engineTools: core.engineTools(),
      corePrompts: core.corePrompts(),
      workFolder: core.workFolder(),
      themes: core.themes(),
      installed: core.installed(),
      communityExtensions: core.communityExtensions(),
      marketplace: core.marketplace(),
      restart: core.restart(),
      connectivity: core.connectivity(),
      damaged: core.damagedSpaces(),
    })
    for (const message of core.startupProblems()) send(socket, { type: 'error', message })
    // One reply per socket, so the core can tell windows apart (connectivity.ts keys each window's report by it).
    const reply = (message: CoreMessage) => send(socket, message)
    const failed = (error: unknown) => send(socket, { type: 'error', message: messageOf(error) })
    socket.on('message', (data) => {
      if (signedOut.has(socket)) return
      try {
        // Async handlers reject rather than throw, such as one naming a chat that's gone (a second window, a window
        // reconnecting after a restart, a subagent just discarded); left uncaught, that rejection would end the core.
        const message: unknown = JSON.parse(String(data))
        // A phone page checking its socket still reaches the core (ui connection.ts): answered at once, to it alone.
        if ((message as { type?: unknown })?.type === 'access.ping') return send(socket, { type: 'access.pong' })
        // Pairing and devices: answered here, to this socket only, never through the core (so never logged there).
        // sendAnyway: a device signing itself out still gets the answer.
        if (isPhoneRequest(message)) {
          if (!phone || caller.kind === 'device') {
            return sendAnyway(socket, { type: 'access.error', request: message.type, message: 'Only the computer itself can do that.' })
          }
          return void phone(message).then((answer) => send(socket, answer))
        }
        if (access && isAccessRequest(message)) return sendAnyway(socket, handleAccessRequest(access, caller, message))
        const { type, chatId } = message as { type?: unknown; chatId?: unknown }
        const done = doing('handling a request from a window', typeof chatId === 'string' ? chatId : undefined, typeof type === 'string' ? type : undefined, undefined, 'request')
        try {
          const handled: unknown = core.handle(message as Parameters<Core['handle']>[0], reply)
          if (isThenable(handled)) handled.then(undefined, failed)
        } finally {
          done()
        }
      } catch (error) {
        failed(error)
      }
    })
    socket.on('close', () => core.windowClosed(reply))
  })

  await new Promise<void>((resolve, reject) => {
    http.once('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') return reject(error)
      reject(new Error(`Port ${port} is in use. Is Kothar already running? Set KOTHAR_PORT to use another port.`))
    })
    http.listen(port, '127.0.0.1', resolve)
  })

  const { port: boundPort } = http.address() as AddressInfo
  boundPortNow = boundPort
  loopbackOrigin = `http://127.0.0.1:${boundPort}`
  serveMcp = core.serveMcp(`http://127.0.0.1:${boundPort}/mcp`)
  return {
    port: boundPort,
    close: () =>
      new Promise<void>((resolve) => {
        wss.clients.forEach((socket) => socket.terminate())
        wss.close()
        http.closeAllConnections()
        http.close(() => resolve())
      }),
  }
}
