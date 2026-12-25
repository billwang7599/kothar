// The Marketplace's prebuilt file: every catalog entry with its latest release already looked up, so opening the
// Marketplace, installing and updating ask GitHub's API nothing (it allows 60 requests an hour without a token). A
// scheduled job in kothar-marketplace writes it (scripts/build-file.mjs) and kothar.sh serves it.
//
// {
//   "version": 1,
//   "generatedAt": "2026-12-25T03:07:00.000Z",
//   "entries": [
//     { "entry": { …as in catalog.json… },
//       "release": {
//         "tag": "v1.1.0", "notes": "…",
//         "text": "…the release's manifest.json, <id>.json or server.json, word for word…",
//         "assets": [{ "name": "main.mjs", "size": 160287, "sha256": "cbec…", "id": 938116639 }]
//       },
//       "problem": "why its latest release couldn't be read (with a release: the last good one, kept)" }
//   ]
// }
//
// It's read as untrusted. The entries pass the catalog's own check, the release's own file is carried whole and passes
// the check an installed one does, and links aren't in it: they're made here from the entry's repo, so none can lead
// elsewhere. Fields this Kothar doesn't know are ignored, so the job may add some without a new version.
import { checkCatalog, isRecord, MAX_MANIFEST_BYTES, MAX_THEME_BYTES, text } from './catalog-check.ts'
import { MAX_SERVER_FILE_BYTES, SERVER_FILE } from './server-file.ts'
import { type Asset, EXTENSION_MAIN, GITHUB_API, MANIFEST, type Release, sha256, trimNotes } from './market-release.ts'
import type { CatalogEntry } from './shared.ts'

export const MARKET_FILE_URL = 'https://kothar.sh/marketplace.json'
export const MARKET_FILE_VERSION = 1
export const MAX_MARKET_FILE_BYTES = 8 * 1024 * 1024
// The job runs every half hour, but GitHub starts scheduled jobs hours late when it's busy. Past a day it has stopped,
// and Kothar looks releases up on GitHub itself.
export const MARKET_FILE_FRESH_MS = 24 * 60 * 60_000

export type MarketFile = { at: number; entries: CatalogEntry[]; releases: Map<string, Release>; problems: Map<string, string> }

export const entryKey = ({ kind, id }: Pick<CatalogEntry, 'kind' | 'id'>) => `${kind} ${id}`

// The file whose text the release carries, by the entry's kind.
export const describedBy = ({ kind, id }: Pick<CatalogEntry, 'kind' | 'id'>) =>
  kind === 'theme'
    ? { name: `${id}.json`, max: MAX_THEME_BYTES }
    : kind === 'extension'
      ? { name: MANIFEST, max: MAX_MANIFEST_BYTES }
      : { name: SERVER_FILE, max: MAX_SERVER_FILE_BYTES }

// Throws, saying why, unless value is a Marketplace file. One wrong hash or field refuses the whole file: the job never
// writes one, so the rest can't be trusted either. What a manifest or theme says is checked later, entry by entry.
export function checkMarketFile(value: unknown): MarketFile {
  if (!isRecord(value) || value.version !== MARKET_FILE_VERSION) throw new Error('The Marketplace file is for another version of Kothar')
  const at = typeof value.generatedAt === 'string' ? Date.parse(value.generatedAt) : NaN
  if (Number.isNaN(at)) throw new Error("The Marketplace file doesn't say when it was made")
  if (!Array.isArray(value.entries)) throw new Error('The Marketplace file entries must be a list')
  const rows = value.entries.map((row, i) => {
    if (!isRecord(row)) throw new Error(`Marketplace file entry ${i + 1} must be an object`)
    return row
  })
  const entries = checkCatalog({ version: 2, entries: rows.map((row) => row.entry) })
  const releases = new Map<string, Release>()
  const problems = new Map<string, string>()
  for (const [i, entry] of entries.entries()) {
    const { release, problem, readAt } = rows[i]!
    if (release !== undefined) {
      // A saved listing (market-saved.ts) says when each one was read; the job reads them all at once.
      const read = typeof readAt === 'string' ? Date.parse(readAt) : NaN
      releases.set(entryKey(entry), { ...checkRelease(release, entry), readAt: Number.isNaN(read) ? at : Math.min(read, at) })
    }
    else if (problem !== undefined) problems.set(entryKey(entry), text(problem, `"${entry.id}" problem`, 300))
  }
  return { at, entries, releases, problems }
}

function checkRelease(value: unknown, entry: CatalogEntry): Release {
  const what = `Marketplace file entry "${entry.id}"`
  if (!isRecord(value) || !Array.isArray(value.assets) || typeof value.text !== 'string') throw new Error(`${what} has a broken release`)
  const tag = text(value.tag, `${what} tag`, 200)
  // Git allows neither in a tag; in a link they'd lead out of the release.
  if (tag === '.' || tag.includes('..')) throw new Error(`${what} has a broken tag`)
  const described = describedBy(entry)
  const bytes = Buffer.from(value.text)
  const assets = value.assets.map((raw): Asset => {
    if (!isRecord(raw)) throw new Error(`${what} has a broken file`)
    const { name, size, sha256: hash, id } = raw
    if (name !== described.name && !(entry.kind === 'extension' && name === EXTENSION_MAIN)) throw new Error(`${what} has a file Kothar doesn't install`)
    if (!Number.isSafeInteger(size) || !Number.isSafeInteger(id)) throw new Error(`${what} has a broken file`)
    if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) throw new Error(`${what} has a broken sha256`)
    return {
      name: name as string,
      size: size as number,
      sha256: hash,
      download: `https://github.com/${entry.repo}/releases/download/${encodeURIComponent(tag)}/${name as string}`,
      api: `${GITHUB_API}/repos/${entry.repo}/releases/assets/${id as number}`,
      ...(name === described.name && { bytes }),
    }
  })
  const own = assets.find((asset) => asset.bytes)
  if (!own || own.sha256 !== sha256(bytes)) throw new Error(`${what} carries another ${described.name} than its sha256 says`)
  return { tag, assets, ...trimNotes(value.notes) }
}
