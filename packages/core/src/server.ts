// The core's door: one HTTP and WebSocket server on this machine's loopback. It creates the server, sends each request to
// what answers it, and hands each socket's messages to the core. What it doesn't do itself: who may ask
// (request-access.ts), files (file-routes.ts), the built UI (static-files.ts), pairing (pair-route.ts), and the open
// sockets of devices and windows (device-sockets.ts).
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { resolve } from 'node:path'
import type { Duplex } from 'node:stream'
import { WebSocketServer } from 'ws'
import type { Core } from './core.ts'
import { openDeviceSockets } from './device-sockets.ts'
import { serveFile } from './file-routes.ts'
import { doing } from './freeze-log.ts'
import { pairRoutes } from './pair-route.ts'
import { isPhoneRequest, phoneRequests } from './phone-access.ts'
import type { PresenceClock } from './phone-presence.ts'
import { handleAccessRequest, isAccessRequest, type RemoteAccess } from './remote-access.ts'
import { asksHttp, asksSocket, corsOrigin, httpActor, httpReader, mayOpenSocket, socketCaller, straightToCore, type Rules } from './request-access.ts'
import { BAD_TOKEN_CLOSE_CODE, DEVICE_KEY_HEADER, DEVICE_PROTOCOL, type CoreMessage } from './shared.ts'
import { staticFiles } from './static-files.ts'
import { cachedSystemFonts } from './system-fonts.ts'
import type { TailscaleOptions } from './tailscale.ts'
import { UploadTooBig } from './uploads.ts'
import { messageOf } from './util.ts'

const isThenable = (value: unknown): value is PromiseLike<unknown> =>
  typeof (value as PromiseLike<unknown> | undefined)?.then === 'function'

// Files streamed ahead of their message (uploads.ts): POST /uploads, DELETE /uploads/<id>.
const UPLOADS_PATH = /^\/uploads(?:\/([0-9a-f]{32}))?$/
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

