// For tests: requests no well-behaved client sends, to Browser's own servers (cdp-endpoint.ts, for relay.ts and direct.ts).
import { request } from 'node:http'

const UPGRADE = { connection: 'Upgrade', upgrade: 'websocket', 'sec-websocket-version': '13', 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' }
/** A client's frame without its mask, which the protocol forbids. */
const UNMASKED = Buffer.from([0x81, 0x01, 0x41])

/** The status a server answers this exact path with, asked for as a page and as a socket, with these headers too. */
export async function statusesOf(port: number, path: string, more: Record<string, string> = {}) {
  const ask = (headers: Record<string, string>) =>
    new Promise<number>((resolve, reject) => {
      const req = request({ host: '127.0.0.1', port, path, headers: { ...headers, ...more }, timeout: 5000 }, (res) => resolve((res.resume(), res.statusCode!)))
      req.on('timeout', () => req.destroy(new Error(`no answer to ${path}`)))
      req.on('error', reject)
      req.end()
    })
  return [await ask({}), await ask(UPGRADE)]
}

/** Opens a socket and sends a broken frame on it; resolves once the server closes it. */
export const sendBrokenFrame = (port: number, path: string, headers: Record<string, string> = {}) =>
  new Promise<void>((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, headers: { ...UPGRADE, ...headers } }, (res) => reject(new Error(`refused: ${res.statusCode}`)))
    req.on('upgrade', (_response, socket) => {
      socket.on('error', () => {})
      socket.on('close', () => resolve())
      socket.resume().write(UNMASKED)
    })
    req.on('error', reject)
    req.end()
  })
