import { spawn } from 'node:child_process'
import { accessSync, constants, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Adapter, EngineInfo, EngineStatus, Machine } from '@kothar/core/shared'
import { CLOSED, connect, type Connection } from './client.ts'
import type { Io } from './commands.ts'

// kothar server engines [install <id…>]: which engines this server has, and installing one with its maker's own
// command (Adapter.install, the same one Settings → Engines shows), so there's one source. Kothar ships no engine:
// each comes from its maker, so it stays current and Kothar redistributes nothing.
//
// - The command is printed in full, and run only once the user says yes (or with --yes). Never with sudo.
// - npm's global folder is often the system's (/usr, root's): then npm installs into ~/.local instead
//   (NPM_CONFIG_PREFIX), whose bin/ the server already looks in (core engine-path.ts), so no sudo is needed.
// - Afterwards the running server is asked to look for engines again (engines.detect), so it finds the new one
//   without a restart. What it then reports is what's shown: that's what the service itself sees.

export type EngineTools = {
  // The engines Kothar offers (core main.ts registeredAdapters).
  adapters: Adapter[]
  // Where they're detected from this terminal, when the server isn't running: PATH as the server builds it.
  machine: Machine
  // Runs an install command with its output straight to this terminal; resolves its exit code.
  shell: (command: string, env: Record<string, string>) => Promise<number | null>
  // Asks a yes/no question in the terminal; undefined when there's none to ask in.
  confirm?: (question: string) => Promise<boolean>
  writable: (dir: string) => boolean
  home: string
  platform: NodeJS.Platform
  // The running server, if there is one, to see engines as it does.
  core: () => Promise<Connection | undefined>
  // How long to wait for the server to finish looking for engines.
  detectTimeoutMs?: number
}

const EXIT_OK = 0
const EXIT_FAILED = 1
const EXIT_USAGE = 2
// The server's look for engines can start each one (Antigravity has no other way to say if it's signed in).
const DETECT_TIMEOUT_MS = 90_000

const OS_NAMES: Partial<Record<NodeJS.Platform, string>> = { linux: 'Linux', darwin: 'macOS', win32: 'Windows' }
const osName = (platform: NodeJS.Platform) => OS_NAMES[platform] ?? platform

export const restartHint = (platform: NodeJS.Platform) =>
  platform === 'darwin' ? `launchctl kickstart -k gui/${process.getuid?.() ?? '$(id -u)'}/com.kothar.server` : 'systemctl --user restart kothar-server'

/** The engines this OS can install: an install command, for this OS. */
export const offered = (adapters: Adapter[], platform: NodeJS.Platform) =>
  adapters.filter((a) => a.install && (!a.installOn || a.installOn.includes(platform)))

const nameOf = (adapter: Adapter) => adapter.name ?? adapter.id

type Seen = Pick<EngineStatus, 'installed' | 'signedIn' | 'detail'>

export type Plan = { command: string; shown: string; env: Record<string, string>; needs: string[] }

/**
 * How the maker's command runs here. The programs it starts (npm; curl and bash) must be on PATH. An `npm install -g`
 * whose global folder this user can't write installs into ~/.local instead, never with sudo.
 */
