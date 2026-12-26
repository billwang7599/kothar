// Phone access: one switch in Settings that lets the user's phone or tablet open Kothar from this computer (the desktop
// app on a Mac, or a server) over their own Tailscale network. No account and no service of ours.
//
// On: Tailscale Serve publishes the core's loopback port at https://<this computer>.<tailnet>.ts.net/ (tailscale.ts,
// Kothar's own entry only), and that exact address becomes the one public Origin devices may come from
// (remote-access.ts). The phone then pairs once with a one-time code. Off: Kothar's entry comes down, the address is
// forgotten, and every phone's open socket is closed (device-sockets.ts); paired phones stay listed, so turning it on again
// lets them back in without pairing again. Signing one out is what cuts it off for good.
//
// Nothing runs until the user asks: reading the state while off runs no tailscale at all. Problems come back in
// Kothar's own words with the next step (tailscale.ts never passes Tailscale's output on).
import { publishCore, publishedCore, publishedPorts, savePublishedPorts, unpublishCore, type TailscaleFailure, type TailscaleOptions } from './tailscale.ts'
import type { RemoteAccess } from './remote-access.ts'
import type { AccessReply, PhoneProblem } from './shared.ts'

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

const problemOf = (failure: TailscaleFailure): PhoneProblem => ({
  kind: failure.kind,
  message: failure.message,
  ...(failure.link && { link: failure.link }),
  ...(failure.command && { command: failure.command }),
})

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

/**
 * Turns phone access on: publishes on Tailscale (443, or the first free usual port when that one is taken), then
 * allows that one address. When anything fails it stays off and says what to do.
 */
export async function phoneOn(deps: PhoneDeps): Promise<PhoneReply> {
  let access = deps.access()
  if (access?.damaged) return reply(access, { on: false, problem: { kind: 'damaged', message: access.damaged } })
  const corePort = deps.corePort()
  const oldCorePorts = publishedPorts(deps.garage)
  let result = await publishCore(deps.tailscale, { corePort, oldCorePorts })
  const freePort = !result.ok && (result.failure.kind === 'port-taken' || result.failure.kind === 'funnel-on') ? result.failure.freePort : undefined
  if (freePort) result = await publishCore(deps.tailscale, { corePort, oldCorePorts, port: freePort })
  if (!result.ok) return reply(access, { on: false, problem: problemOf(result.failure) })
  access ??= deps.open()
  const origin = new URL(result.url).origin
  try {
    // Only now does devices.json exist, so the next start opens the front door by itself.
    access.setPublicOrigin(origin, true)
    savePublishedPorts(deps.garage, [corePort])
  } catch (error) {
    // Not allowed, so no phone gets in; the Tailscale entry it can't use comes down again.
    await unpublishCore(deps.tailscale, { corePort, port: result.port })
    const why = error instanceof Error ? error.message : String(error)
    return reply(access, { on: false, problem: { kind: 'save-failed', message: `Kothar couldn’t save this change: ${why}` } })
  }
  return reply(access, { on: true, url: result.url, ...(result.warnings.length && { warnings: result.warnings }) })
}

/**
 * Turns phone access off: takes down only Kothar's own Tailscale entry and forgets the address, which closes every
 * phone's socket at once (device-sockets.ts). The address is forgotten even when Tailscale can't be reached, since that only
 * ever shuts phones out. Paired phones stay listed.
 */
export async function phoneOff(deps: PhoneDeps): Promise<PhoneReply> {
  const access = deps.access()
  const corePort = deps.corePort()
  const result = await unpublishCore(deps.tailscale, { corePort, oldCorePorts: publishedPorts(deps.garage) })
  const live = new Set(result.ok ? result.live : [])
  let saveProblem: PhoneProblem | undefined
  for (const origin of access?.publicOrigins() ?? []) {
    if (live.has(origin)) continue
    try {
      access!.setPublicOrigin(origin, false)
    } catch (error) {
      saveProblem = { kind: 'save-failed', message: `Kothar couldn’t save this change: ${error instanceof Error ? error.message : String(error)}` }
    }
  }
  if (saveProblem) return reply(access, { on: (access?.publicOrigins().length ?? 0) > 0, problem: saveProblem })
  if (result.ok || result.failure.kind === 'not-installed') {
    savePublishedPorts(deps.garage, [])
    return reply(access, { on: false, ...(result.ok && result.warnings.length && { warnings: result.warnings }) })
  }
  // Phones are shut out already; only Tailscale's entry may be left. tailscale.json stays, so a later off finds it.
  return reply(access, {
    on: false,
    problem: { ...problemOf(result.failure), message: `Paired devices can’t get in any more, but Kothar’s entry may still be in Tailscale. ${result.failure.message}` },
  })
}

export const isPhoneRequest = (message: unknown): message is { type: 'access.phone.status' } | { type: 'access.phone.set'; on: boolean } => {
  const type = (message as { type?: unknown })?.type
  return type === 'access.phone.status' || type === 'access.phone.set'
}

/** One phone request from the window or the CLI. One at a time: a second waits for the first, so on and off never race. */
export function phoneRequests(deps: PhoneDeps) {
  let queue: Promise<unknown> = Promise.resolve()
  return (message: { type: 'access.phone.status' } | { type: 'access.phone.set'; on: boolean }): Promise<AccessReply> => {
    const run = async (): Promise<AccessReply> => {
      try {
        if (message.type === 'access.phone.status') return await phoneStatus(deps)
        return message.on === true ? await phoneOn(deps) : await phoneOff(deps)
      } catch (error) {
        return { type: 'access.error', request: message.type, message: error instanceof Error ? error.message : String(error) }
      }
    }
    const next = queue.then(run, run)
    queue = next
    return next
  }
}
