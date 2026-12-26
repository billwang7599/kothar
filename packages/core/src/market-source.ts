// Where the Marketplace's entries, releases and their files come from: the prebuilt file at kothar.sh, the catalog and
// GitHub, and the last listing kept on disk for when none of them answers. What's made of them is marketplace.ts.
import { checkCatalog } from './catalog-check.ts'
import { checkMarketFile, entryKey, MARKET_FILE_FRESH_MS, MARKET_FILE_URL, type MarketFile, MAX_MARKET_FILE_BYTES } from './market-file.ts'
import { GITHUB_API, type Release, releaseOf, sha256 } from './market-release.ts'
import { openSavedListing } from './market-saved.ts'
import type { CatalogEntry } from './shared.ts'
import { messageOf } from './util.ts'

// The catalog is its own repo of pointers; each entry's files come from the author's repo. KOTHAR_MARKETPLACE_URL points
// it elsewhere (a fork, or a local server). Kothar's own catalog is normally read with every release already looked up,
// in one request to kothar.sh (market-file.ts); this one is read, and GitHub's API asked, when that can't be used.
export const MARKETPLACE_URL = 'https://raw.githubusercontent.com/billwang7599/kothar-marketplace/main/catalog.json'

const MAX_CATALOG_BYTES = 1024 * 1024
const MAX_RELEASE_BYTES = 1024 * 1024
const FETCH_TIMEOUT_MS = 15_000
// GitHub allows 60 API requests an hour without a token, so a repo's latest release is asked for at most this often.
const RELEASE_CACHE_MS = 10 * 60_000
// Shorter for the prebuilt file: GitHub is still there to ask when it doesn't come.
const FILE_TIMEOUT_MS = 6000
// An install takes the prebuilt file the Marketplace was just opened with, so it's the very release that was shown;
// after this long it reads it again.
const FILE_HELD_MS = 10 * 60_000

export type Fetch = (url: string, init?: { signal?: AbortSignal; headers?: Record<string, string> }) => Promise<Response>

// The catalog's entries and where each one's latest release comes from: the prebuilt file or GitHub.
export type Source = { entries: CatalogEntry[]; release: (entry: CatalogEntry) => Promise<Found> }
// old: it's from an old file or the saved listing, standing in while nothing answers.
export type Found = Release & { old?: { asOf: number; retryAt: number } }

export type MarketSourceOptions = {
  garage: string
  url: string
  fetch: Fetch
  // A GitHub token, to lift the limit of 60 API requests an hour.
  token?: string
  now: () => number
}

