import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type FormEvent, type KeyboardEvent } from 'react'
import { flushSync } from 'react-dom'
import type { ExtensionAction, ExtensionMarketKind, ExtensionUse } from '@kothar/extension-api'
import {
  changesUrl,
  previewOf,
  type CatalogKind,
  type ClientMessage,
  type InstalledItem,
  type MarketEntry,
  type MarketKind,
  type RestartState,
  type ThemePreview,
} from '@kothar/core/shared'
import { Button, Chevron, confirm, ErrorText, Hint, Meter, showToast, type ConfirmRequest } from './controls.tsx'
import { HoverGlide } from './hover-glide.tsx'
import { PopupFrame } from './extension-popups.tsx'
import { Icon as Glyph, PanelIcon } from './panel-icons.tsx'
import { installConfirm, isInstalled, ItemCard, ITEM_TYPES, localInstallConfirm, outdated, type ItemView, type MarketItem } from './market-item.tsx'
import { askedPick, clearAskedPick, extensionStatus, marketFailure, turnOnExtension, uninstallQuestion, UsesList, type MarketKindFilter } from './market-shared.tsx'
import { checkLocal } from './local-install.ts'
import { SortControl } from './extension-sort.tsx'
import { ExtensionViewer } from './extension-view.tsx'
import { Markdown } from './markdown.tsx'
import { RestartButton } from './restart.tsx'
import { MoreMenu, type MenuItem } from './menu.tsx'
import { WithMore } from './settings/rows.tsx'
import { marketKey, type State } from './state.ts'
import { chooseAppearance, useAppearance } from './themes.tsx'
import { useOnline } from './online.ts'
import { agoSentence } from '@kothar/core/shared'
import { marketplaceName } from './shortcuts.ts'
import { mediaMatches } from './reduced-motion.ts'

// Kept importable from here too (tests, and code that already has the Marketplace).
export {
  changesSinceApproved,
  extensionStatus,
  EXTENSION_WARNING,
  showInMarketplace,
  turnOnExtension,
  turnOnQuestion,
  uninstallQuestion,
  UsesList,
  type MarketKindFilter,
} from './market-shared.tsx'
import { onPairedDevice } from './paired-device.ts'

export type Market = Pick<State, 'catalog' | 'themes' | 'installed' | 'marketFailures'> &
  Partial<Pick<State, 'extensions' | 'localInstall' | 'communityExtensions' | 'marketViews'>>

type Props = {
  market: Market
  connected: boolean
  send: (m: ClientMessage) => void
  // The desktop app's folder picker; a browser tab types a path instead.
  pickFolder?: (title?: string) => Promise<string | null>
}

type Row = MarketItem

/** The extensions that fill a Marketplace tab (Extension.marketplace), whether or not they run. */
export const sectionsOf = (market: Market, kind: ExtensionMarketKind) => (market.extensions ?? []).filter((info) => info.market?.kind === kind)

// A tab's rows, from each extension filling it that runs.
function sectionRows(market: Market, kind: ExtensionMarketKind): Row[] {
  return sectionsOf(market, kind).flatMap((info) =>
    (info.market?.items ?? []).map((item): Row => ({
      type: kind,
      id: item.id,
      name: item.name,
      ...(item.author && { author: item.author }),
      // One the user has but can't use shows why in place of its description.
      ...((item.error ?? item.description) && { description: item.error ?? item.description }),
      listed: true,
      section: {
        extension: info.id,
        installed: item.installed === true,
        ...(item.error && { error: item.error }),
        ...(item.install && !item.installed && { install: item.install }),
        ...(item.removable === false && { removable: false as const }),
        ...(item.badge && { badge: item.badge }),
      },
    })),
  )
}

// Catalog entries of the kind first, in its order, then what's installed that the catalog doesn't list (or can't, while
// offline).
function rowsOf({ catalog, themes = [], installed = [], extensions = [] }: Market, kind: MarketKind): Row[] {
  const items = new Map(installed.filter((i) => i.kind === kind).map((item) => [item.id, item]))
  // What an installed extension asks for and whether it keeps running, from its own manifest: for a row whose latest
  // release can't be read (offline, GitHub down, or no longer listed), so its pane still shows its tags.
  const installedOwn = (id: string): Pick<Row, 'uses' | 'background'> => {
    const own = kind === 'extension' ? extensions.find((info) => info.id === id)?.community : undefined
    return own ? { uses: own.uses, ...(own.background && { background: true as const }) } : {}
  }
  const themeFiles = new Map(themes.map((theme) => [theme.id, theme]))
  const listed = (catalog?.entries ?? [])
    .filter((entry) => entry.kind === kind)
    .map((entry: MarketEntry): Row => {
      const { id, name, author, description, repo, latest, problem, retryAt } = entry
      return {
        type: kind,
        id,
        name,
        author,
        description,
        repo,
        ...(latest && {
          latest: latest.version,
          latestTag: latest.tag,
          notes: releaseNotes(latest.notes),
          changelog: changelogOf(latest.notes),
          preview: latest.preview,
          uses: latest.uses,
          ...(latest.background && { background: true as const }),
        }),
        ...(!latest && installedOwn(id)),
        ...(problem && { problem, retryAt }),
        listed: true,
        installed: items.get(id),
        theme: themeFiles.get(id),
      }
    })
  const listedIds = new Set(listed.map((row) => row.id))
  const extra = [...items.values()]
    .filter((item) => !listedIds.has(item.id))
    .map((item): Row => {
      const theme = themeFiles.get(item.id)
      return {
        type: kind,
        id: item.id,
        name: item.name,
        ...(theme && { author: theme.author, description: theme.description, preview: previewOf(theme), theme }),
        ...(item.repo && { repo: item.repo }),
        ...installedOwn(item.id),
        listed: false,
        installed: item,
      }
    })
  return [...listed, ...extra]
}

// Beside Update: GitHub's compare view from the installed release to the latest, with the latest's notes on hover.

// GitHub's generated "**Full Changelog**: https://github.com/…/compare/v1...v2" line: a link, not a note. A release whose
// notes are only that has none to show.
// GitHub's generated "**Full Changelog**: https://github.com/…/compare/v1...v2" line (or …/commits/v1 for a first
// release, its address sometimes on the next line): a link, not a note.
const FULL_CHANGELOG = /^\s*\**\s*Full Changelog\s*\**\s*:?\s*\**\s*(?:<?(https:\/\/github\.com\/\S+?\/(?:compare|commits)\/[^\s>]+)>?)?\s*$/i
const CHANGELOG_URL = /^\s*<?(https:\/\/github\.com\/\S+?\/(?:compare|commits)\/[^\s>]+)>?\s*$/i

// The notes' lines without the Full Changelog line (and its address, when on the next line), and that address.
function changelogLines(notes: string) {
  const lines = notes.split('\n')
  const kept: string[] = []
  let url: string | undefined
  for (let i = 0; i < lines.length; i++) {
    const found = FULL_CHANGELOG.exec(lines[i]!)
    if (!found) {
      kept.push(lines[i]!)
      continue
    }
    url ??= found[1]
    if (found[1]) continue
    let next = i + 1
    while (next < lines.length && !lines[next]!.trim()) next++
    const address = next < lines.length ? CHANGELOG_URL.exec(lines[next]!) : null
    if (address) {
      url ??= address[1]
      i = next
    }
  }
  return { kept: kept.join('\n').trim(), url }
}

// The rest of what GitHub generates around a release's changes, which says nothing to someone choosing an extension:
// the "What's Changed" heading, the "New Contributors" section (its heading and lines, up to the next heading), the
// "by @someone in https://github.com/…/pull/12" tail on each change, and any other @handle.
const WHATS_CHANGED = /^\s*#{1,6}\s*what['’]?s\s+changed\s*:?\s*$/i
const NEW_CONTRIBUTORS = /^\s*#{1,6}\s*new\s+contributors?\s*:?\s*$/i
const HEADING = /^\s*#{1,6}\s/
const PULL_LINK = String.raw`<?https:\/\/github\.com\/[^\s>]+\/pull\/\d+>?`
const HANDLE = String.raw`@[a-z\d](?:[a-z\d-]*[a-z\d])?(?:\[bot\])?`
// "by @a, @b in <pull>", "by @a in <pull>", "by @a", "in <pull>", or a bare "(<pull>)" at a change's end.
const CHANGE_TAIL = new RegExp(String.raw`\s+(?:by\s+${HANDLE}(?:\s*(?:,|and)\s*${HANDLE})*(?:\s+in\s+${PULL_LINK})?|in\s+${PULL_LINK}|\(${PULL_LINK}\))\s*$`, 'i')
// A handle on its own: after a space or bracket, ending at a space or punctuation (never an email or @scope/package).
const LONE_HANDLE = new RegExp(String.raw`(^|[\s(])${HANDLE}(?=$|[\s,;:!?)]|\.(?:\s|$))`, 'gi')

