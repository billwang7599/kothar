// The Marketplace: what's on offer, and installing it. Where it's read from is market-source.ts, a folder on this computer
// local-folder.ts, and what's installed on disk installed-items.ts.
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionManifest } from '@kothar/extension-api'
import { checkExtensionManifest, checkTheme, isItemId, MAX_EXTENSION_BYTES, MAX_MANIFEST_BYTES, MAX_THEME_BYTES } from './catalog-check.ts'
import { type Asks, asksForMore } from './extension-asks.ts'
import { communityDir, installedExtensions, installedThemes, removeItem, THEME_FILE, themesDir, writeItem } from './installed-items.ts'
import { checkLocal, readLocal } from './local-folder.ts'
import { entryKey } from './market-file.ts'
import { EXTENSION_MAIN, MANIFEST, sha256 } from './market-release.ts'
import { type Fetch, type Found, MARKETPLACE_URL, NoAnswer, openMarketSource, type Source } from './market-source.ts'
import { checkServerFile, listingServerOf, MAX_SERVER_FILE_BYTES, SERVER_FILE } from './server-file.ts'
import { type CatalogEntry, type InstalledItem, type MarketEntry, type MarketKind, previewOf, type ThemeFile } from './shared.ts'
import { messageOf } from './util.ts'

