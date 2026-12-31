// The settings search index and its matching (settings/search.ts has the anchors and placing every page uses). Kept
// out of launch code: only Settings' own search and the ⌘K palette read it, and the palette loads it late (main.tsx).
import { PERMISSION_SWITCHES, switchedOn, type ExtensionInfo, type PermissionSwitch, type PromptInfo } from '@kothar/core/shared'
import { onPairedDevice } from '../paired-device.ts'
import { notificationPrefs } from '../notifications.ts'
import { shortcutActions } from '../shortcuts.ts'
import { engineName, modelRolesOf } from '../state.ts'
import { SSH_HOSTS_HINT, SSH_HOSTS_MORE } from '../ssh-hosts.tsx'
import { PERMISSIONS } from '../context-parts.tsx'
import { ANCHORS, engineToolAnchor, hasRowsOf, isTroubled, placeOf, promptsOnly, settingAnchor, TOOL_GROUP_LABELS, type SettingEntry } from './search.ts'
import type { PageProps } from './types.ts'

// The settings every Kothar has, page by page. A function, as the modules it reads may still be loading when this one is.
const fixedEntries = (): SettingEntry[] => [
  // General
  { page: 'general', anchor: ANCHORS.workFolder, label: 'Work folder', aliases: ['Where are my files', 'My files'], text: 'where agents and subagents work folder path' },
  { page: 'general', anchor: ANCHORS.gitMode, label: 'Where agents edit', aliases: ['Worktrees', 'Edit in place'], text: 'git folder in the folder separate branch worktree checkout in place', advanced: true },
  { page: 'general', anchor: ANCHORS.editor, section: 'Open files with', label: 'Code and text', aliases: ['Open files with', 'Editor'], text: 'code and text files editor file links click vscode cursor zed terminal command default app', advanced: true },
  { page: 'general', anchor: ANCHORS.openPdfs, section: 'Open files with', label: 'PDFs', text: 'open pdf files with preview skim acrobat default app', advanced: true },
  { page: 'general', anchor: ANCHORS.openPictures, section: 'Open files with', label: 'Pictures', aliases: ['Images'], text: 'open pictures images photos png jpg with preview default app', advanced: true },
  { page: 'general', anchor: ANCHORS.openOther, section: 'Open files with', label: 'Everything else', aliases: ['Other files'], text: 'open other files with default app', advanced: true },
  { page: 'general', anchor: ANCHORS.openWithAdd, section: 'Open files with', label: 'Add a file type', aliases: ['File types'], text: 'open with per file type extension md csv obsidian app', advanced: true },
  { page: 'general', anchor: ANCHORS.terminal, label: 'Terminal', text: 'Open in Terminal iterm ghostty warp', advanced: true },
  { page: 'general', anchor: settingAnchor('updates'), section: 'Updates', label: 'Updates', text: 'update new version check for updates now automatically download restart release' },
  { page: 'general', anchor: ANCHORS.fullDiskAccess, section: 'macOS', label: 'Full Disk Access', aliases: ['Folder access', 'Privacy'], text: 'macos privacy prompt documents desktop downloads icloud drive external folder allow system settings tcc' },
  { page: 'general', anchor: settingAnchor('notifications'), section: 'Notifications', label: 'Show notifications', aliases: ['Notifications', 'Quiet', 'Mute', 'Do not disturb'], text: 'notify alerts sound' },
  { page: 'general', anchor: settingAnchor('notify', 'needsYou'), section: 'Notifications', label: 'Needs you', text: 'notify permission request question waiting' },
  { page: 'general', anchor: settingAnchor('notify', 'finished'), section: 'Notifications', label: 'Finished', text: 'notify done turn' },
  { page: 'general', anchor: settingAnchor('notify', 'errors'), section: 'Notifications', label: 'Errors', text: 'notify failed' },
  { page: 'general', anchor: ANCHORS.attachments, label: 'Largest attachment', text: 'file size limit upload MB', advanced: true },
  { page: 'general', anchor: ANCHORS.debugMode, label: 'Debug mode', aliases: ['Show background errors'], text: 'debug errors retries memory summaries paused log troubleshoot', advanced: true },
  { page: 'shortcuts', anchor: ANCHORS.shortcuts, section: 'Shortcuts', label: 'Shortcuts', aliases: ['Keyboard shortcuts', 'Keys'], text: 'keyboard keys bindings hotkeys' },
  { page: 'shortcuts', anchor: settingAnchor('shortcuts', 'reset'), section: 'Shortcuts', label: 'Reset all shortcuts', text: 'keyboard keys restore defaults' },
  { page: 'phone', anchor: settingAnchor('phone'), section: 'Paired devices', label: 'Paired devices', aliases: ['Phone access', 'Remote access', 'Phone', 'Tablet', 'iPhone', 'Android', 'Mobile'], text: 'let devices open kothar ipad tailscale pair qr code home screen rename sign out' },
  // Engines
  { page: 'engines', anchor: ANCHORS.setup, label: 'Setup', text: 'get started install sign in pick your ai first run onboarding welcome' },
  { page: 'usage', anchor: ANCHORS.usage, label: 'Usage', aliases: ['Billing', 'Spending', 'Usage limits', 'Rate limits', 'Limit resets'], text: 'how much used left remaining reset resets weekly session 5-hour five hour quota plan claude codex' },
  { page: 'engines', anchor: ANCHORS.engines, section: 'Engines', label: 'Engines', text: 'turn on harness claude code codex opencode google gemini antigravity agy' },
  { page: 'engines', anchor: 'add-acp-agent', section: 'Engines', label: 'Add ACP agent', aliases: ['Other agents'], text: 'agent client protocol gemini custom engine', advanced: true },
  { page: 'engines', anchor: ANCHORS.accounts, section: 'Accounts', label: 'Accounts', aliases: ['Sign in', 'Sign out', 'Log in', 'Log out', 'Password', 'API key', 'ChatGPT'], text: 'sign in log in api key active account login' },
  { page: 'engines', anchor: ANCHORS.models, section: 'Models', label: 'Models', aliases: ['Change model', 'Default model'], text: 'model list thinking level order' },
  { page: 'engines', anchor: settingAnchor('models', 'summaries'), section: 'Models', label: 'Summaries', aliases: ['Summary model', 'Memory model'], text: 'model that writes memory summaries cheapest', advanced: true },
  { page: 'tools', anchor: ANCHORS.engineTools, section: 'Engine tools', label: 'Engine tools', text: 'built-in tools bash edit read off reset to defaults restore' },
  { page: 'tools', anchor: ANCHORS.toolsSummary, label: 'Tools and context', aliases: ['Tokens', 'Context size', 'Tool cost'], text: 'tokens context window cost how much before first message instructions tools mcp extension' },
  { page: 'tools', anchor: ANCHORS.toolsEvery, section: 'Tools and context', label: 'In every message', aliases: ['Instruction files read', 'What agents read'], text: 'about you rules tools learned folder instructions AGENTS.md CLAUDE.md GEMINI.md read every message' },
  { page: 'tools', anchor: ANCHORS.toolsSections, section: 'Tools and context', label: 'Tools by source', text: 'kothar extension mcp server instructions tokens each tool' },
  // Agents
  { page: 'agents', anchor: ANCHORS.aboutYou, section: 'About you', label: 'About you and your rules', aliases: ['About you', 'Custom instructions', 'Personality', 'Global AGENTS.md', 'Profile'], text: 'global instructions AGENTS.md rules preferences every chat' },
  { page: 'agents', anchor: settingAnchor('workers', 'start'), section: 'Subagents', label: 'Let agents start subagents', aliases: ['Subagents'], text: 'spawn_subagent subagents' },
  { page: 'agents', anchor: settingAnchor('workers', 'worktree'), section: 'Subagents', label: 'Own worktree per subagent', text: 'branch checkout git worktree', advanced: true },
  { page: 'agents', anchor: settingAnchor('workers', 'models'), section: 'Subagents', label: 'Agents pick models', aliases: ['Subagent model'], text: 'spawn_subagent model per subagent choose pick', advanced: true },
  { page: 'agents', anchor: settingAnchor('workers', 'limit'), section: 'Subagents', label: 'How many at once', aliases: ['Max running per chat', 'Subagent limit', 'Max subagents'], text: 'subagents limit parallel at once' },
  { page: 'agents', anchor: ANCHORS.prompts, section: 'Prompts', label: 'Prompts', text: 'Kothar’s own prompts instructions system prompt reset to default restore', advanced: true },
  { page: 'agents', anchor: 'prompt-workers-instructions', section: 'Prompts', label: 'When to start subagents', text: 'subagents prompt instructions', advanced: true, prompt: true },
  // Permissions
  { page: 'permissions', anchor: ANCHORS.profiles, label: 'New spaces start on', aliases: ['Profiles', 'Permission profiles', 'Default profile', 'Profile for new spaces', 'Always ask', 'Read only', 'Allow within space', 'Stop asking', 'Too many questions', 'Safe', 'Safety', 'Privacy', 'Internet'], text: 'permission profile preset auto approve allow ask read only within space custom customize duplicate rename delete make default' },
  { page: 'permissions', anchor: ANCHORS.newProfile, label: 'New profile', aliases: ['Your own profile'], text: 'permission profile custom create add', advanced: true },
  { page: 'permissions', anchor: ANCHORS.spacesSeeEachOther, section: 'Spaces', label: 'Spaces can see each other', aliases: ['Message other spaces', 'Spaces talk to each other'], text: 'read search send message other spaces reply cross space reach' },
  ...PERMISSION_SWITCHES.map((name) => ({
    page: 'permissions',
    anchor: settingAnchor('permission', name),
    label: PERMISSIONS[name].label,
    ...(name === 'autoRunCommands' && { aliases: ['Allow commands'] }),
    ...(name === 'autoEnvCommands' && { aliases: ['Secrets'] }),
    text: `${PERMISSIONS[name].about} sandbox ask approve`,
  })),
  { page: 'permissions', anchor: ANCHORS.sshHosts, label: 'Allowed SSH hosts', text: `${SSH_HOSTS_HINT} ${SSH_HOSTS_MORE}` },
  // Appearance
  { page: 'appearance', anchor: ANCHORS.theme, label: 'Theme', aliases: ['Dark mode', 'Light mode'], text: 'base color scheme dark light system glass themes' },
  { page: 'appearance', anchor: settingAnchor('sidebar-nav', 'left'), section: 'Sidebar navigation', label: 'Left sidebar', aliases: ['Launchers as icons', 'Launchers as a list'], text: 'sidebar navigation list icons launchers notes artifacts research rows', advanced: true },
  { page: 'appearance', anchor: settingAnchor('sidebar-nav', 'right'), section: 'Sidebar navigation', label: 'Right sidebar', aliases: ['Tabs as a list', 'Tabs as icons'], text: 'sidebar navigation list icons tabs context git plan rows', advanced: true },
  { page: 'appearance', anchor: ANCHORS.icons, label: 'Icons', aliases: ['Hide icons', 'Show icons', 'Sidebar icons', 'Reset order'], text: 'icon row tabs launchers hide show sidebar panel reset order move back', advanced: true },
  { page: 'appearance', anchor: settingAnchor('steps'), label: 'Show every step', aliases: ['Thinking and tool calls unfolded', 'Show thinking', 'Show tool calls'], text: 'steps fold', advanced: true },
  { page: 'appearance', anchor: settingAnchor('reports'), label: 'Open subagent reports', aliases: ['Subagent reports unfolded'], text: 'fold report', advanced: true },
  { page: 'appearance', anchor: settingAnchor('font'), section: 'Display', label: 'Font', aliases: ['Typeface', 'Installed fonts'], text: 'font family archivo system inter atkinson hyperlegible installed custom' },
  { page: 'appearance', anchor: settingAnchor('font-size'), section: 'Display', label: 'Text size', aliases: ['Font size', 'Zoom'], text: 'font text size bigger smaller larger' },
  { page: 'appearance', anchor: settingAnchor('font-weight'), label: 'Font weight', aliases: ['Bold', 'Light'], text: 'font weight heavier lighter thin thick regular medium semibold', advanced: true },
  { page: 'appearance', anchor: settingAnchor('chat-width'), section: 'Display', label: 'Chat width', text: 'column narrow wide messages slider px reset' },
  { page: 'appearance', anchor: ANCHORS.paths, label: 'Show full file paths', aliases: ['File paths', 'Paths at the top of a space', 'Paths in the folders panel'], text: 'file paths folders files header', advanced: true },
  { page: 'appearance', anchor: settingAnchor('tokens', 'shown'), label: 'Show token counts', aliases: ['Token counts'], text: 'tokens estimate context cost size', advanced: true },
  // Marketplace, first under Installed: what guards every installed extension (each has a page of its own below it).
  { page: 'marketplace', anchor: 'section-community-hub', label: 'Community extensions', text: 'community hub extensions turn on run other people code installed' },
  { page: 'marketplace', anchor: 'section-marketplace', label: 'Marketplace', aliases: ['Uninstall'], text: 'turn on off enable update updates update all new version marketplace browse themes skills mcp servers install an extension plugins store download from folder catalog network' },
  { page: 'marketplace', anchor: ANCHORS.contactMarketplace, label: 'Let Kothar contact the Marketplace', aliases: ['Marketplace switch'], text: 'turn the marketplace on off network catalog', advanced: true },
]

