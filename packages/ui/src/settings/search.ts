// Settings search: every setting with the page it's on and the anchor its row carries, matched against what's typed,
// and revealSetting, which shows one (opening its page's Advanced if it's in there) and flashes it.
import { PERMISSION_SWITCHES, type ExtensionInfo, type PromptInfo, type ToolGroup } from '@kothar/core/shared'
import { PERMISSIONS } from '../context-panel.tsx'
import { SSH_HOSTS_ABOUT } from '../ssh-hosts.tsx'
import { shortcutActions } from '../shortcuts.ts'
import { engineName, modelRolesOf } from '../state.ts'
import type { PageProps } from './types.ts'

export type SettingEntry = {
  /** The id of the element it jumps to. */
  anchor: string
  /** The Settings page it's on. */
  page: string
  label: string
  /** The section it's in, shown with the page in the results. */
  section?: string
  /** More words it's found by: its explanation, old names. */
  text?: string
  /** Other names people give it, such as "Dark mode" for Theme, matched and ranked like the label. */
  aliases?: string[]
  advanced?: boolean
}

export const ANCHORS = {
  workFolder: 'setting-work-folder',
  editor: 'setting-open-files-with',
  openWith: 'section-open-files-with',
  openPdfs: 'setting-open-pdfs-with',
  openPictures: 'setting-open-pictures-with',
  openOther: 'setting-open-other-files-with',
  openWithAdd: 'setting-open-with-add-type',
  terminal: 'setting-terminal',
  gitMode: 'setting-where-agents-edit',
  attachments: 'setting-largest-attachment',
  debugMode: 'setting-debug-mode',
  notifications: 'section-notifications',
  updates: 'section-updates',
  fullDiskAccess: 'setting-full-disk-access',
  getStarted: 'setting-get-started',
  engines: 'section-engines',
  accounts: 'section-accounts',
  models: 'section-models',
  engineTools: 'section-engine-tools',
  toolsSummary: 'section-tools-total',
  toolsSections: 'section-tools-sources',
  toolsEvery: 'section-tools-every',
  aboutYou: 'section-about-you',
  workers: 'section-workers',
  prompts: 'section-prompts',
  permissions: 'section-permissions',
  profiles: 'section-profiles',
  defaultProfile: 'setting-default-profile',
  sshHosts: 'setting-ssh-hosts',
  theme: 'section-theme',
  display: 'section-display',
  icons: 'section-icons',
  sidebarNav: 'section-sidebar-navigation',
  shortcuts: 'section-shortcuts',
  workerModels: 'section-worker-models',
  paths: 'section-file-paths',
  tokenCounts: 'section-token-counts',
  usage: 'section-usage',
  browser: 'section-browser',
} as const


export const settingAnchor = (...parts: string[]) => `setting-${parts.join('-').replace(/[^a-z0-9-]/gi, '-')}`

/** The groups Engine tools sorts each engine's tools into, by name; search finds a tool by its group's name too. */
export const TOOL_GROUP_LABELS: Record<ToolGroup, string> = {
  core: 'Core',
  replaced: 'Replaced by Kothar',
  outside: 'Outside Kothar',
}

/** The anchor of one engine tool's row in Engine tools. */
export const engineToolAnchor = (engine: string, tool: string) => settingAnchor('engine-tool', engine, tool)

