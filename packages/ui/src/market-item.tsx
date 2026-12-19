// One Marketplace item, whatever its type: the model every tab lists, the one card that draws it in every view, and the
// one confirmation before it's installed. A type differs only in its parts in ITEM_TYPES (its words, its glyph, what it
// can use); a new type adds an entry there and nothing else here.
import type { ExtensionTone, ExtensionUse } from '@kothar/extension-api'
import { EXTENSION_USES, type CatalogKind, type InstalledItem, type ThemeFile, type ThemePreview } from '@kothar/core/shared'
import { CARD_LIFT, Hint, type ConfirmRequest } from './controls.tsx'
import { drawsIcon, Icon as Glyph, useExtensionIcon } from './panel-icons.tsx'

export type ItemType = CatalogKind

export type MarketItem = {
  type: ItemType
  id: string
  name: string
  author?: string
  description?: string
  repo?: string
  // The version the author's latest release carries, its tag and notes, and why it couldn't be read.
  latest?: string
  latestTag?: string
  notes?: string
  // The release's "Full Changelog" link, shown as a short link rather than in the notes.
  changelog?: string
  problem?: string
  preview?: ThemePreview
  uses?: ExtensionUse[]
  listed: boolean
  installed?: InstalledItem
  theme?: ThemeFile
  // A tool or skill: the extension whose Marketplace tab lists it, whether the user has it, its badge, and the action in
  // its pane that installs it.
  section?: {
    extension: string
    installed: boolean
    error?: string
    removable?: false
    badge?: { text: string; tone?: ExtensionTone }
    install?: { action: string; uses?: string }
  }
}

type TypeParts = {
  // Its name as a label (the install confirmation) and in what a list says.
  one: string
  many: string
  // The glyph a card falls back to only while there's no name to draw a letter from.
  glyph: string
  // What it can use once installed, in one line, when the item doesn't say.
  uses: (item: MarketItem) => string
}

const usesLine = (uses: readonly ExtensionUse[]) => (uses.length ? uses.map((use) => EXTENSION_USES[use]).join(' · ') : 'Nothing through the extension API')

/** Each type's own parts. Everything else about an item is shared. */
export const ITEM_TYPES: Record<ItemType, TypeParts> = {
  extension: { one: 'Extension', many: 'extensions', glyph: 'puzzle', uses: (item) => usesLine(item.uses ?? []) },
  tool: { one: 'MCP server', many: 'MCP servers', glyph: 'plug', uses: () => 'Gives agents its tools in your chats' },
  theme: { one: 'Theme', many: 'themes', glyph: 'palette', uses: () => 'Colours and fonts only; a theme runs no code' },
  skill: { one: 'Skill', many: 'skills', glyph: 'sparkle', uses: () => 'Instructions your agents can read' },
}

export const isInstalled = (item: MarketItem) => !!item.installed || !!item.section?.installed

// An installed item the marketplace has a different version of. Local installs follow their folder, not a release.
export const outdated = (item: MarketItem) =>
  item.installed !== undefined && item.installed.source !== 'local' && item.latest !== undefined && item.latest !== item.installed.version

/**
 * The one confirmation before anything is installed: its name, type, publisher and, in one line, what it can use.
 * Enter installs (Install has focus), Esc cancels. extra: one more short line a type needs, such as an extension's.
 */
export function installConfirm(item: Pick<MarketItem, 'type' | 'name' | 'author' | 'uses' | 'section'>, extra?: string): ConfirmRequest {
  const parts = ITEM_TYPES[item.type]
  const uses = item.section?.install?.uses ?? parts.uses(item as MarketItem)
  const lines = [`${parts.one}${item.author ? ` · by ${item.author}` : ''}`, `Uses: ${uses}`, extra]
  return { text: `Install ${item.name}?`, body: lines.filter(Boolean).join('\n'), ok: 'Install' }
}

/**
 * The same confirmation for what a folder on this computer holds (Install from folder): one item asks as the catalog's
 * would, several themes are named in one question. Either way it says where they come from.
 */
export function localInstallConfirm(kind: ItemType, items: Pick<MarketItem, 'name' | 'author' | 'uses'>[], path: string): ConfirmRequest {
  const from = `From ${path}`
  if (items.length === 1) return installConfirm({ type: kind, ...items[0]! }, from)
  const parts = ITEM_TYPES[kind]
  const body = [items.map((item) => item.name).join(', '), `Uses: ${parts.uses({ type: kind } as MarketItem)}`, from]
  return { text: `Install ${items.length} ${parts.many}?`, body: body.join('\n'), ok: 'Install' }
}

// About two lines of a card at its usual width: past this a card's text is cut by Kothar, between words, rather than
// by the browser's line-clamp, which cuts inside a word and can leave "…" after a comma.
export const CARD_TEXT_CHARS = 68

/**
 * The words a card shows of a description: its first sentence, cut between words to about two lines, never ending on a
 * comma, colon or dash, so "…" never follows punctuation. The full text is the card's tooltip and the pane's.
 */
export function cardText(description: string, chars = CARD_TEXT_CHARS) {
  const trim = (text: string) => text.replace(/[\s,;:.–—-]+$/, '')
  const first = description.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9“"(])/)[0] ?? ''
  if (first.length <= chars) return first.replace(/[\s,;:–—-]+$/, '')
  const cut = first.slice(0, chars + 1)
  const space = cut.lastIndexOf(' ')
  return `${trim(space > chars / 2 ? cut.slice(0, space) : cut.slice(0, chars))}…`
}

// A stable hue from the name, so the same item always has the same tile.
export function hueOf(name: string) {
  let hash = 0
  for (const char of name) hash = (hash * 31 + char.codePointAt(0)!) >>> 0
  return hash % 360
}

