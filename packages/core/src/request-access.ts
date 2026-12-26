// Who may do what on the core's door: every rule about a request's Origin and credentials, in one place (server.ts asks
// before it does anything; request-access.test.ts states the whole rule as a table). Nothing here reads a socket, writes
// an answer or keeps anything.
//
// Four callers, each known by its own secret and only from its own Origin:
// - The window: its token, from the window's Origin. Reading (a picture, a file) also takes it from any other Origin or
//   none, as an <img> sends, except the Tailscale address.
// - The kothar CLI: its token, only on a socket, and only with no Origin, which no browser can open.
// - Another computer: a device token, only from an address a device may use: an allowed public one (Tailscale Serve) or
//   this core's own loopback one (an SSH tunnel).
// - A phone: two halves (below), only from an allowed public address, or a read that names no Origin.
//
// A request that names a public Origin never gets in with the window's or the CLI's token. One that names no Origin isn't
// known to be local, though: a program that isn't a browser can leave Origin out through Serve, and then the window's
// token still opens the HTTP reads and the CLI's the socket. Those two tokens are secrets kept on this computer (never
// shown, printed or logged), which is what keeps them safe there, not the Origin.
import { createHash, timingSafeEqual } from 'node:crypto'
import type { IncomingHttpHeaders } from 'node:http'
import type { Caller, RemoteAccess } from './remote-access.ts'
import { DEVICE_KEY_HEADER, DEVICE_PROTOCOL } from './shared.ts'

// A phone's credential is two halves (remote-access.ts pairPhone), so neither alone acts:
// - `read`, in an HttpOnly cookie on the Tailscale address: the page's scripts never see it, and it's never in a URL.
//   __Host- makes the browser refuse it without https, a path of / and no Domain; SameSite=Strict keeps other sites
//   from sending it. But a cookie is scoped to a host, not a port: the browser also sends it to any other program
//   served on another port of the same name (phone access falls back to 8443 when 443 is taken). So by itself it only
//   reads, as a picture or a file link must (an <img> or <a> can't carry a header): never the socket, an upload or
//   /device.
// - `key`, which the page keeps in localStorage (scoped to the exact origin, port included) and sends in
//   DEVICE_KEY_HEADER, or on the socket as the subprotocol after DEVICE_PROTOCOL. Never in a URL.
export const DEVICE_COOKIE = '__Host-kothar-device'

/** The device cookie a request carries, or ''. */
export function cookieToken(header: string | undefined): string {
  for (const part of (header ?? '').split(';')) {
    const at = part.indexOf('=')
    if (at > 0 && part.slice(0, at).trim() === DEVICE_COOKIE) return part.slice(at + 1).trim()
  }
  return ''
}
/** The page's half a socket offers: the subprotocol after DEVICE_PROTOCOL, or ''. */
function protocolKey(header: string | undefined): string {
  const offered = (header ?? '').split(',').map((part) => part.trim())
  return offered[0] === DEVICE_PROTOCOL ? (offered[1] ?? '') : ''
}

/** What a request says of its sender: its Origin, the token in its URL ('' for none), and a phone's halves ('' each). */
export type Asked = { origin: string | undefined; given: string; read: string; key: string }
const asked = (headers: IncomingHttpHeaders, url: URL, key: string): Asked => ({
  origin: headers.origin,
  given: url.searchParams.get('token') ?? '',
  read: cookieToken(headers.cookie),
  key,
})
export const asksHttp = (headers: IncomingHttpHeaders, url: URL) => asked(headers, url, String(headers[DEVICE_KEY_HEADER] ?? ''))
export const asksSocket = (headers: IncomingHttpHeaders, url: URL) => asked(headers, url, protocolKey(headers['sec-websocket-protocol']))

/** What the rules go by: the two Origins and tokens of this computer's, and other computers' way in, when it's open. */
export type Rules = {
  uiOrigin: string
  loopbackOrigin: string
  windowToken: string
  cliToken: string | undefined
  access: Pick<RemoteAccess, 'isPublicOrigin' | 'publicOrigins' | 'verify' | 'verifyPhone' | 'verifyRead'> | undefined
}

// Hashing first gives equal lengths, which timingSafeEqual needs, without leaking the token's length.
const digest = (text: string) => createHash('sha256').update(text).digest()
const sameToken = (given: string, token: string) => timingSafeEqual(digest(given), digest(token))

const isPublic = ({ access }: Rules, origin: string | undefined): origin is string => !!origin && !!access?.isPublicOrigin(origin)
// Whether a device may come from this Origin: an allowed public one, or this core's own loopback one. Never none.
const isDeviceOrigin = (rules: Rules, origin: string | undefined): origin is string =>
  isPublic(rules, origin) || (!!rules.access && !!origin && origin === rules.loopbackOrigin)

/** An HTTP request let in: the Origin its CORS answer names (only ever one that's allowed, never *), and which device. */
export type HttpCaller = { cors: string; device?: string }
const deviceFrom = (origin: string, device: string | undefined): HttpCaller | undefined => (device ? { cors: origin, device } : undefined)