export function openMarketplace(options: {
  garage: string
  url?: string
  fetch?: Fetch
  // A GitHub token, to lift the limit of 60 API requests an hour.
  token?: string
  now?: () => number
  // Extensions that come with Kothar: never listed, even while the catalog still has an entry by their id (Home, which
  // came back into Kothar, stays in the catalog until the next release for people on the version before).
  builtIn?: ReadonlySet<string>
  // Whether an updated extension's old copy stays aside for the caller, who may put it back (kept-version.ts).
  keepsOld?: (id: string) => boolean
}) {
  const { garage, url = MARKETPLACE_URL, fetch = globalThis.fetch, token, now = Date.now } = options
  const { catalog, source, assetBytes, keep, saved } = openMarketSource({ garage, url, fetch, token, now })
  // When every release was last looked up, in ms, since Kothar started.
  let checkedAt: number | undefined
  // The tools and skills the catalog listed when last read, for the extensions that fill those tabs.
  let listedForExtensions: CatalogEntry[] = []

  async function latestTheme(entry: CatalogEntry, from: Source) {
    const release = await from.release(entry)
    const bytes = await assetBytes(release, entry.repo, `${entry.id}.json`, MAX_THEME_BYTES)
    let theme: ThemeFile
    try {
      theme = checkTheme(JSON.parse(bytes.toString('utf8')))
    } catch (error) {
      throw new Error(`"${entry.name}" isn't a valid theme: ${messageOf(error)}`)
    }
    if (theme.id !== entry.id) throw new Error(`"${entry.name}" names itself "${theme.id}", not "${entry.id}"`)
    return { release, bytes, theme }
  }

  // The manifest is downloaded to show what the extension uses; main.mjs only once it's installed.
  async function latestExtension(entry: CatalogEntry, from: Source) {
    const release = await from.release(entry)
    const bytes = await assetBytes(release, entry.repo, MANIFEST, MAX_MANIFEST_BYTES)
    let manifest: ExtensionManifest
    try {
      manifest = checkExtensionManifest(JSON.parse(bytes.toString('utf8')))
    } catch (error) {
      throw new Error(`"${entry.name}" has a broken manifest: ${messageOf(error)}`)
    }
    if (manifest.id !== entry.id) throw new Error(`"${entry.name}" names itself "${manifest.id}", not "${entry.id}"`)
    const main = release.assets.find((a) => a.name === EXTENSION_MAIN)
    if (!main) throw new Error(`${entry.repo}'s latest release (${release.tag}) has no ${EXTENSION_MAIN}`)
    if (main.size > MAX_EXTENSION_BYTES) throw new Error(`${EXTENSION_MAIN} in ${entry.repo} is over ${MAX_EXTENSION_BYTES} bytes`)
    return { release, bytes, manifest, main }
  }

  // A server-only entry (a tool with no server in the catalog): its server.json, checked, from the latest release. It
  // carries no code; the MCP servers tab adds the server it names, asking for its sign-in there.
  async function latestServer(entry: CatalogEntry, from: Source) {
    const release = await from.release(entry)
    const bytes = await assetBytes(release, entry.repo, SERVER_FILE, MAX_SERVER_FILE_BYTES)
    let file: ReturnType<typeof checkServerFile>
    try {
      file = checkServerFile(JSON.parse(bytes.toString('utf8')))
    } catch (error) {
      throw new Error(`"${entry.name}" has a broken ${SERVER_FILE}: ${messageOf(error)}`)
    }
    if (file.id !== entry.id) throw new Error(`"${entry.name}" names itself "${file.id}", not "${entry.id}"`)
    return { release, file }
  }

  // The catalog with each entry's latest release, read in parallel; an entry that can't be read says why.
  async function listing(): Promise<MarketEntry[]> {
    const from = await source(true)
    const { listed, found } = await read(from)
    const whole = listed.every((entry) => entry.asOf === undefined && entry.retryAt === undefined)
    if (whole) checkedAt = now()
    keep(from.entries, found, whole)
    // A server whose server.json can't be read isn't offered: there'd be nothing to add.
    listedForExtensions = listed.filter((entry) => entry.kind === 'skill' || (entry.kind === 'tool' && entry.server && !entry.problem))
    return listed
  }

  // What the last check found, from disk: nothing is asked of the network, as every release in it carries its own file.
  // Each entry has its age, and asks to be looked up again once the Marketplace opens.
  async function savedListing(): Promise<MarketEntry[] | undefined> {
    const file = saved.read()
    if (!file) return undefined
    const release = async (entry: CatalogEntry): Promise<Found> => {
      const kept = file.releases.get(entryKey(entry))
      if (!kept) throw new NoAnswer(`${entry.repo}'s latest release hasn't been read yet`)
      return { ...kept, old: { asOf: kept.readAt!, retryAt: 0 } }
    }
    const { listed } = await read({ entries: file.entries, release })
    return listed
  }

  async function read(from: Source) {
    const entries = from.entries.filter((entry) => !(entry.kind === 'extension' && options.builtIn?.has(entry.id)))
    const found = new Map<string, Found>()
    const listed = await Promise.all(
      entries.map(async (entry): Promise<MarketEntry> => {
        // A skill, or a tool whose server the catalog spells out, has no release to read: the extension that fills its
        // tab adds it.
        if (entry.kind === 'skill' || (entry.kind === 'tool' && entry.server)) return entry
        try {
          if (entry.kind === 'tool') {
            const { release, file } = await latestServer(entry, from)
            found.set(entryKey(entry), release)
            return { ...entry, server: listingServerOf(file), latest: { tag: release.tag, version: file.version }, ...release.old }
          }
          if (entry.kind === 'extension') {
            const { release, manifest, main } = await latestExtension(entry, from)
            found.set(entryKey(entry), release)
            const notes = release.notes && { notes: release.notes }
            const background = manifest.background === true && { background: true as const }
            return { ...entry, latest: { tag: release.tag, version: manifest.version, ...notes, uses: manifest.uses, ...background, ...(main.sha256 && { main: main.sha256 }) }, ...release.old }
          }
          const { release, theme } = await latestTheme(entry, from)
          found.set(entryKey(entry), release)
          const notes = release.notes && { notes: release.notes }
          return { ...entry, latest: { tag: release.tag, version: theme.version, ...notes, preview: previewOf(theme) }, ...release.old }
        } catch (error) {
          return { ...entry, problem: messageOf(error), ...(error instanceof NoAnswer && { retryAt: error.retryAt }) }
        }
      }),
    )
    return { listed, found }
  }

  // Installs run one after another, in the order asked: Update all shares one look-up, and two never write at once.
  let lastInstall: Promise<unknown> = Promise.resolve()
  function install(kind: MarketKind, id: unknown, confirmed?: Asks) {
    const next = lastInstall.then(() => installNow(kind, id, confirmed))
    lastInstall = next.catch(() => {})
    return next
  }

  // Installs or updates. confirmed: a new extension the user said yes to, to be turned on, and what they were shown it asks
  // for. It's then never put over one installed meanwhile, nor installed asking for more.
  async function installNow(kind: MarketKind, id: unknown, confirmed?: Asks): Promise<void> {
    if (!isItemId(id)) throw new Error(`Not a marketplace id: ${String(id)}`)
    if (kind !== 'theme' && kind !== 'extension') throw new Error(`Not something Kothar installs: ${String(kind)}`)
    const from = await source(false)
    const entry = from.entries.find((e) => e.kind === kind && e.id === id)
    if (!entry) throw new Error(`The marketplace has no ${kind} "${id}"`)
    const installedAt = new Date(now()).toISOString()
    if (kind === 'theme') {
      const { release, bytes, theme } = await latestTheme(entry, from)
      writeItem(join(themesDir(garage), id), { [THEME_FILE]: bytes }, {
        source: 'marketplace',
        repo: entry.repo,
        tag: release.tag,
        version: theme.version,
        installedAt,
        sha256: { [THEME_FILE]: sha256(bytes) },
      })
      rmSync(join(themesDir(garage), `${id}.json`), { force: true })
      keep(from.entries, new Map([[entryKey(entry), release]]))
      return
    }
    const { release, bytes, manifest } = await latestExtension(entry, from)
    // An update is held to what they confirmed once it's in instead: coversUpdate in approvals.ts.
    if (confirmed && installedExtensions(garage).some((m) => m.manifest.id === id)) throw new Error(`${entry.name} is already installed.`)
    if (confirmed && asksForMore(manifest, confirmed)) {
      throw new Error(`${entry.name} has a new version that asks for more. Refresh the Marketplace to see it, then install it.`)
    }
    const main = await assetBytes(release, entry.repo, EXTENSION_MAIN, MAX_EXTENSION_BYTES)
    writeItem(join(communityDir(garage), id), { [MANIFEST]: bytes, [EXTENSION_MAIN]: main }, {
      source: 'marketplace',
      repo: entry.repo,
      tag: release.tag,
      version: manifest.version,
      installedAt,
      sha256: { [MANIFEST]: sha256(bytes), [EXTENSION_MAIN]: sha256(main) },
    }, { keepOld: options.keepsOld?.(id) })
    // So a saved listing never offers an older version than the one just installed.
    keep(from.entries, new Map([[entryKey(entry), release]]))
  }

  function uninstall(kind: MarketKind, id: unknown) {
    if (!isItemId(id)) throw new Error(`Not a marketplace id: ${String(id)}`)
    if (kind === 'extension') return removeItem(communityDir(garage), id)
    if (kind !== 'theme') throw new Error(`Not something Kothar installs: ${String(kind)}`)
    removeItem(themesDir(garage), id)
    rmSync(join(themesDir(garage), `${id}.json`), { force: true })
  }

  // Copies the folder (readLocal) as a local install. Installs are marked local, with the folder, so they can be copied
  // again after a rebuild, and the marketplace never offers to update them.
  function installLocal(path: unknown): { kind: MarketKind; ids: string[] } {
    const found = readLocal(path)
    const { folder } = found
    const installedAt = new Date(now()).toISOString()
    if (found.kind === 'extension') {
      const { manifest, bytes, main } = found
      writeItem(join(communityDir(garage), manifest.id), { [MANIFEST]: bytes, [EXTENSION_MAIN]: main }, {
        source: 'local',
        path: folder,
        version: manifest.version,
        installedAt,
        sha256: { [MANIFEST]: sha256(bytes), [EXTENSION_MAIN]: sha256(main) },
      }, { keepOld: options.keepsOld?.(manifest.id) })
      return { kind: 'extension', ids: [manifest.id] }
    }
    const { themes } = found
    for (const { bytes, theme } of themes) {
      writeItem(join(themesDir(garage), theme.id), { [THEME_FILE]: bytes }, {
        source: 'local',
        path: folder,
        version: theme.version,
        installedAt,
        sha256: { [THEME_FILE]: sha256(bytes) },
      })
      rmSync(join(themesDir(garage), `${theme.id}.json`), { force: true })
    }
    return { kind: 'theme', ids: themes.map(({ theme }) => theme.id) }
  }

  return {
    url,
    catalog,
    listedFor: (kind: 'tool' | 'skill') => listedForExtensions.filter((entry) => entry.kind === kind),
    installLocal,
    checkLocal,
    listing,
    savedListing,
    checkedAt: () => checkedAt ?? saved.checkedAt(),
    themes: () => installedThemes(garage).map(({ theme }) => theme),
    installed: (): InstalledItem[] => [
      ...installedThemes(garage).map(({ item }) => item),
      ...installedExtensions(garage).map(({ item }) => item),
    ],
    install,
    uninstall,
  }
}