// What Settings leaves out on a paired device (work-folder.tsx): the computer's own folder, terminal and apps.
const ON_COMPUTER = new Set<string>([ANCHORS.workFolder, ANCHORS.terminal, ANCHORS.editor, ANCHORS.openPdfs, ANCHORS.openPictures, ANCHORS.openOther, ANCHORS.openWithAdd])

const promptEntry = (page: string, anchor: string, prompt: PromptInfo, section = 'Prompts'): SettingEntry => ({
  page,
  anchor,
  section,
  label: prompt.label,
  text: `prompt ${prompt.description ?? ''}`,
  advanced: true,
  prompt: true,
})

type IndexProps = Pick<PageProps, 'engines' | 'extensions' | 'corePrompts' | 'communityExtensions' | 'engineTools'> & {
  workFolder?: Partial<PageProps['workFolder']>
  /** Whether first run is done, which hides Setup. */
  setUp?: boolean
  /** Whether Kothar contacts the Marketplace: its switch leaves More while off. */
  marketplace?: boolean
}

// Rows that move or hide with a setting: with notifications off their kinds don't show, so those lead to the switch. A
// permission that shows only with another one on (or with Allow all off) leads to that one.
const NOTIFY_KIND = settingAnchor('notify', '')
/** The switches that do nothing unless commands run without asking, shown under that one while it's on. */
export const FOR_COMMANDS: readonly PermissionSwitch[] = ['autoNetworkCommands', 'autoEnvCommands']
// Allow all last, under the switches it overrides.
const SWITCH_ORDER = [...PERMISSION_SWITCHES.filter((s) => s !== 'allowAll'), 'allowAll' as const]

