// Loading the extensions that come with Kothar, and what any extension's settings read as. The ones the user installed are
// community-import.ts.
import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { setImmediate as nextEventLoopTurn } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'
import type { Extension, ExtensionValues } from '@kothar/extension-api'
import { checkIcons } from './icons.ts'
import { settingProblem } from './shared.ts'

const MISSING_PACKAGE = /^Cannot find (?:package|module) '((?:@[^/']+\/)?[^/'.:][^/':]*)(?:\/[^']*)?'/

export function loadErrorOf(error: unknown, community = false) {
  if (!(error instanceof Error)) return String(error)
  const notFound = ['MODULE_NOT_FOUND', 'ERR_MODULE_NOT_FOUND'].includes(String((error as NodeJS.ErrnoException).code))
  const missing = notFound && MISSING_PACKAGE.exec(error.message)
  if (!missing) return error.message
  // A community extension's main.mjs must carry its packages; nothing installs them for it.
  if (community) return `it imports ${missing[1]}, which its main.mjs doesn't bundle`
  return `${missing[1]} isn't installed. Run npm install in the Kothar folder, then restart Kothar.`
}

export async function loadExtensions(dir: string) {
  const extensions: Extension[] = []
  const brokenExtensions: { id: string; loadError: string }[] = []
  if (!existsSync(dir)) return { extensions, brokenExtensions }
  for (const id of readdirSync(dir).sort()) {
    const entry = join(dir, id, 'index.ts')
    if (!existsSync(entry)) continue
    // Each import holds the process while it's read: apart, they leave the desktop app's window its frames.
    await nextEventLoopTurn()
    try {
      const extension: Extension | undefined = (await import(pathToFileURL(entry).href)).default
      if (!extension) throw new Error('it has no default export')
      if (extension.id !== id) throw new Error(`its id "${extension.id}" is not its folder's name`)
      if (extension.settings?.some((s) => s.key === 'enabled')) throw new Error('"enabled" is not a setting key')
      checkIcons(extension)
      extensions.push(extension)
    } catch (error) {
      console.error(`Skipped the extension in ${join(dir, id)}: ${error instanceof Error ? error.message : error}`)
      brokenExtensions.push({ id, loadError: loadErrorOf(error) })
    }
  }
  return { extensions, brokenExtensions }
}

// needs: whether an extension a setting requires runs now; a setting whose extension doesn't reads as its default.
export const valuesOf = (
  extension: Extension,
  saved: Record<string, unknown> = {},
  list = extension.settings,
  needs?: (id: string) => boolean,
): ExtensionValues =>
  Object.fromEntries(
    (list ?? []).map((setting) => {
      if (setting.requires !== undefined && needs && !needs(setting.requires)) return [setting.key, setting.default]
      const value = saved[setting.key]
      const blank = setting.type === 'text' && !String(value).trim()
      return [setting.key, blank || settingProblem(setting, value) ? setting.default : (value as ExtensionValues[string])]
    }),
  )

/** The name of one of an extension's hooks: any of its members that's a function. */
export type ExtensionHook = {
  [K in keyof Extension]-?: NonNullable<Extension[K]> extends (...args: never[]) => unknown ? K : never
}[keyof Extension]
