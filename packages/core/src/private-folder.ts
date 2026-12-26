import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

// <garage>/private: the core's own files no agent may read, in one folder kept from every sandbox (kept-paths.ts): the
// kothar CLI's token (cli-access.ts) and the freeze log, which names chats in every space (freeze-log.ts). One folder
// rather than a list of files, because Linux can't hide a file that is made or replaced while a sandbox runs, only the
// folder it's in (bwrap.ts): what's written here later stays hidden too. Never delete the folder itself: a Linux sandbox
// still running would then see the next one.
export const PRIVATE_DIR = 'private'

export const privateFolder = (garage: string) => join(garage, PRIVATE_DIR)

/** Makes the private folder if it isn't there, for this user only, and returns it. */
export function openPrivateFolder(garage: string): string {
  const dir = privateFolder(garage)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}
