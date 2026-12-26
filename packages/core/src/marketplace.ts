import { randomBytes } from 'node:crypto'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import type { ExtensionManifest, ExtensionUse } from '@kothar/extension-api'
import {
  checkCatalog,
  checkExtensionManifest,
  checkTheme,
  isItemId,
  MAX_EXTENSION_BYTES,
  MAX_MANIFEST_BYTES,
  MAX_THEME_BYTES,
} from './catalog-check.ts'
import { checkMarketFile, entryKey, MARKET_FILE_FRESH_MS, MARKET_FILE_URL, type MarketFile, MAX_MARKET_FILE_BYTES } from './market-file.ts'
import { EXTENSION_MAIN, GITHUB_API, MANIFEST, type Release, releaseOf, sha256 } from './market-release.ts'
import { openSavedListing } from './market-saved.ts'
import { checkServerFile, listingServerOf, MAX_SERVER_FILE_BYTES, SERVER_FILE } from './server-file.ts'
import { type CatalogEntry, type InstalledItem, type LocalItem, type MarketEntry, type MarketKind, previewOf, type ThemeFile } from './shared.ts'
import { messageOf } from './util.ts'

// The catalog is its own repo of pointers; each entry's files come from the author's repo. KOTHAR_MARKETPLACE_URL points
// it elsewhere (a fork, or a local server). Kothar's own catalog is normally read with every release already looked up,
// in one request to kothar.sh (market-file.ts); this one is read, and GitHub's API asked, when that can't be used.
export const MARKETPLACE_URL = 'https://raw.githubusercontent.com/billwang7599/kothar-marketplace/main/catalog.json'
export { EXTENSION_MAIN, GITHUB_API, sha256 }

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
type Source = { entries: CatalogEntry[]; release: (entry: CatalogEntry) => Promise<Found> }
// old: it's from an old file or the saved listing, standing in while nothing answers.
type Found = Release & { old?: { asOf: number; retryAt: number } }

// installed.json, beside what it describes: where it came from and the sha256 of each file as installed. installedAt is
// when these files were written (its last update); firstInstalledAt, kept across updates, when it was first installed
// (absent in a record from before it was kept: installedAt stands in).
type InstallRecord = { version: string; installedAt: string; firstInstalledAt?: string; sha256: Record<string, string> } & (
  | { source: 'marketplace'; repo: string; tag: string }
  | { source: 'local'; path: string }
)

const RECORD = 'installed.json'
const THEME_FILE = 'theme.json'

// Community extensions live apart from <garage>/extensions/<id>/, which is every extension's own storage and stays on
// uninstall.
export const communityDir = (garage: string) => join(garage, 'community')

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

/**
 * Finishes Marketplace installs and updates cut off part way (Kothar quit or crashed during writeItem's swap), before
 * anything reads what's installed. In <garage>/community/ and <garage>/themes/ only, and only the names writeItem makes:
 * an old copy moved aside with no installed folder beside it is moved back; one beside an installed folder is a
 * finished update's leftover and goes, as does a new copy that never moved in. A link is never followed or deleted
 * (someone may have linked the folder they work on); an extension's own data in <garage>/extensions/ isn't looked at.
 * Whatever can't be cleaned is left for the next start; it never stops Kothar starting.
 */
export function finishInterruptedInstalls(garage: string) {
  for (const root of [communityDir(garage), join(garage, 'themes')]) {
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
        else if (stat.isDirectory()) rmSync(path, { recursive: true, force: true })
      } catch (error) {
        console.error(`Couldn't finish the cut-off install at ${path}: ${messageOf(error)}`)
      }
    }
  }
}

