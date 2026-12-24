// The Settings dialog: its pages, search, and navigation. Each page's content lives in settings/.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { m } from 'motion/react'
import { Tabs } from 'radix-ui'
import { Button, confirm, MOTION, SECTION_LABEL, Select, unsavedChanges, useEscCancels } from './controls.tsx'
import { PopupFrame } from './extension-popups.tsx'
import { Icon } from './panel-icons.tsx'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { setUpDone } from './setup-parts.tsx'
import { ShortcutsPage } from './shortcuts-page.tsx'
import { AppearancePage } from './settings/appearance.tsx'
import { InstalledSection, MarketplaceRow } from './settings/community.tsx'
import { EnginesPage } from './settings/engines.tsx'
import { extensionPages, optionsId } from './settings/extensions.tsx'
import { MovedOutNotice } from './moved-out-notice.tsx'
import { ANCHORS, hasRowsOf, OWN_PAGE_ANCHORS, OWN_PAGES, type OwnPage, PARTS_PAGE, placeOf, revealSetting, settingAnchor, searchSettings, settingPath, settingsIndex, type SettingEntry } from './settings/search.ts'
import type { ExtensionInfo } from '@kothar/core/shared'
import type { Page, PageProps } from './settings/types.ts'
import { USAGE_PAGE_INTRO, UsagePage } from './settings/usage.tsx'
import { GeneralPage, PERMISSIONS_INTRO, PermissionsPage } from './settings/work-folder.tsx'
import { AgentsPage } from './settings/workers.tsx'
import { partOf, PartPage } from './settings/parts.tsx'
import { TOOLS_PAGE_INTRO, ToolsPage } from './settings/tools-page.tsx'
import { PAGE_PAD } from './settings/pad.ts'
import { PAGE_ICONS, SETTINGS_GROUPS } from './settings/page-list.ts'
import { SETTINGS_BODY } from './settings/rows.tsx'

const PAGES = [
  {
    id: 'general',
    title: 'General',
    body: (props: PageProps) => <GeneralPage {...props} />,
  },
  {
    id: 'appearance',
    title: 'Appearance',
    body: ({ openMarketplace, extensions }: PageProps) => <AppearancePage openMarketplace={openMarketplace} extensions={extensions} />,
  },
  {
    // A page of its own, as ⌘/ and search treat it, rather than the end of General.
    id: 'shortcuts',
    title: 'Shortcuts',
    intro: 'Click an action’s keys, then press new ones. Esc cancels, Delete clears.',
    body: () => (
      <section id={ANCHORS.shortcuts}>
        <ShortcutsPage />
      </section>
    ),
  },
  {
    id: 'engines',
    title: 'Engines',
    intro: 'The engines Kothar runs, the accounts they run as, and the models each kind of work uses.',
    body: (props: PageProps) => <EnginesPage {...props} />,
  },
  {
    id: 'usage',
    title: 'Usage',
    intro: USAGE_PAGE_INTRO,
    body: ({ engines, accounts }: PageProps) => <UsagePage engines={engines} accounts={accounts} />,
  },
  {
    id: 'agents',
    title: 'Agents',
    intro: 'Subagents and the models they use, and what agents are told.',
    body: (props: PageProps) => <AgentsPage {...props} />,
  },
  {
    id: 'permissions',
    title: 'Permissions',
    intro: PERMISSIONS_INTRO,
    body: (props: PageProps) => <PermissionsPage {...props} />,
  },
  {
    id: 'tools',
    title: 'Tools and context',
    intro: TOOLS_PAGE_INTRO,
    body: (props: PageProps) => <ToolsPage {...props} />,
  },
  // Parts of Kothar with a page of their own (OWN_PAGES), not rows on Extensions; each shows while this Kothar has it.
  {
    id: 'plan',
    title: 'Plan',
    part: true,
    body: (props: PageProps) => <PartPage page="plan" {...props} />,
  },
  {
    id: 'memory',
    title: 'Memory',
    part: true,
    body: (props: PageProps) => <PartPage page="memory" {...props} />,
  },
  {
    id: 'skills',
    title: 'Skills',
    part: true,
    body: (props: PageProps) => <PartPage page="skills" {...props} />,
  },
  {
    id: 'mcp-servers',
    title: 'MCP servers',
    part: true,
    body: (props: PageProps) => <PartPage page="mcp-servers" {...props} />,
  },
  {
    id: 'browser',
    title: 'Browser',
    part: true,
    body: (props: PageProps) => <PartPage page="browser" {...props} />,
  },
  {
    id: 'extensions',
    title: 'Extensions',
    intro: 'What you installed from the Marketplace. Click an extension to see what it does and change its settings.',
    body: (props: PageProps) => (
      <>
        <MovedOutNotice
          shape="callout"
          workFolder={props.workFolder}
          extensions={props.extensions}
          marketFailures={props.market?.marketFailures ?? {}}
          communityExtensions={props.communityExtensions ?? false}
          restart={props.restart ?? { changes: [], canRestart: false }}
          running={props.running ?? 0}
          connected={props.connected}
          send={props.send}
        />
        <InstalledSection {...props} />
        <div className="mt-24">
          <MarketplaceRow {...props} />
        </div>
      </>
    ),
  },
] as const satisfies readonly Page[]

