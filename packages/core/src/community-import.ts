// Starting the community extensions installed in the garage: which may run, the checks before any of their code does, and
// the import itself.
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Extension, ExtensionManifest } from '@kothar/extension-api'
import type { Described } from '@kothar/extension-api/protocol'
import { approvalsFor, approvalsUnread, logHistory, readApprovals, reviewOf } from './approvals.ts'
import { allowedBy } from './extension-asks.ts'
import { describeInProcess, processLaunch } from './extension-process.ts'
import { inProcessExtension, processBlocker, rpcExtension } from './extension-rpc.ts'
import { doesUnasked, refusalOf, usesOf } from './extension-uses.ts'
import { loadErrorOf } from './extensions.ts'
import { checkIcons } from './icons.ts'
import { type CommunityInstall, installedExtensions } from './installed-items.ts'
import { localMachine } from './machine.ts'
import { hostUsesOf, nodeUsesOf } from './main-scan.ts'
import { EXTENSION_MAIN } from './market-release.ts'
import { EXTENSION_USES, type InstalledItem, type Machine } from './shared.ts'

// A community extension installed in the garage. extension is set when this run of Kothar loaded it, which happens at
// startup (or, with KOTHAR_EXTENSION_RPC=1, when one that can swap is turned on: extension-hot-swap.ts) and only for
// extensions the user turned on; loadError says why one that's on didn't load, and held why one
// that's on wasn't imported at all: its files aren't the ones the user turned on.
export type CommunityExtension = CommunityInstall & { extension?: Extension; loadError?: string; held?: string }

const UNREAD_LIST = "Kothar can't read its list of the extensions you turned on just now. Restart Kothar to try again."

// Loads <garage>/community/<id>/main.mjs for each extension that's on, and only while its files are the ones the user
// turned on (see approvals.ts). An extension that's off is never imported, so installing one runs none of its code.
// switchedOn is the extension's own switch alone (isOn also needs the Community extensions switch); it decides which
// extensions a garage without approvals yet carries over.
// It runs at startup, before the core opens, so the clock defaults here; tests pass their own. extensionProcesses: they
// run behind the extension protocol (KOTHAR_EXTENSION_RPC=1), as the core is then told too.
export async function loadCommunityExtensions(
  garage: string,
  isOn: (id: string) => boolean,
  switchedOn: (id: string) => boolean = isOn,
  { now = () => new Date(), extensionProcesses = false }: { now?: () => Date; extensionProcesses?: boolean } = {},
): Promise<CommunityExtension[]> {
  const loaded: CommunityExtension[] = []
  const installs = installedExtensions(garage)
  const approvals = approvalsFor(garage, now, installs, switchedOn)
  const unread = approvalsUnread(garage)
  for (const install of installs) {
    const { manifest, dir } = install
    if (!isOn(manifest.id)) {
      loaded.push(install)
      continue
    }
    const held = reviewOf(garage, approvals[manifest.id], install)
    if (held && unread) {
      // It may well be on the list, so its switch stays on (a held one's goes off) and the next start looks again.
      console.error(`Didn't start the community extension in ${dir}: ${UNREAD_LIST}`)
      logHistory(garage, now, { id: manifest.id, event: 'held', version: manifest.version, reason: UNREAD_LIST })
      loaded.push({ ...install, loadError: UNREAD_LIST })
      continue
    }
    if (held) {
      console.error(`Didn't start the community extension in ${dir}: ${held}`)
      logHistory(garage, now, { id: manifest.id, event: 'held', version: manifest.version, reason: held })
      loaded.push({ ...install, held })
      continue
    }
    try {
      loaded.push({ ...install, extension: await importCommunityExtension(garage, install, { extensionProcesses }) })
    } catch (error) {
      console.error(`Skipped the community extension in ${dir}: ${error instanceof Error ? error.message : error}`)
      loaded.push({ ...install, loadError: loadErrorOf(error, true) })
    }
  }
  return loaded
}

