// The Settings dialog: its pages, search, and navigation. Each page's content lives in settings/.
import { useEffect, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Tabs } from 'radix-ui'
import { Chevron, confirm, Hint, MOTION, SECTION_LABEL, Select, unsavedChanges, useEscCancels } from './controls.tsx'
import { PopupFrame } from './extension-popups.tsx'
import { Icon } from './panel-icons.tsx'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import { setUpDone } from './setup-parts.tsx'
import { ShortcutsPage } from './settings/shortcuts.tsx'
import { AppearancePage } from './settings/appearance.tsx'
import { EnginesPage } from './settings/engines.tsx'
import { extensionPages } from './settings/extensions.tsx'
import { updateWaiting } from './settings/community.tsx'
import { CommunitySection } from './settings/marketplace-page.tsx'
import { ExtensionMark } from './extension-mark.tsx'
import { updatesKnown } from './market-rows.ts'
import { useMutedUpdates, usePending } from './market-updates.tsx'
import { useSavedListing } from './settings/item-updates.tsx'
import { ANCHORS, hasRowsOf, OWN_PAGE_ANCHORS, OWN_PAGES, type OwnPage, PARTS_PAGE, placeOf, revealSetting, settingAnchor, type SettingEntry } from './settings/search.ts'
import { searchSettings, settingPath, settingsIndex } from './settings/search-index.ts'
import type { ExtensionInfo } from '@kothar/core/shared'
import type { Page, PageProps } from './settings/types.ts'
import { USAGE_PAGE_INTRO, UsagePage } from './settings/usage.tsx'
import { GeneralPage, PERMISSIONS_INTRO, PermissionsPage } from './settings/work-folder.tsx'
import { AgentsPage } from './settings/workers.tsx'
import { partOf, PartPage } from './settings/parts.tsx'
import { TOOLS_PAGE_INTRO, ToolsPage } from './settings/tools-page.tsx'
import { PAGE_PAD } from './settings/pad.ts'
import { PHONE_PAGE_INTRO, PhonePage } from './settings/phone.tsx'
import { PAGE_ICONS, SETTINGS_GROUPS } from './settings/page-list.ts'
import { SETTINGS_BODY } from './settings/rows.tsx'
import { BY_FINGER } from './layout.ts'
import { onPairedDevice } from './paired-device.ts'
import { mediaMatches } from './reduced-motion.ts'

/** Community extensions' switch on the Marketplace page, where links to the old Extensions page land. */
const COMMUNITY_SECTION = 'section-community-hub'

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
    id: 'phone',
    title: 'Paired devices',
    intro: PHONE_PAGE_INTRO,
    body: () => <PhonePage />,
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
    intro: 'What every agent knows about you, and how they share work.',
    body: (props: PageProps) => <AgentsPage {...props} />,
  },
  {
    id: 'permissions',
    title: 'Permissions',
    intro: PERMISSIONS_INTRO,
    body: (props: PageProps) => <PermissionsPage {...props} />,
  },
  // Parts of Kothar with a page of their own (OWN_PAGES), not rows on Extensions; each shows while this Kothar has it.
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
    // First under Installed: Browse… at the very top, then Community extensions.
    id: 'marketplace',
    title: 'Marketplace',
    intro: 'Where you find extensions, themes, skills and MCP servers. Each extension you install gets a row of its own below.',
    body: (props: PageProps) => <CommunitySection {...props} />,
  },
  // Under More, the list's last group.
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
    id: 'plan',
    title: 'Plan',
    part: true,
    body: (props: PageProps) => <PartPage page="plan" {...props} />,
  },
  {
    id: 'tools',
    title: 'Tools and context',
    intro: TOOLS_PAGE_INTRO,
    body: (props: PageProps) => <ToolsPage {...props} />,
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
  // The Extensions page went: each installed extension has a page of its own under Installed (an old link to its row
  // lands there, withoutPage), and the switches that guard them all are on Marketplace, first under Installed.
  extensions: { page: 'marketplace', anchor: COMMUNITY_SECTION },
  'community-extensions': { page: 'marketplace', anchor: COMMUNITY_SECTION },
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
  // Engine tools moved from Engines' Advanced (now More) to Tools and context.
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
  // A link to another extension's old row on Extensions: withoutPage, which knows the extensions, finds its page.
  if (page === 'extensions' && anchor?.startsWith(settingAnchor('extension', ''))) return { page, anchor }
  // Anything else on the old Extensions page (the Marketplace's switch, Community extensions) is on Marketplace now.
  if ((page === 'extensions' || page === 'community-extensions') && anchor) return { page: 'marketplace', anchor }
  const moved = (MOVED_PAGES as Record<string, { page: string; anchor?: string }>)[page] ?? { page }
  return anchor ? { page: moved.page, anchor } : moved
}

