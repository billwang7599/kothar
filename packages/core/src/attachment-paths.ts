// Where a sent file is now. A message's files are saved in its chat's attachments folder and logged by full path, so
// after the main folder moves (restored on another Mac, copied, renamed) the logged path names the old place. Old logs
// are left as written (0.5.0 reads them the same); the path is put right where it's used instead, at no cost to
// loading a chat.
import { basename, dirname, join } from 'node:path'
import type { Attachment } from './shared.ts'

const ATTACHMENTS = 'attachments'

/** A sent file as it is in the chat's attachments folder dir now; one logged anywhere else stays as it is. */
export const attachmentHere = (dir: string, attachment: Attachment): Attachment => {
  const was = dirname(attachment.path)
  if (was === dir || basename(was) !== ATTACHMENTS) return attachment
  return { ...attachment, path: join(dir, basename(attachment.path)) }
}

/** A message's files as they are in dir now (attachmentHere); none stays none. */
export const attachmentsHere = (dir: string, attachments: Attachment[] | undefined) => attachments?.map((a) => attachmentHere(dir, a))

/**
 * Whether file is a plain name a sent file could have: not '.', '..' or hidden, with no folder in it. Every saved
 * file's name is cleaned to that (turn.ts attach), so nothing else is ever looked up.
 */
export const isAttachmentName = (file: string) => !!file && !/[/\\\0]/.test(file) && !file.startsWith('.')
