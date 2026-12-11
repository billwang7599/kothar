// Bookmarks: places in a chat to jump back to. The bookmark beside a message's Copy marks it, on any message the
// transcript draws (yours, the agent's, a subagent's report), and the Bookmarks tab in the right sidebar (⌘⇧B) lists
// them: a click jumps to the message, loading it if it's far back. Nothing about bookmarks is ever sent to an agent: no
// instructions, no context, no tools. Built only on the public extension API.
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { askedOf, autoLabelsOf, labelsOf, sharedOpenings, TITLE_MAX_CHARS } from './excerpt.ts'
import { labelBookmark, messageEntries, migratePins, orderBookmarks, readBookmarks, toggleBookmark, writeBookmarks, type Bookmark } from './store.ts'

// Chats whose old pins were looked at this run, by host (one per Kothar), so it's done once per chat.
const migrated = new WeakMap<ExtensionHost, Set<string>>()

/** The chat's storage, with its old pins moved in as bookmarks the first time it's asked for. */
export function storageOf(host: ExtensionHost, chatId: string) {
  const storage = host.chatStorage(chatId)
  let done = migrated.get(host)
  if (!done) migrated.set(host, (done = new Set()))
  if (!done.has(chatId)) {
    done.add(chatId)
    let ids: number[] | undefined
    migratePins(
      storage,
      (id) => (ids ??= messageEntries(host.read(chatId)))[id],
      (entry) => host.message(chatId, entry) !== undefined,
      host.now().toISOString(),
    )
  }
  return storage
}

/** The chat's bookmarks, in the user's order (new ones at the end). */
export function bookmarksOf(host: ExtensionHost, chatId: string): Bookmark[] {
  try {
    return readBookmarks(storageOf(host, chatId)) ?? []
  } catch {
    return []
  }
}

const redraw = (host: ExtensionHost, chatId?: string) => {
  if (typeof host.refresh === 'function') host.refresh(chatId)
}

export const BOOKMARKS_PANEL_ID = 'list'
/** Shows the Bookmarks tab in the right sidebar, opening the sidebar if it's closed. ⌘⇧B on macOS, Ctrl+Shift+B elsewhere. */
export const BOOKMARKS_SHORTCUT = 'Mod+Shift+B'
/** How long a bookmark's excerpt gets, cut at a word, with …; the whole message is a click away. */
export const LABEL_MAX_CHARS = TITLE_MAX_CHARS
export const EMPTY_TITLE = 'No bookmarks yet'
export const EMPTY_TEXT = 'Click the bookmark beside a message’s Copy to come back to it here.'
// How many of the chat's latest log entries show which opening lines its messages share (a fixed greeting, say).
const OPENINGS_FROM = 400

/** When a message was sent, short: the time today, else the day. */
export function whenOf(at: string, now: Date): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}

/**
 * The chat's bookmarks as the list draws them, in the user's order, each with its message, its label (the name the user
 * gave it, else what was asked: a reply's question, or its own words once a row above says that question) and auto,
 * what it says without a name. Bookmarks whose message is gone are left out.
 */
export function rowsOf(host: ExtensionHost, chatId: string) {
  const messageAt = (entry: number) => host.message(chatId, entry)
  const marked = bookmarksOf(host, chatId).flatMap((bookmark) => {
    const message = messageAt(bookmark.entry)
    return message ? [{ bookmark, message }] : []
  })
  if (!marked.length) return []
  const recent = host.read(chatId, { last: OPENINGS_FROM }).flatMap((entry) =>
    entry.type === 'text.completed' || entry.type === 'user.message' || entry.type === 'worker.report' ? [(entry as { text: string }).text] : [],
  )
  const shared = sharedOpenings([...new Set([...recent, ...marked.map((m) => m.message.text)])])
  const rows = marked.map(({ bookmark, message }) => ({ message, asked: askedOf(message, messageAt), ...(bookmark.label && { label: bookmark.label }) }))
  const labels = labelsOf(rows, shared)
  const autos = autoLabelsOf(rows, shared)
  return marked.map(({ bookmark, message }, i) => ({ bookmark, message, label: labels[i]!, auto: autos[i]! }))
}

// The tab's list, one line a bookmark: its label and when, in the user's order. A click jumps there; the filled
// bookmark at its end takes it away; the grip at its start (or ⌥↑ ⌥↓) moves it; the pencil over its time on hover (or a
// right-click, or F2) renames it.
function render(chat: ChatDetail, context: ExtensionContext): ExtensionView {
  const host = context.host
  const now = host.now()
  const rows = rowsOf(host, chat.id)
  if (!rows.length) return { type: 'empty', title: EMPTY_TITLE, text: EMPTY_TEXT }
  const items = rows.map(
    ({ bookmark, message, label, auto }): ExtensionListItem => ({
      key: `e${message.entry}`,
      label,
      detail: whenOf(message.at, now) || undefined,
      oneLine: true,
      action: { name: 'go', value: message.entry },
      button: { label: 'Remove bookmark', icon: 'bookmark', pressed: true, action: { name: 'remove', value: message.entry } },
      rename: { value: bookmark.label ?? '', placeholder: auto },
    }),
  )
  return { type: 'list', label: 'Bookmarks', items, reorder: REORDER, rename: RENAME }
}