/** Each page in Settings' list, by id and title, for the command palette (⌘P). */
export const SETTINGS_PAGES: readonly { id: string; title: string }[] = PAGES.map(({ id, title }) => ({ id, title }))


/**
 * Pages that became sections of another, so links to them (the app's own, kothar:settings/<page> links the core and
 * extensions send, such as the Inspector's Edit) still land in the right place.
 */
export const MOVED_PAGES = {
  work: { page: 'general' },
  'community-extensions': { page: 'extensions', anchor: 'section-community-hub' },
  accounts: { page: 'engines', anchor: 'section-accounts' },
  models: { page: 'engines', anchor: 'section-models' },
  workers: { page: 'agents', anchor: 'section-workers' },
  prompts: { page: 'agents', anchor: 'section-prompts' },
  // Context from above (per-chat switch defaults) is gone with the switches: its old link opens Agents.
  context: { page: 'agents' },
} as const satisfies Record<string, { page: (typeof PAGES)[number]['id']; anchor?: string }>

type PageId = (typeof PAGES)[number]['id'] | keyof typeof MOVED_PAGES | `extension:${string}`
/** A page, and optionally (after #) the id of what to show on it, as in a kothar:settings/<page>#<anchor> link. */
export type SettingsPage = PageId | `${PageId}#${string}`

