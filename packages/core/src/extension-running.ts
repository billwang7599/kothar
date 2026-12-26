// Which extensions run: each one's own switch, the Community extensions switch over the community ones, and what an
// extension requires. The settings, the extensions and the community installs change while Kothar runs, so all three are
// read as they are at each call, never copied.
import type { Extension } from '@kothar/extension-api'
import type { Settings } from './settings-type.ts'

export type ExtensionRunningDeps = {
  /** Every extension, which installs, uninstalls and live updates change in place. */
  extensions: readonly Extension[]
  /** Community extensions by id. */
  community: { has: (id: string) => boolean }
  /** Built-in extensions that couldn't load, and why. */
  brokenExtensions: readonly { id: string; loadError: string }[]
  settings: Pick<Settings, 'extensions' | 'communityExtensions'>
}

export function openExtensionRunning({ extensions, community, brokenExtensions, settings }: ExtensionRunningDeps) {
  const extensionById = (id: string) => extensions.find((m) => m.id === id)
  const extensionFor = (id: string) => {
    const extension = extensionById(id)
    if (extension) return extension
    const broken = brokenExtensions.find((m) => m.id === id)
    throw new Error(broken ? `The extension ${id} couldn't load: ${broken.loadError}` : `Unknown extension "${id}"`)
  }
  const communityOn = () => settings.communityExtensions === true
  // A community extension's own switch: off until the user turns it on, whatever it says.
  const ownSwitch = (extension: Extension) => settings.extensions?.[extension.id]?.enabled === true
  // Whether an extension's switch is on: a community extension's only while community extensions are on too.
  const switchedOn = (extension: Extension) => {
    const saved = settings.extensions?.[extension.id]?.enabled
    if (community.has(extension.id)) return communityOn() && saved === true
    if (extension.alwaysOn) return true
    return typeof saved === 'boolean' ? saved : extension.enabledByDefault
  }
  // Whether an extension runs: its switch is on (switchedOn), and so is every extension it requires, all the way down.
  // A loop of requires runs none of them.
  const runs = (extension: Extension, seen: ReadonlySet<string>): boolean => {
    if (!switchedOn(extension)) return false
    if (!extension.requires?.length) return true
    if (seen.has(extension.id)) return false
    const next = new Set([...seen, extension.id])
    return extension.requires.every((id) => {
      const needed = extensionById(id)
      return needed !== undefined && runs(needed, next)
    })
  }
  const isOn = (extension: Extension) => runs(extension, new Set())
  const isOnById = (id: string) => {
    const extension = extensionById(id)
    return extension !== undefined && isOn(extension)
  }
  // Why something that needs the extension with this id can't be used now, or undefined while it runs.
  const neededBy = (id: string) => {
    if (isOnById(id)) return undefined
    const name = extensionById(id)?.name ?? brokenExtensions.find((m) => m.id === id)?.id ?? id
    return `Needs the ${name} extension`
  }

  return { extensionById, extensionFor, communityOn, ownSwitch, switchedOn, isOn, isOnById, neededBy }
}
