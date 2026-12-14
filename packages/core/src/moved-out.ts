// Git and Notes used to come with Kothar. They're community extensions now, each in its own repo, installed from the
// Marketplace like any other; Kothar never downloads them on its own. An older install that had one on is told once,
// with an Install button, until it installs it or says Not now (settings.movedOut). Nothing of theirs moves: their
// settings stay under settings.extensions.<id> and their files in <garage>/extensions/<id>/, both of which a community
// extension with the same id reads, so installing one picks everything back up.
import type { Settings } from './chat-store.ts'

/** The extensions that left Kothar for the Marketplace, by id, with their names and repos. */
export const MOVED_OUT: readonly { id: string; name: string; repo: string }[] = [
  { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git' },
  { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes' },
]

// 1: Git and Notes left Kothar.
export const MOVED_OUT_VERSION = 1

/**
 * Once per garage: an older install (one with a settings.json from before) is offered each of Git and Notes it hadn't
 * turned off; they were on by default. Each one's saved switch goes, so it stays off until the user turns the
 * community extension on through its usual confirm; everything else it saved stays. A new install offers neither.
 * Returns whether settings changed.
 */
export function moveOut(settings: Settings, existed: boolean): boolean {
  if ((settings.movedOutVersion ?? 0) >= MOVED_OUT_VERSION) return false
  settings.movedOutVersion = MOVED_OUT_VERSION
  if (!existed) return true
  const had = MOVED_OUT.filter(({ id }) => settings.extensions?.[id]?.enabled !== false).map(({ id }) => id)
  for (const { id } of MOVED_OUT) {
    const saved = settings.extensions?.[id]
    if (!saved || !('enabled' in saved)) continue
    const { enabled: _, ...kept } = saved
    settings.extensions = { ...settings.extensions, [id]: kept }
  }
  if (had.length) settings.movedOut = had
  return true
}

/** The notice's entries still to show: offered, and not running since (installed, it waits for a restart). */
export function movedOutNotice(settings: Settings, running: (id: string) => boolean) {
  return MOVED_OUT.filter(({ id }) => settings.movedOut?.includes(id) && !running(id))
}

/** Drops id from the notice (Not now, or it runs again). Returns whether settings changed. */
export function dropMovedOut(settings: Settings, id: string): boolean {
  if (!settings.movedOut?.includes(id)) return false
  const rest = settings.movedOut.filter((other) => other !== id)
  if (rest.length) settings.movedOut = rest
  else delete settings.movedOut
  return true
}
