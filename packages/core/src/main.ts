import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Extension } from '@kothar/extension-api'
import { antigravity } from './adapters/antigravity.ts'
import { claudeCode } from './adapters/claude-code.ts'
import { codex } from './adapters/codex.ts'
import { createFakeAdapter } from './adapters/fake.ts'
import { opencode } from './adapters/opencode.ts'
import { pi } from './adapters/pi.ts'
import { seedNewInstall } from './settings-file.ts'
import { newCliToken, writeCliAccess } from './cli-access.ts'
import { holdAndReadLogs, openCore } from './core.ts'
import { defaultGarage } from './garage-path.ts'
import type { ExtensionErrors } from './extension-errors.ts'
import { loadCommunityExtensions } from './community-import.ts'
import { loadExtensions } from './extensions.ts'
import type { KeepAwakeHold } from './keep-awake.ts'
import { keepFromSandbox, keepListFromSandbox } from './kept-paths.ts'
import { headlessMachine, localMachine } from './machine.ts'
import { moveOldFreezeLog } from './freeze-log.ts'
import { installedExtensions } from './installed-items.ts'
import { finishUpdates } from './kept-version.ts'
import { retireCommunityCopies } from './moved-out.ts'
import { openPrivateFolder } from './private-folder.ts'
import { DEVICES_FILE, openRemoteAccess, type RemoteAccess } from './remote-access.ts'
import { startServer } from './server.ts'
import { publishedPorts, retireOldEntries, savePublishedPorts } from './tailscale.ts'
import type { Adapter, Machine } from './shared.ts'

/** What a brand-new install's permissions start as: agents work freely in their space, sandboxed, and ask beyond it. */
export const NEW_INSTALL_PROFILE = 'allow-within-space'

export { ALREADY_RUNNING } from './garage-lock.ts'

const ENGINES: Adapter[] = [claudeCode, codex, opencode, antigravity]
// Engines Kothar keeps the code and tests for but doesn't offer. pi is hidden for now (docs/decisions.md): to bring it
// back, put it in ENGINES again; its chats and settings already moved to Claude Code (retired-engines.ts) stay there.
export const HIDDEN_ENGINES: Adapter[] = [pi]
const STOCK_EXTENSIONS_DIR = fileURLToPath(new URL('../../../extensions/', import.meta.url))

export function envVar(env: Record<string, string | undefined>, name: string): string | undefined {
  return env[`KOTHAR_${name}`]
}

export { defaultGarage } from './garage-path.ts'

/**
 * The engines Kothar offers. The fake engine (scripted replies, no model) is for development and tests only: it's
 * registered when KOTHAR_DEV is set (npm run dev sets it) or KOTHAR_ENGINE names it, never in the packaged app. It
 * takes Kothar's MCP server like a real engine, so plans and subagents can be tried with it.
 */
export function registeredAdapters(env: Record<string, string | undefined>): Adapter[] {
  const fake = envVar(env, 'DEV') || envVar(env, 'ENGINE') === 'fake'
  return fake ? [...ENGINES, createFakeAdapter(undefined, undefined, { steering: true, kotharMcp: true })] : ENGINES
}

let strayRejectionsLogged = false
/**
 * A promise nobody awaited that rejects would otherwise end the whole core (Node's default), cutting off every window
 * and running turn. One stray failure is logged instead. Installed once per process, however many cores start.
 */
export function keepRunningOnStrayRejections(log: (...args: unknown[]) => void = console.error) {
  if (strayRejectionsLogged) return
  strayRejectionsLogged = true
  process.on('unhandledRejection', (reason) => log('Kothar: a background step failed and was skipped:', reason))
}

