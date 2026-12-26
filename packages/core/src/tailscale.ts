// Publishing the loopback core on the user's own Tailscale network (self-host), and taking it down again: read
// Tailscale's state, run `tailscale serve` for Kothar's port only, and say in a plain sentence what went wrong.
//
// Kothar only ever runs `tailscale status` and `tailscale serve` (publish, status, and `off` for its own entry). It
// never signs in, joins a network, changes settings or access rules, resets Serve, or turns Funnel on: those are the
// user's to do. Raw output from Tailscale is never shown or logged, since it can hold auth keys (tskey-…) and login
// links; every failure is one of the typed kinds below with Kothar's own sentence. The one exception is a link the user
// must open, passed on only when it is exactly a login.tailscale.com login or enable link.
//
// Checked against Tailscale v1.106.8 (cmd/tailscale/cli/serve_v2.go, serve_legacy.go, status.go; ipn/serve.go;
// ipn/ipnstate) and the KB pages for the CLI, Serve and HTTPS (validated Dec 2025 – Dec 2026). What it relies on:
// - `status --json --peers=false` prints ipnstate.Status and exits 0 in every backend state ("format subject to
//   change", so every field is optional here). BackendState is NoState, NeedsLogin, NeedsMachineAuth, Stopped,
//   Starting or Running; Self.DNSName ends in a dot; Self.CapMap holds "https" once HTTPS certificates are on
//   (Capabilities is its older list; CertDomains the names a certificate can be had for).
// - With HTTPS off, `serve --https` prints an enable link and then either exits 0 or waits for the user to turn it
//   on. So Kothar checks HTTPS first, gives every command a time limit, and believes a publish only once `serve status
//   --json` shows it.
// - `serve status --json` prints ipn.ServeConfig: TCP {port: {HTTPS, HTTP, TCPForward}}, Web {"host:port": {Handlers
//   {mount: {Proxy, Path, Text, Redirect}}}}, AllowFunnel {"host:port": true}, Foreground {session: ServeConfig}.
//   The proxy target `http://127.0.0.1:<port>` is stored as given.
// - `serve --https=<port> off` with no path asks before removing several handlers on a port; with `--set-path=/` it
//   removes only the handler at `/`. Removing the last handler also drops that port's Funnel flag.
// - Errors: "Access denied" (Linux needs `sudo tailscale set --operator=$USER` once; macOS needs an admin) and "Failed
//   to connect to local Tailscale daemon" (tailscaled isn't running).
// - On macOS the App Store app has no `tailscale` on PATH; its CLI is the app binary itself
//   (/Applications/Tailscale.app/Contents/MacOS/Tailscale), and the standalone app installs /usr/local/bin/tailscale.
import { closeSync, constants, fchmodSync, openSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { checkNotUnread, readSavedJson, removeSaved } from './damaged-file.ts'
import { missingCommand } from './machine.ts'
import { isRecord, type Machine } from './shared.ts'

export const TAILSCALE_TIMEOUT_MS = 10_000
// Setting Serve's config can be slower than reading state (it waits on tailscaled), so it gets longer.
export const SERVE_TIMEOUT_MS = 20_000
export const DEFAULT_PUBLISH_PORT = 443
// Ports offered when the one asked for is taken, in order: HTTPS's own, then the usual alternates.
export const OTHER_PORTS = [443, 8443, 4443, 9443, 10443] as const
export const HTTPS_ADMIN_URL = 'https://console.tailscale.com/admin/dns'
export const OPERATOR_COMMAND = 'sudo tailscale set --operator=$USER'
export const MAC_APP_CLI = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
const MAC_CLIS = ['tailscale', '/usr/local/bin/tailscale', '/opt/homebrew/bin/tailscale', MAC_APP_CLI]

// The only links from Tailscale that reach the user: a sign-in link (Status.AuthURL) and Serve's "enable HTTPS" link.
const LOGIN_LINK = /^https:\/\/login\.tailscale\.com\/a\/[A-Za-z0-9]{6,128}$/
const ENABLE_LINK = /^https:\/\/login\.tailscale\.com\/f\/serve\?node=[A-Za-z0-9]{1,128}$/
const ENABLE_LINK_IN_TEXT = /https:\/\/login\.tailscale\.com\/f\/serve\?node=[A-Za-z0-9]{1,128}(?![A-Za-z0-9&=?#/])/

export type TailscaleOptions = {
  machine: Pick<Machine, 'run'>
  // Where commands run from (the home folder is fine); `tailscale` reads no files from it.
  cwd: string
  platform?: NodeJS.Platform
  timeoutMs?: number
  serveTimeoutMs?: number
}

export type TailscaleFailureKind =
  | 'not-installed'
  | 'not-running'
  | 'starting'
  | 'signed-out'
  | 'needs-approval'
  | 'https-off'
  | 'needs-operator'
  | 'needs-admin'
  | 'port-taken'
  | 'funnel-on'
  | 'timed-out'
  | 'unknown'

export type TailscaleFailure = {
  kind: TailscaleFailureKind
  // One plain sentence or two for the user, written by Kothar, never Tailscale's own output.
  message: string
  // A page the user must open: the admin page for HTTPS, or a sign-in / enable link checked to be Tailscale's own.
  link?: string
  // A command the user runs themselves (needs-operator); Kothar never runs it.
  command?: string
  // port-taken and funnel-on: the port asked for, what's there, and a free port to try instead.
  port?: number
  holder?: string
  freePort?: number
  // The Tailscale port where Kothar's entry may be up all the same: it was put up, and then couldn't be checked.
  maybePublished?: number
}

export type TailscaleState =
  | { state: 'missing' }
  | { state: 'not-running' }
  | { state: 'starting' }
  | { state: 'signed-out'; loginUrl?: string; needsApproval?: true }
  | {
      state: 'running'
      // The machine's MagicDNS name without the trailing dot, when Tailscale gave a valid one.
      dnsName?: string
      // Whether HTTPS certificates are on for the network; 'unknown' when Tailscale's answer doesn't say.
      https: boolean | 'unknown'
    }
  // Kothar can't tell: no permission, no answer in time, or output it doesn't understand.
  | { state: 'unknown'; failure: TailscaleFailure }

export type Exposure = {
  port: number
  url: string
  // Exposed to the whole internet through Funnel: a danger, since anyone could reach the core's front door.
  funnel: boolean
}

export type Published = {
  // Kothar's own entries: Serve proxying to the core's port on this machine's name.
  kothar: Exposure[]
  // Kothar's port reached through Funnel or under another name (an old machine name, say), shown but not removable.
  warnings: string[]
}

export type Result<T> = ({ ok: true } & T) | { ok: false; failure: TailscaleFailure }

const fail = (failure: TailscaleFailure): { ok: false; failure: TailscaleFailure } => ({ ok: false, failure })

const MESSAGES = {
  'not-installed': "Tailscale isn't installed on this computer. Install it from tailscale.com/download, sign in, then try again.",
  'not-running': "Tailscale is installed but not running here. Start it and sign in, then try again.",
  starting: 'Tailscale is still connecting. Try again in a moment.',
  'signed-out': 'Tailscale is signed out on this computer. Sign in to Tailscale, then try again.',
  'needs-approval': "This computer is waiting for your Tailscale network's admin to approve it. Approve it, then try again.",
  'https-off': `Turn on HTTPS certificates for your Tailscale network, then try again: ${HTTPS_ADMIN_URL}`,
  'needs-operator': `Tailscale needs your permission to let Kothar publish. Run this once yourself, then try again: ${OPERATOR_COMMAND}`,
  'needs-admin': 'Tailscale needs an admin on this Mac to allow it. Ask them, then try again.',
  'timed-out': "Tailscale didn't answer in time. Check that it's running, then try again.",
  unknown: "Kothar couldn't make sense of Tailscale's answer. Update Tailscale, then try again.",
} as const

const failure = (kind: Exclude<TailscaleFailureKind, 'port-taken' | 'funnel-on'>, extra: Partial<TailscaleFailure> = {}) =>
  ({ kind, message: MESSAGES[kind], ...extra }) satisfies TailscaleFailure

// --- Checking values before they go in an argument ---

export const isPort = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= 65535

// A MagicDNS name: dot-separated DNS labels (letters, digits, hyphens), no trailing dot.
export function isDnsName(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 253) return false
  return value.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)) && value.includes('.')
}

