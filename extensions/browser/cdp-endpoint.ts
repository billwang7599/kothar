// The local DevTools endpoint Kothar's own client (client.ts) drives the user's Chrome through, one address per space:
// http://127.0.0.1:<port>/<token>/<space>. Its /json/version points at a WebSocket here. Both ways to Chrome serve it
// (relay.ts through the Kothar extension, direct.ts straight), each saying what a call does; who may connect, and the
// calls no agent may make, are decided only here.
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer, STATUS_CODES, type IncomingMessage } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { replyText } from './client.ts'
import { endpointRefuses } from './safety.ts'

/** A space's connected client. autoAttach: it asked for its tabs, so it hears of them and their events. */
export type Client = { readonly ws: WebSocket; readonly space: string; autoAttach: boolean }

/** A connection that isn't a client's, for the endpoint's owner to take or turn away. */
export type OtherConnection = {
  url: URL
  request: IncomingMessage
  refuse: (status: number) => void
  accept: (opened: (ws: WebSocket) => void) => void
}

export type CdpEndpointOptions = {
  /** The browser's name in /json/version. */
  browser: string
  /** Why Chrome can't be reached now, or undefined when it can. */
  whyNot: () => string | undefined
  /** Answers a client's DevTools call; what it throws is the call's error. */
  handle: (client: Client, method: string, params: any, sessionId?: string) => Promise<unknown>
  /** Connections at paths of the owner's own (/<name>), which it checks itself. */
  others?: Record<string, (connection: OtherConnection) => void>
}

export type CdpEndpoint = {
  /** Listens on 127.0.0.1 at this port (0: any free one), and resolves to the port. */
  listen(port: number): Promise<number>
  /** A space's address, on the port it listens at unless another is given. */
  url(space: string, port?: number): string
  send(client: Client, message: object): void
  /** Sends to the space's clients that asked for its tabs. */
  sendToSpace(space: string, message: object): void
  /** Whether any of the space's clients asked for its tabs. */
  isWatched(space: string): boolean
  /** Chrome went: closes every client's connection, saying why. */
  closeClients(reason: string): void
  close(): Promise<void>
}

/** Whether two secrets match, taking as long whichever character differs. */
export const same = (a: string, b: string) => {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && timingSafeEqual(x, y)
}

/** What a request asks for, or undefined for an address that can't be read (`//`, `/%`). */
const requestParts = (request: IncomingMessage) => {
  try {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    return { url, segments: url.pathname.split('/').filter(Boolean).map(decodeURIComponent) }
  } catch {
    return undefined
  }
}

export function createCdpEndpoint({ browser, whyNot, handle, others = {} }: CdpEndpointOptions): CdpEndpoint {
  const token = randomBytes(18).toString('base64url')
  const clients = new Map<string, Set<Client>>()
  const at = (port: number, space: string) => `127.0.0.1:${port}/${token}/${encodeURIComponent(space)}`

  /** The status that turns a request away, or undefined for one that may go on. right: whether its path is one served here. */
  const refusal = (request: IncomingMessage, given: string | undefined, space: string | undefined, right: boolean) => {
    if (!right || !given || !same(given, token) || !space) return 404
    // A web page could make this request; Kothar's own client sends no Origin.
    if (request.headers.origin) return 403
    return undefined
  }

  const send = (client: Client, message: object) => {
    if (client.ws.readyState === WebSocket.OPEN) client.ws.send(JSON.stringify(message))
  }

  const onClient = (ws: WebSocket, space: string) => {
    const client: Client = { ws, space, autoAttach: false }
    const mine = clients.get(space) ?? new Set()
    clients.set(space, mine.add(client))
    ws.on('message', async (data) => {
      let message: { id: number; method: string; params?: unknown; sessionId?: string }
      try {
        message = JSON.parse(String(data))
      } catch {
        return
      }
      // Reading null's fields would throw with nobody to catch it, and end the core.
      if (typeof message !== 'object' || message === null) return
      const sessionId = message.sessionId || undefined
      try {
        if (endpointRefuses(message.method, !!sessionId)) throw new Error(`${message.method} isn't allowed in your own Chrome`)
        const result = await handle(client, message.method, message.params, sessionId)
        if (ws.readyState === WebSocket.OPEN) ws.send(replyText(message.id, sessionId, result))
      } catch (error) {
        const text = error instanceof Error ? error.message : String(error)
        send(client, { id: message.id, sessionId, error: { code: -32000, message: text } })
      }
    })
    ws.on('close', () => {
      mine.delete(client)
      if (!mine.size && clients.get(space) === mine) clients.delete(space)
    })
  }

  let port = 0
  const server = createServer((request, response) => {
    // /<token>/<space>/json/version etc., as a browser's DevTools endpoint answers them.
    const asked = requestParts(request)
    if (!asked) return void response.writeHead(400).end()
    const [given, space, ...rest] = asked.segments
    const path = rest.join('/')
    const refused = refusal(request, given, space, /^json(\/(version|list))?$/.test(path))
    if (refused) return void response.writeHead(refused).end()
    const why = whyNot()
    if (why !== undefined) return void response.writeHead(503, { 'content-type': 'text/plain' }).end(why)
    const body = path === 'json/version' ? { Browser: browser, 'Protocol-Version': '1.3', webSocketDebuggerUrl: `ws://${at(port, space!)}/cdp` } : []
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body))
  })

  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (request, socket, head) => {
    const refuse = (status: number) => {
      socket.write(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\n\r\n`)
      socket.destroy()
    }
    const accept = (opened: (ws: WebSocket) => void) =>
      wss.handleUpgrade(request, socket, head, (ws) => {
        // A broken frame: ws closes this socket itself. Unheard, its error would end the core.
        ws.on('error', () => {})
        opened(ws)
      })
    const asked = requestParts(request)
    if (!asked) return refuse(400)
    const { url, segments } = asked
    const [given, space, last] = segments
    if (segments.length === 1 && Object.hasOwn(others, given!)) return others[given!]!({ url, request, refuse, accept })
    const refused = refusal(request, given, space, segments.length === 3 && last === 'cdp')
    if (refused) return refuse(refused)
    if (whyNot() !== undefined) return refuse(404)
    accept((ws) => onClient(ws, space!))
  })

  return {
    listen: (wanted) =>
      new Promise<number>((resolve, reject) => {
        // Both go once either happens: a port tried again every few seconds mustn't pile up listeners.
        const failed = (error: Error) => {
          server.off('listening', listening)
          reject(error)
        }
        const listening = () => {
          server.off('error', failed)
          port = (server.address() as { port: number }).port
          resolve(port)
        }
        server.once('error', failed)
        server.once('listening', listening)
        server.listen(wanted, '127.0.0.1')
      }),
    url: (space, on = port) => `http://${at(on, space)}`,
    send,
    sendToSpace(space, message) {
      for (const client of clients.get(space) ?? []) if (client.autoAttach) send(client, message)
    },
    isWatched: (space) => [...(clients.get(space) ?? [])].some((client) => client.autoAttach),
    closeClients(reason) {
      for (const mine of clients.values()) for (const client of mine) client.ws.close(1011, reason)
    },
    close: () =>
      new Promise<void>((resolve) => {
        for (const ws of wss.clients) ws.terminate()
        server.closeAllConnections()
        // Not listening (the port stayed busy): nothing to close.
        if (!server.listening) return resolve()
        server.close(() => resolve())
      }),
  }
}
