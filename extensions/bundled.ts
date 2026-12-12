// A bundled community extension (extensions/bundled.json), for tests that start a core with a list of extensions: the
// pinned release's main.mjs, as the core loads it.
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Extension } from '@kothar/extension-api'

export async function bundled(id: string): Promise<Extension> {
  return (await import(pathToFileURL(join(import.meta.dirname, id, 'main.mjs')).href)).default as Extension
}
