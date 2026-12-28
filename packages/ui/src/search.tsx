import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, m } from 'motion/react'
import { Dialog } from 'radix-ui'
import type { ClientMessage, SearchHit } from '@kothar/core/shared'
import { agoWords } from '@kothar/core/shared'
import { MOTION, useEdgeFade, useReturnFocus } from './controls.tsx'
import { GLIDE_ROW, HoverGlide } from './hover-glide.tsx'
import type { IssueKind } from './report-issue.ts'
import { KEY_CAP, LIST_KEYS, ListKeyHints, type ListKey } from './key-hints.tsx'
import { Keys } from './shortcuts-page.tsx'
import { formatBinding, marketplaceName, useBindings } from './shortcuts.ts'
import type { ChatView } from './state.ts'
import { FAINT_COUNT } from './shared-classes.ts'
import { revealLater } from './reveal.ts'

// The reveal helpers moved to reveal.ts so launch code needn't load the palettes; tests still read them from here.
export { centreIn, FLASH_MS, localNth, messageRow, onReveal, revealIn, revealLater, takeReveal, type MessageReveal, type Reveal } from './reveal.ts'

export const SEARCH_DEBOUNCE_MS = 150
const MAX_NAMES = 8
const MAX_RECENT = 12

const lastActive = (c: ChatView) => [c.doneAt, c.readAt, c.createdAt].filter(Boolean).sort().at(-1)!

/** How long ago, short: "just now", "5m", "3h", "2d", else the day. The shared wording (time-words.ts). */
export const ago = (iso: string, now = Date.now()) => agoWords(iso, now)

/**
 * One row the palette lists: a chat, or one of its messages. heads: the first message of its chat's group, which the
 * chat's name heads (a small heading, not a row the arrows stop on).
 */
type Result = { key: string; chat: ChatView; hit?: SearchHit; heads?: true }

const MARKETPLACE_WORDS = ['marketplace', 'extensions', 'themes', 'install', 'plugins', 'browse', 'store', 'skills', 'tools', 'mcp', 'servers']
const BUG_WORDS = ['report', 'bug', 'issue', 'problem', 'crash', 'broken', 'feedback', 'github']
const FEATURE_WORDS = ['request', 'feature', 'idea', 'suggest', 'suggestion', 'wish', 'feedback', 'github']
const FILLER = new Set(['a', 'an', 'the'])

/** Whether a query asks for one of these words' commands: each word starts one of them, three letters or more in all. */
function asksFor(command: string[], query: string) {
  const words = query.trim().toLowerCase().split(/\s+/).filter((w) => w && !FILLER.has(w))
  return words.join('').length >= 3 && words.every((w) => command.some((m) => m.startsWith(w)))
}

export const asksForMarketplace = (query: string) => asksFor(MARKETPLACE_WORDS, query)

/** A row a query like "extensions" or "report bug" puts above the chats: it opens something instead of a chat. */
type Command = { id: string; label: string; detail: string; keys?: string; run: () => void }

/**
 * What the palette lists: with no query, recent chats (the open one last, so Enter goes back to the one before);
 * otherwise the matches grouped by chat, best first. A chat whose name matches comes first (a name starting with the
 * query before one holding it), always as its own row, which opens the chat, with its matching messages under it;
 * then the other chats with matching messages, the most matches first, then the newest. Within a chat its messages
 * keep the core's order, newest first. The list stays flat, so ↑↓ walk every row in the order shown. Home and spaces
 * only, never workers.
 */
export function paletteResults(
  chats: ChatView[],
  selectedId: string,
  query: string,
  hits: SearchHit[] | undefined,
): Result[] {
  const listed = chats.filter((c) => !c.worker)
  const q = query.trim().toLowerCase()
  if (!q) {
    const recent = [...listed].sort((a, b) => lastActive(b).localeCompare(lastActive(a)))
    const ordered = [...recent.filter((c) => c.id !== selectedId), ...recent.filter((c) => c.id === selectedId)]
    return ordered.slice(0, MAX_RECENT).map((chat) => ({ key: chat.id, chat }))
  }
  const names = listed
    .filter((c) => c.name.toLowerCase().includes(q))
    .sort((a, b) => Number(!a.name.toLowerCase().startsWith(q)) - Number(!b.name.toLowerCase().startsWith(q)))
    .slice(0, MAX_NAMES)
  const byId = new Map(listed.map((c) => [c.id, c]))
  // Each chat's matching messages, in the core's order (newest first); a Map keeps the chats in the order first met.
  const groups = new Map<string, SearchHit[]>()
  for (const hit of hits ?? []) if (byId.has(hit.chatId)) groups.set(hit.chatId, [...(groups.get(hit.chatId) ?? []), hit])
  const newest = (id: string) => groups.get(id)![0]!.at
  const rest = [...groups.keys()]
    .filter((id) => !names.some((c) => c.id === id))
    .sort((a, b) => groups.get(b)!.length - groups.get(a)!.length || newest(b).localeCompare(newest(a)))
  // A chat whose name matches keeps its own row, the first of its group, so Enter on it opens the chat whether or not
  // its messages' matches have come yet; they follow under it, which already names them.
  const rowsOf = (chat: ChatView, named: boolean): Result[] => {
    const own = groups.get(chat.id) ?? []
    const hitRows = own.map((hit, i) => ({ key: `${hit.chatId}/${hit.at}/${hit.entry}`, chat, hit, ...(i === 0 && !named && { heads: true as const }) }))
    return named ? [{ key: chat.id, chat }, ...hitRows] : hitRows
  }
  return [...names.flatMap((c) => rowsOf(c, true)), ...rest.flatMap((id) => rowsOf(byId.get(id)!, false))]
}

