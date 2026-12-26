import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import { readCliAccess } from '@kothar/core/cli-access'
import { enginePath } from '@kothar/core/engine-path'
import { share, stopSharing, type ShareDeps, type ShareFailure } from '@kothar/core/share-on-tailscale'
import type { AccessReply, AccessRequest, DeviceInfo, KotharDescriptor, Machine } from '@kothar/core/shared'
import { publishedCore, publishedPorts, type TailscaleOptions } from '@kothar/core/tailscale'
import { CliError, CLOSED, connect, garageOf, type Connection } from './client.ts'
import type { Io } from './commands.ts'
import { realEngineTools, runEngines, type EngineTools } from './server-engines.ts'

// kothar server …: run Kothar as a server other computers pair with, and look after who may connect. Every command
// but run and engines (server-engines.ts) asks the running core over its socket (cli.json's token, no Origin), since the
// core is the only writer of devices.json and tailscale.json and the only one that can cut off a signed-out computer's
// live connection. expose and unexpose run tailscale in this process, by the same policy as the window's switch (core
// share-on-tailscale.ts).
//
// Secrets: the window's token, the CLI's token and device tokens are never printed, logged or put in an argument. The
// one exception is `pair --issue --json`, which prints the new device token on stdout, for the Mac that ran it over
// SSH (the Mac reads it from the ssh pipe; nothing else sees it). Pairing codes are printed: that's what they're for,
// and each works once, for 10 minutes.

export const SERVER_HELP = `kothar server: run Kothar on this computer for your other computers to use.

Usage:
  kothar server run                     start Kothar as a server here (the service runs this)
  kothar server status [--json]         version, address, paired computers, Tailscale
  kothar server pair                    a one-time code to add a computer over Tailscale
  kothar server devices [--json]        the computers paired with this server
  kothar server revoke <id>             sign a computer out at once
  kothar server expose --tailscale [--port N]
                                        share Kothar on your own Tailscale network (https)
  kothar server unexpose                stop sharing it there; nothing else in Tailscale changes
  kothar server engines [--json]        the engines here: installed, signed in
  kothar server engines install <id…> [--yes]
                                        install engines with their makers' own commands
                                        (shown first; asks before each unless --yes)

Over SSH you need no code: the Mac app pairs through your SSH login.
`

const EXIT_OK = 0
const EXIT_FAILED = 1
const EXIT_USAGE = 2

// What a server says when no core answers, instead of the desktop's "Open Kothar first".
export const SERVER_NOT_RUNNING = "Kothar isn't running on this computer. Start it with: kothar server run (or start the kothar-server service)."
const NOT_A_SERVER = "This Kothar isn't running as a server. Quit it, then start it with: kothar server run."
// A core from before access.sharing.*, still running after an update. Nothing was changed.
const OLDER_CORE = "The Kothar running here is older than this command. Restart it (or the kothar-server service), then try again."
// --name-stdin's JSON line: a name is at most 100 characters (remote-access.ts), so 1 KB is plenty.
export const NAME_STDIN_LIMIT = 1024
// How long a request to the running core may take.
const ASK_TIMEOUT_MS = 15_000

type Options = Record<string, { type: 'boolean' | 'string' }>
const SUBCOMMANDS: Record<string, { options: Options; positionals: [number, number] }> = {
  run: { options: {}, positionals: [0, 0] },
  status: { options: { json: { type: 'boolean' } }, positionals: [0, 0] },
  pair: { options: { issue: { type: 'boolean' }, json: { type: 'boolean' }, 'name-stdin': { type: 'boolean' } }, positionals: [0, 0] },
  devices: { options: { json: { type: 'boolean' } }, positionals: [0, 0] },
  revoke: { options: {}, positionals: [1, 1] },
  expose: { options: { tailscale: { type: 'boolean' }, port: { type: 'string' } }, positionals: [0, 0] },
  unexpose: { options: {}, positionals: [0, 0] },
  engines: { options: { json: { type: 'boolean' }, yes: { type: 'boolean' } }, positionals: [0, Infinity] },
}

export type ServerIo = Io & {
  // Reads stdin up to `limit` bytes plus one, so a caller can tell it was longer (pair --name-stdin).
  stdin?: (limit: number) => Promise<string>
  // Runs tailscale; tests pass a fake. Defaults to the real one, found where the server finds it.
  tailscale?: Pick<Machine, 'run'>
  // Starts the core in this process (server run); tests pass a stub.
  runCore?: () => Promise<void>
  platform?: NodeJS.Platform
  // What kothar server engines installs and detects with; tests pass fakes.
  engineTools?: (garage: string) => Promise<EngineTools>
}

