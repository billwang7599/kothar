// Settings → Phone access's state: whether it's on, its address, a pairing code, and the paired devices, from the
// core's access.* replies on this window's socket (connection.ts serverFrames). Read with useSyncExternalStore: the
// first reader asks for the state, nothing runs before, and nothing is kept once the page closes but what's here.
import type { DeviceInfo, PhoneProblem } from '@kothar/core/shared'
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

/** Folds one access.* frame into the state. Exported for tests. */
export function take(frame: Frame, now = Date.now(), schedule = setTimeout) {
  if (frame.type === 'access.phone') {
    const { on, url, problem, warnings, devices } = frame as unknown as Required<PhoneState>
    // Just turned on: the code to pair with comes straight away.
    if (on && state.busy === 'on') newCode()
    return set({ on, url, problem, warnings, devices, busy: undefined, error: undefined, ...(!on && { code: undefined, expired: false }) })
  }
  if (frame.type === 'access.devices') {
    const devices = frame.devices as DeviceInfo[]
    // A device more than before while a code shows: it was just used, so it goes, and the new device shows instead.
    const paired = state.code && state.devices && devices.length > state.devices.length
    return set({ devices, ...(paired && { code: undefined, expired: false }) })
  }
  if (frame.type === 'access.pairing') {
    const code = { code: String(frame.code), expiresAt: Number(frame.expiresAt) }
    clearTimeout(codeTimer)
    codeTimer = schedule(() => set({ expired: true }), Math.max(0, code.expiresAt - now))
    return set({ code, expired: false })
  }
  if (frame.type === 'access.error' && String(frame.request).startsWith('access.')) {
    return set({ busy: undefined, error: String(frame.message) })
  }
}

export function subscribe(reader: () => void) {
  readers.add(reader)
  if (readers.size === 1) {
    serverFrames.listeners.add(take)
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

/** The link a QR code carries: the address, with the code after # so it never reaches a server or a log. */
export const pairLink = (url: string, code: string) => `${url.replace(/\/?$/, '/')}#pair=${encodeURIComponent(code)}`

/** For tests: back to nothing known. */
export function reset() {
  clearTimeout(codeTimer)
  state = {}
}
