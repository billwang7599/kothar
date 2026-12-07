// Bookmarks: places in a chat to jump back to. The bookmark beside a message's Copy marks it, on any message the
// transcript draws (yours, the agent's, a subagent's report), and the Bookmarks tab in the right sidebar (⌘⇧B) lists
// them: a click jumps to the message, loading it if it's far back. Nothing about bookmarks is ever sent to an agent: no
// instructions, no context, no tools. Built only on the public extension API.
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost, ExtensionListItem, ExtensionView } from '@kothar/extension-api'
import { askedOf, labelsOf, sharedOpenings, TITLE_MAX_CHARS } from './excerpt.ts'
import { messageEntries, migratePins, orderBookmarks, readBookmarks, toggleBookmark, writeBookmarks, type Bookmark } from './store.ts'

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

// The tab's list, one line a bookmark: what was asked (a reply's question, or its own words once a row above says that
// question) and when, in the user's order. A click jumps there; the filled bookmark at its end takes it away; the grip
// at its start (or ⌥↑ ⌥↓) moves it.
function render(chat: ChatDetail, context: ExtensionContext): ExtensionView {
  const host = context.host
  const now = host.now()
  const messageAt = (entry: number) => host.message(chat.id, entry)
  const marked = bookmarksOf(host, chat.id).flatMap((bookmark) => {
    const message = messageAt(bookmark.entry)
    return message ? [message] : []
  })
  if (!marked.length) return { type: 'empty', title: EMPTY_TITLE, text: EMPTY_TEXT }
  const recent = host.read(chat.id, { last: OPENINGS_FROM }).flatMap((entry) =>
    entry.type === 'text.completed' || entry.type === 'user.message' || entry.type === 'worker.report' ? [(entry as { text: string }).text] : [],
  )
  const shared = sharedOpenings([...new Set([...recent, ...marked.map((m) => m.text)])])
  const labels = labelsOf(
    marked.map((message) => ({ message, asked: askedOf(message, messageAt) })),
    shared,
  )
  const items = marked.map(
    (message, i): ExtensionListItem => ({
      key: `e${message.entry}`,
      label: labels[i]!,
      detail: whenOf(message.at, now) || undefined,
      oneLine: true,
      action: { name: 'go', value: message.entry },
      button: { label: 'Remove bookmark', icon: 'bookmark', pressed: true, action: { name: 'remove', value: message.entry } },
    }),
  )
  return { type: 'list', label: 'Bookmarks', items, reorder: REORDER }
}

const REORDER = 'reorder'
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
