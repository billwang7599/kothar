import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Extension } from '@kothar/extension-api'
import { antigravity } from './adapters/antigravity.ts'
import { claudeCode } from './adapters/claude-code.ts'
import { codex } from './adapters/codex.ts'
import { createFakeAdapter } from './adapters/fake.ts'
import { opencode } from './adapters/opencode.ts'
import { pi } from './adapters/pi.ts'
import { seedNewInstall } from './chat-store.ts'
import { cliAccessFiles, newCliToken, writeCliAccess } from './cli-access.ts'
import { openCore } from './core.ts'
import { enginePath } from './engine-path.ts'
import { defaultGarage } from './garage-path.ts'
import { loadCommunityExtensions, loadExtensions } from './extensions.ts'
import { caffeinateHold, type KeepAwakeHold } from './keep-awake.ts'
import { keepFromSandbox, keepListFromSandbox, localMachine } from './machine.ts'
import { FREEZE_LOG_FILE, FREEZE_LOG_TEMP } from './freeze-log.ts'
import { finishInterruptedInstalls } from './marketplace.ts'
import { retireCommunityCopies } from './moved-out.ts'
import { DEVICES_FILE, openRemoteAccess, type RemoteAccess } from './remote-access.ts'
import { startServer } from './server.ts'
import { publishedPorts, retireOldEntries, savePublishedPorts } from './tailscale.ts'
import type { Adapter, Machine } from './shared.ts'

/** What a brand-new install's permissions start as: the built-in Always ask profile. */
export const NEW_INSTALL_PROFILE = 'always-ask'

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
    // Files and folders of the host's that hold keys no agent may read (the desktop app's Session Storage): kept from
    // every sandbox while the core runs.
    secrets?: string[]
    // Run as a server other computers pair with (`kothar server run`, the service; also KOTHAR_SERVER=1): opens the
    // front door (remote-access.ts) even before any device is paired, so the CLI can make a pairing code.
    server?: boolean
    // The app version other computers are told (hello, /.well-known/kothar); read from the desktop package if absent.
    version?: string
    // Runs tailscale on a server whose port changed since it was shared (retireOldTailscale); tests pass a fake.
    tailscale?: Pick<Machine, 'run'>
  } = {},
) {
  const { env = process.env, home, machine = localMachine } = options
  // KOTHAR_UI_DIR: the built UI a server serves, so a phone can open it (runCoreProcess finds a packaged server's).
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
  finishInterruptedInstalls(garage)
  // Home, built in again: a copy installed from the Marketplace while it was out is uninstalled before it can load.
  if (!options.extensions) retireCommunityCopies(garage, extensions.map((extension) => extension.id))
  const community = options.extensions ? [] : await loadCommunityExtensions(
    garage,
    (id) => savedOn(garage, id),
    (id) => savedSwitch(garage, id),
  )
  const core = openCore({
    garage,
    adapters,
    defaultEngine,
    machine,
    extensions,
    brokenExtensions,
    community,
    ...(home && { home }),
    marketplaceUrl,
    githubToken,
    ...(options.restart && { restart: options.restart }),
    ...(options.openTerminal && { openTerminal: options.openTerminal }),
    ...(options.reveal && { reveal: options.reveal }),
    ...(options.keepAwake && { keepAwake: options.keepAwake }),
    ...(options.onlineRetryMs !== undefined && { onlineRetryMs: options.onlineRetryMs }),
  })
  if (engine) core.setEngineEnabled(engine, true)
  const work = envVar(env, 'WORK')
  if (work) core.setWorkFolder(work)
  await core.refreshEngines()
  const cliToken = newCliToken()
  const access = openAccess(garage, options.server || envVar(env, 'SERVER') === '1', options.version)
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
  })
  // Its token drives the core with no Origin, so no agent may read it: a sandboxed one could otherwise turn its own chat
  // to Allow all (cli-access.ts). The same for the file it's written through first, and what the host names.
  const { file: cliFile, temp: cliTemp } = cliAccessFiles(garage)
  // And what extensions keep (Extension.keepFromAgents), such as Browser's pairing code. The freeze log too
  // (freeze-log.ts), with the file it's trimmed through: it names chats in every space, which one space's agent has no
  // business seeing.
  const freezeLogs = [FREEZE_LOG_FILE, FREEZE_LOG_TEMP].map((name) => join(garage, name))
  const allowReads = [...[cliFile, cliTemp, ...freezeLogs, ...(options.secrets ?? [])].map(keepFromSandbox), keepListFromSandbox(core.extensionSecrets)]
  const removeCliAccess = writeCliAccess(garage, { port: server.port, token: cliToken, pid: process.pid })
  // In the background: a server start never waits on Tailscale.
  const retired = access
    ? retireOldTailscale(garage, server.port, access, options.tailscale ?? machine, home).catch((error: unknown) =>
        console.error(`Kothar couldn't check its old Tailscale address: ${error instanceof Error ? error.message : String(error)}`),
      )
    : Promise.resolve()
  // Sessions need the server's MCP address, so what was queued before the last quit runs only now.
  core.resume()
  return {
    core,
    garage,
    port: server.port,
    // The front door for other computers, when open (openAccess).
    access,
    // Settles once an old Tailscale entry (KOTHAR_PORT changed) is taken down, or there was none: tests wait on it.
    retired,
    uiUrl,
    token,
    openUrl: `${uiUrl}/#token=${encodeURIComponent(token)}`,
    close: async (force = false) => {
      removeCliAccess()
      for (const allow of allowReads) allow()
      await Promise.all([core.close(force), server.close()])
    },
  }
}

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

