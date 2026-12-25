// kothar.sh/download: redirects to the newest release's DMG. Everything else on the site is static files; only
// /download runs code (`assets.run_worker_first` in wrangler.jsonc), through worker/index.ts.
//
// Each release holds one DMG, Kothar-<version>-arm64.dmg. Its name changes every release, so GitHub's
// /releases/latest/download/<name> can't point at it. Instead this reads the version from where GitHub's
// /releases/latest page redirects, and checks that the release has its DMG. It doesn't use GitHub's API: without a
// token that allows 60 requests an hour per IP address, and Workers share theirs. Nothing about the visitor is sent.
//
// Cloudflare keeps the answer for five minutes, and as the last good one for 30 days. If a lookup fails, the visitor
// gets the last good DMG, or with none, the newest release's page, which lists it.

export const REPO = 'billwang7599/kothar'
const RELEASES = `https://github.com/${REPO}/releases`
export const LATEST = `${RELEASES}/latest`
const FRESH_SECONDS = 5 * 60
const LAST_GOOD_SECONDS = 30 * 24 * 60 * 60
const LOOKUP_TIMEOUT_MS = 3000

/** The DMG's URL, from where /releases/latest redirects; undefined unless that's a version of this repo. */
export function dmgUrl(location: string | null): string | undefined {
  const tag = `${RELEASES}/tag/v`
  if (!location?.startsWith(tag)) return undefined
  const version = location.slice(tag.length)
  if (!/^\d+\.\d+\.\d+$/.test(version)) return undefined
  return `${RELEASES}/download/v${version}/Kothar-${version}-arm64.dmg`
}

/** The newest release's DMG, or undefined if GitHub doesn't say or the release has none. */
async function lookup(fetcher: typeof fetch): Promise<string | undefined> {
  const head = (url: string) =>
    fetcher(url, {
      method: 'HEAD',
      redirect: 'manual',
      headers: { 'user-agent': 'kothar-site' },
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
    })
  try {
    const url = dmgUrl((await head(LATEST)).headers.get('location'))
    // GitHub answers with a redirect to the file, or a 404 if the release has no such file.
    return url && (await head(url)).status < 400 ? url : undefined
  } catch {
    return undefined
  }
}

const redirect = (location: string, cacheControl: string) =>
  new Response(null, { status: 302, headers: { location, 'cache-control': cacheControl } })

export interface Deps {
  fetch: typeof fetch
  /** The Cache API's cache, or undefined where there's none (tests, local dev). */
  cache?: Pick<Cache, 'match' | 'put'>
}

/** Answers GET and HEAD /download with a 302 to the newest DMG, or to the releases page if there's none to give. */
export async function handle(request: Request, { fetch, cache }: Deps): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } })
  }
  // The same two cache entries for every visitor: the keys never hold the visitor's headers or query.
  const fresh = new URL('/download', request.url).toString()
  const lastGood = new URL('/download/last-good', request.url).toString()
  const read = async (key: string) =>
    (await cache?.match(new Request(key)).catch(() => undefined))?.headers.get('location') ?? undefined
  const write = (key: string, url: string, seconds: number) =>
    cache?.put(new Request(key), redirect(url, `public, max-age=${seconds}`)).catch(() => undefined)

  let url = await read(fresh)
  if (!url) {
    url = await lookup(fetch)
    if (url) await Promise.all([write(fresh, url, FRESH_SECONDS), write(lastGood, url, LAST_GOOD_SECONDS)])
    else url = await read(lastGood)
  }
  // Never kept by the browser: Cloudflare raises a short max-age to four hours, which would hide a new release.
  return redirect(url ?? LATEST, 'no-store')
}