export const httpsUrl = (dnsName: string, port: number) =>
  `https://${dnsName.toLowerCase()}${port === 443 ? '' : `:${port}`}/`

const coreTarget = (corePort: number) => `http://127.0.0.1:${corePort}`

// --- Running tailscale ---

type Ran =
  | { kind: 'ok'; stdout: string }
  | { kind: 'failed'; code: number | null; stdout: string; stderr: string }
  | { kind: 'missing' }
  | { kind: 'timed-out'; stdout: string }

// What Kothar may ever run. Anything else is a bug here, so it throws before a process starts.
const FORBIDDEN = new Set(['up', 'login', 'logout', 'down', 'set', 'funnel', 'reset', 'cert', 'switch', '--funnel'])
function assertAllowed(args: string[]) {
  const [sub] = args
  if ((sub !== 'status' && sub !== 'serve') || args.some((arg) => FORBIDDEN.has(arg) || arg.startsWith('--funnel'))) {
    throw new Error(`Kothar never runs tailscale ${sub ?? ''} like this`)
  }
}

const machineTimedOut = (stderr: string) => / timed out after \d+ms( while the computer slept)?$/.test(stderr)

async function runTailscale(options: TailscaleOptions, bin: string, args: string[], timeoutMs: number): Promise<Ran> {
  assertAllowed(args)
  const controller = new AbortController()
  let stdout = ''
  let timer: ReturnType<typeof setTimeout> | undefined
  // Kothar's own limit, so a Machine that ignores timeoutMs (or a serve waiting on a person) still ends.
  const limit = new Promise<'timed-out'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort()
      resolve('timed-out')
    }, timeoutMs)
  })
  try {
    const result = await Promise.race([
      options.machine.run(bin, args, {
        cwd: options.cwd,
        // A second line of defence: the Machine stops it itself a little later.
        timeoutMs: timeoutMs + 1000,
        signal: controller.signal,
        onStdout: (chunk) => (stdout += chunk),
      }),
      limit,
    ])
    if (result === 'timed-out') return { kind: 'timed-out', stdout }
    if (result.code === 0) return { kind: 'ok', stdout: result.stdout }
    if (result.code === 127 || result.stderr.includes(missingCommand(bin))) return { kind: 'missing' }
    if (result.code === null && machineTimedOut(result.stderr)) return { kind: 'timed-out', stdout: result.stdout }
    return { kind: 'failed', code: result.code, stdout: result.stdout, stderr: result.stderr }
  } catch {
    return { kind: 'failed', code: null, stdout, stderr: '' }
  } finally {
    clearTimeout(timer)
  }
}