// Runs the core and restarts it in this process when asked (npm run dev): the old one stops every chat as quitting does,
// and the new one reads the settings and community extensions again on the same port and token, so the UI reconnects.
export async function runRestartable(start: (restart: () => void) => ReturnType<typeof startCore>) {
  let restarting: Promise<void> | undefined
  const restart = () => {
    restarting ??= (async () => {
      await kothar.close()
      kothar = await start(restart)
      console.log('Kothar restarted.')
    })().finally(() => (restarting = undefined))
  }
  let kothar = await start(restart)
  return { current: () => kothar, close: async (force = false) => kothar.close(force) }
}

// How long a SIGTERM waits for running turns to end on their own before stopping them as a second signal would, on
// Linux and for our macOS service. A service manager sends SIGTERM once and nobody is there to press Ctrl+C again;
// systemd and launchd SIGKILL after 90 s (TimeoutStopSec, ExitTimeOut), which skips the exit handler that stops engines,
// and turns can take up to the core's 60 s stop grace to end.
export const TERM_WAIT_MS = 10_000

/**
 * termWaitMs for closeOnSignals: on Linux always, on macOS only as our launchd service. `kothar` in a Mac terminal and
 * the desktop app keep waiting for running turns after a SIGTERM, as before.
 */
export function termWaitFor(platform: string, env: Record<string, string | undefined>, { stdoutIsTerminal = false }: { stdoutIsTerminal?: boolean } = {}) {
  if (platform !== 'linux' && !(platform === 'darwin' && runsAsService(env, { stdoutIsTerminal }))) return undefined
  return Number(env.KOTHAR_TERM_WAIT_MS) || TERM_WAIT_MS
}

/**
 * Stops the core on SIGINT, SIGTERM or SIGHUP: the first asks running turns to end, a second stops them, a third
 * exits at once. termWaitMs: after a SIGTERM, how long before it goes on as if a second signal came (none: it waits).
 */
export function closeOnSignals(close: (force?: boolean) => Promise<void>, { termWaitMs }: { termWaitMs?: number } = {}) {
  let signals = 0
  let termTimer: ReturnType<typeof setTimeout> | undefined
  const shutdown = async (signal?: string) => {
    signals++
    if (signals === 1) {
      console.log('Stopping engines… press Ctrl+C again to force quit.')
      if (signal === 'SIGTERM' && termWaitMs !== undefined) {
        termTimer = setTimeout(() => {
          console.log(`Turns still running after ${Math.round(termWaitMs / 1000)} s: stopping them.`)
          void shutdown()
        }, termWaitMs)
        termTimer.unref()
      }
      await close()
      process.exit(signals > 1 ? 1 : 0)
    }
    clearTimeout(termTimer)
    if (signals > 2) process.exit(1)
    console.log('Force quitting… press Ctrl+C again to quit now.')
    await close(true)
    process.exit(1)
  }
  // Engines sit in their own process groups, so a closed terminal's SIGHUP reaches only the core.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => void shutdown(signal))
}

