// A chat's queued messages on disk (<chat>/queue.json), so a quit or a crash doesn't lose them: what the user queued
// with Option+Enter, a worker's report waiting for its busy lead, and a worker's first message waiting for a slot.
// turn.ts writes it whenever the queue changes (setQueue); the chat's loader reads it back. No file means none queued.
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { QueuedMessage } from './shared.ts'
import { attachmentsHere } from './attachment-paths.ts'
import { isRecord, writeFileAtomic } from './util.ts'

export const QUEUE_FILE = 'queue.json'

/**
 * Writes a chat's queue, or removes the file when it's empty. Written beside it and flushed to disk first, then renamed
 * over it, so a power cut can't leave it empty. Runs when the queue changes, never per streamed word.
 */
export function saveQueue(dir: string, queue: readonly QueuedMessage[]) {
  const file = join(dir, QUEUE_FILE)
  if (!queue.length) return rmSync(file, { force: true })
  writeFileAtomic(file, JSON.stringify(queue, null, 2) + '\n')
}

/**
 * A chat's saved queue. A steered message the old turn never took in goes back to plain queued, as unsteer does. A file
 * that isn't a list of messages reads as none, so a hand edit can't stop the chat from loading. Files are where they
 * are now in the chat's attachments folder.
 */
export function readQueue(dir: string): QueuedMessage[] {
  const file = join(dir, QUEUE_FILE)
  if (!existsSync(file)) return []
  let saved: unknown
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  if (!Array.isArray(saved)) return []
  return saved.flatMap((item): QueuedMessage[] => {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.text !== 'string') return []
    const { steering: _, takeBack: __, resteer: ___, ...message } = item as QueuedMessage
    // Its files where they are now, should the main folder have moved since it was queued (attachment-paths.ts).
    const attachments = attachmentsHere(join(dir, 'attachments'), message.attachments)
    return [{ ...message, ...(attachments && { attachments }) }]
  })
}