function changesOnly(notes: string) {
  const kept: string[] = []
  let contributors = false
  for (const line of notes.split(/\r?\n/)) {
    if (NEW_CONTRIBUTORS.test(line)) {
      contributors = true
      continue
    }
    if (contributors && !HEADING.test(line)) continue
    contributors = false
    if (WHATS_CHANGED.test(line)) continue
    kept.push(line.replace(CHANGE_TAIL, '').replace(LONE_HANDLE, '$1').replace(/[ \t]+$/, ''))
  }
  return kept
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/**
 * A release's notes as the change lines only: without GitHub's Full Changelog line (the pane links it), its "What's
 * Changed" and "New Contributors" sections' boilerplate, @handles and pull-request links. Undefined when that's all
 * they were.
 */
export function releaseNotes(notes: string | undefined): string | undefined {
  return (notes && changesOnly(changelogLines(notes).kept)) || undefined
}

/** The address of a release's Full Changelog line, which the pane shows as a short "Full changelog ↗" link. */
export const changelogOf = (notes: string | undefined) => (notes ? changelogLines(notes).url : undefined)

function SeeChanges({ row }: { row: Row }) {
  const href = row.installed && row.repo && row.latestTag && changesUrl(row.installed, row.repo, row.latestTag)
  if (!href) return null
  const hint = row.notes
    ? `${row.latest}: ${row.notes}`
    : `What changed from ${row.installed!.tag} to ${row.latestTag}, on GitHub. Updates are never reviewed by Kothar.`
  return (
    <Hint text={hint} align="end">
      <a className="px-6 text-sm text-accent underline-offset-2 hover:underline" href={href} target="_blank" rel="noreferrer">
        See changes
      </a>
    </Hint>
  )
}

function Swatches({ preview, name }: { preview?: ThemePreview; name: string }) {
  if (!preview) return null
  return (
    <div className="flex shrink-0 gap-6" role="img" aria-label={`${name} colours`}>
      {(['dark', 'light'] as const).map((scheme) => {
        const { bg, panel, text, accent } = preview[scheme]
        return (
          <span
            key={scheme}
            className="flex h-32 w-44 overflow-hidden rounded border"
            style={{ background: bg }}
            data-scheme={scheme}
          >
            <span className="w-12" style={{ background: panel }} />
            <span className="flex flex-1 flex-col justify-center gap-4 px-5">
              <span className="h-3 rounded-full" style={{ background: text }} />
              <span className="h-5 w-3/4 rounded-full" style={{ background: accent }} />
            </span>
          </span>
        )
      })}
    </div>
  )
}

function Source({ item }: { item: InstalledItem }) {
  if (item.source === 'local') {
    return (
      <span className="text-xs text-amber">Local</span>
    )
  }
  return <span className="text-xs text-green">Installed {item.version}</span>
}

// Sends installs and keeps each one's button busy until the core answers: installed at the latest version, or failed.
function usePending(market: Market) {
  const { marketFailures } = market
  // Installs sent and not yet answered, with how many failures the item had when it was sent.
  const [pending, setPending] = useState<Record<string, number>>({})
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- drops installs the core has answered; deriving it instead would bring a finished install back as pending once it's outdated again
    setPending((was) => {
      const still = Object.entries(was).filter(([key, failures]) => {
        const [kind, id] = key.split(':') as [CatalogKind, string]
        if (kind === 'tool' || kind === 'skill') return false
        const row = rowsOf(market, kind).find((r) => r.id === id)
        const done = row?.installed && !outdated(row)
        return !done && (marketFailures[key]?.count ?? 0) === failures
      })
      return still.length === Object.keys(was).length ? was : Object.fromEntries(still)
    })
  }, [market, marketFailures])
  const start = (key: string) => setPending((was) => ({ ...was, [key]: marketFailures[key]?.count ?? 0 }))
  return { pending, start }
}

/**
 * Puts a theme in use (Use, or Install and use once it's installed) and says so in a toast with Undo, which goes back to
 * the theme showing before: trying one on is a click either way, and the old one needn't be found in Settings →
 * Appearance. Undo leaves the new one installed.
 */
export function putThemeInUse(theme: { id: string; name: string }, before: string) {
  chooseAppearance({ theme: theme.id })
  if (before === theme.id) return
  showToast({ message: `${theme.name} is in use`, action: { label: 'Undo', run: () => chooseAppearance({ theme: before }) } })
}

/**
 * Themes sent with Install and use: each is put in use once the core has installed it, and dropped if it fails. before:
 * the theme showing when Install and use was clicked, for its Undo.
 */
function useThenApply(market: Market) {
  const { marketFailures } = market
  const [waiting, setWaiting] = useState<Record<string, { failures: number; before: string }>>({})
  useEffect(() => {
    const keys = Object.keys(waiting)
    if (!keys.length) return
    const themes = rowsOf(market, 'theme')
    const settled = keys.filter((key) => {
      const theme = themes.find((r) => marketKey('theme', r.id) === key)
      if (theme?.installed && theme.theme) {
        putThemeInUse(theme, waiting[key]!.before)
        return true
      }
      return (marketFailures[key]?.count ?? 0) !== waiting[key]!.failures
    })
    // oxlint-disable-next-line react/set-state-in-effect -- forgets themes the core has answered for
    if (settled.length) setWaiting((was) => Object.fromEntries(Object.entries(was).filter(([key]) => !settled.includes(key))))
  }, [market, marketFailures, waiting])
  return (key: string, before: string) => setWaiting((was) => ({ ...was, [key]: { failures: marketFailures[key]?.count ?? 0, before } }))
}



// The Marketplace pane's one quiet line about trust, and the rest of it behind its ⓘ. Muted, not amber: reading about
// an extension needs nothing of the user; the uses that do reach far (REACHING) are amber in the tags above it.
export const TRUST_LINE = 'Runs with your permissions. Install only what you trust.'
export const TRUST_MORE =
  'Kothar holds a community extension to what it lists, but its code could still read your files or reach the network ' +
  "on its own. Kothar doesn't review community extensions."

/** The author's repo as one plain link that opens it in a new tab; the address itself is its hint, not its text. */
function GitHubLink({ repo }: { repo: string }) {
  return (
    <Hint text={`github.com/${repo}`}>
      <a
        className="-my-3 inline-flex min-h-24 items-center whitespace-nowrap text-faint underline-offset-2 transition-colors duration-(--fast) hover:text-text hover:underline"
        href={`https://github.com/${repo}`}
        target="_blank"
        rel="noreferrer"
        data-market-repo
      >
        View on GitHub ↗
      </a>
    </Hint>
  )
}