/** The switches a profile shows: Allow all overrides the rest, and some only matter while commands run without asking. */
export const shownSwitches = (switches: Record<PermissionSwitch, boolean>): readonly PermissionSwitch[] =>
  switches.allowAll ? ['allowAll'] : SWITCH_ORDER.filter((name) => switches.autoRunCommands || !FOR_COMMANDS.includes(name))

const PERMISSION = settingAnchor('permission', '')
const whereNow = (marketplace: boolean, workFolder: Partial<PageProps['workFolder']>) => {
  const switches = Object.fromEntries(PERMISSION_SWITCHES.map((name) => [name, switchedOn(name, workFolder)])) as Record<PermissionSwitch, boolean>
  const shown = new Set(shownSwitches(switches).map((name) => settingAnchor('permission', name)))
  const overriding = settingAnchor('permission', switches.allowAll ? 'allowAll' : 'autoRunCommands')
  return (entry: SettingEntry): SettingEntry => {
    if (entry.anchor.startsWith(NOTIFY_KIND) && !notificationPrefs().enabled) return { ...entry, anchor: settingAnchor('notifications') }
    if (entry.anchor === ANCHORS.contactMarketplace && !marketplace) return { ...entry, advanced: false }
    if (entry.anchor.startsWith(PERMISSION) && !shown.has(entry.anchor)) return { ...entry, anchor: overriding }
    if (entry.anchor === ANCHORS.sshHosts && switches.allowAll) return { ...entry, anchor: overriding }
    return entry
  }
}