// The settings every Kothar has, page by page. A function, as the modules it reads may still be loading when this one is.
const fixedEntries = (): SettingEntry[] => [
  // General
  { page: 'general', anchor: ANCHORS.workFolder, section: 'Work folder', label: 'Work folder', text: 'where agents and subagents work folder path' },
  { page: 'general', anchor: ANCHORS.gitMode, section: 'Work folder', label: 'Where agents edit', aliases: ['Worktrees', 'Edit in place'], text: 'git folder in the folder separate branch worktree checkout in place' },
  { page: 'general', anchor: ANCHORS.editor, section: 'Open files with', label: 'Code and text', aliases: ['Open files with', 'Editor'], text: 'code and text files editor file links click vscode cursor zed terminal command default app' },
  { page: 'general', anchor: ANCHORS.openPdfs, section: 'Open files with', label: 'PDFs', text: 'open pdf files with preview skim acrobat default app' },
  { page: 'general', anchor: ANCHORS.openPictures, section: 'Open files with', label: 'Pictures', aliases: ['Images'], text: 'open pictures images photos png jpg with preview default app' },
  { page: 'general', anchor: ANCHORS.openOther, section: 'Open files with', label: 'Everything else', aliases: ['Other files'], text: 'open other files with default app' },
  { page: 'general', anchor: ANCHORS.openWithAdd, section: 'Open files with', label: 'Add a file type', aliases: ['File types'], text: 'open with per file type extension md csv obsidian app' },
  { page: 'general', anchor: ANCHORS.terminal, section: 'Work folder', label: 'Terminal', text: 'Open in Terminal iterm ghostty warp' },
  { page: 'general', anchor: settingAnchor('updates'), section: 'Updates', label: 'Updates', text: 'update new version check for updates now automatically download restart release' },
  { page: 'general', anchor: ANCHORS.fullDiskAccess, section: 'macOS', label: 'Full Disk Access', aliases: ['Folder access'], text: 'macos privacy prompt documents desktop downloads icloud drive external folder allow system settings tcc' },
  { page: 'general', anchor: settingAnchor('notifications'), section: 'Notifications', label: 'Show notifications', text: 'notify alerts' },
  { page: 'general', anchor: settingAnchor('notify', 'needsYou'), section: 'Notifications', label: 'Needs you', text: 'notify permission request question waiting' },
  { page: 'general', anchor: settingAnchor('notify', 'finished'), section: 'Notifications', label: 'Finished', text: 'notify done turn' },
  { page: 'general', anchor: settingAnchor('notify', 'errors'), section: 'Notifications', label: 'Errors', text: 'notify failed' },
  { page: 'general', anchor: ANCHORS.attachments, section: 'Work folder', label: 'Largest attachment', text: 'file size limit upload MB', advanced: true },
  { page: 'general', anchor: ANCHORS.debugMode, section: 'Advanced', label: 'Debug mode', aliases: ['Show background errors'], text: 'debug errors retries memory summaries paused log troubleshoot', advanced: true },
  { page: 'shortcuts', anchor: ANCHORS.shortcuts, section: 'Shortcuts', label: 'Shortcuts', aliases: ['Keyboard shortcuts', 'Keys'], text: 'keyboard keys bindings hotkeys' },
  { page: 'shortcuts', anchor: settingAnchor('shortcuts', 'reset'), section: 'Shortcuts', label: 'Reset all shortcuts', text: 'keyboard keys restore defaults' },
  // Engines
  { page: 'engines', anchor: ANCHORS.getStarted, label: 'Get started', text: 'install sign in first space onboarding' },
  { page: 'usage', anchor: ANCHORS.usage, label: 'Usage', aliases: ['Usage limits', 'Rate limits', 'Limit resets'], text: 'how much used left remaining reset resets weekly session 5-hour five hour quota plan claude codex' },
  { page: 'engines', anchor: ANCHORS.engines, section: 'Engines', label: 'Engines', text: 'turn on harness claude code codex opencode google gemini antigravity agy' },
  { page: 'engines', anchor: 'add-acp-agent', section: 'Engines', label: 'Add ACP agent', text: 'agent client protocol gemini custom engine' },
  { page: 'engines', anchor: ANCHORS.accounts, section: 'Accounts', label: 'Accounts', aliases: ['Sign in', 'API key'], text: 'sign in log in api key active account login' },
  { page: 'engines', anchor: ANCHORS.models, section: 'Models', label: 'Models', aliases: ['Default model'], text: 'model list thinking level order' },
  { page: 'engines', anchor: settingAnchor('models', 'summaries'), section: 'Models', label: 'Summaries', aliases: ['Summary model', 'Memory model'], text: 'model that writes memory summaries cheapest' },
  { page: 'tools', anchor: ANCHORS.engineTools, section: 'Engine tools', label: 'Engine tools', text: 'built-in tools bash edit read off reset to defaults restore' },
  { page: 'tools', anchor: ANCHORS.toolsSummary, label: 'Tools and context', aliases: ['Tokens', 'Context size', 'Tool cost'], text: 'tokens context window cost how much before first message instructions tools mcp extension' },
  { page: 'tools', anchor: ANCHORS.toolsEvery, section: 'Tools and context', label: 'In every message', aliases: ['Instruction files read', 'What agents read'], text: 'about you rules tools learned folder instructions AGENTS.md CLAUDE.md GEMINI.md read every message' },
  { page: 'tools', anchor: ANCHORS.toolsSections, section: 'Tools and context', label: 'Tools by source', text: 'kothar extension mcp server instructions tokens each tool' },
  // Agents
  { page: 'agents', anchor: ANCHORS.aboutYou, section: 'About you', label: 'About you and your rules', aliases: ['About you', 'Global AGENTS.md', 'Profile'], text: 'global instructions AGENTS.md rules preferences every chat' },
  { page: 'agents', anchor: settingAnchor('workers', 'start'), section: 'Subagents', label: 'Let agents start subagents', aliases: ['Subagents'], text: 'spawn_subagent subagents' },
  { page: 'agents', anchor: settingAnchor('workers', 'worktree'), section: 'Subagents', label: 'Own worktree per subagent', text: 'branch checkout git worktree' },
  { page: 'agents', anchor: settingAnchor('workers', 'models'), section: 'Subagents', label: 'Agents pick models', aliases: ['Subagent model'], text: 'spawn_subagent model per subagent choose pick' },
  { page: 'agents', anchor: settingAnchor('workers', 'limit'), section: 'Subagents', label: 'Max running per chat', aliases: ['Subagent limit', 'Max subagents'], text: 'subagents limit parallel at once' },
  { page: 'agents', anchor: ANCHORS.workerModels, section: 'Subagents', label: 'Subagent models', aliases: ['Default subagent model', 'Default model for subagents'], text: 'model subagents use subagents list' },
  { page: 'agents', anchor: ANCHORS.prompts, section: 'Prompts', label: 'Prompts', text: 'Kothar’s own prompts instructions system prompt', advanced: true },
  { page: 'agents', anchor: 'prompt-workers-instructions', section: 'Prompts', label: 'When to start subagents', text: 'subagents prompt instructions', advanced: true },
  // Permissions
  { page: 'permissions', anchor: ANCHORS.profiles, section: 'Profiles', label: 'Profiles', aliases: ['Permission profiles', 'Always ask', 'Read only', 'Allow within space'], text: 'profile preset auto approve allow ask read only within space custom duplicate rename' },
  { page: 'permissions', anchor: ANCHORS.defaultProfile, section: 'Profiles', label: 'Default profile', aliases: ['Profile for new spaces'], text: 'default profile new space permissions make default' },
  ...PERMISSION_SWITCHES.map((name) => ({
    page: 'permissions',
    anchor: settingAnchor('permission', name),
    label: PERMISSIONS[name].label,
    ...(name === 'autoRunCommands' && { aliases: ['Allow commands'] }),
    text: `${PERMISSIONS[name].about} sandbox ask approve`,
  })),
  { page: 'permissions', anchor: ANCHORS.sshHosts, label: 'Allowed SSH hosts', text: SSH_HOSTS_ABOUT },
  // Appearance
  { page: 'appearance', anchor: ANCHORS.theme, label: 'Theme', aliases: ['Dark mode', 'Light mode'], text: 'base color scheme dark light system glass themes' },
  { page: 'appearance', anchor: settingAnchor('sidebar-nav', 'left'), section: 'Sidebar navigation', label: 'Left sidebar', aliases: ['Launchers as icons', 'Launchers as a list'], text: 'sidebar navigation list icons launchers notes artifacts research rows' },
  { page: 'appearance', anchor: settingAnchor('sidebar-nav', 'right'), section: 'Sidebar navigation', label: 'Right sidebar', aliases: ['Tabs as a list', 'Tabs as icons'], text: 'sidebar navigation list icons tabs context git plan rows' },
  { page: 'appearance', anchor: ANCHORS.icons, label: 'Icons', aliases: ['Hide icons', 'Show icons', 'Sidebar icons'], text: 'icon row tabs launchers hide show sidebar panel' },
  { page: 'appearance', anchor: settingAnchor('steps'), section: 'Display', label: 'Thinking and tool calls unfolded', aliases: ['Show thinking', 'Show tool calls'], text: 'steps fold' },
  { page: 'appearance', anchor: settingAnchor('reports'), section: 'Display', label: 'Subagent reports unfolded', text: 'fold report' },
  { page: 'appearance', anchor: settingAnchor('font'), section: 'Display', label: 'Font', aliases: ['Typeface', 'Installed fonts'], text: 'font family archivo system inter atkinson hyperlegible installed custom' },
  { page: 'appearance', anchor: settingAnchor('font-size'), section: 'Display', label: 'Font size', aliases: ['Text size', 'Zoom'], text: 'font text size bigger smaller larger' },
  { page: 'appearance', anchor: settingAnchor('font-weight'), section: 'Display', label: 'Font weight', aliases: ['Bold', 'Light'], text: 'font weight heavier lighter thin thick regular medium semibold' },
  { page: 'appearance', anchor: settingAnchor('chat-width'), section: 'Display', label: 'Chat width', text: 'column narrow wide messages' },
  { page: 'appearance', anchor: settingAnchor('paths', 'header'), section: 'File paths', label: 'Paths at the top of a space', text: 'file paths header' },
  { page: 'appearance', anchor: settingAnchor('paths', 'context'), section: 'File paths', label: 'Paths in the folders panel', text: 'file paths folders files' },
  { page: 'appearance', anchor: settingAnchor('tokens', 'shown'), section: 'Token counts', label: 'Show token counts', text: 'tokens estimate context cost size' },
  // Extensions
  { page: 'extensions', anchor: 'section-built-in-extensions', label: 'Built-in extensions', text: 'turn on off extension mods core extensions' },
  { page: 'extensions', anchor: 'section-community-hub', label: 'Community extensions', text: 'community hub extensions turn on run' },
  { page: 'extensions', anchor: 'section-marketplace', label: 'Marketplace', text: 'turn on off enable marketplace browse themes install an extension plugins store download from folder' },
]

