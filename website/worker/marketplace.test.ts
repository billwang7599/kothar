import { describe, expect, it, vi } from 'vitest'
import { handleMarketplace, SOURCE } from './marketplace.ts'

const file = (generatedAt: string) => JSON.stringify({ version: 1, generatedAt, entries: [] })
const NEWER = file('2026-12-25T12:30:00.000Z')
const OLDER = file('2026-12-25T12:00:00.000Z')

/** A stand-in for the source branch, failing the test on a request to anywhere else (GitHub's API above all). */
const source = (answer: () => Response | Promise<Response>) =>
  vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    expect(new Request(input).url).toBe(SOURCE)
    return answer()
  })
const down = () => { throw new TypeError('fetch failed') }

/** A stand-in for the Cache API: a Map keyed by URL. `expireFresh` drops the five-minute answer, as time would. */
function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    expireFresh: () => store.delete('https://kothar.sh/marketplace.json'),
    match: async (req: RequestInfo | URL) => store.get(new Request(req).url)?.clone(),
    put: async (req: RequestInfo | URL, res: Response) => void store.set(new Request(req).url, res),
  }
}

const get = (query = '', init?: RequestInit) => new Request(`https://kothar.sh/marketplace.json${query}`, init)

describe('/marketplace.json', () => {
  it('hands on the file, sending nothing about the visitor', async () => {
    const fetch = source(() => new Response(NEWER))
    const res = await handleMarketplace(get('', { headers: { cookie: 'a=b', authorization: 'Bearer x' } }), { fetch })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(NEWER)
    expect(res.headers.get('content-type')).toContain('application/json')
    expect(res.headers.get('cache-control')).toBe('public, max-age=300')
    expect([...new Headers(fetch.mock.calls[0]![1]?.headers).keys()]).toEqual(['user-agent'])
  })

  it('reads the source once for everyone, whatever the query, until it expires', async () => {
    const cache = memoryCache()
    let body = OLDER
    const fetch = source(() => new Response(body))
    await handleMarketplace(get('?a'), { fetch, cache })
    body = NEWER
    expect(await (await handleMarketplace(get('?b'), { fetch, cache })).text()).toBe(OLDER)
    expect(fetch).toHaveBeenCalledOnce()
    cache.expireFresh()
    expect(await (await handleMarketplace(get(), { fetch, cache })).text()).toBe(NEWER)
  })

  it.each([
    ['is down', down],
    ['errors', () => new Response('Too many requests', { status: 429 })],
    ['is a page', () => new Response('<html>')],
    ['is another file', () => new Response('{"version":2,"entries":[]}')],
  ])('gives the last good file when the source %s, and a 503 with none', async (_, bad) => {
    const cache = memoryCache()
    await handleMarketplace(get(), { fetch: source(() => new Response(OLDER)), cache })
    cache.expireFresh()
    const res = await handleMarketplace(get(), { fetch: source(bad), cache })
    expect(res.status).toBe(200)
    expect(await res.text()).toBe(OLDER)
    // Nothing on the way may keep an old one.
    expect(res.headers.get('cache-control')).toBe('no-store')
    const none = await handleMarketplace(get(), { fetch: source(bad), cache: memoryCache() })
    expect(none.status).toBe(503)
    expect(none.headers.get('cache-control')).toBe('no-store')
  })

  it('still answers when the cache throws', async () => {
    const broken = { match: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    expect(await (await handleMarketplace(get(), { fetch: source(() => new Response(NEWER)), cache: broken })).text()).toBe(NEWER)
  })

  it('answers HEAD and refuses other methods', async () => {
    const fetch = source(() => new Response(NEWER))
    expect((await handleMarketplace(get('', { method: 'HEAD' }), { fetch })).status).toBe(200)
    expect((await handleMarketplace(get('', { method: 'POST' }), { fetch })).status).toBe(405)
    expect(fetch).toHaveBeenCalledOnce()
  })
})
