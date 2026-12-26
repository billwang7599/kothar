// Community extensions, for what's drawn at launch (Home's suggestions turn them on) and for Settings: the master switch's
// question, the installed ones by name, which have an update waiting, and Uninstall. The Marketplace page itself is in
// marketplace-page.tsx, which loads with Settings.
import type { ClientMessage, ExtensionInfo } from '@kothar/core/shared'
import { confirm, type Tag } from '../controls.tsx'
import { uninstallQuestion } from '../market-shared.tsx'

// What turning community extensions on means, as the install confirm says it (DESIGN.md → What it asks for: tags): one
// sentence, then short tags, each with a short tooltip that never repeats it, then the one line on what stays off.
export const COMMUNITY_RISK = 'They’re other people’s code, and they run inside Kothar with your permissions.'
export const COMMUNITY_TAGS: readonly Tag[] = [
  { label: 'Your files', hint: 'They can read and change them' },
  { label: 'Settings', hint: 'They can read how Kothar is set up' },
  { label: 'Network', hint: 'They can reach the internet' },
  { label: 'Not reviewed', hint: 'Kothar doesn’t check what they do' },
  { label: 'Updates can change it', hint: 'A new version may do something else' },
]
export const COMMUNITY_AFTER = 'Each one stays off until you turn it on.'

/** Turns community extensions on (after asking) or off; whether it went ahead. Settings, Home and setup all use it. */
export async function setCommunityExtensions(enabled: boolean, send: (m: ClientMessage) => void): Promise<boolean> {
  if (enabled) {
    const ok = await confirm({
      text: 'Turn on community extensions?',
      body: COMMUNITY_RISK,
      tags: { label: 'What turning them on allows', items: COMMUNITY_TAGS },
      after: COMMUNITY_AFTER,
      ok: 'Turn on community extensions',
    })
    if (!ok) return false
  }
  send({ type: 'communityExtensions.setEnabled', enabled })
  return true
}

/** The community extensions installed (from the Marketplace or a folder), by name: Settings' Installed rows. */
export const installedExtensions = (extensions: readonly ExtensionInfo[]) =>
  extensions.filter((e) => e.community).sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

/** Whether an extension's update waits for the user (Update / Not now): its Installed row gets a dot. Not now quiets it. */
export const updateWaiting = (extension: ExtensionInfo) => {
  const upgrade = extension.upgrade
  return (upgrade?.status === 'available' || upgrade?.status === 'failed') && !upgrade.muted
}

/** What Uninstall asks, for an installed extension, then sends it. */
export async function uninstallExtension(extension: ExtensionInfo, send: (m: ClientMessage) => void) {
  const local = extension.community?.source === 'local'
  if (await confirm(uninstallQuestion({ kind: 'extension', name: extension.name, local }))) send({ type: 'market.uninstall', kind: 'extension', id: extension.id })
}
