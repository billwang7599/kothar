// Saving a chat's files when the disk may refuse. Saving a chat that fails (a full disk, a permission taken away, a
// read-only drive) never stops it: what couldn't be written stays in memory (Chat.unwritten, infoUnsaved, queueUnsaved),
// goes with the next save that works or the next retry, and the user is told once, in plain words. Only a chat whose
// folder is gone throws, so its turn stops the way lostChat (turn.ts) says.
//
// What's behind is written in one order: the queue, then the log, then chat.json.
import { existsSync } from 'node:fs'
import type { Chat } from './chat.ts'
import { appendEntries, saveChatFile, shareWithStep } from './chat-store.ts'
import { plainFsError } from './fs-errors.ts'
import { saveQueue } from './queue-store.ts'
import type { ChatEntry, CoreMessage } from './shared.ts'
import { messageOf } from './util.ts'

/** How often what couldn't be saved is tried again, while anything is waiting. */
export const RETRY_SAVES_MS = 5000

type ChatSavesDeps = {
  broadcast: (message: CoreMessage) => void
  // Every chat there is now: one deleted while it was behind is no longer tried.
  chats: () => Iterable<Chat>
}

const isBehind = (chat: Chat) => !!(chat.unwritten?.length || chat.infoUnsaved || chat.queueUnsaved)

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
  const couldntSave = (chat: Chat, error: unknown) => {
    if (!existsSync(chat.dir)) throw error
    retryLater()
    if (chat.saveTold) return
    chat.saveTold = true
    const why = plainFsError(error, chat.dir) ?? messageOf(error)
    broadcast({
      type: 'error',
      message: `Couldn't save "${chat.info.name}": ${why} Kothar keeps what it couldn't save while it's open and saves it as soon as it can.`,
    })
  }
  // Only once nothing of the chat waits: part of it landing on a nearly full disk isn't worth telling the user again.
  const saved = (chat: Chat) => {
    if (!isBehind(chat)) chat.saveTold = undefined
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

  return { append, saveChat, saveBehind, retryLater, stopRetrying }
}
