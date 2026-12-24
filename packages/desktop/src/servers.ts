// Computers: the servers this Mac has paired with, besides This Mac, in <userData>/servers.json (mode 0600, written to
// a temp file and renamed into place). Each holds the device token its server issued when it was paired. The token
// stays in the desktop shell: list() and everything else the window can reach return a Computer, which has no token;
// only secret() hands it out, to the connection (computers.ts) that puts it on the wire.
//
// Nothing is read until something asks, so a Mac that never added a server pays one existsSync at start (computers.ts).
// A damaged file is moved aside as servers.damaged-<time>.json and the list starts empty: the app still starts, and the
// old file is there to look at.
import { randomBytes } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { ComputerError } from './computer-errors.ts'

export const SERVERS_FILE = 'servers.json'
// Kothar server's port unless it was moved (KOTHAR_PORT there).
export const DEFAULT_SERVER_PORT = 4317

export type SshAddress = { host: string; port: number; remotePort: number }

type Common = { id: string; name: string; deviceId: string; token: string; addedAt: number }
export type SavedComputer = (Common & { kind: 'tailscale'; origin: string }) | (Common & { kind: 'ssh'; ssh: SshAddress })

/** A computer as the window sees it: never its token. */
export type Computer = {
  id: string
  name: string
  kind: 'tailscale' | 'ssh'
  /** What the user typed, tidied: box.tailnet.ts.net, or you@box (with :port when it isn't 22). */
  address: string
  deviceId: string
  addedAt: number
}

type State = { servers: SavedComputer[]; current: string | null }
// Omit over each kind of the union, so a new one keeps its kind's own fields.
export type NewComputer = SavedComputer extends infer S ? (S extends SavedComputer ? Omit<S, 'id' | 'addedAt'> : never) : never

const MAX_NAME = 64
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/
// A device token as the server issued it: base64url, or `<routing id>.<secret>` (the form a later hosted router reads;
// the server compares only the secret: tokenSecret in packages/core/src/remote-access.ts). Exactly one dot at most.
const TOKEN = /^(?:[A-Za-z0-9_-]{1,64}\.)?[A-Za-z0-9_-]{16,512}$/
const DEVICE_ID = /^[A-Za-z0-9_-]{1,128}$/

/** A name the user typed, tidied: 1 to 64 characters, no control characters. */
export function cleanName(name: unknown): string {
  const text = typeof name === 'string' ? name.trim() : ''
  if (!text || [...text].length > MAX_NAME || CONTROL.test(text)) throw new ComputerError('bad-name')
  return text
}

export const isToken = (value: unknown): value is string => typeof value === 'string' && TOKEN.test(value)
export const isDeviceId = (value: unknown): value is string => typeof value === 'string' && DEVICE_ID.test(value)

export function isLoopbackHost(hostname: string) {
  return hostname === 'localhost' || hostname === '[::1]' || /^127(\.\d{1,3}){3}$/.test(hostname)
}

/**
 * The origin of a server address the user pasted (what `kothar server expose --tailscale` printed). https only, except
 * to this Mac's own loopback; no credentials, path, query or fragment, and no other scheme. A bare host gets https://.
 */
export function serverOrigin(input: unknown): string {
  let text = typeof input === 'string' ? input.trim() : ''
  if (!text || text.length > 2048 || CONTROL.test(text) || /\s/.test(text)) throw new ComputerError('bad-url')
  if (!/^[a-z][a-z0-9+.-]*:/i.test(text)) text = `https://${text}`
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw new ComputerError('bad-url')
  }
  if (url.protocol === 'http:' || url.protocol === 'ws:') {
    if (!isLoopbackHost(url.hostname)) throw new ComputerError('insecure-url')
    if (url.protocol === 'ws:') throw new ComputerError('bad-url')
  } else if (url.protocol !== 'https:') throw new ComputerError(url.protocol === 'wss:' ? 'bad-url' : 'insecure-url')
  if (url.username || url.password) throw new ComputerError('bad-url')
  if ((url.pathname !== '/' && url.pathname !== '') || url.search || url.hash) throw new ComputerError('bad-url')
  if (!url.hostname) throw new ComputerError('bad-url')
  return url.origin
}

export function cleanPort(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback
  const port = typeof value === 'string' && /^\d{1,5}$/.test(value.trim()) ? Number(value.trim()) : value
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) throw new ComputerError('bad-port')
  return port
}

// user@host, or a host or ssh config alias. ssh would read a leading "-" as an option (-oProxyCommand=… runs a
// program), so a host may only start with a letter, digit or underscore, and holds no spaces, control characters, or
// anything else ssh or a shell treats specially. An IPv6 address may be given bare (ssh's own form for it).
const SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/
const SSH_HOST_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,252}$/
const SSH_HOST_V6 = /^[0-9A-Fa-f]{0,4}(:[0-9A-Fa-f]{0,4}){2,7}$/

/** The SSH host the user typed, checked so ssh can only ever read it as a destination. */
export function sshHost(input: unknown): string {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text || text.length > 320) throw new ComputerError('bad-host')
  const at = text.lastIndexOf('@')
  const user = at === -1 ? undefined : text.slice(0, at)
  const host = at === -1 ? text : text.slice(at + 1)
  if (user !== undefined && !SSH_USER.test(user)) throw new ComputerError('bad-host')
  if (!SSH_HOST_NAME.test(host) && !SSH_HOST_V6.test(host)) throw new ComputerError('bad-host')
  return text
}

export function computerAddress(saved: SavedComputer): string {
  if (saved.kind === 'tailscale') return new URL(saved.origin).host
  return saved.ssh.port === 22 ? saved.ssh.host : `${saved.ssh.host}:${saved.ssh.port}`
}