/** A release's Full Changelog as a short link beside View on GitHub, never its raw address in the notes. */
function ChangelogLink({ href }: { href: string }) {
  return (
    <Hint text={href.replace(/^https:\/\//, '')}>
      <a
        className="-my-3 inline-flex min-h-24 items-center whitespace-nowrap text-faint underline-offset-2 transition-colors duration-(--fast) hover:text-text hover:underline"
        href={href}
        target="_blank"
        rel="noreferrer"
        data-market-changelog
      >
        Full changelog ↗
      </a>
    </Hint>
  )
}


/**
 * The Marketplace's install confirmation for an extension: the shared one (installConfirm), plus one line on how it
 * runs, as Install turns it on too, and, while community extensions are off, that they turn on with it.
 */
export function installQuestion(
  item: { name: string; author?: string; uses?: readonly ExtensionUse[]; background?: boolean },
  communityExtensions: boolean,
): ConfirmRequest {
  // No word on when it starts: it never asks for a restart; if this run can't start it, its status says so after.
  const runs = `Runs with your permissions.${communityExtensions ? '' : ' Turns community extensions on too.'}`
  const background = item.background === true && { background: true as const }
  return installConfirm({ type: 'extension', name: item.name, author: item.author, uses: item.uses ? [...item.uses] : [], ...background }, runs)
}


const LOCAL_HINT =
  'Installs an extension (a folder with manifest.json and a built main.mjs) or themes (<id>.json files) from this computer, ' +
  "without publishing. It's marked Local; Reinstall copies it again after you change it."

/**
 * Install from folder's last request: checked and confirmed first (local-install.ts), as every Marketplace item is,
 * then sent, waiting for the core, or answered. A folder that can't be installed says why without asking.
 */
function useLocalInstall(market: Market, send: (m: ClientMessage) => void) {
  const [sent, setSent] = useState<{ path: string; count: number }>()
  const [checking, setChecking] = useState(false)
  const [refused, setRefused] = useState<{ path: string; error: string }>()
  const answer = market.localInstall
  const waiting = checking || (sent !== undefined && (answer?.count ?? 0) === sent.count)
  const shown = refused ?? (sent !== undefined && !waiting && answer?.path === sent.path ? answer : undefined)
  const install = async (path: string) => {
    setRefused(undefined)
    setSent(undefined)
    setChecking(true)
    const found = await checkLocal(send, path)
    setChecking(false)
    if ('error' in found) return setRefused({ path, error: found.error })
    if (!(await confirm(localInstallConfirm(found.kind, found.items, path)))) return
    setSent({ path, count: answer?.count ?? 0 })
    send({ type: 'market.installLocal', path })
  }
  return {
    install,
    waiting,
    shown,
    clear: () => {
      setSent(undefined)
      setRefused(undefined)
    },
  }
}

type LocalInstall = ReturnType<typeof useLocalInstall>
export type FolderMode = 'pick' | 'type'

// The ⋯ in the Marketplace's header: what the list shows and how it draws it (set once, rarely changed, so kept out of
// the filter row), then Install from folder. In the desktop app the system picker comes first and typing is the
// fallback, as in a space's folders panel; a browser tab can only type, and a paired device has neither. Install from
// folder needs the catalog's switch.
function MoreActions({ connected, pickFolder, open, catalogOn, show, setShow, updates, view, setView }: {
  connected: boolean
  pickFolder?: Props['pickFolder']
  open: (mode: FolderMode) => void
  catalogOn: boolean
  show: ShowFilter
  setShow: (show: ShowFilter) => void
  updates: number
  view: MarketView
  setView: (view: MarketView) => void
}) {
  const offline = connected ? undefined : 'Lost connection to Kothar'
  // The Actions list is flat, so each row names its own axis ("Show installed", "Grid view"); a tick marks the current.
  const items: MenuItem[] = [
    ...SHOW_FILTERS.map((f) => ({
      label: f.value === 'updates' && updates ? `${f.menu} (${updates})` : f.menu,
      checked: show === f.value,
      run: () => setShow(f.value),
    })),
    ...VIEWS.map((v) => ({ label: `${v.label} view`, checked: view === v.value, run: () => setView(v.value) })),
    ...(catalogOn && !onPairedDevice()
      ? [
          { label: 'Install from folder…', disabled: offline, run: () => open(pickFolder ? 'pick' : 'type') },
          ...(pickFolder ? [{ label: 'Install from a folder path…', disabled: offline, run: () => open('type') }] : []),
        ]
      : []),
  ]
  return <MoreMenu label="More Marketplace actions" hint="More Marketplace actions" items={items} />
}

// Beside the search, only when the list isn't showing everything: what it's narrowed to, and a click shows everything
// again. Otherwise, while something has an update, one quiet accent link to list just those.
function ShowChip({ show, updates, setShow }: { show: ShowFilter; updates: number; setShow: (show: ShowFilter) => void }) {
  if (show !== 'all') {
    const label = show === 'installed' ? 'Installed' : 'Updates'
    return (
      <Hint text="Show everything">
        <Button
          size="small"
          variant="ghost"
          className="inline-flex shrink-0 items-center gap-4 border-border! text-text"
          aria-label={`${label} only. Show everything`}
          onClick={() => setShow('all')}
          data-market-show-chip={show}
        >
          {label}
          <Glyph icon="close" size={14} />
        </Button>
      </Hint>
    )
  }
  if (!updates) return null
  return (
    <Button size="small" variant="ghost" className="shrink-0 text-accent! hover:text-accent-hover!" onClick={() => setShow('updates')} data-market-show-chip="updates-available">
      {updates === 1 ? '1 update' : `${updates} updates`}
    </Button>
  )
}

// Installs a folder an author is working on: a path box while typing, then the core's answer, under the header.
function InstallFromFolder({ market, connected, local, typing, close }: {
  market: Market
  connected: boolean
  local: LocalInstall
  typing: boolean
  close: () => void
}) {
  const [path, setPath] = useState('')
  const { waiting, shown } = local
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!connected || !path.trim()) return
    void local.install(path.trim())
  }
  const names = (ids: string[]) => ids.map((id) => market.installed?.find((item) => item.id === id)?.name ?? id).join(', ')
  return (
    <section className="flex shrink-0 flex-col gap-6 border-b bg-panel py-10 pr-12 pl-16" aria-label="Install from folder">
      <div className="flex items-center gap-8">
        <h3 className="text-sm font-semibold">Install from folder</h3>
        <Button variant="ghost" size="icon" aria-label="Close Install from folder" className="ml-auto grid place-items-center" onClick={close}>
          ×
        </Button>
      </div>
      {typing && (
        <>
          <form className="flex gap-6" onSubmit={submit}>
            <input
              className="min-w-0 flex-1 font-mono text-sm"
              aria-label="Install from a folder by path"
              placeholder="/path/to/my-extension"
              value={path}
              spellCheck={false}
              disabled={!connected}
              autoFocus
              onChange={(e) => setPath(e.target.value)}
            />
            <Button disabled={!connected || waiting || !path.trim()}>Install</Button>
          </form>
          <p className="text-sm text-muted">{LOCAL_HINT}</p>
        </>
      )}
      {waiting && <span className="text-sm text-muted">Installing…</span>}
      {shown && 'error' in shown && <ErrorText>{shown.error}</ErrorText>}
      {shown && 'ids' in shown && (
        <span className="text-sm text-green wrap-break-word">
          Installed {names(shown.ids)} from {shown.path}.
        </span>
      )}
    </section>
  )
}

type ShowFilter = 'all' | 'installed' | 'updates'

const KINDS: CatalogKind[] = ['extension', 'tool', 'theme', 'skill']
export const KIND_FILTERS: { value: MarketKindFilter; label: string }[] = [
  { value: 'extension', label: 'Extensions' },
  { value: 'tool', label: 'MCP servers' },
  { value: 'theme', label: 'Themes' },
  { value: 'skill', label: 'Skills' },
]

// The category picked last, opened on next time unless something asks for one. Kept in localStorage, like the view.
const KIND_KEY = 'kothar.marketplaceKind'

function savedKind(): MarketKindFilter | undefined {
  try {
    const saved = localStorage.getItem(KIND_KEY)
    return KINDS.find((k) => k === saved)
  } catch {
    return undefined
  }
}

function saveKind(kind: MarketKindFilter) {
  try {
    localStorage.setItem(KIND_KEY, kind)
  } catch {
    // Kept for this window only.
  }
}


/** The categories shown: all four, or with the Marketplace's switch off only those built-in extensions fill. */
const kindsShown = (catalogOn: boolean) => KINDS.filter((k) => catalogOn || isSectionKind(k))
// What the list shows, picked in the ⋯ by its menu name.
const SHOW_FILTERS: { value: ShowFilter; menu: string }[] = [
  { value: 'all', menu: 'Show everything' },
  { value: 'installed', menu: 'Show installed' },
  { value: 'updates', menu: 'Show updates' },
]
const SKELETON_ROWS = 6

// How the list draws its entries: rows with a description beside the details (List), cards that fill the window
// (Grid), or one line each (Compact). The choice is kept in localStorage.
export type MarketView = ItemView
const VIEW_KEY = 'kothar.marketplaceView'
const VIEWS: { value: MarketView; label: string }[] = [
  { value: 'list', label: 'List' },
  { value: 'grid', label: 'Grid' },
  { value: 'compact', label: 'Compact' },
]

function savedView(): MarketView {
  try {
    const saved = localStorage.getItem(VIEW_KEY)
    return VIEWS.some((v) => v.value === saved) ? (saved as MarketView) : 'list'
  } catch {
    return 'list'
  }
}

function saveView(view: MarketView) {
  try {
    localStorage.setItem(VIEW_KEY, view)
  } catch {
    // Kept for this window only.
  }
}