/** The page a link to page opens, and where on it to go: the anchor it names, else where a moved page went. */
export const pageOf = (link: string): { page: string; anchor?: string } => {
  const [page = '', anchor] = link.split(/#(.*)/s)
  // Shortcuts was the end of General; old general#…shortcut… links land on its own page.
  // Engine tools moved from Engines' Advanced to Tools and context.
  if (page === 'engines' && anchor && /^(section-engine-tools|setting-engine-tool-)/.test(anchor)) return { page: 'tools', anchor }
  if (page === 'general' && anchor && /^(section-shortcuts|setting-shortcuts?-)/.test(anchor)) return { page: 'shortcuts', anchor }
  // A part of Kothar with a page of its own (Memory, Browser…) was an extension's page and a row on Extensions: its old
  // kothar:settings/extension:<id> links, and links to its row, land there. (The rest, sections of Agents: withoutPage.)
  const own = (OWN_PAGES as Record<string, OwnPage>)[page.startsWith('extension:') ? page.slice('extension:'.length) : '']
  if (own) return anchor ? { page: own, anchor } : { page: own }
  // A part that was a section of Agents before it got a page of its own (Plan): links to that section land on its page.
  const section = page === PARTS_PAGE && Object.entries(OWN_PAGES).find(([id]) => anchor === settingAnchor('part', id))
  if (section) return { page: section[1], anchor: OWN_PAGE_ANCHORS[section[1]] }
  const row = page === 'extensions' && Object.entries(OWN_PAGES).find(([id]) => anchor === settingAnchor('extension', id))
  if (row) return { page: row[1], anchor: OWN_PAGE_ANCHORS[row[1]] }
  const moved = (MOVED_PAGES as Record<string, { page: string; anchor?: string }>)[page] ?? { page }
  return anchor ? { page: moved.page, anchor } : moved
}

/**
 * A link to the page of any other part of Kothar, or to its old row on Extensions, goes to where it is now (placeOf): its
 * section of Agents, or Agents › Prompts for one with only prompts there (Home).
 */
const withoutPage = (moved: { page: string; anchor?: string }, extensions: ExtensionInfo[]) => {
  const row = moved.page === 'extensions' ? extensions.find((e) => !e.community && moved.anchor === settingAnchor('extension', e.id)) : undefined
  const id = moved.page.startsWith('extension:') ? moved.page.slice('extension:'.length) : undefined
  const extension = row ?? (id === undefined ? undefined : extensions.find((e) => e.id === id))
  const place = extension && placeOf(extension)
  if (!extension || !place) return moved
  const anchor = (!row && moved.anchor) || (hasRowsOf(extension) ? place.anchor : ANCHORS.prompts)
  return { page: place.page, anchor }
}

/** The nav's pages under their group headings (SETTINGS_GROUPS); a page no group names goes in the last. Empty groups go. */
export function groupPages<T extends { id: string }>(pages: readonly T[]): { title: string; pages: T[] }[] {
  const named = new Set(SETTINGS_GROUPS.flatMap((g) => g.pages))
  const last = SETTINGS_GROUPS.length - 1
  return SETTINGS_GROUPS.map((group, i) => ({
    title: group.title,
    pages: pages.filter((p) => group.pages.includes(p.id) || (i === last && !named.has(p.id))),
  })).filter((group) => group.pages.length > 0)
}

const groupId = (title: string) => `settings-group-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`

/** Whether a key press is typing into something, where / is a character and not the search key. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

const NARROW = '(max-width: 600px)'
const watchNarrow = (change: () => void) => {
  if (typeof matchMedia !== 'function') return () => {}
  const query = matchMedia(NARROW)
  query.addEventListener?.('change', change)
  return () => query.removeEventListener?.('change', change)
}
const isNarrow = () => typeof matchMedia === 'function' && matchMedia(NARROW).matches

type SettingsProps = Omit<PageProps, 'openPage'> & {
  open: boolean
  page: SettingsPage
  openPage: (page: SettingsPage) => void
  close: () => void
}

export function SettingsDialog({ open, page, openPage, close, ...props }: SettingsProps) {
  const home = extensionPages(props.extensions, props.communityExtensions ?? false)
  // A part's page of its own shows only while this Kothar has the part (an older core may not).
  const fixed: readonly Page[] = PAGES.filter((p: Page) => !p.part || partOf(props.extensions, p.id as OwnPage))
  const nav: readonly Page[] = [...fixed.slice(0, -1), ...home.filter((p) => !p.sub), fixed[fixed.length - 1]!]
  const pages: readonly Page[] = [...nav, ...home.filter((p) => p.sub)]
  const moved = withoutPage(pageOf(page), props.extensions)
  const current = pages.find((p) => p.id === moved.page) ?? fixed[0]!
  const navId = current.sub ? 'extensions' : current.id
  const narrow = useSyncExternalStore(watchNarrow, isNarrow)
  // A link to a place on a page, or to a page that's now a section of another: show it.
  useEffect(() => {
    if (open && moved.anchor) revealSetting(moved.anchor)
  }, [open, page, moved.anchor])
  const [focusNext, setFocusNext] = useState<string>()
  useEffect(() => {
    if (!focusNext) return
    const frame = requestAnimationFrame(() => {
      document.getElementById(focusNext)?.focus()
      setFocusNext(undefined)
    })
    return () => cancelAnimationFrame(frame)
  }, [current.id, focusNext])
  const [query, setQuery] = useState('')
  const { engines, extensions, corePrompts, communityExtensions, workFolder, engineTools, accounts, chats = [] } = props
  const setUp = setUpDone(engines, accounts, chats, workFolder.setup)
  const index = settingsIndex({ engines, extensions, corePrompts, communityExtensions, workFolder, engineTools, setUp })
  const titleOf = (id: string) => pages.find((p) => p.id === id)?.title ?? id
  const results = searchSettings(index, query, titleOf).filter((r) => pages.some((p) => p.id === r.page))
  const go = (entry: SettingEntry) => {
    openPage(entry.page as SettingsPage)
    revealSetting(entry.anchor)
  }
  const pageProps: PageProps = {
    ...props,
    openPage: (to) => {
      if (to.startsWith('extension:')) setFocusNext(BACK_ID)
      openPage(to as SettingsPage)
    },
  }
  const back = () => {
    setFocusNext(optionsId(current.id.slice('extension:'.length)))
    openPage('extensions')
  }
  const requestClose = () => {
    const ask = unsavedChanges()
    const shut = () => {
      setQuery('')
      close()
    }
    if (!ask) return shut()
    void confirm({ text: ask, body: 'Settings closes and what you typed is lost.', ok: 'Discard', danger: true }).then(
      (ok) => ok && shut(),
    )
  }
  // The same window as every other popup (PopupFrame): its size, title, maximise and close.
  return (
    <PopupFrame id={open ? SETTINGS_POPUP : undefined} title="Settings" onClose={requestClose}>
                <Tabs.Root
                  className="flex min-h-0 min-w-0 flex-1 bg-bg max-[600px]:flex-col"
                  orientation="vertical"
                  value={navId}
                  onValueChange={(id) => openPage(id as SettingsPage)}
                  // / jumps to search from anywhere in Settings but a text field, as in Raycast and T3 Code.
                  onKeyDown={(e) => {
                    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return
                    e.preventDefault()
                    e.currentTarget.querySelector<HTMLInputElement>('input[aria-label="Search settings"]')?.focus()
                  }}
                >
                  <div className="flex w-200 shrink-0 flex-col border-r bg-panel max-[720px]:w-170 max-[600px]:w-auto max-[600px]:border-r-0 max-[600px]:border-b">
                    <SearchBox query={query} setQuery={setQuery} first={results[0]} go={go} />
                    {query.trim() ? (
                      <Results results={results} titleOf={titleOf} go={go} />
                    ) : narrow ? (
                      <div className="shrink-0 px-8 pt-4 pb-8">
                        <Select
                          label="Page"
                          className="w-full"
                          value={navId}
                          options={nav.map((p) => ({ value: p.id, label: p.title }))}
                          onChange={(id) => openPage(id as SettingsPage)}
                        />
                      </div>
                    ) : (
                      <Tabs.List
                        aria-label="Settings"
                        className="relative isolate flex min-h-0 flex-1 scroll-inset flex-col gap-1 overflow-y-auto pt-4 pr-0 pb-12 pl-8"
                      >
                        <HoverGlide className="bg-raised" />
                        {groupPages(nav).map((group, i) => (
                          // A group is a heading and its pages; the heading is a label, not a tab, so arrows skip it.
                          // The sidebar's group label (NAV_LABEL), with less room above the first.
                          <div key={group.title} role="group" aria-labelledby={groupId(group.title)} className="flex flex-col gap-1">
                            <p id={groupId(group.title)} className={`mx-8 mb-4 ${i ? 'mt-14' : 'mt-4'} ${SECTION_LABEL}`}>
                              {group.title}
                            </p>
                            {group.pages.map((p) => (
                              <Tabs.Trigger key={p.id} value={p.id} asChild>
                                <button
                                  {...GLIDE_ROW}
                                  className="flex h-control min-w-0 shrink-0 items-center gap-8 rounded px-8 text-left text-muted transition-colors hover:text-text data-[state=active]:bg-raised data-[state=active]:text-text data-pointer:outline-none"
                                  onPointerDown={(e) => {
                                    e.currentTarget.dataset.pointer = ''
                                  }}
                                  onClick={() => p.id === navId && current.sub && openPage(p.id as SettingsPage)}
                                  onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
                                  onBlur={(e) => delete e.currentTarget.dataset.pointer}
                                >
                                  {/* Quiet: the icon follows the row's muted text, never the accent. */}
                                  <Icon icon={PAGE_ICONS[p.id] ?? 'puzzle'} size={16} />
                                  <span className="truncate">{p.title}</span>
                                </button>
                              </Tabs.Trigger>
                            ))}
                          </div>
                        ))}
                      </Tabs.List>
                    )}
                  </div>
                  {nav.map((tab) => {
                    const p = tab.id === navId ? current : tab
                    return (
                      <Tabs.Content key={tab.id} value={tab.id} asChild>
                        <m.div
                          key={p.id}
                          className={`min-h-0 min-w-0 flex-1 scroll-inset overflow-x-hidden overflow-y-auto pt-20 pb-32 [--scroll-top:48px] focus-visible:-outline-offset-2 ${PAGE_PAD}`}
                          initial={MOTION.fade.initial}
                          animate={MOTION.fade.animate}
                        >
                          {p.sub && (
                            <Button id={BACK_ID} variant="ghost" size="small" className="mb-6 -ml-8 inline-flex items-center gap-2 pl-4 text-muted" onClick={back}>
                              <Icon icon="chevronLeft" size={14} />
                              Extensions
                            </Button>
                          )}
                          <h2 className="display pr-24 text-page leading-[1.2]">{p.title}</h2>
                          {/* As wide as the page body below it, so a one-sentence intro doesn't break into two short lines. */}
                          {p.intro && <p className="mt-4 max-w-[680px] pr-24 text-sm text-muted" data-page-intro>{p.intro}</p>}
                          <div className={`mt-20 flex max-w-[680px] flex-col ${SETTINGS_BODY}`}>{p.body(pageProps)}</div>
                        </m.div>
                      </Tabs.Content>
                    )
                  })}
                </Tabs.Root>
    </PopupFrame>
  )
}

