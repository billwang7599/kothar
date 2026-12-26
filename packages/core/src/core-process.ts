// The core as a process of its own (npm run dev, `kothar server run`): its start-up lines, its restart in place, and how
// it ends, on a signal or an unexpected error. The desktop app runs startCore (main.ts) in its own process instead.
import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { enginePath } from './engine-path.ts'
import { openExtensionErrors } from './extension-errors.ts'
import { caffeinateHold } from './keep-awake.ts'
import { envVar, startCore } from './main.ts'
import { stopOnUnexpectedErrors } from './unexpected-errors.ts'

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
      // A plain quit is 0, or 1 when an unexpected error was already ending Kothar (process.exitCode).
      process.exit(signals > 1 ? 1 : (process.exitCode ?? 0))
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

/** Runs the core in this process until a signal stops it: `node core-process.ts`, npm run dev, and `kothar server run`. */
export async function runCoreProcess({ server = false }: { server?: boolean } = {}) {
  try {
    const asServer = server || envVar(process.env, 'SERVER') === '1'
    // A service (systemd, launchd) starts the core with a short PATH; engines are found the same as from a terminal. Not
    // for npm run dev on a Mac, which has the terminal's own.
    if (process.platform === 'linux' || asServer) process.env.PATH = enginePath(process.env.PATH, homedir())
    const env = { ...process.env }
    if (asServer) {
      const ui = serverUiDir(env)
      if (ui) env.KOTHAR_UI_DIR = ui
    }
    // The UI must find the core again after a restart, so the token stays the same.
    env.KOTHAR_TOKEN ||= randomBytes(32).toString('base64url')
    let run: Awaited<ReturnType<typeof runRestartable>> | undefined
    const secrets = () => run?.current().secrets ?? [env.KOTHAR_TOKEN!]
    const extensionErrors = openExtensionErrors({ secrets })
    stopOnUnexpectedErrors({ stop: () => run?.close(true), carriesOn: extensionErrors.carriesOn, secrets })
    run = await runRestartable((restart) =>
      startCore({ env, restart, server: asServer, extensionErrors, ...(process.platform === 'darwin' && { keepAwake: caffeinateHold }) }),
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
