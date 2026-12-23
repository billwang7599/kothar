// The Computers section's state, outside React: window.kothar.servers' list and connection (desktop), the server's
// hello and its access.* replies (connection.ts serverFrames). Read with useSyncExternalStore; nothing here runs until
// the section is first drawn.
//
// Text from a server or about one (names, addresses, errors, versions, warnings) is untrusted: it's only ever drawn as
// React text, never HTML or a link, and plain() strips control characters and caps its length here.
import { serverFrames } from '../connection.ts'
import { clearNotRemoved, forgetAsking, notRemoved, settleRemovals } from './removing.ts'
import type { Computer, ComputerProblem, Connection, ServersBridge, ServersState } from './types.ts'

const COMPUTERS_KEY = 'kothar.computers'

/** Untrusted text as one short plain line. */
export function plain(text: unknown, max = 200) {
  // eslint-disable-next-line no-control-regex
  const line = String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, ' ').trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}

const CONNECTIONS: readonly Connection[] = ['here', 'connecting', 'connected', 'reconnecting', 'failed']

function cleanComputer(raw: unknown): Computer | undefined {
  const c = raw as Partial<Computer> | null
  if (!c || typeof c.id !== 'string' || !c.id) return undefined
  return {
    id: c.id,
    name: plain(c.name, 64) || 'Server',
    kind: c.kind === 'ssh' ? 'ssh' : 'tailscale',
    address: plain(c.address, 120),
    deviceId: plain(c.deviceId, 64),
    addedAt: Number(c.addedAt) || 0,
  }
}

export function cleanProblem(raw: unknown): ComputerProblem | undefined {
  const p = raw as Partial<ComputerProblem> | null
  if (!p || typeof p.message !== 'string') return undefined
  return { kind: plain(p.kind, 40), message: plain(p.message, 300) }
}

/** What the desktop sends, checked: anything unexpected falls back to This Mac with nothing listed. */
export function cleanState(raw: unknown): ServersState {
  const s = (raw ?? {}) as Partial<ServersState>
  const computers = Array.isArray(s.computers) ? s.computers.map(cleanComputer).filter((c): c is Computer => !!c) : []
  const current = typeof s.current === 'string' && computers.some((c) => c.id === s.current) ? s.current : null
  const connection = CONNECTIONS.includes(s.connection as Connection) ? (s.connection as Connection) : current ? 'connecting' : 'here'
  const error = cleanProblem(s.error)
  return { computers, current, connection, ...(error && { error }) }
}

/** The server's hello, as the window can speak to it or not (§3 of the self-host design). */
export type Version = { app: string; fits: true } | { app: string; fits: false; newer: boolean }
export function versionOf(hello: typeof serverFrames.hello): Version | undefined {
  if (!hello) return undefined
  const app = plain(hello.app, 24)
  const protocol = Number(hello.protocol)
  const min = Number(hello.min)
  if (!Number.isFinite(protocol) || !Number.isFinite(min)) return { app, fits: false, newer: false }
  if (min > 1) return { app, fits: false, newer: true }
  if (protocol < 1) return { app, fits: false, newer: false }
  return { app, fits: true }
}

export type DeviceRow = { id: string; name: string; createdAt: number; lastSeenAt: number | null }
export type Devices = { rows?: DeviceRow[]; warning?: string; error?: string; asked: boolean }

/** notRemoved: ids of servers whose remove, asked while the window showed them, failed (removing.ts): still listed. */
export type ComputersSnapshot = ServersState & { loaded: boolean; version?: Version; devices: Devices; notRemoved?: string[] }

let snapshot: ComputersSnapshot = { computers: [], current: null, connection: 'here', loaded: false, devices: { asked: false } }
const listeners = new Set<() => void>()
let stop: (() => void) | undefined

function set(next: Partial<ComputersSnapshot>) {
  snapshot = { ...snapshot, ...next }
  for (const listener of listeners) listener()
}

const bridge = (): ServersBridge | undefined => (typeof window === 'undefined' ? undefined : window.kothar?.servers)

function takeState(raw: unknown) {
  const state = cleanState(raw)
  // A server removed while the window showed it is forgotten once a list comes without it, on a page that doesn't show
  // it (removing.ts).
  settleRemovals((raw as { computers?: unknown } | null)?.computers)
  // The quiet entry opens as the section next launch once a server is listed (sidebar.tsx).
  try {
    if (state.computers.length) localStorage.setItem(COMPUTERS_KEY, '1')
    else localStorage.removeItem(COMPUTERS_KEY)
  } catch {}
  set({ ...state, error: state.error, loaded: true, notRemoved: notRemoved() })
}

/** Remove or a switch picked: the section stops saying an earlier remove failed (notRemoved). */
export function dismissNotRemoved() {
  clearNotRemoved()
  if (snapshot.notRemoved?.length) set({ notRemoved: [] })
}

function takeFrame(message: { type: string }) {
  if (message.type === 'hello') return set({ version: versionOf(serverFrames.hello) })
  const m = message as { type: string; devices?: unknown; warning?: unknown; message?: unknown; request?: unknown }
  if (m.type === 'access.devices') {
    const rows = (Array.isArray(m.devices) ? m.devices : []).flatMap((raw): DeviceRow[] => {
      const d = raw as Partial<DeviceRow> | null
      if (!d || typeof d.id !== 'string') return []
      return [{ id: plain(d.id, 64), name: plain(d.name, 100) || 'A computer', createdAt: Number(d.createdAt) || 0, lastSeenAt: typeof d.lastSeenAt === 'number' ? d.lastSeenAt : null }]
    })
    set({ devices: { asked: true, rows, ...(typeof m.warning === 'string' && { warning: plain(m.warning, 300) }) } })
  } else if (m.type === 'access.error' && typeof m.request === 'string' && m.request.startsWith('access.device')) {
    set({ devices: { ...snapshot.devices, asked: true, error: plain(m.message, 300) || 'That didn’t work.' } })
  }
}

function start() {
  const servers = bridge()
  serverFrames.on = takeFrame
  if (serverFrames.hello) snapshot = { ...snapshot, version: versionOf(serverFrames.hello) }
  if (!servers) return () => (serverFrames.on = undefined)
  const off = servers.onChange(takeState)
  void Promise.all([servers.list(), servers.status()]).then(
    ([list, status]) => takeState({ ...list, ...status }),
    () => set({ loaded: true }),
  )
  return () => {
    off()
    serverFrames.on = undefined
  }
}

export function subscribe(listener: () => void) {
  listeners.add(listener)
  stop ??= start()
  return () => {
    listeners.delete(listener)
    if (listeners.size) return
    stop?.()
    stop = undefined
  }
}

export const read = () => snapshot

/** Asks the server this window shows for its paired computers (its core's front door answers this socket only). */
export function askDevices() {
  set({ devices: { ...snapshot.devices, asked: true, error: undefined } })
  serverFrames.send?.({ type: 'access.devices.list' })
}

export function signOut(deviceId: string) {
  serverFrames.send?.({ type: 'access.device.revoke', deviceId })
}

/** Tests: back to nothing loaded. */
export function resetForTests() {
  stop?.()
  stop = undefined
  listeners.clear()
  snapshot = { computers: [], current: null, connection: 'here', loaded: false, devices: { asked: false } }
  forgetAsking()
}