/** Names the bookmark at entry (empty takes its name away), saved in the chat's bookmarks.json. */
function nameBookmark(host: ExtensionHost, chatId: string, entry: number, text: unknown) {
  const storage = storageOf(host, chatId)
  const bookmarks = readBookmarks(storage) ?? []
  if (!bookmarks.some((b) => b.entry === entry)) return
  const named = labelBookmark(bookmarks, entry, text)
  if (named.some((b, i) => b.label !== bookmarks[i]!.label)) writeBookmarks(storage, named)
}

const REORDER = 'reorder'
const RENAME = 'rename'
const entryOfKey = (key: unknown) => (typeof key === 'string' && /^e\d+$/.test(key) ? Number(key.slice(1)) : undefined)

const extension: Extension = {
  id: 'bookmarks',
  name: 'Bookmarks',
  summary: 'Places in a chat to jump back to',
  docs: 'https://kothar.sh/docs/extensions/bookmarks/',
  description: 'Bookmark any message to jump back to it later. Bookmarks are only for you: agents never see them.',
  enabledByDefault: true,
  // A tab in the right sidebar: this chat's bookmarks, beside the chat while you read it. The arrows move along the
  // rows and Enter jumps; the keys show the tab as other tabs' keys do.
  panels: [
    {
      id: BOOKMARKS_PANEL_ID,
      title: 'Bookmarks',
      icon: 'bookmark',
      placement: 'tab',
      shortcut: BOOKMARKS_SHORTCUT,
      render,
      onAction(action, chat, context) {
        const host = context.host
        if (action.name === REORDER) {
          // The list's new order, its rows' keys top first; saved for this chat, in its own folder.
          if (!Array.isArray(action.value)) return
          const entries = action.value.flatMap((key) => {
            const entry = entryOfKey(key)
            return entry === undefined ? [] : [entry]
          })
          const storage = storageOf(host, chat.id)
          const bookmarks = readBookmarks(storage) ?? []
          const ordered = orderBookmarks(bookmarks, entries)
          if (ordered.some((b, i) => b.entry !== bookmarks[i]!.entry)) writeBookmarks(storage, ordered)
          redraw(host, chat.id)
          return
        }
        if (action.name === RENAME) {
          // A row renamed in place: { key, text }, text '' to go back to its own words.
          const { key, text } = (action.value ?? {}) as { key?: unknown; text?: unknown }
          const entry = entryOfKey(key)
          if (entry === undefined) return
          nameBookmark(host, chat.id, entry, text)
          redraw(host, chat.id)
          return
        }
        const entry = Number(action.value)
        if (!Number.isInteger(entry)) return
        if (action.name === 'go') {
          // Scrolls the chat to the message (loading it if it's far back) and flashes it; the tab stays open.
          if (host.message(chat.id, entry)) host.openChat(chat.id, { entry })
          return
        }
        if (action.name === 'remove') {
          const storage = storageOf(host, chat.id)
          const bookmarks = readBookmarks(storage) ?? []
          if (bookmarks.some((b) => b.entry === entry)) writeBookmarks(storage, bookmarks.filter((b) => b.entry !== entry))
          redraw(host, chat.id)
        }
      },
    },
  ],
  // The bookmark beside a message's Copy: on every message the transcript draws, filled on one that's bookmarked.
  messageActions: [
    {
      id: 'bookmark',
      label: 'Bookmark',
      activeLabel: 'Remove bookmark',
      icon: 'bookmark',
      marked: (chat: ChatDetail, context: ExtensionContext) => bookmarksOf(context.host, chat.id).map((b) => b.entry),
      run(message, chat, context) {
        const host = context.host
        const storage = storageOf(host, chat.id)
        writeBookmarks(storage, toggleBookmark(readBookmarks(storage) ?? [], message.entry, host.now().toISOString()))
        redraw(host, chat.id)
      },
      // A new bookmark can be named right away, in a small field beside it; the words it says without a name show
      // greyed in it. Nothing typed keeps those words.
      naming: {
        label: 'Bookmark name',
        placeholder: (message, chat, context) => rowsOf(context.host, chat.id).find((row) => row.message.entry === message.entry)?.auto ?? '',
        save(message, text, chat, context) {
          nameBookmark(context.host, chat.id, message.entry, text)
        },
      },
    },
  ],
  // Messages were deleted: their bookmarks go. The rest keep pointing at their messages, whose log entries never move.
  onMessagesRemoved({ chat, entries }, context) {
    const storage = storageOf(context.host, chat.id)
    const bookmarks = readBookmarks(storage)
    if (!bookmarks) return
    const gone = new Set(entries)
    const kept = bookmarks.filter((b) => !gone.has(b.entry))
    if (kept.length !== bookmarks.length) writeBookmarks(storage, kept)
  },
}

export default extension
