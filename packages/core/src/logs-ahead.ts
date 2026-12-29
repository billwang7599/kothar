// The chats' logs, read before the core opens, a piece at a time. openCore reads whatever it's missing in one go, which
// for a heavy user's logs (hundreds of MB) holds the process for about a second; in the desktop app that process also
// draws the window. Read here, nothing is held for longer than one piece takes.
//
// Only a log with nothing wrong in it is read here. Any other is left to readLog, which mends it or says what's damaged.
import { createReadStream, existsSync } from 'node:fs'
import { join } from 'node:path'
import { logFileOf, logParser, storedChatIds } from './chat-store.ts'
import type { ChatEntry } from './shared.ts'

// A few milliseconds' reading each.
const PIECE_BYTES = 512 * 1024

export type LogsAhead = {
  /** A chat's entries, handed over once; undefined when its log is still to be read. dir: the chat's folder. */
  take: (dir: string) => ChatEntry[] | undefined
}

/** Reads every stored chat's log. The caller holds the main folder, so nothing is added to one meanwhile. */
export async function readLogsAhead(chatsDir: string, signal?: AbortSignal): Promise<LogsAhead> {
  const read = new Map<string, ChatEntry[]>()
  for (const id of existsSync(chatsDir) ? storedChatIds(chatsDir) : []) {
    const dir = join(chatsDir, id)
    const entries = await readWhole(logFileOf(dir), signal)
    signal?.throwIfAborted()
    if (entries) read.set(dir, entries)
  }
  return {
    take(dir) {
      const entries = read.get(dir)
      read.delete(dir)
      return entries
    },
  }
}

async function readWhole(file: string, signal?: AbortSignal): Promise<ChatEntry[] | undefined> {
  const log = logParser()
  // The start of a line whose end is in a later piece.
  let begun: Buffer[] = []
  try {
    for await (const piece of createReadStream(file, { highWaterMark: PIECE_BYTES, ...(signal && { signal }) }) as AsyncIterable<Buffer>) {
      const end = piece.lastIndexOf('\n')
      if (end < 0) {
        begun.push(piece)
        continue
      }
      for (const line of Buffer.concat([...begun, piece.subarray(0, end)]).toString('utf8').split('\n')) log.add(line)
      begun = [piece.subarray(end + 1)]
    }
  } catch {
    // Not there, unreadable or damaged.
    return undefined
  }
  const cutOff = begun.some((rest) => rest.length > 0)
  return cutOff ? undefined : log.entries
}
