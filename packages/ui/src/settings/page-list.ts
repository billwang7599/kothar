/**
 * Settings' pages in order, by id and title: what the window knows of Settings before its code loads (settings-dialog.tsx),
 * for the command palette (⌘P) and search. The same as settings.tsx's SETTINGS_PAGES, which a test holds it to.
 */
export const SETTINGS_PAGE_LIST: readonly { id: string; title: string }[] = [
  { id: 'general', title: 'General' },
  { id: 'engines', title: 'Engines' },
  { id: 'usage', title: 'Usage' },
  { id: 'agents', title: 'Agents' },
  { id: 'plan', title: 'Plan' },
  { id: 'memory', title: 'Memory' },
  { id: 'skills', title: 'Skills' },
  { id: 'mcp-servers', title: 'MCP servers' },
  { id: 'browser', title: 'Browser' },
  { id: 'tools', title: 'Tools and context' },
  { id: 'permissions', title: 'Permissions' },
  { id: 'appearance', title: 'Appearance' },
  { id: 'shortcuts', title: 'Shortcuts' },
  { id: 'extensions', title: 'Extensions' },
]