// How many cards sit in the grid's first row: what ArrowUp and ArrowDown step by.
function gridColumns(list: HTMLElement | null) {
  const options = [...(list?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
  const top = options[0]?.offsetTop
  return Math.max(1, options.filter((o) => o.offsetTop === top).length)
}

// How the list is ordered: by name (the default, A to Z) or with what's installed first. Kept in localStorage, like
// the view; the shared Sort by and its direction arrow, as Settings → Extensions has.
type SortBy = 'name' | 'installed'
export type MarketOrder = { by: SortBy; direction: 'asc' | 'desc' }
const SORT_KEY = 'kothar.marketplaceSort'
const SORTS = [
  { value: 'name', label: 'Name', asc: 'A to Z', desc: 'Z to A', first: 'asc' },
  { value: 'installed', label: 'Installed', asc: 'Installed last', desc: 'Installed first', first: 'desc' },
] as const satisfies { value: SortBy; label: string; asc: string; desc: string; first: 'asc' | 'desc' }[]
export const BY_NAME: MarketOrder = { by: 'name', direction: 'asc' }

function savedOrder(): MarketOrder {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(SORT_KEY) ?? 'null')
    const order = saved as MarketOrder | null
    return order && SORTS.some((s) => s.value === order.by) && (order.direction === 'asc' || order.direction === 'desc') ? order : BY_NAME
  } catch {
    return BY_NAME
  }
}

function saveOrder(order: MarketOrder) {
  try {
    localStorage.setItem(SORT_KEY, JSON.stringify(order))
  } catch {
    // Kept for this window only.
  }
}

const byName = (a: Row, b: Row) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.id.localeCompare(b.id)

/** The rows in the order picked; ties (and the installed sort's two halves) go by name, A to Z. */
export function sortRows(rows: Row[], { by, direction }: MarketOrder): Row[] {
  const sign = direction === 'asc' ? 1 : -1
  return [...rows].sort((a, b) =>
    by === 'name' ? sign * byName(a, b) : sign * (Number(isInstalled(a)) - Number(isInstalled(b))) || byName(a, b),
  )
}

const matches = (row: Row, query: string) => {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  const text = [row.name, row.author, row.description, row.repo, row.id].join(' ').toLowerCase()
  return words.every((word) => text.includes(word))
}

// What a category lists: its catalog entries and installed items that pass the filter and the search.
export function shownRows(market: Market, kind: MarketKindFilter, show: ShowFilter, query: string, order: MarketOrder = BY_NAME): Row[] {
  const found = (isSectionKind(kind) ? sectionRows(market, kind) : rowsOf(market, kind))
    .filter((row) => (show === 'installed' ? isInstalled(row) : show === 'updates' ? outdated(row) && row.listed : true))
    .filter((row) => matches(row, query))
  const rows = sortRows(found, order)
  // An MCP servers or Skills tab lists what the user has first, under Installed, then the rest under Available.
  return isSectionKind(kind) ? [...rows.filter(isInstalled), ...rows.filter((row) => !isInstalled(row))] : rows
}

/** A search's results: every category's matches, in the tabs' order, under its name; a category with none is left out. */
export function searchGroups(market: Market, kinds: MarketKindFilter[], show: ShowFilter, query: string, order: MarketOrder = BY_NAME) {
  return kinds
    .map((kind) => ({ id: kind, label: KIND_FILTERS.find((f) => f.value === kind)!.label, rows: shownRows(market, kind, show, query, order) }))
    .filter((group) => group.rows.length > 0)
}

const isSectionKind = (kind: MarketKindFilter): kind is ExtensionMarketKind => kind === 'tool' || kind === 'skill'

/** A Tools or Skills tab's Add button: the first running extension filling it that offers one. */
export function addOf(market: Market, kind: MarketKindFilter) {
  if (!isSectionKind(kind)) return undefined
  const info = sectionsOf(market, kind).find((i) => i.enabled && i.market?.add)
  return info && { extension: info.id, name: info.name, ...info.market!.add!, ...(info.market!.offer && { offer: info.market!.offer }) }
}
const addKey = (extension: string) => `add:${extension}`
const installedIds = (market: Market, extension: string) =>
  new Set((market.extensions?.find((e) => e.id === extension)?.market?.items ?? []).filter((i) => i.installed).map((i) => i.id))

// The core's network failures: "Couldn't reach <what>: <reason>" (marketplace.ts), the reason being Node's own words.
const UNREACHABLE = /^Couldn't reach [^:]*: /

/** Why the catalog didn't load, in plain words, with what still works and a way to ask again. */
function CatalogFailed({ error, listed, connected, retry }: {
  error: string
  listed: boolean
  connected: boolean
  retry: () => void
}) {
  // The computer says it's offline: say so plainly, rather than a guess about the connection.
  const online = useOnline()
  const sentence = marketFailure(error, online)
  // The raw reason, under Details: only for a network failure, and not when the sentence already says it took too long.
  const reason = UNREACHABLE.test(error) ? error.replace(UNREACHABLE, '') : ''
  const detail = reason && (!online || reason !== 'it took too long') ? reason : ''
  return (
    <div className="flex flex-col items-start gap-8 border-b px-14 py-12" role="alert">
      <ErrorText>
        {sentence}
        {listed && " What's installed is listed below."}
      </ErrorText>
      {detail && (
        <details className="group ml-15 text-sm text-muted">
          <summary className="flex min-h-24 w-fit list-none items-center gap-6 hover:text-text">
            <Chevron />
            Details
          </summary>
          <p className="mt-4 wrap-break-word">{detail}</p>
        </details>
      )}
      <Button size="small" disabled={!connected} onClick={retry}>
        Try again
      </Button>
    </div>
  )
}

/** While nothing answers and older versions stand in for the latest ones: how old the oldest of them is. */
function SavedNote({ entries = [] }: { entries?: MarketEntry[] }) {
  const times = entries.flatMap(({ asOf }) => asOf ?? [])
  if (!times.length) return null
  return (
    <p className="border-b px-14 py-8 text-sm text-muted" role="status" data-market-saved>
      Can't check for new versions right now. This list was saved {agoSentence(Math.min(...times))}.
    </p>
  )
}

type DialogProps = Props & {
  open: boolean
  /** The category it opens on, such as Skills from the / picker's Browse skills…; else the one picked last, or the first. */
  startKind?: MarketKindFilter
  /** The entry in startKind it opens on, picked, such as a skill from its row in Settings; the list if there's none. */
  startId?: string
  close: () => void
  /** For the Restart button beside an extension that starts when Kothar restarts, and how many chats it would stop. */
  restart?: RestartState
  running?: number
  /**
   * The Marketplace's switch. Off, only Skills and MCP servers open, with what's built in and what the user added (Write,
   * Import, add a server); the online catalog, extensions and themes wait for the switch.
   */
  catalogOn?: boolean
  /** Shows the switch (Settings → Marketplace), from the line saying the Marketplace is off. */
  showSwitch?: () => void
}