/** Every setting there is right now: the fixed ones, then those of the engines, models, prompts and extensions there are. */
export function settingsIndex({ engines, extensions, corePrompts = [], workFolder, engineTools, setUp = false, marketplace = true }: IndexProps): SettingEntry[] {
  const away = onPairedDevice()
  // Terminal shows only where there's one to pick (macOS).
  const entries = fixedEntries().map(whereNow(marketplace, workFolder ?? {})).filter(
    (e) =>
      !(away && ON_COMPUTER.has(e.anchor)) &&
      (e.anchor !== ANCHORS.terminal || !!workFolder?.terminals) &&
      // Updates show only in the packaged desktop app.
      (e.anchor !== settingAnchor('updates') || !!window.kothar?.updates) &&
      // Full Disk Access shows only in the packaged Mac app.
      (e.anchor !== ANCHORS.fullDiskAccess || !!window.kothar?.fullDiskAccess) &&
      (e.anchor !== ANCHORS.setup || !setUp),
  )
  for (const engine of engines) {
    entries.push({ page: 'engines', anchor: settingAnchor('engine', engine.id), section: 'Engines', label: engineName(engine) || engine.id, text: engine.id })
    entries.push({ page: 'engines', anchor: `accounts-${engine.id}`, section: 'Accounts', label: `${engineName(engine) || engine.id} accounts`, text: 'sign in api key' })
    if (engine.localModels)
      entries.push({ page: 'engines', anchor: `accounts-${engine.id}`, section: 'Accounts', label: 'Local models', aliases: ['Ollama'], text: 'ollama lm studio llama.cpp vllm local server own computer' })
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
    entries.push({ page: 'engines', anchor: settingAnchor('models', role.id), section: 'Models', label: `${role.label} models`, ...(role.id === 'workers' && { aliases: ['Default subagent model', 'Default model for subagents'] }), text: role.description, ...(role.id !== 'chat' && { advanced: true }) })
  }
  for (const prompt of corePrompts) entries.push(promptEntry('agents', `prompt-kothar-${prompt.id}`, prompt))
  // As the Shortcuts list shows them: the desktop app's own only in the desktop app.
  for (const action of shortcutActions().filter((a) => !a.desktopOnly || !!window.kothar)) {
    entries.push({ page: 'shortcuts', anchor: settingAnchor('shortcut', action.id), section: 'Shortcuts', label: action.label, text: 'shortcut keys' })
  }
  for (const extension of extensions) {
    // A part of Kothar sits where placeOf says: a page of its own, or a section of Agents (only if it has something to
    // set there; its prompts are in Agents › Prompts). Extensions lists only what's installed from the Marketplace.
    const place = placeOf(extension)
    const page = place?.page ?? `extension:${extension.id}`
    const folded = !isTroubled(extension) && { advanced: true }
    if (place?.own) entries.push({ page, anchor: place.anchor, label: extension.name, aliases: PAGE_ALIASES[place.page], text: extension.description })
    else if (place) {
      if (hasRowsOf(extension)) entries.push({ page, anchor: place.anchor, section: extension.name, label: extension.name, aliases: PART_ALIASES[extension.id], text: extension.description, ...folded })
    }
    if (place && !place.own) {
      // A section of Agents: under More, unless it needs the user.
      for (const setting of extension.settings) {
        entries.push({ page, anchor: settingAnchor('extension', extension.id, setting.key), section: extension.name, label: setting.label, text: `${setting.description ?? ''} ${setting.key}`, ...folded })
      }
      for (const prompt of extension.prompts ?? []) entries.push(promptEntry(page, promptAnchorOf(extension.id, prompt.id), prompt, extension.name))
      continue
    }
    if (promptsOnly(extension)) {
      for (const prompt of extension.prompts!) {
        entries.push(promptEntry('agents', `prompt-${extension.id}-${prompt.id.replace(/[^a-z0-9-]/gi, '-')}`, prompt, extension.name))
      }
    }
    if (!hasPageOf(extension)) continue
    // A page of its own already has its entry above, under the page's anchor.
    if (!place?.own) entries.push({ page, anchor: settingAnchor('extension-page', extension.id), label: extension.name, text: `${extension.description} extension settings` })
    for (const setting of extension.settings) {
      // One marked advanced, or drawn inside the row of one that is (under), is in the page's More, and its path says so.
      const owner = setting.type === 'boolean' && extension.settings.find((s) => s.key === setting.under)
      entries.push({ page, anchor: settingAnchor('extension', extension.id, setting.key), section: extension.name, label: setting.label, text: `${setting.description ?? ''} ${setting.key}`, ...((owner || setting).advanced && { advanced: true }) })
    }
    for (const prompt of extension.prompts ?? []) {
      entries.push(promptEntry(page, `prompt-${extension.id}-${prompt.id.replace(/[^a-z0-9-]/gi, '-')}`, prompt, extension.name))
    }
  }
  return entries
}