// Reads stderr (and stdout, where the CLI prints its advice) for the few things it can mean, and returns only a label.
function classify(ran: Exclude<Ran, { kind: 'ok' }>, platform: NodeJS.Platform): TailscaleFailure {
  if (ran.kind === 'missing') return failure('not-installed')
  if (ran.kind === 'timed-out') {
    const link = enableLink(ran.stdout)
    return link ? failure('https-off', { link }) : failure('timed-out')
  }
  const text = `${ran.stderr}\n${ran.stdout}`
  if (/access denied/i.test(text)) {
    return platform === 'darwin' ? failure('needs-admin') : failure('needs-operator', { command: OPERATOR_COMMAND })
  }
  if (/failed to connect to local tailscale/i.test(text) || /tailscaled.*not running/i.test(text)) return failure('not-running')
  const link = enableLink(ran.stdout)
  if (link) return failure('https-off', { link })
  return failure('unknown')
}

function enableLink(stdout: string): string | undefined {
  const found = ENABLE_LINK_IN_TEXT.exec(stdout)?.[0]
  return found && ENABLE_LINK.test(found) ? found : undefined
}

// Runs `status --json`, finding the CLI on macOS where the App Store app keeps it out of PATH.
async function readStatus(options: TailscaleOptions): Promise<{ bin: string; ran: Ran }> {
  const bins = (options.platform ?? process.platform) === 'darwin' ? MAC_CLIS : ['tailscale']
  let last: { bin: string; ran: Ran } = { bin: 'tailscale', ran: { kind: 'missing' } }
  for (const bin of bins) {
    last = { bin, ran: await runTailscale(options, bin, ['status', '--json', '--peers=false'], options.timeoutMs ?? TAILSCALE_TIMEOUT_MS) }
    if (last.ran.kind !== 'missing') return last
  }
  return last
}

