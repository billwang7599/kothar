// What's installed from the Marketplace or a folder, as files on disk: reading it, writing an item in one swap, and
// removing it. What's on offer, and installing it, is marketplace.ts.
//
// What's installed is plain files: <garage>/themes/<id>/theme.json, each with its installed.json. Themes installed by
// the Kothar that kept them as <garage>/themes/<id>.json still load, as "legacy", until they're updated or removed.
import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionManifest } from '@kothar/extension-api'
import { checkExtensionManifest, checkTheme, isItemId } from './catalog-check.ts'
import { EXTENSION_MAIN, MANIFEST } from './market-release.ts'
import type { InstalledItem, MarketKind, ThemeFile } from './shared.ts'
import { messageOf } from './util.ts'

// installed.json, beside what it describes: where it came from and the sha256 of each file as installed. installedAt is
// when these files were written (its last update); firstInstalledAt, kept across updates, when it was first installed
// (absent in a record from before it was kept: installedAt stands in).
export type InstallRecord = { version: string; installedAt: string; firstInstalledAt?: string; sha256: Record<string, string> } & (
  | { source: 'marketplace'; repo: string; tag: string }
  | { source: 'local'; path: string }
)

const RECORD = 'installed.json'
export const THEME_FILE = 'theme.json'

// Community extensions live apart from <garage>/extensions/<id>/, which is every extension's own storage and stays on
// uninstall.
export const communityDir = (garage: string) => join(garage, 'community')
export const themesDir = (garage: string) => join(garage, 'themes')

export type CommunityInstall = { manifest: ExtensionManifest; item: InstalledItem; dir: string }

// The community extensions installed in the garage: each <garage>/community/<id>/ with a valid manifest.json, its
// main.mjs and installed.json. Folders that don't pass are skipped and left on disk.
export function installedExtensions(garage: string): CommunityInstall[] {
  const root = communityDir(garage)
  if (!existsSync(root)) return []
  return readdirSync(root)
    .sort()
    .flatMap((id): CommunityInstall[] => {
      const dir = join(root, id)
      if (!isItemId(id) || !statSync(dir).isDirectory() || !existsSync(join(dir, EXTENSION_MAIN))) return []
      try {
        const manifest = checkExtensionManifest(JSON.parse(readFileSync(join(dir, MANIFEST), 'utf8')))
        const record = JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) as InstallRecord
        if (manifest.id !== id) return []
        return [{ manifest, item: itemOf('extension', manifest, record), dir }]
      } catch {
        return []
      }
    })
}

// The names writeItem gives a swap's new copy (<id>.<hex>.tmp) and the old one it moves aside (<id>.<hex>.old).
const SWAP_NAME = /^(.+)\.[0-9a-f]{8}\.(tmp|old)$/
const swapOf = (name: string) => {
  const match = SWAP_NAME.exec(name)
  return match && isItemId(match[1]) ? { name, id: match[1], old: match[2] === 'old' } : undefined
}
const swapsIn = (root: string) => {
  try {
    return readdirSync(root).sort().flatMap((name) => swapOf(name) ?? [])
  } catch {
    return []
  }
}

/** The copies of an installed item that updates moved aside and are still there, newest first. */
export const asideCopies = (root: string, id: string) =>
  swapsIn(root)
    .filter((swap) => swap.id === id && swap.old)
    .map(({ name }) => join(root, name))
    .sort((a, b) => String(readRecord(b)?.installedAt).localeCompare(String(readRecord(a)?.installedAt)))

/**
 * Finishes Marketplace installs and updates cut off part way (Kothar quit or crashed during writeItem's swap), before
 * anything reads what's installed. In <garage>/community/ and <garage>/themes/ only, and only the names writeItem makes:
 * an old copy moved aside with no installed folder beside it is moved back; one beside an installed folder is a
 * finished update's leftover and goes, as does a new copy that never moved in. A link is never followed or deleted
 * (someone may have linked the folder they work on); an extension's own data in <garage>/extensions/ isn't looked at.
 * Whatever can't be cleaned is left for the next start; it never stops Kothar starting.
 * keeps: whether an extension's old copy, beside the installed one, is still needed (kept-version.ts).
 */
export function finishInterruptedInstalls(garage: string, keeps: (id: string, path: string) => boolean = () => false) {
  for (const root of [communityDir(garage), themesDir(garage)]) {
    const swaps = swapsIn(root)
    // Old copies first, newest first (an old copy an earlier update couldn't remove may still be beside it), so a new
    // copy is only removed once nothing could still need it.
    const at = (name: string) => {
      try {
        return String((JSON.parse(readFileSync(join(root, name, RECORD), 'utf8')) as InstallRecord).installedAt)
      } catch {
        return ''
      }
    }
    const order = (swap: { name: string; old: boolean }) => (swap.old ? `1${at(swap.name)}` : '0')
    for (const { name, id, old } of swaps.sort((a, b) => order(b).localeCompare(order(a)))) {
      const path = join(root, name)
      try {
        const stat = lstatSync(path)
        const installed = lstatSync(join(root, id), { throwIfNoEntry: false })
        if (old && !installed && (stat.isDirectory() || stat.isSymbolicLink())) renameSync(path, join(root, id))
        else if (old && installed && root === communityDir(garage) && stat.isDirectory() && keeps(id, path)) continue
        else if (stat.isDirectory()) rmSync(path, { recursive: true, force: true })
      } catch (error) {
        console.error(`Couldn't finish the cut-off install at ${path}: ${messageOf(error)}`)
      }
    }
  }
}

