/**
 * Settings' pages in order, by id and title: what the window knows of Settings before its code loads (settings-dialog.tsx),
 * for the command palette (⌘P) and search. The same as settings.tsx's SETTINGS_PAGES, which a test holds it to. The
 * order follows SETTINGS_GROUPS, so the palette lists pages as the nav does.
 */
export const SETTINGS_PAGE_LIST: readonly { id: string; title: string }[] = [
  { id: 'general', title: 'General' },
  { id: 'appearance', title: 'Appearance' },
  { id: 'phone', title: 'Paired devices' },
  { id: 'engines', title: 'Engines' },
  { id: 'usage', title: 'Usage' },
  { id: 'agents', title: 'Agents' },
  { id: 'permissions', title: 'Permissions' },
  { id: 'memory', title: 'Memory' },
  { id: 'skills', title: 'Skills' },
  { id: 'mcp-servers', title: 'MCP servers' },
  { id: 'browser', title: 'Browser' },
  { id: 'marketplace', title: 'Marketplace' },
  { id: 'shortcuts', title: 'Shortcuts' },
  { id: 'plan', title: 'Plan' },
  { id: 'tools', title: 'Tools and context' },
]

/**
 * Settings' list in groups, each under a small heading (NAV_LABEL): the app itself, how agents run, the features that
 * come with Kothar, and what the user installed (rest: a page not named here, an installed extension's, goes there). The
 * third is 'Features', not 'Built in': a heading names what's there, not where it came from. Last, More (folded): pages
 * for people who tune things, shut until opened or gone to. Every page is in one group.
 */
export const SETTINGS_GROUPS: readonly { title: string; pages: readonly string[]; rest?: true; folded?: true }[] = [
  { title: 'App', pages: ['general', 'appearance', 'phone'] },
  { title: 'Agents', pages: ['engines', 'usage', 'agents', 'permissions'] },
  { title: 'Features', pages: ['memory', 'skills', 'mcp-servers', 'browser'] },
  // The Marketplace first, then each installed community extension's page, by name (settings/extensions.tsx).
  { title: 'Installed', pages: ['marketplace'], rest: true },
  { title: 'More', pages: ['shortcuts', 'plan', 'tools'], folded: true },
]

/** Each page's quiet 16 px icon in the nav, from Kothar's one icon set (Icon in panel-icons.tsx). */
export const PAGE_ICONS: Record<string, string> = {
  general: 'sliders',
  appearance: 'palette',
  shortcuts: 'keyboard',
  phone: 'phone',
  engines: 'bolt',
  usage: 'gauge',
  agents: 'sparkle',
  permissions: 'shield',
  tools: 'layers',
  plan: 'checklist',
  memory: 'brain',
  skills: 'book',
  'mcp-servers': 'plug',
  browser: 'globe',
  marketplace: 'puzzle',
}
