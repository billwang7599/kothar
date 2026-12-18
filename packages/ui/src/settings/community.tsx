// The Extensions page: its Marketplace row, and what's installed: the master switch for community extensions, then each
// installed extension and theme, narrowed by category and sorted.
import { useState } from 'react'
import type { ClientMessage, ExtensionInfo, InstalledItem } from '@kothar/core/shared'
import { Button, confirm, ErrorText, GROUP, Select, Switch } from '../controls.tsx'
import { SortControl } from '../extension-sort.tsx'
import { EXTENSION_WARNING, extensionStatus, KIND_FILTERS, type MarketKindFilter, turnOnExtension, uninstallQuestion, UsesList } from '../marketplace.tsx'
import { RestartNotice } from '../restart.tsx'
import { BlockedLine, hasPage, NeedsLine, optionsId, summaryOf } from './extensions.tsx'
import { NavRow, SettingRow } from './rows.tsx'
import { settingAnchor } from './search.ts'
import { NO_RESTART, type PageProps } from './types.ts'

const COMMUNITY_RISKS =
  'Community extensions are code from other people, and they run inside Kothar with your permissions.\n\n' +
  '• They can read your files and settings, and reach the network.\n' +
  "• Kothar doesn't review them.\n" +
  '• An update can change what an extension does.\n\n' +
  'Each extension still stays off until you turn it on.'

/** Turns community extensions on (after asking) or off; whether it went ahead. Settings, Home and setup all use it. */
export async function setCommunityExtensions(enabled: boolean, send: (m: ClientMessage) => void): Promise<boolean> {
  if (enabled) {
    const ok = await confirm({ text: 'Turn on community extensions?', body: COMMUNITY_RISKS, ok: 'Turn on community extensions' })
    if (!ok) return false
  }
  send({ type: 'communityExtensions.setEnabled', enabled })
  return true
}

// Two switches, as they guard two different things: Community extensions is whether other people's code runs inside
// Kothar; Marketplace is whether Kothar contacts the catalog at all (it also lists themes, skills and MCP servers, none of
// which runs code in Kothar). Each row says what its switch does; what Off means is under ⓘ.
export const COMMUNITY_HINT = 'Lets extensions you install run inside Kothar. Each also has its own switch.'
export const MARKETPLACE_SWITCH_HINT = 'Lets Kothar list and install what the Marketplace offers.'
export const MARKETPLACE_HINT = 'Where you find themes, extensions, skills and MCP servers to install.'
const MARKETPLACE_MORE =
  'Off: Kothar never contacts the Marketplace, so nothing new is listed or installed. What’s installed stays, and your skills and MCP servers still work.'

/**
 * The Marketplace's switch, then Browse… on a row of its own: a switch's row holds only its switch, so a click meant for
 * one never lands on the other. Browse… is greyed while the switch is off.
 */
export function MarketplaceRow({ connected, send, marketplace = true, openMarketplace }: PageProps) {
  return (
    <div id="section-marketplace" className={`${GROUP} scroll-mt-12`}>
      <SettingRow name="Marketplace" hint={MARKETPLACE_SWITCH_HINT} more={MARKETPLACE_MORE}>
        <Switch
          label="Marketplace"
          checked={marketplace}
          disabled={!connected}
          onChange={(enabled) => send({ type: 'marketplace.setEnabled', enabled })}
        />
      </SettingRow>
      {openMarketplace && (
        <SettingRow name="Browse the Marketplace" hint={MARKETPLACE_HINT}>
          <Button disabled={!marketplace} onClick={() => openMarketplace()}>
            Browse…
          </Button>
        </SettingRow>
      )}
    </div>
  )
}

// How the Installed list is ordered and which Marketplace category it shows, kept in localStorage like the Marketplace's.
type SortBy = 'name' | 'installed' | 'updated'
type Order = { by: SortBy; direction: 'asc' | 'desc' }
type Category = 'all' | MarketKindFilter
const SORT_KEY = 'kothar.settings.installedSort'
const CATEGORY_KEY = 'kothar.settings.installedCategory'
const SORTS = [
  { value: 'name', label: 'Name', asc: 'A to Z', desc: 'Z to A', first: 'asc' },
  { value: 'installed', label: 'Installed', asc: 'Oldest first', desc: 'Newest first', first: 'desc' },
  { value: 'updated', label: 'Last updated', asc: 'Oldest first', desc: 'Newest first', first: 'desc' },
] as const satisfies { value: SortBy; label: string; asc: string; desc: string; first: 'asc' | 'desc' }[]
const CATEGORIES: { value: Category; label: string }[] = [{ value: 'all', label: 'All categories' }, ...KIND_FILTERS]
// MCP servers and skills from the Marketplace live on their own pages, which the category points to.
const ELSEWHERE: Partial<Record<MarketKindFilter, { page: string; words: string }>> = {
  tool: { page: 'mcp-servers', words: 'MCP servers you add' },
  skill: { page: 'skills', words: 'Skills you add' },
}