const PAGE_ALIASES: Record<string, string[]> = {
  browser: ['Chrome', 'Website', 'Connect Chrome', 'Tab group'],
  memory: ['Summaries', 'Learned'],
  'mcp-servers': ['MCP', 'Servers', 'Integrations', 'Connectors', 'GitHub', 'Google Drive'],
  plan: ['Plans', 'Plan mode', 'Approve plans'],
}
// By extension id: the parts that are a section of Agents.
const PART_ALIASES: Record<string, string[]> = { reconnect: ['Wifi', 'Offline', 'Lost connection'] }
const promptAnchorOf = (extension: string, prompt: string) => `prompt-${extension}-${prompt.replace(/[^a-z0-9-]/gi, '-')}`

// The same test as extensions.tsx's hasPage, kept here so search doesn't import the pages.
const hasPageOf = (extension: ExtensionInfo) =>
  (!extension.alwaysOn || !!(extension.setup || extension.settings.length || extension.settingsView || extension.prompts?.length)) &&
  !promptsOnly(extension)

const fold = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ’']/g, '')

/**
 * The entries every word typed is found in (label, section, page or explanation). A name that is just what's typed comes
 * first ("Plan" before "Planning models"), then a match at the start of a name, then one anywhere in it. Prompts and tool
 * descriptions come after every setting, however well they match: few people look for one, and there are dozens.
 */