// Its first letter or digit, upper case; the glyph when the name has none.
export const monogramOf = (name: string) => name.match(/[\p{L}\p{N}]/u)?.[0]?.toLocaleUpperCase()

/**
 * A card's picture: a theme's colours; an extension's own icon (its sidebar tab's, once Kothar has run it); otherwise a
 * calm tile with its first letter, tinted from its name. Nothing is ever fetched for it.
 */
export function ItemIcon({ item }: { item: MarketItem }) {
  const icon = useExtensionIcon(item.type === 'extension' ? item.id : undefined)
  const own = drawsIcon(icon) ? icon : undefined
  if (item.type === 'theme' && item.preview) {
    const { bg, panel, accent } = item.preview.dark
    return (
      <span className="flex size-32 shrink-0 overflow-hidden rounded border" style={{ background: bg }} aria-hidden="true" data-market-icon="theme">
        <span className="w-10" style={{ background: panel }} />
        <span className="m-auto size-10 rounded-full" style={{ background: accent }} />
      </span>
    )
  }
  const letter = own ? undefined : monogramOf(item.name)
  if (letter) {
    const tint = `hsl(${hueOf(item.name)} 55% 55%)`
    return (
      <span
        className="grid size-32 shrink-0 place-items-center rounded border text-ui font-semibold shadow-raised"
        style={{
          background: `color-mix(in oklab, ${tint} 14%, var(--raised))`,
          color: `color-mix(in oklab, ${tint} 55%, var(--text))`,
        }}
        aria-hidden="true"
        data-market-icon="letter"
      >
        {letter}
      </span>
    )
  }
  return (
    <span
      className="grid size-32 shrink-0 place-items-center rounded border bg-raised text-muted shadow-raised"
      aria-hidden="true"
      data-market-icon={own ? 'own' : item.type}
    >
      <Glyph icon={own ?? ITEM_TYPES[item.type].glyph} />
    </span>
  )
}

const TONE_CLASS: Partial<Record<ExtensionTone, string>> = { success: 'text-green', warning: 'text-amber', error: 'text-red', accent: 'text-accent' }

// The one word a card says about its state, when there's one worth saying.
function Badge({ item }: { item: MarketItem }) {
  if (item.section?.badge) {
    return <span className={`text-xs ${TONE_CLASS[item.section.badge.tone ?? 'muted'] ?? 'text-faint'}`}>{item.section.badge.text}</span>
  }
  if (item.section?.installed) return <span className="text-xs text-green">Installed</span>
  if (outdated(item)) return <span className="text-xs text-accent">Update</span>
  if (item.installed?.source === 'local') return <span className="text-xs text-amber">Local</span>
  if (item.installed) return <span className="text-xs text-green">Installed</span>
  return null
}

export type ItemView = 'list' | 'grid' | 'compact'

type CardProps = { item: MarketItem; view: ItemView; selected: boolean; busy: boolean; pick: () => void; id: string }

/**
 * Every Marketplace item's card, in each view: a grid card, a list row or a compact line. It never names its type: the
 * tab says it, and a search's results sit under each type's name.
 */
export function ItemCard({ item, view, selected, busy, pick, id }: CardProps) {
  const state = busy ? <span className="text-xs text-muted">Installing…</span> : <Badge item={item} />
  const tone = item.section?.error ? 'text-red' : 'text-muted'
  const option = { id, role: 'option', 'aria-selected': selected, 'aria-label': item.name, 'data-market-item': item.type, onClick: pick }
  if (view === 'grid') {
    const text = item.description && (item.section?.error ? item.description : cardText(item.description))
    // Sized by its content (the row's tallest card sets the row), 14 px on every side. The icon heads a column of its
    // own, so the name, the publisher and the description share one left edge.
    return (
      <div
        {...option}
        className={`grid cursor-default grid-cols-[32px_minmax(0,1fr)] content-start gap-x-12 gap-y-6 p-14 aria-selected:border-accent group-focus-visible/list:aria-selected:outline-2 group-focus-visible/list:aria-selected:outline-offset-2 group-focus-visible/list:aria-selected:outline-accent ${CARD_LIFT}`}
      >
        <ItemIcon item={item} />
        <span className="flex min-w-0 flex-col justify-center">
          <span className="flex min-w-0 items-baseline gap-8">
            <span className="min-w-0 flex-1 truncate">{item.name}</span>
            {state && <span className="shrink-0">{state}</span>}
          </span>
          {item.author && <span className="truncate text-xs text-faint">by {item.author}</span>}
        </span>
        {text && (
          <Hint text={item.description!} whenCut>
            <span className={`col-start-2 line-clamp-2 text-sm leading-[1.45] ${tone}`} data-market-text>
              {text}
            </span>
          </Hint>
        )}
      </div>
    )
  }
  if (view === 'compact') {
    return (
      <div {...option} className="flex cursor-default items-baseline gap-8 rounded px-8 py-4 transition-colors duration-(--fast) hover:bg-raised aria-selected:bg-raised">
        <span className="min-w-0 truncate">{item.name}</span>
        <span className="ml-auto shrink-0">{state}</span>
      </div>
    )
  }
  return (
    <div {...option} className="flex cursor-default flex-col gap-2 rounded px-8 py-8 transition-colors duration-(--fast) hover:bg-raised aria-selected:bg-raised">
      <span className="flex items-baseline gap-8">
        <span className="min-w-0 truncate">{item.name}</span>
        <span className="ml-auto shrink-0">{state}</span>
      </span>
      {item.description && (
        <Hint text={item.description} whenCut>
          <span className={`truncate text-sm ${tone}`}>{item.description}</span>
        </Hint>
      )}
      {item.author && <span className="truncate text-xs text-faint">by {item.author}</span>}
    </div>
  )
}
