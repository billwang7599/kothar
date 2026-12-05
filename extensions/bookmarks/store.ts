// Bookmarks' file: the messages the user bookmarked in a chat, in the chat's bookmarks.json, as a plain list of
// { entry, at }: entry is where the message is in the chat's log (host.read's index, which never changes), at when it
// was bookmarked. Labels aren't kept: they're read from the log as the list draws, so they never go stale and nothing
// of a message is copied out. Nothing here is ever sent to an agent.
//
// Pins from before Bookmarks become bookmarks once per chat (migrate): Pinned's pinned.md ("- text (you pinned N)", N a
// memory id) and the older Pins extension's pins.json (by log entry). Those files are left as they are.
import type { ChatEntry, ExtensionStorage } from '@kothar/extension-api'

export const BOOKMARKS_FILE = 'bookmarks.json'
// Pinned's list, and the Pins extension's before it: read once, to move their pins in, and never written.
export const PINNED_FILE = 'pinned.md'
export const LEGACY_PINS_FILE = 'pins.json'

export type Bookmark = { entry: number; at: string }

const isEntry = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 0
const byEntry = (a: Bookmark, b: Bookmark) => a.entry - b.entry

/** The chat's bookmarks in chat order, or undefined while it has no bookmarks.json. A broken file reads as none. */
export function readBookmarks(storage: ExtensionStorage): Bookmark[] | undefined {
  const text = storage.read(BOOKMARKS_FILE)
  if (text === undefined) return undefined
  try {
    const parsed: unknown = JSON.parse(text)
    if (!Array.isArray(parsed)) return []
    const seen = new Set<number>()
    return parsed
      .flatMap((item): Bookmark[] => {
        const { entry, at } = (item ?? {}) as { entry?: unknown; at?: unknown }
        if (!isEntry(entry) || seen.has(entry)) return []
        seen.add(entry)
        return [{ entry, at: typeof at === 'string' ? at : '' }]
      })
      .sort(byEntry)
  } catch {
    return []
  }
}

export const writeBookmarks = (storage: ExtensionStorage, bookmarks: Bookmark[]) =>
  storage.write(BOOKMARKS_FILE, JSON.stringify([...bookmarks].sort(byEntry), null, 2) + '\n')

/** Bookmarks the message at entry, or takes its bookmark away. */
export function toggleBookmark(bookmarks: Bookmark[], entry: number, at: string): Bookmark[] {
  return bookmarks.some((b) => b.entry === entry) ? bookmarks.filter((b) => b.entry !== entry) : [...bookmarks, { entry, at }].sort(byEntry)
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
    entries.map((entry) => ({ entry, at })),
  )
  return true
}
