// A fake GitHub and marketplace catalog for tests: no network. Serves the catalog at CATALOG_URL, each repo's latest
// release from the API, and its assets from both the download link and the API. options.file is what kothar.sh answers for
// the prebuilt Marketplace file (marketFileOf makes one); without it, a 404.
import { vi } from 'vitest'
import { describedBy, MARKET_FILE_URL } from './market-file.ts'
import { GITHUB_API, sha256 } from './market-release.ts'
import { MARKETPLACE_URL, type Fetch } from './market-source.ts'
import type { CatalogEntry } from './shared.ts'

export const CATALOG_URL = 'https://example.test/catalog.json'

// notes: the release's notes (GitHub's body). digests: GitHub says each file's sha256, as it does for newer uploads.
export type FakeRepo =
  | { tag: string; files: Record<string, string | Uint8Array<ArrayBuffer>>; notes?: string; digests?: boolean }
  | undefined

/** The prebuilt file kothar-marketplace's job would write for these repos at that time. */
export function marketFileOf(catalog: CatalogEntry[], repos: Record<string, FakeRepo>, at: number) {
  const entries = catalog.map((entry) => {
    if (entry.kind === 'skill' || entry.server) return { entry }
    const repo = repos[entry.repo]
    const { name } = describedBy(entry)
    if (repo?.files[name] === undefined) return { entry, problem: `${entry.repo} has no published release` }
    const assets = [name, ...(entry.kind === 'extension' ? ['main.mjs'] : [])].map((file) => {
      const bytes = Buffer.from(repo.files[file]!)
      return { name: file, size: bytes.length, sha256: sha256(bytes), id: Object.keys(repo.files).indexOf(file) }
    })
    return { entry, release: { tag: repo.tag, text: String(repo.files[name]), assets, ...(repo.notes !== undefined && { notes: repo.notes }) } }
  })
  return { version: 1, generatedAt: new Date(at).toISOString(), entries }
}

export function fakeGitHub(
  catalog: CatalogEntry[] | string,
  repos: Record<string, FakeRepo>,
  options: { downloadsFail?: boolean; rateLimited?: boolean; file?: unknown } = {},
) {
  const calls: string[] = []
  const fetch: Fetch = async (url, init) => {
    calls.push(url)
    if (url === MARKET_FILE_URL && options.file !== undefined) {
      return new Response(typeof options.file === 'string' ? options.file : JSON.stringify(options.file))
    }
    if (url === CATALOG_URL || url === MARKETPLACE_URL) {
      return new Response(typeof catalog === 'string' ? catalog : JSON.stringify({ version: 2, entries: catalog }))
    }
    if (url.startsWith(GITHUB_API) && options.rateLimited) {
      const headers = { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1800000000' }
      return new Response('{"message":"API rate limit exceeded"}', { status: 403, headers })
    }
    const latest = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/latest$/.exec(url)
    if (latest) {
      const repo = repos[latest[1]!]
      if (repo === undefined) return new Response('{"message":"Not Found"}', { status: 404 })
      const { tag } = repo
      const assets = Object.entries(repo.files).map(([name, body], i) => ({
        name,
        size: typeof body === 'string' ? Buffer.byteLength(body) : body.length,
        browser_download_url: `https://github.com/${latest[1]}/releases/download/${tag}/${name}`,
        url: `${GITHUB_API}/repos/${latest[1]}/releases/assets/${i}`,
        ...(repo.digests && { digest: `sha256:${sha256(Buffer.from(body))}` }),
      }))
      return new Response(JSON.stringify({ tag_name: tag, assets, ...(repo.notes !== undefined && { body: repo.notes }) }))
    }
    const download = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/releases\/download\/([^/]+)\/([^/]+)$/.exec(url)
    if (download) {
      if (options.downloadsFail) return new Response('Gateway Timeout', { status: 504 })
      const repo = repos[download[1]!]
      const body = repo && repo.tag === download[2] ? repo.files[download[3]!] : undefined
      return body === undefined ? new Response('missing', { status: 404 }) : new Response(body)
    }
    const asset = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/releases\/assets\/(\d+)$/.exec(url)
    if (asset && init?.headers?.accept === 'application/octet-stream') {
      const body = Object.values(repos[asset[1]!]?.files ?? {})[Number(asset[2])]
      return body === undefined ? new Response('missing', { status: 404 }) : new Response(body)
    }
    return new Response('missing', { status: 404 })
  }
  return { fetch: vi.fn(fetch), calls }
}
