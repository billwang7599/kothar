// The Marketplace's rows: what each entry and installed item is, joined, and which have a newer version. Shared by the
// Marketplace's window and Settings → Marketplace's Updates, so the two always agree. No drawing here.
import type { MarketEntry, MarketKind } from '@kothar/core/shared'
import { changesUrl, previewOf } from '@kothar/core/shared'
import type { MarketItem } from './market-item.tsx'
import type { State } from './state.ts'

export type Market = Pick<State, 'catalog' | 'themes' | 'installed' | 'marketFailures'> &
  Partial<Pick<State, 'extensions' | 'localInstall' | 'communityExtensions' | 'marketViews'>>

type Row = MarketItem

// An installed item the marketplace has a different version of. Local installs follow their folder, not a release.
export const outdated = (item: MarketItem) =>
  item.installed !== undefined && item.installed.source !== 'local' && item.latest !== undefined && item.latest !== item.installed.version

/** Everything installed that has a newer version, whatever its type, by name. */
export const updatesOf = (market: Market): Row[] =>
  (['extension', 'theme'] as const)
    .flatMap((kind) => rowsOf(market, kind).filter(outdated))
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))

/** The last listing there is: the catalog's, or while a check failed the one before it. */
export const knownListing = ({ catalog }: Pick<Market, 'catalog'>) => (catalog?.entries ? catalog : catalog?.last)

/** updatesOf, from the last listing there is. */
export const updatesKnown = (market: Market): Row[] => updatesOf({ ...market, catalog: knownListing(market) })

// Catalog entries of the kind first, in its order, then what's installed that the catalog doesn't list (or can't, while
// offline).
export function rowsOf({ catalog, themes = [], installed = [], extensions = [] }: Market, kind: MarketKind): Row[] {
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
      const installed = items.get(id)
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
          main: latest.main,
          changes: installed && changesUrl(installed, repo, latest.tag),
          notes: releaseNotes(latest.notes),
          changelog: changelogOf(latest.notes),
          preview: latest.preview,
          uses: latest.uses,
          ...(latest.background && { background: true as const }),
        }),
        ...(!latest && installedOwn(id)),
        ...(problem && { problem, retryAt }),
        listed: true,
        installed,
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