function saved<T>(key: string, valid: (value: unknown) => value is T, fallback: T): T {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
    return valid(value) ? value : fallback
  } catch {
    return fallback
  }
}
const isOrder = (v: unknown): v is Order =>
  typeof v === 'object' && v !== null && SORTS.some((s) => s.value === (v as Order).by) && ['asc', 'desc'].includes((v as Order).direction)
const isCategory = (v: unknown): v is Category => CATEGORIES.some((c) => c.value === v)
const keep = (key: string, value: unknown) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch {
    // Kept for this window only.
  }
}

// One thing installed from the Marketplace or a folder: a community extension, or a theme.
type Item = { kind: 'extension' | 'theme'; id: string; name: string; installedAt?: string; updatedAt?: string; extension?: ExtensionInfo; item?: InstalledItem }

/** What's installed, in the category picked, in the order picked; a missing date sorts as the oldest. */
export function installedItems(extensions: ExtensionInfo[], installed: InstalledItem[], category: Category, order: Order): Item[] {
  const record = (kind: string, id: string) => installed.find((i) => i.kind === kind && i.id === id)
  const items: Item[] = [
    ...extensions.filter((e) => e.community).map((extension): Item => {
      const item = record('extension', extension.id)
      return { kind: 'extension', id: extension.id, name: extension.name, installedAt: item?.installedAt, updatedAt: item?.updatedAt, extension, item }
    }),
    ...installed.filter((i) => i.kind === 'theme').map((item): Item => ({ kind: 'theme', id: item.id, name: item.name, installedAt: item.installedAt, updatedAt: item.updatedAt, item })),
  ].filter((item) => category === 'all' || item.kind === category)
  const key = (item: Item) => (order.by === 'installed' ? item.installedAt : item.updatedAt) ?? ''
  const sign = order.direction === 'asc' ? 1 : -1
  return items.sort((a, b) =>
    order.by === 'name'
      ? sign * a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
      : sign * key(a).localeCompare(key(b)) || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }),
  )
}

/**
 * The Extensions page: what's installed from the Marketplace (or a folder), and nothing else; the parts of Kothar have
 * pages and sections of their own. One Category select and one Sort by, as every list with an order has.
 */
