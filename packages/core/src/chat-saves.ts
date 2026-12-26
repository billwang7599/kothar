// Saving a chat's files when the disk may refuse. Saving a chat that fails (a full disk, a permission taken away, a
// read-only drive) never stops it: what couldn't be written stays in memory (Chat.unwritten, infoUnsaved, queueUnsaved)
// and goes with the next save that works, and the user is told once, in plain words. Only a chat whose folder is gone
// throws, so its turn stops the way lostChat (turn.ts) says.
//
// What's behind is written in one order: the queue, then the log, then chat.json.
import { existsSync } from 'node:fs'
import type { Chat } from './chat.ts'
import { appendEntries, saveChatFile, shareWithStep } from './chat-store.ts'
import { plainFsError } from './fs-errors.ts'
import { saveQueue } from './queue-store.ts'
import type { ChatEntry, CoreMessage } from './shared.ts'
import { messageOf } from './util.ts'

export function openChatSaves({ broadcast }: { broadcast: (message: CoreMessage) => void }) {
  const couldntSave = (chat: Chat, error: unknown) => {
    if (!existsSync(chat.dir)) throw error
    if (chat.saveTold) return
    chat.saveTold = true
    const why = plainFsError(error, chat.dir) ?? messageOf(error)
    broadcast({
      type: 'error',
      message: `Couldn't save "${chat.info.name}": ${why} Kothar keeps what it couldn't save while it's open and saves it as soon as it can.`,
    })
  }
  const saved = (chat: Chat) => {
    chat.saveTold = undefined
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
          landed: () => {
            if (!chat.infoUnsaved) saved(chat)
          },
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
      if (!chat.infoUnsaved) saved(chat)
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
    } catch {
      // Still can't be written; tried again with the next save.
    }
  }
  // One more try at everything a chat has waiting, as Kothar quits.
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

  return { append, saveChat, saveBehind }
}
