// × on the user's own waiting message (protocol.ts chat.unqueue): once it's really out of the queue, the window that
// asked hears what it said and gets its files, to put back in the message box. The queue's copies stay until the window
// says it has them (hand-backs.ts): for a pasted picture they can be the only ones.
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { INLINE_ATTACHMENT_BYTES, type Attachment, type FilesBack, type Upload } from './shared.ts'

// The most of a message's files handed back inside the answer. More would near what a paired device's socket may have
// waiting before it's cut (device-sockets.ts DEVICE_WAITING_BYTES; base64 grows by a third), so the rest are staged.
const INLINE_BACK_BYTES = 30_000_000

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
 * Hands a message's files to a window. stage: keeps a file as an upload (uploads.ts), so it never rides the socket: a
 * big one, and those past INLINE_BACK_BYTES.
 * answer: sends them. A file that's gone is named, and one that couldn't be read or staged says where it is. The paths of
 * those that were in the answer.
 */
export function giveBack(files: readonly Attachment[] = [], stage: (path: string) => { id: string; size: number }, answer: (files: FilesBack) => unknown): string[] {
  const attachments: Upload[] = []
  const missing: string[] = []
  const unread: { name: string; path: string }[] = []
  const given: string[] = []
  let inline = 0
  for (const { name, mimeType, size, path } of files) {
    try {
      if (size > INLINE_ATTACHMENT_BYTES || inline + size > INLINE_BACK_BYTES) {
        const staged = stage(path)
        attachments.push({ name, mimeType, uploadId: staged.id, size: staged.size })
      } else {
        attachments.push({ name, mimeType, base64: readFileSync(path).toString('base64') })
        inline += size
      }
      given.push(path)
    } catch {
      if (isGone(path)) missing.push(name)
      else unread.push({ name, path })
    }
  }
  answer({ attachments, ...(missing.length && { missing }), ...(unread.length && { unread }) })
  return given
}

/** Deletes copies nobody needs any more. One that can't be deleted is only left over: the message is gone either way. */
export function deleteCopies(paths: readonly string[]) {
  for (const path of paths) {
    try {
      rmSync(path, { force: true })
    } catch {}
  }
}