// The Marketplace: its own window over the app, like Obsidian's community plugin browser. A searchable list on the
// left, the picked entry on the right. It opens on one category, split by them; a search looks through all of them.
export function MarketplaceDialog(props: DialogProps) {
  const { open, close, connected, send, pickFolder, restart, running = 0, catalogOn = true, showSwitch } = props
  // With the switch off there's no catalog: Skills or Tools only, and nothing is asked of the Marketplace.
  const market = useMemo<Market>(() => (catalogOn ? props.market : { ...props.market, catalog: undefined }), [catalogOn, props.market])
  const kinds = kindsShown(catalogOn)
  // The search box's words, said the same way in its placeholder and its label.
  const searchWords = catalogOn ? 'Search the Marketplace' : 'Search skills and MCP servers'
  const asked = props.startKind ?? savedKind()
  const startKind = asked && kinds.includes(asked) ? asked : kinds[0]!
  const { catalog } = market
  const { pending, start } = usePending(market)
  const applyOnceInstalled = useThenApply(market)
  // The theme showing now: what Install and use's Undo goes back to.
  const { theme: showing } = useAppearance()
  const [kind, setKind] = useState<MarketKindFilter>(startKind)
  const [show, setShow] = useState<ShowFilter>('all')
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState<string>()
  // A skill or MCP server asked for as it opened: if its tab's rows come without it (deleted, renamed), the tab opens
  // on its list instead, never on some other entry's pane.
  const [asking, setAsking] = useState<string>()
  const [view, setView] = useState<MarketView>(savedView)
  const [order, setOrder] = useState<MarketOrder>(savedOrder)
  const [folder, setFolder] = useState<FolderMode | null>(null)
  const local = useLocalInstall(market, send)
  const listRef = useRef<HTMLDivElement>(null)
  // Under the two-pane width the list fills the popup and a pick pushes its detail in, with a back arrow (macOS-style
  // drill-in), rather than stacking both with the list squeezed to two rows. drilled: the detail is the one showing
  // there. Wider, both panes show and it changes nothing.
  const [drilled, setDrilled] = useState(false)
  const backRef = useRef<HTMLButtonElement>(null)
  // `key`: the row to pick as it goes in.
  const drillIn = (key?: string) => {
    if (key) setPicked(key)
    if (!narrowMarket()) return setDrilled(true)
    flushSync(() => setDrilled(true))
    backRef.current?.focus()
  }
  const drillOut = () => {
    flushSync(() => setDrilled(false))
    listRef.current?.focus()
  }
  const chooseView = (next: MarketView) => {
    setView(next)
    saveView(next)
  }
  // The catalog answer being replaced by a fresh one, while it's asked for again.
  const [replacing, setReplacing] = useState<Market['catalog'] | null>(null)
  const loading = catalogOn && (catalog === undefined || replacing === catalog)
  const list = useCallback(() => {
    if (!catalogOn) return
    setReplacing(catalog)
    send({ type: 'marketplace.list' })
  }, [catalog, catalogOn, send])
  // Turned off while open on a category it no longer shows: the first it does.
  if (!kinds.includes(kind)) setKind(kinds[0]!)
  const pickKind = (next: MarketKindFilter) => {
    setKind(next)
    saveKind(next)
    setQuery('')
    setDrilled(false)
  }

  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    // An entry asked for (startId, showInMarketplace) opens in its category, picked; read only here, so a re-render
    // reads it again.
    const asked = props.startId && props.startKind ? { kind: props.startKind, id: props.startId } : askedPick()
    const pick = asked && kinds.includes(asked.kind) ? asked : undefined
    if (open) {
      setKind(pick?.kind ?? startKind)
      setShow('all')
      setQuery('')
      setPicked(pick && marketKey(pick.kind, pick.id))
      setAsking(pick && isSectionKind(pick.kind) ? marketKey(pick.kind, pick.id) : undefined)
      // An entry asked for opens on its detail; otherwise on the list.
      setDrilled(!!pick)
      setFolder(null)
      local.clear()
    } else clearAskedPick()
  }
  // What Install from folder installed is picked, so its Turn on… is the next thing in view.
  const [installedShown, setInstalledShown] = useState(local.shown)
  if (local.shown !== installedShown) {
    setInstalledShown(local.shown)
    if (local.shown && 'ids' in local.shown && local.shown.ids[0]) {
      setKind(local.shown.kind)
      setShow('all')
      setQuery('')
      setPicked(marketKey(local.shown.kind, local.shown.ids[0]))
      setDrilled(true)
    }
  }
  const openFolder = async (mode: FolderMode) => {
    if (mode === 'type') return setFolder('type')
    const path = await pickFolder?.('Install from folder')
    if (!path) return
    setFolder('pick')
    void local.install(path)
  }
  // The tabs extensions fill list their rows afresh each time it opens.
  const sectionIds = (market.extensions ?? []).filter((info) => info.market).map((info) => info.id).join(' ')
  // While the Marketplace is open, an extension in a process of its own that fills a tab isn't stopped for idling.
  useEffect(() => {
    if (!open || !connected) return
    const ids = sectionIds.split(' ').filter(Boolean)
    for (const id of ids) send({ type: 'extension.settingsView.get', extensionId: id, place: 'market' })
    return () => ids.forEach((id) => send({ type: 'extension.settingsView.close', extensionId: id, place: 'market' }))
  }, [open, connected, sectionIds, send])
  // Each time it opens: asked once, and again after a failure, of the catalog or of an entry that may load by now.
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- asking marks the shown catalog as being replaced, once per open or reconnect
    if (open && connected && catalogOn && (catalog === undefined || catalog.error || mayLoadNow(catalog.entries))) list()
    // oxlint-disable-next-line react/exhaustive-deps -- with catalog or list as deps, each failed answer would ask again, in a loop
  }, [open, connected, catalogOn])

  // A search looks through every category, its matches grouped under each one's name.
  const searching = query.trim() !== ''
  const found = searching ? searchGroups(market, kinds, show, query, order) : undefined
  const rows = found ? found.flatMap((group) => group.rows) : shownRows(market, kind, show, query, order)
  const add = searching ? undefined : addOf(market, kind)
  const adding = !!add && picked === addKey(add.extension)
  if (asking && (picked !== asking || searching)) setAsking(undefined)
  else if (asking && sectionRunning(market, kind) && !rows.some((row) => marketKey(row.type, row.id) === asking)) {
    setAsking(undefined)
    setPicked(undefined)
    setDrilled(false)
  }
  const selected = adding ? undefined : (rows.find((row) => marketKey(row.type, row.id) === picked) ?? rows[0])
  // After an action in the Add pane, the row it added (one the user now has that they didn't) is picked, so they see it.
  const [watching, setWatching] = useState<{ extension: string; kind: ExtensionMarketKind; had: Set<string> }>()
  if (watching) {
    const added = [...installedIds(market, watching.extension)].find((id) => !watching.had.has(id))
    if (added) {
      setWatching(undefined)
      setQuery('')
      setShow('all')
      setPicked(marketKey(watching.kind, added))
      setDrilled(true)
    }
  }
  const watch = (extension: string, kind: ExtensionMarketKind) => setWatching({ extension, kind, had: installedIds(market, extension) })
  // Installed, then Available, in an MCP servers or Skills tab that lists both.
  const groups = found ?? (isSectionKind(kind) && show === 'all' && sectionRunning(market, kind)
    ? [
        { id: 'installed', label: 'Installed', rows: rows.filter(isInstalled) },
        { id: 'available', label: 'Available', rows: rows.filter((row) => !isInstalled(row)) },
      ]
    : undefined)
  const rowOf = (row: Row) => (
    <ItemCard
      key={marketKey(row.type, row.id)}
      id={optionId(row)}
      view={view}
      item={row}
      selected={row === selected}
      busy={marketKey(row.type, row.id) in pending}
      pick={() => drillIn(marketKey(row.type, row.id))}
    />
  )
  const updates = shownRows(market, kind, 'updates', '').length
  // What the back arrow goes back to: the category's list, or a search's results.
  const backLabel = searching ? 'Results' : KIND_FILTERS.find((f) => f.value === kind)!.label

  const install = async (row: Row, { use = false }: { use?: boolean } = {}) => {
    const info = market.extensions?.find((m) => m.id === row.id)
    if (row.type === 'extension' && row.installed && info?.enabled) {
      const href = row.repo && row.latestTag && changesUrl(row.installed, row.repo, row.latestTag)
      const ok = await confirm({
        text: `Update ${row.name} to ${row.latest}?`,
        body:
          'It turns off until you turn it on again, so code you haven\'t reviewed never runs.' +
          (href ? `\n\nRead the changes first:\n${href}` : ''),
        ok: 'Update',
      })
      if (!ok) return
    }
    // Anything new asks once (installConfirm), whatever its type: a new extension is then installed and turned on. An
    // update keeps the extension off until the user turns it on again, so it never sends turnOn.
    const turnOn = row.type === 'extension' && !row.installed
    if (!row.installed) {
      const ask = turnOn
        ? installQuestion(row, market.communityExtensions ?? false)
        : installConfirm(row, use ? 'It’s put in use once installed.' : undefined)
      if (!(await confirm(ask))) return
    }
    start(marketKey(row.type, row.id))
    if (use) applyOnceInstalled(marketKey(row.type, row.id), showing)
    send({ type: 'market.install', kind: row.type as MarketKind, id: row.id, ...(turnOn && { turnOn: true as const }) })
  }

  // Up and Down step through the list; in the grid they move a row of cards, and Left and Right (on the list itself,
  // not in the search box) move one card. Past the end of the grid, nothing moves.
  const move = (e: KeyboardEvent<HTMLElement>) => {
    // Enter opens the picked item's detail, which matters where only the list shows.
    if (e.key === 'Enter' && selected && narrowMarket()) {
      e.preventDefault()
      return drillIn()
    }
    const grid = view === 'grid'
    const sideways = grid && e.currentTarget === listRef.current && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && !sideways) return
    e.preventDefault()
    const at = selected ? rows.indexOf(selected) : -1
    const step = sideways ? 1 : grid ? gridColumns(listRef.current) : 1
    const by = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? step : -step
    const to = grid && at >= 0 && (at + by < 0 || at + by >= rows.length) ? at : at + by
    const next = rows[Math.min(rows.length - 1, Math.max(0, to))]
    if (!next) return
    setPicked(marketKey(next.type, next.id))
    document.getElementById(optionId(next))?.scrollIntoView?.({ block: 'nearest' })
  }

  return (
    // The same window as every other popup (PopupFrame): its size, title, maximise and close; the refresh and ⋯ sit in
    // its header, the search and filters in the row under it.
    <PopupFrame
      id={open ? MARKET_POPUP : undefined}
      title={marketplaceName(catalogOn)}
      onClose={close}
      actions={
        <>
          {catalogOn && (
            <Hint text="Check the marketplace again">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Refresh"
                className="grid place-items-center"
                disabled={!connected || loading}
                onClick={list}
              >
                <PanelIcon icon="refresh" title="Refresh" />
              </Button>
            </Hint>
          )}
          <MoreActions
            {...{ connected, pickFolder, catalogOn, show, setShow, updates, view }}
            open={(mode) => void openFolder(mode)}
            setView={chooseView}
          />
        </>
      }
    >
      {/* One row: the categories first, where the eye lands, then the search, then the order. What the list shows
          (Everything / Installed / Updates) and how it's drawn (List / Grid / Compact) are in the ⋯. */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-12 gap-y-6 border-b px-16 py-8" data-market-toolbar>
        <div className="flex shrink-0 rounded border bg-panel p-2 shadow-sunken" role="group" aria-label="Category">
          {KIND_FILTERS.filter((f) => kinds.includes(f.value)).map((f) => {
            // While searching, no tab is picked: each says how many it matched, and picking one ends the search.
            const matched = found?.find((group) => group.id === f.value)?.rows.length ?? 0
            return (
              <button
                key={f.value}
                type="button"
                aria-pressed={!found && kind === f.value}
                className="flex h-24 items-baseline gap-6 rounded-sm px-10 text-sm whitespace-nowrap text-muted transition-[background-color,color,box-shadow] duration-(--fast) hover:text-text aria-pressed:bg-elevated aria-pressed:text-text aria-pressed:shadow-raised"
                onClick={() => pickKind(f.value)}
              >
                {f.label}
                {found && <span className="text-xs text-faint tabular-nums">{matched}</span>}
              </button>
            )
          })}
        </div>
        <input
          type="search"
          className="h-control min-w-160 flex-1 basis-160 rounded border bg-panel px-8"
          placeholder={searchWords}
          aria-label={searchWords}
          // ↑↓ here move the list's pick, so a screen reader is told which item that is.
          aria-controls={MARKET_LIST_ID}
          aria-activedescendant={selected ? optionId(selected) : undefined}
          value={query}
          autoFocus
          spellCheck={false}
          onChange={(e) => {
            setQuery(e.target.value)
            setDrilled(false)
          }}
          onKeyDown={move}
        />
        <ShowChip show={show} updates={updates} setShow={setShow} />
        <SortControl
          node={{ type: 'sort', value: order.by, direction: order.direction, action: 'sort', options: [...SORTS] }}
          act={({ value }) => {
            const next = value as MarketOrder
            setOrder(next)
            saveOrder(next)
          }}
        />
      </div>
      {!catalogOn && (
        <p className="flex shrink-0 flex-wrap items-center gap-x-6 border-b px-16 py-6 text-sm text-muted" data-market-off>
          The Marketplace is off: built-in and your own only.
          {showSwitch && (
            <Button variant="ghost" size="small" onClick={showSwitch}>
              Turn it on…
            </Button>
          )}
        </p>
      )}
                {folder && (
                  <InstallFromFolder market={market} connected={connected} local={local} typing={folder === 'type'} close={() => setFolder(null)} />
                )}
                <div className="flex min-h-0 flex-1 max-[720px]:flex-col">
                  <div
                    className={`flex shrink-0 flex-col border-r bg-panel max-[720px]:min-h-0 max-[720px]:w-auto max-[720px]:flex-1 max-[720px]:border-r-0 ${view === 'grid' ? 'min-w-0 flex-1' : 'w-320'} ${drilled ? 'max-[720px]:hidden' : ''}`}
                    data-market-list-pane
                  >
                    {catalog?.error && !loading && (
                      <CatalogFailed error={catalog.error} listed={rows.length > 0} connected={connected} retry={list} />
                    )}
                    {!loading && <SavedNote entries={catalog?.entries} />}
                    {add && (
                      <AddAction
                        add={add}
                        adding={adding}
                        pick={() => drillIn(addKey(add.extension))}
                      />
                    )}
                    <div
                      ref={listRef}
                      // The grid keeps the standard 12 px gap from the bar above it; the list's own focus shows on the picked
                      // card (group/list), or on the picked row (styles.css, [role='listbox']), never as a ring round the
                      // whole list unless nothing is picked yet.
                      className={`group/list min-h-0 flex-1 scroll-inset overflow-y-auto outline-none ${view === 'grid' ? 'grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] content-start gap-12 p-12' : 'relative isolate py-6 pl-6'}`}
                      id={MARKET_LIST_ID}
                      role="listbox"
                      aria-label="Marketplace"
                      aria-busy={loading}
                      // A Tab stop of its own, so the keyboard reaches it (and can scroll it) from anywhere in the pane,
                      // and says which item is picked; its focus shows on that card.
                      aria-activedescendant={selected ? optionId(selected) : undefined}
                      data-view={view}
                      tabIndex={0}
                      onKeyDown={move}
                    >
                      {/* List and compact rows: one grey wash glides under the hovered row, as in Settings; the picked
                          row is lifted with the accent edge (market-item.tsx). A grid card lifts on its own. */}
                      {view !== 'grid' && <HoverGlide key={view} />}
                      {groups
                        ? (rows.length > 0 || !searching) &&
                          groups.map((group) =>
                            // An empty Installed group shows only when the tab has nothing at all, to say why: beside
                            // Available rows it would be a zero count over a line repeating the Add tile above it.
                            group.rows.length || (group.id === 'installed' && !searching && !rows.length) ? (
                              <div key={group.id} role="group" aria-labelledby={`market-group-${group.id}`} className="contents" data-market-group={group.id}>
                                <div
                                  id={`market-group-${group.id}`}
                                  className="col-span-full flex items-baseline gap-6 px-8 pt-8 pb-4 text-xs font-semibold text-muted"
                                >
                                  {group.label}
                                  <span className="font-normal text-faint">{group.rows.length}</span>
                                </div>
                                {group.rows.length ? (
                                  group.rows.map(rowOf)
                                ) : (
                                  <p className="col-span-full px-8 pb-8 text-sm text-faint">
                                    {(!rows.length && sectionEmpty(market, kind)) ||
                                      `No ${ITEM_TYPES[kind as ExtensionMarketKind].many} yet.${add ? ` ${add.label} adds one.` : ''}`}
                                  </p>
                                )}
                              </div>
                            ) : null,
                          )
                        : rows.map(rowOf)}
                      {loading &&
                        Array.from({ length: rows.length ? 2 : SKELETON_ROWS }, (_, i) => <SkeletonRow key={i} view={view} />)}
                      {!searching && isSectionKind(kind) && <SectionState market={market} kind={kind} connected={connected} send={send} />}
                      {/* Not under a catalog that failed to load: the failure above already says why the list is empty. */}
                      {!(loading && (searching || !isSectionKind(kind))) && !rows.length && (!groups || searching) && (searching || sectionRunning(market, kind)) && !(catalog?.error && !searching && !isSectionKind(kind)) && (
                        <p className="col-span-full px-8 py-12 text-sm text-muted">
                          {emptyText(query, kind, show, catalog?.entries !== undefined, sectionEmpty(market, kind))}
                        </p>
                      )}
                    </div>
                  </div>
                  <div
                    className={`min-h-0 min-w-0 scroll-inset overflow-y-auto pt-20 pr-10 pb-24 pl-24 max-[720px]:pt-8 max-[720px]:pr-2 max-[720px]:pl-16 ${view === 'grid' ? 'w-360 shrink-0 max-[720px]:w-auto max-[720px]:flex-1' : 'flex-1'} ${drilled ? '' : 'max-[720px]:hidden'}`}
                    data-market-detail-pane
                    // Up a level as in every popup that drills down: the back arrow, Backspace or ⌘↑; never Esc, which
                    // closes the Marketplace.
                    onKeyDown={(e) => {
                      if (!narrowMarket() || !drilled) return
                      const typing = e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')
                      if ((e.key === 'Backspace' && !typing) || (e.key === 'ArrowUp' && (e.metaKey || e.ctrlKey))) {
                        e.preventDefault()
                        drillOut()
                      }
                    }}
                  >
                    {/* Only under the two-pane width, where the detail takes the list's place. */}
                    <Button
                      ref={backRef}
                      type="button"
                      size="small"
                      variant="ghost"
                      // As an extension's split view goes back (extension-view.tsx): the same ‹ and words.
                      className="-ml-8 mb-12 hidden w-fit max-[720px]:block"
                      aria-label={`Back to ${backLabel}`}
                      onClick={drillOut}
                      data-market-back
                    >
                      ‹ {backLabel}
                    </Button>
                    {adding && add ? (
                      <AddDetail
                        key={addKey(add.extension)}
                        add={add}
                        market={market}
                        connected={connected}
                        send={send}
                        acted={() => watch(add.extension, kind as ExtensionMarketKind)}
                      />
                    ) : selected?.section ? (
                      <SectionDetail key={marketKey(selected.type, selected.id)} row={selected} market={market} connected={connected} send={send} />
                    ) : selected ? (
                      <Detail
                        key={marketKey(selected.type, selected.id)}
                        {...{ market, connected, send, install, restart, running }}
                        row={selected}
                        busy={marketKey(selected.type, selected.id) in pending}
                      />
                    ) : loading ? (
                      <p className="text-sm text-muted">Loading the marketplace…</p>
                    ) : null}
                  </div>
                </div>
    </PopupFrame>
  )
}

