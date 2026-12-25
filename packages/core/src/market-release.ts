// A repo's latest release as the Marketplace uses it, from GitHub's API or the prebuilt file (market-file.ts).
import { createHash } from 'node:crypto'

export const GITHUB_API = 'https://api.github.com'
export const MANIFEST = 'manifest.json'
export const EXTENSION_MAIN = 'main.mjs'

// How much of a release's notes the listing carries: enough for a tooltip; the rest is on GitHub.
const MAX_NOTES_CHARS = 600

// sha256: what the file must be. GitHub gives it for everything uploaded since mid-2025; the prebuilt file always does.
// bytes: the file itself, when the prebuilt file carries it (already checked against sha256).
export type Asset = { name: string; size: number; download: string; api: string; sha256?: string; bytes?: Buffer }
// readAt: when it was looked up, in ms.
export type Release = { tag: string; assets: Asset[]; notes?: string; readAt?: number }

export const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export function trimNotes(value: unknown): { notes?: string } {
  const body = typeof value === 'string' ? value.trim() : ''
  const notes = body.length > MAX_NOTES_CHARS ? `${body.slice(0, MAX_NOTES_CHARS - 1).trimEnd()}…` : body
  return notes ? { notes } : {}
}

// Only what Kothar uses of GitHub's answer, and only links that stay on GitHub.
export function releaseOf(value: unknown, repo: string): Release {
  const release = value as { tag_name?: unknown; assets?: unknown; body?: unknown }
  if (typeof release?.tag_name !== 'string' || !Array.isArray(release.assets)) {
    throw new Error(`GitHub's answer about ${repo}'s latest release isn't one Kothar can read`)
  }
  const assets = release.assets.flatMap((raw): Asset[] => {
    const a = raw as { name?: unknown; size?: unknown; browser_download_url?: unknown; url?: unknown; digest?: unknown }
    const { name, size, browser_download_url: download, url: api } = a
    if (typeof name !== 'string' || typeof size !== 'number') return []
    if (typeof download !== 'string' || !download.startsWith(`https://github.com/${repo}/releases/download/`)) return []
    if (typeof api !== 'string' || !api.startsWith(`${GITHUB_API}/repos/${repo}/releases/assets/`)) return []
    const hash = typeof a.digest === 'string' ? /^sha256:([0-9a-f]{64})$/.exec(a.digest)?.[1] : undefined
    return [{ name, size, download, api, ...(hash && { sha256: hash }) }]
  })
  return { tag: release.tag_name, assets, ...trimNotes(release.body) }
}
