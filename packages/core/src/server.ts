import { createHash, timingSafeEqual } from 'node:crypto'
import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import { isIP, type AddressInfo } from 'node:net'
import { extname, join, resolve, sep } from 'node:path'
import { WebSocketServer, WebSocket } from 'ws'
import type { Core } from './core.ts'
import { UploadTooBig } from './uploads.ts'
import { cachedSystemFonts } from './system-fonts.ts'
import { messageOf } from './util.ts'
import { BAD_TOKEN_CLOSE_CODE, IMAGE_TYPES, type AccessReply, type CoreMessage, type HelloMessage } from './shared.ts'
import { handleAccessRequest, isAccessRequest, type Caller, type RemoteAccess } from './remote-access.ts'

// Hashing first gives equal lengths, which timingSafeEqual needs, without leaking the token's length.
const digest = (text: string) => createHash('sha256').update(text).digest()
const sameToken = (given: string, token: string) => timingSafeEqual(digest(given), digest(token))

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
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
 * Who a POST /pair is from, for its own attempt limit (remote-access.ts redeem): the tailnet address Tailscale Serve put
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
}) {
  const { core, port, uiOrigin, token, cliToken, access } = options
  // Set once the server listens, before any request can arrive.
  let loopbackOrigin = ''
  // Whether a device may come from this Origin: an allowed public one, or this core's own loopback one. Never absent.
  const deviceOrigin = (origin: string | undefined): origin is string =>
    !!access && !!origin && (access.isPublicOrigin(origin) || origin === loopbackOrigin)
  // A token-checked HTTP request's caller, and the Origin its CORS answer names (only ever one that's allowed, never
  // *). The window's token keeps today's rule (any Origin, or none, as an <img> sends) except a public one.
  const httpCaller = (request: { headers: { origin?: string } }, given: string): { cors: string; device?: string } | undefined => {
    const { origin } = request.headers
    if (access && origin && access.isPublicOrigin(origin)) {
      const device = access.verify(given)
      return device ? { cors: origin, device } : undefined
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
  const serveUi: RequestListener = (request, response) => {
    if (!uiDir) return response.writeHead(426).end()
    const index = join(uiDir, 'index.html')
    let file = join(uiDir, new URL(request.url ?? '/', 'http://ui').pathname)
    if (!file.startsWith(uiDir + sep) || !existsSync(file) || !statSync(file).isFile()) file = index
    if (!existsSync(file)) return response.writeHead(404).end(`No UI build in ${uiDir}`)
    response.writeHead(200, { 'content-type': CONTENT_TYPES[extname(file)] ?? 'application/octet-stream' })
    createReadStream(file).pipe(response)
  }
  let serveMcp: ReturnType<Core['serveMcp']> | undefined
  // No time limit on a whole request (Node's default is 5 minutes), so a file of many GB can stream in (POST /uploads).
  // It's a loopback server that checks Origin and token.
  const http = createServer({ requestTimeout: 0 }, (request, response) => {
    const url = new URL(request.url ?? '/', 'http://core')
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
        'access-control-allow-headers': 'content-type',
      }
      if (request.method === 'OPTIONS') return response.writeHead(204, cors).end()
      // Only the window sends files: its Origin and its token. Or a device, from an Origin a device may use.
      if (origin !== uiOrigin && !deviceOrigin(origin)) return response.writeHead(403).end()
      const caller = httpCaller(request, tokenOf(url))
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
        ...(!inline && { 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(found.name)}` }),
      })
      return void createReadStream(found.path).pipe(response)
    }
    // The fonts installed on this machine (system-fonts.ts), for Settings → Appearance → Font: family names and weights.
    if (url.pathname === '/fonts') {
      if (request.method !== 'GET') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      const cors = { 'access-control-allow-origin': caller?.cors ?? corsOrigin(request.headers.origin) }
      if (!caller) return response.writeHead(401, cors).end()
      return void cachedSystemFonts().then((fonts) =>
        response.writeHead(200, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(fonts)),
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
      return void createReadStream(found.path).pipe(response)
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
      return void createReadStream(found.path).pipe(response)
    }
    // A picture from an extension's own folders (core.extensionFile), such as one pasted into a note.
    const extensionFile = url.pathname.match(EXTENSION_FILE_PATH)
    if (extensionFile) {
      if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405).end()
      const caller = httpCaller(request, tokenOf(url))
      if (!caller) return response.writeHead(401).end()
      const found = core.extensionFile(extensionFile[1]!, url.searchParams.get('path') ?? '')
      if (!found) return response.writeHead(404).end()
      response.writeHead(200, {
        'content-type': found.mimeType,
        'x-content-type-options': 'nosniff',
        'content-security-policy': 'sandbox',
        'access-control-allow-origin': caller.cors,
      })
      if (request.method === 'HEAD') return response.end()
      return void createReadStream(found.path).pipe(response)
    }
    if (access && url.pathname === '/.well-known/kothar') return serveDescriptor(access, request, response)
    if (access && url.pathname === '/pair') return pair(access, request, response)
    serveUi(request, response)
  })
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
      let body: { code?: unknown; device?: unknown }
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8')) ?? {}
      } catch {
        return response.writeHead(400, cors).end()
      }
      const json = { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' }
      if (typeof body.code !== 'string' || typeof body.device !== 'string') return response.writeHead(400, cors).end()
      let result
      try {
        result = access.redeem(body.code, body.device, pairingClient(request))
      } catch {
        return response.writeHead(500, cors).end()
      }
      if ('error' in result) {
        const status = result.error === 'slow-down' ? 429 : result.error === 'unavailable' ? 503 : 400
        return response.writeHead(status, json).end(JSON.stringify({ error: result.error }))
      }
      response.writeHead(200, json).end(JSON.stringify(result))
    })
  }
  const wss = new WebSocketServer({
    server: http,
    verifyClient: (info, accept) =>
      accept(
        info.origin === uiOrigin || deviceOrigin(info.req.headers.origin) || (!info.req.headers.origin && !!cliToken),
        403,
        'Origin not allowed',
      ),
  })
  // Sockets of signed-out devices: nothing they send is handled, and nothing more is sent to them but the reply to the
  // request that signed them out.
  const signedOut = new WeakSet<WebSocket>()
  const sendAnyway = (socket: WebSocket, message: CoreMessage | HelloMessage | AccessReply) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message))
  }
  const send = (socket: WebSocket, message: CoreMessage | HelloMessage | AccessReply) => {
    if (!signedOut.has(socket)) sendAnyway(socket, message)
  }

  core.onMessage((message) => wss.clients.forEach((socket) => send(socket, message)))

  // Each device's open sockets, to close when it's signed out.
  const deviceSockets = new Map<string, Set<WebSocket>>()
  access?.onRevoke((deviceId) => {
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
  })
  // Who a new socket is (remote-access.ts Caller), or undefined to refuse it. The window's Origin takes the window's
  // token; no Origin (the CLI) takes only the CLI's; an Origin a device may use takes a device token. A public Origin
  // takes nothing else.
  const socketCaller = (origin: string | undefined, given: string): Caller | undefined => {
    if (!origin) return cliToken && sameToken(given, cliToken) ? { kind: 'cli' } : undefined
    if (access?.isPublicOrigin(origin)) {
      const deviceId = access.verify(given)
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
    const given = new URL(request.url ?? '/', 'ws://core').searchParams.get('token') ?? ''
    const caller = socketCaller(request.headers.origin, given)
    if (!caller) return socket.close(BAD_TOKEN_CLOSE_CODE, 'Missing or wrong token')
    if (caller.kind === 'device') {
      const sockets = deviceSockets.get(caller.deviceId) ?? new Set()
      deviceSockets.set(caller.deviceId, sockets.add(socket))
      socket.on('close', () => sockets.delete(socket))
      send(socket, access!.hello())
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
        // Pairing and devices: answered here, to this socket only, never through the core (so never logged there).
        // sendAnyway: a device signing itself out still gets the answer.
        if (access && isAccessRequest(message)) return sendAnyway(socket, handleAccessRequest(access, caller, message))
        const handled: unknown = core.handle(message as Parameters<Core['handle']>[0], reply)
        if (isThenable(handled)) handled.then(undefined, failed)
      } catch (error) {
        failed(error)
      }
    })
    socket.on('close', () => core.windowClosed(reply))
  })

  await new Promise<void>((resolve, reject) => {
    // ws re-emits the http server's errors on wss, where they'd go uncaught without a listener.
    wss.once('error', (error) => {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') return reject(error)
      reject(new Error(`Port ${port} is in use. Is Kothar already running? Set KOTHAR_PORT to use another port.`))
    })
    http.listen(port, '127.0.0.1', resolve)
  })

  const { port: boundPort } = http.address() as AddressInfo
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
