import { relative, resolve } from 'node:path'

// What no agent may read on this Mac (startCore's secrets): the app's own folder, <userData>. Chromium keeps the
// window's storage there (Session Storage, Local Storage, caches), and the shell its own files. Nothing an engine needs
// is in it, and keeping all of it covers files added later, temp copies included. Not when KOTHAR_USER_DATA points it at
// the home folder or above, which agents must read.
export function keptFromAgents(userData: string, home: string): string[] {
  const below = relative(resolve(userData), resolve(home))
  const holdsHome = below === '' || (!below.startsWith('..') && !below.startsWith('/'))
  return holdsHome ? [] : [resolve(userData)]
}
