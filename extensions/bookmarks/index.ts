// Bookmarks: places in a chat to jump back to. The bookmark beside a message's Copy marks it, on any message the
// transcript draws (yours, the agent's, a subagent's report). Nothing about bookmarks is ever sent to an agent: no
// instructions, no context, no tools. Built only on the public extension API.
import type { ChatDetail, Extension, ExtensionContext, ExtensionHost } from '@kothar/extension-api'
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

const extension: Extension = {
  id: 'bookmarks',
  name: 'Bookmarks',
  summary: 'Places in a chat to jump back to',
  docs: 'https://kothar.sh/docs/extensions/bookmarks/',
  description: 'Bookmark any message to jump back to it later. Bookmarks are only for you: agents never see them.',
  enabledByDefault: true,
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