// --- Reading state ---

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

/** Reads `tailscale status --json` into a state. Anything missing or odd gives `unknown` or a field left out, never a
 * guess that it's fine. */
export function parseStatus(json: unknown): TailscaleState {
  if (!isRecord(json) || typeof json.BackendState !== 'string') return { state: 'unknown', failure: failure('unknown') }
  switch (json.BackendState) {
    case 'Stopped':
      return { state: 'not-running' }
    case 'NoState':
    case 'Starting':
      return { state: 'starting' }
    case 'NeedsLogin': {
      const loginUrl = typeof json.AuthURL === 'string' && LOGIN_LINK.test(json.AuthURL) ? json.AuthURL : undefined
      return { state: 'signed-out', ...(loginUrl && { loginUrl }) }
    }
    case 'NeedsMachineAuth':
      return { state: 'signed-out', needsApproval: true }
    case 'Running':
      break
    default:
      return { state: 'unknown', failure: failure('unknown') }
  }
  const self = isRecord(json.Self) ? json.Self : undefined
  const rawName = typeof self?.DNSName === 'string' ? self.DNSName.replace(/\.$/, '') : undefined
  const dnsName = isDnsName(rawName) ? rawName.toLowerCase() : undefined
  return { state: 'running', ...(dnsName && { dnsName }), https: httpsOn(json, self, dnsName) }
}

function httpsOn(json: Record<string, unknown>, self: Record<string, unknown> | undefined, dnsName?: string) {
  const capMap = self && isRecord(self.CapMap) ? self.CapMap : undefined
  const caps = Array.isArray(self?.Capabilities) ? self.Capabilities : undefined
  if (capMap && Object.hasOwn(capMap, 'https')) return true
  if (caps?.includes('https')) return true
  if (dnsName && Array.isArray(json.CertDomains) && json.CertDomains.some((d) => typeof d === 'string' && d.toLowerCase() === dnsName)) {
    return true
  }
  // A cap list that's there and lacks https says no; no list at all says nothing.
  return capMap || caps ? false : ('unknown' as const)
}

/** Tailscale's state on this computer: missing, not running, signed out or running (with its name and whether HTTPS
 * is on), or unknown with the reason. */
export async function tailscaleState(options: TailscaleOptions): Promise<TailscaleState> {
  return (await stateWithBin(options)).state
}

async function stateWithBin(options: TailscaleOptions): Promise<{ bin: string; state: TailscaleState }> {
  const { bin, ran } = await readStatus(options)
  if (ran.kind === 'missing') return { bin, state: { state: 'missing' } }
  if (ran.kind !== 'ok') {
    const why = classify(ran, options.platform ?? process.platform)
    return { bin, state: why.kind === 'not-running' ? { state: 'not-running' } : { state: 'unknown', failure: why } }
  }
  return { bin, state: parseStatus(parseJson(ran.stdout)) }
}

// --- Reading what Serve publishes ---

// kothar: Serve proxies / to this core. stale: it proxies / to a port this core used before (KOTHAR_PORT changed), so
// it's Kothar's own leftover, pointing where another program may now listen.
type Handler = { mount: string; what: string; kothar: boolean; stale: boolean }
type PortUse = { port: number; host?: string; handlers: Handler[]; tcp?: string; funnel: boolean }

// What sits on a port, in a few words, without anything that could be private (credentials, query strings, text).
function describe(handler: Record<string, unknown>): string {
  if (typeof handler.Proxy === 'string') {
    try {
      const url = new URL(handler.Proxy.includes('://') ? handler.Proxy : `http://${handler.Proxy}`)
      return url.protocol === 'unix:' ? 'a local socket' : `a web server at ${url.host}`
    } catch {
      return 'a web server'
    }
  }
  if (typeof handler.Path === 'string') return 'files from a folder'
  if (typeof handler.Text === 'string') return 'a text page'
  if (typeof handler.Redirect === 'string') return 'a redirect'
  return 'something else'
}

const isKotharProxy = (proxy: unknown, corePort: number) =>
  typeof proxy === 'string' && (proxy === coreTarget(corePort) || proxy === `${coreTarget(corePort)}/`)