export async function startServer(options: {
  core: Core
  port: number
  uiOrigin: string
  token: string
  uiDir?: string
  // The kothar CLI's token (cli-access.ts). Without it, a socket with no Origin is refused.
  cliToken?: string
  // Other computers' way in (remote-access.ts), and what it lets them do (request-access.ts). With it, POST /pair and
  // GET /.well-known/kothar appear, and device sockets get a hello frame first.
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
  // Who may do what (request-access.ts), as things stand when a request arrives.
  const rules = (): Rules => ({ uiOrigin, loopbackOrigin, windowToken: token, cliToken, access })
  const pairing = pairRoutes({ access: () => access, rules })
  const uiDir = options.uiDir && resolve(options.uiDir)
  // The built UI (static-files.ts): compressed only for a request that didn't come straight from this machine (a phone
  // through Serve, another computer through a tunnel), so the desktop window reads it as before.
  const uiFiles = uiDir ? staticFiles(uiDir) : undefined
  const serveUi: RequestListener = (request, response) => {
    if (!uiFiles) return response.writeHead(426).end()
    void uiFiles(request, response, !straightToCore(request.headers, loopbackOrigin)).catch(() => response.headersSent || response.writeHead(500).end())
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
      if (!straightToCore(request.headers, loopbackOrigin)) return response.writeHead(403).end()
      return void serveMcp(request, response).catch(() => response.headersSent || response.writeHead(500).end())
    }
    const upload = url.pathname.match(UPLOADS_PATH)
    if (upload) return serveUpload(upload[1], url, request, response)
    if (url.pathname === '/fonts') return serveFonts(url, request, response)
    if (serveFile(core, rules(), url, request, response) || pairing(url, request, response)) return
    serveUi(request, response)
  }
  // A file sent ahead of its message (uploads.ts): only from the window, or a device. `id`: one to drop.
  const serveUpload = (id: string | undefined, url: URL, request: IncomingMessage, response: ServerResponse) => {
    const cors = {
      'access-control-allow-origin': corsOrigin(rules(), request.headers.origin),
      'access-control-allow-methods': 'POST, DELETE',
      'access-control-allow-headers': `content-type, ${DEVICE_KEY_HEADER}`,
    }
    if (request.method === 'OPTIONS') return response.writeHead(204, cors).end()
    const caller = httpActor(rules(), asksHttp(request.headers, url))
    if (caller === 'wrong-origin') return response.writeHead(403).end()
    if (caller === 'wrong-token') return response.writeHead(401, cors).end()
    if (request.method === 'DELETE' && id) {
      core.dropUpload(id)
      return response.writeHead(204, cors).end()
    }
    if (request.method !== 'POST' || id) return response.writeHead(405, cors).end()
    const length = Number(request.headers['content-length'])
    core.receiveUpload(request, Number.isSafeInteger(length) ? length : undefined).then(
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
  // The fonts installed on this machine (system-fonts.ts), for Settings → Appearance → Font: family names and weights.
  const serveFonts = (url: URL, request: IncomingMessage, response: ServerResponse) => {
    if (request.method !== 'GET') return response.writeHead(405).end()
    const caller = httpReader(rules(), asksHttp(request.headers, url))
    const cors = { 'access-control-allow-origin': caller?.cors ?? corsOrigin(rules(), request.headers.origin) }
    if (!caller) return response.writeHead(401, cors).end()
    cachedSystemFonts().then(
      (fonts) => response.writeHead(200, { 'content-type': 'application/json', ...cors }).end(JSON.stringify(fonts)),
      () => response.writeHead(500, cors).end(),
    )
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
    verifyClient: ({ req }, accept) => accept(mayOpenSocket(rules(), req.headers.origin), 403, 'Origin not allowed'),
  })
  http.on('upgrade', (request, socket, head) => {
    if (!requestUrl(request)) return refuseUpgrade(socket)
    if (straightToCore(request.headers, loopbackOrigin)) delete request.headers['sec-websocket-extensions']
    wss.handleUpgrade(request, socket, head, (client) => wss.emit('connection', client, request))
  })

  const sockets = openDeviceSockets({ holdAwake: (key, on) => core.holdAwakeForPhone?.(key, on), clock: options.presenceClock })
  core.onMessage((message) => wss.clients.forEach((socket) => sockets.send(socket, message)))
  if (access) sockets.watch(access)
  const phone = options.phone
    ? phoneRequests({
        access: () => access,
        open: () => (access ??= sockets.watch(options.phone!.open())),
        tailscale: options.phone.tailscale,
        garage: options.phone.garage,
        corePort: () => boundPortNow,
      })
    : undefined

  wss.on('connection', (socket, request) => {
    // A broken frame, or a message past SOCKET_MESSAGE_BYTES: ws closes this socket itself, and says so here. With nobody
    // listening, that would be an uncaught error, from anyone who can open a socket, token or not.
    socket.on('error', () => {})
    const url = requestUrl(request)
    const caller = url && socketCaller(rules(), asksSocket(request.headers, url))
    if (!caller) return socket.close(BAD_TOKEN_CLOSE_CODE, 'Missing or wrong token')
    // A device hears hello first, from here.
    if (caller.kind === 'device') sockets.addDevice(socket, caller.deviceId, request, access!)
    if (caller.kind === 'window') sockets.addWindow(socket)
    const { send, sendAnyway } = sockets
    send(socket, {
      type: 'snapshot',
      engines: core.engines(),
      instructions: core.instructions(),
      chats: core.chats(),
      accounts: core.accounts(),
      extensions: core.extensions(),
      modelLists: core.modelLists(),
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
      unsaved: core.unsaved(),
      accepts: true,
    })
    // The CLI shows no notices, so it never takes one meant for a window.
    const notices = caller.kind === 'cli' ? [] : core.startupNotices()
    for (const message of [...core.startupProblems(), ...notices]) send(socket, { type: 'error', message })
    // One reply per socket, so the core can tell windows apart (connectivity.ts keys each window's report by it).
    const reply = (message: CoreMessage) => send(socket, message)
    const failed = (error: unknown) => send(socket, { type: 'error', message: messageOf(error) })
    socket.on('message', (data) => {
      if (sockets.isSignedOut(socket)) return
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
          // A sign-in asked for on a device can't finish in a browser on this computer.
          const away = caller.kind === 'device' && (type === 'account.login' || type === 'account.signInAgain')
          const handled: unknown = core.handle((away ? { ...(message as object), away: true } : message) as Parameters<Core['handle']>[0], reply)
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
      reject(new Error(`Port ${port} is in use, so Kothar may already be running. Quit it and try again, or set KOTHAR_PORT to use another port.`))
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