// What's installed is plain files: <garage>/themes/<id>/theme.json, each with its installed.json. Themes installed by
// the Kothar that kept them as <garage>/themes/<id>.json still load, as "legacy", until they're updated or removed.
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
}) {
  const { url = MARKETPLACE_URL, fetch = globalThis.fetch, token, now = Date.now } = options
  const themesDir = join(options.garage, 'themes')
  // Each repo's latest release, or the request for it in flight, so entries sharing a repo ask GitHub once.
  const releases = new Map<string, { at: number; release: Promise<Release> }>()
  // Bytes of release assets by download URL. An author can replace a tag's assets, so ones with a sha256 are checked
  // against it each time they're used.
  const assets = new Map<string, Buffer>()
  // The prebuilt file as last read, and when. Only for Kothar's own catalog: another one is never swapped for it.
  const fileUrl = url === MARKETPLACE_URL ? MARKET_FILE_URL : undefined
  let held: { file: MarketFile; readAt: number } | undefined
  // The last good listing, on disk, for when neither kothar.sh nor GitHub answers.
  const saved = openSavedListing(options.garage, url, now)
  // What each extension asked for when it was last listed: what the user goes by when they confirm installing it.
  const shown = new Map<string, Pick<ExtensionManifest, 'uses' | 'background'>>()
  // When every release was last looked up, in ms, since Kothar started.
  let checkedAt: number | undefined
  // The tools and skills the catalog listed when last read, for the extensions that fill those tabs.
  let listedForExtensions: CatalogEntry[] = []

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
    if (length > max) throw new Error(`${what} is over ${max} bytes`)
    const bytes = Buffer.from(await response.arrayBuffer())
    if (bytes.length > max) throw new Error(`${what} is over ${max} bytes`)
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
      if (error instanceof Error && error.message.includes(`over ${max} bytes`)) throw error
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

  // Saves what was just read, for when nothing answers; an older one standing in is there already.
  const keep = (entries: CatalogEntry[], found: Map<string, Found>, whole = false) => {
    const fresh = new Map([...found].filter(([, release]) => !release.old))
    if (fresh.size) saved.keep(entries, fresh, (asset) => asset.bytes ?? assets.get(asset.download), whole)
  }

  // The catalog with each entry's latest release, read in parallel; an entry that can't be read says why.
  async function listing(): Promise<MarketEntry[]> {
    const from = await source(true)
    const { listed, found } = await read(from, (id, manifest) => shown.set(id, manifest))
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
    const { listed } = await read({ entries: file.entries, release }, (id, manifest) => shown.has(id) || shown.set(id, manifest))
    return listed
  }

  async function read(from: Source, show: (id: string, manifest: ExtensionManifest) => void) {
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
            show(entry.id, manifest)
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
  function installedThemes(): { theme: ThemeFile; item: InstalledItem }[] {
    if (!existsSync(themesDir)) return []
    const found = new Map<string, { theme: ThemeFile; item: InstalledItem }>()
    for (const name of readdirSync(themesDir).sort()) {
      const path = join(themesDir, name)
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
  // part way is finished at the next start (finishInterruptedInstalls).
  function writeItem(dir: string, files: Record<string, Buffer>, written: InstallRecord) {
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
    if (movedAside) {
      try {
        rmSync(aside, { recursive: true, force: true })
      } catch (error) {
        console.error(`Couldn't remove the old copy at ${aside}: ${messageOf(error)}`)
      }
    }
  }

  // Installs run one after another, in the order asked: Update all shares one look-up, and two never write at once.
  let lastInstall: Promise<unknown> = Promise.resolve()
  function install(kind: MarketKind, id: unknown) {
    const next = lastInstall.then(() => installNow(kind, id))
    lastInstall = next.catch(() => {})
    return next
  }

  // Installs or updates. For an extension, added is what the new version uses that the installed one didn't.
  async function installNow(kind: MarketKind, id: unknown): Promise<{ added: ExtensionUse[] }> {
    if (!isItemId(id)) throw new Error(`Not a marketplace id: ${String(id)}`)
    if (kind !== 'theme' && kind !== 'extension') throw new Error(`Not something Kothar installs: ${String(kind)}`)
    const from = await source(false)
    const entry = from.entries.find((e) => e.kind === kind && e.id === id)
    if (!entry) throw new Error(`The marketplace has no ${kind} "${id}"`)
    const installedAt = new Date(now()).toISOString()
    if (kind === 'theme') {
      const { release, bytes, theme } = await latestTheme(entry, from)
      writeItem(join(themesDir, id), { [THEME_FILE]: bytes }, {
        source: 'marketplace',
        repo: entry.repo,
        tag: release.tag,
        version: theme.version,
        installedAt,
        sha256: { [THEME_FILE]: sha256(bytes) },
      })
      rmSync(join(themesDir, `${id}.json`), { force: true })
      keep(from.entries, new Map([[entryKey(entry), release]]))
      return { added: [] }
    }
    const { release, bytes, manifest } = await latestExtension(entry, from)
    const before = installedExtensions(options.garage).find((m) => m.manifest.id === id)?.manifest.uses
    // A new install turns on what the user just confirmed, so it can't ask for more than they were shown. (An update
    // is held to what they confirmed once it's in: coversUpdate in approvals.ts.)
    const seen = before ? undefined : shown.get(id)
    if (seen && (manifest.uses.some((use) => !seen.uses.includes(use)) || (manifest.background && !seen.background))) {
      throw new Error(`${entry.name} has a new version that asks for more. Reopen the Marketplace to see it, then install it.`)
    }
    const main = await assetBytes(release, entry.repo, EXTENSION_MAIN, MAX_EXTENSION_BYTES)
    writeItem(join(communityDir(options.garage), id), { [MANIFEST]: bytes, [EXTENSION_MAIN]: main }, {
      source: 'marketplace',
      repo: entry.repo,
      tag: release.tag,
      version: manifest.version,
      installedAt,
      sha256: { [MANIFEST]: sha256(bytes), [EXTENSION_MAIN]: sha256(main) },
    })
    // So a saved listing never offers an older version than the one just installed.
    keep(from.entries, new Map([[entryKey(entry), release]]))
    return { added: before ? manifest.uses.filter((use) => !before.includes(use)) : [] }
  }

  // An update's leftovers for this id go first (a link as a link, never what it points to), so an old copy that
  // couldn't be deleted isn't put back at the next start; one that won't go fails the uninstall with the item kept.
  function removeItem(root: string, id: string) {
    for (const swap of swapsIn(root)) if (swap.id === id) rmSync(join(root, swap.name), { recursive: true, force: true })
    rmSync(join(root, id), { recursive: true, force: true })
  }

  function uninstall(kind: MarketKind, id: unknown) {
    if (!isItemId(id)) throw new Error(`Not a marketplace id: ${String(id)}`)
    if (kind === 'extension') return removeItem(communityDir(options.garage), id)
    if (kind !== 'theme') throw new Error(`Not something Kothar installs: ${String(kind)}`)
    removeItem(themesDir, id)
    rmSync(join(themesDir, `${id}.json`), { force: true })
  }

  // Reads a folder an author is working on, without publishing it: an extension (manifest.json and main.mjs), or
  // themes (<id>.json files in the folder or its themes/ folder). Checked whole before anything is written, so the
  // user can be asked first (checkLocal) and a broken folder installs nothing.
  function readLocal(path: unknown) {
    if (typeof path !== 'string' || !isAbsolute(path.trim())) throw new Error('Pick a folder, or type its full path')
    const folder = path.trim()
    if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`${folder} isn't a folder`)
    if (existsSync(join(folder, MANIFEST))) {
      const bytes = readCapped(join(folder, MANIFEST), MAX_MANIFEST_BYTES)
      let manifest: ExtensionManifest
      try {
        manifest = checkExtensionManifest(JSON.parse(bytes.toString('utf8')))
      } catch (error) {
        throw new Error(`${folder}/${MANIFEST} is broken: ${messageOf(error)}`)
      }
      if (!existsSync(join(folder, EXTENSION_MAIN))) throw new Error(`${folder} has no ${EXTENSION_MAIN}. Build the extension first.`)
      const main = readCapped(join(folder, EXTENSION_MAIN), MAX_EXTENSION_BYTES)
      return { kind: 'extension' as const, folder, manifest, bytes, main }
    }
    const dirs = [folder, join(folder, 'themes')].filter((dir) => existsSync(dir) && statSync(dir).isDirectory())
    const files = dirs.flatMap((dir) => readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => join(dir, n)))
    const problems: string[] = []
    const themes = files.flatMap((file) => {
      try {
        const bytes = readCapped(file, MAX_THEME_BYTES)
        const theme = checkTheme(JSON.parse(bytes.toString('utf8')))
        if (file !== join(file, '..', `${theme.id}.json`)) throw new Error(`it must be named ${theme.id}.json`)
        return [{ bytes, theme }]
      } catch (error) {
        problems.push(`${file}: ${messageOf(error)}`)
        return []
      }
    })
    if (!themes.length) {
      throw new Error(
        problems.length
          ? `No theme in ${folder} passed the check. ${problems[0]}`
          : `${folder} has no manifest.json (an extension) or <id>.json theme files`,
      )
    }
    return { kind: 'theme' as const, folder, themes }
  }

  // What installLocal would install from the folder, writing nothing: for the install confirmation every item gets.
  function checkLocal(path: unknown): { kind: MarketKind; items: LocalItem[] } {
    const found = readLocal(path)
    if (found.kind === 'extension') {
      const { id, name, author, uses, background } = found.manifest
      return { kind: 'extension', items: [{ id, name, ...(author && { author }), uses: [...uses], ...(background === true && { background: true as const }) }] }
    }
    return { kind: 'theme', items: found.themes.map(({ theme: { id, name, author } }) => ({ id, name, ...(author && { author }) })) }
  }

  // Copies the folder (readLocal) as a local install. Installs are marked local, with the folder, so they can be copied
  // again after a rebuild, and the marketplace never offers to update them.
  function installLocal(path: unknown): { kind: MarketKind; ids: string[]; added: ExtensionUse[] } {
    const found = readLocal(path)
    const { folder } = found
    const installedAt = new Date(now()).toISOString()
    if (found.kind === 'extension') {
      const { manifest, bytes, main } = found
      const before = installedExtensions(options.garage).find((m) => m.manifest.id === manifest.id)?.manifest.uses
      writeItem(join(communityDir(options.garage), manifest.id), { [MANIFEST]: bytes, [EXTENSION_MAIN]: main }, {
        source: 'local',
        path: folder,
        version: manifest.version,
        installedAt,
        sha256: { [MANIFEST]: sha256(bytes), [EXTENSION_MAIN]: sha256(main) },
      })
      return { kind: 'extension', ids: [manifest.id], added: before ? manifest.uses.filter((use) => !before.includes(use)) : [] }
    }
    const { themes } = found
    for (const { bytes, theme } of themes) {
      writeItem(join(themesDir, theme.id), { [THEME_FILE]: bytes }, {
        source: 'local',
        path: folder,
        version: theme.version,
        installedAt,
        sha256: { [THEME_FILE]: sha256(bytes) },
      })
      rmSync(join(themesDir, `${theme.id}.json`), { force: true })
    }
    return { kind: 'theme', ids: themes.map(({ theme }) => theme.id), added: [] }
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
    themes: () => installedThemes().map(({ theme }) => theme),
    installed: (): InstalledItem[] => [
      ...installedThemes().map(({ item }) => item),
      ...installedExtensions(options.garage).map(({ item }) => item),
    ],
    install,
    uninstall,
  }
}

function readCapped(file: string, max: number) {
  if (statSync(file).size > max) throw new Error(`${file} is over ${max} bytes`)
  return readFileSync(file)
}

function itemOf(kind: MarketKind, about: { id: string; name: string; version: string }, record: InstallRecord): InstalledItem {
  const { id, name, version } = about
  const from =
    record.source === 'marketplace' ? { repo: record.repo, tag: record.tag } : { path: (record as { path: string }).path }
  const dates = typeof record.installedAt === 'string' ? { installedAt: record.firstInstalledAt ?? record.installedAt, updatedAt: record.installedAt } : {}
  return { kind, id, name, version, source: record.source, ...from, ...dates }
}

// GitHub or kothar.sh didn't say: no connection, too slow, an error, or the hourly limit. Another source may still know.
class NoAnswer extends Error {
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