// The width under which the list and detail don't sit side by side (the panes' max-[720px] classes).
const narrowMarket = () => mediaMatches('(max-width: 719.98px)')

/** The Marketplace's size is kept under this id, as each popup's is. */
const MARKET_POPUP = 'marketplace'

const optionId = (row: Row) => `market-${row.type}-${row.id}`
// The list's id, for the search field's aria-controls.
const MARKET_LIST_ID = 'market-list'

function emptyText(query: string, kind: MarketKindFilter, show: ShowFilter, listed: boolean, empty?: string) {
  const what = ITEM_TYPES[kind].many
  if (query.trim()) return `Nothing matches “${query.trim()}”.`
  if (show === 'updates') return 'Everything installed is up to date.'
  if (show === 'installed') return `No ${what} installed.`
  if (empty) return empty
  return listed || kind === 'tool' || kind === 'skill' ? `No ${what} in the marketplace yet.` : `No ${what} to show.`
}

// Whether the tab's own empty line should show: always, except for a Tools or Skills tab no running extension fills,
// which says so instead (SectionState).
const sectionRunning = (market: Market, kind: MarketKindFilter) =>
  (kind !== 'tool' && kind !== 'skill') || sectionsOf(market, kind).some((info) => info.enabled && info.market?.items)

const sectionEmpty = (market: Market, kind: MarketKindFilter) =>
  kind === 'tool' || kind === 'skill' ? sectionsOf(market, kind).find((info) => info.market?.empty)?.market?.empty : undefined