export async function startCore(
  options: {
    env?: Record<string, string | undefined>
    uiDir?: string
    adapters?: Adapter[]
    extensions?: Extension[]
    machine?: Machine
    // The user's home folder: where the garage is found, and what the core treats as home. Tests pass their own.
    home?: string
    // Where the built-in extensions are: the repo's extensions/ unless a packaged app ships them elsewhere.
    extensionsDir?: string
    // How this host restarts Kothar; see openCore's restart.
    restart?: () => void
    // Tests pass a stub, so no terminal really opens.
    openTerminal?: (dir: string, choice?: string) => Promise<void>
    // Shows a path in Finder; the desktop app passes Electron's, tests a stub.
    reveal?: (path: string) => Promise<void>
    // The built-in permission profile a new install starts on; null starts on the bare defaults (tests).
    startProfile?: string | null
    // Keeps the computer awake while agents work (keep-awake.ts). The desktop app passes Electron's powerSaveBlocker,
    // npm run dev on a Mac caffeinate; tests pass nothing, so nothing holds.
    keepAwake?: KeepAwakeHold
    // After a network error, the first wait before a retry (openCore's onlineRetryMs); tests pass a short one.
    onlineRetryMs?: number
    // Folders of the host's that hold keys no agent may read (the desktop app's own): kept from every sandbox while the
    // core runs.
    secrets?: string[]
    // Run as a server other computers pair with (`kothar server run`, the service; also KOTHAR_SERVER=1): opens the
    // front door (remote-access.ts) even before any device is paired, so the CLI can make a pairing code.
    server?: boolean
    // The app version other computers are told (hello, /.well-known/kothar); read from the desktop package if absent.
    version?: string
    // Runs tailscale on a server whose port changed since it was shared (retireOldTailscale); tests pass a fake.
    tailscale?: Pick<Machine, 'run'>
    // Settles once the environment's PATH is the user's own, for a host that has to ask for it (the desktop app): nothing
    // that runs a program, and no community extension, starts before.
    path?: Promise<unknown>
    // Aborted when the host is told to quit before the core is up: what has started stops, and startCore rejects.
    signal?: AbortSignal
    // Tells a community extension's uncaught error from Kothar's own, for the host's stopOnUnexpectedErrors.
    extensionErrors?: ExtensionErrors
  } = {},
) {
  const { env = process.env, home } = options
  const asServer = options.server || envVar(env, 'SERVER') === '1'
  // No one is at a browser on a server, so engines that can sign in with a one-time code do (Machine.headless).
  const machine = asServer ? headlessMachine(options.machine ?? localMachine) : (options.machine ?? localMachine)
  // KOTHAR_UI_DIR: the built UI a server serves, so a phone can open it (core-process.ts finds a packaged server's).
  const uiDir = options.uiDir ?? envVar(env, 'UI_DIR')
  keepRunningOnStrayRejections()
  const adapters = options.adapters ?? registeredAdapters(env)
  // KOTHAR_EXTENSIONS_DIR: where a packaged server keeps them (its launcher sets it).
  const extensionsDir = options.extensionsDir ?? envVar(env, 'EXTENSIONS_DIR') ?? STOCK_EXTENSIONS_DIR
  const { extensions, brokenExtensions } = options.extensions ? { extensions: options.extensions, brokenExtensions: [] } : await loadExtensions(extensionsDir)
  const port = Number(envVar(env, 'PORT') ?? 4317)
  const garage = envVar(env, 'GARAGE') ?? defaultGarage(home, process.platform, env)
  const uiUrl = uiDir ? `http://127.0.0.1:${port}` : (envVar(env, 'UI_ORIGIN') ?? 'http://localhost:4318')
  const token = envVar(env, 'TOKEN') || randomBytes(32).toString('base64url')
  if (options.startProfile !== null) seedNewInstall(garage, options.startProfile ?? NEW_INSTALL_PROFILE, extensions)

  const engine = envVar(env, 'ENGINE')
  const defaultEngine = engine ?? adapters[0]?.id ?? ''
  const marketplaceUrl = envVar(env, 'MARKETPLACE_URL')
  const githubToken = envVar(env, 'GITHUB_TOKEN')
  // A Marketplace install or update cut off by a quit or crash is finished before anything reads what's installed.
  finishUpdates(garage)
  // Home, built in again: a copy installed from the Marketplace while it was out is uninstalled before it can load.
  if (!options.extensions) retireCommunityCopies(garage, extensions.map((extension) => extension.id))
  const { extensionErrors, signal } = options
  // The chats' logs, the longest read of a start, come first: they need nothing the host may still be waiting for (path).
  const { logs, release } = await holdAndReadLogs(garage, signal)
  let core: ReturnType<typeof openCore>
  try {
    await options.path
    signal?.throwIfAborted()
    extensionErrors?.watch(installedExtensions(garage).flatMap(({ manifest: { id, name }, dir }) => (savedOn(garage, id) ? [{ id, name, dir }] : [])))
    const community = options.extensions ? [] : await loadCommunityExtensions(
      garage,
      (id) => savedOn(garage, id),
      (id) => savedSwitch(garage, id),
      { version: options.version ?? appVersion(), ...(signal && { quit: signal }) },
    )
    // Here and below: a turn of the event loop between the longer steps, so the desktop app's window keeps its frames.
    await nextEventLoopTurn()
    signal?.throwIfAborted()
    core = openCore({
      garage,
      logs,
      adapters,
      defaultEngine,
      machine,
      extensions,
      firstSpace: true,
      brokenExtensions,
      community,
      ...(home && { home }),
      marketplaceUrl,
      githubToken,
      ...(extensionErrors && { watchExtension: (extension) => extensionErrors.watch([extension]) }),
      ...(options.restart && { restart: options.restart }),
      ...(options.openTerminal && { openTerminal: options.openTerminal }),
      ...(options.reveal && { reveal: options.reveal }),
      ...(options.keepAwake && { keepAwake: options.keepAwake }),
      ...(options.onlineRetryMs !== undefined && { onlineRetryMs: options.onlineRetryMs }),
    })
  } finally {
    // The core holds the main folder for itself by now, unless it didn't open.
    release()
  }
  extensionErrors?.showWith(core.extensionFailed)
  if (engine) core.setEngineEnabled(engine, true)
  const work = envVar(env, 'WORK')
  if (work) core.setWorkFolder(work)
  // Asking every engine takes as long as the slowest one, so a start waits only for those it can't go by the last answer
  // of (engine-status.ts unsure), and a quit waits for none.
  await nextEventLoopTurn()
  const engines = core.askEngines()
  await (signal ? Promise.race([engines.known, aborted(signal)]) : engines.known)
  await nextEventLoopTurn()
  if (signal?.aborted) {
    await core.close(true)
    signal.throwIfAborted()
  }
  const cliToken = newCliToken()
  const access = openAccess(garage, asServer, options.version)
  const server = await startServer({
    core,
    port,
    uiOrigin: uiUrl,
    token,
    uiDir,
    cliToken,
    ...(access && { access }),
    // Settings → Paired devices: opens the front door on demand, and shares on Tailscale (phone-access.ts).
    phone: {
      open: () => openRemoteAccess({ garage, app: options.version ?? appVersion(), name: hostname() }),
      tailscale: { machine: options.tailscale ?? machine, cwd: home ?? homedir() },
      garage,
    },
  }).catch(async (error: unknown) => {
    // Its port is taken: what the core started stops, and the main folder is free again.
    await core.close(true)
    throw error
  })
  // No agent may read the core's private folder: the CLI's token in it drives the core with no Origin, so a sandboxed one
  // could turn its own chat to Allow all (private-folder.ts). Nor what the host names, nor what extensions keep
  // (Extension.keepFromAgents), such as Browser's pairing code.
  const folders = [openPrivateFolder(garage), ...(options.secrets ?? [])]
  moveOldFreezeLog(garage)
  const allowReads = [...folders.map((path) => keepFromSandbox(path, { folder: true })), keepListFromSandbox(core.extensionSecrets)]
  const removeCliAccess = writeCliAccess(garage, { port: server.port, token: cliToken, pid: process.pid })
  // In the background: a server start never waits on Tailscale.
  const retired = access
    ? retireOldTailscale(garage, server.port, access, options.tailscale ?? machine, home).catch((error: unknown) =>
        console.error(`Kothar couldn't check its old Tailscale address: ${error instanceof Error ? error.message : String(error)}`),
      )
    : Promise.resolve()
  // Sessions need the server's MCP address, and an engine that answered in this run, so what was queued before the last
  // quit runs only now.
  const resumed = engines.answered.then(
    () => {
      if (!signal?.aborted) core.resume()
    },
    (error: unknown) => console.error('Kothar could not take in what the engines answered:', error),
  )
  return {
    core,
    garage,
    port: server.port,
    // The front door for other computers, when open (openAccess).
    access,
    // Settles once an old Tailscale entry (KOTHAR_PORT changed) is taken down, or there was none: tests wait on it.
    retired,
    // Settles once every engine has answered and what waited for that runs: tests wait on it.
    resumed,
    uiUrl,
    token,
    // What opens this core: never written to a log (stopOnUnexpectedErrors).
    secrets: [token, cliToken],
    openUrl: `${uiUrl}/#token=${encodeURIComponent(token)}`,
    close: async (force = false) => {
      removeCliAccess()
      for (const allow of allowReads) allow()
      await Promise.all([core.close(force), server.close()])
    },
  }
}

