// Saving a chat's files when the disk may refuse. Saving a chat that fails (a full disk, a permission taken away, a
// read-only drive) never stops it: what couldn't be written stays in memory (Chat.unwritten, infoUnsaved, queueUnsaved),
// goes with the next save that works or the next retry, and every window says so, in plain words, until it's saved (one
// notice for all such chats). Only a chat whose folder is gone throws, so its turn stops the way lostChat (turn.ts) says.
//
// What's behind is written in one order: the queue, then the log, then chat.json.
import { existsSync } from 'node:fs'
import type { Chat } from './chat.ts'
import { appendEntries, saveChatFile, shareWithStep } from './chat-store.ts'
import { plainFsError } from './fs-errors.ts'
import { saveQueue } from './queue-store.ts'
import { saysDiskFull, type ChatEntry, type CoreMessage } from './shared.ts'
import { messageOf } from './util.ts'

/** How often what couldn't be saved is tried again, while anything is waiting. */
export const RETRY_SAVES_MS = 5000

type ChatSavesDeps = {
  broadcast: (message: CoreMessage) => void
  // Every chat there is now: one deleted while it was behind is no longer tried.
  chats: () => Iterable<Chat>
}

const isBehind = (chat: Chat) => !!(chat.unwritten?.length || chat.infoUnsaved || chat.queueUnsaved)

// What windows say while these chats can't be saved (the first one's reason, when they differ).
function unsavedWords(chats: Chat[]): string | undefined {
  const [first, second] = chats
  if (!first) return undefined
  const name = (chat: Chat) => `"${chat.info.name}"`
  const names = !second ? name(first) : `${name(first)} and ${chats.length === 2 ? name(second) : `${chats.length - 1} more`}`
  const them = second ? 'them' : 'it'
  if (saysDiskFull(first.saveTold!)) {
    return `Your disk is full, so ${names} ${second ? "aren't" : "isn't"} saved yet. Free some space before you quit, and Kothar saves ${them} by itself.`
  }
  return `Couldn't save ${names}: ${first.saveTold} Keep Kothar open: it saves ${them} by itself once it can.`
}

export function openChatSaves({ broadcast, chats }: ChatSavesDeps) {
  let retry: ReturnType<typeof setTimeout> | undefined
  let closed = false
  // Something couldn't be saved: tried again until it is, so freeing the disk is enough and the chat needs no new
  // message. Nothing runs while every chat is saved.
  const retryLater = () => {
    if (closed || retry) return
    retry = setTimeout(() => {
      retry = undefined
      for (const chat of chats()) if (isBehind(chat)) saveBehind(chat)
      tellWindows()
      // A chat whose folder is gone has nowhere to be saved.
      for (const chat of chats()) if (isBehind(chat) && existsSync(chat.dir)) return retryLater()
    }, RETRY_SAVES_MS)
    retry.unref?.()
  }
  // Kothar quits: no more retries. The core makes the last one itself (saveBehind).
  const stopRetrying = () => {
    closed = true
    clearTimeout(retry)
    retry = undefined
  }
  // What every window shows now, also one that connects later (its snapshot): sent only when it changes.
  let shown: string | undefined
  const unsaved = () => shown
  const tellWindows = () => {
    const words = unsavedWords([...chats()].filter((chat) => chat.saveTold !== undefined && isBehind(chat) && existsSync(chat.dir)))
    if (words === shown) return
    shown = words
    broadcast({ type: 'unsaved', ...(words !== undefined && { message: words }) })
  }
  // The caller marks what's behind first.
  const couldntSave = (chat: Chat, error: unknown) => {
    if (!existsSync(chat.dir)) throw error
    retryLater()
    // Said already; its name may have changed since.
    if (chat.saveTold !== undefined) return tellWindows()
    const code = (error as { code?: unknown } | undefined)?.code
    chat.saveTold = code === 'ENOSPC' || code === 'EDQUOT' ? code : (plainFsError(error, chat.dir) ?? messageOf(error))
    // For a window from before `unsaved`, once, as it always was; a newer one passes over it.
    broadcast({ type: 'error', message: unsavedWords([chat])!, unsaved: true })
    tellWindows()
  }
  // Only once nothing of the chat waits: part of it landing on a nearly full disk isn't worth telling the user again.
  const saved = (chat: Chat) => {
    if (chat.saveTold === undefined || isBehind(chat)) return
    chat.saveTold = undefined
    tellWindows()
  }
  // later: the disk is flushed without holding up everything else (writeFileLater), only for a change that costs nothing
  // if Kothar crashes a moment after it.
  const saveChat = (chat: Chat, { later = false } = {}) => {
    const failed = (error: unknown) => {
      chat.infoUnsaved = true
      couldntSave(chat, error)
    }
    try {
      if (later) {
        return saveChatFile(chat.dir, chat.info, {
          landed: () => saved(chat),
          failed: (error) => {
            // Its folder is gone: the chat was removed, or its next log entry stops the turn (lostChat).
            if (existsSync(chat.dir)) failed(error)
          },
        })
      }
      saveChatFile(chat.dir, chat.info)
      chat.infoUnsaved = undefined
      saved(chat)
    } catch (error) {
      failed(error)
    }
  }
  // Writes what's still waiting (Chat.unwritten, then entry), oldest first, in one append.
  const writeLog = (chat: Chat, entry?: ChatEntry) => {
    const waiting = [...(chat.unwritten ?? []), ...(entry ? [entry] : [])]
    if (!waiting.length) return
    try {
      appendEntries(chat.dir, waiting)
      chat.unwritten = undefined
      saved(chat)
    } catch (error) {
      chat.unwritten = waiting
      couldntSave(chat, error)
    }
  }
  // A queue.json left behind (Chat.queueUnsaved) is written again first, so a message already sent from memory can't
  // be read back from the old file and sent a second time on the next launch.
  const saveQueueBehind = (chat: Chat) => {
    if (!chat.queueUnsaved) return
    try {
      saveQueue(chat.dir, chat.queue)
      chat.queueUnsaved = undefined
      saved(chat)
    } catch {
      // Still can't be written; tried again with the next save or retry.
    }
  }
  // One more try at everything a chat has waiting: a retry, or as Kothar quits.
  const saveBehind = (chat: Chat) => {
    try {
      saveQueueBehind(chat)
      writeLog(chat)
      if (chat.infoUnsaved) saveChat(chat)
    } catch {
      // Its folder is gone.
    }
  }
  // Adds an entry to the chat: in memory, on disk (with whatever was waiting) and in every window.
  const append = (chat: Chat, entry: ChatEntry) => {
    shareWithStep(chat.entries, entry)
    chat.entries.push(entry)
    saveQueueBehind(chat)
    writeLog(chat, entry)
    if (chat.infoUnsaved) saveChat(chat)
    broadcast({ type: 'chat.entry', chatId: chat.info.id, entry })
  }

  return { append, saveChat, saveBehind, couldntSave, saved, unsaved, retryLater, stopRetrying }
}
