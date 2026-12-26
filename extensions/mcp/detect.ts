// What a remote server the user added wants before it answers: nothing, a browser sign-in (the MCP authorization spec:
// a 401 pointing at protected-resource metadata, or the well-known metadata addresses), or a token. Asked once, with
// no credentials, right after the server is added (and again if Test connection gets a 401).
import { maskedText } from './masking.ts'

export type Detected =
  | { kind: 'none' }
  | { kind: 'oauth' }
  | { kind: 'token' }
  | { kind: 'unreachable'; reason: string }

const INITIALIZE = { jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'kothar', version: '1.0.0' } } }

const messageOf = (error: unknown): string => {
  const cause = (error as { cause?: { code?: string; message?: string } })?.cause
  if (cause?.code === 'ENOTFOUND') return 'No server has that name (check the address)'
  if (cause?.code === 'ECONNREFUSED') return 'Nothing is listening at that address'
  if ((error as Error)?.name === 'TimeoutError') return 'It didn’t answer within 15 seconds'
  return cause?.message ?? (error instanceof Error ? error.message : String(error))
}

// Whether an address serves OAuth metadata: the spec's well-known places, for the server's path and its root.
async function hasMetadata(url: URL, doFetch: typeof fetch) {
  const path = url.pathname.replace(/\/$/, '')
  const places = [
    `/.well-known/oauth-protected-resource${path}`,
    '/.well-known/oauth-protected-resource',
    '/.well-known/oauth-authorization-server',
  ]
  for (const place of [...new Set(places)]) {
    try {
      const response = await doFetch(new URL(place, url.origin), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) })
      if (!response.ok) {
        await response.body?.cancel().catch(() => {})
        continue
      }
      const body: unknown = await response.json().catch(() => undefined)
      if (body && typeof body === 'object' && ('authorization_servers' in body || 'authorization_endpoint' in body)) return true
    } catch {
      // Try the next place.
    }
  }
  return false
}

export async function detectAuth(address: string, transport: 'http' | 'sse', doFetch: typeof fetch = fetch, headers: Record<string, string> = {}): Promise<Detected> {
  const url = new URL(address)
  let response: Response
  try {
    response =
      transport === 'sse'
        ? await doFetch(url, { headers: { ...headers, accept: 'text/event-stream' }, signal: AbortSignal.timeout(15_000) })
        : await doFetch(url, {
            method: 'POST',
            headers: { ...headers, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify(INITIALIZE),
            signal: AbortSignal.timeout(15_000),
          })
  } catch (error) {
    return { kind: 'unreachable', reason: maskedText(messageOf(error)) }
  }
  await response.body?.cancel().catch(() => {})
  if (response.status === 401 || response.status === 403) {
    const challenge = response.headers.get('www-authenticate') ?? ''
    if (/resource_metadata\s*=/i.test(challenge) || (await hasMetadata(url, doFetch))) return { kind: 'oauth' }
    return { kind: 'token' }
  }
  // Answering at all, even "use another method", means it's there and wants nothing.
  if (response.ok || [400, 405, 406].includes(response.status)) return { kind: 'none' }
  return { kind: 'unreachable', reason: response.status === 404 ? 'Nothing answers at that address (HTTP 404)' : `It answered HTTP ${response.status}` }
}
