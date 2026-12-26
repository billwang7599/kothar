// The one-time move of lists and logs into each space's own folder.
import { cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { ExtensionHost } from '@kothar/extension-api'
import { SPACE_DIR } from './list-file.ts'

// Where logs from before they moved into each space's folder are kept, once copied there, in the extension's storage.
export const MOVED_BACKUP = 'moved-to-space-folders'

// Once: lists and logs kept per space in the extension's own storage (<garage>/extensions/processes/<space id>/, before
// every space kept its own files in its folder) are copied into the space's folder, and the old folder moves under
// MOVED_BACKUP rather than being deleted. The copy gets its name only once it's whole, so one cut short is made again
// rather than taken for the space's own folder. A space that already has a processes folder, or that Kothar no longer has,
// is left as it is.
export function moveToSpaceFolders(host: Pick<ExtensionHost, 'storage' | 'chatStorage' | 'chats'>) {
  const old = host.storage?.dir
  if (typeof old !== 'string' || typeof host.chatStorage !== 'function') return
  let names: string[]
  try {
    names = readdirSync(old, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() && entry.name !== MOVED_BACKUP ? [entry.name] : []))
  } catch {
    return
  }
  const spaces = new Set(host.chats().flatMap((chat) => (chat.parentId === undefined ? [chat.id] : [])))
  for (const spaceId of names) {
    if (!spaces.has(spaceId)) continue
    try {
      const to = join(host.chatStorage(spaceId).dir, SPACE_DIR)
      if (existsSync(to)) continue
      const copy = `${to}.moving`
      rmSync(copy, { recursive: true, force: true })
      cpSync(join(old, spaceId), copy, { recursive: true, errorOnExist: true, force: false })
      renameSync(copy, to)
      mkdirSync(join(old, MOVED_BACKUP), { recursive: true })
      renameSync(join(old, spaceId), join(old, MOVED_BACKUP, spaceId))
    } catch {
      // Left where it was, to try again next start.
    }
  }
}