function readRecord(dir: string): InstallRecord | undefined {
  try {
    return JSON.parse(readFileSync(join(dir, RECORD), 'utf8')) as InstallRecord
  } catch {
    return undefined
  }
}

function readTheme(file: string) {
  try {
    return checkTheme(JSON.parse(readFileSync(file, 'utf8')))
  } catch {
    return undefined
  }
}

// Themes that fail the check (edited by hand, or from a newer Kothar) are left on disk but not offered.
export function installedThemes(garage: string): { theme: ThemeFile; item: InstalledItem }[] {
  const root = themesDir(garage)
  if (!existsSync(root)) return []
  const found = new Map<string, { theme: ThemeFile; item: InstalledItem }>()
  for (const name of readdirSync(root).sort()) {
    const path = join(root, name)
    if (isItemId(name) && statSync(path).isDirectory()) {
      const theme = readTheme(join(path, THEME_FILE))
      const record = readRecord(path)
      if (!theme || theme.id !== name || !record) continue
      found.set(name, { theme, item: itemOf('theme', theme, record) })
    } else if (name.endsWith('.json')) {
      const theme = readTheme(path)
      if (!theme || name !== `${theme.id}.json` || found.has(theme.id)) continue
      const { id, name: shown, version } = theme
      found.set(theme.id, { theme, item: { kind: 'theme', id, name: shown, version, source: 'legacy' } })
    }
  }
  return [...found.values()].sort((a, b) => a.theme.name.localeCompare(b.theme.name))
}

// Writes the files and installed.json into a fresh folder, then swaps it in for the old one: the old one is moved
// aside first and deleted only once the new one is in, so a quit or a failed move never leaves neither. A swap cut off
// part way is finished at the next start (finishInterruptedInstalls). keepOld: the old one stays aside, for whoever asked
// to delete it (kept-version.ts).
export function writeItem(dir: string, files: Record<string, Buffer>, written: InstallRecord, { keepOld = false } = {}) {
  const before = readRecord(dir)
  const record: InstallRecord = { ...written, firstInstalledAt: before?.firstInstalledAt ?? before?.installedAt ?? written.installedAt }
  mkdirSync(join(dir, '..'), { recursive: true })
  const hex = randomBytes(4).toString('hex')
  const fresh = `${dir}.${hex}.tmp`
  const aside = `${dir}.${hex}.old`
  mkdirSync(fresh)
  let movedAside = false
  try {
    for (const [name, bytes] of Object.entries(files)) writeFileSync(join(fresh, name), bytes)
    writeFileSync(join(fresh, RECORD), `${JSON.stringify(record, null, 2)}\n`)
    if (lstatSync(dir, { throwIfNoEntry: false })) {
      renameSync(dir, aside)
      movedAside = true
    }
    renameSync(fresh, dir)
  } catch (error) {
    try {
      if (movedAside) renameSync(aside, dir)
      rmSync(fresh, { recursive: true, force: true })
    } catch (cleanup) {
      // Left for the next start to put back; the error that matters is the first one.
      console.error(`Couldn't undo the update of ${dir}: ${messageOf(cleanup)}`)
    }
    throw error
  }
  // The update has worked; an old copy that won't go is removed at the next start.
  if (movedAside && !keepOld) {
    try {
      rmSync(aside, { recursive: true, force: true })
    } catch (error) {
      console.error(`Couldn't remove the old copy at ${aside}: ${messageOf(error)}`)
    }
  }
}

// An update's leftovers for this id go first (a link as a link, never what it points to), so an old copy that
// couldn't be deleted isn't put back at the next start; one that won't go fails the uninstall with the item kept.
export function removeItem(root: string, id: string) {
  for (const swap of swapsIn(root)) if (swap.id === id) rmSync(join(root, swap.name), { recursive: true, force: true })
  rmSync(join(root, id), { recursive: true, force: true })
}

function itemOf(kind: MarketKind, about: { id: string; name: string; version: string }, record: InstallRecord): InstalledItem {
  const { id, name, version } = about
  const from =
    record.source === 'marketplace' ? { repo: record.repo, tag: record.tag } : { path: (record as { path: string }).path }
  const dates = typeof record.installedAt === 'string' ? { installedAt: record.firstInstalledAt ?? record.installedAt, updatedAt: record.installedAt } : {}
  return { kind, id, name, version, source: record.source, ...from, ...dates }
}
