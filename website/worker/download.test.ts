import { describe, expect, it, vi } from 'vitest'
import { FALLBACK, LATEST_API, dmgUrl, handle } from './download.ts'

const DMG_URL = 'https://github.com/billwang7599/kothar/releases/download/v0.3.0/Kothar-0.3.0-arm64.dmg'
const release = {
  tag_name: 'v0.3.0',
  assets: [
    { name: 'Kothar-0.3.0-arm64-mac.zip', browser_download_url: DMG_URL.replace('.dmg', '-mac.zip') },
    { name: 'latest-mac.yml', browser_download_url: 'https://github.com/billwang7599/kothar/releases/download/v0.3.0/latest-mac.yml' },
    { name: 'Kothar-0.3.0-arm64.dmg', browser_download_url: DMG_URL },
  ],
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

/** A stand-in for the Cache API: a Map keyed by URL. */
function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    match: async (req: RequestInfo | URL) => store.get(new Request(req).url)?.clone(),
    put: async (req: RequestInfo | URL, res: Response) => void store.set(new Request(req).url, res),
  }
}

const get = (path = '/download', init?: RequestInit) => new Request(`https://kothar.sh${path}`, init)

describe('dmgUrl', () => {
  it('picks the versioned DMG out of the assets', () => {
    expect(dmgUrl(release)).toBe(DMG_URL)
  })

  it('finds nothing in a release without a DMG, or in anything that isn’t a release', () => {
    expect(dmgUrl({ assets: release.assets.slice(0, 2) })).toBeUndefined()
    expect(dmgUrl({ assets: [{ name: 'Kothar-arm64.dmg.sha256', browser_download_url: DMG_URL }] })).toBeUndefined()
    expect(dmgUrl({ message: 'Not Found' })).toBeUndefined()
    expect(dmgUrl(null)).toBeUndefined()
  })

  it('only trusts download URLs from this repo’s releases', () => {
    expect(dmgUrl({ assets: [{ name: 'Kothar-0.3.0-arm64.dmg', browser_download_url: 'https://evil.example/x.dmg' }] }))
      .toBeUndefined()
  })
})

describe('handle', () => {
  it('redirects to the newest DMG, asking GitHub with a plain User-Agent and no token', async () => {
    const fetch = vi.fn(async () => json(release))
    const res = await handle(get(), { fetch })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(DMG_URL)
    expect(fetch).toHaveBeenCalledOnce()
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(LATEST_API)
    const headers = new Headers(init.headers)
    expect(headers.get('user-agent')).toBe('kothar-site')
    expect(headers.has('authorization')).toBe(false)
  })

  it('caches the answer for every visitor, whatever the query', async () => {
    const fetch = vi.fn(async () => json(release))
    const cache = memoryCache()
    await handle(get('/download?ref=a'), { fetch, cache })
    const second = await handle(get('/download?ref=b'), { fetch, cache })
    expect(fetch).toHaveBeenCalledOnce()
    expect(second.headers.get('location')).toBe(DMG_URL)
    expect([...cache.store.keys()]).toEqual(['https://kothar.sh/download'])
    expect(second.headers.get('cache-control')).toBe('public, max-age=300')
  })

  it.each([
    ['GitHub errors', async () => json({ message: 'rate limited' }, 403)],
    ['the network fails', async () => { throw new TypeError('fetch failed') }],
    ['the release has no DMG', async () => json({ assets: [] })],
    ['the body isn’t JSON', async () => new Response('<html>')],
  ])('falls back to the releases page, uncached, when %s', async (_, impl) => {
    const cache = memoryCache()
    const res = await handle(get(), { fetch: vi.fn(impl), cache })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(FALLBACK)
    expect(res.headers.get('cache-control')).toBe('no-store')
    expect(cache.store.size).toBe(0)
  })

  it('still answers when the cache throws', async () => {
    const cache = { match: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    const res = await handle(get(), { fetch: async () => json(release), cache })
    expect(res.headers.get('location')).toBe(DMG_URL)
  })

  it('answers HEAD and refuses other methods', async () => {
    const fetch = vi.fn(async () => json(release))
    expect((await handle(get('/download', { method: 'HEAD' }), { fetch })).status).toBe(302)
    const post = await handle(get('/download', { method: 'POST' }), { fetch })
    expect(post.status).toBe(405)
    expect(fetch).toHaveBeenCalledOnce()
  })
})
