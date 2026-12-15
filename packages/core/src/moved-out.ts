// Extensions that used to come with Kothar and are community extensions now (Git and Notes, then most of the rest), each in its own repo, installed from the
// Marketplace like any other; Kothar never downloads them on its own. An older install that had one on is told once,
// with an Install button, until it installs it or says Not now (settings.movedOut). Nothing of theirs moves: their
// settings stay under settings.extensions.<id> and their files in <garage>/extensions/<id>/ and chats/<space>/<id>/,
// all of which a community extension with the same id reads, so installing one picks everything back up. A chat one
// owned (Home's) stays in the garage, hidden, until it's back (chat-lifecycle.ts).
import type { Settings } from './chat-store.ts'

type Saved = NonNullable<Settings['extensions']>[string] | undefined

/** One extension that left Kothar: in which round (MOVED_OUT_VERSION) and whether an install had it on. */
type MovedOut = { id: string; name: string; repo: string; version: number; wasOn: (saved: Saved) => boolean }

// On by default, so on unless the install turned it off; Home was always on, so its saved switch never says off.
const unlessOff = (saved: Saved) => saved?.enabled !== false
// Off by default, so on only if the install turned it on.
const ifOn = (saved: Saved) => saved?.enabled === true
// Usage limits' page was part of Kothar, always on; what left is its Switch automatically, which was on only if set.
const switching = (saved: Saved) => saved?.switch === true

/** The extensions that left Kothar for the Marketplace, by id, with their names and repos. */
export const MOVED_OUT: readonly MovedOut[] = [
  { id: 'git', name: 'Git', repo: 'billwang7599/kothar-git', version: 1, wasOn: unlessOff },
  { id: 'notes', name: 'Notes', repo: 'billwang7599/kothar-notes', version: 1, wasOn: unlessOff },
  { id: 'account-rotation', name: 'Account switching', repo: 'billwang7599/kothar-account-rotation', version: 2, wasOn: switching },
  { id: 'artifacts', name: 'Artifacts', repo: 'billwang7599/kothar-artifacts', version: 2, wasOn: unlessOff },
  { id: 'browser', name: 'Browser', repo: 'billwang7599/kothar-browser', version: 2, wasOn: unlessOff },
  { id: 'deep-research', name: 'Research', repo: 'billwang7599/kothar-deep-research', version: 2, wasOn: unlessOff },
  { id: 'home', name: 'Home', repo: 'billwang7599/kothar-home', version: 2, wasOn: unlessOff },
  { id: 'inspector', name: 'Inspector', repo: 'billwang7599/kothar-inspector', version: 2, wasOn: unlessOff },
  { id: 'podcast', name: 'Podcast', repo: 'billwang7599/kothar-podcast', version: 2, wasOn: ifOn },
  { id: 'second-opinion', name: 'Second opinion', repo: 'billwang7599/kothar-second-opinion', version: 2, wasOn: ifOn },
  { id: 'bookmarks', name: 'Bookmarks', repo: 'billwang7599/kothar-bookmarks', version: 3, wasOn: unlessOff },
]

// 1: Git and Notes left Kothar. 2: Account switching, Artifacts, Browser, Research, Home, Inspector, Podcast and Second
// opinion did too. 3: Bookmarks.
export const MOVED_OUT_VERSION = 3

/**
 * Once per round (MOVED_OUT_VERSION): an older install (one with a settings.json from before) is offered each
 * extension that left in a round it hasn't seen and that it had on. Each one's saved switch goes, so it stays off until
 * the user turns the community extension on through its usual confirm; everything else it saved stays. A new install
 * offers none. Returns whether settings changed.
 */
export function moveOut(settings: Settings, existed: boolean): boolean {
  const seen = settings.movedOutVersion ?? 0
  if (seen >= MOVED_OUT_VERSION) return false
  settings.movedOutVersion = MOVED_OUT_VERSION
  if (!existed) return true
  const left = MOVED_OUT.filter(({ version }) => version > seen)
  const had = left.filter(({ id, wasOn }) => wasOn(settings.extensions?.[id])).map(({ id }) => id)
  for (const { id } of left) {
    const saved = settings.extensions?.[id]
    if (!saved || !('enabled' in saved)) continue
    const { enabled: _, ...kept } = saved
    settings.extensions = { ...settings.extensions, [id]: kept }
  }
  const offered = [...(settings.movedOut ?? []), ...had.filter((id) => !settings.movedOut?.includes(id))]
  if (offered.length) settings.movedOut = offered
  return true
}

/** The notice's entries still to show: offered, and not running since (installed, it waits for a restart). */
export function movedOutNotice(settings: Settings, running: (id: string) => boolean) {
  return MOVED_OUT.filter(({ id }) => settings.movedOut?.includes(id) && !running(id)).map(({ id, name, repo }) => ({ id, name, repo }))
}

/** Drops id from the notice (Not now, or it runs again). Returns whether settings changed. */
export function dropMovedOut(settings: Settings, id: string): boolean {
  if (!settings.movedOut?.includes(id)) return false
  const rest = settings.movedOut.filter((other) => other !== id)
  if (rest.length) settings.movedOut = rest
  else delete settings.movedOut
  return true
}
