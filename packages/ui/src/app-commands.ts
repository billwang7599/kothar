// What the command palette (⌘P) lists: the app's own actions, the open chat's panels as its extensions register them,
// the extensions' own commands for it (ExtensionCommand, the same ones Context's Advanced lists), Settings' pages and the
// theme. Each runs exactly what its button or keys do elsewhere.
import type { ClientMessage, CommandInfo, ExtensionInfo, PanelTab } from '@kothar/core/shared'
import type { PaletteCommand } from './command-palette.tsx'
import { openFromLauncher } from './extension-popups.tsx'
import { extensionTabId, showPanelTab } from './panel-tab.ts'
import { openFoldersPanel } from './chat/space-folders.tsx'
import { commandsHere } from './paired-device.ts'
import { marketplaceName } from './shortcuts.ts'
import { stashInOpenBox } from './drafts.ts'

/** The docs' front page, as the Mac app's Help menu opens it too (desktop main.ts). */
export const DOCS_URL = 'https://kothar.sh/docs/'

type Scheme = 'system' | 'light' | 'dark'

export type AppCommandsContext = {
  /** The open chat, if any: its panels and commands, and the right sidebar, need one. */
  chatId?: string
  panels: PanelTab[]
  commands: CommandInfo[]
  extensions: ExtensionInfo[]
  connected: boolean
  send: (m: ClientMessage) => void
  scheme: Scheme
  setScheme: (scheme: Scheme) => void
  settingsPages: readonly { id: string; title: string }[]
  openSettings: (page?: string) => void
  toggleSidebar: () => void
  toggleContext: () => void
  /** Absent while it can't run (no connection). */
  newSpace?: () => void
  /** Only in the desktop app, which has a folder picker. */
  newSpaceFromFolder?: () => void
  /** Import from your setup: projects, MCP servers, skills and instructions from other agent apps. Absent while it can't run (no connection). */
  importProjects?: () => void
  search: () => void
  /** Find in this chat (⌘F): the open chat's find bar. */
  findInChat?: () => void
  inbox: () => void
  openMarketplace: () => void
  /** The Marketplace's switch: off, its command opens and is named Skills and MCP servers. */
  marketplaceOn?: boolean
  /** The Marketplace's Skills or MCP servers tab, which open whether or not its switch is on. */
  openSkills?: () => void
  openTools?: () => void
  /** Reopens the setup screen on Pick your AI. */
  setup: () => void
  reportBug: () => void
  requestFeature: () => void
}

const SCHEMES: { id: Scheme; label: string }[] = [
  { id: 'light', label: 'Light' },
  { id: 'dark', label: 'Dark' },
  { id: 'system', label: 'System' },
]

const WHERE = { tab: 'sidebar', popup: 'popup', dock: 'beside the chat', header: 'chat header' } as const

/**
 * A panel's own command: a tab shows in its sidebar (which opens); a popup or dock opens as its launcher opens it. Its
 * detail names the extension and where it opens, since one extension can have a tab and a popup of the same title.
 */
function panelCommand(panel: PanelTab, extension: string): PaletteCommand {
  const id = extensionTabId(panel.extension, panel.id)
  const tab = panel.placement !== 'popup' && panel.placement !== 'dock'
  return {
    id: `panel:${id}`,
    label: `${tab ? 'Show' : 'Open'} ${panel.title}`,
    group: 'Panels',
    detail: `${extension} · ${WHERE[panel.placement ?? 'tab']}`,
    shortcut: id,
    words: `panel ${panel.extension} ${panel.id}`,
    run: tab ? () => showPanelTab(id) : () => openFromLauncher(panel),
  }
}

