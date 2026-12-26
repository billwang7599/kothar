// × on the user's own waiting message (protocol.ts chat.unqueue): once it's really out of the queue, the window that
// asked hears what it said and gets its files, to put back in the message box. Only a file whose contents went to the
// window, or were staged for it, is deleted after: for a pasted picture the queue's copy can be the only one.
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { INLINE_ATTACHMENT_BYTES, type CoreMessage, type QueuedMessage, type Upload } from './shared.ts'

type TakenBack = Extract<CoreMessage, { type: 'chat.takenBack' }>

// Really gone, not only out of reach just now (a permission, a disk error).
const isGone = (path: string) => {
  try {
    lstatSync(path)
    return false
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')
  }
}

/**
 * Answers the window with the message and its files. stage: keeps a big file as an upload (uploads.ts), so it never
 * rides the socket. A file that's gone is named, and one that couldn't be read or staged says where it is. The paths
 * that may be deleted now: none when the window was gone (reply says false).
 */
export function giveBack(chatId: string, message: QueuedMessage, stage: (path: string) => { id: string; size: number }, reply: (message: TakenBack) => unknown): string[] {
  const attachments: Upload[] = []
  const missing: string[] = []
  const unread: { name: string; path: string }[] = []
  const given: string[] = []
  for (const { name, mimeType, size, path } of message.attachments ?? []) {
    try {
      if (size > INLINE_ATTACHMENT_BYTES) {
        const staged = stage(path)
        attachments.push({ name, mimeType, uploadId: staged.id, size: staged.size })
      } else attachments.push({ name, mimeType, base64: readFileSync(path).toString('base64') })
      given.push(path)
    } catch {
      if (isGone(path)) missing.push(name)
      else unread.push({ name, path })
    }
  }
  const heard = reply({ type: 'chat.takenBack', chatId, id: message.id, text: message.text, attachments, ...(missing.length && { missing }), ...(unread.length && { unread }) })
  return heard === false ? [] : given
}

/** Deletes the queue's copies. One that can't be deleted is only left over: the message is out of the queue either way. */
export function deleteCopies(paths: readonly string[]) {
  for (const path of paths) {
    try {
      rmSync(path, { force: true })
    } catch {}
  }
}
