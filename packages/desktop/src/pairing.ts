// Pairing with a server over its private https address (Tailscale Serve): check that a Kothar server answers there
// (GET /.well-known/kothar), then trade the one-time code it printed for this device's token (POST /pair). The token
// goes into servers.json and nowhere else; what the window hears back is a Computer, or a ComputerError's kind and
// plain message, never what the server or the network said.
import { ComputerError } from './computer-errors.ts'
import { isDeviceId, isToken, serverOrigin } from './servers.ts'

/** The wire protocol this app speaks (the server's hello and /.well-known/kothar carry theirs). */
export const PROTOCOL = 1
/** The oldest protocol this app still speaks, as the server's `min` is for a server. */
export const MIN_PROTOCOL = 1
const TIMEOUT_MS = 15_000
const MAX_BODY = 64 * 1024

export type WellKnown = { app: string; protocol: number; min?: number; name: string; pairing: string }
export type Paired = { origin: string; name: string; token: string; deviceId: string }
type Fetch = typeof fetch

/** At most MAX_BODY bytes of JSON; anything bigger or not JSON is undefined. */
async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > MAX_BODY) {
      await reader.cancel()
      return undefined
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

async function call(fetcher: Fetch, url: string, init: RequestInit, name: string) {
  try {
    // A redirect is answered, never followed: a code or token is never sent anywhere else.
    return await fetcher(url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) })
  } catch {
    throw new ComputerError('unreachable', name, 'tailscale')
  }
}

/**
 * Whether an app and a server can talk: each says the newest protocol it speaks and the oldest it still accepts, and the
 * two spans must meet. Says which side is too new otherwise. A server that names no oldest accepts only its own.
 */
export function protocolGap(server: { protocol: number; min?: unknown }, app = { protocol: PROTOCOL, min: MIN_PROTOCOL }) {
  const oldest = typeof server.min === 'number' && server.min <= server.protocol ? server.min : server.protocol
  if (oldest > app.protocol) return 'server-newer'
  if (server.protocol < app.min) return 'server-older'
  return undefined
}

/** What answers at a server address: a Kothar server this app can talk to, or a ComputerError saying why not. */
export async function discover(origin: string, fetcher: Fetch = fetch): Promise<WellKnown> {
  const host = new URL(origin).hostname
  const response = await call(fetcher, `${origin}/.well-known/kothar`, { headers: { accept: 'application/json' } }, host)
  const body = response.ok ? ((await readJson(response)) as Partial<WellKnown> | undefined) : (void (await response.body?.cancel()), undefined)
  if (!body || typeof body !== 'object' || typeof body.protocol !== 'number' || typeof body.app !== 'string')
    throw new ComputerError('not-kothar', host)
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 64) : host
  const gap = protocolGap({ protocol: body.protocol, min: body.min })
  if (gap) throw new ComputerError(gap, name)
  return { app: body.app, protocol: body.protocol, name, pairing: typeof body.pairing === 'string' ? body.pairing : 'code' }
}

const CODE = /^[A-Za-z0-9-]{4,64}$/
const PAIR_ERRORS = { expired: 'code-expired', used: 'code-used', 'bad-code': 'bad-code' } as const

/** Pairs with the server at `address` using the code it printed. */
export async function pairOverHttps(input: { address: unknown; code: unknown; device: string }, fetcher: Fetch = fetch): Promise<Paired> {
  const origin = serverOrigin(input.address)
  const code = typeof input.code === 'string' ? input.code.replace(/\s+/g, '') : ''
  if (!CODE.test(code)) throw new ComputerError('bad-code')
  const { name } = await discover(origin, fetcher)
  const response = await call(
    fetcher,
    `${origin}/pair`,
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin },
      body: JSON.stringify({ code, device: input.device }),
    },
    name,
  )
  const body = (await readJson(response)) as { token?: unknown; deviceId?: unknown; error?: unknown } | undefined
  if (response.status === 200 && body && isToken(body.token) && isDeviceId(body.deviceId))
    return { origin, name, token: body.token, deviceId: body.deviceId }
  if (response.status === 429) throw new ComputerError('rate-limited', name)
  const kind = typeof body?.error === 'string' && Object.hasOwn(PAIR_ERRORS, body.error) ? PAIR_ERRORS[body.error as keyof typeof PAIR_ERRORS] : undefined
  if (response.status === 400 && kind) throw new ComputerError(kind, name)
  throw new ComputerError('pair-failed', name)
}

/** Whether a Kothar server answers at `origin` (an SSH tunnel's port); throws only for one on another protocol. */
export async function answers(origin: string, fetcher: Fetch = fetch): Promise<boolean> {
  try {
    await discover(origin, fetcher)
    return true
  } catch (error) {
    if (error instanceof ComputerError && (error.kind === 'server-newer' || error.kind === 'server-older')) throw error
    return false
  }
}