// Above an MCP servers or Skills tab's rows: why it lists nothing while the extension filling it is off (with a way to turn
// it on), or couldn't list.
function SectionState({ market, kind, connected, send }: { market: Market; kind: ExtensionMarketKind; connected: boolean; send: (m: ClientMessage) => void }) {
  const sections = sectionsOf(market, kind)
  const what = ITEM_TYPES[kind].many
  const failed = sections.filter((info) => info.market?.error)
  if (!sections.length) {
    return <p className="col-span-full px-8 py-12 text-sm text-muted">No extension adds {what} here.</p>
  }
  if (sections.some((info) => info.enabled && info.market?.items)) {
    return failed.map((info) => (
      <ErrorText key={info.id}>
        {info.name} couldn’t list its {what}: {info.market!.error}
      </ErrorText>
    ))
  }
  const info = sections[0]!
  const turnOn = () =>
    info.community
      ? void turnOnExtension(info, market.communityExtensions ?? false, send)
      : send({ type: 'extension.setEnabled', extensionId: info.id, enabled: true })
  return (
    <div className="col-span-full flex flex-col items-start gap-8 px-8 py-12" role="status">
      <p className="text-sm text-muted">
        {info.blocked ?? `${info.name} is off, so there are no ${what} to show.`} {!info.blocked && `Turn it on to add ${what}.`}
      </p>
      {!info.blocked && (
        <Button size="small" variant="primary" disabled={!connected} onClick={turnOn}>
          Turn on {info.name}
        </Button>
      )}
    </div>
  )
}

