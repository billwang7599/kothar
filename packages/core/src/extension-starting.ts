// Which community extension is starting right now, noted on disk while its code gets its first turn (its import, then
// onStart). Extensions run in Kothar's own process, so one that loops for ever there freezes Kothar, and would at every
// start. A note still there at the next start names it: it's left off, and the user is told and can turn it on again. Why
// it's off is kept from then on with what the user turned on (approvals.ts, recordFroze); this note is only for one start.
//
// The note is written without waiting for the disk to flush it: a frozen Kothar that is force-quit leaves it all the same,
// while a power cut in the moment a healthy extension starts most likely doesn't. It's only a hint, so nothing about it
// (damaged, unreadable, no room to write it) ever stops a start.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { communityDir } from './installed-items.ts'

export const startingFile = (garage: string) => join(communityDir(garage), 'starting.json')

/** The extensions no start got past since the user last turned them on: nearly always none, or one. */
export function stuckExtensions(garage: string): string[] {
  try {
    const { ids } = JSON.parse(readFileSync(startingFile(garage), 'utf8')) as { ids?: unknown }
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : []
  } catch {
    return []
  }
}

/** Notes the extension about to run, after any found stuck whose switch isn't off yet; none removes the note. */
export function noteStarting(garage: string, ids: readonly string[]) {
  const file = startingFile(garage)
  try {
    if (!ids.length) return rmSync(file, { force: true })
    mkdirSync(communityDir(garage), { recursive: true })
    writeFileSync(file, JSON.stringify({ ids }))
  } catch {
    // Not written, an extension that never starts freezes the next start too, as it would have. Not removed, a healthy
    // one is left off once, and says so.
  }
}
