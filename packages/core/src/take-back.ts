// × on the user's own waiting message (protocol.ts chat.unqueue): once it's really out of the queue, the window that
// asked hears what it said and gets its files, to put back in the message box. Only a file whose contents went to the
// window, or were staged for it, is deleted after: for a pasted picture the queue's copy can be the only one.
import { lstatSync, readFileSync, rmSync } from 'node:fs'
import { INLINE_ATTACHMENT_BYTES, type Attachment, type FilesBack, type Upload } from './shared.ts'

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
 * Hands a message's files to a window. stage: keeps a big file as an upload (uploads.ts), so it never rides the socket.
 * answer: sends them, false when the window was gone. A file that's gone is named, and one that couldn't be read or
 * staged says where it is. The paths that may be deleted now: none when the window was gone.
 */
export function giveBack(files: readonly Attachment[] = [], stage: (path: string) => { id: string; size: number }, answer: (files: FilesBack) => unknown): string[] {
  const attachments: Upload[] = []
  const missing: string[] = []
  const unread: { name: string; path: string }[] = []
  const given: string[] = []
  for (const { name, mimeType, size, path } of files) {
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
  const heard = answer({ attachments, ...(missing.length && { missing }), ...(unread.length && { unread }) })
  return heard === false ? [] : given
}

/** Deletes copies the window has now. One that can't be deleted is only left over: the message is gone either way. */
export function deleteCopies(paths: readonly string[]) {
  for (const path of paths) {
    try {
      rmSync(path, { force: true })
    } catch {}
  }
}