/** Every command the palette lists, grouped, in the order it lists them with nothing typed. */
export function appCommands(c: AppCommandsContext): PaletteCommand[] {
  const nameOf = (extension: string) => c.extensions.find((e) => e.id === extension)?.name ?? extension
  const chatOpen = !!c.chatId
  const general: PaletteCommand[] = [
    { id: 'search', label: 'Search', group: 'General', shortcut: 'search', words: 'find spaces chats messages', run: c.search },
    ...(chatOpen && c.findInChat
      ? [{ id: 'findInChat', label: 'Find in this chat', group: 'General', shortcut: 'findInChat', words: 'search text word page transcript messages', run: c.findInChat }]
      : []),
    ...(c.newSpace ? [{ id: 'newSpace', label: 'New space', group: 'General', shortcut: 'newSpace', words: 'create chat', run: c.newSpace }] : []),
    ...(c.newSpaceFromFolder
      ? [{ id: 'newSpaceFromFolder', label: 'New space from folder…', group: 'General', shortcut: 'newSpaceFromFolder', words: 'create chat open', run: c.newSpaceFromFolder }]
      : []),
    ...(c.importProjects
      ? [{ id: 'importProjects', label: 'Import from your setup…', group: 'General', words: 'import projects add spaces folders repos switch claude codex gemini cursor recent mcp servers skills instructions claude.md agents.md', run: c.importProjects }]
      : []),
    // What ⌘S does in the open chat's message box: sets the draft aside, or on an empty box takes the newest back.
    ...(chatOpen
      ? [{ id: 'stashDraft', label: 'Set the draft aside, or bring it back', group: 'General', shortcut: 'stashDraft', words: 'stash save draft aside restore message box', run: stashInOpenBox }]
      : []),
    { id: 'inbox', label: 'Open Home', group: 'General', shortcut: 'inbox', words: 'inbox waiting approvals cards replies', run: c.inbox },
    { id: 'marketplace', label: `Open ${marketplaceName(c.marketplaceOn ?? true)}`, group: 'General', shortcut: 'marketplace', words: 'marketplace extensions themes skills tools mcp servers install browse', run: c.openMarketplace },
    ...(c.openSkills ? [{ id: 'skills', label: 'Open Skills', group: 'General', words: 'skill write import add library', run: c.openSkills }] : []),
    ...(c.openTools ? [{ id: 'tools', label: 'Open MCP servers', group: 'General', words: 'mcp server tools add connect', run: c.openTools }] : []),
    { id: 'setup', label: 'Open setup', group: 'General', words: 'get started welcome pick your ai engine sign in onboarding', run: c.setup },
    { id: 'docs', label: 'Kothar docs ↗', group: 'General', words: 'help documentation guide manual learn support faq website', run: () => void window.open(DOCS_URL, '_blank', 'noopener,noreferrer') },
    { id: 'reportBug', label: 'Report a bug…', group: 'General', shortcut: 'reportBug', words: 'issue problem crash feedback', run: c.reportBug },
    { id: 'requestFeature', label: 'Request a feature…', group: 'General', shortcut: 'requestFeature', words: 'idea suggest feedback', run: c.requestFeature },
  ]
  const view: PaletteCommand[] = [
    { id: 'toggleSidebar', label: 'Show or hide the left sidebar', group: 'View', shortcut: 'toggleSidebar', words: 'toggle panel spaces', run: c.toggleSidebar },
    ...(chatOpen
      ? [{ id: 'toggleContextPanel', label: 'Show or hide the right sidebar', group: 'View', shortcut: 'toggleContextPanel', words: 'toggle panel context', run: c.toggleContext }]
      : []),
    ...SCHEMES.map(({ id, label }) => ({
      id: `scheme:${id}`,
      label: `${label} theme`,
      group: 'View',
      ...(c.scheme === id && { detail: 'Current' }),
      words: `appearance colour color scheme mode ${id === 'system' ? 'auto' : ''}`,
      run: () => c.setScheme(id),
    })),
  ]
  // The space's folders panel (from its top bar), then each panel of the open chat's extensions, as they register them.
  const panels: PaletteCommand[] = chatOpen
    ? [
        { id: 'panel:folders', label: 'Show folders and files', group: 'Panels', words: 'panel folders files work folder install command', run: openFoldersPanel },
        ...c.panels.filter((panel) => panel.placement !== 'header').map((panel) => panelCommand(panel, nameOf(panel.extension))),
      ]
    : []
  const extensionCommands: PaletteCommand[] =
    chatOpen && c.connected
      ? commandsHere(c.commands).map((command) => ({
          id: `command:${command.extension}/${command.id}`,
          label: command.label,
          group: 'Extensions',
          detail: nameOf(command.extension),
          words: `${command.hint ?? ''} ${command.extension}`,
          run: () => c.send({ type: 'extension.command', chatId: c.chatId!, extension: command.extension, command: command.id }),
        }))
      : []
  const settings: PaletteCommand[] = [
    { id: 'settings', label: 'Open Settings', group: 'Settings', shortcut: 'settings', words: 'preferences options', run: () => c.openSettings() },
    { id: 'shortcuts', label: 'Keyboard shortcuts', group: 'Settings', shortcut: 'shortcuts', words: 'keys bindings remap', run: () => c.openSettings('shortcuts') },
    ...c.settingsPages.map((page) => ({
      id: `settings:${page.id}`,
      label: `${page.title} settings`,
      group: 'Settings',
      words: 'preferences page',
      run: () => c.openSettings(page.id),
    })),
  ]
  return [...general, ...view, ...panels, ...extensionCommands, ...settings]
}