/**
 * A link to the page of any other part of Kothar, or to its old row on Extensions, goes to where it is now (placeOf): its
 * section of Agents, or Agents › Prompts for one with only prompts there. A link to an installed extension's old
 * row opens its page; to a row that's gone, the Marketplace page.
 */
const withoutPage = (moved: { page: string; anchor?: string }, extensions: ExtensionInfo[]) => {
  const old = moved.page === 'extensions' ? extensions.find((e) => moved.anchor === settingAnchor('extension', e.id)) : undefined
  if (moved.page === 'extensions' && (!old || old.community)) return old ? { page: `extension:${old.id}` } : { page: 'marketplace', anchor: COMMUNITY_SECTION }
  const row = old
  const id = moved.page.startsWith('extension:') ? moved.page.slice('extension:'.length) : undefined
  const extension = row ?? (id === undefined ? undefined : extensions.find((e) => e.id === id))
  const place = extension && placeOf(extension)
  if (!extension || !place) return moved
  const anchor = (!row && moved.anchor) || (hasRowsOf(extension) ? place.anchor : ANCHORS.prompts)
  return { page: place.page, anchor }
}

type PageGroup<T> = { title: string; heading: boolean; folded: boolean; pages: T[] }

/**
 * The nav's pages under their group headings (SETTINGS_GROUPS); a page no group names goes under Installed. Empty groups
 * go. Installed shows its heading only once it holds an installed extension: with nothing installed it's just the
 * Marketplace row, which isn't an installed extension, so it sits there in the same place with no heading.
 */
export function groupPages<T extends { id: string }>(pages: readonly T[]): PageGroup<T>[] {
  const named = new Set(SETTINGS_GROUPS.flatMap((g) => g.pages))
  return SETTINGS_GROUPS.map(({ title, pages: ids, rest, folded = false }) => {
    const own = pages.filter((p) => ids.includes(p.id) || (rest && !named.has(p.id)))
    return { title, heading: !rest || own.some((p) => !named.has(p.id)), folded, pages: own }
  }).filter((group) => group.pages.length > 0)
}

const groupId = (title: string) => `settings-group-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`

/** Whether a key press is typing into something, where / is a character and not the search key. */
const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))

const MORE_PAGES_KEY = 'kothar.settings.morePages'

/**
 * Whether More, the list's folded group, is open: as the user last left it, and always on going to one of its pages (a
 * link, search, ⌘/), which isn't remembered. Shut on such a page, it still lists that page.
 */
function useMorePages(there: boolean, visit: string) {
  const [kept, setKept] = useState(() => localStorage.getItem(MORE_PAGES_KEY) === 'true')
  const [came, setCame] = useState(there)
  const [was, setWas] = useState(visit)
  if (was !== visit) {
    setWas(visit)
    setCame(there)
  }
  const shown = kept || came
  const toggle = () => {
    setKept(!shown)
    setCame(false)
    localStorage.setItem(MORE_PAGES_KEY, String(!shown))
  }
  return [shown, toggle] as const
}

const NARROW = '(max-width: 600px)'
const watchNarrow = (change: () => void) => {
  if (typeof matchMedia !== 'function') return () => {}
  const query = matchMedia(NARROW)
  query.addEventListener?.('change', change)
  return () => query.removeEventListener?.('change', change)
}
const isNarrow = () => mediaMatches(NARROW)

type SettingsProps = Omit<PageProps, 'openPage' | 'updating' | 'updates' | 'mutedUpdates'> & {
  open: boolean
  page: SettingsPage
  openPage: (page: SettingsPage) => void
  close: () => void
  // Back from the Marketplace it opened (Add skills…, Add servers…): the button that opened it takes focus again; a
  // link (a skill's row), the row or link with that url.
  back?: boolean | string
  // Opened for a page (a kothar:settings link, the usage ring): focus goes into that page (landingFocus).
  landing?: boolean
}