type PaletteProps = {
  open: boolean
  close: () => void
  chats: ChatView[]
  selectedId: string
  search?: { id: number; query: string; hits: SearchHit[] }
  connected: boolean
  send: (m: ClientMessage) => void
  select: (chatId: string) => void
  /** Opens the Marketplace, for the row a query like "extensions" adds first. */
  openMarketplace?: () => void
  /** The Marketplace's switch: off, its row is Skills and tools, the built-in ones. */
  marketplaceOn?: boolean
  /** Opens Kothar's bug or feature form on GitHub, for the rows a query like "report bug" adds. */
  openIssue?: (kind: IssueKind) => void
}

/** Search across Home and every space: ⌘O by default. Arrows move, Enter opens, Esc closes. */
export function SearchPalette({ open, close, chats, selectedId, search, connected, send, select, openMarketplace, marketplaceOn = true, openIssue }: PaletteProps) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const requestId = useRef(0)
  // The latest request sent, so render can tell its answer from an older one.
  const [latest, setLatest] = useState(0)
  const keys = useBindings()

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setActive(0)
    }
  }

  const trimmed = query.trim()
  useEffect(() => {
    if (!open || !trimmed || !connected) return
    const timer = setTimeout(() => {
      const id = ++requestId.current
      setLatest(id)
      send({ type: 'search', id, query: trimmed })
    }, SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [open, trimmed, connected, send])

  // Only the answer to the latest request counts; an older one still in flight is dropped.
  const hits = search && search.id === latest && search.query === trimmed ? search.hits : undefined
  const searching = !!trimmed && connected && !hits
  const results = paletteResults(chats, selectedId, query, hits)
  const commands: Command[] = [
    ...(openMarketplace && asksForMarketplace(query)
      ? [
          {
            id: 'marketplace',
            label: marketplaceName(marketplaceOn),
            detail: marketplaceOn ? 'Extensions, MCP servers, themes and skills' : 'Your skills and MCP servers, and the built-in ones',
            keys: keys.marketplace ?? undefined,
            run: openMarketplace,
          },
        ]
      : []),
    ...(openIssue && asksFor(BUG_WORDS, query)
      ? [{ id: 'reportBug', label: 'Report a bug…', detail: 'Opens a form on GitHub', keys: keys.reportBug ?? undefined, run: () => openIssue('bug') }]
      : []),
    ...(openIssue && asksFor(FEATURE_WORDS, query)
      ? [{ id: 'requestFeature', label: 'Request a feature…', detail: 'Opens a form on GitHub', keys: keys.requestFeature ?? undefined, run: () => openIssue('feature') }]
      : []),
  ]
  const opens = commands.length
  const count = results.length + opens
  const at = Math.min(active, Math.max(0, count - 1))

  const choose = (result: Result | undefined) => {
    if (!result) return
    const { hit } = result
    // A card is found by its place in the log: what it draws may leave out the words that matched (a long plan, folded).
    if (hit) revealLater({ chatId: result.chat.id, entry: hit.entry, ...(hit.kind !== 'card' && { query: trimmed, nth: hit.nth }) })
    select(result.chat.id)
    close()
  }

  const runCommand = (command: Command) => {
    close()
    command.run()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (!count) return
      const by = e.key === 'ArrowDown' ? 1 : -1
      setActive((at + by + count) % count)
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      const command = commands[at]
      if (command) runCommand(command)
      else choose(results[at - opens])
    }
  }

  useEffect(() => {
    document.querySelector(`[data-palette-index="${at}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [at])

  const status = !trimmed
    ? undefined
    : !connected
      ? 'Lost connection to Kothar, so only names are searched'
      : searching
        ? 'Searching messages…'
        : count === 0
          ? 'Nothing matches'
          : undefined

  return (
    <PaletteShell
      open={open}
      close={close}
      title="Search"
      placeholder="Search spaces and messages"
      query={query}
      setQuery={(value) => {
        setQuery(value)
        setActive(0)
      }}
      onKeyDown={onKeyDown}
      activeId={count ? `palette-${at}` : undefined}
      binding={keys.search}
    >
      {!trimmed && results.length > 0 && <PaletteHeading>Recent</PaletteHeading>}
      {opens > 0 && <PaletteHeading>Open</PaletteHeading>}
      {commands.map((command, i) => (
        <CommandRow
          key={command.id}
          id={`palette-${i}`}
          index={i}
          active={at === i}
          label={command.label}
          detail={command.detail}
          keys={command.keys}
          hover={() => setActive(i)}
          run={() => runCommand(command)}
        />
      ))}
      {results.map((result, i) => (
        <PaletteRow
          key={result.key}
          index={i + opens}
          result={result}
          active={i + opens === at}
          first={i + opens === 0}
          hover={() => setActive(i + opens)}
          choose={() => choose(result)}
        />
      ))}
      {status && (
        <li role="presentation" className="px-8 py-10 text-sm text-muted">
          {status}
        </li>
      )}
    </PaletteShell>
  )
}

type ShellProps = {
  open: boolean
  close: () => void
  /** The dialog's name, for screen readers, and the field's label. */
  title: string
  placeholder: string
  query: string
  setQuery: (query: string) => void
  onKeyDown: (e: KeyboardEvent) => void
  /** The id of the row arrows have reached, if any. */
  activeId?: string
  /** The keys that open it, shown at the right end of the keys line (never in the field, where they'd read as typed). */
  binding?: string | null
  /** The listbox's id, which each row's id starts with. */
  listId?: string
  /** The keys the line under the list names: those the list really takes (LIST_KEYS by default). */
  keys?: readonly ListKey[]
  children: ReactNode
}

/**
 * The popup both palettes share, ⌘O's search and ⌘P's commands: a field over a listbox, opened near the top of the
 * window, floating with no scrim, like Spotlight: its shadow sets it apart. The field keeps focus; arrows move the
 * listbox's active row (aria-activedescendant). A quiet line under the list names the keys it takes (ListKeyHints), and
 * the keys that open it at its right end.
 */
export function PaletteShell({ open, close, title, placeholder, query, setQuery, onKeyDown, activeId, binding, listId = 'palette-results', keys = LIST_KEYS, children }: ShellProps) {
  const input = useRef<HTMLInputElement>(null)
  const focus = useReturnFocus()
  // The list fades out over its last rows while more sit under the keys line, so no row reads as cut in half there.
  const [fade] = useEdgeFade<HTMLUListElement>('y')
  return (
    <Dialog.Root open={open} onOpenChange={(o) => o || close()}>
      <AnimatePresence>
        {open && (
          <Dialog.Portal forceMount>
            {/* Clear: it only catches clicks outside, so opening never flashes the window grey (DESIGN.md → Surfaces). */}
            <Dialog.Overlay className="fixed inset-0" data-palette-overlay />
            <Dialog.Content
              forceMount
              asChild
              aria-describedby={undefined}
              onOpenAutoFocus={(e) => {
                focus.remember()
                e.preventDefault()
                input.current?.focus()
              }}
              onCloseAutoFocus={focus.restore}
            >
              <m.div
                className="fixed inset-x-0 top-[12vh] mx-auto flex max-h-[min(520px,76vh)] w-[min(620px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border bg-elevated text-text shadow-overlay"
                {...MOTION.menu}
              >
                <Dialog.Title className="sr-only">{title}</Dialog.Title>
                <div className="flex items-center gap-8 border-b px-14">
                  <input
                    ref={input}
                    className="h-44 min-w-0 flex-1 border-0 bg-transparent px-0 text-lead shadow-none outline-none focus:shadow-none"
                    placeholder={placeholder}
                    aria-label={title}
                    role="combobox"
                    aria-expanded
                    aria-controls={listId}
                    aria-activedescendant={activeId}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={onKeyDown}
                  />
                </div>
                <ul ref={fade} id={listId} role="listbox" aria-label="Results" className="edge-fade-y relative isolate min-h-0 flex-1 scroll-inset scroll-inset-tight overflow-y-auto py-6 pl-6" data-palette-list>
                  {/* The active row's highlight, which glides as arrows or the pointer move it. */}
                  <HoverGlide follow='[aria-selected="true"]' className="bg-wash" />
                  {children}
                </ul>
                {/* The same right edge as the rows' keys: the list's scrollbar gutter (scroll-inset, kept here though nothing
                    scrolls) plus a row's 8 px, so the opener's keys sit in the rows' key column in every browser. */}
                <div className={`flex shrink-0 items-center gap-8 border-t py-6 pl-14 ${ROW_END}`} data-palette-footer>
                  <div className="min-w-0 flex-1">
                    <ListKeyHints keys={keys} />
                  </div>
                  {/* Not in a window as narrow as a phone's, where the keys that work the list need the line. */}
                  {binding && (
                    <span className="ml-auto flex shrink-0 items-center gap-4 text-xs whitespace-nowrap text-faint select-none max-[420px]:hidden" data-palette-opener>
                      <kbd className={`${KEY_CAP} text-2xs`}>{formatBinding(binding)}</kbd>
                      <span>{title}</span>
                    </span>
                  )}
                </div>
              </m.div>
            </Dialog.Content>
          </Dialog.Portal>
        )}
      </AnimatePresence>
    </Dialog.Root>
  )
}

// A palette row's right padding, and the footer's matching end (the list's scrollbar gutter plus that padding), so the
// keys the rows show and the keys that open the palette line up in one column (DESIGN.md → Key caps).
const ROW_PAD_END = 'pr-8'
const ROW_END = `scroll-inset scroll-inset-tight overflow-y-hidden ${ROW_PAD_END}`

/**
 * A group's name above its rows in a palette's list. Presentation, like the ⌘O chat headings: a listbox may hold only
 * options and groups, and a plain list item in one hides the list's options from screen readers.
 */
export function PaletteHeading({ children, first = true }: { children: ReactNode; first?: boolean }) {
  return (
    <li role="presentation" className={`px-8 ${first ? 'pt-4' : 'pt-8'} pb-2 text-xs text-faint`}>
      {children}
    </li>
  )
}

type CommandRowProps = {
  id: string
  index: number
  active: boolean
  label: string
  detail?: string
  keys?: string | null
  hover: () => void
  run: () => void
}

/** A palette row that runs something: its name, a muted detail, and its keys at the end when it has some. */
export function CommandRow({ id, index, active, label, detail, keys, hover, run }: CommandRowProps) {
  return (
    <li
      id={id}
      data-palette-index={index}
      role="option"
      aria-selected={active}
      {...GLIDE_ROW}
      className={`flex min-h-32 cursor-default items-center gap-8 rounded pl-8 py-6 ${ROW_PAD_END}`}
      onPointerMove={hover}
      onClick={run}
    >
      <span className="shrink-0">{label}</span>
      {detail && <span className="truncate text-sm text-muted">{detail}</span>}
      {keys && (
        <span className="ml-auto shrink-0">
          <Keys binding={keys} />
        </span>
      )}
    </li>
  )
}

type RowProps = { index: number; result: Result; active: boolean; first: boolean; hover: () => void; choose: () => void }

/**
 * A chat's row, or one of its matching messages. The first message of a chat comes under the chat's name, a small
 * heading the arrows pass over (PATTERNS.md → Sort, filter and search); the messages under it show only their line and
 * when, and screen readers hear the chat's name with each.
 */
function PaletteRow({ index, result, active, first, hover, choose }: RowProps) {
  const { chat, hit, heads } = result
  const archived = chat.archived && <span className="text-faint"> · archived</span>
  return (
    <>
      {heads && (
        <li role="presentation" className={`flex min-w-0 px-8 ${first ? 'pt-4' : 'pt-10'} pb-2 text-xs text-muted`} data-palette-group={chat.id}>
          {/* A heading's name wraps between words, never cut (PATTERNS.md → Narrow widths). */}
          <span className="min-w-0 font-semibold wrap-break-word text-pretty">
            {chat.name}
            {archived}
          </span>
        </li>
      )}
      <li
        id={`palette-${index}`}
        data-palette-index={index}
        role="option"
        aria-selected={active}
        {...GLIDE_ROW}
        className="flex cursor-default items-center gap-8 rounded px-8 py-6"
        onPointerMove={hover}
        onClick={choose}
        {...(hit && { 'data-palette-hit': chat.id })}
      >
        {hit ? (
          // dir: text in Arabic or Hebrew is cut at its own end, not its start, and still begins where the rows do. The
          // chat's name, only read aloud, has its own, so it doesn't decide the snippet's.
          <div dir="auto" className="min-w-0 flex-1 basis-0 truncate text-left text-sm" data-snippet>
            <span dir="auto" className="sr-only">{chat.name}: </span>
            {hit.snippet.slice(0, hit.match.start)}
            <mark className="rounded-sm bg-accent/20 text-text">
              {hit.snippet.slice(hit.match.start, hit.match.start + hit.match.length)}
            </mark>
            {hit.snippet.slice(hit.match.start + hit.match.length)}
          </div>
        ) : (
          <span dir="auto" className="min-w-0 flex-1 basis-0 truncate text-left" data-palette-name>
            {chat.name}
            {archived}
          </span>
        )}
        <span className={FAINT_COUNT}>{ago(hit?.at ?? lastActive(chat))}</span>
      </li>
    </>
  )
}
