// Bookmarks: places in a chat to jump back to. The bookmark beside a message's Copy marks it, on any message the
// transcript draws (yours, the agent's, a subagent's report), and the Bookmarks tab in the right sidebar (⌘⇧B) lists
// them: a click jumps to the message, loading it if it's far back. Nothing about bookmarks is ever sent to an agent: no
// instructions, no context, no tools. Built only on the public extension API.
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost, ExtensionListItem, ExtensionMessage, ExtensionView } from '@kothar/extension-api'
import { messageEntries, migratePins, readBookmarks, toggleBookmark, writeBookmarks, type Bookmark } from './store.ts'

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

/** The chat's bookmarks, in chat order. */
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
/** How long a bookmark's label gets, cut at a word, with …; the whole message is a click away. */
export const LABEL_MAX_CHARS = 90
export const EMPTY_TITLE = 'No bookmarks yet'
export const EMPTY_TEXT = 'Click the bookmark beside a message’s Copy to come back to it here.'
const WHO: Record<ExtensionMessage['kind'], string> = { user: 'You', talk: 'Agent', work: 'Subagent' }

/** A message's first line with words, cut at a word boundary to LABEL_MAX_CHARS. */
export function labelOf(text: string): string {
  const line = text.split('\n').map((l) => l.replace(/[#>*_`]+/g, ' ').replace(/\s+/g, ' ').trim()).find(Boolean) ?? ''
  if (line.length <= LABEL_MAX_CHARS) return line
  const cut = line.slice(0, LABEL_MAX_CHARS - 1)
  const space = cut.lastIndexOf(' ')
  return `${(space > LABEL_MAX_CHARS / 2 ? cut.slice(0, space) : cut).replace(/[\s,.;:–—-]+$/, '')}…`
}

/** When a message was sent, short: the time today, else the day. */
export function whenOf(at: string, now: Date): string {
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return ''
  return date.toDateString() === now.toDateString()
    ? date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    : date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() !== now.getFullYear() && { year: 'numeric' }) })
}

// The tab's list: each bookmark by its message's first words, who sent it and when, in chat order. A click jumps
// there; the filled bookmark at its end takes it away.
function render(chat: ChatDetail, context: ExtensionContext): ExtensionView {
  const host = context.host
  const now = host.now()
  const items = bookmarksOf(host, chat.id).flatMap((bookmark): ExtensionListItem[] => {
    const message = host.message(chat.id, bookmark.entry)
    if (!message) return []
    const when = whenOf(message.at, now)
    return [
      {
        key: `e${bookmark.entry}`,
        label: labelOf(message.text) || 'A message with no text',
        detail: when ? `${WHO[message.kind]} · ${when}` : WHO[message.kind],
        action: { name: 'go', value: bookmark.entry },
        button: { label: 'Remove bookmark', icon: 'bookmark', pressed: true, action: { name: 'remove', value: bookmark.entry } },
      },
    ]
  })
  if (!items.length) return { type: 'empty', title: EMPTY_TITLE, text: EMPTY_TEXT }
  return { type: 'list', label: 'Bookmarks', items }
}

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