/** Every port a Serve config uses (from `serve status --json`), with what's on it. Returns undefined when the JSON
 * isn't a config at all, so a caller never takes "can't read" for "nothing there". */
export function parseServe(json: unknown, corePort: number, oldCorePorts: readonly number[] = []): PortUse[] | undefined {
  if (json === null) return []
  if (!isRecord(json)) return undefined
  const uses = new Map<string, PortUse>()
  const use = (port: number, host?: string) => {
    const key = `${host ?? ''}:${port}`
    let found = uses.get(key)
    if (!found) uses.set(key, (found = { port, ...(host && { host }), handlers: [], funnel: false }))
    return found
  }
  const configs = [json, ...(isRecord(json.Foreground) ? Object.values(json.Foreground).filter(isRecord) : [])]
  for (const config of configs) {
    if (config.Web !== undefined && !isRecord(config.Web)) return undefined
    if (config.TCP !== undefined && !isRecord(config.TCP)) return undefined
    const foreground = config !== json
    for (const [hostPort, web] of Object.entries(isRecord(config.Web) ? config.Web : {})) {
      const split = splitHostPort(hostPort)
      if (!split || !isRecord(web)) return undefined
      const handlers = isRecord(web.Handlers) ? web.Handlers : {}
      const entry = use(split.port, split.host)
      for (const [mount, handler] of Object.entries(handlers)) {
        if (!isRecord(handler)) continue
        entry.handlers.push({
          mount,
          what: describe(handler),
          // A foreground serve is someone's terminal session: never Kothar's, which always runs --bg.
          kothar: !foreground && mount === '/' && isKotharProxy(handler.Proxy, corePort),
          stale: !foreground && mount === '/' && oldCorePorts.some((old) => old !== corePort && isKotharProxy(handler.Proxy, old)),
        })
      }
    }
    for (const [portText, tcp] of Object.entries(isRecord(config.TCP) ? config.TCP : {})) {
      const port = Number(portText)
      if (!isPort(port) || !isRecord(tcp)) return undefined
      if (typeof tcp.TCPForward === 'string' && tcp.TCPForward) use(port).tcp = 'a TCP forward'
      else if (!tcp.HTTPS && !tcp.HTTP) use(port).tcp = 'something else'
      else use(port)
    }
    for (const [hostPort, on] of Object.entries(isRecord(config.AllowFunnel) ? config.AllowFunnel : {})) {
      const split = splitHostPort(hostPort)
      if (split && on === true) use(split.port, split.host).funnel = true
    }
  }
  return [...uses.values()]
}

function splitHostPort(hostPort: string): { host: string; port: number } | undefined {
  const at = hostPort.lastIndexOf(':')
  if (at <= 0) return undefined
  const port = Number(hostPort.slice(at + 1))
  return isPort(port) ? { host: hostPort.slice(0, at).toLowerCase(), port } : undefined
}

async function readServe(options: TailscaleOptions, bin: string, corePort: number, oldCorePorts: readonly number[] = []): Promise<Result<{ uses: PortUse[] }>> {
  const ran = await runTailscale(options, bin, ['serve', 'status', '--json'], options.timeoutMs ?? TAILSCALE_TIMEOUT_MS)
  if (ran.kind !== 'ok') return fail(classify(ran, options.platform ?? process.platform))
  // An empty config prints "{}" or "null"; an empty answer is an older CLI saying the same.
  const uses = ran.stdout.trim() === '' ? [] : parseServe(parseJson(ran.stdout), corePort, oldCorePorts)
  return uses ? { ok: true, uses } : fail(failure('unknown'))
}

// Everything on one port, across names: the port is one listener whatever name the request used.
const onPort = (uses: PortUse[], port: number) => uses.filter((use) => use.port === port)

function exposures(uses: PortUse[], dnsName: string): Published {
  const kothar: Exposure[] = []
  const warnings: string[] = []
  for (const use of uses) {
    if (!use.handlers.some((handler) => handler.kothar)) continue
    if (use.host === dnsName) kothar.push({ port: use.port, url: httpsUrl(dnsName, use.port), funnel: use.funnel })
    else warnings.push(`Kothar is also published on port ${use.port} under an old name for this computer. Remove it in Tailscale.`)
    if (use.funnel) {
      warnings.push(`Kothar on port ${use.port} is open to the whole internet through Tailscale Funnel. Turn Funnel off for it in Tailscale now.`)
    }
  }
  return { kothar, warnings }
}