const promptEntry = (page: string, anchor: string, prompt: PromptInfo, section = 'Prompts'): SettingEntry => ({
  page,
  anchor,
  section,
  label: prompt.label,
  text: `prompt reset to default restore ${prompt.description ?? ''}`,
  advanced: true,
})

type IndexProps = Pick<PageProps, 'engines' | 'extensions' | 'corePrompts' | 'communityExtensions' | 'engineTools'> & {
  workFolder?: Pick<PageProps['workFolder'], 'terminals'>
  /** Whether first run is done, which hides Get started. */
  setUp?: boolean
}

/** Every setting there is right now: the fixed ones, then those of the engines, models, prompts and extensions there are. */
export function settingsIndex({ engines, extensions, corePrompts = [], communityExtensions = false, workFolder, engineTools, setUp = false }: IndexProps): SettingEntry[] {
  // Terminal shows only where there's one to pick (macOS).
  const entries = fixedEntries().filter(
    (e) =>
      (e.anchor !== ANCHORS.terminal || !!workFolder?.terminals) &&
      // Updates show only in the packaged desktop app.
      (e.anchor !== settingAnchor('updates') || !!window.kothar?.updates) &&
      // Full Disk Access shows only in the packaged Mac app.
      (e.anchor !== ANCHORS.fullDiskAccess || !!window.kothar?.fullDiskAccess) &&
      (e.anchor !== ANCHORS.getStarted || !setUp),
  )
  for (const engine of engines) {
    entries.push({ page: 'engines', anchor: settingAnchor('engine', engine.id), section: 'Engines', label: engineName(engine) || engine.id, text: engine.id })
    entries.push({ page: 'engines', anchor: `accounts-${engine.id}`, section: 'Accounts', label: `${engineName(engine) || engine.id} accounts`, text: 'sign in api key' })
  }
  // Each tool of an engine that's on, as Engine tools lists them: search opens its engine and group to it.
  const on = new Set(engines.filter((e) => e.enabled).map((e) => e.id))
  for (const engine of engineTools?.engines ?? []) {
    if (!on.has(engine.engine)) continue
    for (const tool of engine.tools) {
      entries.push({ page: 'tools', anchor: engineToolAnchor(engine.engine, tool.name), section: `${engine.name} tools`, label: tool.name, text: `engine tool ${tool.capability ?? ''} ${TOOL_GROUP_LABELS[tool.group]}` })
    }
  }
  for (const role of modelRolesOf(extensions)) {
    entries.push({ page: 'engines', anchor: settingAnchor('models', role.id), section: 'Models', label: `${role.label} models`, text: role.description })
  }
  for (const prompt of corePrompts) entries.push(promptEntry('agents', `prompt-kothar-${prompt.id}`, prompt))
  // As the Shortcuts list shows them: the desktop app's own only in the desktop app.
  for (const action of shortcutActions().filter((a) => !a.desktopOnly || !!window.kothar)) {
    entries.push({ page: 'shortcuts', anchor: settingAnchor('shortcut', action.id), section: 'Shortcuts', label: action.label, text: 'shortcut keys' })
  }
  for (const extension of extensions) {
    if (extension.community && !communityExtensions) continue
    const own = ownPage(extension)
    const page = own ?? `extension:${extension.id}`
    if (own) entries.push({ page, anchor: ANCHORS[own], label: extension.name, aliases: OWN_PAGE_ALIASES[own], text: extension.description })
    // Listed on the Extensions page: an always-on one too, with a page (part of Kothar, Home has none). One with a page
    // of its own (Browser) isn't an extension to the user, so it's never listed there.
    else if (!extension.alwaysOn || hasPageOf(extension)) {
      const section = extension.community ? 'Community extensions' : extension.alwaysOn ? 'Part of Kothar' : 'Built-in extensions'
      entries.push({ page: 'extensions', anchor: settingAnchor('extension', extension.id), section, label: extension.name, text: extension.description })
    }
    if (promptsOnly(extension)) {
      for (const prompt of extension.prompts!) {
        entries.push(promptEntry('agents', `prompt-${extension.id}-${prompt.id.replace(/[^a-z0-9-]/gi, '-')}`, prompt, extension.name))
      }
    }
    if (!hasPageOf(extension)) continue
    entries.push({ page, anchor: settingAnchor('extension-page', extension.id), label: extension.name, text: `${extension.description} extension settings` })
    for (const setting of extension.settings) {
      entries.push({ page, anchor: settingAnchor('extension', extension.id, setting.key), section: extension.name, label: setting.label, text: `${setting.description ?? ''} ${setting.key}${setting.type === 'text' ? ' reset to default restore' : ''}` })
    }
    for (const prompt of extension.prompts ?? []) {
      entries.push(promptEntry(page, `prompt-${extension.id}-${prompt.id.replace(/[^a-z0-9-]/gi, '-')}`, prompt, extension.name))
    }
  }
  return entries
}