const BACK_ID = 'settings-back-to-extensions'
/** Settings' size is kept under this id, as each popup's is. */
const SETTINGS_POPUP = 'settings'

type SearchProps = { query: string; setQuery: (q: string) => void; first?: SettingEntry; go: (entry: SettingEntry) => void }

// Filters every setting on every page; Enter goes to the first match, Esc clears what's typed before it closes Settings.
function SearchBox({ query, setQuery, first, go }: SearchProps) {
  const ref = useEscCancels<HTMLInputElement>(() => setQuery(''), { active: query !== '' })
  return (
    <div className="relative shrink-0 px-8 pt-12 pb-4">
      <input
        ref={ref}
        type="search"
        aria-label="Search settings"
        aria-keyshortcuts="/"
        placeholder="Search settings"
        className="h-control w-full min-w-0 pr-24 text-sm"
        value={query}
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && first) {
            e.preventDefault()
            go(first)
          }
        }}
      />
      {/* Its key, as T3 Code and Raycast show it: / from anywhere in Settings. Gone once something's typed. */}
      {!query && (
        <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-16 mt-4 -translate-y-1/2 rounded-sm border px-4 font-sans text-xs leading-[1.4] text-faint" data-search-key>
          /
        </kbd>
      )}
    </div>
  )
}

function Results({ results, titleOf, go }: { results: SettingEntry[]; titleOf: (page: string) => string; go: (entry: SettingEntry) => void }) {
  if (!results.length) return <p className="px-16 pt-8 text-sm text-muted">No settings match.</p>
  return (
    <ul aria-label="Matching settings" className="flex min-h-0 flex-1 scroll-inset flex-col gap-1 overflow-y-auto pt-4 pr-0 pb-12 pl-8 max-[600px]:max-h-200">
      {results.map((entry) => (
        <li key={`${entry.page} ${entry.anchor}`} className="min-w-0">
          <button
            type="button"
            className="flex w-full min-w-0 flex-col items-start rounded px-8 py-4 text-left transition-colors hover:bg-raised"
            onClick={() => go(entry)}
          >
            <span className="w-full truncate">{entry.label}</span>
            <span className="w-full truncate text-xs text-faint">
              {settingPath(entry, titleOf)}
            </span>
          </button>
        </li>
      ))}
    </ul>
  )
}