export async function runServer(argv: string[], io: ServerIo): Promise<number> {
  const [sub, ...rest] = argv
  if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
    io.stdout(SERVER_HELP)
    return sub ? EXIT_OK : EXIT_USAGE
  }
  const spec = SUBCOMMANDS[sub]
  if (!spec) {
    io.stderr(`kothar server: unknown command "${sub}". Run kothar server --help.\n`)
    return EXIT_USAGE
  }
  let values: Record<string, string | boolean | undefined>
  let positionals: string[]
  try {
    ;({ values, positionals } = parseArgs({ args: rest, options: spec.options, allowPositionals: true, strict: true }) as {
      values: Record<string, string | boolean | undefined>
      positionals: string[]
    })
  } catch (error) {
    io.stderr(`kothar server ${sub}: ${(error as Error).message}\n`)
    return EXIT_USAGE
  }
  const [min, max] = spec.positionals
  if (positionals.length < min || positionals.length > max) {
    io.stderr(`kothar server ${sub}: wrong number of arguments. Run kothar server --help.\n`)
    return EXIT_USAGE
  }
  const usage = (text: string) => (io.stderr(`kothar server ${sub}: ${text}\n`), EXIT_USAGE)
  if (sub === 'pair' && values.issue && !values.json) return usage('--issue prints a device token, so it needs --json (it is for the Mac app).')
  if (sub === 'pair' && !values.issue && (values.json || values['name-stdin'])) return usage('--json and --name-stdin go with --issue.')
  let port: number | undefined
  if (sub === 'expose' && values.port !== undefined) {
    port = Number(values.port)
    if (!Number.isInteger(port) || port < 1 || port > 65535) return usage('--port takes a whole number from 1 to 65535.')
  }

  if (sub === 'run') {
    await (io.runCore ?? defaultRunCore)()
    return EXIT_OK
  }
  // expose without --tailscale runs nothing: Kothar touches Tailscale only when asked by name.
  if (sub === 'expose' && !values.tailscale) {
    io.stdout(EXPOSE_CHOICES)
    return EXIT_OK
  }

  const garage = garageOf(io.env)
  // Works with the server stopped too: engines can be installed before it first starts.
  if (sub === 'engines') {
    if (values.json && positionals[0] === 'install') return usage('--json goes with the list, not install.')
    if (values.yes && positionals[0] !== 'install') return usage('--yes goes with install.')
    return runEngines(positionals, { json: !!values.json, yes: !!values.yes }, io, await (io.engineTools ?? realEngineTools)(garage))
  }
  // Read the name before connecting, so a Mac that sends nothing doesn't hold a socket open.
  let name = ''
  if (sub === 'pair' && values['name-stdin']) {
    try {
      name = await readName(io)
    } catch (error) {
      return usage((error as Error).message)
    }
  }
  let connection: Connection | undefined
  try {
    connection = await connect(garage, SERVER_NOT_RUNNING)
    const ask = asker(connection)
    switch (sub) {
      case 'pair':
        return values.issue ? await issue(ask, io, name) : await pair(ask, io)
      case 'devices':
        return await devices(ask, io, !!values.json)
      case 'revoke':
        return await revoke(ask, io, positionals[0]!)
      case 'status':
        return await status(ask, io, garage, !!values.json)
      case 'expose':
        return await expose(ask, io, port)
      case 'unexpose':
        return await unexpose(ask, io)
    }
    return EXIT_USAGE
  } catch (error) {
    io.stderr(`kothar server ${sub}: ${error instanceof Error ? error.message : String(error)}\n`)
    return error instanceof CliError ? error.code : EXIT_FAILED
  } finally {
    connection?.close()
  }
}

const EXPOSE_CHOICES = `Kothar stays on this computer only (127.0.0.1). Two ways for your Mac to reach it:

  Over SSH (nothing to set up here): in Kothar on your Mac, add this computer
  over SSH with the login you already use.

  Over Tailscale: run  kothar server expose --tailscale
  It shares Kothar on your own Tailscale network only, never the internet.
`

