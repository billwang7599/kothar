// Bookmarks' file: the messages the user bookmarked in a chat, in the chat's bookmarks.json, as a plain list of
// { entry, at }: entry is where the message is in the chat's log (host.read's index, which never changes), at when it
// was bookmarked. The list's order is the order the user sees: a new bookmark goes at the end, and dragging rows
// reorders it. Files from before reordering were kept in chat order, so they read as they always showed. A bookmark's
// own label is kept only when the user named it ({ entry, at, label }); otherwise its words are read from the log as
// the list draws, so they never go stale and nothing of a message is copied out. Files from before labels read as
// they always did, and older Kothars read the new ones (they skip the label). Nothing here is ever sent to an agent.
//
// Pins from before Bookmarks become bookmarks once per chat (migrate): Pinned's pinned.md ("- text (you pinned N)", N a
// memory id) and the older Pins extension's pins.json (by log entry). Those files are left as they are.
import type { ChatEntry, ExtensionStorage } from '@kothar/extension-api'

export const BOOKMARKS_FILE = 'bookmarks.json'
// Pinned's list, and the Pins extension's before it: read once, to move their pins in, and never written.
export const PINNED_FILE = 'pinned.md'
export const LEGACY_PINS_FILE = 'pins.json'

export type Bookmark = { entry: number; at: string; label?: string }

/** The longest label kept; past it the rest is dropped. */
export const LABEL_MAX = 200

/** A label as kept: trimmed, its runs of spaces and line breaks one space, cut to LABEL_MAX; undefined when empty. */
export function cleanLabel(text: unknown): string | undefined {
  if (typeof text !== 'string') return undefined
  const words = text.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX).trim()
  return words || undefined
}

/** The bookmark at entry named text; empty (or only spaces) takes its name away, back to its own words. */
export function labelBookmark(bookmarks: Bookmark[], entry: number, text: unknown): Bookmark[] {
  const label = cleanLabel(text)
  return bookmarks.map((b) => {
    if (b.entry !== entry) return b
    const { label: _, ...rest } = b
    return label ? { ...rest, label } : rest
  })
}

const isEntry = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0

/** The chat's bookmarks in the user's order, or undefined while it has no bookmarks.json. A broken file reads as none. */
export function readBookmarks(storage: ExtensionStorage): Bookmark[] | undefined {
  const text = storage.read(BOOKMARKS_FILE)
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<number>()
    return parsed
      .flatMap((item): Bookmark[] => {
        const { entry, at, label } = (item ?? {}) as { entry?: unknown; at?: unknown; label?: unknown }
        if (!isEntry(entry) || seen.has(entry)) return []
        seen.add(entry)
        const named = cleanLabel(label)
        return [{ entry, at: typeof at === 'string' ? at : '', ...(named && { label: named }) }]
      })
  } catch {
    return []
  }
}

export const writeBookmarks = (storage: ExtensionStorage, bookmarks: Bookmark[]) =>
  storage.write(BOOKMARKS_FILE, JSON.stringify(bookmarks, null, 2) + '\n')

/** Bookmarks the message at entry, at the end of the list, or takes its bookmark away. */
export function toggleBookmark(bookmarks: Bookmark[], entry: number, at: string): Bookmark[] {
  return bookmarks.some((b) => b.entry === entry) ? bookmarks.filter((b) => b.entry !== entry) : [...bookmarks, { entry, at }]
}

/** Moves the bookmark at entry to place `to` (from 0, clamped to the list); one that isn't there leaves it as it is. */
export function moveBookmark(bookmarks: Bookmark[], entry: number, to: number): Bookmark[] {
  const from = bookmarks.findIndex((b) => b.entry === entry)
  if (from < 0) return bookmarks
  const rest = bookmarks.filter((_, i) => i !== from)
  const at = Math.max(0, Math.min(rest.length, Math.trunc(to)))
  return [...rest.slice(0, at), bookmarks[from]!, ...rest.slice(at)]
}

/**
 * The bookmarks in the order a list sent (entries, top first): ones it doesn't name keep their places after it, in
 * their own order, and entries that aren't bookmarks are ignored, so a list drawn a moment ago can't lose or invent one.
 */
export function orderBookmarks(bookmarks: Bookmark[], entries: readonly number[]): Bookmark[] {
  const byId = new Map(bookmarks.map((b) => [b.entry, b]))
  const named = [...new Set(entries)].flatMap((entry) => (byId.has(entry) ? [byId.get(entry)!] : []))
  const placed = new Set(named.map((b) => b.entry))
  return [...named, ...bookmarks.filter((b) => !placed.has(b.entry))]
}

/** Where each memory message is in the chat's log (the core's numbering, memory.ts): message id → entry. */
export function messageEntries(entries: ChatEntry[]): number[] {
  const at: number[] = []
  entries.forEach((entry, index) => {
    const counts =
      entry.type === 'user.message' ||
      entry.type === 'worker.report' ||
      entry.type === 'text.completed' ||
      entry.type === 'tool.started' ||
      entry.type === 'tool.completed' ||
      ((entry.type === 'turn.completed' || entry.type === 'session.ended') && !!(entry as { error?: string }).error)
    if (counts) at.push(index)
  })
  return at
}

/** The memory ids pinned.md's pinned messages point at ("(you pinned N)"); Memory's own lines ("(from N)") aren't pins. */
export function pinnedIds(text: string | undefined): number[] {
  const ids: number[] = []
  for (const line of (text ?? '').split('\n')) {
    const match = line.match(/^\s*[-*]\s+.*\(you pinned (\d+)(?:,\s*\d+)*\)\s*$/)
    if (match) ids.push(Number(match[1]))
  }
  return ids
}

/** The log entries a pins.json lists ({ pins: [{ entry }] }, or a bare list). A broken file lists none. */
export function legacyPinEntries(text: string | undefined): number[] {
  if (!text) return []
  try {
    const parsed: unknown = JSON.parse(text)
    const list = Array.isArray(parsed) ? parsed : (parsed as { pins?: unknown })?.pins
    if (!Array.isArray(list)) return []
    return list.map((pin) => (pin as { entry?: unknown })?.entry).filter(isEntry)
  } catch {
    return []
  }
}

/**
 * Moves a chat's old pins in as bookmarks, once: only while it has no bookmarks.json, and only if it had pins.
 * entryOf finds a pinned message's log entry from its memory id (undefined if it's gone); isMessage says whether a log
 * entry is still a message the transcript draws. pinned.md and pins.json are left in place. Returns whether it wrote.
 */
export function migratePins(
  storage: ExtensionStorage,
  entryOf: (id: number) => number | undefined,
  isMessage: (entry: number) => boolean,
  at: string,
): boolean {
  if (storage.read(BOOKMARKS_FILE) !== undefined) return false
  const pinned = storage.read(PINNED_FILE)
  const legacy = storage.read(LEGACY_PINS_FILE)
  if (pinned === undefined && legacy === undefined) return false
  const fromPinned = pinnedIds(pinned).flatMap((id) => {
    const entry = entryOf(id)
    return entry === undefined ? [] : [entry]
  })
  const entries = [...new Set([...fromPinned, ...legacyPinEntries(legacy)])].filter(isMessage)
  if (!entries.length) return false
  writeBookmarks(
    storage,
    entries.sort((a, b) => a - b).map((entry) => ({ entry, at })),
  )
  return true
}
