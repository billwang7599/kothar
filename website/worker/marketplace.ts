// kothar.sh/marketplace.json: the Marketplace's catalog with every release already looked up, for the Kothar app. A
// scheduled job in kothar-marketplace writes it to that repo's marketplace-file branch; this hands it on. It reads the
// branch's plain file, never GitHub's API, so visitors use up no hourly limit, and nothing about them is sent.
//
// Cloudflare keeps it for five minutes, and as the last good one for 30 days. While the branch can't be read, or holds
// something else, the app gets the last good one, and judges its age itself. With none it gets a 503 and asks GitHub.

export const SOURCE = 'https://raw.githubusercontent.com/billwang7599/kothar-marketplace/marketplace-file/marketplace.json'
const FRESH_SECONDS = 5 * 60
const LAST_GOOD_SECONDS = 30 * 24 * 60 * 60
// Under the app's own six seconds, so it still gets the last good one.
const SOURCE_TIMEOUT_MS = 4000
const MAX_CHARS = 8 * 1024 * 1024

/** Whether it's a Marketplace file at all. The app checks everything in it. */
export function isMarketFile(body: string): boolean {
  if (body.length > MAX_CHARS) return false
  try {
    const file = JSON.parse(body) as { version?: unknown; generatedAt?: unknown; entries?: unknown } | null
    return typeof file?.version === 'number' && typeof file.generatedAt === 'string' && Array.isArray(file.entries)
  } catch {
    return false
  }
}

async function read(fetcher: typeof fetch): Promise<string | undefined> {
  try {
    const response = await fetcher(SOURCE, { headers: { 'user-agent': 'kothar-site' }, signal: AbortSignal.timeout(SOURCE_TIMEOUT_MS) })
    const body = response.ok ? await response.text() : ''
    return isMarketFile(body) ? body : undefined
  } catch {
    return undefined
  }
}

const json = (body: string, cacheControl: string) =>
  new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': cacheControl, 'x-content-type-options': 'nosniff' } })

export interface Deps {
  fetch: typeof fetch
  /** The Cache API's cache, or undefined where there's none (tests, local dev). */
  cache?: Pick<Cache, 'match' | 'put'>
}

/** Answers GET and HEAD /marketplace.json. (The runtime drops the body for a HEAD.) */
export async function handleMarketplace(request: Request, { fetch, cache }: Deps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  // The same two cache entries for every visitor: the keys never hold the visitor's headers or query.
  const fresh = new URL('/marketplace.json', request.url).toString()
  const lastGood = new URL('/marketplace.json/last-good', request.url).toString()
  const cached = async (key: string) => {
    try {
      return await (await cache?.match(new Request(key)))?.text()
    } catch {
      return undefined
    }
  }
  const write = async (key: string, body: string, seconds: number) => {
    try {
      await cache?.put(new Request(key), json(body, `public, max-age=${seconds}`))
    } catch {
      // The next visitor reads it again.
    }
  }

  const known = await cached(fresh)
  if (known) return json(known, `public, max-age=${FRESH_SECONDS}`)
  const body = await read(fetch)
  if (body) {
    await Promise.all([write(fresh, body, FRESH_SECONDS), write(lastGood, body, LAST_GOOD_SECONDS)])
    return json(body, `public, max-age=${FRESH_SECONDS}`)
  }
  const old = await cached(lastGood)
  if (old) return json(old, 'no-store')
  return new Response('{"error":"The Marketplace file can\'t be read right now"}', {
    status: 503,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}