/** Who may read a picture, a file or the font list. A phone's cookie is enough. */
export function httpReader(rules: Rules, { origin, given, read }: Asked): HttpCaller | undefined {
  const { access, uiOrigin } = rules
  if (isPublic(rules, origin)) return deviceFrom(origin, given ? access!.verify(given) : access!.verifyRead(read))
  // A phone's picture or file: same-origin GETs name no Origin, so only its cookie says who it is. Taken only while
  // phone access is on; a cookie can only have been set on the Tailscale address (__Host-, https).
  if (access && !origin && !given && access.publicOrigins().length > 0) return deviceFrom(uiOrigin, access.verifyRead(read))
  if (sameToken(given, rules.windowToken)) return { cors: uiOrigin }
  return isDeviceOrigin(rules, origin) ? deviceFrom(origin, access!.verify(given)) : undefined
}

/** Who may do something over HTTP (an upload): the window from its own Origin, or a device; a phone with both halves. */
export function httpActor(rules: Rules, { origin, given, read, key }: Asked): HttpCaller | 'wrong-origin' | 'wrong-token' {
  const { access, uiOrigin } = rules
  if (isPublic(rules, origin)) return deviceFrom(origin, given ? access!.verify(given) : access!.verifyPhone(read, key)) ?? 'wrong-token'
  if (origin === uiOrigin && sameToken(given, rules.windowToken)) return { cors: uiOrigin }
  if (isDeviceOrigin(rules, origin)) return deviceFrom(origin, access!.verify(given)) ?? 'wrong-token'
  return origin === uiOrigin ? 'wrong-token' : 'wrong-origin'
}

/** Whether a socket from this Origin is opened at all; who it is comes next (socketCaller). */
export const mayOpenSocket = (rules: Rules, origin: string | undefined) =>
  origin ? origin === rules.uiOrigin || isDeviceOrigin(rules, origin) : !!rules.cliToken

/** Who a new socket is, or undefined to refuse it. A phone needs both halves. */
export function socketCaller(rules: Rules, { origin, given, read, key }: Asked): Caller | undefined {
  const { access, cliToken } = rules
  const device = (deviceId: string | undefined): Caller | undefined => (deviceId ? { kind: 'device', deviceId } : undefined)
  if (!origin) return cliToken && sameToken(given, cliToken) ? { kind: 'cli' } : undefined
  if (isPublic(rules, origin)) return device(given ? access!.verify(given) : access!.verifyPhone(read, key))
  if (origin === rules.uiOrigin && sameToken(given, rules.windowToken)) return { kind: 'window' }
  return isDeviceOrigin(rules, origin) ? device(access!.verify(given)) : undefined
}

/** Whether this Origin may trade a pairing code (POST /pair): only one a device may use. */
export const mayPair = isDeviceOrigin
/** Whether this Origin may read that a Kothar answers here (GET /.well-known/kothar): any but a stranger's page. */
export const maySeeDescriptor = (rules: Rules, origin: string | undefined) => !origin || origin === rules.uiOrigin || isDeviceOrigin(rules, origin)
/** Whether this Origin may ask if it's a paired phone (GET /device): the Tailscale address, whose own GETs name none. */
export const mayAskAsPhone = (rules: Rules, origin: string | undefined) => !origin || isPublic(rules, origin)
/** Whether a request carries both halves of a paired phone. */
export const pairedPhone = ({ access }: Rules, { read, key }: Asked) => !!access?.verifyPhone(read, key)

/** The CORS origin for an answer that refuses: the asking Origin when a device may come from it, else the window's. */
export const corsOrigin = (rules: Rules, origin: string | undefined) => (isDeviceOrigin(rules, origin) ? origin : rules.uiOrigin)

// Headers a proxy adds on the way in: X-Forwarded-*, Forwarded, and Tailscale Serve's own Tailscale-*. Node gives
// names in lower case; `_` counts as `-`, as some servers read them.
const FORWARDED = /^(x[-_]forwarded[-_]|forwarded$|tailscale[-_])/
/**
 * Whether a request came straight to this core from a program on this machine, as agents' tool calls (/mcp) must.
 * The socket's address can't tell: Tailscale Serve and SSH tunnels both arrive from 127.0.0.1. Serve passes the
 * caller's Host on, so that can be forged, but it always adds X-Forwarded-Host (ipn/ipnlocal/serve.go,
 * addProxyForwardedHeaders, checked in v1.106.8) after Go's ReverseProxy has dropped the headers the caller named in
 * Connection, so the caller can't remove it. An SSH tunnel adds nothing: one from another local port fails the Host
 * check, but one kept on the same port number, or a caller who forges Host through it, gets in. That caller already
 * has SSH access as this user, so it gains nothing a shell there doesn't give.
 */
export const straightToCore = (headers: IncomingHttpHeaders, loopbackOrigin: string) =>
  headers.host === loopbackOrigin.slice('http://'.length) && !Object.keys(headers).some((name) => FORWARDED.test(name))
