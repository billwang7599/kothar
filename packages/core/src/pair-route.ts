// How another computer or a phone gets in, over HTTP (remote-access.ts keeps the codes and the devices): that a Kothar
// answers here (GET /.well-known/kothar), trading a code for a credential (POST /pair), and whether this browser is a
// phone that already has one (GET /device). The first two aren't there at all while other computers have no way in.
import type { IncomingMessage, ServerResponse } from 'node:http'
import { isIP } from 'node:net'
import type { RemoteAccess } from './remote-access.ts'
import { asksHttp, DEVICE_COOKIE, mayAskAsPhone, mayPair, maySeeDescriptor, pairedPhone, type Rules } from './request-access.ts'

// About 400 days, the longest browsers keep a cookie; every visit starts the count again (GET /device).
const DEVICE_COOKIE_SECONDS = 400 * 24 * 60 * 60
const deviceCookie = (read: string) =>
  `${DEVICE_COOKIE}=${read}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${DEVICE_COOKIE_SECONDS}`
const CLEAR_DEVICE_COOKIE = `${DEVICE_COOKIE}=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0`

// POST /pair's body is a code and a name: anything bigger isn't one.
const PAIR_BODY_LIMIT = 4096
const PAIR_BODY_MS = 10_000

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

/** Answers those three routes; false for any other path. `access` and `rules` are asked on each request, as both change. */
export function pairRoutes({ access: accessNow, rules }: { access: () => RemoteAccess | undefined; rules: () => Rules }) {
  // That a Kothar core answers here, and which: no token, no secrets. A page from a foreign Origin can't read it.
  const serveDescriptor = (access: RemoteAccess, request: IncomingMessage, response: ServerResponse) => {
    const { origin } = request.headers
    if (!maySeeDescriptor(rules(), origin)) return response.writeHead(403).end()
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
  const serveDevice = (access: RemoteAccess | undefined, url: URL, request: IncomingMessage, response: ServerResponse) => {
    if (!mayAskAsPhone(rules(), request.headers.origin)) return response.writeHead(403).end()
    if (request.method !== 'GET') return response.writeHead(405).end()
    const json = { 'content-type': 'application/json', 'cache-control': 'no-store' }
    if (!access || access.publicOrigins().length === 0) return response.writeHead(404, json).end(JSON.stringify({ error: 'off' }))
    const asked = asksHttp(request.headers, url)
    const { read } = asked
    if (!pairedPhone(rules(), asked)) {
      return response.writeHead(401, { ...json, ...(read && { 'set-cookie': CLEAR_DEVICE_COOKIE }) }).end(JSON.stringify({ error: 'not-paired' }))
    }
    response.writeHead(200, { ...json, 'set-cookie': deviceCookie(read) }).end(JSON.stringify({ name: access.descriptor().name }))
  }
  // A pairing code for a device token (remote-access.ts redeem), only from an Origin a device may use. The body is
  // JSON (so a browser must ask first), small, and must arrive within PAIR_BODY_MS.
  const pair = (access: RemoteAccess, request: IncomingMessage, response: ServerResponse) => {
    const { origin } = request.headers
    if (!mayPair(rules(), origin)) return response.writeHead(403).end()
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
  return (url: URL, request: IncomingMessage, response: ServerResponse): boolean => {
    const access = accessNow()
    if (access && url.pathname === '/.well-known/kothar') serveDescriptor(access, request, response)
    else if (access && url.pathname === '/pair') pair(access, request, response)
    else if (url.pathname === '/device') serveDevice(access, url, request, response)
    else return false
    return true
  }
}