/**
 * Parts of Kothar built as extensions that get a Settings page of their own, in the nav beside General and Engines,
 * rather than a row on the Extensions page: by extension id, the page's id (also its ANCHORS key).
 */
export const OWN_PAGES = { browser: 'browser' } as const satisfies Record<string, keyof typeof ANCHORS>
type OwnPage = (typeof OWN_PAGES)[keyof typeof OWN_PAGES]
const OWN_PAGE_ALIASES: Record<OwnPage, string[]> = { browser: ['Chrome', 'Connect Chrome', 'Tab group'] }

/** The page of its own a built-in extension has (OWN_PAGES), if it's one; a community copy never does. */
export const ownPage = (extension: Pick<ExtensionInfo, 'id' | 'community'>): OwnPage | undefined =>
  extension.community ? undefined : (OWN_PAGES as Record<string, OwnPage>)[extension.id]

/**
 * A part of Kothar with a chat of its own (alwaysOn, ownsChat: Home) and only prompts to change: they show in Agents ›
 * Prompts, with no page. Any other always-on one (Processes) is listed with a page, like the rest of the core pieces.
 */
export const promptsOnly = (extension: ExtensionInfo) =>
  !!extension.alwaysOn && !!extension.ownsChat && !extension.setup && !extension.settings.length && !extension.settingsView && !!extension.prompts?.length

