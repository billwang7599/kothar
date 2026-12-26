// A chat's queued messages on disk (<chat>/queue.json), so a quit or a crash doesn't lose them: what the user queued
// with Option+Enter, a worker's report waiting for its busy lead, and a worker's first message waiting for a slot.
// turn.ts writes it whenever the queue changes (setQueue); the chat's loader reads it back. No file means none queued.
import { join } from 'node:path'
import type { QueuedMessage } from './shared.ts'
import { attachmentsHere } from './attachment-paths.ts'
import { readSavedJson, removeSaved, saveJson, setAside } from './damaged-file.ts'
import { isRecord } from './util.ts'

export const QUEUE_FILE = 'queue.json'

/**
 * Writes a chat's queue, or removes the file when it's empty. Written beside it and flushed to disk first, then renamed
 * over it, so a power cut can't leave it empty. Runs when the queue changes, never per streamed word. Throws rather than
 * write over a queue that couldn't be read.
 */
export function saveQueue(dir: string, queue: readonly QueuedMessage[]) {
  const file = join(dir, QUEUE_FILE)
  if (queue.length) saveJson(file, queue)
  else removeSaved(file)
}

/** What the chat says when its saved queue, or part of it, couldn't be read: the user's own words may be in it. */
export const QUEUE_WORDS = {
  damaged: (aside: string) => `The messages waiting here were damaged, so they won't be sent. To get your words back, open the old file, kept as ${aside}.`,
  some: (aside: string) => `Some of the messages waiting here were damaged, so those won't be sent. To get your words back, open the old file, kept as ${aside}.`,
  unreadable: (file: string) => `Kothar can't read the messages waiting here just now, so they aren't sent. They're still in ${file}, and Kothar tries again the next time it starts.`,
}

const texts = (value: Record<string, unknown>, ...keys: string[]) => keys.every((key) => typeof value[key] === 'string')
const listOf = (value: unknown, is: (item: unknown) => boolean) => value === undefined || (Array.isArray(value) && value.every(is))
const isQueued = (item: unknown): item is QueuedMessage =>
  isRecord(item) &&
  texts(item, 'id', 'text') &&
  listOf(item.attachments, (a) => isRecord(a) && texts(a, 'name', 'path')) &&
  listOf(item.modes, (mode) => typeof mode === 'string') &&
  (item.report === undefined || (isRecord(item.report) && texts(item.report, 'chatId', 'name')))

/**
 * A chat's saved queue. A steered message the old turn never took in goes back to plain queued, as unsteer does. A
 * damaged file, or one with a damaged message in it, is moved aside whole (damaged-file.ts) and tell hears where, so
 * nothing in it stops the chat from loading or is lost. Files are where they are now in the chat's attachments folder.
 */
export function readQueue(dir: string, tell: (text: string) => void = () => {}): QueuedMessage[] {
  const file = join(dir, QUEUE_FILE)
  const saved = readSavedJson(file, (value) => (Array.isArray(value) ? (value as unknown[]) : undefined))
  if (saved.is === 'damaged') tell(QUEUE_WORDS.damaged(saved.aside))
  if (saved.is === 'unreadable') tell(QUEUE_WORDS.unreadable(file))
  if (saved.is !== 'read') return []
  const whole = saved.value.filter(isQueued)
  if (whole.length < saved.value.length) keepRest(dir, whole, tell)
  return whole.map(({ steering: _, takeBack: __, resteer: ___, ...message }) => {
    // Its files where they are now, should the main folder have moved since it was queued (attachment-paths.ts).
    const attachments = attachmentsHere(join(dir, 'attachments'), message.attachments)
    return { ...message, ...(attachments && { attachments }) }
  })
}

// Part of the queue is damaged: the file goes aside as it was, and the whole messages are saved again in its place.
function keepRest(dir: string, whole: QueuedMessage[], tell: (text: string) => void) {
  const file = join(dir, QUEUE_FILE)
  const aside = setAside(file)
  tell(aside === undefined ? QUEUE_WORDS.some(file) : QUEUE_WORDS.some(aside))
  if (aside === undefined) return
  try {
    saveQueue(dir, whole)
  } catch {
    // A full disk: they're in memory, and saved with the queue's next change.
  }
}
