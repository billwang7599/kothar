// What the core keeps about sharing on Tailscale: the addresses devices may come from (devices.json, through
// remote-access.ts) and the core port it was shared with (tailscale.json). The one place a share or a stop is saved,
// for the window and the CLI alike (share-on-tailscale.ts decides what to save, and runs tailscale). Each change is
// synchronous and names the state it was made from, so two at once can't save half of each.
import type { RemoteAccess } from './remote-access.ts'
import type { ShareChange, SharingState } from './shared.ts'
import { publishedPorts, savePublishedPorts } from './tailscale.ts'

export function openShareState(deps: {
  /** The front door if it's open, and opening it now (the desktop app with nothing paired yet has none). */
  access: () => RemoteAccess | undefined
  open: () => RemoteAccess
  garage: string
  corePort: () => number
}) {
  // Counts changes, so on, off and on again is not the state it was. The files' own contents are in the revision too:
  // the start-up clean-up (main.ts) and an older CLI change them without coming through here.
  let changes = 0
  const read = (): SharingState => {
    const access = deps.access()
    const corePorts = publishedPorts(deps.garage)
    const origins = access?.publicOrigins() ?? []
    return {
      revision: JSON.stringify([changes, corePorts, origins]),
      corePort: deps.corePort(),
      corePorts,
      origins,
      ...(access?.damaged && { damaged: access.damaged }),
    }
  }

  const allow = (origin: string) => {
    const { corePort, corePorts } = read()
    // The port first: saved without an address it lets nobody in, while an address or an entry without it could be left
    // behind when the port changes. Only now does devices.json exist, so the next start opens the front door by itself.
    if (corePorts.length !== 1 || corePorts[0] !== corePort) savePublishedPorts(deps.garage, [corePort])
    const access = deps.access() ?? deps.open()
    if (!access.isPublicOrigin(origin)) access.setPublicOrigin(origin, true)
  }

  const forgetExcept = (live: string[], entriesGone: boolean) => {
    const access = deps.access()
    let failed: { error: unknown } | undefined
    for (const origin of access?.publicOrigins() ?? []) {
      if (live.includes(origin)) continue
      try {
        access!.setPublicOrigin(origin, false)
      } catch (error) {
        failed = { error }
      }
    }
    if (failed) throw failed.error
    if (entriesGone) savePublishedPorts(deps.garage, [])
  }

  return {
    read,
    /** Saves a change made from the state `since`, or nothing when that's no longer the current one. */
    change(since: string, change: ShareChange): { changed: boolean; state: SharingState } {
      if (since !== read().revision) return { changed: false, state: read() }
      if ('allow' in change) allow(change.allow)
      else forgetExcept(change.forgetExcept, change.entriesGone)
      changes++
      return { changed: true, state: read() }
    },
  }
}