// The same test as extensions.tsx's hasPage, kept here so search doesn't import the pages.
const hasPageOf = (extension: ExtensionInfo) =>
  (!extension.alwaysOn || !!(extension.setup || extension.settings.length || extension.settingsView || extension.prompts?.length)) &&
  !promptsOnly(extension)

const fold = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ’']/g, '')

/**
 * The entries every word typed is found in (label, section, page or explanation). A match in the label comes first, one
 * at the start of the label before that.
 */
export function searchSettings(entries: SettingEntry[], query: string, pageTitle: (page: string) => string = (p) => p): SettingEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const scored: { entry: SettingEntry; score: number; i: number }[] = []
  entries.forEach((entry, i) => {
    const names = [entry.label, ...(entry.aliases ?? [])].map(fold)
    const all = `${names.join(' ')} ${fold(entry.section ?? '')} ${fold(pageTitle(entry.page))} ${fold(entry.text ?? '')}`
    if (!words.every((w) => all.includes(w))) return
    const nameScore = (name: string) => (name.startsWith(words[0]!) ? 100 : 0) + words.filter((w) => name.includes(w)).length * 10
    const score = Math.max(...names.map(nameScore)) - (entry.advanced ? 1 : 0)
    scored.push({ entry, score, i })
  })
  const seen = new Set<string>()
  return scored
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((s) => s.entry)
    .filter((e) => !seen.has(e.anchor) && !!seen.add(e.anchor))
}