export function InstalledSection(props: PageProps) {
  const { extensions, connected, send, communityExtensions = false, restart = NO_RESTART, running = 0, market, openPage } = props
  const [order, setOrder] = useState<Order>(() => saved(SORT_KEY, isOrder, { by: 'name', direction: 'asc' }))
  const [category, setCategory] = useState<Category>(() => saved(CATEGORY_KEY, isCategory, 'all'))
  const installed = market?.installed ?? []
  const items = installedItems(extensions, installed, category, order)
  const elsewhere = category === 'all' ? undefined : ELSEWHERE[category]
  const anything = extensions.some((e) => e.community) || installed.some((i) => i.kind === 'theme')
  const turn = async (m: ExtensionInfo, enabled: boolean) => {
    if (enabled) {
      await turnOnExtension(m, communityExtensions, send)
      return
    }
    send({ type: 'extension.setEnabled', extensionId: m.id, enabled })
  }
  const uninstall = async (kind: 'extension' | 'theme', id: string, name: string) => {
    const local = installed.some((i) => i.id === id && i.kind === kind && i.source === 'local')
    if (await confirm(uninstallQuestion({ kind, name, local }))) send({ type: 'market.uninstall', kind, id })
  }
  return (
    <section id="section-community-hub" aria-label="Installed" className="flex scroll-mt-12 flex-col rounded transition-colors">
      <RestartNotice restart={restart} running={running} connected={connected} send={send} />
      <div className={`${GROUP} mb-12`}>
        <SettingRow
          name="Community extensions"
          hint={COMMUNITY_HINT}
          more={`${COMMUNITY_MORE} ${EXTENSION_WARNING}`}
          // Nothing needs the user while it's off, so no amber: the risk is under ⓘ, and a quiet line while it's on.
          below={communityExtensions && <p className="text-sm text-muted" data-community-warning>{EXTENSION_WARNING}</p>}
        >
          <Switch label="Community extensions" checked={communityExtensions} disabled={!connected} onChange={(on) => void setCommunityExtensions(on, send)} />
        </SettingRow>
      </div>
      {/* A list's filter and order show only once there's a list (hide what's empty). */}
      {anything && <div className="flex flex-wrap items-center justify-between gap-8 pb-8" data-installed-toolbar>
        <Select
          variant="chip"
          label="Category"
          value={category}
          options={CATEGORIES}
          onChange={(next) => {
            setCategory(next as Category)
            keep(CATEGORY_KEY, next)
          }}
        />
        <SortControl
          node={{ type: 'sort', value: order.by, direction: order.direction, action: 'sort', options: [...SORTS] }}
          act={({ value }) => {
            const next = value as Order
            setOrder(next)
            keep(SORT_KEY, next)
          }}
        />
      </div>}
      {elsewhere && anything ? (
        <div className={GROUP}>
          <SettingRow name={KIND_FILTERS.find((k) => k.value === category)!.label} description={`${elsewhere.words} from the Marketplace are on their own page.`}>
            {openPage && (
              <Button size="small" onClick={() => openPage(elsewhere.page)}>
                Open
              </Button>
            )}
          </SettingRow>
        </div>
      ) : !items.length ? (
        <p className="py-12 text-muted">{anything ? 'Nothing installed in this category.' : 'Nothing installed yet. Find extensions and themes in the Marketplace.'}</p>
      ) : (
        <div className={GROUP}>
          {items.map((item) =>
            item.extension ? (
              // Greyed while community extensions are off: none of them runs. The wrapper takes the row's divider.
              <div key={`extension ${item.id}`} className={`transition-opacity not-first:border-t ${communityExtensions ? '' : 'opacity-60'}`} aria-disabled={!communityExtensions}>
              <ExtensionRow
                m={item.extension}
                communityExtensions={communityExtensions}
                connected={connected}
                open={communityExtensions && hasPage(item.extension) && openPage ? () => openPage(`extension:${item.id}`) : undefined}
                turn={(on) => void turn(item.extension!, on)}
                uninstall={() => void uninstall('extension', item.id, item.name)}
              />
              </div>
            ) : (
              <NavRow
                key={`theme ${item.id}`}
                id={settingAnchor('theme', item.id)}
                openId={`theme-options-${item.id}`}
                name={item.name}
                meta={<span className="text-xs text-faint">Theme · {item.item!.version}</span>}
                summary="Pick it in Appearance"
                open={openPage ? () => openPage('appearance#section-theme') : undefined}
              >
                <Button variant="ghost" disabled={!connected} onClick={() => void uninstall('theme', item.id, item.name)}>
                  Uninstall
                </Button>
              </NavRow>
            ),
          )}
        </div>
      )}
    </section>
  )
}

const COMMUNITY_MORE = 'Off: none of them runs, whatever its own switch says. Turning one on or off applies when Kothar restarts.'

type RowProps = {
  m: ExtensionInfo
  communityExtensions: boolean
  connected: boolean
  open?: () => void
  turn: (on: boolean) => void
  uninstall: () => void
}

function ExtensionRow({ m, communityExtensions, connected, open, turn, uninstall }: RowProps) {
  const { version, author, uses, source, repo } = m.community!
  const status = extensionStatus(m, communityExtensions)
  return (
    <NavRow
      id={settingAnchor('extension', m.id)}
      openId={optionsId(m.id)}
      name={m.name}
      meta={
        <>
          <span className="text-xs text-faint">
            {version} by {author}
          </span>
          {source === 'local' && <span className="text-xs text-amber">Local</span>}
        </>
      }
      summary={summaryOf(m)}
      status={
        // What it uses and where it came from stay in the row: it's someone else's code.
        <span className="flex flex-col gap-4">
          <UsesList uses={uses} />
          {repo && (
            <a className="w-fit text-xs text-faint underline-offset-2 hover:underline" href={`https://github.com/${repo}`} target="_blank" rel="noreferrer">
              {repo}
            </a>
          )}
          {status && <span className="text-faint">{status}</span>}
          {m.enabled && m.needs && <NeedsLine text={m.needs} />}
          {m.blocked && <BlockedLine text={m.blocked} />}
          {!communityExtensions && !m.enabled && <span className="text-muted">Turn on Community extensions above to use its switch.</span>}
        </span>
      }
      open={open}
      below={m.loadError && <ErrorText>Couldn't load: {m.loadError}</ErrorText>}
    >
      <Button variant="ghost" disabled={!connected} onClick={uninstall}>
        Uninstall
      </Button>
      <Switch
        label={m.name}
        checked={m.enabled}
        // One that's on can always be turned off; one that's off can't be turned on while it can't run.
        disabled={!connected || (!m.enabled && (!communityExtensions || m.loadError !== undefined || m.blocked !== undefined))}
        onChange={turn}
      />
    </NavRow>
  )
}
