import type { Extension, ExtensionPanel } from '@kothar/extension-api'
import { iconRef } from './icons.ts'
import type { PanelTab } from './shared.ts'

// What the UI gets of a panel: where it shows, its keys and whether it has a launcher in the left sidebar. Anything else an
// extension put there is dropped, and a placement, shortcut or launcher of the wrong kind is left out.
//
// Its title: anything the sidebars show (a tab, a dock that's also a tab, a launcher) is called what its extension is
// called (Extension.name, as Settings' Installed rows list it), so a tab's hint, its heading and the extension can never
// disagree. Only a popup or dock with no tab or launcher, or a Context section, has a title of its own (falling back to
// the name).
//
// Its icon is any of Kothar's or one of the extension's own (given the extension rather than its id).
export function panelTabOf(extension: string | Pick<Extension, 'id' | 'icons'>, panel: ExtensionPanel, name: string): PanelTab {
  const owner = typeof extension === 'string' ? { id: extension } : extension
  const { id, placement, shortcut, launcher, tab } = panel
  // An icon that's neither Kothar's nor the extension's is dropped, so the tab falls back to a letter rather than a blank.
  const icon = iconRef(owner, panel.icon)
  const inSidebar =
    placement === undefined || placement === 'tab' || (placement === 'dock' && tab !== false) || (placement === 'popup' && launcher === true)
  const own = typeof panel.title === 'string' && panel.title.trim() ? panel.title.trim() : undefined
  return {
    extension: owner.id,
    id,
    title: inSidebar || !own ? name : own,
    ...(icon && { icon }),
    ...((placement === 'popup' || placement === 'dock' || placement === 'header') && { placement }),
    ...(placement === 'popup' && panel.size === 'full' && { size: 'full' as const }),
    // A header button has no keys or launcher: it's in view in the chat's header.
    ...(placement !== 'header' && typeof shortcut === 'string' && shortcut.trim() && { shortcut: shortcut.trim() }),
    ...(placement !== 'header' && launcher === true && { launcher }),
    ...(placement === 'dock' && tab === false && { tab: false as const }),
  }
}