async function defaultRunCore() {
  const { runCoreProcess } = await import('@kothar/core/core-process')
  await runCoreProcess({ server: true })
  // The core keeps the process alive until a signal stops it (closeOnSignals exits).
  await new Promise(() => {})
}

// One JSON line, {"name":"…"}, from stdin. Empty stdin gives the default name.
async function readName(io: ServerIo): Promise<string> {
  const text = io.stdin ? await io.stdin(NAME_STDIN_LIMIT) : ''
  if (Buffer.byteLength(text) > NAME_STDIN_LIMIT) throw new Error(`--name-stdin takes one JSON line of at most ${NAME_STDIN_LIMIT} bytes.`)
  const line = text.trim()
  if (!line) return ''
  let json: unknown
  try {
    json = JSON.parse(line)
  } catch {
    throw new Error('--name-stdin takes one JSON line such as {"name":"My Mac"}.')
  }
  const name = (json as { name?: unknown })?.name
  if (typeof name !== 'string') throw new Error('--name-stdin takes one JSON line such as {"name":"My Mac"}.')
  return name
}

type Ask = <T extends AccessReply['type']>(request: AccessRequest, expect: T) => Promise<Extract<AccessReply, { type: T }>>

// Sends one access.* request and waits for its reply, which comes to this socket only.
function asker(connection: Connection): Ask {
  // Once the core is gone every request fails at once, so expose can undo without waiting for a time-out.
  let closed = false
  connection.listen((message) => void (closed ||= message.type === 'error' && message.message === CLOSED))
  return (request, expect) =>
    new Promise((resolve, reject) => {
      if (closed) return reject(new CliError(CLOSED))
      const timer = setTimeout(() => (stop(), reject(new CliError("Kothar didn't answer in time."))), ASK_TIMEOUT_MS)
      const stop = connection.listen((message) => {
        const reply = message as unknown as AccessReply | { type: 'error'; message: string }
        if (reply.type === 'error') {
          // A core without the front door (the desktop app with nothing paired) doesn't know access.* at all.
          if (reply.message.includes(`"${request.type}"`)) done(() => reject(new CliError(NOT_A_SERVER)))
          else if (reply.message === CLOSED) done(() => reject(new CliError(reply.message)))
          return
        }
        if (reply.type === 'access.error') return done(() => reject(new CliError(reply.message)))
        if (reply.type === expect) done(() => resolve(reply as Extract<AccessReply, { type: typeof expect }>))
      })
      const done = (then: () => void) => {
        clearTimeout(timer)
        stop()
        then()
      }
      connection.send(request as never)
    })
}

async function pair(ask: Ask, io: Io) {
  const { code, expiresAt } = await ask({ type: 'access.pairing.create' }, 'access.pairing')
  const { publicOrigins } = await ask({ type: 'access.devices.list' }, 'access.devices')
  const lines = [
    `Pairing code: ${code}`,
    `It works once, until ${clock(expiresAt)} (10 minutes).`,
    '',
    publicOrigins.length
      ? `On your Mac, add this computer over Tailscale at ${publicOrigins[0]}/ and enter the code.\nOn a phone or tablet, open ${publicOrigins[0]}/ (on iPhone or iPad, add it to the Home Screen first and open it there), then enter the code.`
      : 'Codes are for Tailscale, which isn\'t set up here yet: run kothar server expose --tailscale first.',
    'Over SSH no code is needed: add this computer over SSH with your usual login.',
  ]
  io.stdout(lines.join('\n') + '\n')
  return EXIT_OK
}

// Over SSH: a device token straight away, for the Mac that ran this. JSON on stdout only.
async function issue(ask: Ask, io: Io, name: string) {
  const { token, deviceId } = await ask({ type: 'access.device.issue', name }, 'access.device.issued')
  io.stdout(JSON.stringify({ token, deviceId }) + '\n')
  return EXIT_OK
}

async function devices(ask: Ask, io: Io, json: boolean) {
  const reply = await ask({ type: 'access.devices.list' }, 'access.devices')
  if (json) {
    io.stdout(JSON.stringify({ devices: reply.devices, publicOrigins: reply.publicOrigins, ...(reply.warning && { warning: reply.warning }) }) + '\n')
    return EXIT_OK
  }
  io.stdout(deviceLines(reply.devices).join('\n') + '\n')
  if (reply.warning) io.stderr(reply.warning + '\n')
  return EXIT_OK
}