const FOUND = ['bg-accent/12', 'ring-4', 'ring-accent/12']

// The anchor the latest reveal looks for: an older one still looking gives up.
let seeking: string | undefined

/**
 * Fired (bubbling) on what revealSetting found, before it scrolls there, so a tab that hides it can show it first, as
 * the Extensions page's Built-in and Community tabs do.
 */
export const REVEAL_EVENT = 'kothar-settings-reveal'

/**
 * Shows the element with id anchor once it's drawn: opens each folded part around it (the page's Advanced) without
 * that part remembering it, shows the tab it's on, scrolls to it and flashes it.
 */
export function revealSetting(anchor: string) {
  seeking = anchor
  let tries = 30
  const find = () => {
    if (seeking !== anchor) return
    const target = document.getElementById(anchor)
    if (!target) {
      if (--tries > 0) requestAnimationFrame(find)
      else seeking = undefined
      return
    }
    seeking = undefined
    for (let details = target.closest('details'); details; details = details.parentElement?.closest('details') ?? null) {
      if (details.open) continue
      details.dataset.revealed = ''
      details.open = true
    }
    target.dispatchEvent(new CustomEvent(REVEAL_EVENT, { bubbles: true }))
    target.scrollIntoView?.({ block: 'start' })
    target.classList.add(...FOUND)
    setTimeout(() => target.classList.remove(...FOUND), 1600)
  }
  requestAnimationFrame(find)
}