type Ready = { ok: true; bin: string; dnsName: string; https: boolean | 'unknown' }

// Tailscale running and signed in, with a name: what publishing and reading need first.
async function ready(options: TailscaleOptions): Promise<Ready | { ok: false; failure: TailscaleFailure }> {
  const { bin, state } = await stateWithBin(options)
  switch (state.state) {
    case 'missing':
      return fail(failure('not-installed'))
    case 'not-running':
      return fail(failure('not-running'))
    case 'starting':
      return fail(failure('starting'))
    case 'signed-out':
      return fail(state.needsApproval ? failure('needs-approval') : failure('signed-out', state.loginUrl ? { link: state.loginUrl } : {}))
    case 'unknown':
      return fail(state.failure)
    case 'running':
      return state.dnsName ? { ok: true, bin, dnsName: state.dnsName, https: state.https } : fail(failure('unknown'))
  }
}

function checkPorts(corePort: unknown, port?: unknown): TailscaleFailure | undefined {
  if (!isPort(corePort) || (port !== undefined && !isPort(port))) {
    return failure('unknown', { message: 'That port number is not valid. Use a whole number from 1 to 65535.' })
  }
  return undefined
}

/** What Kothar has published now, for a status line: its addresses, and warnings (Funnel is on, an old name). */
export async function publishedCore(options: TailscaleOptions, { corePort }: { corePort: number }): Promise<Result<Published>> {
  const bad = checkPorts(corePort)
  if (bad) return fail(bad)
  const at = await ready(options)
  if (!at.ok) return at
  const serve = await readServe(options, at.bin, corePort)
  if (!serve.ok) return serve
  return { ok: true, ...exposures(serve.uses, at.dnsName) }
}

const freePort = (uses: PortUse[], except: number) =>
  OTHER_PORTS.find((port) => port !== except && onPort(uses, port).length === 0)

/**
 * Publishes the core (on 127.0.0.1:corePort) on the user's Tailscale network at https://<name>:<port>/, with exactly
 * `tailscale serve --bg --https=<port> http://127.0.0.1:<corePort>`. Leaves anything else on that port alone, refuses a
 * port open to the internet through Funnel, and does nothing if Kothar is already there.
 */
export async function publishCore(
  options: TailscaleOptions,
  { corePort, port = DEFAULT_PUBLISH_PORT, oldCorePorts = [] }: { corePort: number; port?: number; oldCorePorts?: readonly number[] },
): Promise<Result<{ url: string; port: number; already: boolean; warnings: string[] }>> {
  const bad = checkPorts(corePort, port)
  if (bad) return fail(bad)
  const at = await ready(options)
  if (!at.ok) return at
  if (at.https === false) return fail(failure('https-off', { link: HTTPS_ADMIN_URL }))
  let before = await readServe(options, at.bin, corePort, oldCorePorts)
  if (!before.ok) return before
  // Kothar's leftovers for a port it no longer listens on come down first, wherever they are: another program may
  // listen there now and would get every request (device tokens included) meant for Kothar.
  const stale = staleEntries(before.uses, at.dnsName)
  if (stale.length > 0) {
    const removed = await removeEntries(options, at.bin, stale)
    if (!removed.ok) return removed
    before = await readServe(options, at.bin, corePort, oldCorePorts)
    if (!before.ok) return before
  }
  const here = onPort(before.uses, port)
  if (here.some((use) => use.funnel)) {
    const freeAlt = freePort(before.uses, port)
    return fail({
      kind: 'funnel-on',
      message: `Port ${port} is open to the whole internet through Tailscale Funnel, so Kothar won't publish there.${freeAlt ? ` Try port ${freeAlt}.` : ''}`,
      port,
      ...(freeAlt && { freePort: freeAlt }),
    })
  }
  const warnings = exposures(before.uses, at.dnsName).warnings
  const url = httpsUrl(at.dnsName, port)
  // Kothar already at / under this name: done, even with the user's own paths beside it on the port (left alone).
  if (here.some((use) => use.host === at.dnsName && use.handlers.some((handler) => handler.kothar))) {
    return { ok: true, url, port, already: true, warnings }
  }
  const others = here.flatMap((use) => [
    ...use.handlers.filter((handler) => !handler.kothar || use.host !== at.dnsName).map((handler) => handler.what),
    ...(use.tcp ? [use.tcp] : []),
  ])
  if (others.length > 0) {
    const holder = [...new Set(others)].join(', ')
    const freeAlt = freePort(before.uses, port)
    return fail({
      kind: 'port-taken',
      message: `Port ${port} on Tailscale already serves ${holder}. Kothar left it alone.${freeAlt ? ` Try port ${freeAlt}.` : ''}`,
      port,
      holder,
      ...(freeAlt && { freePort: freeAlt }),
    })
  }
  const ran = await runTailscale(
    options,
    at.bin,
    ['serve', '--bg', `--https=${port}`, coreTarget(corePort)],
    options.serveTimeoutMs ?? SERVE_TIMEOUT_MS,
  )
  // The config is what counts, whatever serve said: exit 0 isn't proof (with HTTPS off, serve prints an enable link
  // and exits 0 without publishing), and a serve that timed out or failed may have published all the same.
  const after = await readServe(options, at.bin, corePort, oldCorePorts)
  const published = after.ok && onPort(after.uses, port).some((use) => use.host === at.dnsName && use.handlers.some((h) => h.kothar))
  if (published) return { ok: true, url, port, already: false, warnings }
  if (ran.kind !== 'ok') {
    const why = classify(ran, options.platform ?? process.platform)
    return fail(after.ok ? why : { ...why, maybePublished: port })
  }
  if (!after.ok) return fail({ ...after.failure, maybePublished: port })
  const link = enableLink(ran.stdout)
  return fail(link || at.https === 'unknown' ? failure('https-off', { link: link ?? HTTPS_ADMIN_URL }) : failure('unknown'))
}