// Imports one installed community extension's main.mjs, after the checks that keep code that breaks its manifest from
// running, and returns the Extension the core uses: behind the extension protocol with KOTHAR_EXTENSION_RPC=1. Throws
// why it can't run. loadCommunityExtensions calls it at startup; with the protocol on, the core also calls it to start
// or update an extension without a restart (extension-hot-swap.ts). The caller checks the user turned these files on.
export async function importCommunityExtension(
  garage: string,
  install: CommunityInstall,
  { extensionProcesses, machine = localMachine }: { extensionProcesses: boolean; machine?: Machine },
): Promise<Extension> {
  const { manifest, dir } = install
  // Checked before import, so an extension that would break its list runs none of its code.
  const source = readFileSync(join(dir, EXTENSION_MAIN), 'utf8')
  const unlistedNode = nodeUsesOf(source).filter((use) => !manifest.uses.includes(use))
  if (unlistedNode.length) {
    const list = unlistedNode.map((use) => `"${use}" (${EXTENSION_USES[use].toLowerCase()})`).join(', ')
    throw new Error(`its main.mjs uses Node's own APIs for ${list} without listing it in its manifest`)
  }
  // Its host calls too, so one that would be refused mid-chat says so here, in Settings, before it runs.
  const unlistedHost = hostUsesOf(source).filter((use) => !allowedBy(manifest.uses)(use))
  if (unlistedHost.length) {
    const list = unlistedHost.map((use) => `"${use}"`).join(', ')
    throw new Error(
      `${manifest.name} needs an update. It ${doesUnasked(unlistedHost)} without asking to, so Kothar won't start it until an update asks (its manifest's uses need ${list})`,
    )
  }
  // Node keeps every module it imported, so a core restarted in the same process (npm run dev), or one starting an
  // update without a restart, would get the old main.mjs back; the file's time and contents ask for the one on disk now.
  const at = `${statSync(join(dir, EXTENSION_MAIN)).mtimeMs}-${createHash('sha256').update(source).digest('hex').slice(0, 16)}`
  const storageDir = join(garage, 'extensions', manifest.id)
  // With KOTHAR_EXTENSION_RPC=1, one whose hooks can all wait for an answer runs in a process of its own (step 4), and
  // none of its code runs in Kothar's: what it is comes from its hello, heard once per version (describedOf).
  if (extensionProcesses) {
    const wire = { id: manifest.id, version: manifest.version, api: 1 as const, uses: manifest.uses, ...(manifest.background === true && { background: true }) }
    // Its process ends when idle and starts again from the file on disk, which may be an update nobody approved by then.
    const launchOf = () => {
      if (!sameMain(dir, source) && reviewOf(garage, readApprovals(garage)?.[manifest.id], install)) {
        throw new Error(`${manifest.name}'s files changed since you turned it on, so it can't start. Restart Kothar, then turn it on again in Settings → ${manifest.name}`)
      }
      return processLaunch({ machine, id: manifest.id, main: join(dir, EXTENSION_MAIN), manifest: wire, cwd: storageDir })
    }
    const described = await describedOf(garage, manifest.id, at, () => {
      mkdirSync(storageDir, { recursive: true })
      return describeInProcess({ machine, id: manifest.id, main: join(dir, EXTENSION_MAIN), manifest: wire, cwd: storageDir })
    })
    if (!processBlocker(described)) {
      checkLoaded(described as unknown as Extension, manifest)
      mkdirSync(storageDir, { recursive: true })
      return rpcExtension({
        manifest,
        allows: allowedBy(manifest.uses),
        described,
        storageDir,
        launch: launchOf,
        refusal: (call, use) => refusalOf(manifest.name, call, use),
      })
    }
  }
  const url = `${pathToFileURL(join(dir, EXTENSION_MAIN)).href}?at=${at}`
  const extension: Extension | undefined = (await import(url)).default
  if (!extension || typeof extension !== 'object') throw new Error('main.mjs has no default export')
  checkLoaded(extension, manifest)
  // Off by default: with KOTHAR_EXTENSION_RPC=1 it runs behind the extension protocol, in this process for now
  // (docs/plans/out-of-process-extensions.md, step 2).
  return extensionProcesses
    ? inProcessExtension(extension, manifest, {
        allows: allowedBy(manifest.uses),
        storageDir,
        refusal: (call, use) => refusalOf(manifest.name, call, use),
      })
    : extension
}

// Whether the main.mjs in dir is still the one that was read.
function sameMain(dir: string, source: string) {
  try {
    return readFileSync(join(dir, EXTENSION_MAIN), 'utf8') === source
  } catch {
    return false
  }
}

// The checks a loaded extension passes before it runs: on its default export, or on its hello's description of it.
function checkLoaded(extension: Extension, manifest: ExtensionManifest) {
  if (extension.id !== manifest.id) throw new Error(`its id "${extension.id}" is not its manifest's "${manifest.id}"`)
  if (extension.settings?.some((s) => s.key === 'enabled')) throw new Error('"enabled" is not a setting key')
  checkIcons(extension)
  const unlisted = usesOf(extension).filter((use) => !manifest.uses.includes(use))
  if (unlisted.length) {
    throw new Error(`it uses ${unlisted.map((use) => `"${use}"`).join(', ')} without listing it in its manifest`)
  }
}

// What an installed version of an extension is, from its hello: kept in <garage>/extension-hellos/<id>.json by its
// files' time and contents, so Kothar starts no process at launch just to know it. Heard again when the files change.
const HELLOS_DIR = 'extension-hellos'
export async function describedOf(garage: string, id: string, at: string, hear: () => Promise<{ extension: Described<Extension> }>): Promise<Described<Extension>> {
  const file = join(garage, HELLOS_DIR, `${id}.json`)
  try {
    const kept = JSON.parse(readFileSync(file, 'utf8')) as { at?: string; extension?: Described<Extension> }
    if (kept.at === at && kept.extension && typeof kept.extension === 'object') return kept.extension
  } catch {
    // Not heard yet, or unreadable: hear it again.
  }
  const { extension } = await hear()
  try {
    mkdirSync(join(garage, HELLOS_DIR), { recursive: true })
    writeFileSync(file, `${JSON.stringify({ at, extension })}\n`)
  } catch (error) {
    console.error(`Couldn't keep what ${id} is: ${error instanceof Error ? error.message : error}`)
  }
  return extension
}

/** A community extension as the core keeps it: what's installed, the version running, and why it didn't load or start. */
export type CommunityEntry = { manifest: ExtensionManifest; item: InstalledItem; running?: string; starting?: true; loadError?: string; held?: string }

/** An extension that didn't load (off, or broken) as a stub with no hooks, so it can still be turned on or off. */
export const stubOf = ({ id, name, description }: ExtensionManifest): Extension => ({ id, name, description, enabledByDefault: false })
