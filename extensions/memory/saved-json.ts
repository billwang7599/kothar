// How Memory's small JSON files are read and replaced, so what they hold is never lost: a damaged one is kept under
// another name before anything takes its place, and one that can't be read just now is left alone. (MCP servers keeps its
// files the same way.) A cache or a preview that's simply made again doesn't go through here.
import type { ExtensionStorage } from '@kothar/extension-api'

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

const parsed = (text: string): Record<string, unknown> | undefined => {
  try {
    const value: unknown = JSON.parse(text)
    return isObject(value) ? value : undefined
  } catch {
    return undefined
  }
}

const textOf = (storage: Pick<ExtensionStorage, 'read'>, name: string) => {
  try {
    return storage.read(name)
  } catch (cause) {
    throw new Error(`Kothar can't read ${name} just now, so nothing was changed. Try again in a moment.`, { cause })
  }
}

/** What the file holds; undefined when it's missing or damaged. Throws when it can't be read just now. */
export function readObject(storage: Pick<ExtensionStorage, 'read'>, name: string): Record<string, unknown> | undefined {
  const text = textOf(storage, name)
  return text === undefined ? undefined : parsed(text)
}

/**
 * Moves a damaged file out of the way, never over one moved earlier, and says whether it did; call it before writing or
 * removing the file. Throws when the file can't be read just now. The storage can't rename, so it's copied, then removed.
 */
export function setAside(storage: Pick<ExtensionStorage, 'read' | 'write' | 'remove'>, name: string): boolean {
  const text = textOf(storage, name)
  if (text === undefined || parsed(text)) return false
  const base = `${name}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
  let aside = base
  for (let n = 2; storage.read(aside) !== undefined; n++) aside = `${base}-${n}`
  storage.write(aside, text)
  storage.remove(name)
  return true
}