// A tool's or skill's pane: its name and state, Uninstall, and below them what the extension filling its tab draws for
// it (how to add it, what it is). Asked for when picked, and again whenever that extension's rows change.
function SectionDetail({ row, market, connected, send }: { row: Row; market: Market; connected: boolean; send: (m: ClientMessage) => void }) {
  const { extension, installed } = row.section!
  const shown = market.marketViews?.[`${extension}:${row.id}`]
  const rows = market.extensions?.find((e) => e.id === extension)?.market
  useEffect(() => {
    if (connected) send({ type: 'extension.market.view', extensionId: extension, item: row.id })
  }, [connected, extension, row.id, rows, send])
  // The row's install action asks the shared install confirmation first; Cancel sends nothing.
  const act = async (action: ExtensionAction) => {
    if (!connected) return
    const asks = !installed && row.section!.install?.action === action.name
    if (asks && !(await confirm(installConfirm(row)))) return
    send({ type: 'extension.market.action', extensionId: extension, item: row.id, action })
  }
  const uninstall = async () => {
    if (await confirm(uninstallQuestion({ kind: row.type, name: row.name }))) {
      send({ type: 'extension.market.uninstall', extensionId: extension, item: row.id })
    }
  }
  return (
    <article className="flex max-w-[64ch] flex-col gap-14" aria-label={row.name}>
      <div className="flex flex-col gap-4">
        <h3 className="text-page font-bold [font-stretch:104%]">{row.name}</h3>
        {/* Said once: the tab already names its kind, and its pane's Add box says when it isn't added yet. */}
        {row.author && <span className="text-sm text-muted">by {row.author}</span>}
        {(row.section!.error || installed) && (
          <span className="flex flex-wrap items-center gap-x-8 text-sm" data-market-section-state>
            {row.section!.error ? <span className="text-xs text-red">Can't be used</span> : <span className="text-xs text-green">Installed</span>}
            {installed && rows?.uninstall && row.section!.removable !== false && (
              <Button variant="ghost" size="small" disabled={!connected} onClick={() => void uninstall()}>
                Uninstall
              </Button>
            )}
          </span>
        )}
      </div>
      {row.section!.error && <ErrorText>{row.section!.error}</ErrorText>}
      <ExtensionViewer
        view={shown?.view}
        error={shown?.error}
        name={row.name}
        extension={extension}
        act={(action) => void act(action)}
        reveal={(path) => connected && send({ type: 'reveal', path })}
      />
    </article>
  )
}

// A Tools or Skills tab's Add pane: what the extension filling it draws for adding one that isn't listed (writing one,
// importing some). acted: an action was sent, so a row it adds can be picked.
function AddDetail({ add, market, connected, send, acted }: {
  add: NonNullable<ReturnType<typeof addOf>>
  market: Market
  connected: boolean
  send: (m: ClientMessage) => void
  acted: () => void
}) {
  const { extension, item } = add
  const shown = market.marketViews?.[`${extension}:${item}`]
  const rows = market.extensions?.find((e) => e.id === extension)?.market
  useEffect(() => {
    if (connected) send({ type: 'extension.market.view', extensionId: extension, item })
  }, [connected, extension, item, rows, send])
  return (
    <article className="flex max-w-[64ch] flex-col gap-14" aria-label={add.label} data-market-add-pane>
      <div className="flex flex-col gap-4">
        <h3 className="text-page font-bold [font-stretch:104%]">{add.label}</h3>
      </div>
      <ExtensionViewer
        view={shown?.view}
        error={shown?.error}
        name={add.label}
        extension={extension}
        act={(action) => {
          if (!connected) return
          acted()
          send({ type: 'extension.market.action', extensionId: extension, item, action })
        }}
        reveal={(path) => connected && send({ type: 'reveal', path })}
      />
    </article>
  )
}

/**
 * A Tools or Skills tab's Add: an action above the list, never a card among the items, so it can't be read as one.
 * A dashed, quiet tile with a +; its hint under the label. The tab's offer (offer), when there is one, is one line
 * beside it, wrapping at words, with a link that opens the same pane.
 */
function AddAction({ add, adding, pick }: { add: NonNullable<ReturnType<typeof addOf>>; adding: boolean; pick: () => void }) {
  return (
    <div className="flex shrink-0 flex-col gap-6 border-b px-12 py-10" data-market-add-row>
      <button
        type="button"
        aria-pressed={adding}
        data-market-add
        className="flex min-h-control w-full items-center gap-10 rounded-lg border border-dashed px-12 py-8 text-left text-muted transition-[background-color,border-color,color] duration-(--base) hover:border-faint hover:bg-raised hover:text-text aria-pressed:border-accent aria-pressed:bg-raised aria-pressed:text-text"
        onClick={pick}
      >
        <span className="grid size-24 shrink-0 place-items-center rounded-full border border-dashed text-body leading-none" aria-hidden="true">
          +
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="text-text">{add.label}</span>
          {add.hint && <span className="line-clamp-2 text-xs text-faint">{add.hint}</span>}
        </span>
      </button>
      {add.offer && (
        <p className="text-sm text-muted [overflow-wrap:normal] [word-break:normal]" data-market-offer>
          {add.offer.text}
          {add.offer.action && (
            <>
              {' · '}
              <button type="button" className="text-accent underline-offset-2 hover:underline" onClick={pick}>
                {add.offer.action}
              </button>
            </>
          )}
        </p>
      )}
    </div>
  )
}

function SkeletonRow({ view }: { view: MarketView }) {
  return (
    <div
      className={`flex flex-col gap-6 rounded px-8 ${view === 'compact' ? 'py-6' : 'py-10'} ${view === 'grid' ? 'min-h-88 border p-14' : ''}`}
      aria-hidden="true"
      data-skeleton=""
    >
      <span className="h-10 w-1/2 rounded-full bg-hover motion-safe:animate-blink" />
      {view !== 'compact' && <span className="h-8 w-5/6 rounded-full bg-hover motion-safe:animate-blink" />}
    </div>
  )
}

type DetailProps = {
  row: Row
  busy: boolean
  market: Market
  connected: boolean
  send: (m: ClientMessage) => void
  install: (row: Row, options?: { use?: boolean }) => void
  restart?: RestartState
  running: number
}

// An entry's problem that a fresh answer may clear by now. One of the release's own isn't: asking each time would only
// use up GitHub's hourly limit.
const mayLoadNow = (entries: MarketEntry[] = []) => entries.some(({ retryAt }) => retryAt !== undefined && retryAt <= Date.now())

/** Whether that time has come; it draws again by itself when it does, and asks GitHub nothing. */
function useReached(at: number) {
  const subscribe = useCallback(
    (changed: () => void) => {
      const wait = at - Date.now()
      // A little over, as a timer may end just before its time.
      const timer = wait > 0 ? setTimeout(changed, wait + 50) : undefined
      return () => clearTimeout(timer)
    },
    [at],
  )
  return useSyncExternalStore(subscribe, () => Date.now() >= at)
}

/** Why an entry's latest release couldn't be read. With GitHub's reset time, it says that only until it's reached. */
function Problem({ problem, retryAt = 0 }: { problem: string; retryAt?: number }) {
  const reached = useReached(retryAt)
  if (!retryAt) return problem
  if (reached) return "GitHub's hourly limit on Marketplace look-ups was used up. Press Refresh to check again."
  const at = new Date(retryAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
  return `Should be available again at ${at}: GitHub's hourly limit on Marketplace look-ups is used up.`
}

function Detail({ row, busy, market, connected, send, install, restart, running }: DetailProps) {
  const { theme: inUse } = useAppearance()
  const failure = market.marketFailures[marketKey(row.type, row.id)]
  const online = useOnline()
  const update = outdated(row)
  const canInstall = row.listed && row.latest !== undefined
  // Listed, but its latest release couldn't be read (GitHub's hourly limit, say): Install stays where it is, disabled,
  // with why beside it in a muted line. It's a wait, not something the user must fix, so never amber.
  const unavailable = row.listed && !row.installed && row.latest === undefined && row.problem
  const info = market.extensions?.find((m) => m.id === row.id)
  const communityExtensions = market.communityExtensions ?? false
  const community = row.type === 'extension' && row.installed && info?.community ? info : undefined
  const off = community && (!community.enabled || !communityExtensions)
  const status = community && extensionStatus(community, communityExtensions)
  const waitsForRestart = community && !off && !community.community!.starting && community.community!.running !== community.community!.version
  return (
    <article className="flex max-w-[64ch] flex-col gap-14" aria-label={row.name}>
      <div className="flex flex-col gap-4">
        {/* The tab already says what kind it is, so the title is just its name. */}
        <h3 className="text-page font-bold [font-stretch:104%]">{row.name}</h3>
        <span className="flex flex-wrap items-baseline gap-x-10 text-sm text-muted">
          {row.author && <span>by {row.author}</span>}
          {row.repo && <GitHubLink repo={row.repo} />}
          {row.changelog && <ChangelogLink href={row.changelog} />}
        </span>
        <span className="flex flex-wrap items-baseline gap-x-8 text-sm">
          {row.installed ? <Source item={row.installed} /> : row.latest && <span className="text-muted">Version {row.latest}</span>}
          {update && <span className="text-muted">· {row.latest} available</span>}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-6 empty:hidden">
        {row.type === 'theme' && row.theme && (
          <Button
            variant={inUse === row.id ? 'default' : 'primary'}
            disabled={inUse === row.id}
            onClick={() => putThemeInUse(row, inUse)}
          >
            {inUse === row.id ? 'In use' : 'Use'}
          </Button>
        )}
        {canInstall && (!row.installed || update) && (
          <Button
            variant={row.installed ? 'default' : 'primary'}
            disabled={!connected || busy}
            onClick={() => void install(row, { use: row.type === 'theme' && !row.installed })}
          >
            {busy
              ? row.installed
                ? 'Updating…'
                : 'Installing…'
              : row.installed
                ? `Update to ${row.latest}`
                : row.type === 'theme'
                  ? 'Install and use'
                  : 'Install'}
          </Button>
        )}
        {unavailable && (
          <>
            <Button variant="primary" disabled>
              {row.type === 'theme' ? 'Install and use' : 'Install'}
            </Button>
            <span className="min-w-[min(24ch,100%)] flex-1 basis-0 text-sm text-muted" data-market-unavailable>
              <Problem problem={unavailable} retryAt={row.retryAt} />
            </span>
          </>
        )}
        {off && (
          <Button variant="primary" disabled={!connected || busy} onClick={() => void turnOnExtension(community, communityExtensions, send)}>
            Turn on…
          </Button>
        )}
        {canInstall && update && <SeeChanges row={row} />}
        {row.installed?.source === 'local' && row.installed.path && (
          <Button disabled={!connected} onClick={() => send({ type: 'market.installLocal', path: row.installed!.path! })}>
            Reinstall
          </Button>
        )}
        {row.installed && (
          <Button
            variant="ghost"
            disabled={!connected || busy}
            onClick={async () => {
              if (await confirm(uninstallQuestion({ kind: row.type, name: row.name, local: row.installed?.source === 'local', inUse: inUse === row.id }))) send({ type: 'market.uninstall', kind: row.type as MarketKind, id: row.id })
            }}
          >
            Uninstall
          </Button>
        )}
      </div>
      {busy && <Progress label={row.installed ? `Updating ${row.name}` : `Installing ${row.name}`} />}
      {failure && !busy && <ErrorText>{marketFailure(failure.error, online)}</ErrorText>}
      {/* Installed and on, but its code failed as Kothar started it: said here as on its Settings page, so a Restart that
          seemed to do nothing isn't a mystery. */}
      {community && !off && community.loadError !== undefined && <ErrorText>Couldn't start: {community.loadError}</ErrorText>}
      {row.problem && !unavailable && <p className="text-sm text-muted" data-market-problem><Problem problem={row.problem} retryAt={row.retryAt} /></p>}
      {!row.listed && row.installed?.source === 'marketplace' && market.catalog?.entries && (
        <p className="text-sm text-faint">No longer in the marketplace</p>
      )}
      {status && (
        <div className="flex flex-wrap items-center gap-x-12 gap-y-6" role="status">
          <span className="text-sm text-muted">{status}</span>
          {waitsForRestart && restart && <RestartButton restart={restart} running={running} connected={connected} send={send} primary />}
        </div>
      )}
      {row.description && <p className="text-body leading-[1.5]">{row.description}</p>}
      {row.type === 'theme' && <Swatches preview={row.preview} name={row.name} />}
      {row.type === 'extension' && row.uses && (
        <section className="flex flex-col gap-6">
          <h4 className="text-sm font-semibold">What it asks for</h4>
          <UsesList name={row.name} uses={row.uses} background={row.background} />
          <p className="text-sm text-muted" data-market-warning>
            <WithMore text={TRUST_LINE} more={TRUST_MORE} />
          </p>
        </section>
      )}
      {row.notes && (
        <section className="flex flex-col gap-6">
          <h4 className="text-sm font-semibold">Release notes{row.latest && `, ${row.latest}`}</h4>
          <Markdown text={row.notes} className="text-sm leading-[1.5] text-muted" />
        </section>
      )}
    </article>
  )
}

// An install has no steps to count, so the bar only says it's under way.
function Progress({ label }: { label: string }) {
  return (
    <Meter role="progressbar" label={label} size="small" className="w-full max-w-240" />
  )
}
