// What launch code needs from extension views without loading them (extension-view.tsx loads late, through
// extension-viewer.tsx): the two link contexts main.tsx provides, and the stale-view spread the panels put round a view.
import { createContext } from 'react'

// Opens a page of Kothar's Settings, and scrolls to the element with id anchor on it: what a link to
// kothar:settings/<page>#<anchor> does (such as the Inspector's Edit, to an extension's prompt). Without it (in tests,
// say) such a link is plain text.
export type OpenSettingsLink = (page: string, anchor?: string) => void
export const SettingsLinkContext = createContext<OpenSettingsLink | undefined>(undefined)
// Opens the Marketplace on one of its lists, as Settings' Add servers… and Add skills… buttons do: what a link to
// kothar:marketplace/tool (MCP servers) or kothar:marketplace/skill does; with id (kothar:marketplace/skill/<id>), on
// that skill's pane, or on the list if it's gone. Without it, such a link is plain text.
export type OpenMarketplaceLink = (kind: 'tool' | 'skill', id?: string) => void
export const MarketplaceLinkContext = createContext<OpenMarketplaceLink | undefined>(undefined)

/**
 * Spread on what holds a view or panel drawn from another chat while this chat's own is on its way (state.ts follow):
 * it shows, so nothing blinks, but can't be clicked or typed in, and reads as busy.
 */
export const whileStale = (stale: boolean | undefined) => (stale ? { inert: true, 'aria-busy': true } : {})
