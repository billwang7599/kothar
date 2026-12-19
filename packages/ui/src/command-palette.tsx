// The command palette (⌘P by default): every app action in one list, found by typing. ⌘O stays the chat search
// (search.tsx); both share its popup, rows and listbox (PaletteShell).
import { useEffect, useState, type KeyboardEvent } from 'react'
import { CommandRow, PaletteHeading, PaletteShell } from './search.tsx'
import { useBindings } from './shortcuts.ts'

/** One thing the palette runs. group sorts and labels it; words are more names it's found by. */
export type PaletteCommand = {
  id: string
  label: string
  group: string
  /** A muted note after the label, such as "Current" on the theme in use. */
  detail?: string
  /** The action id whose keys the row shows (as remapped in Settings → Shortcuts), if it has one. */
  shortcut?: string
  words?: string
  run: () => void
}

const RECENT_KEY = 'kothar.recentCommands'
const MAX_RECENT = 5
const MAX_SETTINGS = 6
const LIST_ID = 'command-results'

function readRecent(): string[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]')
    return Array.isArray(saved) ? saved.filter((id): id is string => typeof id === 'string').slice(0, MAX_RECENT) : []
  } catch {
    return []
  }
}

/** Puts a command first among the recently run ones, kept in this window's localStorage. */
export function rememberCommand(id: string) {
  const next = [id, ...readRecent().filter((r) => r !== id)].slice(0, MAX_RECENT)
  localStorage.setItem(RECENT_KEY, JSON.stringify(next))
}

export const recentCommands = readRecent

const fold = (text: string) => text.toLowerCase().normalize('NFKD').replace(/[̀-ͯ’']/g, '')

/**
 * Whether the letters of `query` come in order in `text`, starting at the start of a word and with no more letters
 * skipped than typed ("lft sdbr" in "left sidebar", not "git" in "engines settings"). Higher is tighter; null is no match.
 */
function subsequence(query: string, text: string): number | null {
  if (query.length < 2) return null
  for (let start = text.indexOf(query[0]!); start >= 0; start = text.indexOf(query[0]!, start + 1)) {
    if (start > 0 && /[a-z0-9]/.test(text[start - 1]!)) continue
    let at = start
    let gaps = 0
    for (const letter of query.slice(1)) {
      const next = text.indexOf(letter, at + 1)
      if (next < 0) return null
      gaps += next - at - 1
      at = next
    }
    if (gaps <= query.length) return -gaps
  }
  return null
}

/**
 * How well a command matches what's typed, or null for not at all. Best: the label starts with it; then a word of the
 * label does; then the label holds it; then every typed word is somewhere in its label, group or other names; last, its
 * letters come in order in the label ("tgsb" for Toggle sidebar).
 */
export function commandScore(command: Pick<PaletteCommand, 'label' | 'group' | 'words'>, query: string): number | null {
  const q = fold(query.trim())
  if (!q) return 0
  const label = fold(command.label)
  if (label.startsWith(q)) return 1000
  if (label.split(/[\s/›·-]+/).some((word) => word.startsWith(q))) return 800
  if (label.includes(q)) return 600
  const words = q.split(/\s+/)
  const all = `${label} ${fold(command.group)} ${fold(command.words ?? '')}`
  if (words.every((w) => all.includes(w))) return 400 + words.filter((w) => label.includes(w)).length
  const letters = subsequence(q.replace(/\s+/g, ''), label)
  return letters === null ? null : 200 + Math.max(-150, letters)
}

/**
 * What the palette lists. With no query: the recently run commands first, then every command in the order given
 * (grouped). With one: the matching commands, best first, ties in the order given.
 */
export function rankCommands(commands: PaletteCommand[], query: string, recent: string[] = []): { recent: PaletteCommand[]; rest: PaletteCommand[] } {
  if (!query.trim()) {
    const byId = new Map(commands.map((c) => [c.id, c]))
    const first = recent.map((id) => byId.get(id)).filter((c): c is PaletteCommand => !!c)
    return { recent: first, rest: commands.filter((c) => !first.includes(c)) }
  }
  const rest = commands
    .map((command, i) => ({ command, i, score: commandScore(command, query) }))
    .filter((s): s is { command: PaletteCommand; i: number; score: number } => s.score !== null)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .map((s) => s.command)
  return { recent: [], rest }
}

type Props = {
  open: boolean
  close: () => void
  commands: PaletteCommand[]
  /** Settings found for what's typed, listed after the commands (settings/search.ts). */
  searchSettings?: (query: string) => PaletteCommand[]
}

/** Every app action, by name: arrows move, Enter runs, Esc closes. */
export function CommandPalette({ open, close, commands, searchSettings }: Props) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const [recent, setRecent] = useState<string[]>([])
  const keys = useBindings()

  const [wasOpen, setWasOpen] = useState(open)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setQuery('')
      setActive(0)
      setRecent(readRecent())
    }
  }

  const ranked = rankCommands(commands, query, recent)
  const settings = query.trim() && searchSettings ? searchSettings(query).slice(0, MAX_SETTINGS) : []
  const rows = [...ranked.recent, ...ranked.rest, ...settings]
  const count = rows.length
  const at = Math.min(active, Math.max(0, count - 1))

  const run = (command: PaletteCommand | undefined) => {
    if (!command) return
    rememberCommand(command.id)
    close()
    command.run()
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      e.stopPropagation()
      if (!count) return
      setActive((at + (e.key === 'ArrowDown' ? 1 : -1) + count) % count)
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      run(rows[at])
    }
  }

  useEffect(() => {
    if (open) document.querySelector(`#${LIST_ID} [data-palette-index="${at}"]`)?.scrollIntoView?.({ block: 'nearest' })
  }, [open, at])

  // Headings: Recent, then each group as it starts (no query), or Settings before the settings found (a query).
  const heading = (command: PaletteCommand, i: number) => {
    if (i === 0 && ranked.recent.length) return 'Recent'
    if (i < ranked.recent.length) return undefined
    const own = i < ranked.recent.length + ranked.rest.length
    if (!own) return i === ranked.recent.length + ranked.rest.length ? 'Settings' : undefined
    if (query.trim()) return undefined
    const before = i > ranked.recent.length ? rows[i - 1] : undefined
    return before?.group === command.group ? undefined : command.group
  }

  return (
    <PaletteShell
      open={open}
      close={close}
      title="Commands"
      placeholder="Type a command"
      query={query}
      setQuery={(value) => {
        setQuery(value)
        setActive(0)
      }}
      onKeyDown={onKeyDown}
      activeId={count ? `command-${at}` : undefined}
      binding={keys.commandPalette}
      listId={LIST_ID}
    >
      {rows.map((command, i) => {
        const title = heading(command, i)
        // With a query the rows are mixed, so each says what it opens (its group) unless it says more already.
        const detail = command.detail ?? (query.trim() && i < ranked.rest.length ? command.group : undefined)
        return [
          title && (
            <PaletteHeading key={`heading-${i}`} first={i === 0}>
              {title}
            </PaletteHeading>
          ),
          <CommandRow
            key={`${i < ranked.recent.length ? 'recent' : 'all'}-${command.id}`}
            id={`command-${i}`}
            index={i}
            active={at === i}
            label={command.label}
            detail={detail}
            keys={command.shortcut ? keys[command.shortcut] : undefined}
            hover={() => setActive(i)}
            run={() => run(command)}
          />,
        ]
      })}
      {count === 0 && (
        <li role="presentation" className="px-8 py-10 text-sm text-muted">
          No commands match
        </li>
      )}
    </PaletteShell>
  )
}
