// The last good Marketplace listing, kept in the main folder (marketplace.json) so it's there after a restart: what
// Kothar shows, and installs from, when neither kothar.sh nor GitHub answers. It has the prebuilt file's format
// (market-file.ts) and passes the same check each time it's read, plus which catalog it's from, when each release was
// read and when all of them last were (checkedAt). A download is still held to its sha256, so an old listing never installs other files than it names.
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { checkMarketFile, describedBy, entryKey, MARKET_FILE_VERSION, type MarketFile, MAX_MARKET_FILE_BYTES } from './market-file.ts'
import { type Asset, EXTENSION_MAIN, type Release, sha256 } from './market-release.ts'
import { writeFileAtomic } from './safe-save.ts'
import type { CatalogEntry } from './shared.ts'
import { messageOf } from './util.ts'

export const savedListingFile = (garage: string) => join(garage, 'marketplace.json')

type Row = { entry: CatalogEntry; release?: unknown; readAt?: string }

/** catalog: the address of the catalog in use; a listing saved from another one is never shown for it. */
export function openSavedListing(garage: string, catalog: string, now: () => number) {
  const path = savedListingFile(garage)
  // undefined: not read yet; null: nothing there Kothar can use.
  let known: { file: MarketFile; rows: Map<string, Row>; checkedAt: number } | null | undefined

  function load() {
    if (known !== undefined) return known
    known = null
    try {
      const size = statSync(path, { throwIfNoEntry: false })?.size
      if (size === undefined) return known
      if (size > MAX_MARKET_FILE_BYTES) throw new Error("it's too big")
      const value = JSON.parse(readFileSync(path, 'utf8')) as { catalog?: unknown; checkedAt?: unknown; entries: Row[] }
      if (value?.catalog === catalog) {
        const file = checkMarketFile(value)
        const checked = typeof value.checkedAt === 'string' ? Date.parse(value.checkedAt) : NaN
        // A file from before it was kept: when it was written.
        known = { file, rows: rowsOf(value.entries), checkedAt: Number.isNaN(checked) ? file.at : checked }
      }
    } catch (error) {
      console.error(`Ignored the saved Marketplace listing at ${path}: ${messageOf(error)}`)
    }
    return known
  }

  return {
    read: (): MarketFile | undefined => load()?.file,
    checkedAt: () => load()?.checkedAt,
    /**
     * Saves the catalog's entries with the releases just read; an entry with none keeps the one saved before. bytesOf
     * gives the text file a release came with. whole: every release was looked up, not just an install's own.
     */
    keep(entries: CatalogEntry[], releases: ReadonlyMap<string, Release>, bytesOf: (asset: Asset) => Buffer | undefined, whole: boolean) {
      const before = load()?.rows
      const generatedAt = new Date(now()).toISOString()
      const rows = entries.map((entry): Row => {
        const release = releases.get(entryKey(entry))
        const row = release && rowOf(entry, release, bytesOf)
        const old = before?.get(entryKey(entry))
        const kept = row ?? (old?.entry.repo === entry.repo ? { ...old, entry } : { entry })
        // Checked one by one, so a release that wouldn't be read back costs only itself.
        try {
          checkMarketFile({ version: MARKET_FILE_VERSION, generatedAt, entries: [kept] })
          return kept
        } catch {
          return { entry }
        }
      })
      const checkedAt = whole ? now() : (load()?.checkedAt ?? now())
      const value = { version: MARKET_FILE_VERSION, generatedAt, checkedAt: new Date(checkedAt).toISOString(), catalog, entries: rows }
      try {
        const file = checkMarketFile(value)
        writeFileAtomic(path, `${JSON.stringify(value)}\n`)
        known = { file, rows: rowsOf(rows), checkedAt }
      } catch (error) {
        // Only a spare: the Marketplace goes on without it.
        console.error(`Couldn't save the Marketplace listing at ${path}: ${messageOf(error)}`)
      }
    },
  }
}

const rowsOf = (rows: Row[]) => new Map(rows.map((row) => [entryKey(row.entry), row]))

// Undefined when it can't be saved whole: an upload from before GitHub gave each one's sha256, say.
function rowOf(entry: CatalogEntry, release: Release, bytesOf: (asset: Asset) => Buffer | undefined): Row | undefined {
  const described = describedBy(entry).name
  const names = entry.kind === 'extension' ? [described, EXTENSION_MAIN] : [described]
  const own = release.assets.find((asset) => asset.name === described)
  const bytes = own && bytesOf(own)
  if (!bytes) return undefined
  const assets = names.map((name) => {
    const asset = release.assets.find((a) => a.name === name)
    return { name, size: asset?.size, sha256: name === described ? sha256(bytes) : asset?.sha256, id: Number(asset?.api.split('/').at(-1)) }
  })
  if (assets.some((asset) => !asset.sha256)) return undefined
  return {
    entry,
    release: { tag: release.tag, text: bytes.toString('utf8'), assets, ...(release.notes && { notes: release.notes }) },
    ...(release.readAt !== undefined && { readAt: new Date(release.readAt).toISOString() }),
  }
}