// The ports where Kothar's leftover for an old core port sits at / under this machine's name.
const staleEntries = (uses: PortUse[], dnsName: string) =>
  uses.filter((use) => use.host === dnsName && use.handlers.some((handler) => handler.stale)).map((use) => use.port)

// Removes Kothar's handler at / on each port: `serve --https=<port> --set-path=/ off`, nothing else on the port.
async function removeEntries(options: TailscaleOptions, bin: string, ports: number[]): Promise<Result<{ removed: number[] }>> {
  const removed: number[] = []
  for (const port of ports) {
    const ran = await runTailscale(options, bin, ['serve', `--https=${port}`, '--set-path=/', 'off'], options.serveTimeoutMs ?? SERVE_TIMEOUT_MS)
    if (ran.kind !== 'ok') return fail(classify(ran, options.platform ?? process.platform))
    removed.push(port)
  }
  return { ok: true, removed }
}

/**
 * Takes down what Kothar published: on each port where Serve proxies `/` to the core under this machine's name, runs
 * `tailscale serve --https=<port> --set-path=/ off`, which removes that one handler and nothing else on the port.
 * Never `serve reset`. Optionally only one port.
 */
export async function unpublishCore(
  options: TailscaleOptions,
  { corePort, port, oldCorePorts = [] }: { corePort: number; port?: number; oldCorePorts?: readonly number[] },
): Promise<Result<{ removed: number[]; warnings: string[]; live: string[] }>> {
  const bad = checkPorts(corePort, port)
  if (bad) return fail(bad)
  const at = await ready(options)
  if (!at.ok) return at
  const before = await readServe(options, at.bin, corePort, oldCorePorts)
  if (!before.ok) return before
  const ours = [
    ...new Set([...exposures(before.uses, at.dnsName).kothar.map((exposure) => exposure.port), ...staleEntries(before.uses, at.dnsName)]),
  ].filter((ourPort) => port === undefined || ourPort === port)
  const taken = await removeEntries(options, at.bin, ours)
  if (!taken.ok) return taken
  const { removed } = taken
  if (removed.length === 0) return { ok: true, removed, warnings: exposures(before.uses, at.dnsName).warnings, live: liveOrigins(before.uses) }
  const after = await readServe(options, at.bin, corePort, oldCorePorts)
  if (!after.ok) return after
  const left = exposures(after.uses, at.dnsName)
  if (left.kothar.some((exposure) => removed.includes(exposure.port)) || staleEntries(after.uses, at.dnsName).some((p) => removed.includes(p))) {
    return fail(failure('unknown'))
  }
  return { ok: true, removed, warnings: left.warnings, live: liveOrigins(after.uses) }
}