export function deviceLines(list: DeviceInfo[], now = Date.now()): string[] {
  if (list.length === 0) return ['No computers are paired yet. Run kothar server pair to add one, or add this computer over SSH from your Mac.']
  const width = Math.max(...list.map((d) => d.name.length))
  return list.map((d) => `${d.id}  ${d.name.padEnd(width)}  paired ${day(d.createdAt)}, ${d.lastSeenAt === null ? 'never connected' : `last seen ${ago(d.lastSeenAt, now)}`}`)
}

async function revoke(ask: Ask, io: Io, id: string) {
  const before = await ask({ type: 'access.devices.list' }, 'access.devices')
  const device = before.devices.find((d) => d.id === id)
  const reply = await ask({ type: 'access.device.revoke', deviceId: id }, 'access.devices')
  io.stdout(`Signed out ${device ? device.name : id}. It can't connect again unless it's paired again.\n`)
  // Shown exactly as the core wrote it: the sign-out is in effect, but not yet saved (a full disk).
  if (reply.warning) io.stderr(reply.warning + '\n')
  return reply.warning ? EXIT_FAILED : EXIT_OK
}

// --- Tailscale ---

// Runs tailscale with no shell, its output kept in memory only (tailscale.ts never shows it). Looked for where the server
// looks (engine-path.ts): over a non-interactive ssh, a tailscale in ~/.local/bin often isn't on this shell's PATH.
export const tailscaleRunner = (env: Record<string, string | undefined>, home: string): Pick<Machine, 'run'> => ({
  run: (command, args, options) =>
    new Promise((resolve) => {
      const child = execFile(
        command,
        args,
        { env: { ...env, PATH: enginePath(env.PATH, home) }, cwd: options?.cwd, timeout: options?.timeoutMs, signal: options?.signal, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
        (error, stdout, stderr) => {
          const errno = (error as NodeJS.ErrnoException | null)?.code
          if (errno === 'ENOENT') return resolve({ code: 127, stdout: '', stderr: '' })
          const code = error ? (typeof (error as { code?: unknown }).code === 'number' ? (error as unknown as { code: number }).code : null) : 0
          resolve({ code, stdout: String(stdout), stderr: String(stderr) })
        },
      )
      child.stdout?.on('data', (chunk) => options?.onStdout?.(String(chunk)))
    }),
})

const tailscaleOptions = (io: ServerIo): TailscaleOptions => ({
  machine: io.tailscale ?? tailscaleRunner(process.env, homedir()),
  cwd: homedir(),
  platform: io.platform ?? process.platform,
})

function corePort(garage: string) {
  const access = readCliAccess(garage)
  if (!access) throw new CliError(SERVER_NOT_RUNNING)
  return access.port
}

// The origin a device's Mac sends for a published address (no trailing slash).
const originOf = (url: string) => new URL(url).origin

// What the policy needs, from here: tailscale run by this process, what's saved asked of the running core.
async function sharing(ask: Ask, io: ServerIo): Promise<ShareDeps> {
  // Kothar answers only once the server's front door is open, so it's checked before Tailscale changes anything.
  await ask({ type: 'access.devices.list' }, 'access.devices')
  return {
    tailscale: tailscaleOptions(io),
    store: {
      read: async () => {
        try {
          return (await ask({ type: 'access.sharing.get' }, 'access.sharing')).state
        } catch (error) {
          // What a core that doesn't know the request answers (remote-access.ts).
          throw error instanceof Error && error.message === 'Unknown request.' ? new CliError(OLDER_CORE) : error
        }
      },
      change: (since, change) => ask({ type: 'access.sharing.set', since, change }, 'access.sharing'),
    },
  }
}

// Why it failed and the way out, then what is left and how to turn it off.
function sayFailure(io: Io, { problem, freePort, left }: ShareFailure, takeDown: string) {
  const link = problem.link && problem.link !== problem.message.split(' ').at(-1) ? problem.link : undefined
  io.stderr([problem.message, link, problem.command].filter(Boolean).join('\n') + '\n')
  if (freePort) io.stderr(`  kothar server expose --tailscale --port ${freePort}\n`)
  if (left.origins.length) {
    io.stderr(`Sharing isn't off: devices are still allowed at ${left.origins.map((origin) => `${origin}/`).join(', ')}. To turn it off, run: kothar server unexpose\n`)
  } else if (left.entry) {
    io.stderr(`No computer can reach Kothar through Tailscale now, but its entry may still be in Tailscale. ${takeDown}\n`)
  }
  return EXIT_FAILED
}

async function expose(ask: Ask, io: ServerIo, port?: number) {
  const result = await share(await sharing(ask, io), { port })
  if (!result.ok) return sayFailure(io, result, 'To take it down, run: kothar server unexpose')
  io.stdout(`${result.already ? 'Kothar was already shared' : 'Kothar is shared'} on your Tailscale network at ${result.url}\n`)
  io.stdout('Only your own Tailscale devices can reach it, and each still needs a pairing code: kothar server pair\n')
  for (const warning of result.warnings) io.stderr(warning + '\n')
  return EXIT_OK
}

async function unexpose(ask: Ask, io: ServerIo) {
  const result = await stopSharing(await sharing(ask, io))
  if (!result.ok) return sayFailure(io, result, 'Run kothar server unexpose again once Tailscale is back.')
  if (!result.installed) io.stdout("Kothar wasn't shared on Tailscale (it isn't installed here).\n")
  else io.stdout(result.removed ? 'Kothar is no longer shared on Tailscale. Your other Tailscale sharing is as it was.\n' : "Kothar wasn't shared on Tailscale.\n")
  for (const warning of result.warnings) io.stderr(warning + '\n')
  return EXIT_OK
}

async function status(ask: Ask, io: ServerIo, garage: string, json: boolean) {
  const port = corePort(garage)
  const reply = await ask({ type: 'access.devices.list' }, 'access.devices')
  let descriptor: KotharDescriptor | undefined
  try {
    descriptor = (await (await fetch(`http://127.0.0.1:${port}/.well-known/kothar`)).json()) as KotharDescriptor
  } catch {
    // An older core: the version is left out.
  }
  const published = await publishedCore(tailscaleOptions(io), { corePort: port })
  const tailscale = published.ok
    ? { addresses: published.kothar.map((e) => e.url), warnings: published.warnings }
    : { problem: published.failure.kind, message: published.failure.message }
  if (json) {
    io.stdout(JSON.stringify({
      version: descriptor?.app ?? null,
      name: descriptor?.name ?? null,
      address: `127.0.0.1:${port}`,
      devices: reply.devices.length,
      publicOrigins: reply.publicOrigins,
      tailscale,
      ...(reply.warning && { warning: reply.warning }),
    }) + '\n')
    return EXIT_OK
  }
  const lines = [
    `Kothar server${descriptor ? ` ${descriptor.app} (${descriptor.name})` : ''}`,
    `Listening on 127.0.0.1:${port}, this computer only`,
    `Computers paired: ${reply.devices.length}`,
  ]
  if (published.ok) {
    lines.push(published.kothar.length ? `Tailscale: ${published.kothar.map((e) => e.url).join(', ')}` : 'Tailscale: not shared (kothar server expose --tailscale)')
  } else if (published.failure.kind === 'not-installed') {
    lines.push('Tailscale: not installed. Your Mac can still connect over SSH.')
  } else {
    lines.push(`Tailscale: ${published.failure.message}`)
  }
  // Addresses devices may come from that Tailscale no longer serves (taken down by hand): harmless, but stale.
  const live = new Set(published.ok ? published.kothar.map((e) => originOf(e.url)) : [])
  const stale = published.ok ? reply.publicOrigins.filter((o) => !live.has(o)) : []
  io.stdout(lines.join('\n') + '\n')
  if (published.ok) for (const warning of published.warnings) io.stderr(warning + '\n')
  if (stale.length) io.stderr(`Not shared on Tailscale any more: ${stale.join(', ')}. Run kothar server unexpose to forget it.\n`)
  if (publishedPorts(garage).some((p) => p !== port)) {
    io.stderr("Kothar's port changed since it was shared on Tailscale. Share it again: kothar server expose --tailscale\n")
  }
  if (reply.warning) io.stderr(reply.warning + '\n')
  return EXIT_OK
}

// --- Dates, in the server's local time ---

const pad = (n: number) => String(n).padStart(2, '0')
const clock = (at: number) => {
  const d = new Date(at)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const day = (at: number) => {
  const d = new Date(at)
  return `${MONTHS[d.getMonth()]} ${d.getDate()}`
}
function ago(at: number, now: number) {
  const minutes = Math.max(0, Math.round((now - at) / 60_000))
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `${hours} h ago`
  return day(at)
}
