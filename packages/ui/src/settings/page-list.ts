/**
 * Settings' pages in order, by id and title: what the window knows of Settings before its code loads (settings-dialog.tsx),
 * for the command palette (⌘P) and search. The same as settings.tsx's SETTINGS_PAGES, which a test holds it to. The
 * order follows SETTINGS_GROUPS, so the palette lists pages as the nav does.
 */
export const SETTINGS_PAGE_LIST: readonly { id: string; title: string }[] = [
  { id: 'general', title: 'General' },
  { id: 'appearance', title: 'Appearance' },
  { id: 'shortcuts', title: 'Shortcuts' },
  { id: 'phone', title: 'Paired devices' },
  { id: 'engines', title: 'Engines' },
  { id: 'usage', title: 'Usage' },
  { id: 'agents', title: 'Agents' },
  { id: 'permissions', title: 'Permissions' },
  { id: 'tools', title: 'Tools and context' },
  { id: 'plan', title: 'Plan' },
  { id: 'memory', title: 'Memory' },
  { id: 'skills', title: 'Skills' },
  { id: 'mcp-servers', title: 'MCP servers' },
  { id: 'browser', title: 'Browser' },
  { id: 'marketplace', title: 'Marketplace' },
]

/**
 * Settings' list in groups, each under a small heading (NAV_LABEL): the app itself, how agents run, the features that
 * come with Kothar, and what the user installed. Every page is in one group; a page not named here (an installed
 * extension's page) goes in the last. The third is 'Features', not 'Built in': a heading names what's there, not where it came from.
 */
export const SETTINGS_GROUPS: readonly { title: string; pages: readonly string[] }[] = [
  { title: 'App', pages: ['general', 'appearance', 'shortcuts', 'phone'] },
  { title: 'Agents', pages: ['engines', 'usage', 'agents', 'permissions', 'tools'] },
  { title: 'Features', pages: ['plan', 'memory', 'skills', 'mcp-servers', 'browser'] },
  // The Marketplace first (its switch and Browse…), then each installed community extension's page, by name
  // (settings/extensions.tsx).
  { title: 'Installed', pages: ['marketplace'] },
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
