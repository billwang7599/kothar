// kothar.sh/download: redirects to the newest release's DMG. Everything else on the site is static files; only
// /download runs code (`assets.run_worker_first` in wrangler.jsonc), through worker/index.ts.
//
// Each release holds one DMG, Kothar-<version>-arm64.dmg. Its name changes every release, so GitHub's
// /releases/latest/download/<name> can't point at it; this asks GitHub's public API which release is newest instead.
// No token and nothing about the visitor is sent. The answer is cached for five minutes, and if anything fails the
// visitor lands on the newest release's page, which lists the DMG.

export const REPO = 'billwang7599/kothar'
export const LATEST_API = `https://api.github.com/repos/${REPO}/releases/latest`
export const FALLBACK = `https://github.com/${REPO}/releases/latest`
export const DMG = /^Kothar-.+-arm64\.dmg$/
const CACHE_SECONDS = 300

type Asset = { name?: unknown; browser_download_url?: unknown }

/** The newest release's DMG URL, from GitHub's latest-release JSON; undefined when there isn't one. */
export function dmgUrl(release: unknown): string | undefined {
  const assets = (release as { assets?: unknown } | null)?.assets
  if (!Array.isArray(assets)) return undefined
  const dmg = (assets as Asset[]).find((a) => typeof a?.name === 'string' && DMG.test(a.name))
  const url = dmg?.browser_download_url
  return typeof url === 'string' && url.startsWith(`https://github.com/${REPO}/releases/download/`) ? url : undefined
}

async function lookup(fetcher: typeof fetch): Promise<string | undefined> {
  try {
    const res = await fetcher(LATEST_API, {
      headers: { accept: 'application/vnd.github+json', 'user-agent': 'kothar-site' },
    })
    if (!res.ok) return undefined
    return dmgUrl(await res.json())
  } catch {
    return undefined
  }
}

const redirect = (location: string, cacheSeconds: number) =>
  new Response(null, {
    status: 302,
    headers: { location, 'cache-control': cacheSeconds > 0 ? `public, max-age=${cacheSeconds}` : 'no-store' },
  })

export interface Deps {
  fetch: typeof fetch
  /** The Cache API's cache, or undefined where there's none (tests, local dev). */
  cache?: Pick<Cache, 'match' | 'put'>
}

/** Answers GET and HEAD /download with a 302 to the newest DMG, or to the releases page if GitHub doesn't say. */
export async function handle(request: Request, deps: Deps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  // One cache entry for every visitor: the key is the path alone, never the visitor's headers or query.
  const key = new Request(new URL('/download', request.url).toString())
  const cached = await deps.cache?.match(key).catch(() => undefined)
  if (cached) return cached
  const url = await lookup(deps.fetch)
  if (!url) return redirect(FALLBACK, 0)
  const response = redirect(url, CACHE_SECONDS)
  await deps.cache?.put(key, response.clone()).catch(() => undefined)
  return response
}