// What takes focus back from the Marketplace: the row or link whose url opened it, else the Add… button.
function backFocus(back: true | string) {
  const page = document.querySelector(`[data-popup="${SETTINGS_POPUP}"]`)
  const links = page ? [...page.querySelectorAll<HTMLElement>('[data-link]')] : []
  return links.find((el) => el.dataset.link === back) ?? page?.querySelector<HTMLElement>('[data-open-market-tab]') ?? null
}

/**
 * What takes focus when Settings opens for a page: in the place a link points to, its Add account… (Account switching's
 * "Add accounts in Settings → Engines") or else its first control; else the page itself, so the next Tab goes through
 * it rather than starting over at the sidebar.
 */
function landingFocus(anchor: string | undefined) {
  const dialog = document.querySelector(`[data-popup="${SETTINGS_POPUP}"]`)
  const target = anchor ? document.getElementById(anchor) : null
  const control = target && dialog?.contains(target)
    ? (target.querySelector<HTMLElement>('[data-account-add]:not([disabled])') ??
      target.querySelector<HTMLElement>('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [href]'))
    : null
  return control ?? dialog?.querySelector<HTMLElement>('[role=tabpanel][data-state=active]') ?? null
}

export function SettingsDialog({ open, page, openPage, close, back = false, landing = false, ...props }: SettingsProps) {
  const communityOn = props.communityExtensions ?? false
  // A part's page of its own shows only while this Kothar has the part (an older core may not). Then each installed
  // extension's page, by name, under Installed.
  const fixed: readonly Page[] = PAGES.filter((p: Page) => !p.part || partOf(props.extensions, p.id as OwnPage))
  const nav: readonly Page[] = [...fixed, ...extensionPages(props.extensions)]
  const pages = nav
  const moved = withoutPage(pageOf(page), props.extensions)
  const current = pages.find((p) => p.id === moved.page) ?? fixed[0]!
  const navId = current.id
  const narrow = useSyncExternalStore(watchNarrow, isNarrow)
  // A paired phone has no keyboard to change keys for: Shortcuts is listed there only while a link has it open.
  const hidden = narrow && BY_FINGER && onPairedDevice() && navId !== 'shortcuts' ? 'shortcuts' : undefined
  const groups = groupPages(nav.filter((p) => p.id !== hidden))
  const [moreShown, toggleMore] = useMorePages(groups.some((g) => g.folded && g.pages.includes(current)), `${open} ${page}`)
  // A link to a place on a page, or to a page that's now a section of another: show it.
  useEffect(() => {
    if (open && moved.anchor) revealSetting(moved.anchor)
  }, [open, page, moved.anchor])
  const [query, setQuery] = useState('')
  const { engines, extensions, corePrompts, communityExtensions, workFolder, engineTools, accounts, chats = [] } = props
  const setUp = setUpDone(engines, accounts, chats, workFolder.setup)
  const index = settingsIndex({ engines, extensions, corePrompts, communityExtensions, workFolder, engineTools, setUp, marketplace: props.marketplace })
  const titleOf = (id: string) => pages.find((p) => p.id === id)?.title ?? id
  const results = searchSettings(index, query, titleOf).filter((r) => r.page !== hidden && pages.some((p) => p.id === r.page))
  const go = (entry: SettingEntry) => {
    openPage(entry.page as SettingsPage)
    revealSetting(entry.anchor)
  }
  const updating = usePending(props.market)
  const mutedUpdates = useMutedUpdates()
  const updates = props.market && props.marketplace !== false ? updatesKnown(props.market) : []
  const askSaved = useSavedListing(props)
  // An installed extension's new version, or its own one-off update, unless the user said Not now to it.
  const waiting = (extension: ExtensionInfo) =>
    updateWaiting(extension) || updates.some((row) => row.type === 'extension' && row.id === extension.id && !mutedUpdates.has(row))
  const pageProps: PageProps = { ...props, updating, updates, mutedUpdates, openPage: (to) => openPage(to as SettingsPage) }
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
    <PopupFrame
      id={open ? SETTINGS_POPUP : undefined}
      title="Settings"
      onClose={requestClose}
      firstFocus={back ? () => backFocus(back) : landing ? () => landingFocus(moved.anchor) : undefined}
    >
                <Tabs.Root
                  ref={askSaved}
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
                  {/* As much wider as the text is larger, so its pages' names still fit; never over two fifths of the window. */}
                  <div className="flex w-[min(200px*var(--text-scale),40%)] shrink-0 flex-col border-r bg-panel max-[720px]:w-[min(170px*var(--text-scale),40%)] max-[600px]:w-auto max-[600px]:border-r-0 max-[600px]:border-b">
                    <SearchBox query={query} setQuery={setQuery} first={results[0]} go={go} />
                    {query.trim() ? (
                      <Results results={results} titleOf={titleOf} go={go} />
                    ) : narrow ? (
                      <div className="shrink-0 px-8 pb-12">
                        <Select
                          label="Page"
                          className="w-full"
                          value={navId}
                          options={groups.flatMap((g) => g.pages.map((p) => ({ value: p.id, label: p.title, group: g.title })))}
                          onChange={(id) => openPage(id as SettingsPage)}
                        />
                      </div>
                    ) : (
                      <div className="relative isolate flex min-h-0 flex-1 scroll-inset flex-col overflow-y-auto pr-0 pb-12 pl-8" data-settings-nav>
                        <HoverGlide />
                        <Tabs.List aria-label="Settings" className="flex flex-col gap-1">
                          {groups.filter((group) => !group.folded).map((group, i) => (
                            // A group is a heading and its pages; the heading is a label, not a tab, so arrows skip it.
                            // The sidebar's group label (SECTION_LABEL), 12 above a group (DESIGN.md → Spacing scale: between
                            // groups), none above the first: the search box's own 12 below already sets it apart.
                            // Not role="group": a tablist may hold only tabs, or screen readers lose the tabs inside it.
                            // Each tab names its group as its description instead.
                            // A group with no heading (Installed with nothing installed) keeps the same 12 above it.
                            <div
                              key={group.title}
                              data-settings-group={groupId(group.title)}
                              className={`flex flex-col gap-1 ${i && !group.heading ? 'mt-12' : ''}`}
                            >
                              {group.heading && (
                                <p id={groupId(group.title)} className={`mx-8 mb-4 ${i ? 'mt-12' : ''} ${SECTION_LABEL}`}>
                                  {group.title}
                                </p>
                              )}
                              {group.pages.map((p) => (
                                <NavTab key={p.id} page={p} communityOn={communityOn} waiting={!!p.extension && waiting(p.extension)} group={group.heading ? groupId(group.title) : undefined} />
                              ))}
                            </div>
                          ))}
                        </Tabs.List>
                        {/* A tablist may hold only tabs, so More's button sits between two of them. */}
                        {groups.filter((group) => group.folded).map((group) => {
                          const listed = group.pages.filter((p) => moreShown || p === current)
                          return (
                            <div key={group.title} data-settings-group={groupId(group.title)} data-open={moreShown || undefined} className="group mt-12 flex flex-col gap-1">
                              <button
                                type="button"
                                {...GLIDE_ROW}
                                aria-expanded={moreShown}
                                className={`flex h-control shrink-0 items-center gap-6 rounded px-8 text-left ${SECTION_LABEL} hover:text-text`}
                                onClick={toggleMore}
                              >
                                {group.title}
                                <Chevron />
                              </button>
                              {/* The whole list glides, or, with the page that's open always listed, the rows around it. */}
                              <AnimatePresence initial={false}>
                                {listed.length > 0 && (
                                  <m.div key="more" {...MOTION.collapse}>
                                    <Tabs.List aria-label="More settings" className="flex flex-col gap-1">
                                      <AnimatePresence initial={false}>
                                        {listed.map((p) => (
                                          <m.div key={p.id} className="flex flex-col" {...MOTION.collapse}>
                                            <NavTab page={p} communityOn={communityOn} waiting={false} />
                                          </m.div>
                                        ))}
                                      </AnimatePresence>
                                    </Tabs.List>
                                  </m.div>
                                )}
                              </AnimatePresence>
                            </div>
                          )
                        })}
                      </div>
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


// Muted while it can't run (off, or community extensions are off), and its icon follows; a waiting update adds a dot, and
// one that's on but failed to start a red one.
// The current page looks like every open row (row-states.ts): lifted, with the accent down its left edge, while the
// hover wash that glides under the rows stays a flat half --raised. With the same grey for both, the current page was lost
// while the pointer moved down the list. Spelled out, since Tailwind only builds classes it finds whole in the source;
// row-states.test.tsx keeps it equal to ROW_SELECTED. Its text colour comes from LIVE_ROW or QUIET_ROW.
export const ACTIVE_PAGE =
  'data-[state=active]:bg-elevated data-[state=active]:shadow-[inset_2px_0_0_var(--accent),var(--shadow-raised)]'
const ROW = `flex h-control min-w-0 shrink-0 items-center gap-8 rounded px-8 text-left transition-[background-color,color,box-shadow] ${ACTIVE_PAGE} data-pointer:outline-none`
const LIVE_ROW = 'text-muted hover:text-text data-[state=active]:text-text'
const QUIET_ROW = 'text-faint hover:text-muted data-[state=active]:text-muted'

/** One row of Settings' list: a page's quiet icon and title; an installed extension's mark, name and update dot. */
function NavTab({ page, communityOn, waiting, group }: { page: Page; communityOn: boolean; waiting: boolean; group?: string }) {
  const extension = page.extension
  const quiet = !!extension && !(extension.enabled && communityOn)
  return (
    <Tabs.Trigger value={page.id} asChild>
      <button
        {...GLIDE_ROW}
        aria-describedby={group}
        className={`${ROW} ${quiet ? QUIET_ROW : LIVE_ROW}`}
        data-installed-row={extension ? extension.id : undefined}
        data-off={extension && quiet ? '' : undefined}
        onPointerDown={(e) => {
          e.currentTarget.dataset.pointer = ''
        }}
        onKeyDown={(e) => delete e.currentTarget.dataset.pointer}
        onBlur={(e) => delete e.currentTarget.dataset.pointer}
      >
        {/* Quiet: the icon follows the row's text, never the accent. */}
        {extension ? <ExtensionMark id={extension.id} name={extension.name} /> : <Icon icon={PAGE_ICONS[page.id] ?? 'puzzle'} size={16} />}
        {/* A long name ends in …, its whole name in a tooltip; it never wraps. */}
        <Hint text={page.title} whenCut side="right">
          <span className="min-w-0 flex-1 truncate">{page.title}</span>
        </Hint>
        {/* On, but it failed to start: a red dot, as anything failed has, and the page says why. */}
        {extension && !quiet && extension.loadError !== undefined && (
          <Hint text="Couldn't start">
            <span role="img" aria-label="Couldn't start" data-failed-dot className="mr-2 size-6 shrink-0 rounded-full bg-red" />
          </Hint>
        )}
        {waiting && (
          <Hint text="Update available">
            <span role="img" aria-label="Update available" data-update-dot className="mr-2 size-6 shrink-0 rounded-full bg-accent" />
          </Hint>
        )}
      </button>
    </Tabs.Trigger>
  )
}
/** Settings' size is kept under this id, as each popup's is. */
const SETTINGS_POPUP = 'settings'

type SearchProps = { query: string; setQuery: (q: string) => void; first?: SettingEntry; go: (entry: SettingEntry) => void }

// Filters every setting on every page; Enter goes to the first match, Esc clears what's typed before it closes Settings.
function SearchBox({ query, setQuery, first, go }: SearchProps) {
  const ref = useEscCancels<HTMLInputElement>(() => setQuery(''), { active: query !== '' })
  return (
    // 12 above and below, 8 at the sides like the rows under it, so the box sits as far from the list as from the top.
    <div className="relative shrink-0 px-8 py-12">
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
      {!query && !BY_FINGER && (
        <kbd aria-hidden className="pointer-events-none absolute top-1/2 right-16 -translate-y-1/2 rounded-sm border px-4 font-sans text-xs leading-[1.4] text-faint" data-search-key>
          /
        </kbd>
      )}
    </div>
  )
}

function Results({ results, titleOf, go }: { results: SettingEntry[]; titleOf: (page: string) => string; go: (entry: SettingEntry) => void }) {
  if (!results.length) return <p className="px-16 text-sm text-muted">Nothing found. Try another word.</p>
  return (
    <ul aria-label="Matching settings" className="flex min-h-0 flex-1 scroll-inset flex-col gap-1 overflow-y-auto pr-0 pb-12 pl-8 max-[600px]:max-h-200">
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