export function openMarketSource({ garage, url, fetch, token, now }: MarketSourceOptions) {
  // Each repo's latest release, or the request for it in flight, so entries sharing a repo ask GitHub once.
  const releases = new Map<string, { at: number; release: Promise<Release> }>()
  // Bytes of release assets by download URL. An author can replace a tag's assets, so ones with a sha256 are checked
  // against it each time they're used.
  const assets = new Map<string, Buffer>()
  // The prebuilt file as last read, and when. Only for Kothar's own catalog: another one is never swapped for it.
  const fileUrl = url === MARKETPLACE_URL ? MARKET_FILE_URL : undefined
  let held: { file: MarketFile; readAt: number } | undefined
  // The last good listing, on disk, for when neither kothar.sh nor GitHub answers.
  const saved = openSavedListing(garage, url, now)

  async function download(from: string, max: number, what: string, headers?: Record<string, string>, timeout = FETCH_TIMEOUT_MS) {
    let response: Response
    try {
      response = await fetch(from, { signal: AbortSignal.timeout(timeout), ...(headers && { headers }) })
    } catch (error) {
      const reason = error instanceof Error && error.name === 'TimeoutError' ? 'it took too long' : messageOf(error)
      throw new NoAnswer(`Couldn't reach ${what}: ${reason}`)
    }
    if (from.startsWith(GITHUB_API) && rateLimited(response)) throw new LimitUsedUp(response, now())
    if (!response.ok) throw new HttpError(response.status, `${what} answered ${response.status}`)
    const length = Number(response.headers.get('content-length'))
    if (length > max) throw new TooBig(`${what} is over ${max} bytes`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > max) throw new TooBig(`${what} is over ${max} bytes`)
    return bytes
  }

  function githubHeaders(accept: string): Record<string, string> {
    return {
      accept,
      'x-github-api-version': '2022-11-28',
      ...(token && { authorization: `Bearer ${token}` }),
    }
  }

  async function catalog(): Promise<CatalogEntry[]> {
    const bytes = await download(url, MAX_CATALOG_BYTES, 'the marketplace')
    try {
      return checkCatalog(JSON.parse(bytes.toString('utf8')))
    } catch (error) {
      throw new Error(`The marketplace catalog is broken: ${messageOf(error)}`)
    }
  }

  // The prebuilt file, or undefined when there's none to read or it fails its check. again: read it afresh, rather than
  // use the one read moments ago.
  async function marketFile(again: boolean): Promise<MarketFile | undefined> {
    if (!fileUrl) return undefined
    if (held && !again && now() - held.readAt < FILE_HELD_MS) return held.file
    held = undefined
    try {
      const bytes = await download(fileUrl, MAX_MARKET_FILE_BYTES, 'the marketplace', undefined, FILE_TIMEOUT_MS)
      const file = checkMarketFile(JSON.parse(bytes.toString('utf8')))
      held = { file, readAt: now() }
      return file
    } catch (error) {
      if (!(error instanceof NoAnswer)) console.error(`Couldn't use ${fileUrl}, so asking GitHub instead: ${messageOf(error)}`)
      return undefined
    }
  }

  // The prebuilt file while it's fresh; otherwise the catalog and GitHub, where an old file or the saved listing,
  // whichever is newer, stands in for whatever doesn't answer (its hourly limit, say).
  async function source(again: boolean): Promise<Source> {
    const file = await marketFile(again)
    const none = (from: MarketFile, entry: CatalogEntry) =>
      new Error(from.problems.get(entryKey(entry)) ?? `${entry.repo}'s latest release hasn't been read yet`)
    // Either way round, for a clock that's a little off.
    if (file && Math.abs(now() - file.at) <= MARKET_FILE_FRESH_MS) {
      const release = async (entry: CatalogEntry) => {
        const found = file.releases.get(entryKey(entry))
        if (!found) throw none(file, entry)
        return found
      }
      return { entries: file.entries, release }
    }
    const olds = [file, saved.read()].filter((old) => old !== undefined)
    const standIn = (entry: CatalogEntry, { retryAt }: NoAnswer): Found | undefined => {
      const releases = olds.flatMap((old) => {
        const same = old.entries.some((e) => entryKey(e) === entryKey(entry) && e.repo === entry.repo)
        return (same && old.releases.get(entryKey(entry))) || []
      })
      const [newest] = releases.sort((a, b) => b.readAt! - a.readAt!)
      return newest && { ...newest, old: { asOf: newest.readAt!, retryAt } }
    }
    let entries: CatalogEntry[]
    try {
      entries = await catalog()
    } catch (error) {
      const [newest] = olds.sort((a, b) => b.at - a.at)
      if (!newest || !(error instanceof NoAnswer)) throw error
      const release = async (entry: CatalogEntry) => {
        const old = standIn(entry, error)
        if (!old) throw none(newest, entry)
        return old
      }
      return { entries: newest.entries, release }
    }
    const release = async (entry: CatalogEntry) => {
      try {
        return await latestRelease(entry.repo)
      } catch (error) {
        const old = error instanceof NoAnswer && standIn(entry, error)
        if (old) return old
        throw error
      }
    }
    return { entries, release }
  }

  function latestRelease(repo: string): Promise<Release> {
    const cached = releases.get(repo)
    if (cached && now() - cached.at < RELEASE_CACHE_MS) return cached.release
    const release = (async () => {
      let bytes: Buffer
      try {
        const from = `${GITHUB_API}/repos/${repo}/releases/latest`
        bytes = await download(from, MAX_RELEASE_BYTES, 'GitHub', githubHeaders('application/vnd.github+json'))
      } catch (error) {
        if (error instanceof HttpError && error.status === 404) throw new Error(`${repo} has no published release`)
        throw error
      }
      return { ...releaseOf(JSON.parse(bytes.toString('utf8')), repo), readAt: now() }
    })()
    releases.set(repo, { at: now(), release })
    // A failure isn't kept, so Try again asks again.
    release.catch(() => releases.get(repo)?.release === release && releases.delete(repo))
    return release
  }

  // GitHub's download link first, which uses up none of the hourly limit; its API if that link fails. A file that isn't
  // the one its sha256 names is refused, never fetched another way: its author replaced it, or someone else did.
  async function assetBytes(release: Release, repo: string, name: string, max: number) {
    const asset = release.assets.find((a) => a.name === name)
    if (!asset) throw new Error(`${repo}'s latest release (${release.tag}) has no ${name}`)
    if (asset.size > max) throw new Error(`${name} in ${repo} is over ${max} bytes`)
    if (asset.bytes) return asset.bytes
    const matches = (found: Buffer) => !asset.sha256 || sha256(found) === asset.sha256
    const known = assets.get(asset.download)
    if (known && matches(known)) return known
    let bytes: Buffer
    try {
      bytes = await download(asset.download, max, `${name} in ${repo}`)
    } catch (error) {
      if (error instanceof TooBig) throw error
      bytes = await download(asset.api, max, `${name} in ${repo}`, githubHeaders('application/octet-stream'))
    }
    if (!matches(bytes)) {
      // Look it all up afresh next time: by then the new files may have been checked.
      held = undefined
      releases.delete(repo)
      throw new Error(`The files in ${repo} aren't the ones the Marketplace checked, so Kothar won't use them. Try again later.`)
    }
    assets.set(asset.download, bytes)
    return bytes
  }

  // Saves what was just read, for when nothing answers; an older one standing in is there already.
  const keep = (entries: CatalogEntry[], found: Map<string, Found>, whole = false) => {
    const fresh = new Map([...found].filter(([, release]) => !release.old))
    if (fresh.size) saved.keep(entries, fresh, (asset) => asset.bytes ?? assets.get(asset.download), whole)
  }

  return {
    catalog,
    source,
    assetBytes,
    keep,
    saved,
  }
}

// GitHub or kothar.sh didn't say: no connection, too slow, an error, or the hourly limit. Another source may still know.
export class NoAnswer extends Error {
  // When asking again may help, in ms; 0 for any time.
  readonly retryAt: number = 0
}

class HttpError extends NoAnswer {
  readonly status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

// More bytes than Kothar takes for it: asking another way would only bring the same.
class TooBig extends Error {}

const rateLimited = (response: Response) =>
  (response.status === 403 || response.status === 429) && response.headers.get('x-ratelimit-remaining') === '0'

// GitHub's hourly limit. Its reset time (sent in seconds) goes along as a number, up to the next whole minute, never in
// the words: they'd outlive it. It's a guess, not a promise: GitHub seems to keep more than one count for an address, so
// Kothar never holds back a look-up the user asks for until then.
class LimitUsedUp extends NoAnswer {
  override readonly retryAt: number
  constructor(response: Pick<Response, 'headers'>, now: number) {
    super("GitHub's hourly limit on Marketplace look-ups is used up. Try again later.")
    const reset = Number(response.headers.get('x-ratelimit-reset')) * 1000
    this.retryAt = reset > now ? Math.ceil(reset / 60_000) * 60_000 : 0
  }
}
