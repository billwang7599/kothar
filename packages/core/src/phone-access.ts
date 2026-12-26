// Phone access: one switch in Settings that lets the user's phone or tablet open Kothar from this computer (the desktop
// app on a Mac, or a server) over their own Tailscale network. No account and no service of ours.
//
// On: Tailscale Serve publishes the core's loopback port at https://<this computer>.<tailnet>.ts.net/ (tailscale.ts,
// Kothar's own entry only), and that exact address becomes the one public Origin devices may come from
// (remote-access.ts). The phone then pairs once with a one-time code. Off: Kothar's entry comes down, the address is
// forgotten, and every phone's open socket is closed (device-sockets.ts); paired phones stay listed, so turning it on
// again lets them back in without pairing again. Signing one out is what cuts it off for good.
//
// The steps, their checks and the undo are share-on-tailscale.ts, shared with the CLI; this file asks for them from the
// window's switch and answers in its words, and passes the CLI's reads and changes on to share-state.ts.
//
// Nothing runs until the user asks: reading the state while off runs no tailscale at all. Problems come back in
// Kothar's own words with the next step (tailscale.ts never passes Tailscale's output on).
import type { RemoteAccess } from './remote-access.ts'
import { problemOf, share, stopSharing, type ShareDeps, type ShareFailure } from './share-on-tailscale.ts'
import { openShareState } from './share-state.ts'
import type { AccessReply, AccessRequest } from './shared.ts'
import { publishedCore, type TailscaleOptions } from './tailscale.ts'

export type PhoneDeps = {
  /** The front door if it's open. */
  access: () => RemoteAccess | undefined
  /** Opens the front door now (the desktop app with nothing paired yet has none). */
  open: () => RemoteAccess
  tailscale: TailscaleOptions
  garage: string
  corePort: () => number
}

type PhoneReply = Extract<AccessReply, { type: 'access.phone' }>

const reply = (access: RemoteAccess | undefined, rest: Omit<PhoneReply, 'type' | 'devices'>): PhoneReply => ({
  type: 'access.phone',
  ...rest,
  devices: access?.devices() ?? [],
})

/** Whether phone access is on, and while it is, whether Tailscale still carries it. Off runs nothing. */
export async function phoneStatus(deps: PhoneDeps): Promise<PhoneReply> {
  const access = deps.access()
  const origin = access?.publicOrigins()[0]
  if (!access || !origin) return reply(access, { on: false })
  const url = `${origin}/`
  if (access.damaged) return reply(access, { on: true, url, problem: { kind: 'damaged', message: access.damaged } })
  const published = await publishedCore(deps.tailscale, { corePort: deps.corePort() })
  if (!published.ok) return reply(access, { on: true, url, problem: problemOf(published.failure) })
  if (!published.kothar.some((exposure) => new URL(exposure.url).origin === origin)) {
    return reply(access, {
      on: true,
      url,
      problem: { kind: 'not-shared', message: 'Tailscale isn’t sharing Kothar any more. Turn off “Let paired devices open Kothar”, then on again.' },
    })
  }
  return reply(access, { on: true, url, ...(published.warnings.length && { warnings: published.warnings }) })
}

const TURN_OFF = 'To take it down, turn on “Let paired devices open Kothar”, then turn it off again.'

/** Turns phone access on, on 443 or the first free usual port when that one is taken. */
export async function phoneOn(deps: PhoneDeps, sharing: ShareDeps): Promise<PhoneReply> {
  const result = await share(sharing, { orFreePort: true })
  if (!result.ok) return failed(deps, result, (why) => `${why} Paired devices can’t get in, but Kothar’s entry may still be in Tailscale. ${TURN_OFF}`)
  return reply(deps.access(), { on: true, url: result.url, ...(result.warnings.length && { warnings: result.warnings }) })
}

/** Turns phone access off, which closes every phone's socket at once (device-sockets.ts). Paired phones stay listed. */
export async function phoneOff(deps: PhoneDeps, sharing: ShareDeps): Promise<PhoneReply> {
  const result = await stopSharing(sharing)
  if (!result.ok) return failed(deps, result, (why) => `Paired devices can’t get in any more, but Kothar’s entry may still be in Tailscale. ${why} ${TURN_OFF}`)
  return reply(deps.access(), { on: false, ...(result.warnings.length && { warnings: result.warnings }) })
}

// While an address is still allowed the switch stays on, so turning it off is right there; an entry left behind with
// the switch off is said in words.
function failed(deps: PhoneDeps, { problem, left }: ShareFailure, entryLeft: (why: string) => string): PhoneReply {
  const [origin] = left.origins
  if (origin) return reply(deps.access(), { on: true, url: `${origin}/`, problem })
  return reply(deps.access(), { on: false, problem: left.entry ? { ...problem, message: entryLeft(problem.message) } : problem })
}

type PhoneRequest = Extract<AccessRequest, { type: `access.phone.${string}` | `access.sharing.${string}` }>
const PHONE_REQUESTS: ReadonlySet<unknown> = new Set<PhoneRequest['type']>(['access.phone.status', 'access.phone.set', 'access.sharing.get', 'access.sharing.set'])

export const isPhoneRequest = (message: unknown): message is PhoneRequest => PHONE_REQUESTS.has((message as { type?: unknown })?.type)

/**
 * One request from the window or the CLI. The switch goes one at a time: a second waits for the first, so on and off
 * never race. The CLI's reads and changes don't wait, since each is over at once and safe beside a switch (share-state.ts).
 */
export function phoneRequests(deps: PhoneDeps) {
  const state = openShareState(deps)
  const sharing: ShareDeps = {
    store: { read: async () => state.read(), change: async (since, change) => state.change(since, change) },
    tailscale: deps.tailscale,
  }
  const answer = async (message: PhoneRequest): Promise<AccessReply> => {
    try {
      switch (message.type) {
        case 'access.sharing.get':
          return { type: 'access.sharing', changed: false, state: state.read() }
        case 'access.sharing.set':
          return { type: 'access.sharing', ...state.change(message.since, message.change) }
        case 'access.phone.status':
          return await phoneStatus(deps)
        case 'access.phone.set':
          return message.on === true ? await phoneOn(deps, sharing) : await phoneOff(deps, sharing)
      }
    } catch (error) {
      return { type: 'access.error', request: message.type, message: error instanceof Error ? error.message : String(error) }
    }
  }
  let queue: Promise<unknown> = Promise.resolve()
  return (message: PhoneRequest): Promise<AccessReply> => {
    if (message.type === 'access.sharing.get' || message.type === 'access.sharing.set') return answer(message)
    const next = queue.then(() => answer(message))
    queue = next
    return next
  }
}
