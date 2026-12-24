// The state behind Settings → Paired devices: whether it's on, its address, a pairing code, and the paired devices, from the
// core's access.* replies on this window's socket (connection.ts serverFrames). Read with useSyncExternalStore: the
// first reader asks for the state, nothing runs before, and nothing is kept once the page closes but what's here.
import { DEVICE_NAME_MAX, type DeviceInfo, type PhoneProblem } from '@kothar/core/shared'
import { serverFrames } from '../connection.ts'

export type PhoneState = {
  /** Unknown until the first answer. */
  on?: boolean
  url?: string
  problem?: PhoneProblem
  warnings?: string[]
  devices?: DeviceInfo[]
  /** Turning on or off now. */
  busy?: 'on' | 'off'
  code?: { code: string; expiresAt: number }
  /** The code shown ran out. */
  expired?: boolean
  /** A request the core refused, in its words. */
  error?: string
  /** A rename that wasn't saved, and why: shown under that device, whose old name is back. */
  notRenamed?: { id: string; message: string }
}

type Frame = { type: string; [key: string]: unknown }

let state: PhoneState = {}
const readers = new Set<() => void>()
let codeTimer: ReturnType<typeof setTimeout> | undefined

const set = (next: Partial<PhoneState>) => {
  state = { ...state, ...next }
  readers.forEach((reader) => reader())
}

export const read = () => state

// The devices as the core last listed them, and the names given here that it hasn't answered yet, with how many answers
// each still waits for. A new name shows over the list from the moment it's saved, so an older list on its way never
// flashes the old name; the answer to the last rename drops it, and the core's own name shows (the old one if refused).
// `via` is the socket it went out on (each has a send of its own): once that's gone, no answer is coming and the name
// counts for nothing.
type Rename = { name: string; waiting: number; via: typeof serverFrames.send }
let listed: DeviceInfo[] | undefined
const renames = new Map<string, Rename>()
const pending = (id: string) => {
  const rename = renames.get(id)
  return rename?.via === serverFrames.send ? rename : undefined
}
const named = () => listed?.map((device) => ({ ...device, name: pending(device.id)?.name ?? device.name }))
const answered = (id: string) => {
  const rename = renames.get(id)
  if (rename && --rename.waiting <= 0) renames.delete(id)
}

/** Folds one access.* frame into the state. Exported for tests. */
export function take(frame: Frame, now = Date.now(), schedule = setTimeout) {
  if (frame.type === 'access.phone') {
    const { on, url, problem, warnings } = frame as unknown as Required<PhoneState>
    listed = frame.devices as DeviceInfo[]
    // Just turned on: the code to pair with comes straight away.
    if (on && state.busy === 'on') newCode()
    return set({ on, url, problem, warnings, devices: named(), busy: undefined, error: undefined, ...(!on && { code: undefined, expired: false }) })
  }
  if (frame.type === 'access.devices') {
    const devices = (listed = frame.devices as DeviceInfo[])
    if (typeof frame.renamed === 'string') answered(frame.renamed)
    // A device more than before while a code shows: it was just used, so it goes, and the new device shows instead.
    const paired = state.code && state.devices && devices.length > state.devices.length
    return set({ devices: named(), ...(paired && { code: undefined, expired: false }) })
  }
  if (frame.type === 'access.pairing') {
    const code = { code: String(frame.code), expiresAt: Number(frame.expiresAt) }
    clearTimeout(codeTimer)
    codeTimer = schedule(() => set({ expired: true }), Math.max(0, code.expiresAt - now))
    return set({ code, expired: false })
  }
  if (frame.type === 'access.error' && frame.request === 'access.device.rename') {
    const id = String(frame.deviceId)
    answered(id)
    return set({ devices: named(), notRenamed: { id, message: String(frame.message) } })
  }
  if (frame.type === 'access.error' && String(frame.request).startsWith('access.')) {
    return set({ busy: undefined, error: String(frame.message) })
  }
}

export function subscribe(reader: () => void) {
  readers.add(reader)
  if (readers.size === 1) {
    serverFrames.listeners.add(take)
    // An answer that came while nobody read is never coming again.
    renames.clear()
    state = { ...state, notRenamed: undefined }
    // Fresh each time the page opens: Tailscale may have changed meanwhile.
    serverFrames.send?.({ type: 'access.phone.status' })
  }
  return () => {
    readers.delete(reader)
    if (readers.size === 0) serverFrames.listeners.delete(take)
  }
}

export function turn(on: boolean) {
  set({ busy: on ? 'on' : 'off', error: undefined, problem: undefined })
  serverFrames.send?.({ type: 'access.phone.set', on })
}

/** A new one-time code: shown once, gone when the page closes. */
export function newCode() {
  serverFrames.send?.({ type: 'access.pairing.create' })
}

export function signOutDevice(deviceId: string) {
  serverFrames.send?.({ type: 'access.device.revoke', deviceId })
}

/** Shows the new name at once and asks the core to keep it; if it can't, the old name comes back with why. */
export function renameDevice(id: string, to: string) {
  const name = to.slice(0, DEVICE_NAME_MAX)
  const via = serverFrames.send
  if (!via || via({ type: 'access.device.rename', deviceId: id, name }) === false) {
    return set({ notRenamed: { id, message: 'Not renamed: Kothar isn’t connected.' } })
  }
  renames.set(id, { name, waiting: (pending(id)?.waiting ?? 0) + 1, via })
  set({ devices: named(), notRenamed: undefined })
}

/** The link a QR code carries: the address, with the code after # so it never reaches a server or a log. */
export const pairLink = (url: string, code: string) => `${url.replace(/\/?$/, '/')}#pair=${encodeURIComponent(code)}`

/** For tests: back to nothing known. */
export function reset() {
  clearTimeout(codeTimer)
  listed = undefined
  renames.clear()
  state = {}
}