export function searchSettings(entries: SettingEntry[], query: string, pageTitle: (page: string) => string = (p) => p): SettingEntry[] {
  const words = fold(query).split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const typed = words.join(' ')
  const scored: { entry: SettingEntry; score: number; i: number }[] = []
  entries.forEach((entry, i) => {
    const names = [entry.label, ...(entry.aliases ?? [])].map(fold)
    const all = `${names.join(' ')} ${fold(entry.section ?? '')} ${fold(pageTitle(entry.page))} ${fold(entry.text ?? '')}`
    if (!words.every((w) => all.includes(w))) return
    const nameScore = (name: string) =>
      (name.split(/\s+/).join(' ') === typed ? 50 : 0) + (name.startsWith(words[0]!) ? 100 : 0) + words.filter((w) => name.includes(w)).length * 10
    const score = Math.max(...names.map(nameScore)) - (entry.advanced ? 1 : 0)
    scored.push({ entry, score, i })
  })
  // One result per place: the same anchor, or the same name at the same path (which would read as two identical rows).
  const seen = new Set<string>()
  const once = (key: string) => !seen.has(key) && !!seen.add(key)
  return scored
    .sort((a, b) => Number(!!a.entry.prompt) - Number(!!b.entry.prompt) || b.score - a.score || a.i - b.i)
    .map((s) => s.entry)
    .filter((e) => [once(e.anchor), once(`${e.label}\n${settingPath(e, pageTitle)}`)].every(Boolean))
}

/**
 * Where a result sits, for the line under its name: page › section › More. A part equal to the one before it shows
 * once ("Memory › Memory" on Memory's own page, a section called More inside More), and the section is left out
 * when it's the setting's own name.
 */
export function settingPath(entry: SettingEntry, pageTitle: (page: string) => string): string {
  const parts = [pageTitle(entry.page), entry.section !== entry.label ? entry.section : undefined, entry.advanced ? 'More' : undefined]
  return parts.filter((part, i): part is string => !!part && part !== parts[i - 1]).join(' › ')
}