const aborted = (signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) resolve()
    else signal.addEventListener('abort', () => resolve(), { once: true })
  })

/**
 * The front door for other computers (remote-access.ts), opened only on a server or once a device has been paired with
 * this main folder (devices.json exists). Otherwise it stays shut and the core is exactly what it was without it: no
 * pairing route, no device origin, nothing read but one missing file. (Imported statically: the desktop build bundles
 * the core into one file, which a dynamic import would split.)
 */
function openAccess(garage: string, server: boolean | undefined, version: string | undefined): RemoteAccess | undefined {
  if (!server && !existsSync(join(garage, DEVICES_FILE))) return undefined
  const access = openRemoteAccess({ garage, app: version ?? appVersion(), name: hostname() })
  if (access.damaged) console.error(`Kothar: ${access.damaged} No other computer can connect until it's fixed or moved.`)
  return access
}

/**
 * On a server shared on Tailscale with another core port before (KOTHAR_PORT changed), takes the old entry down: left
 * up, it sends Kothar's visitors, device tokens included, to whatever listens on that port next. It isn't shared again
 * by itself: the user runs expose. Runs tailscale only when tailscale.json names a port other than this one.
 */
async function retireOldTailscale(garage: string, port: number, access: RemoteAccess, machine: Pick<Machine, 'run'>, home = homedir()) {
  const old = publishedPorts(garage).filter((p) => p !== port)
  if (old.length === 0) return
  const result = await retireOldEntries({ machine, cwd: home }, { corePort: port, oldCorePorts: old })
  const failed = (failure: { message: string }) =>
    console.error(`Kothar's port changed from ${old.join(', ')} to ${port}, and its old Tailscale address couldn't be taken down: ${failure.message}`)
  if (!result.ok) return failed(result.failure)
  // Only what this clean-up handled: an expose that ran meanwhile saved the new port and its address, and they stay.
  // An address whose entry came down is forgotten even when a later one failed.
  const live = new Set(result.live)
  for (const origin of access.publicOrigins()) {
    if (result.removed.includes(Number(new URL(origin).port || 443)) && !live.has(origin)) access.setPublicOrigin(origin, false)
  }
  // The old ports stay saved, so the next start tries what's left again.
  if (result.failure) return failed(result.failure)
  savePublishedPorts(garage, publishedPorts(garage).filter((p) => !old.includes(p)))
  if (result.removed.length) {
    console.log(`Kothar's port changed from ${old.join(', ')} to ${port}, so its old Tailscale address was taken down. Share it again: kothar server expose --tailscale`)
  }
}

// The version the desktop app ships as (packages/desktop/package.json), the one number Kothar releases under. A
// packaged server (npm run package:server) has it in VERSION, beside lib/ where the bundle runs from.
export function appVersion(): string {
  try {
    const { version } = JSON.parse(readFileSync(new URL('../../desktop/package.json', import.meta.url), 'utf8'))
    if (typeof version === 'string') return version
  } catch {}
  try {
    return readFileSync(new URL('../VERSION', import.meta.url), 'utf8').trim() || '0.0.0'
  } catch {
    return '0.0.0'
  }
}

// Whether settings.json has community extensions on and this one turned on, read before the core opens so only
// extensions that are on get imported.
export function savedOn(garage: string, id: string) {
  return savedSettings(garage)?.communityExtensions === true && savedSwitch(garage, id)
}

// The extension's own switch in settings.json, whatever the Community extensions switch says.
export function savedSwitch(garage: string, id: string) {
  return savedSettings(garage)?.extensions?.[id]?.enabled === true
}

function savedSettings(garage: string) {
  try {
    return JSON.parse(readFileSync(join(garage, 'settings.json'), 'utf8'))
  } catch {
    return undefined
  }
}
