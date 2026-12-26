// Sharing Kothar on the user's own Tailscale network, and stopping: the one policy for both ways to ask, Settings →
// Paired devices (phone-access.ts, in the core) and `kothar server expose` / `unexpose` (the CLI, in its own process).
// It decides the steps, the checks and the undo. Each caller brings its own `tailscale` and its own words for the
// user; the core keeps what's saved (share-state.ts), which the window reads directly and the CLI over its socket.
//
// Sharing: a damaged devices.json stops it before Tailscale is touched; Kothar's entry goes up; then the core saves
// the port and allows the address, and only then can a device come in. When any step fails, the entry this attempt put
// up comes down again. One that was there before, or that someone else has shared through meanwhile, is left alone.
// Whatever is still on after a failure is in the answer (`left`), for the caller to say.
//
// Stopping: Kothar's own entries come down, and every address Tailscale no longer sends here is forgotten, even when
// Tailscale can't be reached, since that only ever shuts devices out.
//
// The window and the CLI may do this at once. Each change names the state it started from (`revision`); when another
// change landed in between, the core refuses it and the steps run again from the new state, so the last one to finish
// leaves entry, address and saved port agreeing.
import type { PhoneProblem, ShareChange, SharingState } from './shared.ts'
import { publishCore, unpublishCore, type TailscaleFailure, type TailscaleOptions } from './tailscale.ts'

export type ShareStore = {
  read: () => Promise<SharingState>
  /** Saves a change made from the state `since`; `changed` is false when that state is no longer the current one. */
  change: (since: string, change: ShareChange) => Promise<{ changed: boolean; state: SharingState }>
}
export type ShareDeps = { store: ShareStore; tailscale: TailscaleOptions }

/** What a failure leaves: the addresses devices may still come from, and whether Kothar's entry may still be up. */
export type Left = { origins: string[]; entry: boolean }
export type ShareFailure = { ok: false; problem: PhoneProblem; freePort?: number; left: Left }
export type Shared = { ok: true; url: string; already: boolean; warnings: string[] } | ShareFailure
export type Stopped = { ok: true; removed: boolean; installed: boolean; warnings: string[] } | ShareFailure

// Each further try means another window or command changed sharing in the seconds since the last one.
const TRIES = 3
const BUSY: PhoneProblem = { kind: 'busy', message: 'Sharing was being changed somewhere else at the same time. Try again.' }

export const problemOf = (failure: TailscaleFailure): PhoneProblem => ({
  kind: failure.kind,
  message: failure.message,
  ...(failure.link && { link: failure.link }),
  ...(failure.command && { command: failure.command }),
})
const saveFailed = (error: unknown): PhoneProblem => ({
  kind: 'save-failed',
  message: `Kothar couldn’t save this change: ${error instanceof Error ? error.message : String(error)}`,
})
const portOf = (origin: string) => Number(new URL(origin).port || 443)

/**
 * Shares the core at https://<this computer>.<tailnet>.ts.net/, on `port` (443 when absent). `orFreePort`: when that
 * port is taken, the first free usual one instead; otherwise the failure names it. Throws only when the core can't be
 * asked at all, with nothing changed.
 */
export async function share({ store, tailscale }: ShareDeps, { port, orFreePort = false }: { port?: number; orFreePort?: boolean } = {}): Promise<Shared> {
  const start = await store.read()
  if (start.damaged) {
    const message = `${start.damaged} Fix or move it, then restart Kothar. Until then no other device can connect.`
    return { ok: false, problem: { kind: 'damaged', message }, left: { origins: start.origins, entry: false } }
  }
  const { corePort } = start
  // The Tailscale ports this attempt put Kothar's entry on, or may have; and whether it found one already there.
  const added = new Set<number>()
  let found = false

  const undo = async (problem: PhoneProblem, freePort?: number): Promise<ShareFailure> => {
    // Without an answer from the core (it quit), nobody else is known to share through the entry: it comes down.
    const now = await store.read().catch(() => start)
    const sharedMeanwhile = (at: number) => now.revision !== start.revision && now.origins.some((origin) => portOf(origin) === at)
    let entry = found
    for (const at of added) {
      if (sharedMeanwhile(at)) entry = true
      else if (!(await unpublishCore(tailscale, { corePort, port: at })).ok) entry = true
    }
    return { ok: false, problem, ...(freePort && { freePort }), left: { origins: now.origins, entry } }
  }

  let state = start
  for (let tries = 0; tries < TRIES; tries++) {
    const oldCorePorts = state.corePorts
    let published = await publishCore(tailscale, { corePort, oldCorePorts, ...(port !== undefined && { port }) })
    const free = published.ok ? undefined : published.failure.freePort
    if (orFreePort && free) published = await publishCore(tailscale, { corePort, oldCorePorts, port: free })
    if (!published.ok) {
      if (published.failure.maybePublished) added.add(published.failure.maybePublished)
      return undo(problemOf(published.failure), published.failure.freePort)
    }
    if (!published.already) added.add(published.port)
    found = published.already && !added.has(published.port)
    try {
      const saved = await store.change(state.revision, { allow: new URL(published.url).origin })
      if (saved.changed) return { ok: true, url: published.url, already: found, warnings: published.warnings }
      state = saved.state
    } catch (error) {
      return undo(saveFailed(error))
    }
  }
  return undo(BUSY)
}

/** Stops sharing: takes down only Kothar's own entries and forgets the addresses. Throws only as `share` does. */
export async function stopSharing({ store, tailscale }: ShareDeps): Promise<Stopped> {
  let state = await store.read()
  let removed = false
  let entry = false
  for (let tries = 0; tries < TRIES; tries++) {
    const result = await unpublishCore(tailscale, { corePort: state.corePort, oldCorePorts: state.corePorts })
    // Nothing can be shared through a Tailscale that isn't there.
    const installed = result.ok || result.failure.kind !== 'not-installed'
    if (result.ok && result.removed.length) removed = true
    entry = !result.ok && installed
    try {
      // While an entry may be left, the saved port stays, so a later stop still finds it.
      const saved = await store.change(state.revision, { forgetExcept: result.ok ? result.live : [], entriesGone: !entry })
      state = saved.state
      if (!saved.changed) continue
    } catch (error) {
      const now = await store.read().catch(() => state)
      return { ok: false, problem: saveFailed(error), left: { origins: now.origins, entry } }
    }
    if (!result.ok && installed) return { ok: false, problem: problemOf(result.failure), left: { origins: state.origins, entry } }
    return { ok: true, removed, installed, warnings: result.ok ? result.warnings : [] }
  }
  return { ok: false, problem: BUSY, left: { origins: state.origins, entry } }
}
