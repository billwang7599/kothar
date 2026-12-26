import { isAbsolute, resolve } from 'node:path'
import type { Extension } from '@kothar/extension-api'
import { extensionStorageDir } from './extension-files.ts'
import type { Kept } from './kept-paths.ts'
import { within } from './util.ts'

// What extensions keep from agents (Extension.keepFromAgents), as paths: each name inside the extension's own folder
// (host.storage.dir). A name that isn't a string, is absolute or leaves the folder is dropped, so an extension can only
// hide its own files, never what agents work on. Read again each time a sandbox starts, so an extension installed or
// removed since counts. Its whole folder ('.') is one Kothar makes and leaves alone (Kept.folder); a name inside may be
// replaced or deleted by the extension at any time.
export function extensionSecrets(extensions: readonly Pick<Extension, 'id' | 'keepFromAgents'>[], garage: string): Kept[] {
  return extensions.flatMap(({ id, keepFromAgents }) => {
    if (!Array.isArray(keepFromAgents)) return []
    const dir = resolve(extensionStorageDir(garage, id))
    return keepFromAgents.flatMap((name: unknown) => {
      if (typeof name !== 'string' || !name || isAbsolute(name)) return []
      const path = resolve(dir, name)
      if (!within(path, dir)) return []
      return path === dir ? [{ path, folder: true as const }] : [{ path }]
    })
  })
}