export async function planInstall(adapter: Adapter, tools: Pick<EngineTools, 'machine' | 'writable' | 'home'>): Promise<Plan> {
  const command = adapter.install!
  if (/(^|[\s;|&(])sudo\b/.test(command)) throw new Error(`${nameOf(adapter)}'s install command asks for sudo, which Kothar never runs. Install it yourself, then run kothar server engines.`)
  const needs = [...new Set(command.split('|').map((part) => part.trim().split(/\s+/)[0]!).filter(Boolean))]
  const env: Record<string, string> = {}
  let shown = command
  if (/^npm\s+(install|i)\s+(-g|--global)\b/.test(command)) {
    const prefix = await tools.machine.run('npm', ['prefix', '-g'], { cwd: tools.home, timeoutMs: 30_000 }).catch(() => null)
    const folder = prefix?.code === 0 ? prefix.stdout.trim() : ''
    const target = folder && (existsSync(join(folder, 'lib', 'node_modules')) ? join(folder, 'lib', 'node_modules') : folder)
    if (!target || !tools.writable(target)) {
      env.NPM_CONFIG_PREFIX = join(tools.home, '.local')
      shown = `NPM_CONFIG_PREFIX=~/.local ${command}`
    }
  }
  return { command, shown, env, needs }
}

/** What's missing of the programs a plan starts, found with `command -v` on this PATH. */
async function missing(plan: Plan, machine: Machine, home: string) {
  const found = await Promise.all(
    plan.needs.map(async (program) => {
      const result = await machine.run('/bin/sh', ['-c', 'command -v "$1"', 'sh', program], { cwd: home, timeoutMs: 10_000 }).catch(() => null)
      return result?.code === 0 ? undefined : program
    }),
  )
  return found.filter((p): p is string => !!p)
}

/** Each engine's state as this terminal finds it, with PATH as the server builds it. */
async function detectHere(adapters: Adapter[], machine: Machine): Promise<Map<string, Seen>> {
  const seen = await Promise.all(
    adapters.map(async (a) => [a.id, await a.detect(machine).catch((): Seen => ({ installed: false, signedIn: false }))] as const),
  )
  return new Map(seen)
}

/** Asks the running server to look for engines again, and returns what it found for these. */
export async function detectOnServer(connection: Connection, ids: string[], timeoutMs: number): Promise<Map<string, EngineInfo>> {
  const found = new Map<string, EngineInfo>()
  await new Promise<void>((resolve) => {
    const timer = setTimeout(done, timeoutMs)
    const stop = connection.listen((message) => {
      if (message.type === 'error' && message.message === CLOSED) return done()
      if (message.type !== 'engine.updated') return
      const engine = message.engine
      if (!ids.includes(engine.id)) return
      found.set(engine.id, engine)
      if (ids.every((id) => found.has(id))) done()
    })
    function done() {
      clearTimeout(timer)
      stop()
      resolve()
    }
    connection.send({ type: 'engines.detect' })
  })
  return found
}

const stateText = (seen: Seen | undefined) =>
  !seen ? "didn't answer in time" : !seen.installed ? 'not installed' : `installed${seen.detail ? ` (${seen.detail})` : ''}, ${seen.signedIn ? 'signed in' : 'not signed in'}`

export async function runEngines(args: string[], values: { json?: boolean; yes?: boolean }, io: Io, tools: EngineTools): Promise<number> {
  const [verb, ...ids] = args
  if (verb === undefined) return list(io, tools, !!values.json)
  if (verb !== 'install') {
    io.stderr(`kothar server engines: unknown command "${verb}". Run kothar server --help.\n`)
    return EXIT_USAGE
  }
  return install(ids, io, tools, !!values.yes)
}

async function list(io: Io, tools: EngineTools, json: boolean) {
  const adapters = offered(tools.adapters, tools.platform)
  const ids = adapters.map((a) => a.id)
  const connection = await tools.core()
  let seen: Map<string, Seen>
  try {
    seen = connection ? await detectOnServer(connection, ids, tools.detectTimeoutMs ?? DETECT_TIMEOUT_MS) : await detectHere(adapters, tools.machine)
  } finally {
    connection?.close()
  }
  if (json) {
    const engines = adapters.map((a) => ({ id: a.id, name: nameOf(a), installed: !!seen.get(a.id)?.installed, signedIn: !!seen.get(a.id)?.signedIn, ...(seen.get(a.id)?.detail && { detail: seen.get(a.id)!.detail }), install: a.install }))
    io.stdout(JSON.stringify({ engines, checkedBy: connection ? 'server' : 'terminal' }) + '\n')
    return EXIT_OK
  }
  const idWidth = Math.max(...ids.map((id) => id.length))
  const nameWidth = Math.max(...adapters.map((a) => nameOf(a).length))
  const lines = [
    `Engines for ${osName(tools.platform)}${connection ? '' : " (Kothar's server isn't running, so checked from this terminal)"}:`,
    ...adapters.map((a) => `  ${a.id.padEnd(idWidth)}  ${nameOf(a).padEnd(nameWidth)}  ${stateText(seen.get(a.id))}`),
    '',
  ]
  const toInstall = adapters.filter((a) => !seen.get(a.id)?.installed)
  if (toInstall.length) lines.push(`Install with: kothar server engines install ${toInstall.map((a) => a.id).join(' ')}`)
  if (adapters.some((a) => seen.get(a.id)?.installed && !seen.get(a.id)?.signedIn)) lines.push('Sign in from Kothar on your Mac or phone: Settings → Engines.')
  io.stdout(lines.join('\n') + '\n')
  return EXIT_OK
}

async function install(ids: string[], io: Io, tools: EngineTools, yes: boolean) {
  const all = offered(tools.adapters, tools.platform)
  const usage = (text: string) => (io.stderr(`kothar server engines install: ${text}\n`), EXIT_USAGE)
  if (ids.length === 0) return usage(`name the engines to install: ${all.map((a) => a.id).join(', ')}.`)
  const picked: Adapter[] = []
  for (const id of new Set(ids)) {
    const adapter = all.find((a) => a.id === id)
    if (adapter) {
      picked.push(adapter)
      continue
    }
    const elsewhere = tools.adapters.find((a) => a.id === id && a.install)
    if (elsewhere) return usage(`${nameOf(elsewhere)} doesn't install on ${osName(tools.platform)}. This computer can have: ${all.map((a) => a.id).join(', ')}.`)
    return usage(`there's no engine "${id}". This computer can have: ${all.map((a) => a.id).join(', ')}.`)
  }
  if (!yes && !tools.confirm) return usage("there's no terminal to ask in. Add --yes to install without asking.")

  let failed = false
  const installed: Adapter[] = []
  const before = await detectHere(picked, tools.machine)
  for (const adapter of picked) {
    const name = nameOf(adapter)
    const was = before.get(adapter.id)
    if (was?.installed) {
      io.stdout(`${name} is already installed${was.detail ? ` (${was.detail})` : ''}.\n`)
      installed.push(adapter)
      continue
    }
    let plan: Plan
    try {
      plan = await planInstall(adapter, tools)
    } catch (error) {
      io.stderr(`${(error as Error).message}\n`)
      failed = true
      continue
    }
    const lacking = await missing(plan, tools.machine, tools.home)
    if (lacking.length) {
      io.stderr(`${name} needs ${lacking.join(' and ')} to install, and ${lacking.length > 1 ? "they aren't" : "it isn't"} here. Install ${lacking.length > 1 ? 'them' : 'it'}, then run: kothar server engines install ${adapter.id}\n`)
      failed = true
      continue
    }
    io.stdout(`\n${name}: its maker's install command${plan.env.NPM_CONFIG_PREFIX ? " (into ~/.local, as npm's global folder needs root)" : ''}:\n  ${plan.shown}\n`)
    if (!yes && !(await tools.confirm!(`Run it? [y/N] `))) {
      io.stdout(`Skipped ${name}.\n`)
      continue
    }
    const code = await tools.shell(plan.command, plan.env)
    if (code !== 0) {
      io.stderr(`${name}'s installer stopped with exit code ${code ?? 'none'}; its output is above. Kothar's server is fine without it. To try again: kothar server engines install ${adapter.id}\n`)
      failed = true
      continue
    }
    const after = (await detectHere([adapter], tools.machine)).get(adapter.id)
    if (!after?.installed) {
      io.stderr(`${name}'s installer finished, but Kothar can't find ${name} in the folders it looks in (~/.local/bin, npm's global folder, nvm, /usr/local/bin). Open a new terminal and check that its command runs, then: kothar server engines\n`)
      failed = true
      continue
    }
    io.stdout(`${name} is installed${after.detail ? ` (${after.detail})` : ''}.\n`)
    installed.push(adapter)
  }

  if (installed.length) {
    const connection = await tools.core()
    if (!connection) {
      io.stdout("\nKothar's server isn't running; it finds them when it starts.\n")
    } else {
      const timeoutMs = tools.detectTimeoutMs ?? DETECT_TIMEOUT_MS
      let seen: Map<string, EngineInfo>
      try {
        seen = await detectOnServer(connection, installed.map((a) => a.id), timeoutMs)
        // A "not installed" can come from a look the server began before the install finished (its own at startup,
        // when the installer has just started it), so it's asked once more before it's believed.
        const doubted = installed.filter((a) => seen.get(a.id)?.installed === false).map((a) => a.id)
        if (doubted.length) for (const [id, engine] of await detectOnServer(connection, doubted, timeoutMs)) seen.set(id, engine)
      } finally {
        connection.close()
      }
      const unseen = installed.filter((a) => !seen.get(a.id)?.installed)
      if (unseen.length) {
        io.stderr(`\nThe running server doesn't see ${unseen.map(nameOf).join(' or ')} yet. Restart it to look again: ${restartHint(tools.platform)}\n`)
        failed = true
      }
      const toSignIn = installed.filter((a) => seen.get(a.id)?.installed && !seen.get(a.id)?.signedIn)
      if (toSignIn.length) io.stdout(`\nNext, sign in to ${toSignIn.map(nameOf).join(' and ')} from Kothar on your Mac or phone: Settings → Engines.\n`)
    }
  }
  return failed ? EXIT_FAILED : EXIT_OK
}

/** The real tools: the core's adapters and machine, a shell on this terminal, and the running server. */
export async function realEngineTools(garage: string): Promise<EngineTools> {
  const [{ registeredAdapters }, { localMachine }, { enginePath }] = await Promise.all([
    import('@kothar/core/main'),
    import('@kothar/core/machine'),
    import('@kothar/core/engine-path'),
  ])
  const home = homedir()
  // The folders the server looks in, as `kothar server run` builds its PATH.
  process.env.PATH = enginePath(process.env.PATH, home)
  const interactive = process.stdin.isTTY === true && process.stdout.isTTY === true
  return {
    // Only what Kothar offers: never the fake engine, even under KOTHAR_DEV.
    adapters: registeredAdapters({}),
    machine: localMachine,
    home,
    platform: process.platform,
    writable: (dir) => {
      try {
        accessSync(dir, constants.W_OK)
        return true
      } catch {
        return false
      }
    },
    shell: (command, env) =>
      new Promise((resolve) => {
        const child = spawn('/bin/sh', ['-c', command], { cwd: home, env: { ...process.env, ...env }, stdio: 'inherit' })
        child.on('error', () => resolve(null))
        child.on('exit', (code) => resolve(code))
      }),
    ...(interactive && {
      confirm: async (question: string) => {
        const { createInterface } = await import('node:readline/promises')
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        try {
          return /^y(es)?$/i.test((await rl.question(question)).trim())
        } finally {
          rl.close()
        }
      },
    }),
    core: () => connect(garage).catch(() => undefined),
  }
}
