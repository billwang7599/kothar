// One Marketplace item, whatever its type: the model every tab lists, the one card that draws it in every view, and the
// one confirmation before it's installed. A type differs only in its parts in ITEM_TYPES (its words, its glyph, what it
// can use); a new type adds an entry there and nothing else here.
import type { ExtensionTone, ExtensionUse } from '@kothar/extension-api'
import { EXTENSION_USE_TAGS, EXTENSION_USES, type CatalogKind, type InstalledItem, type ThemeFile, type ThemePreview } from '@kothar/core/shared'
import { CARD_LIFT, Hint, type ConfirmRequest, type Tag } from './controls.tsx'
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
  // An extension that keeps running while it's on (ExtensionManifest.background): from the latest release's manifest,
  // else, while that can't be read, the installed one's.
  background?: true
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
    install?: { action: string; uses?: string | readonly (string | Tag)[] }
  }
}

type TypeParts = {
  // Its name as a label (the install confirmation) and in what a list says.
  one: string
  many: string
  // The glyph a card falls back to only while there's no name to draw a letter from.
  glyph: string
  // What it can use once installed, as tags, when the item doesn't say.
  uses: (item: Pick<MarketItem, 'uses' | 'background'>) => Tag[]
}

// The riskiest uses, which act as the user: their tags are amber. The rest (running programs, the network, files) every
// community extension could do anyway, which the trust line says once, so they stay muted.
export const REACHING: readonly string[] = ['permissions', 'sendMessages', 'accounts']

/**
 * A use as its tag: its short words and, as the tooltip, its sentence. A use this Kothar doesn't know yet (a newer
 * extension's) still reads as words ("someNewThing" → "Some new thing"), never as its id.
 */
export function useTag(use: string): Tag {
  if (Object.hasOwn(EXTENSION_USE_TAGS, use)) {
    const known = use as ExtensionUse
    return { label: EXTENSION_USE_TAGS[known], hint: EXTENSION_USES[known], ...(REACHING.includes(use) && { warning: true }) }
  }
  const words = use.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[\s_.:/-]+/g, ' ').trim().toLowerCase()
  return { label: words ? words[0]!.toUpperCase() + words.slice(1) : 'Something new', hint: 'A use this version of Kothar doesn’t know yet' }
}

export const usesTags = (uses: readonly string[]) => uses.map(useTag)

/**
 * The tag an extension that keeps running while it's on gets after its uses (ExtensionManifest.background). Every other
 * extension stops a minute after its last use and starts again when needed, so this is the one that costs something
 * with nothing on screen. Muted like most uses: running isn't acting as the user.
 */
export const BACKGROUND_TAG: Tag = { label: 'Runs in background', hint: 'Kothar keeps it going while it’s on, even with nothing open' }

/** An extension's tags: its uses, then Runs in background when it does. */
export const extensionTags = (item: Pick<MarketItem, 'uses' | 'background'>) => [...usesTags(item.uses ?? []), ...(item.background ? [BACKGROUND_TAG] : [])]

/** What a confirm's or a page's tags are named, for a screen reader: "What Git asks for". */
export const asksFor = (name: string) => `What ${name} asks for`

/** Each type's own parts. Everything else about an item is shared. */
export const ITEM_TYPES: Record<ItemType, TypeParts> = {
  extension: { one: 'Extension', many: 'extensions', glyph: 'puzzle', uses: extensionTags },
  tool: { one: 'MCP server', many: 'MCP servers', glyph: 'plug', uses: () => [{ label: 'Agent tools', hint: 'Gives agents its tools in your chats' }] },
  theme: { one: 'Theme', many: 'themes', glyph: 'palette', uses: () => [{ label: 'Colours and fonts', hint: 'A theme runs no code' }] },
  skill: { one: 'Skill', many: 'skills', glyph: 'sparkle', uses: () => [{ label: 'Instructions', hint: 'Your agents read it when a task calls for it' }] },
}

export const isInstalled = (item: MarketItem) => !!item.installed || !!item.section?.installed

// An installed item the marketplace has a different version of. Local installs follow their folder, not a release.
export const outdated = (item: MarketItem) =>
  item.installed !== undefined && item.installed.source !== 'local' && item.latest !== undefined && item.latest !== item.installed.version

/** An item's own uses (a Marketplace tab's row may say them, as tags or, from an older extension, one line), else its type's. */
function usesOf(item: Pick<MarketItem, 'type' | 'uses' | 'background' | 'section'>): { tags: Tag[]; line?: string } {
  const own = item.section?.install?.uses
  if (typeof own === 'string') return { tags: [], line: own }
  if (own?.length) return { tags: own.map((tag) => (typeof tag === 'string' ? { label: tag } : tag)) }
  return { tags: ITEM_TYPES[item.type].uses(item) }
}

/**
 * The one confirmation before anything is installed: its name, type and publisher, and what it can use as tags.
 * Enter installs (Install has focus), Esc cancels. extra: one more short line a type needs, such as an extension's.
 */
export function installConfirm(item: Pick<MarketItem, 'type' | 'name' | 'author' | 'uses' | 'background' | 'section'>, extra?: string): ConfirmRequest {
  const parts = ITEM_TYPES[item.type]
  const { tags, line } = usesOf(item)
  return {
    text: `Install ${item.name}?`,
    body: [`${parts.one}${item.author ? ` · by ${item.author}` : ''}`, line].filter(Boolean).join('\n'),
    ...(tags.length > 0 && { tags: { label: asksFor(item.name), items: tags } }),
    // Runs in background isn't an ask of the extension API, so one asking for nothing else still says so.
    after: [tags.some((tag) => tag !== BACKGROUND_TAG) || line ? '' : 'Asks for nothing through the extension API.', extra].filter(Boolean).join('\n\n') || undefined,
    ok: 'Install',
  }
}

/**
 * The same confirmation for what a folder on this computer holds (Install from folder): one item asks as the catalog's
 * would, several themes are named in one question. Either way it says where they come from.
 */
export function localInstallConfirm(kind: ItemType, items: Pick<MarketItem, 'name' | 'author' | 'uses' | 'background'>[], path: string): ConfirmRequest {
  const from = `From ${path}`
  if (items.length === 1) return installConfirm({ type: kind, ...items[0]! }, from)
  const parts = ITEM_TYPES[kind]
  // Every use any of them asks for, once each.
  const tags = parts.uses({ uses: [...new Set(items.flatMap((item) => item.uses ?? []))], ...(items.some((item) => item.background) && { background: true }) })
  return {
    text: `Install ${items.length} ${parts.many}?`,
    body: items.map((item) => item.name).join(', '),
    ...(tags.length > 0 && { tags: { label: `What these ${parts.many} ask for`, items: tags } }),
    after: [tags.some((tag) => tag !== BACKGROUND_TAG) ? '' : 'They ask for nothing through the extension API.', from].filter(Boolean).join('\n\n'),
    ok: 'Install',
  }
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
