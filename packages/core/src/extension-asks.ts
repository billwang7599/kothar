// What an extension asks for, and whether a version asks for more than the user said yes to. The one place that decides
// it, for the core (approvals.ts, marketplace.ts, extension-rpc.ts) and the window's confirmations alike: always against
// what the user approved, never against what happens to be installed. Pure, as the window loads it too.
import type { ExtensionUse } from '@kothar/extension-api'

/** What an extension asks for: its manifest's uses, and whether it keeps running while it's on. */
export type Asks = { uses: readonly ExtensionUse[]; background?: boolean }

/** What one version asks for that the user hasn't said yes to. */
export type NewAsks = { added: ExtensionUse[]; background?: true }

/**
 * Whether uses lets an extension do use. Chat files used to come with memory, so an extension written then, which lists
 * memory, still gets them.
 */
export const allowedBy = (uses: readonly ExtensionUse[]) => (use: ExtensionUse) =>
  uses.includes(use) || (use === 'chatFiles' && uses.includes('memory'))

/** What a version asks for, alone: to send with the user's yes. */
export const asksOf = ({ uses, background }: Asks): Asks => ({ uses, ...(background === true && { background: true }) })

/** What next asks for beyond what the user approved; everything it asks for when they never approved it. */
export function asksBeyond(next: Asks, approved: Asks | undefined): NewAsks {
  const allowed = allowedBy(approved?.uses ?? [])
  return {
    added: next.uses.filter((use) => !allowed(use)),
    ...(next.background === true && approved?.background !== true && { background: true as const }),
  }
}

/** Whether next asks for anything beyond what the user approved. */
export function asksForMore(next: Asks, approved: Asks | undefined): boolean {
  const { added, background } = asksBeyond(next, approved)
  return added.length > 0 || background === true
}
