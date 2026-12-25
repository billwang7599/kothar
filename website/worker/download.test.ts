import { describe, expect, it, vi } from 'vitest'
import { dmgUrl, handle } from './download.ts'

const RELEASES = 'https://github.com/billwang7599/kothar/releases'
const LATEST = `${RELEASES}/latest`
const tag = (version: string) => `${RELEASES}/tag/v${version}`
const dmg = (version: string) => `${RELEASES}/download/v${version}/Kothar-${version}-arm64.dmg`

/** A stand-in for github.com: /releases/latest redirects to `latest`, and only the DMGs in `files` exist. */
function github(latest: string, files: string[]) {
  return vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
    const url = new Request(input).url
    if (url === LATEST) return new Response(null, { status: 302, headers: { location: latest } })
    return new Response(null, { status: files.includes(url) ? 302 : 404 })
  })
}

const down = vi.fn(async () => { throw new TypeError('fetch failed') })

/** A stand-in for the Cache API: a Map keyed by URL. `expireFresh` drops the five-minute answer, as time would. */
function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    expireFresh: () => store.delete('https://kothar.sh/download'),
    match: async (req: RequestInfo | URL) => store.get(new Request(req).url)?.clone(),
    put: async (req: RequestInfo | URL, res: Response) => void store.set(new Request(req).url, res),
  }
}

const get = (path = '/download', init?: RequestInit) => new Request(`https://kothar.sh${path}`, init)

describe('dmgUrl', () => {
  it('builds the DMG’s URL from a release’s address', () => {
    expect(dmgUrl(tag('0.6.0'))).toBe(dmg('0.6.0'))
    expect(dmgUrl(tag('1.12.30'))).toBe(dmg('1.12.30'))
  })

  it.each([
    null,
    '',
    RELEASES,
    '/billwang7599/kothar/releases/tag/v0.6.0',
    'https://github.com/login?return_to=/billwang7599/kothar/releases/tag/v0.6.0',
    'https://evil.example/billwang7599/kothar/releases/tag/v0.6.0',
    'https://github.com.evil.example/billwang7599/kothar/releases/tag/v0.6.0',
    'https://github.com/someone/else/releases/tag/v0.6.0',
    'http://github.com/billwang7599/kothar/releases/tag/v0.6.0',
    tag(''),
    tag('0.6'),
    tag('0.7.0-beta.1'),
    tag('0.6.0/../../../../../someone/else'),
    tag('0.6.0?x=1'),
    tag('0.6.0#x'),
    tag('0.6.0%2f..'),
    tag('0.6.0\n'),
  ])('refuses %j', (location) => {
    expect(dmgUrl(location)).toBeUndefined()
  })
})

describe('handle', () => {
  it('redirects to the newest DMG without GitHub’s API, a token or anything about the visitor', async () => {
    const fetch = github(tag('0.6.0'), [dmg('0.6.0')])
    const res = await handle(get('/download?ref=a', { headers: { 'user-agent': 'Visitor', cookie: 'a=b' } }), { fetch })
    expect(res.status).toBe(302)
    expect(res.headers.get('location')).toBe(dmg('0.6.0'))
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([LATEST, dmg('0.6.0')])
    for (const [, init] of fetch.mock.calls) {
      expect(init).toMatchObject({ method: 'HEAD', redirect: 'manual', signal: expect.any(AbortSignal) })
      expect([...new Headers(init?.headers)]).toEqual([['user-agent', 'kothar-site']])
    }
  })

  it('looks once for every visitor, whatever the query, and never lets the browser keep the answer', async () => {
    const fetch = github(tag('0.6.0'), [dmg('0.6.0')])
    const cache = memoryCache()
    const first = await handle(get('/download?ref=a'), { fetch, cache })
    const asked = fetch.mock.calls.length
    const second = await handle(get('/download?ref=b'), { fetch, cache })
    expect(fetch).toHaveBeenCalledTimes(asked)
    expect(second.headers.get('location')).toBe(dmg('0.6.0'))
    expect(first.headers.get('cache-control')).toBe('no-store')
    expect(second.headers.get('cache-control')).toBe('no-store')
    expect([...cache.store].map(([key, res]) => [key, res.headers.get('cache-control')])).toEqual([
      ['https://kothar.sh/download', 'public, max-age=300'],
      ['https://kothar.sh/download/last-good', 'public, max-age=2592000'],
    ])
  })

  it('moves to a new release once the five-minute answer expires', async () => {
    const cache = memoryCache()
    await handle(get(), { fetch: github(tag('0.6.0'), [dmg('0.6.0')]), cache })
    const fetch = github(tag('0.7.0'), [dmg('0.6.0'), dmg('0.7.0')])
    expect((await handle(get(), { fetch, cache })).headers.get('location')).toBe(dmg('0.6.0'))
    cache.expireFresh()
    expect((await handle(get(), { fetch, cache })).headers.get('location')).toBe(dmg('0.7.0'))
    cache.expireFresh()
    expect((await handle(get(), { fetch: down, cache })).headers.get('location')).toBe(dmg('0.7.0'))
  })

  describe.each<[string, typeof fetch]>([
    ['GitHub errors', async () => new Response('slow down', { status: 429 })],
    ['the network fails', down],
    ['the release has no DMG', github(tag('0.7.0'), [])],
    ['GitHub redirects somewhere odd', github('https://evil.example/releases/tag/v0.7.0', [])],
  ])('when %s', (_, fetch) => {
    it('gives the last good DMG, and looks again next time', async () => {
      const cache = memoryCache()
      await handle(get(), { fetch: github(tag('0.6.0'), [dmg('0.6.0')]), cache })
      cache.expireFresh()
      const res = await handle(get(), { fetch, cache })
      expect(res.headers.get('location')).toBe(dmg('0.6.0'))
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect([...cache.store.keys()]).toEqual(['https://kothar.sh/download/last-good'])
    })

    it('gives the releases page if there’s no last good DMG, and keeps nothing', async () => {
      const cache = memoryCache()
      const res = await handle(get(), { fetch, cache })
      expect(res.status).toBe(302)
      expect(res.headers.get('location')).toBe(LATEST)
      expect(res.headers.get('cache-control')).toBe('no-store')
      expect(cache.store.size).toBe(0)
    })
  })

  it('still answers when the cache throws', async () => {
    const cache = { match: async () => { throw new Error('down') }, put: async () => { throw new Error('down') } }
    const res = await handle(get(), { fetch: github(tag('0.6.0'), [dmg('0.6.0')]), cache })
    expect(res.headers.get('location')).toBe(dmg('0.6.0'))
  })

  it('answers HEAD and refuses other methods', async () => {
    const fetch = github(tag('0.6.0'), [dmg('0.6.0')])
    expect((await handle(get('/download', { method: 'HEAD' }), { fetch })).status).toBe(302)
    const asked = fetch.mock.calls.length
    const post = await handle(get('/download', { method: 'POST' }), { fetch })
    expect(post.status).toBe(405)
    expect(fetch).toHaveBeenCalledTimes(asked)
  })
})