// Every address (an Origin, no trailing slash) where Serve still sends / to this core, under any name: the only ones a
// device may still come from.
const liveOrigins = (uses: PortUse[]) =>
  uses.filter((use) => use.host && use.handlers.some((handler) => handler.kothar)).map((use) => new URL(httpsUrl(use.host!, use.port)).origin)

// --- Which core port Kothar published with ---

/**
 * tailscale.json in the main folder: the core ports Kothar has published on Tailscale with, so that when KOTHAR_PORT
 * changes, the entry for the old port can be found and taken down (left up, it sends Kothar's visitors, device tokens
 * included, to whatever listens on that port next). Plain JSON, 0600, temp + rename. A damaged one is moved aside and
 * reads as empty; one that can't be read just now reads as empty too, and is never written over (damaged-file.ts).
 */
export const PUBLISHED_FILE = 'tailscale.json'

export function publishedPorts(garage: string): number[] {
  const saved = readSavedJson(join(garage, PUBLISHED_FILE), (value) => (isRecord(value) && Array.isArray(value.corePorts) ? value.corePorts.filter(isPort) : undefined))
  return saved.is === 'read' ? [...new Set(saved.value)] : []
}

/** Saves the core ports Kothar is published with now; none removes the file. Only the core writes it (share-state.ts, main.ts). */
export function savePublishedPorts(garage: string, corePorts: number[]) {
  const file = join(garage, PUBLISHED_FILE)
  if (corePorts.length === 0) return removeSaved(file)
  checkNotUnread(file)
  const temp = `${file}.tmp`
  try {
    const fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600)
    try {
      fchmodSync(fd, 0o600)
      writeFileSync(fd, JSON.stringify({ corePorts: [...new Set(corePorts)] }) + '\n')
    } finally {
      closeSync(fd)
    }
    renameSync(temp, file)
  } catch (error) {
    rmSync(temp, { force: true })
    throw error
  }
}

/**
 * Takes down only Kothar's leftover entries for old core ports (on a server start after KOTHAR_PORT changed), leaving
 * the current one and everyone else's alone. Returns the Tailscale ports it cleared, and every address Serve still
 * sends to this core afterwards. Each port is read again just before it comes down: an `expose` run meanwhile may have
 * put the current core on that same port, and that entry must stay.
 */
export async function retireOldEntries(
  options: TailscaleOptions,
  { corePort, oldCorePorts }: { corePort: number; oldCorePorts: readonly number[] },
): Promise<Result<{ removed: number[]; live: string[]; failure?: TailscaleFailure }>> {
  const bad = checkPorts(corePort)
  if (bad) return fail(bad)
  const old = oldCorePorts.filter((p) => p !== corePort)
  if (old.length === 0) return { ok: true, removed: [], live: [] }
  const at = await ready(options)
  if (!at.ok) return at
  let now = await readServe(options, at.bin, corePort, old)
  if (!now.ok) return now
  const removed: number[] = []
  // Once one port came down, a later failure still returns what came down (with the failure), so its address is
  // forgotten now and not left allowed until the next unexpose. live is then from the last read that worked.
  let live = liveOrigins(now.uses)
  const stopped = (failure: TailscaleFailure) => (removed.length > 0 ? { ok: true as const, removed, live, failure } : fail(failure))
  for (const port of staleEntries(now.uses, at.dnsName)) {
    // The first read may be seconds old by now (tailscale can be slow to answer): read once more right before.
    now = await readServe(options, at.bin, corePort, old)
    if (!now.ok) return stopped(now.failure)
    live = liveOrigins(now.uses)
    if (!staleEntries(now.uses, at.dnsName).includes(port)) continue
    const taken = await removeEntries(options, at.bin, [port])
    if (!taken.ok) return stopped(taken.failure)
    removed.push(port)
  }
  if (removed.length > 0) {
    now = await readServe(options, at.bin, corePort, old)
    if (!now.ok) return stopped(now.failure)
  }
  return { ok: true, removed, live: liveOrigins(now.uses) }
}