/**
 * Whether this process runs under a service manager, whose log keeps its output (systemd's journal), so the window's
 * token must never be printed. Our own units set KOTHAR_SERVICE=1: always a service. systemd sets INVOCATION_ID and
 * JOURNAL_STREAM for every service, but a terminal started by one (GNOME Terminal is a systemd user service) passes them
 * on to its shells, so with stdout on a real terminal they don't count: a terminal isn't a log.
 */
export function runsAsService(env: Record<string, string | undefined>, { stdoutIsTerminal = false }: { stdoutIsTerminal?: boolean } = {}) {
  if (env.KOTHAR_SERVICE === '1') return true
  if (stdoutIsTerminal) return false
  return !!env.INVOCATION_ID || !!env.JOURNAL_STREAM
}

/**
 * The lines the core prints when it starts. The window's link carries its token, so it's printed only for a window
 * on this computer, from a terminal: never on a server (no window there; other computers pair instead) and never as a
 * service.
 */
export function startLines(kothar: { port: number; garage: string; openUrl: string }, { server, service }: { server: boolean; service: boolean }) {
  const lines = [`Kothar core on ws://127.0.0.1:${kothar.port} (main folder ${kothar.garage})`]
  if (server) lines.push('Pair a computer with: kothar server pair')
  else if (!service) lines.push(`Open ${kothar.openUrl}`)
  return lines
}

/**
 * The built UI a server serves to phones: KOTHAR_UI_DIR, else a packaged server's ui/ beside its extensions/
 * (stage-server.mjs), else this repo's packages/ui/dist once built. Undefined when there's none.
 */
export function serverUiDir(env: Record<string, string | undefined>): string | undefined {
  const extensions = envVar(env, 'EXTENSIONS_DIR')
  const candidates = [
    envVar(env, 'UI_DIR'),
    extensions && join(extensions, '..', 'ui'),
    fileURLToPath(new URL('../../ui/dist/', import.meta.url)),
  ]
  return candidates.find((dir): dir is string => !!dir && existsSync(join(dir, 'index.html')))
}

/** Runs the core in this process until a signal stops it: `node main.ts`, npm run dev, and `kothar server run`. */
export async function runCoreProcess({ server = false }: { server?: boolean } = {}) {
  try {
    // A service (systemd) starts the core with a short PATH; engines are found the same as from a terminal. Not on macOS,
    // whose app sets its PATH from the login shell.
    if (process.platform === 'linux') process.env.PATH = enginePath(process.env.PATH, homedir())
    const env = { ...process.env }
    const asServer = server || envVar(env, 'SERVER') === '1'
    if (asServer) {
      const ui = serverUiDir(env)
      if (ui) env.KOTHAR_UI_DIR = ui
    }
    // The UI must find the core again after a restart, so the token stays the same.
    env.KOTHAR_TOKEN ||= randomBytes(32).toString('base64url')
    const run = await runRestartable((restart) =>
      startCore({ env, restart, server: asServer, ...(process.platform === 'darwin' && { keepAwake: caffeinateHold }) }),
    )
    const stdoutIsTerminal = process.stdout.isTTY === true
    for (const line of startLines(run.current(), { server: asServer, service: runsAsService(env, { stdoutIsTerminal }) })) console.log(line)
    const termWaitMs = termWaitFor(process.platform, env, { stdoutIsTerminal })
    closeOnSignals(run.close, termWaitMs === undefined ? {} : { termWaitMs })
  } catch (error) {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  }
}

if (import.meta.main) await runCoreProcess()