const publicView = (saved: SavedComputer): Computer => ({
  id: saved.id,
  name: saved.name,
  kind: saved.kind,
  address: computerAddress(saved),
  deviceId: saved.deviceId,
  addedAt: saved.addedAt,
})

function valid(entry: unknown): entry is SavedComputer {
  const e = entry as Partial<SavedComputer> & { ssh?: Partial<SshAddress>; origin?: unknown }
  if (!e || typeof e !== 'object') return false
  if (typeof e.id !== 'string' || !/^[a-z0-9]{1,32}$/.test(e.id)) return false
  if (typeof e.name !== 'string' || !isToken(e.token) || !isDeviceId(e.deviceId)) return false
  if (typeof e.addedAt !== 'number') return false
  try {
    cleanName(e.name)
    if (e.kind === 'tailscale') return serverOrigin(e.origin) === e.origin
    if (e.kind === 'ssh' && e.ssh) {
      sshHost(e.ssh.host)
      return cleanPort(e.ssh.port, 0) === e.ssh.port && cleanPort(e.ssh.remotePort, 0) === e.ssh.remotePort
    }
  } catch {}
  return false
}

function sameAddress(a: NewComputer, b: SavedComputer) {
  if (a.kind === 'tailscale' && b.kind === 'tailscale') return a.origin === b.origin
  if (a.kind === 'ssh' && b.kind === 'ssh')
    return a.ssh.host === b.ssh.host && a.ssh.port === b.ssh.port && a.ssh.remotePort === b.ssh.remotePort
  return false
}

export type ServerStore = ReturnType<typeof serverStore>

export function serverStore(file: string, options: { now?: () => number; log?: (line: string) => void } = {}) {
  const now = options.now ?? Date.now
  const log = options.log ?? ((line) => console.warn('[computers]', line))
  let state: State | undefined

  const read = (): State => {
    if (!existsSync(file)) return { servers: [], current: null }
    try {
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as { servers?: unknown; current?: unknown }
      const servers = parsed?.servers
      if (!Array.isArray(servers) || !servers.every(valid)) throw new Error('damaged')
      if (new Set(servers.map((s) => s.id)).size !== servers.length) throw new Error('damaged')
      const current = typeof parsed.current === 'string' && servers.some((s) => s.id === parsed.current) ? parsed.current : null
      return { servers, current }
    } catch {
      // Kept aside, never deleted; what was in it isn't logged (it holds tokens).
      const aside = join(dirname(file), `servers.damaged-${now()}.json`)
      try {
        renameSync(file, aside)
        log(`${SERVERS_FILE} couldn't be read; kept it as ${aside} and started with no computers.`)
      } catch {
        log(`${SERVERS_FILE} couldn't be read, nor moved aside; starting with no computers.`)
      }
      return { servers: [], current: null }
    }
  }
  const load = () => (state ??= read())
  /** Writes `next`, and only once it's written keeps it: a change that couldn't be saved (a full disk) isn't kept. */
  const save = (next: State) => {
    mkdirSync(dirname(file), { recursive: true })
    const temp = `${file}.${process.pid}.tmp`
    try {
      writeFileSync(temp, JSON.stringify({ servers: next.servers, current: next.current }, null, 2) + '\n', { mode: 0o600 })
      // mode applies only to a new file; a temp file left by a crash keeps the mode it had.
      chmodSync(temp, 0o600)
      renameSync(temp, file)
    } catch (problem) {
      rmSync(temp, { force: true })
      throw problem
    }
    state = next
  }
  const find = (id: unknown) => load().servers.find((s) => s.id === id)

  return {
    /** Whether there's a file at all, without reading it. */
    saved: () => state !== undefined || existsSync(file),
    list: (): Computer[] => load().servers.map(publicView),
    get: (id: unknown): Computer | undefined => {
      const found = find(id)
      return found && publicView(found)
    },
    /** The computer the window shows, or null for This Mac. */
    current: () => load().current,
    /** For the connection only (computers.ts): everything saved, token included. Never send this to the window. */
    secret: (id: unknown): SavedComputer | undefined => find(id),
    /** A newly paired computer; pairing the same address again replaces its token and keeps its id and name. */
    add(entry: NewComputer): Computer {
      const s = load()
      const name = cleanName(entry.name)
      if (!isToken(entry.token) || !isDeviceId(entry.deviceId)) throw new ComputerError('pair-failed', name)
      const again = s.servers.find((saved) => sameAddress(entry, saved))
      const saved = { ...entry, name: again?.name ?? name, id: again?.id ?? randomBytes(6).toString('hex'), addedAt: again?.addedAt ?? now() } as SavedComputer
      save({ ...s, servers: again ? s.servers.map((old) => (old === again ? saved : old)) : [...s.servers, saved] })
      return publicView(saved)
    },
    rename(id: unknown, name: unknown): Computer {
      const found = find(id)
      if (!found) throw new ComputerError('not-found')
      const s = load()
      const renamed = { ...found, name: cleanName(name) }
      save({ ...s, servers: s.servers.map((old) => (old === found ? renamed : old)) })
      return publicView(renamed)
    },
    remove(id: unknown): boolean {
      const s = load()
      if (!find(id)) return false
      save({ servers: s.servers.filter((saved) => saved.id !== id), current: s.current === id ? null : s.current })
      return true
    },
    setCurrent(id: string | null) {
      const s = load()
      if (id !== null && !find(id)) throw new ComputerError('not-found')
      if (s.current === id) return
      save({ ...s, current: id })
    },
  }
}
