// Settings search's anchors: the id each setting's row carries, where each part of Kothar sits in Settings, and
// revealSetting, which shows one (opening its page's More if it's in there) and flashes it. The index of every
// setting and the matching against what's typed are in search-index.ts, out of launch code.
import type { ExtensionInfo, ToolGroup } from '@kothar/core/shared'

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
  /** Under its page's More. */
  advanced?: boolean
  /** What agents are told (a prompt, a tool's description): listed after every setting that matches. */
  prompt?: true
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
  setup: 'setting-setup',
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
  newProfile: 'setting-new-profile',
  spaces: 'section-spaces',
  spacesSeeEachOther: 'setting-spaces-see-each-other',
  sshHosts: 'setting-ssh-hosts',
  theme: 'section-theme',
  display: 'section-display',
  icons: 'section-icons',
  sidebarNav: 'section-sidebar-navigation',
  shortcuts: 'section-shortcuts',
  workerModels: 'section-worker-models',
  otherModels: 'section-other-models',
  paths: 'section-file-paths',
  usage: 'section-usage',
  browser: 'section-browser',
  memory: 'section-memory',
  plan: 'section-plan',
  skills: 'section-skills',
  mcpServers: 'section-mcp-servers',
  phone: 'section-phone',
  contactMarketplace: 'setting-contact-marketplace',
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

/**
 * Parts of Kothar built as extensions that get a Settings page of their own, in the nav beside General and Agents (Plan,
 * Memory, Skills, MCP servers, Browser): by
 * extension id, the page's id. Every other part of Kothar is a section of Agents (placeOf). None is on Extensions,
 * which lists only what's installed from the Marketplace.
 */
export const OWN_PAGES = { plan: 'plan', memory: 'memory', skills: 'skills', mcp: 'mcp-servers', browser: 'browser' } as const
export type OwnPage = (typeof OWN_PAGES)[keyof typeof OWN_PAGES]
/** The anchor each page of its own carries on its section, which search and old links go to. */
export const OWN_PAGE_ANCHORS: Record<OwnPage, string> = {
  plan: ANCHORS.plan,
  memory: ANCHORS.memory,
  skills: ANCHORS.skills,
  'mcp-servers': ANCHORS.mcpServers,
  browser: ANCHORS.browser,
}
/** The Settings page that holds the parts of Kothar without a page of their own, each as a section. */
export const PARTS_PAGE = 'agents'

export type Place = { page: string; anchor: string; own: boolean }

/** Where a part of Kothar (a built-in extension) is in Settings; undefined for a community extension, listed on Extensions. */
export function placeOf(extension: Pick<ExtensionInfo, 'id' | 'community'>): Place | undefined {
  if (extension.community) return undefined
  const own = (OWN_PAGES as Record<string, OwnPage>)[extension.id]
  return own ? { page: own, anchor: OWN_PAGE_ANCHORS[own], own: true } : { page: PARTS_PAGE, anchor: settingAnchor('part', extension.id), own: false }
}

/** A part shown as a section has something to set there: a setup, settings, its own view, or a warning. */
export const hasRowsOf = (extension: ExtensionInfo) =>
  !!(extension.setup || extension.settings.length || extension.settingsView || extension.needs || extension.loadError || extension.market)

/** A part that needs the user, or couldn't start: its section of Agents stays in view, not under More. */
export const isTroubled = (extension: ExtensionInfo) => !!(extension.needs || extension.blocked) || extension.loadError !== undefined

/**
 * A part of Kothar with nothing to set but prompts (the home extension's tools): they show in Agents ›
 * Prompts, with no page. Any other always-on one (Processes) is listed with a page, like the rest of the core pieces.
 */
export const promptsOnly = (extension: ExtensionInfo) =>
  !!extension.alwaysOn && (!!extension.ownsChat || extension.id === 'home') && !extension.setup && !extension.settings.length && !extension.settingsView && !!extension.prompts?.length

const FOUND = ['bg-accent/12', 'ring-4', 'ring-accent/12']

// The anchor the latest reveal looks for: an older one still looking gives up.
let seeking: string | undefined

/**
 * Fired (bubbling) on what revealSetting found, before it scrolls there, so a tab that hides it can show it first, as
 * the Extensions page's Built-in and Community tabs do.
 */
export const REVEAL_EVENT = 'kothar-settings-reveal'

/**
 * Shows the element with id anchor once it's drawn: opens each folded part around it (the page's More) without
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
